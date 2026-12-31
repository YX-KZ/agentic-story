//! One cancellable engine load, shared by launcher, story setup and recovery.
use std::{future::Future, sync::Mutex};
use tokio::sync::watch;

pub const LOAD_CANCELLED: &str = "model-load-cancelled";

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadProgress {
    pub load_id: String,
    pub model_name: String,
    pub phase: String,
    /// Automatic loads the player didn't ask for (image indexing). The UI
    /// reports these in its own progress surface instead of the blocking
    /// loading dialog.
    pub background: bool,
    /// A load the player asked for whose progress another screen already
    /// shows (the story loading screen's Engine line), so the blocking
    /// loading dialog stays closed. Unlike `background`, it is still the
    /// player's load: it takes priority over an app-initiated one.
    pub quiet: bool,
}

/// Who is waiting on a load. Decides where it is shown and what it yields to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoadPresentation {
    /// The player asked for it and waits on the blocking loading dialog.
    #[default]
    Dialog,
    /// The player asked for it and another screen reports it (the story
    /// loading screen's Engine line). Still the player's load.
    Quiet,
    /// The app started it (image indexing, a story's model loaded ahead of
    /// Play). Yields to any load the player asks for.
    Background,
}

impl LoadPresentation {
    pub fn background(self) -> bool {
        self == Self::Background
    }

    pub fn quiet(self) -> bool {
        self == Self::Quiet
    }
}

struct ActiveLoad {
    progress: LoadProgress,
    cancel: watch::Sender<bool>,
}

#[derive(Default)]
pub struct LoadTracker(Mutex<Option<ActiveLoad>>);

impl LoadTracker {
    pub fn begin(
        &self,
        model_name: String,
        background: bool,
        quiet: bool,
    ) -> Result<LoadSession, String> {
        let mut active = self.0.lock().unwrap();
        if active.is_some() {
            return Err(
                "An LLM is already loading. Cancel it before starting another load.".into(),
            );
        }
        let (cancel, receiver) = watch::channel(false);
        let progress = LoadProgress {
            load_id: uuid::Uuid::new_v4().to_string(),
            model_name,
            phase: "starting".into(),
            background,
            quiet,
        };
        *active = Some(ActiveLoad {
            progress: progress.clone(),
            cancel,
        });
        Ok(LoadSession { progress, receiver })
    }

    pub fn snapshot(&self) -> Option<LoadProgress> {
        self.0.lock().unwrap().as_ref().map(|a| a.progress.clone())
    }

    pub fn phase(&self, id: &str, phase: &str) -> Option<LoadProgress> {
        let mut active = self.0.lock().unwrap();
        let active = active.as_mut().filter(|a| a.progress.load_id == id)?;
        if active.progress.phase == phase {
            return None;
        }
        active.progress.phase = phase.into();
        Some(active.progress.clone())
    }

    pub fn cancel(&self, id: &str) -> bool {
        let active = self.0.lock().unwrap();
        let Some(active) = active.as_ref().filter(|a| a.progress.load_id == id) else {
            return false;
        };
        active.cancel.send_replace(true);
        true
    }

    pub fn model_name(&self, name: String) {
        if let Some(active) = self.0.lock().unwrap().as_mut() {
            active.progress.model_name = name;
        }
    }

    pub fn finish(&self, id: &str) {
        let mut active = self.0.lock().unwrap();
        if active.as_ref().is_some_and(|a| a.progress.load_id == id) {
            *active = None;
        }
    }
}

pub struct LoadSession {
    pub progress: LoadProgress,
    receiver: watch::Receiver<bool>,
}

impl LoadSession {
    /// Dropping the losing load future also drops any locally owned server;
    /// its child uses kill_on_drop. No timeout, and cancellation wins ties.
    pub async fn run<T>(mut self, future: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = async {
                loop {
                    if *self.receiver.borrow_and_update() { return; }
                    if self.receiver.changed().await.is_err() {
                        std::future::pending::<()>().await;
                    }
                }
            } => None,
            result = future => Some(result),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancellation_wins_a_ready_result_and_stale_cancel_cannot_stop_next_load() {
        let tracker = LoadTracker::default();
        let first = tracker.begin("First".into(), false, false).unwrap();
        let id = first.progress.load_id.clone();
        assert!(tracker.begin("Concurrent".into(), false, false).is_err());
        assert!(tracker.cancel(&id));
        assert_eq!(first.run(async { 42 }).await, None);
        tracker.finish(&id);
        let second = tracker.begin("Second".into(), false, false).unwrap();
        assert!(!tracker.cancel(&id));
        tracker.finish(&id);
        assert_eq!(tracker.snapshot().unwrap().model_name, "Second");
        assert_eq!(second.run(async { 7 }).await, Some(7));
    }

    #[tokio::test]
    async fn cancellation_drops_in_flight_work() {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };
        struct OwnedWork(Arc<AtomicBool>);
        impl Drop for OwnedWork {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        let tracker = LoadTracker::default();
        let session = tracker.begin("Model".into(), false, false).unwrap();
        let id = session.progress.load_id.clone();
        let dropped = Arc::new(AtomicBool::new(false));
        let owned = OwnedWork(dropped.clone());
        let result = session
            .run(async {
                let _owned = owned;
                tracker.cancel(&id);
                std::future::pending::<()>().await;
            })
            .await;
        assert!(result.is_none());
        assert!(dropped.load(Ordering::SeqCst));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_each_phase_kills_the_owned_process() {
        use nix::{
            sys::{
                signal::{kill, Signal},
                wait::{waitpid, WaitPidFlag, WaitStatus},
            },
            unistd::Pid,
        };
        for phase in ["starting", "loading", "verifying"] {
            let tracker = LoadTracker::default();
            let session = tracker.begin("Test".into(), false, false).unwrap();
            let id = session.progress.load_id.clone();
            tracker.phase(&id, phase);
            let child = tokio::process::Command::new("/bin/sleep")
                .arg("30")
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let pid = Pid::from_raw(child.id().unwrap() as i32);
            assert!(session
                .run(async {
                    let _child = child;
                    tracker.cancel(&id);
                    std::future::pending::<()>().await;
                })
                .await
                .is_none());
            let mut exited = false;
            for _ in 0..100 {
                match waitpid(pid, Some(WaitPidFlag::WNOHANG)) {
                    Ok(WaitStatus::StillAlive) => {
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await
                    }
                    Ok(_) | Err(nix::errno::Errno::ECHILD) => {
                        exited = true;
                        break;
                    }
                    Err(error) => panic!("waitpid failed: {error}"),
                }
            }
            if !exited {
                let _ = kill(pid, Signal::SIGKILL);
            }
            assert!(exited, "cancel must kill the process during {phase}");
        }
    }
}
