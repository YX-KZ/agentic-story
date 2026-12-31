/**
 * Hold-to-repeat for directional menu input (launcher pad navigation).
 *
 * Console-menu feel: a press steps once; holding
 * briefly buffers exactly ONE more step; holding past a short threshold
 * starts a fast repeat, which speeds up again for long holds so a long
 * story list flies by:
 *
 *   t=0    step            (the press)
 *   t=150  step            (the "one more" buffered step)
 *   t=250  step, then every FAST_INTERVAL_MS
 *   t≥1000 every TURBO_INTERVAL_MS
 *
 * The second step sits at 150ms rather than 100ms on purpose: an ordinary
 * D-pad tap lasts ~60–120ms, so a 100ms threshold would double-step many
 * deliberate single taps. Tune the constants below, not the logic.
 *
 * Pure: the caller supplies the held direction and the clock each frame and
 * threads the returned state back in. Generic over the direction type so
 * the same curve drives arrows and page (bumper) input.
 *
 * THE one repeat curve for every controller-driven list in the app — the
 * launcher (padNavigator), in-game selection menus (SelectionList), the
 * death screen. A new list surface reads the pad with `padHeldDirection`
 * and feeds `holdStep`; it never invents its own timing.
 */

/** Stick dead zone shared by every list surface (matches WordWheel's). */
export const PAD_DEAD_ZONE = 0.35;

export type PadDirection = "up" | "down" | "left" | "right";

/** Standard-mapping D-pad buttons. */
const DPAD_UP = 12;
const DPAD_DOWN = 13;
const DPAD_LEFT = 14;
const DPAD_RIGHT = 15;

type PadLike = Pick<Gamepad, "buttons" | "axes">;

function held(pad: PadLike, i: number): boolean {
  const b = pad.buttons[i];
  return Boolean(b && (b.pressed || b.value > 0.5));
}

/**
 * The direction held on a pad RIGHT NOW: D-pad wins over the left stick;
 * the stick counts only past the dead zone and only on its dominant axis
 * (diagonals never double-step). `axes: "vertical"` ignores left/right
 * for pure vertical lists. `stick: false` reads the D-pad only — for a
 * surface that shares the screen with the word wheel, whose stick aim must
 * not also step a highlight.
 */
export function padHeldDirection(
  pad: PadLike,
  options: { axes?: "both" | "vertical"; deadZone?: number; stick?: boolean } = {}
): PadDirection | null {
  const vertical = options.axes === "vertical";
  const dz = options.deadZone ?? PAD_DEAD_ZONE;
  if (held(pad, DPAD_UP)) return "up";
  if (held(pad, DPAD_DOWN)) return "down";
  if (!vertical && held(pad, DPAD_LEFT)) return "left";
  if (!vertical && held(pad, DPAD_RIGHT)) return "right";
  if (options.stick === false) return null;
  const ax = vertical ? 0 : (pad.axes[0] ?? 0);
  const ay = pad.axes[1] ?? 0;
  if (Math.abs(ay) >= Math.abs(ax) && Math.abs(ay) > dz) return ay > 0 ? "down" : "up";
  if (Math.abs(ax) > dz) return ax > 0 ? "right" : "left";
  return null;
}

export const HOLD_SECOND_STEP_MS = 150;
export const HOLD_FAST_START_MS = 250;
export const HOLD_FAST_INTERVAL_MS = 60;
export const HOLD_TURBO_AFTER_MS = 1000;
export const HOLD_TURBO_INTERVAL_MS = 35;

export interface HoldRepeatState<D> {
  /** Direction currently held (null = nothing held). */
  dir: D | null;
  /** When the current hold began. */
  since: number;
  /** Steps emitted during this hold. */
  fired: number;
  /** When the next repeat step is due. */
  nextAt: number;
}

/** Standard-mapping bumpers (the virtual L / R). */
const PAD_LB = 4;
const PAD_RB = 5;

/**
 * Page direction held on a pad RIGHT NOW: left bumper pages up, right bumper
 * pages down. Bumpers only — the left trigger is the host's push-to-talk
 * (virtual PTT) and the right trigger is reserved; they used to page too,
 * which made L2 open the microphone AND page a list.
 */
export function padHeldPage(pad: PadLike): "up" | "down" | null {
  if (held(pad, PAD_LB)) return "up";
  if (held(pad, PAD_RB)) return "down";
  return null;
}

/** True during an auto-repeat (not the initial press). Lists that wrap
 *  around should clamp at the ends while repeating, so holding a direction
 *  stops at the end instead of cycling forever. */
export function isRepeating<D>(state: HoldRepeatState<D>): boolean {
  return state.fired > 1;
}

export function initialHoldState<D>(): HoldRepeatState<D> {
  return { dir: null, since: 0, fired: 0, nextAt: 0 };
}

/**
 * Advance one frame. `dir` is what is held RIGHT NOW (null when released).
 * Returns the new state and whether to emit a step this frame. A direction
 * change is a fresh press (steps immediately, restarts the curve).
 */
export function holdStep<D>(
  state: HoldRepeatState<D>,
  dir: D | null,
  now: number
): { state: HoldRepeatState<D>; fire: boolean } {
  if (dir === null) {
    return { state: initialHoldState<D>(), fire: false };
  }
  if (dir !== state.dir) {
    return {
      state: { dir, since: now, fired: 1, nextAt: now + HOLD_SECOND_STEP_MS },
      fire: true,
    };
  }
  if (now < state.nextAt) {
    return { state, fire: false };
  }

  const fired = state.fired + 1;
  let nextAt: number;
  if (fired === 2) {
    // The buffered step just fired; fast repeat begins at a fixed offset
    // from the press, not from this step.
    nextAt = state.since + HOLD_FAST_START_MS;
  } else {
    const elapsed = now - state.since;
    const interval =
      elapsed >= HOLD_TURBO_AFTER_MS ? HOLD_TURBO_INTERVAL_MS : HOLD_FAST_INTERVAL_MS;
    // Schedule from the previous DUE time, not from this frame: callers
    // poll per animation frame (~16.7ms), and `now + interval` would round
    // every interval up to whole frames (35ms → 50ms). Accumulating keeps
    // the average rate true (one step per call at most). After a stall
    // (hidden tab, long frame) don't owe a burst — resync to now.
    nextAt = state.nextAt + interval;
    if (nextAt < now) nextAt = now + interval;
  }
  return { state: { ...state, fired, nextAt }, fire: true };
}
