/**
 * W3C Gamepad API polyfill backed by the Rust gilrs bridge (macOS/Linux).
 *
 * WKWebView and WebKitGTK don't expose `navigator.getGamepads()`; the Rust
 * side (`src-tauri/src/gamepad.rs`) reads pads at the HID/evdev level and
 * emits their state as Tauri events, and this module mirrors them into the
 * standard surface — `navigator.getGamepads()` plus window
 * `gamepadconnected`/`gamepaddisconnected` events — so every consumer
 * (WordWheel, inputModality, wheel-tester) works unchanged.
 *
 * Installs ONLY when the native API is missing AND we're inside Tauri: on
 * Windows WebView2 (Chromium — native API, rumble included) and in plain
 * browsers this is a no-op. That feature-detect is the whole
 * no-double-source mechanism — exactly one implementation ever feeds
 * `navigator.getGamepads()`.
 *
 * Out of scope: rumble (`vibrationActuator` is null — gilrs has no macOS
 * force-feedback backend; Windows doesn't need us for it).
 */

import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "$lib/bridge";

interface BridgeButton {
  pressed: boolean;
  value: number;
}

interface BridgePad {
  index: number;
  id: string;
  connected: boolean;
  buttons: BridgeButton[];
  axes: number[];
}

interface BridgeStatePayload {
  pads: (BridgePad | null)[];
}

interface BridgeDisconnectedPayload {
  index: number;
  id: string;
}

let installed = false;
/** Frozen spec-shaped snapshots, W3C slot-indexed (null = empty slot). */
let pads: (Gamepad | null)[] = [];
/** Resolves once all three event listeners are attached (exposed for tests). */
let wired: Promise<void> | null = null;

/** True iff the polyfill installed (i.e. this webview had no native API). */
export function gamepadBridgeActive(): boolean {
  return installed;
}

/** Test-only: await the async listener wiring kicked off by install. */
export function _gamepadBridgeWired(): Promise<void> {
  return wired ?? Promise.resolve();
}

/** Test-only teardown: uninstall the polyfill and clear mirror state. */
export function _resetGamepadBridgeForTests(): void {
  if (installed) {
    delete (navigator as { getGamepads?: unknown }).getGamepads;
  }
  installed = false;
  pads = [];
  wired = null;
}

function toGamepad(pad: BridgePad): Gamepad {
  return Object.freeze({
    id: pad.id,
    index: pad.index,
    connected: pad.connected,
    mapping: "standard",
    timestamp: performance.now(),
    axes: Object.freeze([...pad.axes]),
    buttons: Object.freeze(
      pad.buttons.map((b) =>
        Object.freeze({ pressed: b.pressed, touched: b.pressed, value: b.value })
      )
    ),
    vibrationActuator: null,
    hapticActuators: [],
  }) as unknown as Gamepad;
}

/** `GamepadEvent` doesn't exist where the native API is absent — the classic
 * polyfill trick is a plain Event carrying a `gamepad` property. */
function dispatchPadEvent(type: "gamepadconnected" | "gamepaddisconnected", pad: Gamepad): void {
  const ev = new Event(type);
  (ev as Event & { gamepad: Gamepad }).gamepad = pad;
  window.dispatchEvent(ev);
}

function onConnected(pad: BridgePad): void {
  const snapshot = toGamepad(pad);
  while (pads.length <= pad.index) pads.push(null);
  pads[pad.index] = snapshot;
  dispatchPadEvent("gamepadconnected", snapshot);
}

function onDisconnected(payload: BridgeDisconnectedPayload): void {
  const last = pads[payload.index];
  pads[payload.index] = null;
  if (last) {
    // Re-wrap with connected:false so listeners see the final state.
    dispatchPadEvent(
      "gamepaddisconnected",
      Object.freeze({ ...last, connected: false }) as unknown as Gamepad
    );
  }
}

function onState(payload: BridgeStatePayload): void {
  pads = payload.pads.map((p) => (p ? toGamepad(p) : null));
}

/**
 * Install the polyfill. Synchronous decision + API install (so probes that
 * run right after see the final answer); the Tauri event listeners attach
 * asynchronously — until then `getGamepads()` returns `[]`, which correctly
 * reads as "no pads yet".
 *
 * Call once, from the root layout's script body (before any page effect or
 * `initInputModality()` probe runs).
 */
export function installGamepadBridge(): void {
  if (installed) return;
  if (typeof navigator === "undefined" || typeof window === "undefined") return;
  // Native API present (Windows WebView2, plain browsers, or a future WebKit
  // that ships it) — that implementation wins; never stack a second source.
  if (typeof navigator.getGamepads === "function") return;
  if (!isTauriRuntime()) return;

  Object.defineProperty(navigator, "getGamepads", {
    value: () => pads.slice(),
    configurable: true,
  });
  installed = true;

  wired = Promise.all([
    listen<BridgePad>("gamepad-connected", (e) => onConnected(e.payload)),
    listen<BridgeDisconnectedPayload>("gamepad-disconnected", (e) => onDisconnected(e.payload)),
    listen<BridgeStatePayload>("gamepad-state", (e) => onState(e.payload)),
  ]).then(
    () => undefined,
    (err) => {
      console.warn("[gamepadBridge] Failed to attach Tauri event listeners:", err);
    }
  );
}
