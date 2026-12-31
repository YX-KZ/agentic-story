import { describe, expect, it } from "vitest";
import { MEDIA_EFFECT_NAMES, mediaEffectToCssFilter, parseMediaEffects } from "./mediaEffects";

describe("mediaEffects grammar", () => {
  it("maps every bare 1.0 name to its built-in strength", () => {
    expect(mediaEffectToCssFilter("sepia")).toBe("sepia(0.8)");
    expect(mediaEffectToCssFilter("blur")).toBe("blur(3px)");
    expect(mediaEffectToCssFilter("grayscale")).toBe("grayscale(1)");
    expect(mediaEffectToCssFilter("brightness")).toBe("brightness(1.3)");
    expect(mediaEffectToCssFilter("contrast")).toBe("contrast(1.5)");
    expect(mediaEffectToCssFilter("invert")).toBe("invert(1)");
    expect(mediaEffectToCssFilter("saturate")).toBe("saturate(2)");
    expect(MEDIA_EFFECT_NAMES).toHaveLength(7);
  });

  it("stacks a list in the written order, space or comma separated", () => {
    expect(mediaEffectToCssFilter("grayscale blur(1px)")).toBe("grayscale(1) blur(1px)");
    expect(mediaEffectToCssFilter("blur(1px) grayscale")).toBe("blur(1px) grayscale(1)");
    expect(mediaEffectToCssFilter("sepia(0.5), contrast(120%)")).toBe("sepia(0.5) contrast(120%)");
    expect(mediaEffectToCssFilter("  sepia ,  blur  ")).toBe("sepia(0.8) blur(3px)");
    expect(mediaEffectToCssFilter("Grayscale BLUR( 2px )")).toBe("grayscale(1) blur(2px)");
  });

  it("treats a unitless blur strength as pixels and rejects wrong units", () => {
    expect(mediaEffectToCssFilter("blur(1)")).toBe("blur(1px)");
    expect(mediaEffectToCssFilter("blur(.5)")).toBe("blur(.5px)");
    expect(parseMediaEffects("blur(50%)").badStrength).toEqual(["blur(50%)"]);
    expect(parseMediaEffects("sepia(3px)").badStrength).toEqual(["sepia(3px)"]);
    expect(parseMediaEffects("blur(soft)").badStrength).toEqual(["blur(soft)"]);
  });

  it("drops what it cannot read, keeps the rest, and reports the drops", () => {
    const p = parseMediaEffects("grayscale vignette blur(1px) 3px");
    expect(p.filter).toBe("grayscale(1) blur(1px)");
    expect(p.unknown).toEqual(["vignette"]);
    expect(p.malformed).toEqual(["3px"]);
    expect(p.badStrength).toEqual([]);
  });

  it("returns null for empty or fully unreadable values", () => {
    expect(mediaEffectToCssFilter(null)).toBeNull();
    expect(mediaEffectToCssFilter("")).toBeNull();
    expect(mediaEffectToCssFilter("   ")).toBeNull();
    expect(mediaEffectToCssFilter("vignette")).toBeNull();
    expect(parseMediaEffects("vignette").unknown).toEqual(["vignette"]);
  });
});
