// P5d touch — press to preview, orbit to change, release to confirm.
//
// A tap that fires immediately is wrong on the wheel: segment labels wrap but
// can still ellipsize, so a single tap could commit the player to a line they
// never read. A press LIGHTS the segment (the hub shows its full text), sliding
// around the ring moves the highlight, sliding into the hub cancels, and
// lifting confirms — the same hold-preview-release shape as the long-press
// summon, so touch has one grammar. Mouse keeps single-click.
//
// Drives WordWheel directly (no StoryPlayer) so the pointer grammar is tested
// in isolation. jsdom has no layout, so getBoundingClientRect is stubbed to a
// known 200x200 box centered at (100,100) — matching the SVG viewBox, which
// makes the geometry maths read the same as wheel.ts's user units.

import { render, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

import WordWheel from "./WordWheel.svelte";
import { DEFAULT_WHEEL_GEOMETRY, type WheelSegment } from "$lib/wheel";

const SEGMENTS: WheelSegment[] = [
  { position: "right", kind: "say", text: "Sounds good to me.", source: "llm" },
  { position: "up", kind: "say", text: "Take your time. I'm listening.", source: "quoted" },
  { position: "left", kind: "choice", text: "Walk away", source: "choice", choiceIndex: 0 },
  { position: "down", kind: "say", text: "I'm done talking.", source: "quoted" },
];

/** Center of the stubbed 200x200 box. */
const CX = 100;
const CY = 100;
/** Comfortably outside the hub and inside the ring, in the 200-unit box. */
const R = 65;

beforeEach(() => {
  // Every element reports the same 200x200 box; only the wheel root's is read.
  Element.prototype.getBoundingClientRect = vi.fn(
    () => ({ left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  );
  // jsdom doesn't implement pointer capture.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

interface PointAt {
  clientX: number;
  clientY: number;
}

/** A point on the ring at a wheel-convention angle (0 = right, 90 = up). */
function atAngle(deg: number, radius = R): PointAt {
  const rad = (deg * Math.PI) / 180;
  return { clientX: CX + radius * Math.cos(rad), clientY: CY - radius * Math.sin(rad) };
}

function pointer(type: string, wheel: Element, p: PointAt, pointerType = "touch"): void {
  wheel.dispatchEvent(
    new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType, ...p })
  );
}

function mount(onSelect = vi.fn(), props: Record<string, unknown> = {}) {
  const { container } = render(WordWheel, {
    segments: SEGMENTS,
    axes: {},
    onSelect,
    // Open, so a press aims rather than merely summoning.
    forceOpen: true,
    ...props,
  });
  const wheel = container.querySelector(".word-wheel")!;
  return { container, wheel, onSelect };
}

/** Present a connected pad with the given stick vector to the rAF poll. */
function stubPad(x: number, y: number): void {
  (navigator as unknown as { getGamepads: () => unknown[] }).getGamepads = () => [
    { axes: [x, y], buttons: [{ pressed: false }, { pressed: false }] },
  ];
}

const caption = (c: HTMLElement) => c.querySelector(".wheel-caption")?.textContent?.trim() ?? "";

describe("WordWheel touch: press-preview-release", () => {
  it("a press previews the full line in the hub without selecting", async () => {
    const { container, wheel, onSelect } = mount();

    pointer("pointerdown", wheel, atAngle(0)); // right segment
    await waitFor(() => expect(caption(container)).toBe("Sounds good to me."));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("orbiting the ring moves the preview before anything is committed", async () => {
    const { container, wheel, onSelect } = mount();

    pointer("pointerdown", wheel, atAngle(0));
    await waitFor(() => expect(caption(container)).toBe("Sounds good to me."));

    pointer("pointermove", wheel, atAngle(90)); // up
    await waitFor(() => expect(caption(container)).toBe("Take your time. I'm listening."));

    pointer("pointermove", wheel, atAngle(180)); // left
    await waitFor(() => expect(caption(container)).toBe("Walk away"));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("lifting confirms whatever the hub was previewing", async () => {
    const { wheel, onSelect } = mount();

    pointer("pointerdown", wheel, atAngle(0));
    pointer("pointermove", wheel, atAngle(270)); // down
    pointer("pointerup", wheel, atAngle(270));

    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(onSelect.mock.calls[0][0].position).toBe("down");
  });

  it("sliding into the hub cancels — release there selects nothing", async () => {
    const { container, wheel, onSelect } = mount();

    pointer("pointerdown", wheel, atAngle(0));
    await waitFor(() => expect(caption(container)).toBe("Sounds good to me."));

    // Inside innerR — the dead zone.
    pointer("pointermove", wheel, { clientX: CX + 5, clientY: CY + 5 });
    pointer("pointerup", wheel, { clientX: CX + 5, clientY: CY + 5 });

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("a cancelled pointer (call, notification) selects nothing", async () => {
    const { wheel, onSelect } = mount();

    pointer("pointerdown", wheel, atAngle(0));
    pointer("pointercancel", wheel, atAngle(0));
    pointer("pointerup", wheel, atAngle(0));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("the compatibility click after a touch release does not double-fire", async () => {
    const { container, wheel, onSelect } = mount();

    pointer("pointerdown", wheel, atAngle(0));
    pointer("pointerup", wheel, atAngle(0));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));

    // WebKit follows a touch with a synthetic click on the element beneath.
    const seg = container.querySelector('[aria-label="Sounds good to me."]')!;
    seg.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("mouse keeps single-click confirm — the press grammar is touch-only", async () => {
    const { container, wheel, onSelect } = mount();

    // A mouse press must not arm the press flow...
    pointer("pointerdown", wheel, atAngle(0), "mouse");
    pointer("pointerup", wheel, atAngle(0), "mouse");
    expect(onSelect).not.toHaveBeenCalled();

    // ...and the click still confirms directly.
    const seg = container.querySelector('[aria-label="Sounds good to me."]')!;
    seg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
  });

  it("draws NO aiming cursor for touch — the finger is already the position", async () => {
    // The cursor is a proxy for a stick, which has no position on screen. A
    // finger points straight at the wedge and the highlight says which; a
    // second marker trailing it is noise.
    const { container, wheel } = mount();

    pointer("pointerdown", wheel, atAngle(0));
    await waitFor(() => expect(caption(container)).toBe("Sounds good to me."));
    expect(container.querySelector(".stick-dot")).toBeNull();

    pointer("pointermove", wheel, atAngle(90));
    await waitFor(() => expect(caption(container)).toBe("Take your time. I'm listening."));
    expect(container.querySelector(".stick-dot")).toBeNull();
  });

  it("touch has NO idle collapse — a resting finger is not idle", async () => {
    // A finger held on a segment while you read the hub is the opposite of
    // idle, and a finger wandering the ring shouldn't be racing a timer. On
    // touch the wheel closes for one reason only: you let go.
    const { container, wheel } = mount(vi.fn(), { forceOpen: false, idleCollapseMs: 30 });

    // Press summons the collapsed wheel (that first touch never selects), then
    // the drag aims.
    pointer("pointerdown", wheel, atAngle(0));
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).not.toBeNull());
    pointer("pointermove", wheel, atAngle(0));
    await waitFor(() => expect(caption(container)).toBe("Sounds good to me."));

    await new Promise((r) => setTimeout(r, 150)); // well past the timeout
    expect(container.querySelector(".word-wheel.open"), "collapsed under a held finger").not.toBeNull();
    expect(caption(container), "lost the preview it was being read from").toBe(
      "Sounds good to me."
    );
  });

  it("lifting with nothing selected dismisses IMMEDIATELY, not on a timer", async () => {
    // The deliberate "never mind". It must not linger waiting on a timeout —
    // and that includes the press that summoned a collapsed wheel: on touch the
    // wheel exists between press and release, with no open-but-untouched state.
    const { container, wheel } = mount(vi.fn(), { forceOpen: false, idleCollapseMs: 9999 });

    pointer("pointerdown", wheel, atAngle(0));
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).not.toBeNull());

    pointer("pointerup", wheel, atAngle(0)); // released without ever aiming
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).toBeNull());
  });

  it("blank space beyond the rim is no selection, and releasing there dismisses", async () => {
    const { container, wheel, onSelect } = mount(vi.fn(), {
      forceOpen: false,
      idleCollapseMs: 9999,
    });

    pointer("pointerdown", wheel, atAngle(0));
    pointer("pointermove", wheel, atAngle(0)); // on the ring
    await waitFor(() => expect(caption(container)).toBe("Sounds good to me."));

    // Past outerR — off the wheel entirely.
    pointer("pointermove", wheel, atAngle(0, DEFAULT_WHEEL_GEOMETRY.outerR + 20));
    await waitFor(() => expect(caption(container)).toBe(""));

    pointer("pointerup", wheel, atAngle(0, DEFAULT_WHEEL_GEOMETRY.outerR + 20));
    expect(onSelect).not.toHaveBeenCalled();
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).toBeNull());
  });

  it("ticks the haptics once per selection CHANGE, not per move event", async () => {
    // Detent feel: the ring should feel like it has notches. Firing on every
    // pointermove would be a continuous buzz instead.
    const vibrate = vi.fn(() => true);
    (navigator as unknown as { vibrate: () => boolean }).vibrate = vibrate;
    const { wheel } = mount();

    pointer("pointerdown", wheel, atAngle(0)); // onto `right`
    await waitFor(() => expect(vibrate).toHaveBeenCalledTimes(0)); // down isn't a move
    pointer("pointermove", wheel, atAngle(0));
    expect(vibrate).toHaveBeenCalledTimes(0); // same wedge as the press

    pointer("pointermove", wheel, atAngle(5)); // still `right`
    pointer("pointermove", wheel, atAngle(10));
    expect(vibrate, "moving WITHIN a wedge must not tick").toHaveBeenCalledTimes(0);

    pointer("pointermove", wheel, atAngle(90)); // crossed into `up`
    expect(vibrate).toHaveBeenCalledTimes(1);

    pointer("pointermove", wheel, atAngle(180)); // into `left`
    expect(vibrate).toHaveBeenCalledTimes(2);

    // Leaving the ring is a change too — you feel yourself fall off.
    pointer("pointermove", wheel, { clientX: CX, clientY: CY });
    expect(vibrate).toHaveBeenCalledTimes(3);

    delete (navigator as unknown as { vibrate?: unknown }).vibrate;
  });

  it("a cancelled touch doesn't strand the wheel open", async () => {
    const { container, wheel } = mount(vi.fn(), { forceOpen: false, idleCollapseMs: 9999 });

    pointer("pointerdown", wheel, atAngle(0));
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).not.toBeNull());

    pointer("pointercancel", wheel, atAngle(0));
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).toBeNull());
  });

  it("mouse still collapses when idle", async () => {
    const { container } = mount(vi.fn(), { forceOpen: false, idleCollapseMs: 30 });
    const seg = container.querySelector('[aria-label="Sounds good to me."]')!;

    seg.dispatchEvent(new MouseEvent("mouseenter"));
    await waitFor(() => expect(container.querySelector(".word-wheel.open")).not.toBeNull());

    await new Promise((r) => setTimeout(r, 150));
    expect(container.querySelector(".word-wheel.open")).toBeNull();
  });
});

describe("WordWheel controller: the aiming cursor", () => {
  const cursor = (c: HTMLElement) => c.querySelector(".stick-dot");
  const radius = (el: Element) =>
    Math.hypot(Number(el.getAttribute("cx")), Number(el.getAttribute("cy")));

  it("appears for a pad, tracks the stick, and rides the RING", async () => {
    stubPad(0.9, 0); // hard right
    const { container } = mount();

    await waitFor(() => expect(cursor(container)).not.toBeNull());
    const right = cursor(container)!;
    expect(Number(right.getAttribute("cx"))).toBeGreaterThan(0);
    expect(Number(right.getAttribute("cy"))).toBeCloseTo(0, 5);
    // Out on the ring, clear of the hub the preview panel occupies.
    expect(radius(right)).toBeGreaterThan(DEFAULT_WHEEL_GEOMETRY.innerR);
    expect(radius(right)).toBeLessThanOrEqual(DEFAULT_WHEEL_GEOMETRY.outerR);

    stubPad(0, -0.9); // hard up (gamepad y is positive-down)
    await waitFor(() => expect(Number(cursor(container)!.getAttribute("cy"))).toBeLessThan(0));
    expect(Number(cursor(container)!.getAttribute("cx"))).toBeCloseTo(0, 5);
  });

  it("keeps tracking INSIDE the dead zone instead of freezing", async () => {
    // Reported as "the rendering completely freezes" — the cursor had no
    // defined radius below the dead zone, so a centred stick looked stuck.
    stubPad(0.1, 0); // inside PAD_DEAD_ZONE (0.35)
    const { container } = mount();

    await waitFor(() => expect(cursor(container)).not.toBeNull());
    const near = radius(cursor(container)!);
    expect(near).toBeGreaterThan(0);
    expect(near, "still within the hub").toBeLessThan(DEFAULT_WHEEL_GEOMETRY.innerR);
    expect(cursor(container)!.classList.contains("aiming")).toBe(false);

    stubPad(0.25, 0); // further out, still inside the dead zone
    await waitFor(() => expect(radius(cursor(container)!)).toBeGreaterThan(near));
    expect(cursor(container)!.classList.contains("aiming")).toBe(false);
  });

  it("the dead zone tracks the DRAWN hub, not a fixed pixel radius", async () => {
    // Same press point, twice the rendered size. The hub scales with the wheel,
    // so a point that sits out on the ring at 200px is swallowed by the hub at
    // 400px. A fixed px dead zone would treat both alike and mis-aim on a big
    // screen. Offset is derived from the shipped hub so tuning it can't silently
    // make this test vacuous.
    const hub400 = 400 * (DEFAULT_WHEEL_GEOMETRY.innerR / 200);
    const inside = hub400 * 0.6;
    expect(inside, "must be outside the 200px hub to be a real contrast").toBeGreaterThan(
      200 * (DEFAULT_WHEEL_GEOMETRY.innerR / 200)
    );

    Element.prototype.getBoundingClientRect = vi.fn(
      () => ({ left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    );
    const { wheel, onSelect } = mount();

    // Right of the 400px box's center (200,200), inside the scaled hub.
    pointer("pointerdown", wheel, { clientX: 200 + inside, clientY: 200 });
    pointer("pointerup", wheel, { clientX: 200 + inside, clientY: 200 });

    expect(onSelect).not.toHaveBeenCalled();
  });
});
