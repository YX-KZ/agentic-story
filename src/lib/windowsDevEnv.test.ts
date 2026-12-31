// scripts/windows-dev-env.mjs: a plain `pnpm tauri dev` on Windows finds the
// vendored FFmpeg by itself, and CI builds are never touched by it.

import { describe, expect, it, vi } from "vitest";
import { windowsDevEnv } from "../../scripts/windows-dev-env.mjs";

const VS = "C:\\VS";

function setup(env: Record<string, string>, { host = "aarch64-pc-windows-msvc", missing = "" } = {}) {
  const run = vi.fn((command: string) => (command === "rustc" ? `rustc 1.90.0\nhost: ${host}\n` : VS));
  const exists = (path: string) => !missing || !path.includes(missing);
  return { run, result: windowsDevEnv({ env, repoRoot: "C:\\repo", exists, run }) };
}

describe("windowsDevEnv", () => {
  it.each([
    ["in CI", { CI: "true", Path: "p" }],
    ["when the paths are already set", { PKG_CONFIG_PATH: "D:\\mine", Path: "p" }],
    ["whatever the case of the name", { pkg_config_path: "D:\\mine", Path: "p" }],
  ])("changes nothing and runs nothing %s", (_name, env) => {
    const { run, result } = setup(env);
    expect(result).toEqual({ vars: {} });
    expect(run).not.toHaveBeenCalled();
  });

  it("ARM64: vendored FFmpeg, native pkgconf, and Visual Studio's clang first on PATH", () => {
    expect(setup({ Path: "C:\\old" }).result).toEqual({
      vars: {
        PKG_CONFIG_PATH: "C:\\repo\\src-tauri\\vendor\\ffmpeg-aarch64-pc-windows-msvc\\lib\\pkgconfig",
        PKG_CONFIG: "C:\\msys64\\clangarm64\\bin\\pkg-config.exe",
        LIBCLANG_PATH: "C:\\VS\\VC\\Tools\\Llvm\\ARM64\\bin",
        // The variable's own spelling, or Windows would get two of them.
        Path: "C:\\VS\\VC\\Tools\\Llvm\\ARM64\\bin;C:\\old",
      },
    });
  });

  it("x64: uses the pkg-config on PATH and the x64 clang", () => {
    const { vars } = setup({ Path: "C:\\old" }, { host: "x86_64-pc-windows-msvc" }).result;
    expect(vars.PKG_CONFIG_PATH).toContain("ffmpeg-x86_64-pc-windows-msvc");
    expect(vars.PKG_CONFIG).toBeUndefined();
    expect(vars.LIBCLANG_PATH).toBe("C:\\VS\\VC\\Tools\\Llvm\\x64\\bin");
  });

  it("keeps a developer's own pkg-config and libclang", () => {
    const { vars } = setup({ PKG_CONFIG: "mine", LIBCLANG_PATH: "mine", Path: "p" }).result;
    expect(Object.keys(vars)).toEqual(["PKG_CONFIG_PATH"]);
  });

  it("says what to run when FFmpeg isn't built yet", () => {
    const { result } = setup({ Path: "p" }, { missing: "libavcodec.pc" });
    expect(result.vars).toEqual({});
    expect(result.note).toContain("build-windows.ps1 -Dev");
  });
});
