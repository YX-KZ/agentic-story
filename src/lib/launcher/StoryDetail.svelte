<script lang="ts">
  // Full-screen story detail (character library phase 4): the launcher's
  // second screen. Selecting a story takes over the page — hero art,
  // description, Play/Continue, and the cast, shown openly: "Recommended
  // cast" (slots marked `cast: story`) and "Your cast" (everything else).
  // Only `secret: true` slots — or the whole cast under `VAR _secret_cast`
  // — sit behind the spoiler-warned disclosure. The picker sorts characters
  // that meet a slot's `requires:` to the top (castFit.ts).
  // Pure props/callbacks; all bridge calls stay in the route.
  import type { CharacterIndexEntry, StoryIndexEntry, StoryProgressEntry } from "$lib/bridge";
  import type { CharacterSlotDefinition } from "$lib/inkPreprocessor";
  import CharacterPickerDialog from "./CharacterPickerDialog.svelte";
  import { describeRequirements, fitBadge, missingRequirements, sortForSlot } from "./castFit";
  import type { PickerRow, PickerSection } from "./pickerTypes";

  let {
    story,
    thumbnailUrl = null,
    progress = null,
    slots,
    storyCast,
    library,
    slotSelections,
    selectedCharacter = null,
    canPlay,
    playBusy = false,
    playLabel = "Play Story",
    hints = [],
    onPlay,
    onContinue = null,
    onBack,
    onSlotPick,
    onSinglePick,
    toDisplayUrl,
    onRowContext,
  }: {
    story: StoryIndexEntry;
    thumbnailUrl?: string | null;
    progress?: StoryProgressEntry | null;
    slots: CharacterSlotDefinition[];
    storyCast: CharacterIndexEntry[];
    library: CharacterIndexEntry[];
    slotSelections: Record<string, string>;
    selectedCharacter?: string | null;
    canPlay: boolean;
    playBusy?: boolean;
    playLabel?: string;
    hints?: string[];
    onPlay: (event?: MouseEvent) => void;
    onContinue?: (() => void) | null;
    onBack: () => void;
    onSlotPick: (slotName: string, id: string | null) => void;
    onSinglePick: (id: string | null) => void;
    toDisplayUrl: (path: string) => string;
    onRowContext?: (event: MouseEvent, row: PickerRow) => void;
  } = $props();

  const multiSlot = $derived(slots.length >= 2);

  /** One cast row: a CHARACTERS slot, or the single-select row (slot may be null). */
  interface CastEntry {
    key: string;
    slot: CharacterSlotDefinition | null;
  }

  const castEntries = $derived<CastEntry[]>(
    multiSlot
      ? slots.map((slot) => ({ key: slot.name, slot }))
      : [{ key: "", slot: slots[0] ?? null }]
  );
  const gateAll = $derived(!!story.secret_cast);
  const openEntries = $derived(gateAll ? [] : castEntries.filter((e) => !e.slot?.secret));
  const recommendedEntries = $derived(openEntries.filter((e) => e.slot?.cast === "story"));
  const yourEntries = $derived(openEntries.filter((e) => e.slot?.cast !== "story"));
  const gatedEntries = $derived(gateAll ? castEntries : castEntries.filter((e) => e.slot?.secret));

  // Spoiler gate (secret slots only): collapsed → warned → revealed. Reset
  // when the story changes.
  let castStage = $state<"collapsed" | "warned" | "revealed">("collapsed");
  let pickerFor = $state<string | null>(null); // slot name, or "" for single-select
  $effect(() => {
    void story.id;
    castStage = "collapsed";
    pickerFor = null;
  });

  /** Same order as the runtime resolver (`resolve_character_dir`): the
   *  player's library copy wins over the story's own cast member. */
  function findCharacter(id: string | null | undefined): CharacterIndexEntry | null {
    if (!id) return null;
    return library.find((c) => c.id === id) ?? storyCast.find((c) => c.id === id) ?? null;
  }

  function thumbFor(entry: CharacterIndexEntry | null): string | null {
    return entry?.thumbnail ? toDisplayUrl(entry.thumbnail) : null;
  }

  /** The id a slot casts when the player picks nothing — the same order the
   *  player resolves it in: its `default:` when that character is on this
   *  machine, else — for a slot that describes itself in the CHARACTERS
   *  block — the story-owned character generated from it (folder = slot
   *  name). A `default:` the player doesn't have (another story's cast
   *  member, not added yet) therefore shows the stand-in that will play,
   *  never the missing character's id. */
  function slotDefaultId(slot: CharacterSlotDefinition | null | undefined): string | undefined {
    if (!slot) return undefined;
    const own = slot.personality || slot.description ? slot.name : undefined;
    if (slot.default && (!own || findCharacter(slot.default))) return slot.default;
    return own;
  }

  /** The name of a slot's default cast. The generated character may not be
   *  on disk yet (it is written on first play); the block's `name:` names it. */
  function slotDefaultName(slot: CharacterSlotDefinition | null | undefined): string | undefined {
    const def = slotDefaultId(slot);
    if (!def) return undefined;
    const unwritten = def === slot?.name ? (slot.displayName ?? def) : def;
    return findCharacter(def)?.name ?? unwritten;
  }

  /** The name shown on a slot row for its current pick. */
  function slotPickLabel(slot: CharacterSlotDefinition): string {
    const override = slotSelections[slot.name];
    if (override) return findCharacter(override)?.name ?? override;
    const name = slotDefaultName(slot);
    return name ? `${name} (story default)` : "No character";
  }

  function slotPickThumb(slot: CharacterSlotDefinition): string | null {
    const id = slotSelections[slot.name] || slotDefaultId(slot);
    return thumbFor(findCharacter(id));
  }

  /** The character currently cast in an entry (override, else story default). */
  function currentPick(entry: CastEntry): CharacterIndexEntry | null {
    if (!multiSlot) return findCharacter(selectedCharacter) ?? findCharacter(slotDefaultId(entry.slot));
    return findCharacter(slotSelections[entry.key] || slotDefaultId(entry.slot));
  }

  /** "Missing: …" for the current pick, when it doesn't meet the slot's needs. */
  function currentPickWarning(entry: CastEntry): string | undefined {
    const pick = currentPick(entry);
    return pick ? fitBadge(missingRequirements(entry.slot, pick)) : undefined;
  }

  /** "From Coach Workout · fitness, coach" for a copy added from a story's
   *  cast; just the tags otherwise. Tells two same-named characters apart. */
  function rowDescription(entry: CharacterIndexEntry): string {
    if (entry.error) return entry.error;
    const tags = entry.tags.slice(0, 3).join(", ");
    const origin = entry.origin ? `From ${entry.origin.story_title || entry.origin.story}` : "";
    return [origin, tags].filter(Boolean).join(" · ");
  }

  function characterRow(
    entry: CharacterIndexEntry,
    kind: "story" | "library",
    slot: CharacterSlotDefinition | null
  ): PickerRow {
    // A library copy wins over the story's own cast member with the same id
    // (the story's row is hidden below) — say so on the row that plays.
    const shadowsStoryCopy = kind === "library" && storyCast.some((c) => c.id === entry.id);
    return {
      id: entry.id,
      name: entry.name,
      description: rowDescription(entry),
      thumbnailUrl: thumbFor(entry),
      badge: entry.error
        ? "Broken"
        : (fitBadge(missingRequirements(slot, entry)) ??
          (kind === "story" ? "Story cast" : shadowsStoryCopy ? "Your copy" : undefined)),
      disabled: !!entry.error,
      kind,
    };
  }

  /** The slot the open picker is choosing for (null = no CHARACTERS slot). */
  const pickerSlot = $derived(
    pickerFor === null ? null : multiSlot ? (slots.find((s) => s.name === pickerFor) ?? null) : (slots[0] ?? null)
  );

  /** Sections for the open picker: default row, then story cast, then library —
   *  each sorted so characters that fit the slot come first. */
  const pickerSections = $derived.by((): PickerSection[] => {
    if (pickerFor === null) return [];
    const slot = multiSlot ? pickerSlot : null;
    const slotDefault = slotDefaultId(slot);
    const defaultRow: PickerRow = {
      id: null,
      name: multiSlot
        ? slotDefault
          ? `Story default: ${slotDefaultName(slot)}`
          : "No character"
        : "Story's own characters",
      description: multiSlot
        ? slot?.description
        : "Characters defined in the story",
      thumbnailUrl: multiSlot ? thumbFor(findCharacter(slotDefault)) : null,
      kind: "default",
    };
    const compatible = story.compatible_characters ?? [];
    const libraryRows = sortForSlot(library, pickerSlot, compatible).map((c) =>
      characterRow(c, "library", pickerSlot)
    );
    const castRows = sortForSlot(
      storyCast.filter((c) => !library.some((l) => l.id === c.id)),
      pickerSlot,
      compatible
    ).map((c) => characterRow(c, "story", pickerSlot));
    return [
      { label: "Story", rows: [defaultRow, ...castRows] },
      { label: "My Characters", rows: libraryRows },
    ];
  });

  const pickerSelectedId = $derived(
    pickerFor === null ? null : multiSlot ? slotSelections[pickerFor] || null : selectedCharacter
  );

  function handlePick(id: string | null) {
    if (pickerFor === null) return;
    if (multiSlot) {
      onSlotPick(pickerFor, id);
    } else {
      onSinglePick(id);
    }
    pickerFor = null;
  }
</script>

<div class="detail" data-testid="story-detail">
  <button class="back-button" onclick={onBack} data-pad-back>← Stories</button>

  <div class="detail-hero">
    {#if thumbnailUrl}
      <img class="detail-thumb" src={thumbnailUrl} alt="" />
    {:else}
      <div class="detail-thumb detail-thumb-placeholder" aria-hidden="true">📖</div>
    {/if}
    <div class="detail-headline">
      <h2>{story.title || story.id}</h2>
      <div class="detail-meta">
        {#if story.estimated_minutes}<span>~{story.estimated_minutes} min</span>{/if}
        {#if progress && progress.times_played > 0}
          <span>Played {progress.times_played}×</span>
        {/if}
        {#if progress && progress.times_completed > 0}
          <span class="meta-completed">✓ Completed {progress.times_completed}×</span>
        {/if}
      </div>
    </div>
  </div>

  {#if story.description}
    <p class="detail-description">{story.description}</p>
  {/if}

  <div class="detail-actions">
    <!-- Continue owns "check saves and ask" (resume rows + chapter select);
         it appears whenever ANY save exists — autosave, manual, or
         checkpoints, so chapters stay reachable on a finished story.
         Play/New Game ALWAYS starts fresh, no save check. -->
    {#if (progress?.save_count ?? 0) > 0 && onContinue}
      <button class="play-button" onclick={onContinue} disabled={playBusy} data-pad-default>
        Continue
      </button>
      <button class="play-button secondary" disabled={!canPlay || playBusy} onclick={(e) => onPlay(e)}>
        {playBusy ? "Loading…" : "New Game"}
      </button>
    {:else}
      <button class="play-button" disabled={!canPlay || playBusy} onclick={(e) => onPlay(e)} data-pad-default>
        {playBusy ? "Loading…" : playLabel}
      </button>
    {/if}
  </div>
  {#each hints as hint (hint)}
    <p class="detail-hint">{hint}</p>
  {/each}

  <div class="cast-section">
    {#if recommendedEntries.length > 0}
      <h3 class="cast-heading">Recommended cast</h3>
      <p class="cast-subheading">Written for this story — you can still swap them.</p>
      {#each recommendedEntries as entry (entry.key)}
        {@render castRow(entry)}
      {/each}
    {/if}
    {#if yourEntries.length > 0}
      <h3 class="cast-heading">Your cast</h3>
      {#each yourEntries as entry (entry.key)}
        {@render castRow(entry)}
      {/each}
    {/if}

    {#if gatedEntries.length > 0}
      {@const toggleLabel = gateAll ? "Customize characters" : "Secret characters"}
      {#if castStage === "collapsed"}
        <button class="cast-toggle" onclick={() => (castStage = "warned")}>
          {toggleLabel} ▾
        </button>
      {:else if castStage === "warned"}
        <div class="cast-warning" data-testid="spoiler-warning">
          <p>
            {gateAll
              ? "The cast list can reveal characters this story introduces as surprises. Show it anyway?"
              : "This story keeps some of its characters a surprise. Show them anyway?"}
          </p>
          <div class="cast-warning-actions">
            <button class="btn btn-primary" onclick={() => (castStage = "revealed")}>Show characters</button>
            <button class="btn btn-secondary" onclick={() => (castStage = "collapsed")}>Keep the surprise</button>
          </div>
        </div>
      {:else}
        <button class="cast-toggle" onclick={() => (castStage = "collapsed")}>
          {toggleLabel} ▴
        </button>
        {#each gatedEntries as entry (entry.key)}
          {@render castRow(entry)}
        {/each}
      {/if}
    {/if}
  </div>
</div>

{#snippet castRow(entry: CastEntry)}
  {@const pick = currentPick(entry)}
  {@const needs = describeRequirements(entry.slot)}
  {@const warning = currentPickWarning(entry)}
  <div class="cast-entry">
  <!-- What the ROLE asks for sits above the row, outside the bubble, so it
       never reads as something the cast character lacks. A real shortfall of
       the pick is the ⚠ warning inside the row. -->
  {#if needs}
    <p class="cast-slot-needs">This role {needs.charAt(0).toLowerCase() + needs.slice(1)}</p>
  {/if}
  <button
    class="cast-row"
    data-testid="cast-row"
    onclick={() => (pickerFor = entry.key)}
    oncontextmenu={(e) => {
      // Right-click the slot row = the same lifecycle menu as the picker row
      // for the character currently cast (promote / reset).
      if (!onRowContext || !pick) return;
      e.preventDefault();
      const kind = library.some((c) => c.id === pick.id) ? "library" : "story";
      onRowContext(e, characterRow(pick, kind, entry.slot));
    }}
  >
    {#if multiSlot ? entry.slot && slotPickThumb(entry.slot) : thumbFor(pick)}
      <img class="cast-thumb" src={multiSlot && entry.slot ? slotPickThumb(entry.slot) : thumbFor(pick)} alt="" />
    {:else}
      <span class="cast-thumb cast-thumb-placeholder" aria-hidden="true">?</span>
    {/if}
    <span class="cast-row-body">
      <span class="cast-slot-name">{multiSlot ? entry.key : "Character"}</span>
      <span class="cast-pick">
        {#if multiSlot && entry.slot}
          {slotPickLabel(entry.slot)}
        {:else}
          {selectedCharacter
            ? (pick?.name ?? selectedCharacter)
            : pick
              ? `${pick.name} (story default)`
              : "Story's own characters"}
        {/if}
      </span>
      {#if multiSlot && entry.slot?.description}
        <span class="cast-slot-desc">{entry.slot.description}</span>
      {/if}
      {#if warning}
        <span class="cast-slot-warning">⚠ {warning}</span>
      {/if}
    </span>
    <span class="cast-change" aria-hidden="true">Change ›</span>
  </button>
  </div>
{/snippet}

{#if pickerFor !== null}
  <CharacterPickerDialog
    title={multiSlot ? `Choose: ${pickerFor}` : "Choose character"}
    subtitle={describeRequirements(pickerSlot) ?? undefined}
    sections={pickerSections}
    selectedId={pickerSelectedId}
    onPick={handlePick}
    onCancel={() => (pickerFor = null)}
    {onRowContext}
  />
{/if}

<style>
  .detail {
    display: flex;
    flex-direction: column;
  }

  .back-button {
    align-self: flex-start;
    background: none;
    border: none;
    color: #88c0d0;
    cursor: pointer;
    font-size: 0.95rem;
    margin-bottom: 1rem;
    padding: 0.25rem 0;
  }

  .detail-hero {
    align-items: center;
    display: flex;
    gap: 1.25rem;
    margin-bottom: 1rem;
  }

  .detail-thumb {
    border-radius: 12px;
    flex-shrink: 0;
    height: 7rem;
    object-fit: cover;
    width: 7rem;
  }

  .detail-thumb-placeholder {
    align-items: center;
    background: #3b4252;
    border: 1px dashed #4c566a;
    display: flex;
    font-size: 2rem;
    justify-content: center;
  }

  .detail-headline h2 {
    font-size: 1.6rem;
    margin: 0 0 0.35rem;
  }

  .detail-meta {
    color: #d8dee9;
    display: flex;
    flex-wrap: wrap;
    font-size: 0.85rem;
    gap: 0.9rem;
    opacity: 0.85;
  }

  .meta-completed {
    color: #a3be8c;
  }

  .detail-description {
    color: #d8dee9;
    line-height: 1.6;
    margin: 0 0 1.5rem;
  }

  .detail-actions {
    display: flex;
    gap: 0.75rem;
    margin-bottom: 0.5rem;
  }

  .play-button {
    background: #a3be8c;
    border: none;
    border-radius: 10px;
    color: #2e3440;
    cursor: pointer;
    font-size: 1.05rem;
    font-weight: 600;
    padding: 0.85rem 2.2rem;
  }

  .play-button.secondary {
    background: #4c566a;
    color: #eceff4;
  }

  .play-button:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  .detail-hint {
    color: #ebcb8b;
    font-size: 0.85rem;
    margin: 0.25rem 0 0;
  }

  .cast-section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-top: 1.75rem;
  }

  .cast-heading {
    color: #d8dee9;
    font-size: 0.8rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    margin: 0.75rem 0 0;
    text-transform: uppercase;
  }

  .cast-heading:first-child {
    margin-top: 0;
  }

  .cast-subheading {
    color: #d8dee9;
    font-size: 0.82rem;
    margin: -0.25rem 0 0;
    opacity: 0.7;
  }

  .cast-entry {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .cast-slot-needs {
    color: #88c0d0;
    font-size: 0.78rem;
    margin: 0 0 0 0.2rem;
  }

  .cast-slot-warning {
    color: #ebcb8b;
    font-size: 0.78rem;
  }

  .cast-toggle {
    align-self: flex-start;
    background: none;
    border: none;
    color: #d8dee9;
    cursor: pointer;
    font-size: 0.95rem;
    opacity: 0.85;
    padding: 0.25rem 0;
  }

  .cast-warning {
    background: #3b4252;
    border: 1px solid #ebcb8b;
    border-radius: 10px;
    padding: 1rem 1.2rem;
  }

  .cast-warning p {
    margin: 0 0 0.75rem;
  }

  .cast-warning-actions {
    display: flex;
    gap: 0.75rem;
  }

  .cast-row {
    align-items: center;
    background: #3b4252;
    border: 1px solid transparent;
    border-radius: 10px;
    color: inherit;
    cursor: pointer;
    display: flex;
    gap: 0.9rem;
    padding: 0.7rem 0.9rem;
    text-align: left;
    width: 100%;
  }

  .cast-row:hover {
    border-color: #88c0d0;
  }

  .cast-thumb {
    background: #2e3440;
    border-radius: 8px;
    flex-shrink: 0;
    height: 3.2rem;
    object-fit: cover;
    width: 3.2rem;
  }

  .cast-thumb-placeholder {
    align-items: center;
    border: 1px dashed #4c566a;
    color: #4c566a;
    display: flex;
    justify-content: center;
  }

  .cast-row-body {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .cast-slot-name {
    color: #88c0d0;
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .cast-pick {
    font-weight: 600;
  }

  .cast-slot-desc {
    color: #d8dee9;
    font-size: 0.82rem;
    opacity: 0.75;
  }

  .cast-change {
    color: #88c0d0;
    font-size: 0.85rem;
    margin-left: auto;
    white-space: nowrap;
  }
</style>
