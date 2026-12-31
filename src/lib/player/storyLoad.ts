// Story-load progress: which steps the loading screen shows, what state each
// is in, and how long each took.
//
// Steps overlap. The engine can still be loading while the story compiles
// and the memories open, so a step has its own state instead of the screen
// holding one "current phase". One summary row per load ("Story ready in
// 14.2 s", with per-step milliseconds) goes to the Transparency Pane, so a
// change to the load path is judged against a number rather than a feeling.

export type LoadStepId =
  | "story"
  | "engine"
  | "characters"
  | "image_search"
  | "memories"
  | "save";

export type LoadStepState = "pending" | "active" | "done";

export type LoadSteps = Record<LoadStepId, LoadStepState>;

/** Display order and label of each step on the loading screen. */
export const LOAD_STEP_LABELS: ReadonlyArray<{ id: LoadStepId; label: string }> = [
  { id: "story", label: "Story" },
  { id: "engine", label: "AI engine" },
  { id: "characters", label: "Characters" },
  { id: "image_search", label: "Image search" },
  { id: "memories", label: "Memories" },
  { id: "save", label: "Restoring save" },
];

export function initialLoadSteps(): LoadSteps {
  return {
    story: "pending",
    engine: "pending",
    characters: "pending",
    image_search: "pending",
    memories: "pending",
    save: "pending",
  };
}

export interface LoadSpan {
  name: string;
  /** Milliseconds after the load's origin (the Play press when known). */
  startMs: number;
  durationMs: number;
}

export interface StoryLoadSummary {
  totalMs: number;
  spans: LoadSpan[];
  /** "Story ready in 14.2 s" */
  message: string;
  /** Transparency details: `{ totalMs, steps: { name: { startMs, durationMs } } }` */
  details: { totalMs: number; steps: Record<string, { startMs: number; durationMs: number }> };
}

export interface StoryLoadTrackerOptions {
  /** Injectable clock; defaults to `performance.now`. */
  now?: () => number;
  /** When the load began on that clock: the Play press, so the total covers
   *  what the player waited through. Defaults to tracker creation. */
  originMs?: number;
  /** Called with a fresh copy of the step states after every change. */
  onChange?: (steps: LoadSteps) => void;
}

export function createStoryLoadTracker(options: StoryLoadTrackerOptions = {}) {
  const now = options.now ?? (() => performance.now());
  const origin = options.originMs ?? now();
  const steps = initialLoadSteps();
  const started: Partial<Record<LoadStepId, number>> = {};
  const spans: LoadSpan[] = [];

  const publish = () => options.onChange?.({ ...steps });

  return {
    steps(): LoadSteps {
      return { ...steps };
    },

    /** Mark a step as running. Starting a running or finished step again is
     *  a no-op, so two code paths may both announce the same step. */
    begin(step: LoadStepId): void {
      if (steps[step] !== "pending") return;
      steps[step] = "active";
      started[step] = now() - origin;
      publish();
    },

    /** Mark a step finished. A step that never began is recorded as an
     *  instant one, so the screen still ticks it. */
    done(step: LoadStepId): void {
      if (steps[step] === "done") return;
      const startMs = started[step] ?? now() - origin;
      steps[step] = "done";
      spans.push({ name: step, startMs, durationMs: now() - origin - startMs });
      publish();
    },

    /** Time one piece of work inside or across steps (the compile, the wait
     *  for the engine). Recorded when it settles, also on rejection, so a
     *  failed load still shows where the time went. */
    async span<T>(name: string, work: Promise<T> | (() => T | Promise<T>)): Promise<T> {
      const startMs = now() - origin;
      try {
        return await (typeof work === "function" ? work() : work);
      } finally {
        spans.push({ name, startMs, durationMs: now() - origin - startMs });
      }
    },

    summary(): StoryLoadSummary {
      const totalMs = now() - origin;
      const ordered = [...spans].sort((a, b) => a.startMs - b.startMs);
      return {
        totalMs,
        spans: ordered,
        message: `Story ready in ${(totalMs / 1000).toFixed(1)} s`,
        details: {
          totalMs: Math.round(totalMs),
          steps: Object.fromEntries(
            ordered.map((s) => [
              s.name,
              { startMs: Math.round(s.startMs), durationMs: Math.round(s.durationMs) },
            ])
          ),
        },
      };
    },
  };
}

export type StoryLoadTracker = ReturnType<typeof createStoryLoadTracker>;

/**
 * Slots a story's engine launch needs: 3 infrastructure slots plus one per
 * story character, at least one and at most the settings cap. The same
 * arithmetic as the Rust `ensure_dialogue_slots`; launching with this count
 * means that call finds nothing to do and the engine starts once.
 */
export function storyEngineSlots(castSize: number, maxCharacterSlots: number): number {
  const cap = Math.max(1, Math.floor(maxCharacterSlots) || 1);
  const cast = Math.min(Math.max(1, Math.floor(castSize) || 1), cap);
  return 3 + cast;
}
