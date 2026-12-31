import { beforeEach, describe, expect, it, vi } from "vitest";
import { createControllerHub, type ControllerHub } from "./controllerInput";
import { createInputScope, type GameInputFrame } from "./inputScope";

type Btn = { pressed: boolean; value: number };
let pad: { buttons: Btn[]; axes: number[] };
let frames: FrameRequestCallback[] = [];
let hub: ControllerHub;

function step() {
  const pending = frames;
  frames = [];
  for (const cb of pending) cb(0);
}
function set(i: number, on: boolean) {
  pad.buttons[i] = { pressed: on, value: on ? 1 : 0 };
}

beforeEach(() => {
  pad = { buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, 0, 0] };
  frames = [];
  hub = createControllerHub({
    getGamepads: () => [pad as unknown as Gamepad],
    requestFrame: (cb) => (frames.push(cb), frames.length),
    cancelFrame: () => {},
    now: () => 0,
    modalScope: () => null,
    onActivity: () => {},
  });
});

function scope(container = document.createElement("div"), registerPadRoot = vi.fn(() => vi.fn())) {
  return { s: createInputScope(container, { claimController: hub.claim, registerPadRoot }), registerPadRoot };
}

describe("createInputScope (the game.js ctx.input seam)", () => {
  it("delivers button edges by virtual name, never the host's MENU / PTT / VIEW", () => {
    const { s } = scope();
    const edges: string[] = [];
    s.claim({ onButton: (name, edge) => edges.push(`${name}:${edge}`) });
    step(); // arm
    set(2, true); // X → BTN1
    set(9, true); // MENU — host only
    set(6, true); // LT → PTT — host only
    set(8, true); // View/Share → VIEW — host only (hide-UI)
    step();
    set(2, false);
    step();
    expect(edges).toEqual(["BTN1:down", "BTN1:up"]);
  });

  it("gives action games a plain per-frame snapshot (held array + axes)", () => {
    const { s } = scope();
    const seen: GameInputFrame[] = [];
    s.claim({ onFrame: (f) => seen.push(f) });
    pad.axes = [0.5, -1, 0, 0];
    set(0, true);
    set(9, true);
    step();
    const last = seen.at(-1)!;
    expect(Array.isArray(last.held)).toBe(true);
    expect(last.held).toEqual(["ACTION"]);
    expect(last.axes).toEqual({ lx: 0.5, ly: -1, rx: 0, ry: 0 });
  });

  it("dispose releases every claim and the foreground (a dead game never holds the pad)", () => {
    const release = vi.fn();
    const { s, registerPadRoot } = scope(document.createElement("div"), vi.fn(() => release));
    const got = vi.fn();
    s.claim({ onButton: got });
    s.foreground();
    expect(registerPadRoot).toHaveBeenCalledOnce();
    s.dispose();
    expect(release).toHaveBeenCalledOnce();
    step();
    set(0, true);
    step();
    expect(got).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0); // nothing left claiming → loop stopped
    expect(s.claim({ onButton: got })).toBeTypeOf("function"); // inert after dispose
  });

  it("a keyboard (or any) source presses the same virtual buttons", () => {
    const { s } = scope();
    const edges: string[] = [];
    s.claim({ onButton: (name, edge) => edges.push(`${name}:${edge}`) });
    const keys = new Set<"ACTION">();
    hub.addSource({ held: () => keys });
    step();
    keys.add("ACTION");
    step();
    keys.delete("ACTION");
    step();
    expect(edges).toEqual(["ACTION:down", "ACTION:up"]);
  });
});
