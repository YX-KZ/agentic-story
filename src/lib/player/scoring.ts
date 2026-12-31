// LLM scoring evaluator for StoryPlayer (SPLIT-P4) + the applying shell
// (SPLIT-P8b): createScoringShell writes results to engine VARs via
// setVariable and routes standing/trait deltas through the component-wired
// processStatTag arrow → Bridge. Behavior and transparency-log payloads
// unchanged.

import { addLogEntry } from "$lib/stores/transparencyStore";
import { simpleCompletion } from "$lib/bridge";
import { scoringFormat } from "$lib/llmSchemas";
import { stripCodeFence, type AttributedEntry } from "$lib/dialoguePrompt";
import { LLM_SLOT_MEMORY_QUERY } from "$lib/player/slotRegistry";
import type { StoryTags } from "$lib/inkTagRegistry";
import type { InkEngine } from "$lib/inkEngine";

export interface ScoringConfig {
  enabled: boolean;
  hints: string;
  scoreVar: string;          // default: "total_score"
  scoreRange?: [number, number]; // [min, max] from # score_range: 0-10
  standingTarget?: string;   // slot name from # standing_target
  traitObserver?: string;    // slot name from # trait_observer
  scoreHidden: boolean;      // default: false
  scoreLabel: string;        // default: "Score"
}

export interface ScoringResult {
  scores: {
    points: number;
    target_standing?: number;
  };
  hidden_scores?: Record<string, number>;
  reasoning: string;
}

/** Rendering context for multi-party transcripts. */
export interface ScoringPromptOpts {
  multiParty: boolean;
  displayNameFor: (slot: string) => string;
}

/**
 * Parse scoring config from Ink tags
 * Returns null if scoring is not enabled or misconfigured
 */
export function parseScoringConfig(tags: StoryTags): ScoringConfig | null {
  if (tags.llm_scoring !== "true") return null;

  const hints = tags.score_hints;
  if (!hints || (typeof hints === 'string' && !hints.trim())) {
    console.warn('[Scoring] # llm_scoring: true without # score_hints - scoring disabled');
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'scoring',
      severity: 'safe',
      source: 'story_player',
      message: 'Scoring disabled: # llm_scoring: true without # score_hints',
      details: {}
    });
    return null;
  }

  // Parse score_range: "0-10" → [0, 10]
  let scoreRange: [number, number] | undefined;
  if (typeof tags.score_range === 'string') {
    const match = tags.score_range.match(/^\s*(-?\d+)\s*-\s*(-?\d+)\s*$/);
    if (match) {
      scoreRange = [parseInt(match[1], 10), parseInt(match[2], 10)];
    } else {
      console.warn(`[Scoring] Invalid score_range format: "${tags.score_range}" (expected "min-max", e.g. "0-10")`);
    }
  }

  return {
    enabled: true,
    hints: String(hints),
    scoreVar: typeof tags.score_var === 'string' ? tags.score_var : 'total_score',
    scoreRange,
    standingTarget: typeof tags.standing_target === 'string' ? tags.standing_target : undefined,
    traitObserver: typeof tags.trait_observer === 'string' ? tags.trait_observer : undefined,
    scoreHidden: tags.score_hidden === 'true' || tags.score_hidden === '1',
    scoreLabel: typeof tags.score_label === 'string' ? tags.score_label.replace(/^["']|["']$/g, '') : 'Score',
  };
}

/**
 * Whether the judge is asked for `hidden_scores` (per-trait deltas). Two
 * doors: `# trait_observer:` (the field is how trait observations reach the
 * observer's custom stats — without it the tag could never fire) or a rubric
 * that mentions "hidden" (the original, keyword-driven door).
 */
export function wantsHiddenScores(config: ScoringConfig): boolean {
  return Boolean(config.traitObserver) || config.hints.toLowerCase().includes('hidden');
}

/**
 * Build the scoring prompt for the LLM evaluator
 * Dynamically includes only relevant JSON fields based on active tags
 */
export function buildScoringPrompt(
  config: ScoringConfig,
  conversation: AttributedEntry[],
  beat: string,
  speaker: string,
  opts: ScoringPromptOpts
): string {
  // Multi-party scenes render an attributed transcript (who said what to
  // whom — including interjections) so score hints can judge multi-party
  // behavior. Single-party scenes keep the legacy format.
  const multiParty = opts.multiParty;
  const conversationText = conversation.map(entry => {
    const toSuffix = multiParty && entry.addressee && entry.addressee !== 'player'
      ? ` (to ${opts.displayNameFor(entry.addressee)})`
      : '';
    if (entry.role === 'user') return `Player${toSuffix}: ${entry.content}`;
    if (entry.role === 'assistant') {
      const who = multiParty && entry.speaker ? opts.displayNameFor(entry.speaker) : speaker;
      return `${who}${toSuffix}: ${entry.content}`;
    }
    return entry.content;
  }).join('\n');

  // Build dynamic schema - only include fields the writer has enabled
  let schemaFields = `    "points": <number>`;
  if (config.standingTarget) {
    schemaFields += `,\n    "target_standing": <number between -5 and +5>`;
  }

  let schema = `{\n  "scores": {\n${schemaFields}\n  }`;

  const hidden = wantsHiddenScores(config);
  if (hidden) {
    schema += `,\n  "hidden_scores": { "<trait>": <number between -3 and +3> }`;
  }

  schema += `,\n  "reasoning": "<one sentence explanation>"\n}`;

  // The judge needs to know what the extra fields mean — the rubric is the
  // writer's and usually says nothing about them.
  const extraRules: string[] = [];
  if (config.standingTarget) {
    extraRules.push(`- "target_standing" is how this conversation moved the character's feelings toward the player: -5 (much colder) to +5 (much warmer), 0 for no change. It is separate from the points.`);
  }
  if (hidden) {
    extraRules.push(`- "hidden_scores" are personality traits the character noticed in the player (keys like curious, empathetic, aggressive, dismissive — lowercase single words), each -3 to +3. Include only traits the conversation actually showed; an empty object is fine.`);
  }

  return `You are a scoring evaluator for an interactive story. Evaluate the player's contribution to this conversation.

SCENE CONTEXT:
Character: ${speaker}
Scene direction: ${beat}

CONVERSATION:
${conversationText}

SCORING RULES (from the story writer):
${config.hints}

Evaluate the player's input according to the scoring rules above and return ONLY valid JSON:
${schema}

IMPORTANT:
- Follow the scoring rules exactly. Use the point values the writer specified.
- "points" is the sum of the rubric items the player earned; 0 if none apply.
${extraRules.length ? extraRules.join('\n') + '\n' : ''}- "reasoning" must be a single sentence explaining your evaluation.
- Return ONLY the JSON object. No other text.`;
}

/**
 * Call the LLM to evaluate the player's conversation
 * Returns parsed ScoringResult with safe defaults on failure
 */
export async function evaluateScore(
  config: ScoringConfig,
  conversation: AttributedEntry[],
  beat: string,
  speaker: string,
  opts: ScoringPromptOpts
): Promise<ScoringResult> {
  const prompt = buildScoringPrompt(config, conversation, beat, speaker, opts);
  // The same dynamic shape the prompt above prints, as a grammar.
  const responseFormat = scoringFormat({
    standingTarget: Boolean(config.standingTarget),
    hidden: wantsHiddenScores(config),
  });

  // The judge's prompt is a one-shot helper call, so unlike a character's
  // prompt it never appears in a slot log — print it in full here (console +
  // Transparency Pane) so a surprising score can be traced to what the judge
  // actually read.
  console.log('[Scoring] Judge prompt:', prompt);
  addLogEntry({
    timestamp: new Date().toISOString(),
    category: 'scoring',
    severity: 'safe',
    source: 'story_player',
    message: `Scoring: judge prompt (${prompt.length} chars, ${conversation.length} transcript lines)`,
    details: {
      prompt,
      responseFormat,
      scoreVar: config.scoreVar,
      scoreRange: config.scoreRange,
      standingTarget: config.standingTarget,
      traitObserver: config.traitObserver,
    }
  });

  const defaultResult: ScoringResult = {
    scores: { points: 0 },
    reasoning: 'Scoring failed: invalid response'
  };

  try {
    // Low temperature for consistent scoring, short response, no system prompt (neutral evaluator)
    const response = await simpleCompletion(prompt, undefined, 0.2, 200, {
      idSlot: LLM_SLOT_MEMORY_QUERY,
      cachePrompt: false,
      responseFormat,
    });

    console.log('[Scoring] Judge response:', response);

    // Parse JSON using same code-fence-stripping pattern as goal detection
    const cleaned = stripCodeFence(response);

    const parsed = JSON.parse(cleaned);

    if (!parsed || !parsed.scores || typeof parsed.scores.points !== 'number') {
      console.warn('[Scoring] Invalid scorer output:', cleaned);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: 'scoring',
        severity: 'safe',
        source: 'story_player',
        message: 'Scoring failed: invalid JSON structure',
        details: { rawResponse: response.slice(0, 200) }
      });
      return defaultResult;
    }

    const result: ScoringResult = {
      scores: {
        points: parsed.scores.points,
      },
      hidden_scores: parsed.hidden_scores ?? undefined,
      reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : 'No reasoning provided'
    };

    // Clamp the standing delta if standing_target is active
    if (config.standingTarget && typeof parsed.scores.target_standing === 'number') {
      result.scores.target_standing = Math.max(-5, Math.min(5, parsed.scores.target_standing));
    }

    return result;
  } catch (e) {
    console.warn('[Scoring] Failed to evaluate score:', e);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'scoring',
      severity: 'safe',
      source: 'story_player',
      message: `Scoring failed: ${e}`,
      details: {}
    });
    return defaultResult;
  }
}

export interface ScoringShellCtx {
  getEngine(): InkEngine | null;
  /** Component-wired arrow to the statTags API (no module-to-module import). */
  processStatTag(tagValue: string): Promise<void>;
  getScoringAppliedForBeat(): boolean;
  setScoringAppliedForBeat(v: boolean): void;
  getDialogueBeat(): { beat?: string };
  getCurrentTags(): StoryTags;
  setFlowState(state: "EVALUATING"): void;
  getIsMultiPartyScene(): boolean;
  getDisplayNameForSlot(slot: string): string;
}

export function createScoringShell(ctx: ScoringShellCtx) {
  /**
   * Apply scoring result to Ink variables and character stats
   * Points → engine.setVariable (story-scoped)
   * Affinity dimensions → processStatTag → Bridge API (character-scoped)
   */
  async function applyScoringResult(config: ScoringConfig, result: ScoringResult): Promise<void> {
    const engine = ctx.getEngine();
    if (!engine) return;

    const points = result.scores.points;

    // Write points to score variable (default: total_score)
    const scoreVar = config.scoreVar;
    if (engine.getVariable(scoreVar) !== null) {
      const currentValue = (engine.getVariable(scoreVar) as number) || 0;
      let newValue = currentValue + points;
      if (config.scoreRange) {
        newValue = Math.max(config.scoreRange[0], Math.min(config.scoreRange[1], newValue));
      }
      engine.setVariable(scoreVar, newValue);
      console.log(`[Scoring] ${scoreVar}: ${currentValue} + ${points} = ${newValue}${config.scoreRange ? ` (clamped to ${config.scoreRange[0]}-${config.scoreRange[1]})` : ''}`);
    } else {
      console.warn(`[Scoring] Variable '${scoreVar}' not declared in story - skipping`);
    }

    // Write to last_score_change (if declared)
    if (engine.getVariable('last_score_change') !== null) {
      engine.setVariable('last_score_change', points);
    }

    // If score_var is not total_score, also accumulate into total_score
    if (scoreVar !== 'total_score' && engine.getVariable('total_score') !== null) {
      const currentTotal = (engine.getVariable('total_score') as number) || 0;
      engine.setVariable('total_score', currentTotal + points);
    }

    // Route the standing delta through the Bridge API (character-scoped)
    if (config.standingTarget) {
      const value = result.scores.target_standing;
      if (value !== undefined && value !== 0) {
        const sign = value >= 0 ? '+' : '';
        await ctx.processStatTag(`${config.standingTarget}, standing, ${sign}${value}`);
      }
    }

    // Route trait observations through Bridge API
    if (config.traitObserver && result.hidden_scores) {
      for (const [trait, value] of Object.entries(result.hidden_scores)) {
        if (value !== 0) {
          const sign = value >= 0 ? '+' : '';
          await ctx.processStatTag(`${config.traitObserver}, ${trait}, ${sign}${value}`);
        }
      }
    }

    // Log to transparency pane
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'scoring',
      severity: 'safe',
      source: 'story_player',
      message: `Score: ${points} points → ${scoreVar}`,
      details: {
        scores: result.scores,
        hiddenScores: result.hidden_scores,
        reasoning: result.reasoning,
        scoreVar: config.scoreVar,
        standingTarget: config.standingTarget,
        traitObserver: config.traitObserver,
        visible: !config.scoreHidden
      }
    });
  }

  /**
   * Orchestrate scoring: evaluate conversation via LLM and apply results
   * Called once at conversation end (not per-exchange)
   */
  async function evaluateAndApplyScoring(
    config: ScoringConfig,
    conversation: AttributedEntry[]
  ): Promise<void> {
    if (ctx.getScoringAppliedForBeat()) return;
    ctx.setScoringAppliedForBeat(true);

    // Capture state before async call (knot may change during await)
    const beat = ctx.getDialogueBeat().beat || '';
    // The transcript names the character as the player saw them, not by
    // the slot id (`detective` → "Detective Vale").
    const speakerSlot = ctx.getCurrentTags().speaker || '';
    const speaker = speakerSlot ? ctx.getDisplayNameForSlot(speakerSlot) : '';

    console.log(`[Scoring] Evaluating conversation (${conversation.length} entries)`);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: 'scoring',
      severity: 'safe',
      source: 'story_player',
      message: `Scoring: evaluating ${conversation.length} exchanges`,
      details: { hints: config.hints.slice(0, 100), scoreVar: config.scoreVar }
    });

    ctx.setFlowState('EVALUATING');
    const result = await evaluateScore(config, conversation, beat, speaker, {
      multiParty: ctx.getIsMultiPartyScene(),
      displayNameFor: ctx.getDisplayNameForSlot,
    });
    await applyScoringResult(config, result);

    console.log(`[Scoring] Applied: ${result.scores.points} points, reasoning: ${result.reasoning}`);
  }

  return { applyScoringResult, evaluateAndApplyScoring };
}
