// Prompt-section builders (SPLIT-P8e) — the stat-ladder register, the Stats
// section (relationship register + memory rating + image/outfit appearance
// context), the # direction_<slot>: standing direction, and the prompt
// diagnostics logger. These feed assembleBeatPrompt / the conversation
// pipeline.
//
// What the outfitRequestPromptPattern canary actually pins: the STABILITY
// GRADIENT of the section order (no section may precede one that changes more
// often — this is what keeps the KV-cache prefix alive across turns) and the
// Active-Selection → Scene-Direction adjacency. Individual strings are not
// frozen; a section's stability CLASS is. Moving a builder's output to a
// different point in the gradient is a latency change, so re-read the
// gradient comment in assembleBeatPrompt before reordering anything.
//
// Stays in StoryPlayer: getActiveOutfitBeatHint (reads the transition-hint
// per-knot state that applyTagEffects/resetOnKnotChange own).

import { addLogEntry } from "$lib/stores/transparencyStore";
import { resolveLadderBand } from "$lib/statLadder";
import { findOutfitItem, resolveOutfitRequestLabel } from "$lib/outfitSelector";
import { extractSidecarDescription } from "$lib/storyPlayerHelpers";
import { estimateTokens, type PromptSectionDiagnostic } from "$lib/dialoguePrompt";
import type { Character } from "$lib/bridge";
import type { InkEngine } from "$lib/inkEngine";
import { DIRECTION_VAR_PREFIX, type StoryTags } from "$lib/inkTagRegistry";
import type { RosterSlotsState } from "./characterRoster";
import { askNudge, buildIdentityLines, type ResolvedPlayerIdentity } from "./playerIdentity";

export interface PromptSectionsCtx {
  /** The component's live characterSlots $state proxy. */
  getCharacterSlots(): RosterSlotsState;
  getEngine(): InkEngine | null;
  getCurrentTags(): StoryTags;
}

export function createPromptSections(ctx: PromptSectionsCtx) {
  /**
   * Standing soft direction for a slot, or "". Two layers (Agentic Ink 1.5):
   *
   *   1. Scene override — the `# direction_<slot>:` knot tag (sticky in knot,
   *      cleared on knot exit). Wins while present.
   *   2. Story-scoped brief — the `_direction_<slot>` Ink VAR, set once with
   *      plain logic (`~ _direction_guard = "..."`) and following the
   *      character through every knot and save until reassigned.
   *
   * Only the SPEAKING slot's direction is resolved, so a brief never reaches
   * another character in the same room.
   *
   * A SECTION, not a fragment appended to Delivery. It is the most stable
   * large block in the whole user message — a story that hands a character a
   * role brief passes hundreds of tokens through here, unchanged for the
   * entire story. The VAR layer also keeps the section PRESENT across knot
   * changes; when standing direction lived only in the toggling knot tag, a
   * knot without it made the section vanish and re-prefilled everything
   * behind it. See the stability gradient in assembleBeatPrompt.
   */
  function getStandingDirection(slotName?: string): string {
    if (!slotName) return "";
    let text = ctx.getCurrentTags()[`direction_${slotName}`];
    if (typeof text !== "string" || !text.trim()) {
      const engine = ctx.getEngine();
      const varValue = engine?.getVariable(`${DIRECTION_VAR_PREFIX}${slotName}`);
      // Tag values arrive already $var$-expanded (expandTagValues); expand
      // the VAR layer too so both carriers behave identically.
      text = typeof varValue === "string" && varValue.trim() ? engine!.expandVariables(varValue) : "";
    }
    if (typeof text !== "string" || !text.trim()) return "";
    return `Standing direction: ${text.trim()} (Follow this unless the scene direction or the conversation gives you a strong reason not to.)\n\n`;
  }

  /**
   * The character's authored register for the CURRENT standing/willing (and
   * optional familiar) values — one line of stage direction per axis that has a
   * ladder. This is how the built-in relationship stats steer the LLM WITHOUT
   * ever injecting a raw number (author-driven; the Transparency Pane still
   * shows the numbers for debugging). Resolved live per generation and carried
   * in the user message, so it stays outside the warmed system-prompt prefix.
   */
  function buildStatLadderLines(speaker: string | undefined): string[] {
    const lines: string[] = [];
    if (!speaker) return lines;
    const slot = ctx.getCharacterSlots().slots[speaker];
    const def = slot?.definition?.definition;
    if (!slot || !def) return lines;

    // Label each axis so the two independent reads (FEEL vs DO) can't be
    // mistaken for one — they are separate stats and often diverge.
    const standing = resolveLadderBand(def.standing, slot.stats.standing ?? 0);
    if (standing) lines.push(`How you feel about them: ${standing}`);
    const willing = resolveLadderBand(def.willing, slot.stats.willing ?? 0);
    if (willing) lines.push(`How willing you are to help them: ${willing}`);
    const familiar = resolveLadderBand(def.familiar, slot.stats.familiar ?? 0);
    if (familiar) lines.push(`How familiar they are: ${familiar}`);
    return lines;
  }

  function buildStatsSection(
    speaker: string | undefined,
    speakerChar: Character,
    playerIdentity?: ResolvedPlayerIdentity | null
  ): string {
    const engine = ctx.getEngine();
    const currentTags = ctx.getCurrentTags();
    let section = "";

    // 👤 identity block — who the player is TO THIS CHARACTER (belief >
    // story _player_* VARs > granted sheet > anonymous). Always present when
    // resolved: the anonymous line is the fix for the unnamed-interlocutor
    // vacuum that let a stray name in the direction become "the player".
    // Lives in the Stats section (per-turn volatile zone — the cached prefix
    // boundary is at Delivery, ahead of this) so belief/VAR/sheet changes
    // apply next generation with no cache cost.
    if (playerIdentity) {
      section += buildIdentityLines(playerIdentity);
    }

    // Relationship register: the character's authored standing/willing (+ optional
    // familiar) ladder text for the current values. Raw numbers are intentionally
    // NOT injected — the ladder decides what each level means.
    const registerLines = buildStatLadderLines(speaker);
    if (registerLines.length > 0) {
      section += "🎭 Your read on the player right now:\n";
      for (const line of registerLines) section += `- ${line}\n`;
    }

    // Ask-for-name nudge: nameless player + enough familiarity = the
    // character starts wanting a name (intensity from familiar × willing).
    if (playerIdentity && speaker) {
      const slot = ctx.getCharacterSlots().slots[speaker];
      if (slot) {
        section += askNudge(
          slot.stats.familiar ?? 0,
          slot.stats.willing ?? 0,
          playerIdentity.callName !== null
        );
      }
    }

    if (typeof speakerChar.definition.memory === "number") {
      section += `🧠 Memory rating: ${speakerChar.definition.memory}/10\n`;
    }

    // Layer 1: appearance context. Prefer the VLM-analyzed sidecar of the
    // currently displayed image (ground truth for what's actually visible)
    // over the YAML outfit label (which describes authorial intent, not pixels).
    // Falls back to outfit label when no sidecar is available.
    // Writers can suppress image context with # no_image_context: true.
    const outfitLabel = speaker ? engine?.getVariable(`${speaker}_outfit_label`) : null;
    const hasVisualPrompt = typeof outfitLabel === "string" && outfitLabel.length > 0;

    // The wearing line: the visual prompt when the worn outfit has one, else
    // the speakable label ("👕 Currently wearing: Outfit 1") resolved from the
    // slot's definition — an outfit with an EMPTY prompt is still worn, and
    // without this the character forgets what it has on the moment the
    // Active Authored Selection block goes stale. Un-worn slots emit nothing.
    let wornLine = "";
    if (hasVisualPrompt) {
      wornLine = `🎨 Current visual state: ${outfitLabel}\n`;
    } else if (speaker) {
      const wornId = engine?.getVariable(`${speaker}_outfit`);
      const def = ctx.getCharacterSlots().slots[speaker]?.definition;
      if (typeof wornId === "string" && wornId.length > 0 && def) {
        const item = findOutfitItem(def.definition.outfit, wornId);
        if (item) {
          wornLine = `👕 Currently wearing: ${resolveOutfitRequestLabel(item)}\n`;
        }
      }
    }

    const skipImageContext =
      engine?.getVariable("no_image_context") === "true" ||
      currentTags.no_image_context === "true";

    if (!skipImageContext) {
      const rawMediaDescription = engine?.getVariable("last_media_description");
      if (typeof rawMediaDescription === "string" && rawMediaDescription.length > 0) {
        const desc = extractSidecarDescription(rawMediaDescription);
        if (desc.length > 0) {
          section += `🖼️ In this image you see: ${desc}. (This is an image of you — when discussing your appearance, describe what is shown.)\n`;
          if (hasVisualPrompt) {
            section += `🎨 Intended visual state: ${outfitLabel}\n`;
          } else {
            section += wornLine;
          }
        } else {
          section += wornLine;
        }
      } else {
        section += wornLine;
      }
    } else {
      section += wornLine;
    }

    return section + "\n";
  }

  return { getStandingDirection, buildStatLadderLines, buildStatsSection };
}

export function logPromptDiagnostics(
  scope: string,
  systemPrompt: string,
  userPrompt: string,
  sections: PromptSectionDiagnostic[]
) {
  const systemChars = systemPrompt.length;
  const userChars = userPrompt.length;
  const systemTokens = estimateTokens(systemPrompt);
  const userTokens = estimateTokens(userPrompt);
  const totalTokens = systemTokens + userTokens;

  console.groupCollapsed(
    `[PromptDiag] ${scope}: ~${totalTokens} tok (system ~${systemTokens}, user ~${userTokens})`
  );
  console.table(sections);
  console.log("System prompt:", systemPrompt);
  console.log("User message:", userPrompt);
  console.groupEnd();

  addLogEntry({
    timestamp: new Date().toISOString(),
    category: 'llm',
    severity: 'safe',
    source: 'prompt_diagnostics',
    message: `${scope}: ~${totalTokens} tokens`,
    details: {
      systemChars,
      userChars,
      systemTokensApprox: systemTokens,
      userTokensApprox: userTokens,
      totalTokensApprox: totalTokens,
      sections,
    }
  });
}
