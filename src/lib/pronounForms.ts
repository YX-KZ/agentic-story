// Names and pronouns in story text (Agentic Ink 1.14).
//
// Authors write the pronoun THEY picture — `{vendor.she}`, `{vendor.his}`,
// `{vendor.Them}` — and the reader sees the cast character's word in the
// same grammatical role. A story written with a woman in mind still reads
// right when a he/him, they/them or xe/xem character is cast in the slot.
//
// This module is the single source for:
//   - the built-in pronoun sets and the TOML `pronouns` grammar,
//   - the key → role map (every form of every set is a key),
//   - the name/pronoun limits (mirrored by the Rust loader in
//     src-tauri/src/modules/character.rs — keep the two in step),
//   - resolving one key for one identity.
// Pure: no engine, no stores. InkEngine binds the resolver; StoryPlayer
// supplies identities; the conformance walker uses the engine default.

/** The five grammatical roles of an English pronoun set. */
export type PronounRole = "subject" | "object" | "possessive" | "possessivePronoun" | "reflexive";

export interface PronounForms {
  /** she / he / they / xe — "{she} left" */
  subject: string;
  /** her / him / them / xem — "you saw {her}" */
  object: string;
  /** her / his / their / xyr — "{her} hat" */
  possessive: string;
  /** hers / his / theirs / xyrs — "the hat is {hers}" */
  possessivePronoun: string;
  /** herself / himself / themself / xemself */
  reflexive: string;
}

const ROLE_ORDER: readonly PronounRole[] = [
  "subject",
  "object",
  "possessive",
  "possessivePronoun",
  "reflexive",
];

function set(subject: string, object: string, possessive: string, possessivePronoun: string, reflexive: string): PronounForms {
  return { subject, object, possessive, possessivePronoun, reflexive };
}

/**
 * Built-in sets, looked up from a short `pronouns` value ("she/her",
 * "xe/xem"). Order matters only for a bare first form shared by two sets
 * ("ze" → ze/hir, the first listed). Any other set is written in full:
 * "subject/object/possessive/possessive pronoun/reflexive".
 */
export const PRONOUN_SETS: ReadonlyArray<{ id: string; forms: PronounForms }> = [
  { id: "she/her", forms: set("she", "her", "her", "hers", "herself") },
  { id: "he/him", forms: set("he", "him", "his", "his", "himself") },
  { id: "they/them", forms: set("they", "them", "their", "theirs", "themself") },
  { id: "it/its", forms: set("it", "it", "its", "its", "itself") },
  { id: "xe/xem", forms: set("xe", "xem", "xyr", "xyrs", "xemself") },
  { id: "ze/hir", forms: set("ze", "hir", "hir", "hirs", "hirself") },
  { id: "ze/zir", forms: set("ze", "zir", "zir", "zirs", "zirself") },
  { id: "ey/em", forms: set("ey", "em", "eir", "eirs", "emself") },
  { id: "fae/faer", forms: set("fae", "faer", "faer", "faers", "faerself") },
  { id: "ve/ver", forms: set("ve", "ver", "vis", "vis", "verself") },
  { id: "e/em", forms: set("e", "em", "eir", "eirs", "emself") },
  { id: "per/per", forms: set("per", "per", "per", "pers", "perself") },
];

/** they/them — the fallback whenever pronouns are missing or unreadable. */
export const NEUTRAL_FORMS: PronounForms = PRONOUN_SETS[2].forms;

// ---------------------------------------------------------------------------
// Limits (the abuse guard). Mirrored in Rust: character.rs validate_*.
// ---------------------------------------------------------------------------

/** `first_name` / `last_name`: at most this many characters. */
export const NAME_MAX_CHARS = 32;
/** `pronouns`: at most this many characters in total. */
export const PRONOUNS_MAX_CHARS = 64;
/** Each slash-separated pronoun form: at most this many characters. */
export const PRONOUN_FORM_MAX_CHARS = 16;
/** At most this many slash-separated forms ("she/her/they/them" = 4). */
export const PRONOUN_MAX_FORMS = 10;

// "Letters" = the Unicode Alphabetic property plus the combining diacritics
// block — the same test as Rust's char::is_alphabetic + U+0300–U+036F.
const NAME_RE = /^[\p{Alphabetic}][\p{Alphabetic}̀-ͯ '’.\-]*$/u;
const FORM_RE = /^[\p{Alphabetic}̀-ͯ'’\-]+$/u;

/** Why a `first_name` / `last_name` value is unusable, or null when fine. */
export function nameProblem(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0) return "is empty";
  if ([...value].length > NAME_MAX_CHARS) return `is longer than ${NAME_MAX_CHARS} characters`;
  if (!NAME_RE.test(value)) {
    return "may only contain letters, spaces, apostrophes, hyphens and periods, and must start with a letter";
  }
  return null;
}

/** Split a `pronouns` value into lowercase forms ("She / Her" → ["she","her"]). */
function splitForms(raw: string): string[] {
  return raw
    .split("/")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
}

/** Why a `pronouns` value has the wrong SHAPE, or null when the shape is fine. */
export function pronounsShapeProblem(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0) return "is empty";
  if ([...value].length > PRONOUNS_MAX_CHARS) return `is longer than ${PRONOUNS_MAX_CHARS} characters`;
  const forms = splitForms(value);
  if (forms.length === 0) return "has no pronouns";
  if (forms.length > PRONOUN_MAX_FORMS) return `has more than ${PRONOUN_MAX_FORMS} forms`;
  for (const f of forms) {
    if ([...f].length > PRONOUN_FORM_MAX_CHARS) {
      return `form "${f}" is longer than ${PRONOUN_FORM_MAX_CHARS} characters`;
    }
    if (!FORM_RE.test(f)) {
      return `form "${f}" may only contain letters, apostrophes and hyphens (separate forms with /)`;
    }
  }
  return null;
}

export interface ParsedPronouns {
  /** The set prose uses (they/them when nothing usable was given). */
  forms: PronounForms;
  /** "set" = a built-in set, "full" = five forms written out,
   *  "none" = nothing given, "fallback" = given but unusable. */
  source: "set" | "full" | "none" | "fallback";
  /** Why the value fell back (source === "fallback"). */
  problem?: string;
}

/**
 * Parse a `pronouns` value.
 *  - "she/her", "he/him/his", "She/Her": a built-in set, matched on the
 *    first two forms, then on the first form alone ("xe" → xe/xem).
 *  - "she/they", "he/they": mixed sets — prose uses the FIRST set.
 *  - exactly five forms: written out in full (wins over the table), in the
 *    order subject/object/possessive/possessive pronoun/reflexive.
 *  - missing → they/them ("none"); unusable → they/them ("fallback").
 */
export function parsePronouns(raw: string | null | undefined): ParsedPronouns {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return { forms: NEUTRAL_FORMS, source: "none" };
  }
  const shape = pronounsShapeProblem(raw);
  if (shape) return { forms: NEUTRAL_FORMS, source: "fallback", problem: `pronouns ${shape}` };

  const forms = splitForms(raw);
  // Five forms are an explicit set and win as written ("they/them/their/
  // theirs/themselves" keeps "themselves").
  if (forms.length === 5) {
    const [subject, object, possessive, possessivePronoun, reflexive] = forms;
    return { forms: set(subject, object, possessive, possessivePronoun, reflexive), source: "full" };
  }
  if (forms.length >= 2) {
    const pair = PRONOUN_SETS.find((s) => s.forms.subject === forms[0] && s.forms.object === forms[1]);
    if (pair) return { forms: pair.forms, source: "set" };
  }
  const bySubject = PRONOUN_SETS.find((s) => s.forms.subject === forms[0]);
  if (bySubject) return { forms: bySubject.forms, source: "set" };

  return {
    forms: NEUTRAL_FORMS,
    source: "fallback",
    problem:
      `pronouns "${raw.trim()}" is not a built-in set — write all five forms: ` +
      `subject/object/possessive/possessive pronoun/reflexive (e.g. "xe/xem/xyr/xyrs/xemself")`,
  };
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** Name keys: `{vendor.first_name}`, `{vendor.last_name}` (cast slots only). */
export const NAME_KEYS = ["first_name", "last_name"] as const;
export type NameKey = (typeof NAME_KEYS)[number];

/**
 * A word that is two roles in its own set takes ONE fixed role, in this
 * priority: possessive (before a noun) first, then subject, then the rest.
 * So `{vendor.her}` / `{vendor.his}` always mean "her hat / his hat"; write
 * `{vendor.him}` / `{vendor.them}` for "saw her" and `{vendor.hers}` /
 * `{vendor.theirs}` for "it's his". `it` is the subject.
 */
const ROLE_PRIORITY: readonly PronounRole[] = [
  "possessive",
  "subject",
  "object",
  "possessivePronoun",
  "reflexive",
];

function buildPronounKeys(): ReadonlyMap<string, PronounRole> {
  const rolesByWord = new Map<string, Set<PronounRole>>();
  for (const { forms } of PRONOUN_SETS) {
    for (const role of ROLE_ORDER) {
      const word = forms[role];
      if (!rolesByWord.has(word)) rolesByWord.set(word, new Set());
      rolesByWord.get(word)!.add(role);
    }
  }
  const keys = new Map<string, PronounRole>();
  for (const [word, roles] of rolesByWord) {
    const role = ROLE_PRIORITY.find((r) => roles.has(r))!;
    keys.set(word, role);
  }
  // Plural-they reflexive: writers reach for it naturally.
  keys.set("themselves", "reflexive");
  return keys;
}

/** Every pronoun key (lowercase) and the role it stands for. */
export const PRONOUN_KEYS: ReadonlyMap<string, PronounRole> = buildPronounKeys();

/** All keys, lowercase, for docs, lint and error messages. */
export function allSlotWordKeys(): string[] {
  return [...NAME_KEYS, ...PRONOUN_KEYS.keys()];
}

export type KeyCase = "lower" | "capitalized" | "upper";

export interface ParsedKey {
  /** Lowercase base key ("her", "first_name"). */
  base: string;
  kind: "pronoun" | "name";
  role?: PronounRole;
  /** How to case the result: `she` → as is, `She` → Capitalized, `SHE` → UPPER. */
  keyCase: KeyCase;
}

/**
 * Recognize a key as written after the dot. Pronoun keys may be lowercase,
 * Capitalized (sentence start) or UPPERCASE; name keys are lowercase only.
 * Returns null for anything else.
 */
export function parseSlotWordKey(key: string): ParsedKey | null {
  if ((NAME_KEYS as readonly string[]).includes(key)) {
    return { base: key, kind: "name", keyCase: "lower" };
  }
  const lower = key.toLowerCase();
  const role = PRONOUN_KEYS.get(lower);
  if (!role) return null;
  let keyCase: KeyCase;
  if (key === lower) keyCase = "lower";
  else if (key === lower.charAt(0).toUpperCase() + lower.slice(1)) keyCase = "capitalized";
  else if (key === key.toUpperCase() && key.length > 1) keyCase = "upper";
  else return null; // mixed case like "hEr" — not a key
  return { base: lower, kind: "pronoun", role, keyCase };
}

/** Closest valid key for a typo (edit distance ≤ 2), for error messages. */
export function suggestSlotWordKey(key: string): string | null {
  const lower = key.toLowerCase();
  let best: string | null = null;
  let bestDist = 3;
  for (const candidate of allSlotWordKeys()) {
    const d = editDistance(lower, candidate);
    if (d < bestDist) {
      best = candidate;
      bestDist = d;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** What the resolver needs to know about whoever fills a slot (or the player). */
export interface SlotWordIdentity {
  /** The display name `{vendor}` prints — the fallback for both name keys. */
  displayName: string;
  firstName?: string | null;
  lastName?: string | null;
  /** The raw `pronouns` value (TOML, CHARACTERS block, or player). */
  pronouns?: string | null;
}

function applyCase(word: string, keyCase: KeyCase): string {
  if (keyCase === "upper") return word.toUpperCase();
  if (keyCase === "capitalized") return word.charAt(0).toUpperCase() + word.slice(1);
  return word;
}

function usableName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  return nameProblem(raw) === null ? raw.trim() : null;
}

/**
 * The word a key prints for one identity. Unknown keys return "" — the
 * preprocessor rejects them at load, so this only guards hand-built calls.
 */
export function resolveSlotWord(identity: SlotWordIdentity, key: string): string {
  const parsed = parseSlotWordKey(key);
  if (!parsed) return "";
  if (parsed.kind === "name") {
    const own = parsed.base === "first_name" ? identity.firstName : identity.lastName;
    return usableName(own) ?? identity.displayName;
  }
  const forms = parsePronouns(identity.pronouns).forms;
  return applyCase(forms[parsed.role!], parsed.keyCase);
}

/** The internal external the preprocessor rewrites `{slot.key}` into. */
export const SLOT_WORD_EXTERNAL = "_agentic_slot_word";

/** The owner name for the player (`{player.she}`); reserved as a slot name. */
export const PLAYER_OWNER = "player";
