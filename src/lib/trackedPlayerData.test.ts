/**
 * Play data is never committed.
 *
 * The app writes what a player's sessions produce into a `memories/` folder:
 * a character's own (`characters/<id>/memories/`), a story's own
 * (`stories/<id>/memories/`) and each of a story's cast members' own
 * (`stories/<id>/characters/<slot>/memories/`). Those folders belong to the
 * app and hold private history, so nothing in one may be in git: not the
 * app's files and not a file someone put there by hand.
 *
 * The one exception is the golden player-data fixtures: synthetic files made
 * by a checked-in builder (AGENTS.md §9).
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");
const FIXTURES = "src-tauri/tests-fixtures/player_data/";

const git = (...args: string[]) =>
  spawnSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

/** A source archive has no git checkout: there is nothing to check there. */
const inGitCheckout =
  existsSync(join(REPO_ROOT, ".git")) && git("rev-parse", "--is-inside-work-tree").status === 0;

const trackedFiles = () => git("ls-files", "-z").stdout.split("\0").filter(Boolean);
const isIgnored = (path: string) => git("check-ignore", "-q", "--no-index", path).status === 0;

describe.skipIf(!inGitCheckout)("play data stays out of git", () => {
  it("tracks no file inside a memories folder", () => {
    const tracked = trackedFiles().filter(
      (file) => /(^|\/)memories\//i.test(file) && !file.startsWith(FIXTURES),
    );
    expect(tracked, "move these out of git: a memories folder is never committed").toEqual([]);
  });

  it("tracks no play data under stories or characters", () => {
    const playData = /(^|\/)(stats\.ya?ml|[^/]*_state\.ya?ml|[^/]*\.mv2(\.[^/]*)?)$/i;
    const tracked = trackedFiles().filter(
      (file) => /^(stories|characters)\//.test(file) && playData.test(file),
    );
    expect(tracked, "play data is never committed").toEqual([]);
  });

  it("ignores every memories folder of a story, its cast and a character", () => {
    const ignored = [
      "stories/closing_time/memories/stats.yaml",
      "stories/closing_time/memories/flashback.png",
      "stories/closing_time/memories/notes/readme.txt",
      "stories/closing_time/characters/mara/memories/state.yml",
      "stories/closing_time/characters/mara/memories/portrait.png",
      "characters/mara_quinn_harbor/memories/state.yml",
      "characters/mara_quinn_harbor/memories/portrait.png",
    ];
    expect(ignored.filter((path) => !isIgnored(path))).toEqual([]);
  });

  it("still lets an author's own files and the golden fixtures in", () => {
    const wanted = [
      "stories/closing_time/closing_time.ink",
      "stories/closing_time/characters/mara/character.toml",
      "characters/mara_quinn_harbor/character.toml",
      `${FIXTURES}v4/stories/fixture_story/memories/stats.yaml`,
      `${FIXTURES}v4/stories/fixture_story/memories/story.mv2`,
      `${FIXTURES}v4/characters/fixture_character/memories/state.yml`,
    ];
    expect(wanted.filter(isIgnored)).toEqual([]);
  });
});
