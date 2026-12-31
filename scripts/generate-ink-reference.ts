/**
 * Writes the generated guides/INK_REFERENCE.md from the central
 * tag registry. Run with: pnpm gen:reference
 *
 * The freshness test (src/lib/inkReference.test.ts, part of plain
 * `pnpm test`) fails whenever the committed file drifts from the registry.
 */
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { renderInkReference } from "../src/lib/inkReferenceRender";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = resolve(repoRoot, "guides", "INK_REFERENCE.md");

writeFileSync(target, renderInkReference() + "\n");
console.log(`Wrote ${target}`);
