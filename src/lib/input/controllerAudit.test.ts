import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findUnreachablePopups } from "./controllerAudit";
import { registerPadRoot } from "./padNavigator";
import { stubLayout } from "./testLayout";

beforeEach(() => stubLayout());
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const POPUP = 'style="position: fixed; z-index: 95"';

describe("findUnreachablePopups (dev controller audit)", () => {
  it("flags an interactive popup-tier surface with no modal role", () => {
    document.body.innerHTML = `<div class="sneaky-popup" ${POPUP}><button>OK</button></div>`;
    expect(findUnreachablePopups()).toEqual(["div.sneaky-popup"]);
  });

  it("passes modals, exempt surfaces, hidden ones, passive ones and low tiers", () => {
    document.body.innerHTML = `
      <div ${POPUP} role="dialog" aria-modal="true"><button>OK</button></div>
      <div ${POPUP} role="menu"><button>Item</button></div>
      <aside ${POPUP} data-pad-skip><button>Close</button></aside>
      <div hidden><div ${POPUP}><button>Later</button></div></div>
      <div ${POPUP}><p>A status banner with nothing to press</p></div>
      <div style="position: fixed; z-index: 60"><button>HUD</button></div>`;
    expect(findUnreachablePopups()).toEqual([]);
  });

  it("passes a surface inside a registered navigator root", () => {
    document.body.innerHTML = `<main id="root"><div ${POPUP}><button>In the player</button></div></main>`;
    const unregister = registerPadRoot({ el: () => document.getElementById("root") });
    expect(findUnreachablePopups()).toEqual([]);
    unregister();
  });
});
