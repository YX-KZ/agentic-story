/**
 * Input scopes — the seam the game.js host will hand each game instance as
 * `ctx.input`. Built
 * now, NOT yet published: nothing puts it on `window.AgenticStory` until the
 * game host ships (that is extension API surface with its own sign-off).
 *
 * A scope owns one container element. Through it a game:
 * - `claim()`s the virtual controller and gets plain values only — button
 *   edges by virtual name (`onButton`) and/or a per-frame snapshot
 *   (`onFrame`: held buttons as an array + stick axes) for action games;
 * - never sees the host's buttons (MENU, PTT, VIEW) — pause/menu, the mic
 *   and hide-UI stay the host's;
 * - can take the FOREGROUND, making its container the navigator's root, so
 *   DOM UI the game draws (buttons, its own aria-modal dialogs) is
 *   pad-navigable for free under the controller contract.
 *
 * `dispose()` releases everything the scope took — the host calls it when
 * the instance is disposed or crashes, so a dead game can never hold the pad.
 */

import {
  claimController as defaultClaim,
  HOST_BUTTONS,
  type ControllerClaim,
  type PadFrame,
  type VirtualButton,
} from "./controllerInput";
import { registerPadRoot as defaultRegisterRoot, type PadRoot } from "./padNavigator";

/** What a game sees each frame: plain values, no host buttons. */
export interface GameInputFrame {
  held: VirtualButton[];
  axes: { lx: number; ly: number; rx: number; ry: number };
}

export interface GameInputClaim {
  onButton?: (name: VirtualButton, edge: "down" | "up") => void;
  onFrame?: (frame: GameInputFrame) => void;
  /** Defaults to the scope's container. Under an open popup the claim
   *  stands down unless this element is inside that popup. */
  scope?: HTMLElement;
}

export interface InputScope {
  /** Take the controller; returns the release. */
  claim(claim: GameInputClaim): () => void;
  /** Make the container the navigator's root; returns the release. */
  foreground(): () => void;
  /** Release every claim and the foreground (dispose / crash). */
  dispose(): void;
}

export interface InputScopeDeps {
  claimController?: (claim: ControllerClaim) => () => void;
  registerPadRoot?: (root: PadRoot) => () => void;
}

const notHost = (b: VirtualButton) => !HOST_BUTTONS.has(b);

export function createInputScope(container: HTMLElement, deps: InputScopeDeps = {}): InputScope {
  const claimController = deps.claimController ?? defaultClaim;
  const registerPadRoot = deps.registerPadRoot ?? defaultRegisterRoot;
  const releases = new Set<() => void>();
  let disposed = false;

  function track(release: () => void): () => void {
    const once = () => {
      if (!releases.delete(once)) return;
      release();
    };
    releases.add(once);
    return once;
  }

  return {
    claim(game) {
      if (disposed) return () => {};
      const scopeEl = game.scope ?? container;
      return track(
        claimController({
          raw: true,
          scope: () => scopeEl,
          onFrame: (f: PadFrame) => {
            if (game.onButton) {
              for (const b of f.pressed) if (notHost(b)) game.onButton(b, "down");
              for (const b of f.released) if (notHost(b)) game.onButton(b, "up");
            }
            game.onFrame?.({ held: [...f.held].filter(notHost), axes: { ...f.axes } });
          },
        }),
      );
    },
    foreground() {
      if (disposed) return () => {};
      return track(registerPadRoot({ el: () => container }));
    },
    dispose() {
      disposed = true;
      for (const release of [...releases]) release();
    },
  };
}
