// Player identity resolution (identity phase I3) — who the player is to the
// SPEAKING character, resolved fresh on every generation and rendered as the
// 👤 identity block at the top of the Stats section.
//
// The layer order:
//
//   belief fact  — what THIS character believes (the name the player gave
//                  them in-world; `player.known_as` in the character's .mv2)
//   story VARs   — `_player_name` / `_player_pronouns` / `_player_persona`
//                  (the script casts the player, or collects a sheet with
//                  choices + `# input_var:`)
//   settings sheet — the player's permanent character sheet
//   anonymous    — name unknown, never invented
//
// What the character CALLS the player: belief > story name > sheet name.
// **Characters know the sheet BY DEFAULT** (a lazily-authored story must
// not produce a who-are-you moment every session; a player who wants to be
// unknown leaves the sheet empty). The author's per-character switch is
// `_player_unknown` — a comma slot-list or "all" — which denies those
// characters the sheet; `_player_known` (same grammar) re-grants over a
// denial, so `_player_unknown = "all"` + `_player_known = "stalker"` is the
// abduction shape: nobody knows you except the one who's been watching.
// Both are plain VARs, so `~` logic can flip them mid-story (unmaskings,
// amnesia scenes).
//
// A DENIED sheet name (and persona) never enters the prompt at all —
// telling the model "their real name is X but you don't know it" is exactly
// the leak a weak model would blurt. The exception is an established belief:
// once the player has GIVEN a name, being told is being told — the denial
// doesn't apply, and the sheet may appear beside the belief as the
// role-play truth layer (they told Vale "Bob"; the sheet says James; Vale
// calls them Bob). PRONOUNS always inject when known regardless of every
// gate — a name can be a secret, pronouns are not, and the unhinted "(She
// has grit)" internal-monologue drift is the first step of the misnaming
// corruption this system exists to kill.
//
// Memory stays canonical regardless of everything here: frames and compacted
// statements always say "the player" — these names are content the DIALOGUE
// layer renders, never memory keys.

import type { PlayerSettings } from "$lib/bridge";

export interface ResolvedPlayerIdentity {
  /** What this character calls the player right now; null = nameless. */
  callName: string | null;
  /** Where the call-name came from. */
  nameSource: "belief" | "story" | "sheet" | null;
  /** Always injected when known (story VARs > sheet). */
  pronouns: string | null;
  /** Persona VISIBLE to this character (story persona always; sheet persona
   *  only when the sheet is granted/known — same gate as the sheet name). */
  persona: string | null;
  /** The in-world name the player gave this character, if any. */
  beliefName: string | null;
  /** The role-play truth name (story VAR > sheet), independent of grants —
   *  rendered only beside an established belief. */
  truthName: string | null;
}

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** Is this slot named in a `_player_known` / `_player_unknown` value?
 *  Shared grammar: comma list of slot names, or "all" ("all" applies even
 *  when no slot name is in scope). */
function listNamesSlot(list: string | null, slotName: string | undefined): boolean {
  if (!list) return false;
  const tokens = list
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  if (tokens.includes("all")) return true;
  if (!slotName) return false;
  return tokens.includes(slotName.trim().toLowerCase());
}

/**
 * Does this character know the player's sheet?
 *
 * Default: YES — a story that declares nothing gets sheet-aware characters.
 * `_player_unknown` (comma slot-list or "all") denies slots;
 * `_player_known` (same grammar) re-grants over a denial (the abduction
 * shape: `_player_unknown = "all"` + `_player_known = "stalker"`).
 */
export function characterKnowsSheet(
  known: string | null,
  unknown: string | null,
  slotName: string | undefined
): boolean {
  if (listNamesSlot(known, slotName)) return true;
  return !listNamesSlot(unknown, slotName);
}

/** Pure resolution — see the module header for the layer order. */
export function resolvePlayerIdentity(args: {
  sheet: PlayerSettings | null | undefined;
  getVar: (name: string) => unknown;
  /** `player.known_as` belief from the speaker's character store. */
  belief: string | null | undefined;
  slotName: string | undefined;
}): ResolvedPlayerIdentity {
  const storyName = str(args.getVar("_player_name"));
  const storyPronouns = str(args.getVar("_player_pronouns"));
  const storyPersona = str(args.getVar("_player_persona"));
  const known = str(args.getVar("_player_known"));
  const unknown = str(args.getVar("_player_unknown"));

  const sheetName = str(args.sheet?.name);
  const sheetPronouns = str(args.sheet?.pronouns);
  const sheetPersona = str(args.sheet?.persona);

  const knowsSheet = characterKnowsSheet(known, unknown, args.slotName);
  const beliefName = str(args.belief);
  const truthName = storyName ?? sheetName;

  let callName: string | null;
  let nameSource: ResolvedPlayerIdentity["nameSource"];
  if (beliefName) {
    callName = beliefName;
    nameSource = "belief";
  } else if (storyName) {
    callName = storyName;
    nameSource = "story";
  } else if (knowsSheet && sheetName) {
    callName = sheetName;
    nameSource = "sheet";
  } else {
    callName = null;
    nameSource = null;
  }

  // Sheet persona follows the sheet-name gate (knows the sheet, or the
  // player has already presented themselves to this character); story
  // persona is the author's call and always shows.
  const sheetKnown = knowsSheet || beliefName !== null;
  const persona = storyPersona ?? (sheetKnown ? sheetPersona : null);

  return {
    callName,
    nameSource,
    pronouns: storyPronouns ?? sheetPronouns,
    persona,
    beliefName,
    truthName,
  };
}

/**
 * The 👤 identity block — always present (the anonymous line is the fix for
 * the "unnamed interlocutor vacuum" that let any proper noun in context
 * become the player). Rendered at the top of the Stats section.
 */
export function buildIdentityLines(id: ResolvedPlayerIdentity): string {
  const pron = id.pronouns
    ? ` (${id.pronouns})`
    : " (they/them unless they say otherwise)";

  if (!id.callName) {
    return (
      `👤 The player: name unknown to you${pron} — they have not told you ` +
      `their name. Never invent one, and never borrow a name you heard in ` +
      `the scene or the direction.\n`
    );
  }

  // Display identity: the role-play truth when it exists, else the belief.
  const display = id.nameSource === "belief" ? (id.truthName ?? id.callName) : id.callName;
  let block = `👤 The player: ${display}${pron}`;
  if (id.persona) block += ` — ${id.persona}`;
  block += ".\n";

  if (
    id.nameSource === "belief" &&
    id.truthName &&
    id.truthName.toLowerCase() !== id.callName.toLowerCase()
  ) {
    block +=
      `You know them as "${id.callName}" — the name they gave you, and what ` +
      `you call them. Players go by different names in different adventures; ` +
      `that is normal role-play. If they correct you, believe them.\n`;
  }
  return block;
}

/**
 * The ask-for-name nudge — appended after the stat-ladder lines when the
 * character has talked with a nameless player long enough to care. Desire
 * scales with familiar × willing (raw stats; the text is stage direction,
 * never numbers). Thresholds are knobs.
 */
export function askNudge(familiar: number, willing: number, nameKnown: boolean): string {
  if (nameKnown || familiar < 10) return "";
  if (willing < 0) {
    return "You still don't know their name and don't much care. If it comes up, fine.\n";
  }
  if (familiar >= 25 && willing > 20) {
    return (
      "You genuinely like this person and still don't know their name — it " +
      "bothers you. Make a point of asking.\n"
    );
  }
  return (
    "You've talked a few times and still don't know their name — it's " +
    "starting to feel odd. Ask naturally when there's an opening.\n"
  );
}

/**
 * The player-voice identity for the wheel fill — the wheel writes the
 * PLAYER's own lines, and the player always knows who they are, so grants
 * don't apply: story VARs > sheet, all fields. "" when nothing is set.
 */
export function playerVoiceIdentity(
  sheet: PlayerSettings | null | undefined,
  getVar: (name: string) => unknown
): string {
  const name = str(getVar("_player_name")) ?? str(sheet?.name);
  const pronouns = str(getVar("_player_pronouns")) ?? str(sheet?.pronouns);
  const persona = str(getVar("_player_persona")) ?? str(sheet?.persona);
  if (!name && !pronouns && !persona) return "";
  let out = name ?? "The player";
  if (pronouns) out += ` (${pronouns})`;
  if (persona) out += ` — ${persona}`;
  return out;
}

export interface PlayerIdentityCtx {
  /** The settings player sheet (live — edits apply next generation). */
  getSheet(): PlayerSettings | null | undefined;
  /** Ink VAR read (engine.getVariable), or undefined when no engine. */
  getVar(name: string): unknown;
  /** `player.known_as` belief from the speaker's character store; resolves
   *  null when there is no session, no store, or no fact. Must never throw. */
  fetchBelief(speaker: string | undefined): Promise<string | null>;
}

/** Factory used by StoryPlayer + the conversation pipeline. */
export function createPlayerIdentity(ctx: PlayerIdentityCtx) {
  async function resolveForSpeaker(
    speaker: string | undefined
  ): Promise<ResolvedPlayerIdentity> {
    const belief = await ctx.fetchBelief(speaker).catch(() => null);
    return resolvePlayerIdentity({
      sheet: ctx.getSheet(),
      getVar: ctx.getVar,
      belief,
      slotName: speaker,
    });
  }

  /** Sync player-voice line for the wheel fill. */
  function voiceIdentity(): string {
    return playerVoiceIdentity(ctx.getSheet(), ctx.getVar);
  }

  return { resolveForSpeaker, voiceIdentity };
}
