/**
 * Test-only jsdom layout for the controller navigator.
 *
 * jsdom has no layout: every element reports zero boxes, and the navigator
 * (correctly) skips box-less elements, so a mounted component would look
 * unreachable. `stubLayout()` gives every element one box: `data-box="x,y,w,h"`
 * wins; otherwise elements stack top-to-bottom in DOM order (40px rows, same
 * column), so "down" walks document order and "up" walks back. Restore with
 * `vi.restoreAllMocks()`.
 */

import { vi } from "vitest";

export function stubLayout(): void {
  const order = (el: Element): number =>
    Array.prototype.indexOf.call(el.ownerDocument.getElementsByTagName("*"), el);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = (this as HTMLElement).dataset?.box;
    const [x, y, w, h] = box ? box.split(",").map(Number) : [0, order(this) * 40, 200, 30];
    return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON() {} } as DOMRect;
  });
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.isConnected ? [{}] : []) as unknown as DOMRectList;
  });
  if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => {};
}
