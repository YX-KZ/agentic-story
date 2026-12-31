// Live grammar bench — runs ONLY against a llama-server you point it at.
//
//   LLAMA_BENCH_URL=http://127.0.0.1:<port> pnpm bench:grammar
//   BENCH_TRIALS=20 (default)  BENCH_SLOT=0 (default; never a dialogue slot 3+)
//   BENCH_FIXTURE=<name>       run one fixture only
//   BENCH_OUT=<file.md>        also append the result table to this file
//
// For every fixture under ./fixtures it replays the captured prompt N times in
// a 2×2 matrix — JSON grammar on/off × the app's repeat penalty on/off — over
// the real streaming endpoint (`stream: true`, like the app), feeds the tokens
// through the SAME parsers the app uses, and classifies each reply. The cell
// the app actually sends (grammar on + repeat penalty 1.15) must pass N/N (the
// 20/20 target) and must stream token by token; the other three cells are
// measured and printed so a later decision about the penalty is made on
// numbers, not memory. Without LLAMA_BENCH_URL the whole file is skipped, so
// `pnpm test` never touches a server.
//
// Last recorded run (2026-11-03, Gemma 4 E4B Q5_K_XL, b11721, 20 trials/cell):
//   grammar on,  penalty 1.15 → 20/20 string, ttft 1683 ms, 9 words/stmt   (shipped)
//   grammar on,  no penalty   → 19/20 (1 list parsed 1-of-3), 12 words/stmt
//   grammar off, penalty 1.15 → 5/20: 10 arrays, 5 fenced                   (the bug)
//   grammar off, no penalty   → 0/20: 19 fenced, 1 bad JSON; 13 words/stmt
//
// Why a vitest file and not a script: it imports the app's own schema builders
// and parsers through $lib, so the bench can't drift from what ships.

import { describe, expect, it } from "vitest";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createDialogueStreamParser } from "$lib/player/dialogueStreamParser";
import { createNumberedListParser } from "$lib/player/monologuePlan";
import { extractDialogue } from "$lib/storyPlayerHelpers";
import {
  characterReplyFormat,
  GOAL_JUDGE_FORMAT,
  MONOLOGUE_PLAN_FORMAT,
  type JsonSchemaFormat,
} from "$lib/llmSchemas";

const URL = process.env.LLAMA_BENCH_URL;
const TRIALS = Number(process.env.BENCH_TRIALS ?? 20);
const SLOT = Number(process.env.BENCH_SLOT ?? 0);
const ONLY = process.env.BENCH_FIXTURE;

interface Fixture {
  name: string;
  about?: string;
  format: "monologue_plan" | "character_reply" | "character_reply_goal" | "goal_judge";
  check: "monologue" | "reply" | "goal_judge";
  statements?: number;
  wordTargets?: (number | null)[];
  temperature: number;
  maxTokens: number;
  system: string;
  user: string;
}

const FORMATS: Record<Fixture["format"], JsonSchemaFormat> = {
  monologue_plan: MONOLOGUE_PLAN_FORMAT,
  character_reply: characterReplyFormat(),
  character_reply_goal: characterReplyFormat({ goal: true }),
  goal_judge: GOAL_JUDGE_FORMAT,
};

interface Cell {
  grammar: boolean;
  penalty: boolean;
}
const MATRIX: Cell[] = [
  { grammar: true, penalty: true },
  { grammar: true, penalty: false },
  { grammar: false, penalty: true },
  { grammar: false, penalty: false },
];

interface Trial {
  ok: boolean;
  shape: string;
  ttftMs: number;
  totalMs: number;
  words: number[];
  streamedFirstToken: boolean;
}

function loadFixtures(): Fixture[] {
  const dir = join(__dirname, "fixtures");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Fixture)
    .filter((f) => !ONLY || f.name === ONLY);
}

/** One streamed call, replaying the app's request shape (see stream_completion). */
async function runOnce(fx: Fixture, cell: Cell): Promise<Trial> {
  const body: Record<string, unknown> = {
    messages: [
      { role: "system", content: fx.system },
      { role: "user", content: fx.user },
    ],
    temperature: fx.temperature,
    max_tokens: fx.maxTokens,
    id_slot: SLOT,
    cache_prompt: false,
    stream: true,
  };
  if (cell.penalty) Object.assign(body, { repeat_penalty: 1.15, repeat_last_n: 128 });
  if (cell.grammar) body.response_format = FORMATS[fx.format];

  const t0 = performance.now();
  const res = await fetch(`${URL}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw new Error(`llama-server ${res.status}: ${await res.text()}`);

  const parser = createDialogueStreamParser();
  let full = "";
  let ttftMs = 0;
  let deltas = 0;
  let streamedFirstToken = false;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let carry = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    carry += decoder.decode(value, { stream: true });
    const lines = carry.split("\n");
    carry = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:") || line.trim() === "data: [DONE]") continue;
      const chunk = JSON.parse(line.slice(5));
      const piece: string = chunk.choices?.[0]?.delta?.content ?? "";
      if (!piece) continue;
      deltas++;
      if (ttftMs === 0) ttftMs = performance.now() - t0;
      full += piece;
      parser.feed(piece);
    }
  }
  const totalMs = performance.now() - t0;
  // Did the first spoken word arrive before the reply was complete? (Token
  // deltas > 1 and the parser saw dialogue mid-stream.)
  streamedFirstToken = deltas > 1 && parser.getAccumulatedDialogue().length > 0;

  return classify(fx, full, parser.getAccumulatedDialogue(), { ttftMs, totalMs, streamedFirstToken });
}

const words = (s: string) => (s.trim() ? s.trim().replace(/^\d+[.)]\s*/, "").split(/\s+/).length : 0);

function classify(
  fx: Fixture,
  full: string,
  streamed: string,
  timing: { ttftMs: number; totalMs: number; streamedFirstToken: boolean }
): Trial {
  const fenced = full.trimStart().startsWith("```");
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(full.replace(/^```(?:json)?\s*/, "").replace(/\s*```\s*$/, ""));
  } catch {
    /* classified below */
  }
  const obj = (parsed ?? {}) as Record<string, unknown>;

  if (fx.check === "goal_judge") {
    const ok = parsed !== null && !fenced && typeof obj.goal_achieved === "boolean";
    return { ok, shape: ok ? "bool" : parsed === null ? "bad-json" : "wrong-type", words: [], ...timing };
  }

  // Reply / monologue: dialogue must be ONE string, no fence, and the
  // streaming parser must have seen the same text the final parse yields.
  const d = obj.dialogue;
  let shape: string;
  if (parsed === null) shape = "bad-json";
  else if (Array.isArray(d)) shape = "array";
  else if (typeof d !== "string") shape = "no-dialogue";
  else if (fenced) shape = "fenced";
  else shape = "string";
  let ok = shape === "string" && extractDialogue(full) === d && streamed === d;

  const w: number[] = [];
  if (fx.check === "monologue" && typeof d === "string") {
    const n = fx.statements ?? 1;
    const listParser = createNumberedListParser(n);
    listParser.feed(d);
    const items = listParser.end();
    if (items.length !== n) {
      ok = false;
      shape += `/${items.length}-of-${n}`;
    }
    for (const it of items) w.push(words(it));
  }
  return { ok, shape, words: w, ...timing };
}

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Markdown table of the result rows — written straight to stdout (vitest
 *  swallows console output on a passing run) and to BENCH_OUT when set. */
function report(rows: Record<string, string | number>[]): void {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]);
  const line = (cells: (string | number)[]) => `| ${cells.join(" | ")} |\n`;
  let md = `\n### grammar bench — ${new Date().toISOString()} — ${URL} — ${TRIALS} trials/cell\n\n`;
  md += line(cols) + line(cols.map(() => "---"));
  for (const r of rows) md += line(cols.map((c) => r[c]));
  process.stdout.write(md);
  if (process.env.BENCH_OUT) appendFileSync(process.env.BENCH_OUT, md);
}

describe.skipIf(!URL)("grammar bench (live llama-server)", () => {
  const fixtures = loadFixtures();

  for (const fx of fixtures) {
    it(
      `${fx.name}: the shipped config passes ${TRIALS}/${TRIALS}; the other cells are measured`,
      { timeout: 4 * TRIALS * 30_000 },
      async () => {
        const rows: Record<string, string | number>[] = [];
        const failures: string[] = [];
        for (const cell of MATRIX) {
          const trials: Trial[] = [];
          for (let i = 0; i < TRIALS; i++) trials.push(await runOnce(fx, cell));
          const pass = trials.filter((t) => t.ok).length;
          const shapes = trials.reduce<Record<string, number>>((acc, t) => {
            acc[t.shape] = (acc[t.shape] ?? 0) + 1;
            return acc;
          }, {});
          const allWords = trials.flatMap((t) => t.words);
          rows.push({
            fixture: fx.name,
            grammar: cell.grammar ? "on" : "off",
            penalty: cell.penalty ? "1.15" : "none",
            pass: `${pass}/${TRIALS}`,
            shapes: JSON.stringify(shapes),
            "ttft ms (median)": Math.round(median(trials.map((t) => t.ttftMs))),
            "total ms (median)": Math.round(median(trials.map((t) => t.totalMs))),
            "words/stmt (median)": allWords.length ? median(allWords) : "-",
            "streamed": trials.every((t) => t.streamedFirstToken) ? "yes" : "NO",
          });
          // The gate applies to the configuration the app sends (see
          // stream_completion: repeat_penalty 1.15 + the offered grammar).
          const shipped = cell.grammar && cell.penalty;
          if (shipped && pass !== TRIALS) {
            failures.push(`shipped config (grammar on, penalty 1.15): ${pass}/${TRIALS} — ${JSON.stringify(shapes)}`);
          }
          if (shipped && !trials.every((t) => t.streamedFirstToken)) {
            failures.push(`shipped config (grammar on, penalty 1.15): a reply did not stream token by token`);
          }
        }
        report(rows);
        expect(failures, failures.join("\n")).toEqual([]);
      }
    );
  }
});
