/**
 * Shipped-content privacy gate: the files the app bundles (the resources in
 * src-tauri/tauri.release.conf.json — sample stories, default characters,
 * the character schema, the authoring kit) plus every `stories/_*` sample
 * may reference only documentation that ships with them: the authoring kit
 * (`authoring-kit/docs/...`). The internal design docs (`docs/`), agent
 * instruction files, and repo source paths are not in the app and are
 * stripped from the public repo, so a reference to them is a dead end for
 * the people reading these files.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { publicVersion } from "./appVersion";

const REPO_ROOT = join(__dirname, "..", "..");
const TAURI_DIR = join(REPO_ROOT, "src-tauri");
const TEXT_EXT = /\.(ink|toml|txt|json|md)$/i;
/** Player data that can sit in a sample folder on a dev machine — never shipped. */
const PLAYER_DATA =
  /(^|\/)(stats\.ya?ml|[^/]*_state\.ya?ml|[^/]*\.mv2[^/]*|memories\/.+)$/i;

const rel = (full: string) => relative(REPO_ROOT, full).split(sep).join("/");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** Expand one resource source (file, directory, or `dir/*.ext` glob). */
function expandResource(source: string): string[] {
  const full = join(TAURI_DIR, source);
  const star = basename(full);
  if (star.includes("*")) {
    const re = new RegExp(`^${star.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    const dir = dirname(full);
    return existsSync(dir) ? readdirSync(dir).filter((n) => re.test(n)).map((n) => join(dir, n)) : [];
  }
  if (!existsSync(full)) return [];
  return statSync(full).isDirectory() ? walk(full) : [full];
}

function shippedTextFiles(): string[] {
  const conf = JSON.parse(readFileSync(join(TAURI_DIR, "tauri.release.conf.json"), "utf-8"));
  const resources: Record<string, string> = conf.bundle?.resources ?? {};
  const files = new Set<string>();
  for (const source of Object.keys(resources)) for (const f of expandResource(source)) files.add(f);
  const storiesDir = join(REPO_ROOT, "stories");
  for (const name of readdirSync(storiesDir)) {
    if (name.startsWith("_")) for (const f of walk(join(storiesDir, name))) files.add(f);
  }
  return [...files]
    .filter((f) => TEXT_EXT.test(f) && !PLAYER_DATA.test(rel(f)))
    // The generated mdBook site mirrors authoring-kit/docs; scanning the docs covers it.
    .filter((f) => !rel(f).startsWith("authoring-kit/book/"))
    .sort();
}

/** ALL-CAPS basenames of the internal design docs, when this tree has them. */
function internalDocNames(): string[] {
  return walk(join(REPO_ROOT, "docs"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => basename(f, ".md"))
    .filter((n) => /^[A-Z][A-Z0-9_]{4,}$/.test(n));
}

/**
 * License notices must name where vendored code lives in the public source
 * tree, so source paths are allowed there (internal docs still are not).
 */
const SOURCE_PATHS_ALLOWED = new Set(["licenses/THIRD_PARTY_NOTICES.md"]);

function findLeaks(file: string, content: string, docNames: string[]): string[] {
  const leaks: string[] = [];
  const path = rel(file);
  // The kit has its own link-integrity gate (inkDocs.test.ts), and its agent
  // instructions use a `reference/tags/foo.md` placeholder on purpose.
  const checkKitRefs = !path.startsWith("authoring-kit/");
  const nameRe = docNames.length
    ? new RegExp(`\\b(${[...new Set(docNames)].join("|")})(\\.md)?\\b`)
    : null;
  content.split("\n").forEach((line, i) => {
    const at = `${path}:${i + 1}`;
    if (/(?<!authoring-kit\/)(?<![\w/-])docs\/\w/.test(line)) leaks.push(`${at} internal docs/ path`);
    if (/\bCLAUDE\.md\b/.test(line)) leaks.push(`${at} agent instruction file`);
    if (nameRe?.test(line)) leaks.push(`${at} internal doc ${line.match(nameRe)![1]}`);
    if (/\brule \d+\.\d+/i.test(line)) leaks.push(`${at} internal rule number`);
    if (!SOURCE_PATHS_ALLOWED.has(path) && /(?<![\w/.-])(src|src-tauri|packages)\/\w/.test(line)) {
      leaks.push(`${at} repo source path`);
    }
    if (!checkKitRefs) return;
    for (const m of line.matchAll(/authoring-kit\/docs\/[\w./-]+\.md/g)) {
      if (!existsSync(join(REPO_ROOT, m[0]))) leaks.push(`${at} dead kit reference ${m[0]}`);
    }
  });
  return leaks;
}

describe("shipped content references only shipped docs", () => {
  const files = shippedTextFiles();

  it("finds the shipping surface", () => {
    const paths = files.map(rel);
    for (const expected of [
      "stories/_sarah_street_corner/_sarah_street_corner.ink",
      "stories/_showcase/_showcase.ink",
      "characters/sarah_baker_base/character.toml",
      "stories/_coach_workout/characters/reyes_mendez_coach/character.toml",
      "characters/character.schema.json",
      "authoring-kit/docs/START_HERE.md",
    ]) {
      expect(paths, expected).toContain(expected);
    }
  });

  it("no internal docs, agent files, rule numbers, or source paths", () => {
    const docNames = internalDocNames();
    const leaks = files.flatMap((f) => findLeaks(f, readFileSync(f, "utf-8"), docNames));
    expect(leaks, leaks.join("\n")).toEqual([]);
  });

  it("the detector catches the leaks it is for", () => {
    const f = join(REPO_ROOT, "stories/_x/_x.ink");
    const probe = [
      "// Full reference: docs/EXAMPLE_SPEC.md §3.6.",
      "// Pattern notes (EXAMPLE_NOTES 2.12)",
      "// see rule 1.8",
      "// regression: src/lib/showcase.test.ts",
      "// see CLAUDE.md",
      "// authoring-kit/docs/recipes/no-such-page.md",
      "// fine: authoring-kit/docs/recipes/shape-linear.md",
    ].join("\n");
    const leaks = findLeaks(f, probe, ["EXAMPLE_NOTES"]);
    expect(leaks.map((l) => l.split(" ").slice(1).join(" "))).toEqual([
      "internal docs/ path",
      "internal doc EXAMPLE_NOTES",
      "internal rule number",
      "repo source path",
      "agent instruction file",
      "dead kit reference authoring-kit/docs/recipes/no-such-page.md",
    ]);
  });
});

/** The release workflow names its files after the app version; a README link
 *  with another version would lead to a missing file. */
describe("README download links", () => {
  it("the public version has two numbers, the second with two digits", () => {
    const shown = ["0.90.0", "1.0.0", "1.1.0", "1.11.0", "1.20.0", "2.0.0"].map(publicVersion);
    expect(shown).toEqual(["0.90", "1.00", "1.01", "1.11", "1.20", "2.00"]);
  });

  it("all version files agree, and the third number stays 0", () => {
    const read = (p: string) => readFileSync(join(REPO_ROOT, p), "utf-8");
    const version: string = JSON.parse(read("package.json")).version;
    expect(version).toMatch(/^\d+\.\d{1,2}\.0$/);
    expect(read("src-tauri/Cargo.toml")).toContain(`name = "agentic-story"\nversion = "${version}"`);
    expect(read("src-tauri/Cargo.lock")).toContain(`name = "agentic-story"\nversion = "${version}"`);
  });

  it("link only to files the release workflow attaches for this version", () => {
    const readJson = (p: string) => JSON.parse(readFileSync(join(REPO_ROOT, p), "utf-8"));
    const version: string = readJson("package.json").version;
    expect(readJson("src-tauri/tauri.conf.json").version).toBe(version);

    const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf-8");
    const linked = [...readme.matchAll(/releases\/latest\/download\/([^)\s]+)/g)].map((m) => m[1]);
    const name = `AgenticStory-v${publicVersion(version)}`;
    const suffixes = ["-Mac.dmg", "-Windows.exe", "-Windows-Arm.exe", "-Linux.deb", "-Linux.AppImage"];
    // Mac and Windows link straight to their file. Linux goes to the release
    // page, where the reader picks the .deb or the AppImage.
    const direct = suffixes.filter((s) => !s.startsWith("-Linux"));
    expect(linked.sort()).toEqual(direct.map((s) => name + s).sort());
    expect(readme).toContain("download-linux.svg)](../../releases/latest)");

    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/release.yml"), "utf-8");
    for (const s of suffixes) expect(workflow, s).toContain(`"$NAME${s}"`);
  });
});
