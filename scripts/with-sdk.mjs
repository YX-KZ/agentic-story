#!/usr/bin/env node
// Run a command with the native-toolchain environment cargo build scripts
// need on this machine. `pnpm tauri …` and `pnpm test:rust` route through
// this so nobody has to export anything by hand.
//
// macOS: when SDKROOT is unset, set it to the SDK `xcrun` selects. Without
// it, Apple clang can default to /Library/Developer/CommandLineTools/SDKs,
// and when the Command Line Tools' SDK is newer than the installed `ld` the
// C probes in build scripts (ffmpeg-sys-next, aws-lc-sys, …) die with
// "ld: tapi error: malformed file … unknown architecture". Seen 2026-10-26
// with a macOS 27.0 CLT SDK next to Xcode 26.5.
//
// Windows: point cargo at the vendored FFmpeg, libclang and pkg-config
// (windows-dev-env.mjs). Never in CI, and never over paths already set.
//
// Linux: pass-through.

import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { windowsDevEnv } from "./windows-dev-env.mjs";

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error("usage: node scripts/with-sdk.mjs <command> [args…]");
  process.exit(2);
}

const env = { ...process.env };
if (process.platform === "darwin" && !env.SDKROOT) {
  try {
    const sdk = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (sdk) env.SDKROOT = sdk;
  } catch {
    // No xcrun (no Xcode / CLT at all): leave the environment alone and let
    // cargo report the real problem.
  }
}
if (process.platform === "win32") {
  const { vars, note } = windowsDevEnv({ env, repoRoot: fileURLToPath(new URL("..", import.meta.url)) });
  Object.assign(env, vars);
  // stderr: `character:check --json` prints its report on stdout.
  if (note) console.error(`with-sdk: ${note}`);
}

const result = spawnSync(cmd, args, {
  stdio: "inherit",
  env,
  // Windows needs a shell to resolve .cmd shims such as node_modules/.bin/tauri.cmd.
  shell: process.platform === "win32",
});

if (result.error) {
  console.error(`with-sdk: could not start ${cmd}: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
