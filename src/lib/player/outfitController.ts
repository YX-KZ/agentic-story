// Outfit controller (SPLIT-P6b) — the # outfit: / # outfit_request: /
// # outfit_series: / # outfit_transition: tag handlers and the VAR plumbing
// under them. Outfit state lives entirely in Ink VARs (per-story, no
// _state.yml writes): these helpers read/write the auto-injected
// <slot>_outfit* VARs that inkPreprocessor.ts declares for every character
// slot.
//
// Stays in StoryPlayer: `processDecideTag` (a flow concern that only lived
// beside the outfit code by history), `getActiveOutfitBeatHint` (prompt
// assembly), and the `transitionHandledKnot` / `activeTransitionHint`
// per-knot-entry state — applyTagEffects and resetOnKnotChange touch those
// directly; this module only WRITES the hint (via ctx) when a transition
// knot plays.
//
// The media seam is three component-wired ctx callbacks (setMediaPlaylist,
// displayMediaItem, setLastLoadedStickyMedia — the P6a controller's
// methods), mirroring the media controller's two outfit callbacks — no
// module-to-module import in either direction.

import { addLogEntry } from "$lib/stores/transparencyStore";
import {
  selectOutfit,
  decideOutfitRequest,
  type OutfitRequestResult,
  findOutfitItem,
  outfitCount,
  resolveOutfitRequestDesc,
  resolveOutfitRequestLabel,
  seriesStates,
} from "$lib/outfitSelector";
import {
  buildOutfitMenuOptions,
  computeOutfitSeriesStep,
  computeOutfitVarWrites,
  computeOutfitClearVars,
  computeOutfitTransitionPlan,
  pickTransitionImage,
  resolveOutfitSlotName,
} from "$lib/storyPlayerHelpers";
import { requestSelectionMenu } from "$lib/stores/selectionMenuStore";
import { OUTFIT_NONE_VALUE } from "$lib/inkTagRegistry";
import { isPathUnderFolder } from "$lib/mediaService";
import type { Character, StoryMedia } from "$lib/bridge";
import type { InkEngine } from "$lib/inkEngine";
import type { StoryTags } from "$lib/inkTagRegistry";

/** The slice of the component's character-slot state the resolver needs. */
export interface OutfitSlotsState {
  slots: Record<string, { definition: Character | null } | undefined>;
}

export interface OutfitControllerCtx {
  getEngine(): InkEngine | null;
  /** Component's MediaService instance. getAllMediaFiles/getDisplayUrl feed
   *  the # outfit_menu: thumbnail lookup (raw index — reserved thumbnail.*
   *  files are filtered OUT of getImages but are exactly what the menu wants). */
  getMediaServiceInstance(): {
    getImages(): StoryMedia[];
    getAllMediaFiles(): StoryMedia[];
    getDisplayUrl(path: string): string;
  };
  getCharacterSlots(): OutfitSlotsState;
  /** The # outfit_transition beat-hint redirect — the state itself stays in
   *  the component (getActiveOutfitBeatHint reads it, resetOnKnotChange
   *  clears it). */
  setActiveTransitionHint(v: { slot: string; hint: string } | null): void;
  // Media port — the P6a controller's methods, component-wired.
  setMediaPlaylist(items: StoryMedia[]): void;
  displayMediaItem(item: StoryMedia): void;
  setLastLoadedStickyMedia(v: string | null): void;
}

export function createOutfitController(ctx: OutfitControllerCtx) {
  /** Does this absolute folder hold any indexed images? (Same predicate as the
   *  playlist/pick helpers, so "has assets" and "pick from assets" agree.) */
  function hasIndexedImagesUnder(folderAbs: string): boolean {
    if (!folderAbs) return false;
    return ctx.getMediaServiceInstance().getImages().some((m) => isPathUnderFolder(m.path, folderAbs));
  }

  /**
   * Resolve the slot name + character definition for an outfit operation.
   * Defaults to the current speaker if outfitFor is omitted.
   */
  function resolveOutfitSlot(
    outfitFor: string | undefined,
    speaker: string | undefined
  ): { slotName: string; definition: Character } | null {
    // outfit_for → speaker → the sole slot of a single-character story.
    // The last tier is what keeps outfit tags working in logic-only knots
    // (no # speaker: in scope after a knot change).
    const characterSlots = ctx.getCharacterSlots();
    const slotName = resolveOutfitSlotName(outfitFor, speaker, Object.keys(characterSlots.slots));
    if (!slotName) return null;
    const slot = characterSlots.slots[slotName];
    if (!slot?.definition) return null;
    return { slotName, definition: slot.definition };
  }

  /** Transparency-pane warning for an outfit tag whose target slot couldn't be resolved. */
  function warnUnresolvedOutfitTarget(tag: string, value: string, speaker: string | undefined, outfitFor: string | undefined): void {
    console.warn(`[Outfit] ${tag}: "${value}" — could not resolve target slot (speaker=${speaker}, outfit_for=${outfitFor})`);
    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "warning",
      source: "outfit",
      message: `${tag} ignored: no target slot (no # outfit_for:, no # speaker: in scope). In a multi-character story, name the slot with # outfit_for:.`,
      details: { tag, value, speaker: speaker ?? null, outfitFor: outfitFor ?? null },
    });
  }

  /**
   * Push the resolved outfit + index back into the auto-injected Ink VARs.
   * Called whenever the outfit changes via # outfit: or # outfit_series:.
   */
  function writeOutfitVars(slotName: string, character: Character, outfitId: string, index1Based: number): void {
    const engine = ctx.getEngine();
    if (!engine) return;

    const prevFolder = engine.getVariable(`${slotName}_outfit_folder`);
    const writes = computeOutfitVarWrites(slotName, character, outfitId, index1Based, prevFolder, hasIndexedImagesUnder);
    if (!writes) {
      console.warn(`[Outfit] writeOutfitVars: unknown outfit "${outfitId}" for slot "${slotName}"`);
      return;
    }

    try {
      for (const [name, value] of Object.entries(writes.vars)) {
        engine.setVariable(name, value);
      }
    } catch (e) {
      // Some VARs may not be declared if the slot was added after preprocessor ran.
      console.warn(`[Outfit] Failed to write outfit VARs for slot "${slotName}":`, e);
    }

    // P2A.4: when the outfit LAYER folder changes, drop any active media playlist
    // and sticky-# media: marker. Next # media_next rebuilds from the new layer's
    // folder (ensureMediaPlaylist), and a re-declared # media: re-searches scoped
    // to it — instead of cycling / reusing the previous tier's images.
    if (writes.resetPlaylist) {
      ctx.setMediaPlaylist([]);
      ctx.setLastLoadedStickyMedia(null);
    }
  }

  /** Reset a slot to the un-worn state (bare character-root media scope) — the
   *  state before any # outfit: and the target of # outfit: none. */
  function clearOutfitVars(slotName: string): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    const prevFolder = engine.getVariable(`${slotName}_outfit_folder`);
    const writes = computeOutfitClearVars(slotName, prevFolder);
    try {
      for (const [name, value] of Object.entries(writes.vars)) {
        engine.setVariable(name, value);
      }
    } catch (e) {
      console.warn(`[Outfit] Failed to clear outfit VARs for slot "${slotName}":`, e);
    }
    if (writes.resetPlaylist) {
      ctx.setMediaPlaylist([]);
      ctx.setLastLoadedStickyMedia(null);
    }
  }

  /**
   * Initialize a slot at story start (after slots are bound). Sets <slot>_name;
   * does NOT apply any outfit. A character starts UN-WORN — bare character-root
   * media scope — until the story fires an explicit # outfit:. The character's
   * `outfit.default` is the target of `# outfit: default`, not an auto-applied
   * opening look: outfits are a deliberate authoring tool, so a story that never
   * mentions them just uses the character's root images.
   */
  function initializeOutfitForSlot(slotName: string, character: Character): void {
    const engine = ctx.getEngine();
    if (!engine) return;

    // Set <slot>_name so writers can reference the display name in tags
    // (e.g. # media: $trainer_name$ at the gym). The <slot>_outfit* VARs keep
    // the preprocessor's injected defaults (empty = un-worn).
    try {
      engine.setVariable(`${slotName}_name`, character.definition.name);
    } catch {
      /* ignore — VAR may not be declared if slot was added late */
    }
  }

  /**
   * Process an # outfit: tag (sticky for the story; speaker by default).
   *
   * Flow:
   *   1. Resolve target slot (# outfit_for: slot, else speaker).
   *   2. Run the LLM outfit selector on slot 1 against the character's outfit table.
   *   3. Write the resolved id, human-facing label, folder, and index VARs.
   *
   * Plain outfits collapse to index = count = 1 so writers don't need to know
   * whether the outfit is a series.
   */
  async function processOutfitTag(
    promptValue: string,
    speaker: string | undefined,
    outfitFor: string | undefined,
    outfitNot: string | undefined
  ): Promise<void> {
    const trimmed = (promptValue ?? "").trim();
    if (!trimmed) return;

    const target = resolveOutfitSlot(outfitFor, speaker);
    if (!target) {
      warnUnresolvedOutfitTarget("# outfit:", trimmed, speaker, outfitFor);
      return;
    }

    // Reserved value: "none" un-wears the slot back to bare character-root
    // scope (no LLM call). "default" (handled by selectOutfit below) instead
    // re-selects the character's declared default outfit.
    if (trimmed.toLowerCase() === OUTFIT_NONE_VALUE) {
      clearOutfitVars(target.slotName);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity: "safe",
        source: "outfit_selector",
        message: `${target.slotName} → outfit cleared (none) — back to character-root media`,
        details: { slot: target.slotName },
      });
      return;
    }

    const exclude = outfitNot
      ? outfitNot.split(",").map((t) => t.trim()).filter((t) => t.length > 0)
      : undefined;

    const result = await selectOutfit(trimmed, target.definition.definition.outfit, {
      exclude,
    });

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "safe",
      source: "outfit_selector",
      message: result.outfitId
        ? `${target.slotName} → outfit "${result.outfitId}" (${result.fallback ? "fallback" : "selected"})`
        : `${target.slotName} → outfit unchanged: ${result.reasoning}`,
      details: { slot: target.slotName, prompt: trimmed, exclude, ...result },
    });

    if (!result.outfitId) return;

    // New outfit — reset to first index unless it's the same outfit.
    const engine = ctx.getEngine();
    const currentId = engine?.getVariable(`${target.slotName}_outfit`);
    const newIndex = currentId === result.outfitId ? Number(engine?.getVariable(`${target.slotName}_outfit_index`) ?? 1) : 1;
    writeOutfitVars(target.slotName, target.definition, result.outfitId, newIndex);
  }

  /** Write the five # outfit_request: / # outfit_menu: result VARs for a slot (guarded). */
  function setOutfitRequestVars(slot: string, result: OutfitRequestResult): void {
    const engine = ctx.getEngine();
    if (!engine) return;
    const vals: Record<string, string> = {
      [`${slot}_request_outcome`]: result.verdict,
      [`${slot}_request_outfit`]: result.outfitId ?? "",
      [`${slot}_request_label`]: result.label,
      [`${slot}_request_reason`]: result.reason,
      [`${slot}_request_desc`]: result.desc,
    };
    for (const [name, value] of Object.entries(vals)) {
      try {
        if (engine.getVariable(name) !== null) engine.setVariable(name, value);
      } catch {
        /* var may not be declared if the slot was added after preprocessor ran */
      }
    }
  }

  /**
   * Process an # outfit_request: tag — match free text against the character's
   * outfits (its exercises/looks). Writes the <slot>_request_* verdict VARs;
   * on exact/substitute it AUTO-APPLIES the winning outfit (reusing the
   * # outfit: apply path, so media scope re-biases automatically) and falls
   * through; on `unresolved` it applies nothing and jumps to
   * # on_unresolved: so the story can ask for clarification.
   *
   * Returns true when it redirected the story (caller should `continue`).
   */
  async function processOutfitRequestTag(tags: StoryTags): Promise<boolean> {
    const input = ((tags.outfit_request as string) ?? "").trim();
    const target = resolveOutfitSlot(
      tags.outfit_request_for as string | undefined,
      tags.speaker as string | undefined
    );
    if (!target) {
      warnUnresolvedOutfitTarget(
        "# outfit_request:",
        input,
        tags.speaker as string | undefined,
        tags.outfit_request_for as string | undefined
      );
      return false;
    }

    // Empty input = nothing can be resolved (e.g. the capture VAR never got
    // typed into). Skip the LLM and take the authored clarification lane.
    const result: OutfitRequestResult = input
      ? await decideOutfitRequest(input, target.definition.definition.outfit)
      : {
          verdict: "unresolved",
          outfitId: null,
          label: "",
          reason: "The request was empty, so more detail is needed.",
          desc: "",
          fallback: true,
          reasoning: "Empty request — nothing to resolve; treating as unresolved.",
        };
    setOutfitRequestVars(target.slotName, result);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "safe",
      source: "outfit_request",
      message: `# outfit_request: "${input}" → ${result.verdict}${result.outfitId ? ` "${result.outfitId}"` : ""}${result.fallback ? " (fallback)" : ""}`,
      details: { slot: target.slotName, input, ...result },
    });

    const engine = ctx.getEngine();
    if (result.verdict === "unresolved") {
      const onUnresolved = ((tags.on_unresolved as string) ?? "").trim();
      if (onUnresolved && engine) {
        engine.jumpToKnot(onUnresolved.replace(/^->\s*/, ""));
        return true;
      }
      console.warn(
        `[OutfitRequest] unresolved request "${input}" has no # on_unresolved: divert`
      );
      return false;
    }

    // exact / substitute → auto-apply the outfit (same tail as # outfit:).
    if (result.outfitId) {
      const currentId = engine?.getVariable(`${target.slotName}_outfit`);
      const newIndex =
        currentId === result.outfitId
          ? Number(engine?.getVariable(`${target.slotName}_outfit_index`) ?? 1)
          : 1;
      writeOutfitVars(target.slotName, target.definition, result.outfitId, newIndex);
    }
    return false;
  }

  /**
   * Process an # outfit_menu: tag — open the SelectionList overlay over the
   * target character's outfit roster and wait for the player's pick. The
   * advance loop parks on the awaited promise (same position where
   * # outfit_request: awaits its LLM call).
   *
   * Unlike # outfit_request:, the pick is NOT auto-applied: only the five
   * <slot>_request_* VARs are written (outcome always "exact"), and the
   * story falls through to the knot's divert — the author confirms there and
   * commits with `# outfit: $<slot>_request_outfit$` (deterministic via the
   * exact-id fast path). The menu is a mandatory pick; a null resolution
   * happens only when the store is reset mid-menu (story switch/remount), in
   * which case nothing is written.
   */
  async function processOutfitMenuTag(tags: StoryTags): Promise<void> {
    const title = ((tags.outfit_menu as string) ?? "").trim();
    const target = resolveOutfitSlot(
      tags.outfit_menu_for as string | undefined,
      tags.speaker as string | undefined
    );
    if (!target) {
      warnUnresolvedOutfitTarget(
        "# outfit_menu:",
        title,
        tags.speaker as string | undefined,
        tags.outfit_menu_for as string | undefined
      );
      return;
    }

    const media = ctx.getMediaServiceInstance();
    const options = buildOutfitMenuOptions(
      target.definition,
      media.getAllMediaFiles(),
      (p) => media.getDisplayUrl(p)
    );
    if (options.length === 0) {
      console.warn(`[OutfitMenu] "${target.slotName}" has no outfits declared — menu skipped`);
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity: "warning",
        source: "outfit_menu",
        message: `# outfit_menu: skipped — character in slot "${target.slotName}" declares no outfits.`,
        details: { slot: target.slotName, title },
      });
      return;
    }

    const currentId = ctx.getEngine()?.getVariable(`${target.slotName}_outfit`);
    const picked = await requestSelectionMenu(
      title || `Choose an outfit`,
      options,
      typeof currentId === "string" && currentId ? currentId : undefined
    );

    // null = store reset while parked (story switch/remount) — the engine is
    // gone or about to be; write nothing and let the loop unwind.
    if (picked === null) return;

    const item = findOutfitItem(target.definition.definition.outfit, picked);
    setOutfitRequestVars(target.slotName, {
      verdict: "exact",
      outfitId: picked,
      label: item ? resolveOutfitRequestLabel(item) : "",
      reason: "",
      desc: item ? resolveOutfitRequestDesc(item) : "",
      fallback: false,
      reasoning: `outfit_menu pick "${picked}".`,
    });

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "safe",
      source: "outfit_menu",
      message: `# outfit_menu: player picked "${picked}" for ${target.slotName} (not applied — awaiting # outfit: commit)`,
      details: { slot: target.slotName, title, picked, options: options.map((o) => o.id) },
    });
  }

  /**
   * Process an # outfit_series: <delta-or-absolute> tag.
   *
   * Operates on the active outfit of the target slot. Since one outfit has at
   * most one series, no series name is needed. If the active outfit has no
   * indexes, this no-ops with a warning so a story written for series-aware
   * characters stays portable to plain-outfit characters.
   *
   * Indexes are 1-based throughout. Out-of-range values clamp to [1, count].
   */
  function processOutfitSeriesTag(
    deltaValue: string,
    speaker: string | undefined,
    outfitFor: string | undefined
  ): void {
    const engine = ctx.getEngine();
    if (!engine) return;

    const target = resolveOutfitSlot(outfitFor, speaker);
    if (!target) {
      warnUnresolvedOutfitTarget("# outfit_series:", deltaValue, speaker, outfitFor);
      return;
    }

    const currentId = String(engine.getVariable(`${target.slotName}_outfit`) ?? "");
    if (!currentId) {
      console.warn(`[Outfit] # outfit_series: no active outfit on slot "${target.slotName}"; ignoring`);
      return;
    }

    const item = findOutfitItem(target.definition.definition.outfit, currentId);
    if (!item || seriesStates(item).length === 0) {
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity: "safe",
        source: "outfit_series",
        message: `# outfit_series ignored: outfit "${currentId}" on slot "${target.slotName}" is not a series`,
        details: { slot: target.slotName, outfit: currentId, value: deltaValue },
      });
      return;
    }

    const count = outfitCount(item);
    const currentIndex = Number(engine.getVariable(`${target.slotName}_outfit_index`) ?? 1);
    const trimmed = (deltaValue ?? "").trim();

    const step = computeOutfitSeriesStep(trimmed, currentIndex, count);
    if (!step) {
      console.warn(`[Outfit] # outfit_series: unparseable value "${trimmed}"`);
      return;
    }
    const { next: clamped, wasClamped } = step;

    writeOutfitVars(target.slotName, target.definition, currentId, clamped);

    addLogEntry({
      timestamp: new Date().toISOString(),
      category: "ink",
      severity: "safe",
      source: "outfit_series",
      message: `${target.slotName}.${currentId}: index ${currentIndex} → ${clamped}${wasClamped ? " (clamped)" : ""}`,
      details: {
        slot: target.slotName,
        outfit: currentId,
        from: currentIndex,
        to: clamped,
        count,
        clamped: wasClamped,
        raw: trimmed,
      },
    });
  }

  /**
   * Process a `# outfit_transition` knot on FIRST entry (the sticky tag is
   * guarded by transitionHandledKnot so later steps/stitches don't re-fire).
   *
   * Auto-advances the target slot's series index (+1, clamped; not at_end),
   * then either PLAYS the knot with one random image from the transition-edge
   * folder (plus the transition's beat_hint redirecting delivery), or SKIPS
   * the entire knot by jumping to its preprocessor-stamped canonical exit
   * (# _transition_exit:) — nothing inside a skipped knot runs.
   *
   * Returns "skipped" when the caller must `continue` the advance loop.
   */
  function processOutfitTransitionTag(
    tags: StoryTags,
    knotName: string
  ): "played" | "skipped" | "ignored" {
    const engine = ctx.getEngine();
    if (!engine) return "ignored";

    const paneLog = (severity: "safe" | "warning", message: string, details: Record<string, unknown>) =>
      addLogEntry({
        timestamp: new Date().toISOString(),
        category: "ink",
        severity,
        source: "outfit_transition",
        message,
        details,
      });

    // Skip = strict jump to the knot's canonical exit. Without a stamped exit
    // (externally compiled JSON, or a knot the preprocessor warned about) we
    // fail OPEN: the knot plays rather than jumping somewhere guessed.
    const exitTarget =
      typeof tags._transition_exit === "string" && tags._transition_exit.trim().length > 0
        ? tags._transition_exit.trim()
        : null;
    const skipTo = (
      severity: "safe" | "warning",
      reason: string,
      details: Record<string, unknown>
    ): "skipped" | "ignored" => {
      if (!exitTarget) {
        paneLog("warning", `# outfit_transition on ==${knotName}==: ${reason} — but the knot has no stamped exit divert, so it plays anyway (fail open)`, details);
        return "ignored";
      }
      paneLog(severity, `Skipped ==${knotName}== → ==${exitTarget}== — ${reason}`, { ...details, exit: exitTarget });
      engine.jumpToKnot(exitTarget);
      return "skipped";
    };

    // Bare tag arrives as "true" (valueless): no explicit slot — resolve via
    // # outfit_for: → sticky # speaker: → sole slot.
    const raw = String(tags.outfit_transition ?? "").trim();
    const explicitSlot = raw && raw !== "true" ? raw : undefined;
    const target = resolveOutfitSlot(
      explicitSlot ?? (tags.outfit_for as string | undefined),
      tags.speaker as string | undefined
    );
    if (!target) {
      warnUnresolvedOutfitTarget("# outfit_transition:", raw, tags.speaker as string | undefined, tags.outfit_for as string | undefined);
      return skipTo("warning", "no target slot resolved (add # speaker: or an explicit slot value)", { knot: knotName });
    }

    const outfitId = String(engine.getVariable(`${target.slotName}_outfit`) ?? "");
    const currentIndex = Number(engine.getVariable(`${target.slotName}_outfit_index`) ?? 1);
    const charName = target.definition.definition.name || target.slotName;

    const plan = computeOutfitTransitionPlan(target.definition, outfitId, currentIndex, hasIndexedImagesUnder);

    if (plan.kind === "skip") {
      // Auto-advance still happens on a no_assets skip (the transition is the
      // step); not_series / at_end leave the index untouched.
      if (plan.reason === "no_assets") {
        writeOutfitVars(target.slotName, target.definition, outfitId, plan.nextIndex);
      }
      const reason =
        plan.reason === "no_assets"
          ? `${charName} has no transition into state ${plan.nextIndex} ("${plan.destLabel}")`
          : plan.reason === "at_end"
            ? `${charName} is already at the final state ("${plan.destLabel}")`
            : `outfit "${outfitId || "(none)"}" on ${target.slotName} is not a series`;
      return skipTo(plan.reason === "no_assets" ? "safe" : "warning", reason, {
        slot: target.slotName,
        outfit: outfitId,
        reason: plan.reason,
        from: currentIndex,
        to: plan.nextIndex,
      });
    }

    // PLAY: advance FIRST (P2A.4 playlist reset must not clobber the image we
    // are about to show; the next knot's # media_next rebuilds on the new
    // state folder), then show one random edge image as knot-scoped media.
    writeOutfitVars(target.slotName, target.definition, outfitId, plan.nextIndex);

    const pick = pickTransitionImage(ctx.getMediaServiceInstance().getImages(), plan.edgeFolderAbs);
    if (!pick) {
      // Defensive: plan said assets exist; same predicate, so unreachable.
      return skipTo("warning", `transition pool vanished under ${plan.edgeFolderAbs}`, { slot: target.slotName });
    }

    ctx.setActiveTransitionHint(plan.transitionBeatHint
      ? { slot: target.slotName, hint: plan.transitionBeatHint }
      : null);
    ctx.displayMediaItem(pick);
    paneLog(
      "safe",
      `${target.slotName}: transition into state ${plan.nextIndex} ("${plan.transitionLabel}") — showing ${pick.filename}`,
      {
        slot: target.slotName,
        outfit: outfitId,
        from: currentIndex,
        to: plan.nextIndex,
        image: pick.path,
        beatHint: plan.transitionBeatHint ?? null,
      }
    );
    return "played";
  }

  /**
   * Compute the active outfit folder (absolute path) for a given slot, or null
   * if the slot has no active outfit. Used by media routing to bias # media:
   * searches into the outfit-specific folder.
   */
  function getActiveOutfitFolderForSlot(slotName: string): string | null {
    const engine = ctx.getEngine();
    if (!engine) return null;
    const folder = engine.getVariable(`${slotName}_outfit_folder`);
    if (typeof folder !== "string" || folder.length === 0) return null;
    return folder;
  }

  return {
    resolveOutfitSlot,
    initializeOutfitForSlot,
    processOutfitTag,
    processOutfitRequestTag,
    processOutfitMenuTag,
    processOutfitSeriesTag,
    processOutfitTransitionTag,
    getActiveOutfitFolderForSlot,
  };
}

export type OutfitController = ReturnType<typeof createOutfitController>;
