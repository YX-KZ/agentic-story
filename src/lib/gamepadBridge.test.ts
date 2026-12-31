// gamepadBridge — W3C Gamepad API polyfill fed by the Rust gilrs bridge.
//
// jsdom has no navigator.getGamepads, which is exactly the environment the
// shim targets (WKWebView/WebKitGTK); the "Windows simulation" cases predefine
// a native implementation and assert the shim never stacks a second source.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: Handler) => {
    handlers.set(event, handler);
    return () => handlers.delete(event);
  }),
}));

import {
  installGamepadBridge,
  gamepadBridgeActive,
  _gamepadBridgeWired,
  _resetGamepadBridgeForTests,
} from "./gamepadBridge";

function emit(event: string, payload: unknown): void {
  const handler = handlers.get(event);
  if (!handler) throw new Error(`no listener attached for ${event}`);
  handler({ payload });
}

const PAD = {
  index: 0,
  id: "Test PS4 Pad",
  connected: true,
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  axes: [0, 0, 0, 0],
};

async function installAndWire(): Promise<void> {
  installGamepadBridge();
  await _gamepadBridgeWired();
}

beforeEach(() => {
  (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {};
});

afterEach(() => {
  _resetGamepadBridgeForTests();
  handlers.clear();
  delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
  delete (navigator as { getGamepads?: unknown }).getGamepads;
});

describe("install guards", () => {
  it("installs when the native API is missing (WKWebView/WebKitGTK case)", () => {
    expect(typeof navigator.getGamepads).toBe("undefined");
    installGamepadBridge();
    expect(typeof navigator.getGamepads).toBe("function");
    expect(gamepadBridgeActive()).toBe(true);
    expect(navigator.getGamepads()).toEqual([]);
  });

  it("is a no-op when navigator.getGamepads already exists (Windows WebView2 case)", () => {
    const native = () => [] as (Gamepad | null)[];
    (navigator as { getGamepads?: unknown }).getGamepads = native;
    installGamepadBridge();
    expect(navigator.getGamepads).toBe(native);
    expect(gamepadBridgeActive()).toBe(false);
  });

  it("is a no-op outside the Tauri runtime (plain browser dev)", () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
    installGamepadBridge();
    expect(typeof navigator.getGamepads).toBe("undefined");
    expect(gamepadBridgeActive()).toBe(false);
  });

  it("installs at most once", async () => {
    const { listen } = await import("@tauri-apps/api/event");
    await installAndWire();
    const callsAfterFirst = vi.mocked(listen).mock.calls.length;
    installGamepadBridge();
    expect(vi.mocked(listen).mock.calls.length).toBe(callsAfterFirst);
  });
});

describe("connect / disconnect", () => {
  it("gamepad-connected dispatches a window event and fills the slot", async () => {
    await installAndWire();
    const seen: string[] = [];
    window.addEventListener("gamepadconnected", (e) => {
      seen.push((e as Event & { gamepad: Gamepad }).gamepad.id);
    });

    emit("gamepad-connected", PAD);

    expect(seen).toEqual(["Test PS4 Pad"]);
    const pad = navigator.getGamepads()[0];
    expect(pad).not.toBeNull();
    expect(pad!.id).toBe("Test PS4 Pad");
    expect(pad!.mapping).toBe("standard");
    expect(pad!.connected).toBe(true);
    expect(pad!.buttons).toHaveLength(17);
    expect(pad!.axes).toHaveLength(4);
    expect(Object.isFrozen(pad)).toBe(true);
    expect(typeof pad!.timestamp).toBe("number");
  });

  it("gamepad-disconnected nulls the slot and dispatches with the pad", async () => {
    await installAndWire();
    emit("gamepad-connected", PAD);
    const seen: { id: string; connected: boolean }[] = [];
    window.addEventListener("gamepaddisconnected", (e) => {
      const g = (e as Event & { gamepad: Gamepad }).gamepad;
      seen.push({ id: g.id, connected: g.connected });
    });

    emit("gamepad-disconnected", { index: 0, id: "Test PS4 Pad" });

    expect(seen).toEqual([{ id: "Test PS4 Pad", connected: false }]);
    // W3C keeps the slot, as null.
    expect(navigator.getGamepads()).toEqual([null]);
  });
});

describe("state mirroring", () => {
  it("gamepad-state passes buttons and axes through untouched", async () => {
    await installAndWire();
    const buttons = PAD.buttons.map((b, i) =>
      i === 0 ? { pressed: true, value: 1 } : i === 7 ? { pressed: true, value: 0.3 } : b
    );
    // Signs are already W3C on the Rust side (Y down = +); the shim must not
    // touch values.
    emit("gamepad-state", { pads: [{ ...PAD, buttons, axes: [0.5, -1, 0, 0.25] }] });

    const pad = navigator.getGamepads()[0]!;
    expect(pad.axes).toEqual([0.5, -1, 0, 0.25]);
    expect(pad.buttons[0]).toMatchObject({ pressed: true, touched: true, value: 1 });
    expect(pad.buttons[7]).toMatchObject({ pressed: true, value: 0.3 });
    expect(pad.buttons[1]).toMatchObject({ pressed: false, value: 0 });
  });

  it("gamepad-state with a null slot yields null in getGamepads()", async () => {
    await installAndWire();
    emit("gamepad-state", { pads: [null, { ...PAD, index: 1 }] });
    const pads = navigator.getGamepads();
    expect(pads).toHaveLength(2);
    expect(pads[0]).toBeNull();
    expect(pads[1]!.index).toBe(1);
  });
});
