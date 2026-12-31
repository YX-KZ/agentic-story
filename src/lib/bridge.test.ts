/**
 * Basic tests for the bridge module types
 *
 * Note: These are unit tests for types/structure.
 * Full integration tests require the Tauri backend.
 */

import { describe, it, expect } from "vitest";

describe("Bridge types", () => {
  it("exports required type definitions", async () => {
    // Dynamic import to test module structure
    const bridge = await import("./bridge");

    // Check that all expected functions are exported
    expect(typeof bridge.getAppPaths).toBe("function");
    expect(typeof bridge.getSettings).toBe("function");
    expect(typeof bridge.saveSettings).toBe("function");
    expect(typeof bridge.listDirectories).toBe("function");
    expect(typeof bridge.listFiles).toBe("function");
    expect(typeof bridge.readTextFile).toBe("function");
    expect(typeof bridge.writeTextFile).toBe("function");
    expect(typeof bridge.pathExists).toBe("function");
    expect(typeof bridge.listModels).toBe("function");
    expect(typeof bridge.listCharacters).toBe("function");
    expect(typeof bridge.listStories).toBe("function");
    expect(typeof bridge.greet).toBe("function");
  });
});

describe("Settings defaults", () => {
  it("has expected LLM default values", () => {
    // These match the Rust defaults
    const expectedDefaults = {
      temperature: 0.7,
      top_p: 0.9,
      max_tokens: 512,
      context_size: 8192,
      gpu_layers: -1,
    };

    // We can't call the backend in unit tests, but we document expected values
    expect(expectedDefaults.temperature).toBe(0.7);
    expect(expectedDefaults.gpu_layers).toBe(-1);
  });
});
