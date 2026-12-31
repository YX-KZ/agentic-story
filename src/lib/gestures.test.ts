import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGestureRecognizer,
  gestures,
  INTERACTIVE_SELECTOR,
  TWO_FINGER_TAP_MAX_MS,
  TWO_FINGER_TAP_MAX_MOVE_PX,
  EDGE_ZONE_PX,
  EDGE_SWIPE_MIN_DX_PX,
  LONG_PRESS_MS,
  LONG_PRESS_MAX_MOVE_PX,
  SYNTHETIC_CLICK_SUPPRESS_MS,
  type GestureCallbacks,
  type GestureEvent,
} from "./gestures";

// ── Pure core ────────────────────────────────────────────────────────────────

const WIDTH = 1000;

function makeRecognizer(callbacks: GestureCallbacks) {
  return createGestureRecognizer({
    getWidth: () => WIDTH,
    callbacks: () => callbacks,
  });
}

const ev = (
  kind: GestureEvent["kind"],
  id: number,
  x: number,
  y: number,
  t: number
): GestureEvent => ({ kind, id, x, y, t });

describe("gesture recognizer core", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe("two-finger tap", () => {
    it("fires once on a quick two-finger tap; the final up suppresses the click", () => {
      const onTwoFingerTap = vi.fn();
      const r = makeRecognizer({ onTwoFingerTap });
      r.handleEvent(ev("down", 1, 400, 300, 0));
      r.handleEvent(ev("down", 2, 460, 310, 50));
      const up1 = r.handleEvent(ev("up", 2, 460, 310, 180));
      const up2 = r.handleEvent(ev("up", 1, 400, 300, 200));
      expect(onTwoFingerTap).toHaveBeenCalledTimes(1);
      // Recognition happens on the LAST up (that's the touchend the browser
      // derives the synthetic click from).
      expect(up1.suppressClick).toBe(false);
      expect(up2.suppressClick).toBe(true);
    });

    it("rejects when the fingers lift too slowly", () => {
      const onTwoFingerTap = vi.fn();
      const r = makeRecognizer({ onTwoFingerTap });
      r.handleEvent(ev("down", 1, 400, 300, 0));
      r.handleEvent(ev("down", 2, 460, 310, 50));
      r.handleEvent(ev("up", 2, 460, 310, 120));
      const late = r.handleEvent(ev("up", 1, 400, 300, TWO_FINGER_TAP_MAX_MS + 50));
      expect(onTwoFingerTap).not.toHaveBeenCalled();
      expect(late.suppressClick).toBe(false);
    });

    it("rejects when a finger drifts past the movement cap", () => {
      const onTwoFingerTap = vi.fn();
      const r = makeRecognizer({ onTwoFingerTap });
      r.handleEvent(ev("down", 1, 400, 300, 0));
      r.handleEvent(ev("down", 2, 460, 310, 40));
      r.handleEvent(ev("move", 2, 460 + TWO_FINGER_TAP_MAX_MOVE_PX + 8, 310, 90));
      r.handleEvent(ev("up", 2, 480, 310, 140));
      r.handleEvent(ev("up", 1, 400, 300, 160));
      expect(onTwoFingerTap).not.toHaveBeenCalled();
    });

    it("never forms when the second finger lands after the tap window", () => {
      const onTwoFingerTap = vi.fn();
      const r = makeRecognizer({ onTwoFingerTap });
      r.handleEvent(ev("down", 1, 400, 300, 0));
      r.handleEvent(ev("down", 2, 460, 310, TWO_FINGER_TAP_MAX_MS + 100));
      r.handleEvent(ev("up", 2, 460, 310, TWO_FINGER_TAP_MAX_MS + 150));
      r.handleEvent(ev("up", 1, 400, 300, TWO_FINGER_TAP_MAX_MS + 170));
      expect(onTwoFingerTap).not.toHaveBeenCalled();
    });

    it("a third finger kills the sequence", () => {
      const onTwoFingerTap = vi.fn();
      const r = makeRecognizer({ onTwoFingerTap });
      r.handleEvent(ev("down", 1, 400, 300, 0));
      r.handleEvent(ev("down", 2, 460, 310, 40));
      r.handleEvent(ev("down", 3, 520, 320, 80));
      r.handleEvent(ev("up", 1, 400, 300, 120));
      r.handleEvent(ev("up", 2, 460, 310, 130));
      r.handleEvent(ev("up", 3, 520, 320, 140));
      expect(onTwoFingerTap).not.toHaveBeenCalled();
    });
  });

  describe("right-edge swipe", () => {
    const EDGE_X = WIDTH - EDGE_ZONE_PX / 2; // inside the start zone

    it("fires once on a leftward swipe from the edge zone and suppresses the click", () => {
      const onEdgeSwipeFromRight = vi.fn();
      const r = makeRecognizer({ onEdgeSwipeFromRight });
      r.handleEvent(ev("down", 1, EDGE_X, 400, 0));
      const move = r.handleEvent(
        ev("move", 1, EDGE_X - EDGE_SWIPE_MIN_DX_PX - 10, 420, 120)
      );
      expect(onEdgeSwipeFromRight).toHaveBeenCalledTimes(1);
      expect(move.suppressClick).toBe(true);
      // Continued movement doesn't re-fire; the up is consumed.
      r.handleEvent(ev("move", 1, EDGE_X - 200, 430, 180));
      const up = r.handleEvent(ev("up", 1, EDGE_X - 200, 430, 220));
      expect(onEdgeSwipeFromRight).toHaveBeenCalledTimes(1);
      expect(up.suppressClick).toBe(true);
    });

    it("does not fire when the swipe starts outside the edge zone", () => {
      const onEdgeSwipeFromRight = vi.fn();
      const r = makeRecognizer({ onEdgeSwipeFromRight });
      const startX = WIDTH - EDGE_ZONE_PX - 40;
      r.handleEvent(ev("down", 1, startX, 400, 0));
      r.handleEvent(ev("move", 1, startX - 200, 400, 120));
      r.handleEvent(ev("up", 1, startX - 200, 400, 160));
      expect(onEdgeSwipeFromRight).not.toHaveBeenCalled();
    });

    it("does not fire on a rightward or vertical-dominant drag", () => {
      const onEdgeSwipeFromRight = vi.fn();
      const r = makeRecognizer({ onEdgeSwipeFromRight });
      r.handleEvent(ev("down", 1, EDGE_X, 400, 0));
      r.handleEvent(ev("move", 1, EDGE_X + 10, 400, 60)); // rightward (clamped by screen, but still)
      r.handleEvent(ev("up", 1, EDGE_X + 10, 400, 100));
      expect(onEdgeSwipeFromRight).not.toHaveBeenCalled();

      r.handleEvent(ev("down", 2, EDGE_X, 200, 200));
      // dy dominates dx → axis lock rejects
      r.handleEvent(ev("move", 2, EDGE_X - EDGE_SWIPE_MIN_DX_PX - 5, 200 + 300, 320));
      r.handleEvent(ev("up", 2, EDGE_X - EDGE_SWIPE_MIN_DX_PX - 5, 500, 360));
      expect(onEdgeSwipeFromRight).not.toHaveBeenCalled();
    });
  });

  describe("long-press-and-drag", () => {
    const cbs = () => ({
      onLongPressDragStart: vi.fn(),
      onLongPressDragMove: vi.fn(),
      onLongPressDragEnd: vi.fn(),
    });

    it("fires start after the hold, streams moves, ends with the release point", () => {
      const c = cbs();
      const r = makeRecognizer(c);
      r.handleEvent(ev("down", 1, 300, 300, 0));
      vi.advanceTimersByTime(LONG_PRESS_MS + 10);
      expect(c.onLongPressDragStart).toHaveBeenCalledWith({ x: 300, y: 300 });
      const move = r.handleEvent(ev("move", 1, 340, 320, 600));
      expect(c.onLongPressDragMove).toHaveBeenCalledWith({ x: 340, y: 320 });
      expect(move.suppressClick).toBe(true);
      const up = r.handleEvent(ev("up", 1, 350, 330, 700));
      expect(c.onLongPressDragEnd).toHaveBeenCalledWith({ x: 350, y: 330 });
      expect(up.suppressClick).toBe(true);
    });

    it("demotes on early drift; a quick release is then a plain tap", () => {
      const c = cbs();
      const r = makeRecognizer(c);
      r.handleEvent(ev("down", 1, 300, 300, 0));
      r.handleEvent(ev("move", 1, 300 + LONG_PRESS_MAX_MOVE_PX + 5, 300, 100));
      vi.advanceTimersByTime(LONG_PRESS_MS + 100);
      expect(c.onLongPressDragStart).not.toHaveBeenCalled();
      const up = r.handleEvent(ev("up", 1, 320, 300, 700));
      expect(up.suppressClick).toBe(false);
    });

    it("release before the hold time fires nothing and does not suppress", () => {
      const c = cbs();
      const r = makeRecognizer(c);
      r.handleEvent(ev("down", 1, 300, 300, 0));
      vi.advanceTimersByTime(LONG_PRESS_MS - 200);
      const up = r.handleEvent(ev("up", 1, 300, 300, 300));
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(c.onLongPressDragStart).not.toHaveBeenCalled();
      expect(up.suppressClick).toBe(false);
    });

    it("cancel mid-drag ends with null", () => {
      const c = cbs();
      const r = makeRecognizer(c);
      r.handleEvent(ev("down", 1, 300, 300, 0));
      vi.advanceTimersByTime(LONG_PRESS_MS + 10);
      r.handleEvent(ev("cancel", 1, 300, 300, 600));
      expect(c.onLongPressDragEnd).toHaveBeenCalledWith(null);
    });

    it("a second finger during the hold kills the long-press candidate", () => {
      const c = cbs();
      const r = makeRecognizer(c);
      r.handleEvent(ev("down", 1, 300, 300, 0));
      r.handleEvent(ev("down", 2, 360, 300, 100));
      vi.advanceTimersByTime(LONG_PRESS_MS + 100);
      expect(c.onLongPressDragStart).not.toHaveBeenCalled();
    });

    it("without a start callback the hold arms nothing (dormant in P4)", () => {
      const onTwoFingerTap = vi.fn();
      const r = makeRecognizer({ onTwoFingerTap }); // no drag callbacks
      r.handleEvent(ev("down", 1, 300, 300, 0));
      vi.advanceTimersByTime(LONG_PRESS_MS * 3);
      const up = r.handleEvent(ev("up", 1, 300, 300, 2000));
      expect(up.suppressClick).toBe(false);
    });
  });

  it("reset() cancels an in-flight drag with null and clears state", () => {
    const onLongPressDragStart = vi.fn();
    const onLongPressDragEnd = vi.fn();
    const r = makeRecognizer({ onLongPressDragStart, onLongPressDragEnd });
    r.handleEvent(ev("down", 1, 300, 300, 0));
    vi.advanceTimersByTime(LONG_PRESS_MS + 10);
    expect(onLongPressDragStart).toHaveBeenCalled();
    r.reset();
    expect(onLongPressDragEnd).toHaveBeenCalledWith(null);
    // Fresh sequence works after reset.
    r.handleEvent(ev("down", 2, 300, 300, 1000));
    vi.advanceTimersByTime(LONG_PRESS_MS + 10);
    expect(onLongPressDragStart).toHaveBeenCalledTimes(2);
  });
});

// ── Adapter (jsdom smoke tests with synthetic touch-shaped events) ──────────

interface FakeTouch {
  identifier: number;
  clientX: number;
  clientY: number;
  target: EventTarget | null;
}

function touchEvent(
  type: string,
  touches: FakeTouch[],
  timeStamp: number,
  cancelable = true
): Event {
  const e = new Event(type, { bubbles: true, cancelable });
  Object.defineProperty(e, "changedTouches", { value: touches });
  Object.defineProperty(e, "timeStamp", { value: timeStamp });
  return e;
}

describe("gestures action (adapter)", () => {
  let node: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    node = document.createElement("div");
    node.setAttribute("role", "button"); // mirrors .story-player root
    // jsdom has no layout: stub the rect the adapter measures.
    node.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(node);
  });

  afterEach(() => {
    node.remove();
    vi.useRealTimers();
  });

  function tap2(action: ReturnType<typeof gestures>, target: EventTarget = node) {
    node.dispatchEvent(
      touchEvent("touchstart", [{ identifier: 1, clientX: 400, clientY: 300, target }], 0)
    );
    node.dispatchEvent(
      touchEvent("touchstart", [{ identifier: 2, clientX: 460, clientY: 310, target }], 50)
    );
    node.dispatchEvent(
      touchEvent("touchend", [{ identifier: 2, clientX: 460, clientY: 310, target }], 150)
    );
    node.dispatchEvent(
      touchEvent("touchend", [{ identifier: 1, clientX: 400, clientY: 300, target }], 180)
    );
    return action;
  }

  it("recognizes a two-finger tap and swallows the synthetic click", () => {
    const onTwoFingerTap = vi.fn();
    const reachedBubbleHandler = vi.fn();
    node.addEventListener("click", reachedBubbleHandler); // stand-in for handleClick
    const action = gestures(node, { onTwoFingerTap });
    tap2(action);
    expect(onTwoFingerTap).toHaveBeenCalledTimes(1);
    // Synthetic click inside the suppress window is stopped at capture.
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(click, "timeStamp", { value: 200 });
    node.dispatchEvent(click);
    expect(reachedBubbleHandler).not.toHaveBeenCalled();
    // A later, unrelated click passes.
    const later = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(later, "timeStamp", { value: 200 + SYNTHETIC_CLICK_SUPPRESS_MS + 100 });
    node.dispatchEvent(later);
    expect(reachedBubbleHandler).toHaveBeenCalledTimes(1);
    action.destroy();
  });

  it("ignores touches starting on interactive children (button)", () => {
    const onTwoFingerTap = vi.fn();
    const button = document.createElement("button");
    node.appendChild(button);
    const action = gestures(node, { onTwoFingerTap });
    tap2(action, button);
    expect(onTwoFingerTap).not.toHaveBeenCalled();
    action.destroy();
  });

  it("the root's own role=button does not trigger the interactive filter", () => {
    // INTERACTIVE_SELECTOR has no bare [role="button"], and the adapter also
    // excludes the node itself — background touches must recognize.
    expect(INTERACTIVE_SELECTOR.includes('[role="button"]')).toBe(false);
    const onTwoFingerTap = vi.fn();
    const action = gestures(node, { onTwoFingerTap });
    tap2(action, node);
    expect(onTwoFingerTap).toHaveBeenCalledTimes(1);
    action.destroy();
  });

  it("isEnabled=false ignores the whole sequence", () => {
    const onTwoFingerTap = vi.fn();
    const action = gestures(node, { onTwoFingerTap, isEnabled: () => false });
    tap2(action);
    expect(onTwoFingerTap).not.toHaveBeenCalled();
    action.destroy();
  });

  it("update() swaps callbacks; destroy() removes listeners", () => {
    const first = vi.fn();
    const second = vi.fn();
    const action = gestures(node, { onTwoFingerTap: first });
    action.update({ onTwoFingerTap: second });
    tap2(action);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    action.destroy();
    tap2(action);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("edge swipe opens via callback and suppresses the click", () => {
    const onEdgeSwipeFromRight = vi.fn();
    const reachedBubbleHandler = vi.fn();
    node.addEventListener("click", reachedBubbleHandler);
    const action = gestures(node, { onEdgeSwipeFromRight });
    node.dispatchEvent(
      touchEvent("touchstart", [{ identifier: 1, clientX: 990, clientY: 300, target: node }], 0)
    );
    node.dispatchEvent(
      touchEvent("touchmove", [{ identifier: 1, clientX: 900, clientY: 310, target: node }], 100)
    );
    node.dispatchEvent(
      touchEvent("touchend", [{ identifier: 1, clientX: 900, clientY: 310, target: node }], 150)
    );
    expect(onEdgeSwipeFromRight).toHaveBeenCalledTimes(1);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(click, "timeStamp", { value: 180 });
    node.dispatchEvent(click);
    expect(reachedBubbleHandler).not.toHaveBeenCalled();
    action.destroy();
  });
});
