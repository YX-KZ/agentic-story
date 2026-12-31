# Agentic Ink 2.0 Reference

<!-- GENERATED FILE — do not edit by hand. -->
<!-- Source of truth: src/lib/inkTagRegistry.ts. Regenerate with: pnpm gen:reference -->

The complete Agentic Ink 2.0 API surface, generated from the engine's tag registry. For the guided introduction and the rules of the dialect, read [INK_EXTENSIONS.md](INK_EXTENSIONS.md) first.

**The 2.0 contract:** this surface only ever grows. Tags, functions, and variables listed here keep their names, value grammars, and behavior in every 2.x release — a 2.0 story never needs updating. Stories that declare a 1.x schema (the 2.0 beta) load and mean the same as 2.0. Unknown or misused tags warn and the story still plays; the one hard block is a story declaring a newer `_agentic_ink_schema` than the engine supports.

Lifecycle: **sticky** tags persist within a knot until overridden and clear on knot
change; **per-beat** tags fire once and clear. Values marked *expands `$var$`* run
variable expansion before use. Durations are **seconds** or a named preset
(`very_short`, `short`, `medium`, `long`, `very_long`, `marathon`); unit suffixes are illegal.

## Tags

### Dialogue & scene

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# speaker:` | sticky | prose | Which character slot speaks the generated dialogue |
| `# type:` | sticky | `conversation \| monologue` | Dialogue mode for the scene (conversation rendering is frozen; alternatives ship as explicit opt-in) |
| `# max_exchanges:` | sticky | `N \| infinite` | Exchanges before choices appear; 0 = speak once then stop |
| `# max_statements:` | sticky | number (integer) 1–30 | Monologue: total statements for the beat (default 5; capped at 30). With # mark: lines and no tag, one statement per mark. Marks share the count: verbatim marks take exactly one, pinned marks ([statements: N]) take N, the rest is spread evenly with extras going to earlier marks |
| `# show_choices:` | sticky | `always \| after_max \| never` | When Ink choices become visible during a conversation |
| `# input:` | sticky | `blocked \| open \| wheel_only` | Input availability: blocked, open, or wheel_only (wheel selection only; free text hidden; forces the wheel regardless of ui.input_method) |
| `# room:` | sticky | comma-list *(expands `$var$`)* | Characters present in the scene; tokens may come from $var$s, empties dropped |
| `# addressing:` | sticky | `locked` | Hide the recipient selector for scripted moments |
| `# interjections:` | sticky | `on \| off` | Bystander interjections (enum, not a boolean; default on for 2+ character scenes) |
| `# beat:` | per-beat | prose *(expands `$var$`)* | Direction for one generated dialogue beat |
| `# goal:` | per-beat | prose *(expands `$var$`)* | Conversation goal; goal detection scores progress toward it |
| `# goal_choice:` | per-beat | `[Choice Text]` | Choice text revealed when the goal is reached |
| `# after_exchanges:` | per-beat | `N -> knot_name` | Auto-divert after N exchanges |
| `# input_var:` | per-beat | prose | Ink VAR that also receives the player's next typed input in this scene (raw text; one capture per tag) — branch on it or feed it to $var$-expandable tags |

### Memory

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# no_memory:` | sticky | `true`/`false` (bare tag ≡ `true`) | Skip memory storage AND retrieval (cutscenes/flashbacks) ≡ memory_scope: none + memory_store: off |
| `# memory_scope:` | sticky | `open \| horizon \| story \| story_open \| none` | Scene override of recall scope (default: _memory_scope VAR, else open) |
| `# memory_store:` | sticky | `off` | Scene is not stored to memory; recall still works |
| `# memory_horizon:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Write a playthrough-boundary signpost to all memory stores (fires once; place on a terminal knot) |
| `# memory_event:` | per-beat | prose *(expands `$var$`)* | Authored salient memory in third person, dual-written to the story store and every character in # room: — place at victories/endings/climaxes; suppressed by # no_memory: / # memory_store: off |
| `# memory_recall:` | per-beat | prose *(expands `$var$`)* | Pull a big memory into this beat: reserved values 'event' (the single latest authored # memory_event: note, pinned VERBATIM next to the scene direction), 'outcome' (latest ending/summary, compacted into character voice), 'random' (one random salient memory); anything else is a semantic query that only salient frames can anchor (scope limited by # memory_scope: — story = this story, open = any story) |
| `# no_image_context:` | sticky | `true`/`false` (bare tag ≡ `true`) | Suppress the current image description from dialogue prompts |

### Stats & scoring

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# stat:` | per-beat | `slot, stat_name, <delta>` | Apply a stat delta via the Bridge API. Order: character SLOT first, then the stat name, then the delta. Delta grammar ('+'\|'-'\|'=')(N \| NdM \| ran(a,b)). stat_name may be a built-in (standing/willing, both −100…100) or any custom name you invent (e.g. drunkenness), stored on the character and floored at 0. Same name as the stat() reader function (tag writes, function reads). |
| `# llm_scoring:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Score the conversation once at its end |
| `# score_hints:` | per-beat | prose | Guidance for the scoring judge |
| `# score_var:` | per-beat | prose | Ink variable receiving the points score |
| `# score_range:` | per-beat | `min-max` | Score bounds, e.g. 0-10 |
| `# standing_target:` | per-beat | prose | Character slot receiving a judged standing delta at conversation end — separate from the points score, clamped to -5..+5, applied through the same pipeline as # stat: |
| `# trait_observer:` | per-beat | prose | Character slot that observes traits during scoring |
| `# score_hidden:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Hide the score change from the player |
| `# score_label:` | per-beat | prose *(expands `$var$`)* | Player-visible label for the score change |

### Media

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# media:` | sticky | prose *(expands `$var$`)* | Semantic media search / file selector. Dual door with the media() function. File form needs a supported extension (images png/jpg/jpeg/webp/gif/bmp/avif, video mp4/webm/mov); a named file that is missing, can't be decoded on this OS, or has an unsupported extension (svg/tiff/heic/jxl/mkv/…) shows a "Can't find" / "Can't decode" notice where the media would be; anything else is a semantic description. A bare file name is looked up in the speaker's scope first — worn outfit layer + story media, then the whole character + story media, then every loaded folder (shown with a "found outside scope" warning); duplicates in one tier prefer the exact-case spelling, then the more specific folder. A path with / is exact and literal: relative to the story folder (media/ is never implied — evidence/letter.png names the story's evidence/ folder, media/evidence/letter.png its media/evidence/ folder), then to the speaker's (or # media_from: slot's) character folder — never an ends-with match. Story media is every image/video anywhere in the story folder except its characters/ cast and the root thumbnail |
| `# media_per_line:` | sticky | `true`/`false` (bare tag ≡ `true`) | Every line a character speaks in this knot — the beat's opening line, each reply, interjections — re-picks the image to match the speaker's reaction: the reply's expression and private thought (the spoken line when those are missing) matched against image captions, the same matcher as a bare # shot: (no LLM call unless the embedding model is unavailable). The pool is the knot's # media: search playlist when there is one (30 hits unless # media_count: says otherwise, kept in CLIP order with no ranker call), else the speaker's worn outfit layer, else their character folder. There is no minimum score: the closest image is shown even when none fits well, and the current image stays only when there is nothing to pick from or the pick fails. A line superseded mid-reply never swaps late. The player's lines and monologue statements don't re-pick |
| `# media_next:` | per-beat | flag (no value) | Advance the media playlist (per-beat despite the media_ prefix — NOT consumed by the media() handler). Dual door with media_next(). With no active playlist, builds one from the speaker's active outfit layer folder, broadening to character + story media when that folder is empty |
| `# media_prev:` | per-beat | flag (no value) | Rewind the media playlist (per-beat despite the media_ prefix). Dual door with media_prev() |
| `# media_random:` | per-beat | flag (no value) | Show a RANDOM item from the media playlist, avoiding an immediate repeat when the pool holds 2+ items (per-beat despite the media_ prefix — NOT consumed by the media() handler). Dual door with media_random(). Draws from whatever pool is active — a # media: search's valid hits, or, when none exists (or right after an # outfit_transition), the speaker's outfit-layer folder rebuilt on demand, broadening to character + story media when that folder is empty |
| `# media_transition:` | per-beat | `fade \| slide_left \| slide_right \| slide_up \| slide_down` | Transition into the new media |
| `# media_effect:` | per-beat | prose | Visual effect on the media, as a list of presets separated by spaces or commas, each with an optional strength in parentheses: sepia, blur, grayscale, brightness, contrast, invert, saturate. A bare name uses its built-in strength (sepia(0.8), blur(3px), grayscale(1), brightness(1.3), contrast(1.5), invert(1), saturate(2)); blur takes a pixel length (unitless = px), the others a number or percentage. Effects stack in the written order — `grayscale blur(1px)` is the black-and-white, slightly soft flashback look. Unknown names and unreadable strengths are dropped with a Transparency warning |
| `# media_loop:` | per-beat | `true \| false \| N` | Loop video playback (boolean or count) |
| `# media_start:` | per-beat | `m:ss` | Video start time |
| `# media_end:` | per-beat | `m:ss` | Video end time |
| `# media_persistent:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Persistence mode toggle: true = media survives knot changes, false = restore the default clear-on-knot-change. While on, a description search that finds nothing keeps the current picture instead of showing the placeholder. Works standalone or alongside a media fire; clear_media() blanks the screen without changing the mode |
| `# media_threshold:` | per-beat | number 0–1 | Minimum raw CLIP cosine similarity to accept a match (no default; realistic values ~0.15–0.35). A pick below it counts as no match: the search broadens once to the wider scope (outfit layer → whole character) before showing the placeholder |
| `# media_not:` | per-beat | comma-list *(expands `$var$`)* | Exclusion terms for the media search |
| `# media_from:` | per-beat | prose *(expands `$var$`)* | Restrict the search: 'story' (the whole story folder minus its characters/ cast), a story-relative subfolder taken literally from the story root (media/nature, not nature, for files in media/nature/), or a slot name (that character's images). Also scopes a named file: a bare name is looked up in that scope first, and a slot name points a path's character step at that slot's character |
| `# media_type:` | per-beat | `photo \| video \| any` | Restrict media kind for both the search result and the media_next/media_prev/media_random pool: photo = images only; video = videos only, ranked by their .txt sidecar and filename (videos are not in the image index); any (default) = a search finds photos, cycling uses both. No match of the requested kind shows the placeholder with a Transparency warning, never the other kind. An explicit filename is never filtered |
| `# media_fit:` | per-beat | `contain \| cover` | Fullscreen fit mode: contain (letterboxed, default) or cover (fill, may crop) |
| `# media_count:` | per-beat | number (integer) 1– | Keep the top N hits of a # media: description search as the playlist instead of the default 7 (media_next / media_prev / media_random cycle them; # media_per_line: picks among them). Setting it switches the search to pool mode: the hits stay in CLIP score order and no ranker LLM call is made — # media_not: still runs its exclusion pass. The image shown is the top hit. Ignored by a named file |

### Timers

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# timer:` | per-beat | `name \| N -> knot_name` *(expands `$var$`)* | Start a named timer, or a passive gate that diverts when it expires (`# timer: short -> knot`; prefer a length preset — the player's Settings → You → Timers range — over plain seconds). Knot-scoped by default: leaving the creating knot silently retires it (see timer_scope) |
| `# timer_idle:` | per-beat | `N -> knot_name` *(expands `$var$`)* | Silence clock: diverts after a quiet spell (a length preset — the player's range — or N seconds). Resets to full when the player types in the input or while the character is generating/revealing a reply; pauses (holds its value) in hidden-UI mode; ignores wheel aiming, mouse moves, and taps. Stitch-scoped by default (timer_scope overrides); honors all timer_* appearance tags and state controls |
| `# timer_scope:` | sticky | `stitch \| knot \| story` | Lifetime of timers created after this tag: auto-cancel silently on leaving the creating stitch/knot (default knot), or persist for the whole story. Passive gates are always knot-scoped; idle timers default to stitch scope |
| `# timer_duration:` | per-beat | seconds or preset *(expands `$var$`)* | Timer length: a named preset (very_short, short, medium, long, very_long, marathon — each a player-set range in Settings → You → Timers, a fresh draw per start; the recommended form) or plain seconds for an exact, story-stated time |
| `# timer_fail:` | per-beat | `-> knot_name` | Divert target when the timer expires |
| `# timer_stop:` | per-beat | flag (no value) | Kill all timers. Dual door with the timer_stop() function |
| `# timer_style:` | sticky | `bar \| arc \| digital \| minimal \| hidden` | Timer widget appearance |
| `# timer_visible:` | sticky | `true`/`false` (bare tag ≡ `true`) | Show or hide the timer widget (including a monologue # gap: wait, which is a standard timer) |
| `# timer_warning:` | sticky | seconds or preset | Seconds remaining at which the timer enters its warning state |
| `# timer_urgency:` | sticky | `none \| color_shift \| pulse \| heartbeat` | Escalation effect as time runs out (accelerate is reserved, not built) |
| `# timer_position:` | sticky | `top \| bottom \| top_left \| top_right \| bottom_left \| bottom_right` | Docked timer placement |

### Metronome

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# metronome_bpm:` | sticky | number *(expands `$var$`)* | Metronome tempo; starts the metronome when set |
| `# metronome_sound:` | sticky | `click \| beep \| drum \| none` | Metronome tick sound |
| `# metronome_beats:` | per-beat | number (integer) *(expands `$var$`)* | Stop the metronome after N beats |
| `# metronome_duration:` | per-beat | seconds or preset *(expands `$var$`)* | Stop the metronome after N seconds |
| `# metronome_stop:` | per-beat | flag (no value) | Stop the metronome. Dual door with the metronome_stop() function |

### QTE

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# qte_attempts:` | sticky | number (integer) | Attempts allowed per QTE |
| `# qte_time_penalty:` | sticky | seconds or preset | Seconds removed from the timer per failed attempt |
| `# qte_fail_effect:` | sticky | `none \| shake \| flash_red \| full` | Screen feedback on a failed QTE attempt |

### Audio

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# sfx:` | sticky | prose *(expands `$var$`)* | Play a sound file, its path literal from the story folder (door.ogg sits at the story root; media/door.ogg in the story's media/ folder) |

### HUD actions

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# hud_action:` | per-beat | `id, Label, action_knot — or — id, Label, -> knot` | Declare a persistent HUD button (declared once; effect persists in HUD state). Third part: a sandboxed action knot (logic + ~ hud_route()), or `-> knot` to route the story there directly with no action knot |
| `# hud_disable:` | per-beat | prose | Disable HUD actions by id — one id, or several as a comma list (`fire, scan`; several tags in one beat also add up) |
| `# hud_enable:` | per-beat | prose | Re-enable HUD actions by id — one id, or several as a comma list (`fire, scan`; several tags in one beat also add up) |
| `# hud_cooldown:` | per-beat | `id, seconds  — or —  id, seconds, message` | Lock a HUD button for N seconds after each successful press, so a chance action can't be spammed. The button sweeps back to full as it recharges; a press while it is locked does nothing and shows `available in X.X seconds` — or your message, where `[time]` is the seconds left (`Reactor cooling — [time]s`). The message is the last field and may contain commas. Runs on its own clock: not reset by knot changes, frozen while the game is paused, kept in saves |
| `# hud_clear:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Remove all HUD actions |
| `# hud_uses:` | per-beat | `id, count` | Set a per-scene use limit for a HUD action |
| `# hud_output:` | sticky | `toast \| inline` | Where HUD action result text appears |

### Outfits

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# outfit:` | per-beat | prose *(expands `$var$`)* | Semantic outfit search for the speaking character. A character starts UN-WORN (bare character-root media scope) until this fires — outfits are opt-in, not auto-applied. Two reserved values: `default` re-selects the character's declared default outfit; `none` un-wears back to the character-root scope |
| `# outfit_for:` | per-beat | prose | Character slot the outfit tags apply to. Target resolution: outfit_for → current speaker → the sole slot of a single-character story; unresolvable = Transparency warning, tag ignored |
| `# outfit_not:` | per-beat | comma-list *(expands `$var$`)* | Exclusion terms for the outfit search |
| `# outfit_request:` | per-beat | prose *(expands `$var$`)* | Resolve a free-text request that the story has already classified as belonging to this capability domain against the target character's outfits. Verdict written to <slot>_request_outcome (exact\|substitute\|unresolved) / <slot>_request_outfit (stable id) / <slot>_request_label (short human-facing outfit label, falling back to a humanized id) / <slot>_request_reason. exact/substitute AUTO-APPLY the winner and fall through; unresolved applies nothing and takes # on_unresolved: so the story can ask for clarification. Target resolution mirrors # outfit: (outfit_request_for → speaker → sole slot) |
| `# outfit_request_for:` | per-beat | prose | Character slot # outfit_request: applies to (mirrors # outfit_for:) |
| `# outfit_menu:` | per-beat | prose *(expands `$var$`)* | Open a modal selection list of the target character's outfits — one row per outfit, a series outfit is ONE row (never its stages) — (label + fits/prompt description + square thumbnail) and wait for the player's pick. Value = overlay title (empty = default). No LLM call and NO auto-apply: the pick is written to <slot>_request_outcome (always `exact`) / <slot>_request_outfit / <slot>_request_label / <slot>_request_reason (empty) / <slot>_request_desc, then the story falls through to the knot's divert — read the VARs there (never in this knot), confirm with the player, and commit via `# outfit: $<slot>_request_outfit$` (a series starts at stage 1; the story advances stages). The menu is a mandatory pick (no dismiss); author any decline path as a choice on the confirmation knot. Belongs on a contentless logic knot (tags + divert). Target resolution mirrors # outfit: (outfit_menu_for → speaker → sole slot) |
| `# outfit_menu_for:` | per-beat | prose | Character slot # outfit_menu: applies to (mirrors # outfit_for:) |
| `# outfit_series:` | per-beat | `+N` / `-N` / `N` *(expands `$var$`)* | Step (+N/-N) or set (absolute N) the outfit-series index — plain forms only, no dice/ran. Stages are the character's data (count and looks differ per character): advance relatively as the story moves on and branch on <slot>_outfit_index / _outfit_count / _outfit_at_end |
| `# outfit_transition:` | sticky | prose | Knot-level: entering the knot auto-advances the target slot's series (+1, clamped) and plays it as a transition — one random image from the transition folder (<base>/t<N>) when it has images, else the whole knot is SKIPPED straight to its final divert (nothing inside runs). Value = target slot; bare form resolves speaker → sole slot. Never combine with # outfit_series |

### Other

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# max_interrupts:` | sticky | number (integer) 0– | Monologue: how many times the player may interject (default 0 — no Interject box at all). Each interjection runs the # on_interrupt: lane; spent budget hides the box again |
| `# words:` | sticky | number (integer) 1– | Monologue: soft target words per statement ('about N'); a # mark: [words: N] overrides it for that mark's statements. Absent → 2–4 sentences per statement |
| `# gap:` | sticky | `preset  — or —  N  (optionally followed by locked)` | Monologue: the wait between statements — a duration preset (very_short … marathon: the player's Settings → You → Timers range, a fresh draw per wait; the recommended form) or plain seconds when the story needs an exact time → the speech auto-plays with no tap (a gate: the next statement plays once the gap has elapsed AND it has been generated). A tap never hurries it (`locked` is accepted and adds nothing). After the last statement a monologue riding a `...` (the usual shape — always write it) waits for a tap, so the final line can be read; to cut a speech off on purpose (someone barges in), put a # timer: N -> knot on the monologue knot. Each wait runs as a standard story timer — the usual timer widget, styled by the # timer_* tags; # timer_visible: false hides it. Absent → tap-to-continue. A # mark: [hold: N] replaces the gap before that mark's first statement |
| `# exchanges_aware:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Tell the character, privately, how many tries the player has left in this conversation (from # max_exchanges: and # after_exchanges:), so the beat can make the count matter ("clock's ticking — one more shot"). The character only voices it when the beat says to. Ignored for infinite conversations |
| `# on_reply:` | per-beat | `decide` | Conversation: classify every line the player sends against this beat's # option: lines BEFORE the character answers. Each # option: is a goal the story is listening for. A winning option with `-> stitch` plays that stitch as the answer (its stats, media and beat); when the stitch diverts back to the conversation's own stitch the conversation RESUMES — no new opening line, the reply count carries on — so the player feels one continuous talk. A target in another knot leaves the conversation. A line that meets no goal (or an option with no divert) gets the character's ordinary reply |
| `# mark:` | per-beat | `direction [words: N, statements: N, hold: N]  — or —  "verbatim line" [hold: N]` *(expands `$var$`)* | One mark the monologue must hit, in document order (theater: hit your marks). Repeatable — the lines accumulate for the beat and the speech covers them in sequence. A value wrapped in double quotes is printed verbatim as exactly one statement; the LLM writes into and out of it. Only a TRAILING [key: value, …] with the keys words / statements (pin this mark's share) / hold (seconds before this mark's first statement) is an override — any other bracket text, e.g. [[emphasis]], stays part of the mark |
| `# on_goal:` | per-beat | `-> knot_name` | Monologue: divert taken when a player interjection is judged to meet the beat's # goal: (the judge runs before the # on_interrupt: lane). Without # goal: it never fires |
| `# on_interrupt:` | per-beat | `decide  — or —  -> knot  — or —  "verbatim reply"  — or —  direction for the reply` *(expands `$var$`)* | Monologue: what a player interjection does (needs # max_interrupts: > 0). `decide` classifies the interjection against this beat's # option: lines and takes the winning option's divert; no verdict → the character acknowledges and the speech resumes (never a soft lock). `-> knot` leaves the monologue unconditionally. A double-quoted value is printed as the reply with no LLM call. Any other text directs the generated acknowledgment. Absent → a brief in-character acknowledgment, then the speech resumes |
| `# decide:` | per-beat | prose *(expands `$var$`)* | LLM classifier: pick the best-matching # option: for this (usually $var$-expanded) input, then jump to that option's `-> knot` divert. Pair with one or more # option: lines. Add # decide_var: to also record the chosen label. Author on a tags-only logic knot that ends in a fallback divert — that divert is the no-verdict lane: empty input, an unparseable response, a timeout, or an LLM error all decline to jump (never a guessed option) |
| `# decide_var:` | per-beat | prose | Optional Ink VAR that records the label # decide: chose (for counting/display/reuse). Omit for the pure divert-routing case |
| `# option:` | per-beat | `label, description  — or —  label, description -> knot` | A labeled choice for # decide: (or for a conversation's # on_reply: decide / a monologue's # on_interrupt: decide). First comma-field is the label; the rest is the description that guides the LLM; an optional trailing `-> knot` is where the classifier jumps if this option wins. Repeatable — multiple # option: lines accumulate for one classification |
| `# shot:` | per-beat | prose *(expands `$var$`)* | Pick the closest image from the speaker's worn outfit folder (their character folder when no outfit is worn) by comparing image captions with the local text-embedding model; an image without a caption is matched by its file name. The chat model picks only when the embedding model is unavailable. With a value: match that visual hint now. Bare / empty: match the moment automatically — a speaking beat defers and matches the character's just-generated line (tone/intensity), a non-speaking beat matches the beat text. There is no minimum score: the closest image is shown even when none fits well. The current image stays only when there is nothing to pick from or the pick fails. Runs after # media: on the same step, so the shot's image replaces that one |
| `# on_unresolved:` | per-beat | `-> knot_name` | Clarification divert taken when # outfit_request: returns `unresolved` because it cannot responsibly identify an exact or substitute option. exact/substitute ignore it and fall through |
| `# theme:` | per-beat | prose | Apply a named theme declared in the /* THEMES: */ header block. Sticky GLOBAL: stays active across knot changes until the next # theme: tag (never auto-cleared). Unknown names warn and play (current theme keeps). User settings override theme values (user > theme > app default) |
| `# wheel:` | per-beat | prose | Apply a named wheel preset declared in the /* WHEELS: */ header block. Sticky GLOBAL: stays active until the next # wheel: tag. EMPTY value resets to the zero-effort auto default. Unknown names warn and play (current preset keeps) |
| `# wheel_slot:` | per-beat | `up \| up_right \| right \| down_right \| down \| down_left \| left \| up_left` | Pin an Ink choice to a wheel position. Put it INSIDE the bracket (`* [Get in # wheel_slot: right]`) or on bare choice text — a tag AFTER `]` silently fails to attach (linted). Untagged choices are LLM-placed |
| `# wheel_x:` | per-beat | `NegPole, PosPole` | X-axis pole labels as a comma pair: left pole, right pole (e.g. `Back off, Press`) |
| `# wheel_y:` | per-beat | `NegPole, PosPole` | Y-axis pole labels as a comma pair: bottom pole, top pole (e.g. `Hostile, Sympathetic`) |
| `# wheel_up:` | per-beat | prose *(expands `$var$`)* | Wheel position content: quoted = said verbatim, unquoted = LLM hint written in the player's voice |
| `# wheel_up_right:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_right:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_down_right:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_down:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_down_left:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_left:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_up_left:` | per-beat | prose *(expands `$var$`)* | Wheel position content (see # wheel_up:) |
| `# wheel_mood:` | per-beat | prose *(expands `$var$`)* | Emotional register hint for the LLM fill (e.g. tense, playful) |
| `# wheel_mode:` | per-beat | prose | Free-form question-type hint for the LLM fill (e.g. interrogation, smalltalk, locations) |
| `# wheel_options:` | per-beat | number (integer) 2–8 | Segment cap for this wheel (2-8); segments widen proportionally |
| `# wheel_static:` | per-beat | `true`/`false` (bare tag ≡ `true`) | No LLM fill: only concrete segments render (quoted positions, pinned choices, HUD actions). Hint positions cannot be realized (linted) |
| `# wheel_show_axes:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Show faint axis pole labels at the cardinal points |
| `# wheel_color_code:` | per-beat | `true`/`false` (bare tag ≡ `true`) | Sentiment tint on SAY segments (agree/disagree/neutral). Kind-based coloring of choice/HUD segments is always on and not affected |
| `# wheel_enabled:` | sticky | `true`/`false` (bare tag ≡ `true`) | Scene-scoped wheel off-switch (false = text input only for this knot) |
| `# wheel_topics:` | sticky | comma-list | Topic hints for the LLM fill (things already revealed in the story, never spoilers) |
| `# checkpoint:` | per-beat | prose | Silently write/overwrite this story's checkpoint save slot at the first settle at/after this segment. Value = the checkpoint's label (chapter name), shown in the Continue dialog (chapter select), the Save/Load dialog, and the death screen. The label slugs to the slot name, so the same label always overwrites the same slot; keep labels unique per story. NOT $var$-expanded. The snapshot records the cast that reached it. |
| `# death:` | per-beat | prose *(expands `$var$`)* | Game over: the knot's prose plays first, then the death screen shows at the END settle (the death knot must end with -> END). Value = the death message (empty = "You died."). Increments the permanent times_died STORY_STAT (story-wide + per-character run) immediately. The screen offers Continue-from-last-checkpoint (when one exists), Restart, and Quit; no completion is credited. |
| `# death_hint:` | per-beat | prose *(expands `$var$`)* | Optional retry hint shown under the # death: message on the death screen (e.g. "Try dodging left"). Same segment as # death:; ignored without it. |

## Per-character-slot tag families

`<slot>` is a character slot name from the story's `/* CHARACTERS: */` block.

| Tag | Lifecycle | Value | Description |
|-----|-----------|-------|-------------|
| `# beat_<slot>:` | per-beat | prose *(expands `$var$`)* | Per-slot turn-to direction (per-beat like # beat:; cleared by the beat_ prefix loop) |
| `# direction_<slot>:` | sticky | prose *(expands `$var$`)* | Per-slot sticky standing direction (a scene override of the story-scoped _direction_<slot> VAR) |
| `# interjection_topics_<slot>:` | sticky | prose | Per-slot scene override of the character's interjection topics |

## Framework functions (auto-declared EXTERNALs)

Provided automatically — no `EXTERNAL` declaration needed. A redundant manual
declaration with the identical signature is accepted with a warning; one with a
different argument count is a compile error. Arguments are positional,
fixed-arity, and time values are **seconds**, decimals allowed (`pacing_pause(1.5)`).
The one exception: the sub-second flourishes `screen_shake`/`screen_flash` take
`duration_ms` (milliseconds), as the argument name says.

| Function |
|----------|
| `~ media(source)` |
| `~ media_video(source)` |
| `~ clear_media()` |
| `~ hud_route(target)` |
| `~ timer_cancel()` |
| `~ timer_pause()` |
| `~ timer_resume()` |
| `~ timer_stop()` |
| `~ metronome_set_bpm(bpm)` |
| `~ metronome_stop()` |
| `~ pacing_pause(seconds)` |
| `~ pacing_speed(speed)` |
| `~ qte_prompt(action, duration, fail)` |
| `~ qte_sequence(buttons, duration, fail)` |
| `~ qte_mash(button, target, duration, fail)` |
| `~ qte_choice(options, duration, fail)` |
| `~ dialogue_text(prompt)` |
| `~ media_next()` |
| `~ media_prev()` |
| `~ media_random()` |
| `~ screen_shake(intensity, duration_ms)` |
| `~ screen_flash(color, duration_ms)` |

## Framework result variables (auto-declared VARs)

Written by the engine at runtime; read them freely (`{last_media_filename}`).
Redeclaring one with `VAR` is allowed — the auto-injector skips it.

| Variable | Default |
|----------|---------|
| `last_media_path` | `""` |
| `last_media_filename` | `""` |
| `last_media_description` | `""` |
| `last_media_confidence` | `0` |
| `last_media_was_generated` | `false` |
| `last_media_candidates` | `""` |
| `last_media_reasoning` | `""` |
| `last_media_source` | `"none"` |
| `last_media_score_source` | `"none"` |
| `media_playlist_index` | `0` |
| `media_playlist_count` | `0` |
| `qte_success` | `false` |
| `qte_result` | `""` |
| `qte_attempts_used` | `0` |
| `qte_presses` | `0` |
| `last_score_change` | `0` |
| `total_score` | `0` |

## Story metadata variables (`_` VARs you declare)

Declare these at the top of the story; the launcher and the engine read them once at
load. Every other leading-underscore VAR belongs to the framework (lint warns).

| Variable | Value | Meaning |
|----------|-------|---------|
| `_title` | quoted string | Story title (launcher) |
| `_description` | quoted string | One-paragraph description (launcher) |
| `_author` | quoted string | Author credit |
| `_version` | quoted string | The story's own release number |
| `_agentic_ink_schema` | quoted string | Agentic Ink schema the story targets (the one hard compatibility gate) |
| `_tags` | quoted comma list | Launcher tags |
| `_estimated_minutes` | number | Estimated play time in minutes |
| `_compatible_characters` | quoted comma list | Suggested character ids |
| `_content_warnings` | quoted comma list | Content warnings shown before play |
| `_direction` | quoted string | Story-wide standing direction for every character |
| `_secret_cast` | `true` / `false` | Hide the whole cast behind the launcher spoiler gate |
| `_llm_url` | quoted string | Recommended chat-model download (bare host/path; https:// is re-attached) |
| `_llm_sha256` | quoted string | SHA-256 of the recommended model file |
| `_memory_scope` | quoted string | Story-wide recall scope (open, horizon, story, story_open, none); # memory_scope: overrides per scene |
| `_memory_outcome` | quoted string | Where session outcomes are recorded (both, story_only, character_only, off) |

## Appendix: reserved names — do not use

These names are frozen for future engine features. The engine warns on the tags/variables and refuses the EXTERNALs/keyword. No descriptions here by design.

- **Reserved tags:** `# media_generate:`, `# scene:`, `# screen_effect:`, `# music:`, `# media_zone:`, `# voice:`, `# ambient:`, `# audio_effect:`, `# haptic:`, `# checkpoint_protected:`, `# generate:`, `# video:`, `# animate:`, `# audio:`, `# game:`, `# module:`, `# activity:`
- **Reserved tag namespaces:** `# wheel_*`, `# theme_*`, `# audio_*`, `# game_*`, `# media_*`, `# video_*`, `# generate_*`
- **Reserved enum values:** `# timer_urgency: accelerate`
- **Reserved EXTERNAL functions:** `audio_music`, `audio_sfx`, `audio_fade_out`, `audio_stop`, `audio_crossfade`, `audio_effect`, `audio_clear_effect`, `wait_for_input`, `haptic`, `region`, `region_pos`, `input_speech`, `media_generate`, `media_generate_cancel`, `screen_fade`, `screen_fade_in`, `dialogue_wheel`; prefixes `game_*` (error). Your own Ink functions, knots and stitches can't reuse a framework or reserved function name either (error). A function added in a later version never replaces a function, knot or stitch a story already defines.
- **Reserved block names:** a block comment whose first line is a name in capitals and a colon — built: `CHARACTERS`, `STYLES`, `THEMES`, `WHEELS`; any other warns.
- **Framework function families:** `media_*`, `timer_*`, `metronome_*`, `pacing_*`, `qte_*`, `screen_*`, `audio_*`, `hud_*`, `dialogue_*`, `input_*` — future framework functions are only added under these (or `game_*`); an author function/EXTERNAL under one warns.
- **Reserved VAR prefixes:** `last_`, `wheel_`, `qte_`, `media_playlist_`, `_story_stat_`, `_agentic_`, `_player_`, `_` (`_` = every leading-underscore VAR; exempt: the result variables above, `_direction_<slot>`, and `_title`, `_description`, `_author`, `_version`, `_agentic_ink_schema`, `_tags`, `_estimated_minutes`, `_compatible_characters`, `_content_warnings`, `_direction`, `_secret_cast`, `_llm_url`, `_llm_sha256`, `_memory_scope`, `_memory_outcome`, `_game_engine`, `_player_name`, `_player_pronouns`, `_player_persona`, `_player_known`, `_player_unknown`)
- **Per-slot VARs:** the framework owns exactly `<slot>`, `<slot>_name`, `<slot>_outfit`, `<slot>_outfit_label`, `<slot>_outfit_folder`, `<slot>_outfit_index`, `<slot>_outfit_count`, `<slot>_outfit_at_start`, `<slot>_outfit_at_end`, `<slot>_outfit_has_transition`, `<slot>_request_outcome`, `<slot>_request_outfit`, `<slot>_request_label`, `<slot>_request_reason`, `<slot>_request_desc`, `<slot>_standing`, `<slot>_willing`, `<slot>_familiar`, `<slot>_memory_count` and never adds another `<slot>_*` VAR — any other `<slot>_<name>` is yours. Future per-slot framework VARs use `_<name>_<slot>`.
- **Author-private tags:** `# x_*` — never a framework tag, never warned about, ignored at runtime.
- **Reserved identifiers:** `DICE`, `DECK`, `CARD`, `BOARD`, `GAME`, `DISPLAY`, `TURN`, `MODULE`, `ACTIVITY`
- **Reserved keywords:** `PERSIST` (line-leading; not supported — always an error)

