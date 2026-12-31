// padNavigator driven by a fake gamepad in jsdom. jsdom has no layout, so
// each element's box comes from a data-box="x,y,w,h" attribute via stubbed
// getBoundingClientRect/getClientRects; frames are stepped by hand.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachPadNavigator,
  PAD_ADJUST_CLASS,
  PAD_FOCUS_CLASS,
  type PadRootBehavior,
} from "./padNavigator";

type Btn = { pressed: boolean; value: number };
function makePad() {
  const buttons: Btn[] = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  const axes = [0, 0, 0, 0];
  return { buttons, axes };
}

const BTN = { A: 0, B: 1, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

let pad: ReturnType<typeof makePad>;
let frames: FrameRequestCallback[] = [];
let detach: () => void = () => {};
/** Test clock (ms) fed to the navigator's hold-repeat. */
let clock = 0;

function step() {
  const pending = frames;
  frames = [];
  for (const cb of pending) cb(0);
}

/** Press a button for one frame, then release it for one frame. */
function tap(button: number) {
  pad.buttons[button] = { pressed: true, value: 1 };
  step();
  pad.buttons[button] = { pressed: false, value: 0 };
  step();
}

function highlighted(): HTMLElement | null {
  return document.querySelector(`.${PAD_FOCUS_CLASS}`);
}

beforeEach(() => {
  pad = makePad();
  frames = [];
  clock = 0;
  // Layout stubs: boxes from data-box; elements without one have no boxes
  // (like a collapsed <details> body).
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    const [x, y, w, h] = (this.dataset.box ?? "0,0,0,0").split(",").map(Number);
    return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON() {} } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
    this: HTMLElement
  ) {
    return (this.dataset.box ? [{}] : []) as unknown as DOMRectList;
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  detach();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(
  html: string,
  blocked: () => boolean = () => false,
  behavior: () => PadRootBehavior = () => ({}),
) {
  document.body.innerHTML = html;
  const root = document.getElementById("root");
  detach = attachPadNavigator({
    getRoot: () => root,
    getBehavior: behavior,
    isBlocked: blocked,
    getGamepads: () => [pad as unknown as Gamepad],
    requestFrame: (cb) => {
      frames.push(cb);
      return frames.length;
    },
    cancelFrame: () => {},
    now: () => clock,
  });
  step(); // arm (everything released)
}

/** Hold a button for `ms` at 60fps (advancing the clock), then release. */
function hold(button: number, ms: number) {
  pad.buttons[button] = { pressed: true, value: 1 };
  const end = clock + ms;
  while (clock < end) {
    step();
    clock += 1000 / 60;
  }
  pad.buttons[button] = { pressed: false, value: 0 };
  step();
}

function rows(n: number): string {
  return Array.from(
    { length: n },
    (_, i) => `<button id="s${i}" data-box="0,${i * 60},600,50">Story ${i}</button>`
  ).join("");
}

describe("padNavigator", () => {
  it("nothing is highlighted until the pad is used; first press lands on the default", () => {
    mount(`
      <main id="root">
        <button id="back" data-box="0,0,100,30">Back</button>
        <button id="play" data-box="0,100,120,40" data-pad-default>Play</button>
      </main>`);
    expect(highlighted()).toBeNull();
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("play");
  });

  it("D-pad moves spatially, A clicks, edges hold", () => {
    mount(`
      <main id="root">
        <button id="r1" data-box="0,0,600,40">Row 1</button>
        <button id="r2" data-box="0,60,600,40">Row 2</button>
      </main>`);
    const clicked = vi.fn();
    document.getElementById("r2")!.addEventListener("click", clicked);

    tap(BTN.DOWN); // lands on the first target
    expect(highlighted()?.id).toBe("r1");
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("r2");
    tap(BTN.DOWN); // bottom edge: stays
    expect(highlighted()?.id).toBe("r2");
    tap(BTN.A);
    expect(clicked).toHaveBeenCalledOnce();
  });

  it("an open modal traps navigation and gets the highlight", () => {
    mount(`
      <main id="root">
        <button id="behind" data-box="0,0,100,40">Behind</button>
      </main>`);
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("behind");

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML = `
      <button id="d1" data-box="200,200,100,40">One</button>
      <button id="d2" data-box="200,260,100,40" data-pad-default>Two</button>`;
    document.body.appendChild(dialog);
    step(); // idle frame notices the dialog above the highlight
    expect(highlighted()?.id).toBe("d2");
    tap(BTN.UP);
    expect(highlighted()?.id).toBe("d1");
    tap(BTN.UP); // can't escape the dialog to "behind"
    expect(highlighted()?.id).toBe("d1");
  });

  it("B clicks the scope's data-pad-back, else dispatches Escape", () => {
    mount(`
      <main id="root">
        <button id="back" data-box="0,0,100,30" data-pad-back>Back</button>
      </main>`);
    const backClick = vi.fn();
    document.getElementById("back")!.addEventListener("click", backClick);
    tap(BTN.B);
    expect(backClick).toHaveBeenCalledOnce();

    // No data-pad-back in scope → B falls back to an Escape keydown.
    document.getElementById("back")!.removeAttribute("data-pad-back");
    const esc = vi.fn();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && esc();
    window.addEventListener("keydown", onKey);
    tap(BTN.B);
    window.removeEventListener("keydown", onKey);
    expect(esc).toHaveBeenCalledOnce();
    expect(backClick).toHaveBeenCalledOnce(); // not clicked again
  });

  it("a button held at attach time does not fire until released", () => {
    document.body.innerHTML = `
      <main id="root"><button id="b" data-box="0,0,100,40">B</button></main>`;
    const clicked = vi.fn();
    document.getElementById("b")!.addEventListener("click", clicked);
    pad.buttons[BTN.A] = { pressed: true, value: 1 }; // held from the story
    const root = document.getElementById("root");
    detach = attachPadNavigator({
      getRoot: () => root,
      getGamepads: () => [pad as unknown as Gamepad],
      requestFrame: (cb) => {
        frames.push(cb);
        return frames.length;
      },
      cancelFrame: () => {},
      now: () => 0,
    });
    step();
    step();
    expect(clicked).not.toHaveBeenCalled();
    expect(highlighted()).toBeNull();
  });

  it("stands down while blocked (an overlay panel owns input)", () => {
    let blocked = true;
    mount(
      `<main id="root"><button id="b" data-box="0,0,100,40">B</button></main>`,
      () => blocked
    );
    tap(BTN.DOWN);
    expect(highlighted()).toBeNull();
    blocked = false;
    step(); // re-arm
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("b");
  });

  it("disabled and layout-less (collapsed) elements are skipped", () => {
    mount(`
      <main id="root">
        <button id="a" data-box="0,0,100,40">A</button>
        <button id="dis" data-box="0,60,100,40" disabled>Disabled</button>
        <button id="hidden">Hidden (no box)</button>
        <button id="c" data-box="0,120,100,40">C</button>
      </main>`);
    tap(BTN.DOWN);
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("c");
  });

  // --- Re-landing after the pressed element vanishes (live report:
  // "every button on page 2 resets to the default Continue position").

  it("in-place re-render stays in the section (toggle → spoiler warning)", () => {
    mount(`
      <main id="root">
        <button id="play" data-box="0,0,120,40" data-pad-default>Play</button>
        <div id="cast">
          <button id="toggle" data-box="0,100,200,30">Customize characters ▾</button>
        </div>
      </main>`);
    const cast = document.getElementById("cast")!;
    document.getElementById("toggle")!.addEventListener("click", () => {
      cast.innerHTML = `
        <button id="show" data-box="20,140,150,30">Show characters</button>
        <button id="keep" data-box="190,140,150,30">Keep the surprise</button>`;
    });

    tap(BTN.DOWN); // lands on Play (default)
    tap(BTN.DOWN); // → toggle
    expect(highlighted()?.id).toBe("toggle");
    tap(BTN.A); // toggle replaced; idle frame re-lands
    expect(highlighted()?.id).toBe("show"); // NOT back to Play
  });

  it("revealed content below wins; a collapse returns to what's above", () => {
    mount(`
      <main id="root">
        <button id="play" data-box="0,0,120,40" data-pad-default>Play</button>
        <div id="cast">
          <button id="show" data-box="20,140,150,30">Show characters</button>
          <button id="keep" data-box="190,140,150,30">Keep the surprise</button>
        </div>
      </main>`);
    const cast = document.getElementById("cast")!;
    const collapsed = `<button id="toggle" data-box="0,100,200,30">Customize characters ▾</button>`;
    const revealed = `
      <button id="toggle-open" data-box="0,100,200,30">Customize characters ▴</button>
      <button id="row1" data-box="0,140,600,80">GUARD — Dee</button>
      <button id="row2" data-box="0,230,600,80">PRISONER_A — Vale</button>`;
    document.getElementById("show")!.addEventListener("click", () => {
      cast.innerHTML = revealed;
    });
    document.getElementById("keep")!.addEventListener("click", () => {
      cast.innerHTML = collapsed;
    });

    // "Show characters" → the first cast row (below), not the ▴ toggle above.
    tap(BTN.DOWN);
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("show");
    tap(BTN.A);
    expect(highlighted()?.id).toBe("row1");

    // Reset the section to the warning and take the other branch:
    // "Keep the surprise" collapses → only the toggle (above) remains.
    cast.innerHTML = `
      <button id="show2" data-box="20,140,150,30">Show characters</button>
      <button id="keep2" data-box="190,140,150,30">Keep the surprise</button>`;
    document.getElementById("keep2")!.addEventListener("click", () => {
      cast.innerHTML = collapsed;
    });
    step(); // row1 vanished → re-land inside the section
    tap(BTN.RIGHT);
    expect(highlighted()?.id).toBe("keep2");
    tap(BTN.A);
    expect(highlighted()?.id).toBe("toggle");
  });

  it("closing a dialog returns the highlight to the element that opened it", () => {
    mount(`
      <main id="root">
        <button id="play" data-box="0,0,120,40" data-pad-default>Play</button>
        <button id="row" data-box="0,100,600,80">GUARD — Dee (Change ›)</button>
      </main>`);
    let dialog: HTMLElement | null = null;
    document.getElementById("row")!.addEventListener("click", () => {
      dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.innerHTML = `<button id="pick" data-box="300,300,200,40" data-pad-default>Sarah</button>`;
      document.body.appendChild(dialog);
      document.getElementById("pick")!.addEventListener("click", () => dialog!.remove());
    });

    tap(BTN.DOWN);
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("row");
    tap(BTN.A); // opens the picker → highlight jumps in
    expect(highlighted()?.id).toBe("pick");
    tap(BTN.A); // pick closes the picker → back to the row, not Play
    expect(highlighted()?.id).toBe("row");
  });

  it("a whole-screen change lands on the new screen's default", () => {
    mount(`
      <main id="root">
        <section id="screen1">
          <button id="story" data-box="0,100,600,60">The New Guard</button>
        </section>
      </main>`);
    const root = document.getElementById("root")!;
    document.getElementById("story")!.addEventListener("click", () => {
      root.innerHTML = `
        <button id="back" data-box="0,0,100,30">← Stories</button>
        <button id="cont" data-box="0,200,120,40" data-pad-default>Continue</button>`;
    });
    tap(BTN.DOWN);
    tap(BTN.A);
    expect(highlighted()?.id).toBe("cont");
  });

  it("B's synthetic Escape does not switch the highlight off (stays controller)", () => {
    mount(`<main id="root"><button id="b" data-box="0,0,100,40">B</button></main>`);
    tap(BTN.DOWN);
    tap(BTN.B); // no data-pad-back → dispatches Escape (reads as keyboard)
    expect(document.documentElement.getAttribute("data-input-method")).toBe("controller");
  });

  // --- Hold-to-repeat + paging (spec: buffered second step, then
  // fast repeat; triggers page).

  it("a quick tap moves one row; holding scrolls fast through a long list", () => {
    mount(`<main id="root">${rows(60)}</main>`);
    tap(BTN.DOWN); // lands on s0
    expect(highlighted()?.id).toBe("s0");

    hold(BTN.DOWN, 100); // a tap-length press: exactly one step
    expect(highlighted()?.id).toBe("s1");

    hold(BTN.DOWN, 200); // brief hold: the buffered second step
    expect(highlighted()?.id).toBe("s3");

    hold(BTN.DOWN, 1200); // long hold: fast repeat → turbo
    const idx = Number(highlighted()!.id.slice(1));
    expect(idx).toBeGreaterThan(20);
  });

  it("the stick repeats on exactly the same curve as the D-pad", () => {
    // D-pad hold from s0.
    mount(`<main id="root">${rows(60)}</main>`);
    tap(BTN.DOWN);
    hold(BTN.DOWN, 1200);
    const viaDpad = Number(highlighted()!.id.slice(1));
    detach();

    // Same-length stick hold from s0.
    clock = 0;
    mount(`<main id="root">${rows(60)}</main>`);
    tap(BTN.DOWN);
    pad.axes[1] = 0.9;
    const end = clock + 1200;
    while (clock < end) {
      step();
      clock += 1000 / 60;
    }
    pad.axes[1] = 0;
    step();
    const viaStick = Number(highlighted()!.id.slice(1));

    expect(viaStick).toBe(viaDpad);
    expect(viaStick).toBeGreaterThanOrEqual(18); // ~1.2s moves ~20 rows
  });

  it("bumpers page by about a screenful; triggers don't", () => {
    // jsdom window.innerHeight = 768 → page ≈ 614px ≈ 11 rows of 60px.
    mount(`<main id="root">${rows(60)}</main>`);
    tap(BTN.DOWN); // s0
    tap(5); // RB → page down
    expect(highlighted()?.id).toBe("s11");
    tap(5); // RB → page down again
    expect(highlighted()?.id).toBe("s22");
    tap(7); // RT → reserved, no paging
    tap(6); // LT → push-to-talk, no paging
    expect(highlighted()?.id).toBe("s22");
    tap(4); // LB → page up
    expect(highlighted()?.id).toBe("s11");
  });

  it("detach removes the highlight", () => {
    mount(`<main id="root"><button id="b" data-box="0,0,100,40">B</button></main>`);
    tap(BTN.DOWN);
    expect(highlighted()).not.toBeNull();
    detach();
    detach = () => {};
    expect(highlighted()).toBeNull();
  });
});

describe("value controls: A adjusts, the D-pad changes the value", () => {
  it("a slider steps right/left, fires input + change, and A leaves adjust mode", () => {
    mount(`
      <main id="root">
        <input id="vol" type="range" min="0" max="10" step="1" value="5" data-box="0,0,200,20" />
        <button id="next" data-box="0,100,100,30">Next</button>
      </main>`);
    const vol = document.getElementById("vol") as HTMLInputElement;
    const changes: string[] = [];
    vol.addEventListener("input", () => changes.push(`input:${vol.value}`));
    vol.addEventListener("change", () => changes.push(`change:${vol.value}`));
    tap(BTN.DOWN); // lands on the slider (first target)
    expect(highlighted()?.id).toBe("vol");
    tap(BTN.A); // enter adjust mode
    expect(vol.classList.contains(PAD_ADJUST_CLASS)).toBe(true);
    tap(BTN.RIGHT);
    tap(BTN.RIGHT);
    tap(BTN.LEFT);
    expect(vol.value).toBe("6");
    expect(changes).toContain("change:7");
    tap(BTN.DOWN); // still adjusting: down = less, no navigation
    expect(vol.value).toBe("5");
    expect(highlighted()?.id).toBe("vol");
    tap(BTN.A); // leave
    expect(vol.classList.contains(PAD_ADJUST_CLASS)).toBe(false);
    tap(BTN.DOWN); // navigation again
    expect(highlighted()?.id).toBe("next");
  });

  it("a dropdown steps its options; B also leaves adjust mode", () => {
    mount(`
      <main id="root">
        <select id="pick" data-box="0,0,200,30">
          <option>a</option><option>b</option><option>c</option>
        </select>
      </main>`);
    const pick = document.getElementById("pick") as HTMLSelectElement;
    const changed = vi.fn();
    pick.addEventListener("change", changed);
    tap(BTN.DOWN);
    tap(BTN.A);
    tap(BTN.RIGHT);
    tap(BTN.RIGHT);
    tap(BTN.RIGHT); // clamps at the last option
    expect(pick.value).toBe("c");
    expect(changed).toHaveBeenCalledTimes(2);
    tap(BTN.B);
    expect(pick.classList.contains(PAD_ADJUST_CLASS)).toBe(false);
  });
});

describe("play-root behavior", () => {
  const play = (onAcceptUnlit: () => void, extra: PadRootBehavior = {}) => () => ({
    landOnLoss: false,
    backClears: true,
    onAcceptUnlit,
    ...extra,
  });

  it("A with nothing lit calls onAcceptUnlit; a lit button takes A; B clears", () => {
    const advance = vi.fn();
    const clicked = vi.fn();
    mount(
      `<main id="root"><button id="c" data-box="0,0,100,30" data-pad-default>Choice</button></main>`,
      () => false,
      play(advance),
    );
    document.getElementById("c")!.addEventListener("click", clicked);
    tap(BTN.A);
    expect(advance).toHaveBeenCalledOnce();
    expect(highlighted()).toBeNull(); // A never lights anything
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("c");
    tap(BTN.A);
    expect(clicked).toHaveBeenCalledOnce();
    expect(advance).toHaveBeenCalledOnce();
    tap(BTN.B);
    expect(highlighted()).toBeNull();
    tap(BTN.A);
    expect(advance).toHaveBeenCalledTimes(2);
  });

  it("a vanished highlight clears instead of re-landing; inert ignores moves", () => {
    let inert = false;
    mount(
      `<main id="root"><div id="list"><button id="c1" data-box="0,0,100,30">One</button></div></main>`,
      () => false,
      play(() => {}, { get inert() { return inert; } }),
    );
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("c1");
    document.getElementById("list")!.innerHTML = `<button id="c2" data-box="0,0,100,30">Two</button>`;
    step();
    step();
    expect(highlighted()).toBeNull(); // new choices start unlit
    inert = true;
    tap(BTN.DOWN);
    expect(highlighted()).toBeNull();
  });

  // Reported: while a line was generating the player moved the light across
  // the choices; when the generation finished the choice list re-rendered
  // and the light was lost. Only a NEW set of options may reset it.
  it("a re-render of the same options keeps the light; a new set clears it", () => {
    mount(
      `<main id="root"><div id="list">
        <button id="a" data-pad-key="choice:0:Pay up" data-box="0,0,100,30" data-pad-default>Pay up</button>
        <button id="b" data-pad-key="choice:1:Walk away" data-box="0,50,100,30">Walk away</button>
      </div></main>`,
      () => false,
      play(() => {}),
    );
    tap(BTN.DOWN); // lands on the first choice
    tap(BTN.DOWN); // moves to "Walk away"
    expect(highlighted()?.id).toBe("b");

    // The generation finishes: the same options are rebuilt as new elements.
    document.getElementById("list")!.innerHTML = `
      <button id="a2" data-pad-key="choice:0:Pay up" data-box="0,0,100,30" data-pad-default>Pay up</button>
      <button id="b2" data-pad-key="choice:1:Walk away" data-box="0,50,100,30">Walk away</button>`;
    step();
    step();
    expect(highlighted()?.id).toBe("b2"); // still on "Walk away"

    // A genuinely new set of options: different keys → unlit.
    document.getElementById("list")!.innerHTML = `
      <button id="c" data-pad-key="choice:0:Run" data-box="0,0,100,30" data-pad-default>Run</button>`;
    for (let i = 0; i < 100; i++) step();
    expect(highlighted()).toBeNull();
  });

  it("the list can vanish for a few frames before the same options return", () => {
    mount(
      `<main id="root"><div id="list"><button id="a" data-pad-key="k" data-box="0,0,100,30">A</button></div></main>`,
      () => false,
      play(() => {}),
    );
    tap(BTN.DOWN);
    document.getElementById("list")!.innerHTML = "";
    for (let i = 0; i < 5; i++) step();
    expect(highlighted()).toBeNull();
    document.getElementById("list")!.innerHTML = `<button id="a2" data-pad-key="k" data-box="0,0,100,30">A</button>`;
    step();
    expect(highlighted()?.id).toBe("a2");
  });

  it("data-pad-skip elements are never visited", () => {
    mount(`
      <main id="root">
        <button id="menu" data-pad-skip data-box="0,0,40,40">≡</button>
        <input id="field" type="text" data-pad-skip data-box="0,50,200,30" />
        <button id="send" data-box="0,100,80,30">Send</button>
      </main>`);
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("send");
    tap(BTN.UP);
    expect(highlighted()?.id).toBe("send");
  });

  it("a hidden (kept-mounted) dialog does not trap navigation", () => {
    mount(`
      <main id="root"><button id="here" data-box="0,0,100,30">Here</button></main>
      <div hidden><div role="dialog" aria-modal="true"><button id="trap" data-box="0,100,100,30">Trap</button></div></div>`);
    tap(BTN.DOWN);
    expect(highlighted()?.id).toBe("here");
  });
});
