// Hand-written type sidecar for the built bundle `./ink-full.mjs`.
//
// The bundle carries a `// @ts-nocheck` pragma and ships without declarations
// (its rollup build runs with `declaration: false`), so without this file TS
// infers types from the minified JS and `Story` surfaces as a *namespace*
// rather than the class. Basename-matching this `.d.mts` to `ink-full.mjs`
// makes TS resolve types here while the runtime still loads the `.mjs`,
// pulling the real class+namespace merges from the source declarations below.
//
// Scoped to exactly the names re-exported by ./index.ts. Maintained by hand:
// scripts/build-ink.sh regenerates `ink-full.mjs` but never touches this file.
export { Story, InkList } from "./engine/Story";
export { Compiler, CompilerOptions } from "./compiler/Compiler";
export { JsonFileHandler } from "./compiler/FileHandler/JsonFileHandler";
