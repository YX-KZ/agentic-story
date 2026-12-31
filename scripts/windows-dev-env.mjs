// What a cargo build needs to find on Windows: our vendored FFmpeg, libclang
// for bindgen, and a pkg-config. scripts/build-windows.ps1 sets the same
// things for a full build; this lets a plain `pnpm tauri dev` or
// `pnpm test:rust` work too. Used by with-sdk.mjs.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

const { join } = win32;

/** @param {string} command @param {string[]} args */
function runTool(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/**
 * Variables to add to `env`, and a note for the developer when FFmpeg hasn't
 * been built yet.
 *
 * Adds nothing in CI (the workflows set their own paths, and the release
 * build reaches this through `pnpm tauri`), and nothing when PKG_CONFIG_PATH
 * is already set (build-windows.ps1, or a developer's own FFmpeg).
 *
 * @param {{
 *   env: Record<string, string | undefined>,
 *   repoRoot: string,
 *   exists?: (path: string) => boolean,
 *   run?: (command: string, args: string[]) => string,
 * }} options
 * @returns {{ vars: Record<string, string>, note?: string }}
 */
export function windowsDevEnv({ env, repoRoot, exists = existsSync, run = runTool }) {
  // Windows variable names ignore case; a plain object doesn't.
  const get = (/** @type {string} */ name) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1];
  if (get("CI") || get("PKG_CONFIG_PATH")) return { vars: {} };

  // The machine cargo builds for. Node's own architecture can differ on ARM64.
  let triple;
  try {
    triple = /^host: (\S+)/m.exec(run("rustc", ["-vV"]))?.[1];
  } catch {
    // No Rust installed: cargo's own error says so.
  }
  if (!triple) return { vars: {} };

  const pkgConfigPath = join(repoRoot, "src-tauri", "vendor", `ffmpeg-${triple}`, "lib", "pkgconfig");
  if (!exists(join(pkgConfigPath, "libavcodec.pc"))) {
    return {
      vars: {},
      note: "FFmpeg isn't built yet. Run this once (about 10 minutes): .\\scripts\\build-windows.ps1 -Dev",
    };
  }
  /** @type {Record<string, string>} */
  const vars = { PKG_CONFIG_PATH: pkgConfigPath };
  const arm = triple.startsWith("aarch64");

  // MSYS2's native pkgconf on ARM64. Only this one file: its folder also holds
  // a clang that must not shadow Visual Studio's.
  const pkgconf = join(get("MSYS2_ROOT") ?? "C:\\msys64", "clangarm64", "bin", "pkg-config.exe");
  if (arm && !get("PKG_CONFIG") && exists(pkgconf)) vars.PKG_CONFIG = pkgconf;

  if (!get("LIBCLANG_PATH")) {
    try {
      const vs = run(
        join(get("ProgramFiles(x86)") ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe"),
        [
          "-latest", "-products", "*",
          "-requires", `Microsoft.VisualStudio.Component.VC.Tools.${arm ? "ARM64" : "x86.x64"}`,
          "-property", "installationPath",
        ],
      );
      const llvm = join(vs, "VC", "Tools", "Llvm", arm ? "ARM64" : "x64", "bin");
      if (vs && exists(join(llvm, "libclang.dll"))) {
        vars.LIBCLANG_PATH = llvm;
        // ring's ARM64 build runs clang.exe by name.
        const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
        vars[pathKey] = `${llvm};${env[pathKey] ?? ""}`;
      }
    } catch {
      // No Visual Studio: leave it to cargo to report what is missing.
    }
  }
  return { vars };
}
