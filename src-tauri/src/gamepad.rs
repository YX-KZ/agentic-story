//! Native gamepad bridge (macOS/Linux only) — gilrs → Tauri events.
//!
//! WKWebView and WebKitGTK don't expose the standard Gamepad API, so this
//! module reads pads at the HID/evdev level via gilrs on a background thread
//! and emits their state as Tauri events; `src/lib/gamepadBridge.ts` mirrors
//! them into a `navigator.getGamepads()` polyfill. Windows WebView2 has the
//! native API — this module is not compiled there (see the cfg'd `mod`
//! declaration in lib.rs).
//!
//! Events (kebab-case): `gamepad-connected` (PadSnapshot, immediate),
//! `gamepad-disconnected` (PadDisconnectedPayload, immediate), and
//! `gamepad-state` (GamepadStatePayload, coalesced to ≤ ~60 Hz).
//!
//! State is kept in the W3C "standard" mapping: 17 buttons, 4 axes, Y axes
//! down-positive. gilrs's SDL-style layout maps 1:1 (see `w3c_button_index`);
//! gilrs sticks are up-positive, so Y values are negated here — the JS shim
//! is a pure mirror and never touches signs.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::Emitter;

/// W3C standard-mapping array sizes.
const NUM_BUTTONS: usize = 17;
const NUM_AXES: usize = 4;

/// Coalescing window for `gamepad-state` (~60 Hz).
const EMIT_INTERVAL: Duration = Duration::from_millis(16);
/// Pump wake-up interval while nothing is changing (just keeps the blocking
/// recv bounded; no emits happen on idle wake-ups).
const IDLE_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Serialize, Clone, Copy, Default, PartialEq, Debug)]
pub struct ButtonSnapshot {
    pub pressed: bool,
    pub value: f64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PadSnapshot {
    /// W3C slot index (smallest free slot on connect, freed on disconnect).
    pub index: u32,
    pub id: String,
    pub connected: bool,
    /// Always length 17, standard order.
    pub buttons: Vec<ButtonSnapshot>,
    /// Always length 4: LX, LY, RX, RY (W3C signs, Y down = +).
    pub axes: Vec<f64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GamepadStatePayload {
    /// Slot-indexed; disconnected slots are None (→ null in JS).
    pub pads: Vec<Option<PadSnapshot>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PadDisconnectedPayload {
    pub index: u32,
    pub id: String,
}

struct PadState {
    id: String,
    buttons: [ButtonSnapshot; NUM_BUTTONS],
    axes: [f64; NUM_AXES],
    triggers: TriggerSources,
}

impl PadState {
    fn new(id: String) -> Self {
        Self {
            id,
            buttons: [ButtonSnapshot::default(); NUM_BUTTONS],
            axes: [0.0; NUM_AXES],
            triggers: TriggerSources::default(),
        }
    }

    fn snapshot(&self, index: usize) -> PadSnapshot {
        PadSnapshot {
            index: index as u32,
            id: self.id.clone(),
            connected: true,
            buttons: self.buttons.to_vec(),
            axes: self.axes.to_vec(),
        }
    }
}

/// gilrs Button → W3C `buttons[]` index. `None` = no W3C slot (C, Z, Unknown).
fn w3c_button_index(b: gilrs::Button) -> Option<usize> {
    use gilrs::Button::*;
    match b {
        South => Some(0),
        East => Some(1),
        West => Some(2),
        North => Some(3),
        LeftTrigger => Some(4),   // L1 / LB
        RightTrigger => Some(5),  // R1 / RB
        LeftTrigger2 => Some(6),  // L2 / LT (analog)
        RightTrigger2 => Some(7), // R2 / RT (analog)
        Select => Some(8),
        Start => Some(9),
        LeftThumb => Some(10),
        RightThumb => Some(11),
        DPadUp => Some(12),
        DPadDown => Some(13),
        DPadLeft => Some(14),
        DPadRight => Some(15),
        Mode => Some(16), // Guide / Home / PS
        C | Z | Unknown => None,
    }
}

/// W3C `pressed` for a button value: analog triggers (indices 6/7) count as
/// pressed early (spec suggests ~0.1); digital-style buttons at half travel.
fn pressed_for(idx: usize, value: f32) -> bool {
    if idx == 6 || idx == 7 {
        value > 0.1
    } else {
        value > 0.5
    }
}

fn set_button(buttons: &mut [ButtonSnapshot; NUM_BUTTONS], idx: usize, value: f32) -> bool {
    let next = ButtonSnapshot {
        pressed: pressed_for(idx, value),
        value: value as f64,
    };
    if buttons[idx] != next {
        buttons[idx] = next;
        true
    } else {
        false
    }
}

/// Apply a button event. `value` is 1.0/0.0 for digital press/release, or the
/// analog travel for `ButtonChanged`. Returns true if state changed.
fn apply_button(buttons: &mut [ButtonSnapshot; NUM_BUTTONS], b: gilrs::Button, value: f32) -> bool {
    match w3c_button_index(b) {
        Some(idx) => set_button(buttons, idx, value),
        None => false,
    }
}

/// How one pad reports its analog triggers (slot 0 = L2 / button 6, 1 = R2 /
/// button 7). An analog trigger can arrive three ways, and on some pads (a
/// PS4 DualShock on macOS) more than one at once:
/// - `ButtonChanged(LeftTrigger2, v)` — the real analog travel, 0..1;
/// - `ButtonPressed` / `ButtonReleased` — gilrs' OWN digital view, fired at
///   its internal thresholds (~0.75 down / ~0.65 up) and written as a hard
///   1.0 / 0.0;
/// - `AxisChanged(LeftZ, v)` — drivers that expose the trigger as an axis,
///   either 0..1 or −1 (rest) .. +1 (full).
///
/// They used to all write button 6, so they fought: easing off a held L2 a
/// little fired gilrs' Released (value forced to 0 → "let go"), and a −1..1
/// axis read a half-pulled trigger as 0. A held push-to-talk dropped out and
/// flickered on as the trigger moved. Now the analog `ButtonChanged` is the
/// single source once seen; the digital events and the axis are fallbacks
/// only for pads that never send it, and a signed axis is rescaled.
#[derive(Default, Debug, Clone, Copy)]
struct TriggerSources {
    analog_button: [bool; 2],
    signed_axis: [bool; 2],
}

#[derive(Debug, Clone, Copy)]
enum TriggerInput {
    /// `ButtonChanged`: analog travel 0..1.
    Analog(f32),
    /// `ButtonPressed` (1.0) / `ButtonReleased` (0.0).
    Digital(f32),
    /// `AxisChanged(LeftZ / RightZ)`.
    Axis(f32),
}

fn trigger_slot_for_button(b: gilrs::Button) -> Option<usize> {
    match b {
        gilrs::Button::LeftTrigger2 => Some(0),
        gilrs::Button::RightTrigger2 => Some(1),
        _ => None,
    }
}

fn trigger_slot_for_axis(a: gilrs::Axis) -> Option<usize> {
    match a {
        gilrs::Axis::LeftZ => Some(0),
        gilrs::Axis::RightZ => Some(1),
        _ => None,
    }
}

/// Apply one trigger report under the single-source rule above. Returns true
/// if state changed.
fn apply_trigger(
    buttons: &mut [ButtonSnapshot; NUM_BUTTONS],
    src: &mut TriggerSources,
    slot: usize,
    input: TriggerInput,
) -> bool {
    let idx = 6 + slot;
    match input {
        TriggerInput::Analog(v) => {
            src.analog_button[slot] = true;
            set_button(buttons, idx, v.clamp(0.0, 1.0))
        }
        TriggerInput::Digital(v) => {
            if src.analog_button[slot] {
                false // the analog value already says exactly where it is
            } else {
                set_button(buttons, idx, v)
            }
        }
        TriggerInput::Axis(v) => {
            if src.analog_button[slot] {
                return false; // a duplicate of the analog button, other range
            }
            // A resting −1 means the driver reports −1..+1: rescale to travel.
            if v < -0.05 {
                src.signed_axis[slot] = true;
            }
            let travel = if src.signed_axis[slot] { (v + 1.0) / 2.0 } else { v.max(0.0) };
            set_button(buttons, idx, travel.clamp(0.0, 1.0))
        }
    }
}

/// Apply an axis event. Handles the W3C Y-sign flip and the D-pad-as-hat
/// fallback (DPadX/DPadY axes → buttons 12–15). Trigger axes (LeftZ/RightZ)
/// go through `apply_trigger` instead. Returns true if state changed.
fn apply_axis(
    buttons: &mut [ButtonSnapshot; NUM_BUTTONS],
    axes: &mut [f64; NUM_AXES],
    a: gilrs::Axis,
    v: f32,
) -> bool {
    use gilrs::Axis::*;
    let set_axis = |axes: &mut [f64; NUM_AXES], idx: usize, val: f32| -> bool {
        let val = val as f64;
        if axes[idx] != val {
            axes[idx] = val;
            true
        } else {
            false
        }
    };
    match a {
        LeftStickX => set_axis(axes, 0, v),
        LeftStickY => set_axis(axes, 1, -v), // gilrs up = +, W3C down = +
        RightStickX => set_axis(axes, 2, v),
        RightStickY => set_axis(axes, 3, -v),
        // Hat-style D-pad: split the axis into the two opposing buttons.
        DPadX => {
            let left = set_button(buttons, 14, if v < -0.5 { 1.0 } else { 0.0 });
            let right = set_button(buttons, 15, if v > 0.5 { 1.0 } else { 0.0 });
            left || right
        }
        DPadY => {
            // gilrs DPadY positive = Up.
            let up = set_button(buttons, 12, if v > 0.5 { 1.0 } else { 0.0 });
            let down = set_button(buttons, 13, if v < -0.5 { 1.0 } else { 0.0 });
            up || down
        }
        // Trigger axes are routed through `apply_trigger` by the event loop.
        LeftZ | RightZ | Unknown => false,
    }
}

fn state_payload(slots: &[Option<PadState>]) -> GamepadStatePayload {
    GamepadStatePayload {
        pads: slots
            .iter()
            .enumerate()
            .map(|(i, s)| s.as_ref().map(|p| p.snapshot(i)))
            .collect(),
    }
}

/// Smallest-free-slot allocation, mirroring browser Gamepad.index semantics.
fn connect_pad(
    slots: &mut Vec<Option<PadState>>,
    slot_by_id: &mut HashMap<gilrs::GamepadId, usize>,
    gid: gilrs::GamepadId,
    name: String,
) -> usize {
    let slot = match slots.iter().position(|s| s.is_none()) {
        Some(free) => {
            slots[free] = Some(PadState::new(name));
            free
        }
        None => {
            slots.push(Some(PadState::new(name)));
            slots.len() - 1
        }
    };
    slot_by_id.insert(gid, slot);
    slot
}

/// Spawn the bridge thread. Called from lib.rs `.setup()`. Never fails the
/// app: any error degrades to no-controller with a `[Gamepad]` log line.
pub fn start(app: tauri::AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("gamepad-bridge".into())
        .spawn(move || run(app));
    if let Err(e) = spawned {
        eprintln!("[Gamepad] Failed to spawn bridge thread: {e}");
    }
}

fn run(app: tauri::AppHandle) {
    // gilrs's macOS backend owns its IOHIDManager CFRunLoop on an internal
    // thread; Linux is evdev. Construction and pumping are thread-agnostic.
    let mut gilrs = match gilrs::Gilrs::new() {
        Ok(g) => g,
        Err(e) => {
            eprintln!("[Gamepad] Native bridge unavailable: {e}");
            return;
        }
    };

    let mut slots: Vec<Option<PadState>> = Vec::new();
    let mut slot_by_id: HashMap<gilrs::GamepadId, usize> = HashMap::new();

    // Seed pads already connected at startup — unlike WebKit's native API,
    // no button press is needed for a pad to surface.
    let startup: Vec<(gilrs::GamepadId, String)> = gilrs
        .gamepads()
        .map(|(gid, g)| (gid, g.name().to_string()))
        .collect();
    eprintln!(
        "[Gamepad] Native gamepad bridge started ({} pad(s) at startup)",
        startup.len()
    );
    for (gid, name) in startup {
        let slot = connect_pad(&mut slots, &mut slot_by_id, gid, name);
        if let Some(pad) = &slots[slot] {
            let _ = app.emit("gamepad-connected", pad.snapshot(slot));
        }
    }
    if !slots.is_empty() {
        let _ = app.emit("gamepad-state", state_payload(&slots));
    }

    let mut dirty = false;
    let mut last_emit = Instant::now();
    loop {
        // While dirty, block only for the remainder of the emit window so the
        // pending state always flushes; while clean, just keep recv bounded.
        let timeout = if dirty {
            EMIT_INTERVAL.saturating_sub(last_emit.elapsed())
        } else {
            IDLE_TIMEOUT
        };
        if let Some(ev) = gilrs.next_event_blocking(Some(timeout)) {
            dirty |= process_event(&app, &gilrs, &mut slots, &mut slot_by_id, &ev);
            // Drain whatever queued behind it without blocking.
            while let Some(ev) = gilrs.next_event() {
                dirty |= process_event(&app, &gilrs, &mut slots, &mut slot_by_id, &ev);
            }
        }
        if dirty && last_emit.elapsed() >= EMIT_INTERVAL {
            let _ = app.emit("gamepad-state", state_payload(&slots));
            last_emit = Instant::now();
            dirty = false;
        }
    }
}

/// Returns true if pad state changed (i.e. a `gamepad-state` emit is owed).
fn process_event(
    app: &tauri::AppHandle,
    gilrs: &gilrs::Gilrs,
    slots: &mut Vec<Option<PadState>>,
    slot_by_id: &mut HashMap<gilrs::GamepadId, usize>,
    ev: &gilrs::Event,
) -> bool {
    use gilrs::EventType::*;
    match ev.event {
        Connected => {
            let name = gilrs.gamepad(ev.id).name().to_string();
            let slot = connect_pad(slots, slot_by_id, ev.id, name);
            if let Some(pad) = &slots[slot] {
                eprintln!("[Gamepad] Connected: {} (slot {slot})", pad.id);
                let _ = app.emit("gamepad-connected", pad.snapshot(slot));
            }
            true
        }
        Disconnected => {
            if let Some(slot) = slot_by_id.remove(&ev.id) {
                if let Some(pad) = slots[slot].take() {
                    eprintln!("[Gamepad] Disconnected: {} (slot {slot})", pad.id);
                    let _ = app.emit(
                        "gamepad-disconnected",
                        PadDisconnectedPayload {
                            index: slot as u32,
                            id: pad.id,
                        },
                    );
                }
                true
            } else {
                false
            }
        }
        ButtonPressed(b, _) => with_pad(slots, slot_by_id, ev.id, |p| match trigger_slot_for_button(b) {
            Some(t) => apply_trigger(&mut p.buttons, &mut p.triggers, t, TriggerInput::Digital(1.0)),
            None => apply_button(&mut p.buttons, b, 1.0),
        }),
        ButtonReleased(b, _) => with_pad(slots, slot_by_id, ev.id, |p| match trigger_slot_for_button(b) {
            Some(t) => apply_trigger(&mut p.buttons, &mut p.triggers, t, TriggerInput::Digital(0.0)),
            None => apply_button(&mut p.buttons, b, 0.0),
        }),
        ButtonChanged(b, v, _) => with_pad(slots, slot_by_id, ev.id, |p| match trigger_slot_for_button(b) {
            Some(t) => apply_trigger(&mut p.buttons, &mut p.triggers, t, TriggerInput::Analog(v)),
            None => apply_button(&mut p.buttons, b, v),
        }),
        AxisChanged(a, v, _) => with_pad(slots, slot_by_id, ev.id, |p| match trigger_slot_for_axis(a) {
            Some(t) => apply_trigger(&mut p.buttons, &mut p.triggers, t, TriggerInput::Axis(v)),
            None => apply_axis(&mut p.buttons, &mut p.axes, a, v),
        }),
        // Repeat is a synthetic filter event; Dropped means "ignore me".
        // EventType is #[non_exhaustive] — future variants are also ignored.
        _ => false,
    }
}

fn with_pad(
    slots: &mut [Option<PadState>],
    slot_by_id: &HashMap<gilrs::GamepadId, usize>,
    gid: gilrs::GamepadId,
    f: impl FnOnce(&mut PadState) -> bool,
) -> bool {
    slot_by_id
        .get(&gid)
        .and_then(|&slot| slots[slot].as_mut())
        .map(f)
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gilrs::{Axis, Button};

    fn fresh() -> ([ButtonSnapshot; NUM_BUTTONS], [f64; NUM_AXES]) {
        ([ButtonSnapshot::default(); NUM_BUTTONS], [0.0; NUM_AXES])
    }

    #[test]
    fn button_table_matches_w3c_standard_mapping() {
        let expected = [
            (Button::South, Some(0)),
            (Button::East, Some(1)),
            (Button::West, Some(2)),
            (Button::North, Some(3)),
            (Button::LeftTrigger, Some(4)),
            (Button::RightTrigger, Some(5)),
            (Button::LeftTrigger2, Some(6)),
            (Button::RightTrigger2, Some(7)),
            (Button::Select, Some(8)),
            (Button::Start, Some(9)),
            (Button::LeftThumb, Some(10)),
            (Button::RightThumb, Some(11)),
            (Button::DPadUp, Some(12)),
            (Button::DPadDown, Some(13)),
            (Button::DPadLeft, Some(14)),
            (Button::DPadRight, Some(15)),
            (Button::Mode, Some(16)),
            (Button::C, None),
            (Button::Z, None),
            (Button::Unknown, None),
        ];
        for (b, idx) in expected {
            assert_eq!(w3c_button_index(b), idx, "{b:?}");
        }
    }

    #[test]
    fn stick_y_axes_are_negated_to_w3c_down_positive() {
        let (mut buttons, mut axes) = fresh();
        assert!(apply_axis(&mut buttons, &mut axes, Axis::LeftStickY, 1.0));
        assert_eq!(axes[1], -1.0);
        assert!(apply_axis(&mut buttons, &mut axes, Axis::RightStickY, -0.5));
        assert_eq!(axes[3], 0.5);
        // X passes through untouched.
        assert!(apply_axis(&mut buttons, &mut axes, Axis::LeftStickX, 0.25));
        assert_eq!(axes[0], 0.25);
    }

    #[test]
    fn analog_trigger_keeps_raw_value_and_presses_early() {
        let (mut buttons, _) = fresh();
        assert!(apply_button(&mut buttons, Button::RightTrigger2, 0.3));
        assert_eq!(buttons[7].value, 0.3f32 as f64);
        assert!(buttons[7].pressed); // trigger threshold 0.1
        // A face button at the same travel is NOT pressed (threshold 0.5).
        assert!(apply_button(&mut buttons, Button::South, 0.3));
        assert!(!buttons[0].pressed);
    }

    #[test]
    fn dpad_hat_axis_synthesizes_buttons() {
        let (mut buttons, mut axes) = fresh();
        // gilrs DPadY positive = Up → W3C button 12.
        assert!(apply_axis(&mut buttons, &mut axes, Axis::DPadY, 1.0));
        assert!(buttons[12].pressed && !buttons[13].pressed);
        // Back to center releases it.
        assert!(apply_axis(&mut buttons, &mut axes, Axis::DPadY, 0.0));
        assert!(!buttons[12].pressed && !buttons[13].pressed);
        // DPadX negative = Left → button 14.
        assert!(apply_axis(&mut buttons, &mut axes, Axis::DPadX, -1.0));
        assert!(buttons[14].pressed && !buttons[15].pressed);
    }

    #[test]
    fn trigger_as_axis_fallback_maps_to_buttons_6_7() {
        let (mut buttons, _) = fresh();
        let mut src = TriggerSources::default();
        // A 0..1 axis driver: the value is the travel.
        assert!(apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Axis(0.8)));
        assert_eq!(buttons[6].value, 0.8f32 as f64);
        assert!(buttons[6].pressed);
        // A −1..+1 driver: rest (−1) is 0 travel, 0 is HALF pulled (still held).
        // (rest equals the default released state, so nothing changes)
        assert!(!apply_trigger(&mut buttons, &mut src, 1, TriggerInput::Axis(-1.0)));
        assert_eq!(buttons[7].value, 0.0);
        assert!(!buttons[7].pressed);
        assert!(apply_trigger(&mut buttons, &mut src, 1, TriggerInput::Axis(0.0)));
        assert_eq!(buttons[7].value, 0.5);
        assert!(buttons[7].pressed);
    }

    /// The reported PS4 bug: a held L2 dropped out and flickered. gilrs'
    /// digital Released (at its own ~0.65 threshold) and a duplicate −1..1
    /// LeftZ axis both overwrote the analog travel.
    #[test]
    fn analog_trigger_hold_is_not_broken_by_digital_events_or_a_duplicate_axis() {
        let (mut buttons, _) = fresh();
        let mut src = TriggerSources::default();
        // Pull L2 most of the way: the analog value arrives…
        assert!(apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Analog(0.9)));
        assert!(buttons[6].pressed);
        // …gilrs' digital Pressed, and a duplicate axis in −1..1 (0.9 → 0.8).
        apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Digital(1.0));
        apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Axis(0.8));
        assert_eq!(buttons[6].value, 0.9f32 as f64);
        // Ease off a little: gilrs fires its digital Released, the axis dips
        // to 0 (half pull) — the trigger is STILL held at 0.55.
        assert!(apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Analog(0.55)));
        assert!(!apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Digital(0.0)));
        assert!(!apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Axis(0.0)));
        assert!(buttons[6].pressed);
        assert_eq!(buttons[6].value, 0.55f32 as f64);
        // Let go: the analog value says so.
        assert!(apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Analog(0.0)));
        assert!(!buttons[6].pressed);
    }

    #[test]
    fn digital_only_trigger_pads_still_work() {
        let (mut buttons, _) = fresh();
        let mut src = TriggerSources::default();
        assert!(apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Digital(1.0)));
        assert!(buttons[6].pressed);
        assert!(apply_trigger(&mut buttons, &mut src, 0, TriggerInput::Digital(0.0)));
        assert!(!buttons[6].pressed);
    }

    #[test]
    fn reapplying_identical_state_reports_no_change() {
        let (mut buttons, mut axes) = fresh();
        assert!(apply_button(&mut buttons, Button::South, 1.0));
        assert!(!apply_button(&mut buttons, Button::South, 1.0));
        assert!(apply_axis(&mut buttons, &mut axes, Axis::LeftStickX, 0.5));
        assert!(!apply_axis(&mut buttons, &mut axes, Axis::LeftStickX, 0.5));
        // Unmapped buttons never dirty the state.
        assert!(!apply_button(&mut buttons, Button::C, 1.0));
    }

    #[test]
    fn slots_reuse_smallest_free_index() {
        // Slot allocation is pure bookkeeping — exercise it without hardware
        // by driving connect_pad/state_payload directly. GamepadId isn't
        // constructible outside gilrs, so this test focuses on the Vec side.
        let mut slots: Vec<Option<PadState>> = vec![
            Some(PadState::new("a".into())),
            None,
            Some(PadState::new("c".into())),
        ];
        let free = slots.iter().position(|s| s.is_none());
        assert_eq!(free, Some(1));
        let payload = state_payload(&slots);
        assert_eq!(payload.pads.len(), 3);
        assert!(payload.pads[1].is_none());
        assert_eq!(payload.pads[2].as_ref().unwrap().index, 2);
        slots[1] = Some(PadState::new("b".into()));
        assert_eq!(state_payload(&slots).pads[1].as_ref().unwrap().id, "b");
    }
}
