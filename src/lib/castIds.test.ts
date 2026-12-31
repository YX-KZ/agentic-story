/**
 * Every character id a repo story names — a CHARACTERS-block `default:` or a
 * `_compatible_characters` / story.json `compatible_characters` entry — must
 * name a character folder that exists and loads.
 *
 * The folder name IS the character's id, so a renamed folder silently breaks
 * every story that names it: the slot falls back to a stand-in and the picker
 * floats nothing. That happened (`_showcase` kept `detective` for two weeks
 * after the folder became `aria_vale`), and nothing caught it.
 *
 * Resolution mirrors the app (`resolve_character_dir`): the player library
 * `characters/{id}/` first, then the story's own `stories/{story}/characters/{id}/`.
 * A folder "loads" when it holds a definition the app finds: `{id}.toml`,
 * `character.toml`, or its only root `.toml` (`find_character_toml`).
 *
 * Conformance and recipe fixtures are byte-frozen and exempt.
 *
 * These tests judge what the repo ships, never what was played in this
 * checkout. Playing adds folders to `characters/`: "Add to My Characters"
 * copies a story's cast member there. That is normal use and must not fail
 * a test.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..");
const STORIES = join(REPO_ROOT, "stories");
const LIBRARY = join(REPO_ROOT, "characters");

/**
 * Ids the repo does not ship where the story looks for them, each with why.
 * `story/id` → reason. Such an id resolves only after the player has put the
 * character in their library, so both states pass: missing, or present and
 * loading.
 */
const ALLOWED: Record<string, string> = {
  // Taught, not shipped in the library: the trainer is Coach Workout's own
  // cast member. Until the player promotes him the slot plays a stand-in and
  // the outfit exhibits say how to add him (showcase.test.ts pins that).
  "_showcase/reyes_mendez_coach": "another story's cast member, reached by promotion",
};

/**
 * Files git tracks under `characters/<id>/`, or null when that can't be
 * asked (a source archive has no git checkout).
 */
function trackedInLibrary(id: string): string[] | null {
  if (!existsSync(join(REPO_ROOT, ".git"))) return null;
  const out = spawnSync("git", ["-C", REPO_ROOT, "ls-files", "-z", "--", `characters/${id}/`], {
    encoding: "utf8",
  });
  return out.status === 0 ? out.stdout.split("\0").filter(Boolean) : null;
}

function hasDefinition(dir: string, id: string): boolean {
  if (existsSync(join(dir, `${id}.toml`)) || existsSync(join(dir, "character.toml"))) return true;
  const tomls = readdirSync(dir).filter(
    (n) => n.toLowerCase().endsWith(".toml") && statSync(join(dir, n)).isFile(),
  );
  return tomls.length === 1;
}

/** Where the app would load `id` from for `story`, or null. */
function resolve(story: string, id: string): string | null {
  for (const dir of [join(LIBRARY, id), join(STORIES, story, "characters", id)]) {
    if (existsSync(dir) && statSync(dir).isDirectory()) return dir;
  }
  return null;
}

/** Some story has `id` in its own cast: the folder a promotion copies. */
function isSomeStorysCastMember(id: string): boolean {
  return readdirSync(STORIES).some((s) => existsSync(join(STORIES, s, "characters", id)));
}

interface CastRef {
  story: string;
  id: string;
  where: string;
}

function castRefs(): CastRef[] {
  const refs: CastRef[] = [];
  for (const story of readdirSync(STORIES)) {
    if (story.startsWith("conformance_") || story.startsWith("recipe_")) continue;
    const dir = join(STORIES, story);
    if (!statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir).filter((n) => n.endsWith(".ink"))) {
      const src = readFileSync(join(dir, file), "utf-8");
      const block = /\/\*\s*\n\s*CHARACTERS:([\s\S]*?)\*\//.exec(src)?.[1] ?? "";
      for (const m of block.matchAll(/^\s*default:\s*([A-Za-z0-9_-]+)\s*$/gm)) {
        refs.push({ story, id: m[1], where: `${file} default:` });
      }
      const compat = /^VAR _compatible_characters\s*=\s*"([^"]*)"/m.exec(src)?.[1] ?? "";
      for (const id of compat.split(",").map((s) => s.trim()).filter(Boolean)) {
        refs.push({ story, id, where: `${file} _compatible_characters` });
      }
    }
    const json = join(dir, "story.json");
    if (existsSync(json)) {
      const ids: unknown = JSON.parse(readFileSync(json, "utf-8")).compatible_characters;
      if (Array.isArray(ids)) {
        for (const id of ids) refs.push({ story, id: String(id), where: "story.json compatible_characters" });
      }
    }
  }
  return refs;
}

describe("story cast ids", () => {
  const refs = castRefs();

  it("finds the references", () => {
    expect(refs.some((r) => r.story === "_sarah_street_corner" && r.id === "sarah_baker_base")).toBe(true);
  });

  it("every named character resolves for its story and loads", () => {
    const broken: string[] = [];
    for (const { story, id, where } of refs) {
      const dir = resolve(story, id);
      if (!dir) {
        // An allowlisted id is missing until the player adds the character.
        if (ALLOWED[`${story}/${id}`]) continue;
        broken.push(`${story} (${where}): "${id}" is not in characters/ or the story's own characters/`);
      } else if (!hasDefinition(dir, id)) {
        broken.push(`${story} (${where}): "${id}" has no TOML the app would load`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("every allowlisted exception is still needed and names a character a player can add", () => {
    for (const key of Object.keys(ALLOWED)) {
      const [story, id] = key.split("/");
      expect(refs.some((r) => r.story === story && r.id === id), `${key} is no longer referenced`).toBe(true);
      // Promotion copies a story's cast member, so one must exist to copy.
      expect(isSomeStorysCastMember(id), `${key}: no story has "${id}" in its cast`).toBe(true);
      // Not needed once the repo ships the character where the story looks.
      // A copy the player made is not shipped: it is in no commit.
      expect(existsSync(join(STORIES, story, "characters", id)), `${key} is the story's own cast member now: drop it from ALLOWED`).toBe(false);
      expect(trackedInLibrary(id) ?? [], `${key} ships in characters/ now: drop it from ALLOWED`).toEqual([]);
    }
  });
});
