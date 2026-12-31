// # decide: tag handler (SPLIT-P8c) — the general LLM classifier. Round 1
// kept this in the component as a "flow concern", but its only state touch
// is the engine; the call site inside advanceAndCollectInner is unchanged,
// so the single-pipeline rule holds.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { decideCategory } from "$lib/decide";
import { parseOptionValue, type ParsedDecideOption } from "$lib/storyPlayerHelpers";
import type { InkEngine } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

export interface DecideTagCtx {
  getEngine(): InkEngine | null;
}

export function createDecideTag(ctx: DecideTagCtx) {
  /**
   * Process a # decide: tag — the general LLM classifier.
   *
   * Picks the best-matching # option: for the (already $var$-expanded) input,
   * optionally records the chosen label in # decide_var:, and — the common
   * case — JUMPS to the chosen option's `-> knot` divert. Because the handler
   * performs the jump itself (awaited before the next continue), there is no
   * Ink conditional racing the async result.
   *
   * Returns true when it redirected the story (caller should `continue`).
   */
  async function processDecideTag(tags: StoryTags): Promise<boolean> {
    const engine = ctx.getEngine();
    const input = ((tags.decide as string) ?? "").trim();
    const rawOptions = (tags._options as string[] | undefined) ?? [];
    const options = rawOptions
      .map(parseOptionValue)
      .filter((o): o is ParsedDecideOption => o !== null);

    if (options.length === 0) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity: "warning",
        source: "decide",
        message: `# decide: "${input}" ignored — no # option: lines in this beat`,
        details: { input },
      });
      return false;
    }

    const result = await decideCategory(
      input,
      options.map((o) => ({ label: o.label, description: o.description, divert: o.divert }))
    );

    // No verdict (empty input / no label / timeout / error): do NOT jump —
    // the knot's own fallback divert is the authored no-match lane. Guessing
    // an option here live-routed an empty input into the injury flow.
    if (result.index === -1) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity: "warning",
        source: "decide",
        message: `# decide: "${input}" → no verdict — taking the knot's fallback divert (${result.reasoning})`,
        details: { input, options: options.map((o) => o.label), ...result },
      });
      return false;
    }
    const chosen = options[result.index];

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "safe",
      source: "decide",
      message: `# decide: "${input}" → "${chosen.label}"${result.fallback ? " (fallback)" : ""}${chosen.divert ? ` → ${chosen.divert}` : ""}`,
      details: { input, options: options.map((o) => o.label), ...result },
    });

    // Optional: record the chosen label in the author's VAR (guarded — only
    // written if the author declared it).
    const decideVar = ((tags.decide_var as string) ?? "").trim();
    if (decideVar && engine && engine.getVariable(decideVar) !== null) {
      try {
        engine.setVariable(decideVar, chosen.label);
      } catch {
        /* var may not be declared */
      }
    }

    // Route: jump to the chosen option's divert, if it has one.
    if (chosen.divert && engine) {
      engine.jumpToKnot(chosen.divert);
      return true;
    }
    return false;
  }

  return { processDecideTag };
}
