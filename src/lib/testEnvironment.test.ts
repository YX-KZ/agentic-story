// The mounted timer tests are only meaningful if the test DOM keeps time the
// way a browser does (vitest.setup.ts).

import { describe, expect, it } from "vitest";

describe("test environment", () => {
  it("stamps animation frames on the performance.now() clock", async () => {
    const before = performance.now();
    const stamp = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThanOrEqual(performance.now());
  });
});
