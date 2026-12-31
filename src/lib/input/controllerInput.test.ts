import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createControllerHub,
  readPadFrame,
  type ControllerAction,
  type ControllerDeps,
  type PadFrame,
} from "./controllerInput";

type Btn = { pressed: boolean; value: number };
let pad: { buttons: Btn[]; axes: number[] };
let frames: FrameRequestCallback[] = [];
let clock = 0;

let modal: Element | null = null;

function hub(extra: Partial<ControllerDeps> = {}) {
  return createControllerHub({
    modalScope: () => modal,
    onActivity: () => {},
    ...extra,
    getGamepads: () => [pad as unknown as Gamepad],
    requestFrame: (cb) => {
      frames.push(cb);
      return frames.length;
    },
    cancelFrame: () => {},
    now: () => clock,
  });
}

function step() {
  const pending = frames;
  frames = [];
  for (const cb of pending) cb(0);
  clock += 1000 / 60;
}

function press(i: number, on = true) {
  pad.buttons[i] = { pressed: on, value: on ? 1 : 0 };
}

function tap(i: number) {
  press(i);
  step();
  press(i, false);
  step();
}

beforeEach(() => {
  pad = { buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, 0, 0] };
  frames = [];
  clock = 0;
  modal = null;
});

describe("controller hub", () => {
  it("delivers semantic actions to the claimer", () => {
    const h = hub();
    const got: ControllerAction[] = [];
    h.claim({ onAction: (a) => got.push(a) });
    step(); // arm
    tap(13); // D-pad down
    tap(0); // A
    tap(1); // B
    tap(5); // RB
    tap(7); // RT — reserved: never pages
    tap(6); // LT — host push-to-talk: never pages
    expect(got.map((a) => a.type + ("dir" in a ? `:${a.dir}` : ""))).toEqual([
      "move:down",
      "accept",
      "back",
      "page:down",
    ]);
  });

  it("only the TOPMOST claim receives input; releasing hands it back", () => {
    const h = hub();
    const below = vi.fn();
    const above = vi.fn();
    h.claim({ onAction: below });
    step();
    const releaseAbove = h.claim({ onAction: above });
    step(); // owner change → re-arm frame
    tap(0);
    expect(above).toHaveBeenCalledOnce();
    expect(below).not.toHaveBeenCalled();

    releaseAbove();
    step(); // owner change back → re-arm
    tap(0);
    expect(below).toHaveBeenCalledOnce();
  });

  it("a press held across an ownership change never leaks into the new owner", () => {
    const h = hub();
    const menu = vi.fn();
    h.claim({ onAction: vi.fn() });
    step();
    press(0); // A held down while a menu opens over the surface
    step();
    h.claim({ onAction: menu });
    step();
    step();
    expect(menu).not.toHaveBeenCalled(); // still held — disarmed
    press(0, false);
    step(); // released → armed
    tap(0);
    expect(menu).toHaveBeenCalledOnce(); // a NEW press works
  });

  it("vertical claims ignore left/right; blocked claims drop input", () => {
    const h = hub();
    const got = vi.fn();
    let blocked = false;
    h.claim({ onAction: got, axes: "vertical", isBlocked: () => blocked });
    step();
    tap(15); // D-pad right
    expect(got).not.toHaveBeenCalled();
    blocked = true;
    tap(13);
    expect(got).not.toHaveBeenCalled();
    blocked = false;
    step(); // re-arm
    tap(13);
    expect(got).toHaveBeenCalledWith({ type: "move", dir: "down", repeating: false });
  });

  it("stops delivering to a claim that releases itself mid-frame", () => {
    const h = hub();
    const got: string[] = [];
    let release = () => {};
    release = h.claim({
      onAction: (a) => {
        got.push(a.type);
        if (a.type === "accept") release(); // accept closes this surface
      },
    });
    step();
    // A and B pressed on the same frame: B must not reach the closed menu.
    press(0);
    press(1);
    step();
    expect(got).toEqual(["accept"]);
  });

  it("a stick: false claim ignores the left stick but still reads the D-pad", () => {
    const h = hub();
    const got: string[] = [];
    h.claim({ onAction: (a) => got.push(a.type + ("dir" in a ? `:${a.dir}` : "")), stick: false });
    step(); // arm
    pad.axes = [0, 0.9]; // stick down — the wheel's business, not ours
    step();
    step();
    pad.axes = [0, 0];
    step();
    expect(got).toEqual([]);
    tap(13); // D-pad down
    expect(got).toEqual(["move:down"]);
  });

  it("idle frames reach the owner; the poll stops when nothing is claimed", () => {
    const h = hub();
    const idle = vi.fn();
    const release = h.claim({ onAction: vi.fn(), onIdleFrame: idle });
    step(); // arm
    step();
    expect(idle).toHaveBeenCalled();
    release();
    step();
    expect(frames).toHaveLength(0); // no loop left running
  });
});

describe("ownership tiers", () => {
  it("a blocked top claim falls through to the next one down", () => {
    const h = hub();
    const below = vi.fn();
    const above = vi.fn();
    let blocked = true;
    h.claim({ onAction: below });
    h.claim({ onAction: above, isBlocked: () => blocked });
    step(); // arm (owner = below)
    tap(0);
    expect(below).toHaveBeenCalledOnce();
    expect(above).not.toHaveBeenCalled();

    blocked = false;
    step(); // owner change → re-arm
    tap(0);
    expect(above).toHaveBeenCalledOnce();
    expect(below).toHaveBeenCalledOnce();
  });

  it("under an open modal only claims scoped inside it (or the navigator) are eligible", () => {
    document.body.innerHTML = `<div id="page"></div><div id="dlg" role="dialog" aria-modal="true"><div id="inside"></div></div>`;
    const page = document.getElementById("page")!;
    const dlg = document.getElementById("dlg")!;
    const inside = document.getElementById("inside")!;
    const h = hub();
    const navigator = vi.fn();
    const pageSurface = vi.fn();
    const dialogSurface = vi.fn();
    h.claim({ onAction: navigator, followsModal: true });
    h.claim({ onAction: dialogSurface, scope: () => inside });
    h.claim({ onAction: pageSurface, scope: () => page }); // topmost, but page-level

    step(); // no modal: the topmost claim owns
    tap(0);
    expect(pageSurface).toHaveBeenCalledOnce();

    modal = dlg; // a popup opens — it outranks the page surface with no wiring
    step();
    tap(0);
    expect(dialogSurface).toHaveBeenCalledOnce();
    expect(pageSurface).toHaveBeenCalledOnce();

    modal = document.createElement("div"); // a different popup: nobody's scope
    step();
    tap(0);
    expect(navigator).toHaveBeenCalledOnce(); // the navigator follows any modal
    document.body.innerHTML = "";
  });

  it("raw claims get every frame: axes always, edges only once armed, never host buttons", () => {
    const h = hub();
    const seen: PadFrame[] = [];
    press(0); // ACTION held as the surface mounts
    pad.axes = [0.8, 0, 0, 0];
    h.claim({ raw: true, onFrame: (f) => seen.push(f) });
    step();
    expect(seen.at(-1)!.axes.lx).toBe(0.8); // aim flows before arming
    expect(seen.at(-1)!.pressed.size).toBe(0);
    press(0, false);
    step(); // released → armed (the held stick doesn't block a raw claim)
    tap(2); // BTN1
    expect(seen.some((f) => f.pressed.has("BTN1"))).toBe(true);
    tap(9); // MENU — host only
    tap(6); // PTT — host only
    expect(seen.some((f) => f.pressed.has("MENU") || f.pressed.has("PTT"))).toBe(false);
  });

  it("host globals fire whoever owns the pad; a release always follows its press", () => {
    const h = hub();
    const owner = vi.fn();
    const onPress = vi.fn();
    const onRelease = vi.fn();
    let enabled = true;
    h.claim({ onAction: owner });
    h.bindGlobal({ button: "PTT", onPress, onRelease, isEnabled: () => enabled });
    step();
    press(6);
    step();
    expect(onPress).toHaveBeenCalledOnce();
    enabled = false; // disabling mid-hold must not strand the mic open
    press(6, false);
    step();
    expect(onRelease).toHaveBeenCalledOnce();
    tap(6); // disabled: no new press
    expect(onPress).toHaveBeenCalledOnce();
    expect(owner).not.toHaveBeenCalled(); // LT never becomes a claim action
  });

  it("unbinding a global mid-hold delivers the release", () => {
    const h = hub();
    const onRelease = vi.fn();
    const unbind = h.bindGlobal({ button: "MENU", onRelease });
    step();
    press(9);
    step();
    unbind();
    expect(onRelease).toHaveBeenCalledOnce();
  });

  it("reports pad activity (input modality) and keeps running while kept alive", () => {
    const activity = vi.fn();
    const h = hub({ onActivity: activity });
    const undo = h.keepAlive();
    step();
    expect(activity).not.toHaveBeenCalled();
    pad.axes = [0, 0.9, 0, 0];
    step();
    expect(activity).toHaveBeenCalled();
    undo();
    step();
    expect(frames).toHaveLength(0);
  });
});

describe("readPadFrame", () => {
  it("maps the standard layout to virtual buttons with edges", () => {
    const p = (held: number[]) => ({
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.includes(i), value: held.includes(i) ? 1 : 0 })),
      axes: [0, 0, 0, 0],
    });
    const f1 = readPadFrame(p([0, 9, 12]) as unknown as Gamepad, new Set());
    expect([...f1.held].sort()).toEqual(["ACTION", "MENU", "UP"]);
    expect([...f1.pressed].sort()).toEqual(["ACTION", "MENU", "UP"]);
    const f2 = readPadFrame(p([0]) as unknown as Gamepad, f1.held);
    expect([...f2.pressed]).toEqual([]);
    expect([...f2.released].sort()).toEqual(["MENU", "UP"]);
  });

  it("a light trigger pull counts for PTT; no pad releases everything", () => {
    const pad1 = {
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: false, value: i === 6 ? 0.2 : 0 })),
      axes: [0, 0, 0, 0],
    };
    const f = readPadFrame(pad1 as unknown as Gamepad, new Set());
    expect(f.held.has("PTT")).toBe(true);
    const gone = readPadFrame(null, f.held);
    expect(gone.held.size).toBe(0);
    expect(gone.released.has("PTT")).toBe(true);
  });
});
