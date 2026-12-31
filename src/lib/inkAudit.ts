/**
 * TypeScript port of scripts/audit_ink.sh — the beat+prose shared-segment
 * audit — so the checker CLI can report audit
 * findings in the same diagnostic stream as lint and compile errors.
 *
 * The shell script remains the gate of record in `pnpm test:stories`; the
 * parity test in inkCheck.test.ts diffs this port against it over every
 * story in the repo, so the two can never drift silently.
 *
 * Logic (mirrors the awk exactly): a "segment" runs between pause markers
 * (`...`), choice lines, and scene headers. A segment containing BOTH a
 * `# beat:` and at least one authored prose line is flagged, unless the
 * segment carries the per-segment opt-in comment `// audit-ok: beat-prose`
 * or its own tags declare a conversation (CONVERSATION_TAG).
 */

export interface AuditFinding {
  /** Line of the `# beat:` in the flagged segment (1-based). */
  beatLine: number;
  /** Line of the first prose in the flagged segment (1-based). */
  proseLine: number;
  /** The scene header line text (`=== knot ===` / `= stitch`). */
  scene: string;
}

const SCENE_HEADER = /^(===|=) /;
const AUDIT_OK = /\/\/\s*audit-ok:\s*beat-prose/;
const STRUCTURAL =
  /^(#|-|~|\{|\})|^VAR |^CONST |^LIST |^STORY_STAT /;
/**
 * A segment whose own tags declare a conversation (a positive or infinite
 * `# max_exchanges:`, or `# llm_scoring: true`): its prose plays around the
 * conversation — closing narration after the player has talked — which is
 * the intended rhythm, not an accidental extra tap. Never flagged (1.13).
 */
const CONVERSATION_TAG =
  /^#\s*max_exchanges:\s*(infinite|[1-9])|^#\s*llm_scoring:\s*true/;

export function auditInkSource(source: string): AuditFinding[] {
  const findings: AuditFinding[] = [];
  let scene = "";
  let beatLine = 0;
  let proseLine = 0;
  let ok = false;
  let conversation = false;

  const reset = () => {
    beatLine = 0;
    proseLine = 0;
    ok = false;
    conversation = false;
  };
  const flush = () => {
    if (scene && beatLine && proseLine && !ok && !conversation) {
      findings.push({ beatLine, proseLine, scene });
    }
    reset();
  };

  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    if (SCENE_HEADER.test(raw)) {
      flush();
      scene = raw;
      continue;
    }
    if (/^# beat:/.test(raw) && !beatLine) beatLine = lineNo;
    const l = raw.replace(/^\s+/, "");
    if (AUDIT_OK.test(l)) {
      ok = true;
      continue;
    }
    if (l === "" || l.startsWith("//")) continue;
    if (l === "...") {
      if (beatLine && proseLine && !ok && !conversation) {
        findings.push({ beatLine, proseLine, scene });
      }
      reset();
      continue;
    }
    if (/^[+*]/.test(l)) {
      reset();
      continue;
    }
    if (CONVERSATION_TAG.test(l)) conversation = true;
    if (STRUCTURAL.test(l) || l === "*/") continue;
    if (!proseLine) proseLine = lineNo;
  }
  flush();
  return findings;
}
