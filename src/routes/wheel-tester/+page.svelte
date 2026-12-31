<script lang="ts">
  /**
   * Dev-only word-wheel tester (UI buildout P5b/P5d).
   *
   * Exercises WordWheel.svelte with canned segments and REAL input devices,
   * no Tauri backend needed: run `pnpm exec vite dev --host` and open
   * http://<mac-ip>:1420/wheel-tester from a phone (touch) or any browser
   * with a gamepad paired (controller). (Console errors from Tauri bridge
   * calls in the root layout are expected and harmless in a plain browser.)
   *
   * GOTCHA — pick the RIGHT <mac-ip>. This Mac is on Ethernet *and* Wi-Fi at
   * once, so it has several LAN addresses, and a phone can only reach the one
   * on its own subnet — the Wi-Fi one. `ipconfig getifaddr en0` (the usual
   * recipe) returns the ETHERNET address, which a phone cannot route to; Vite's
   * own `--host` banner lists every interface without saying which is which.
   * Get the Wi-Fi address specifically:
   *
   *     ipconfig getifaddr $(networksetup -listallhardwareports \
   *       | awk '/Wi-Fi/{getline; print $2}')
   *
   * If the page won't load at all, that is the first thing to check — before
   * suspecting the app. (macOS firewall second: it must allow incoming node.)
   *
   * This page is the TUNING HARNESS for the wheel's look. Every draw-geometry
   * field of `WheelGeometry` and every CSS size token has a live control in the
   * panel, so the numbers get dialed in on the actual TV / phone rather than
   * guessed in code — then "Copy values" emits a paste-ready block for
   * DEFAULT_WHEEL_GEOMETRY (wheel.ts) and :root (overlay-system.css).
   *
   * What to verify:
   *  - Mouse: hover expands the collapsed wheel; segment hover highlights and
   *    shows the full text in the hub; click selects (logged).
   *  - Keys 1–8: select segments clockwise from the top (numbers drawn in the
   *    segments); typing digits into the text field must NOT select.
   *  - Controller: pushing the left stick out of the dead zone expands the
   *    wheel + aims (highlight follows; the hub dot mirrors the stick),
   *    releasing the stick back to center collapses it, A confirms, B
   *    dismisses (wheel stays closed until the stick re-centers).
   *  - Touch: long-press (~0.5s) anywhere on the surface → wheel appears
   *    under the finger; drag aims (center dead zone = no aim); release on a
   *    segment selects; release in the dead zone dismisses. Long-press in each
   *    CORNER — the wheel must stay fully on-screen (clamped) and the
   *    highlighted wedge must match the direction from the VISIBLE center.
   *  - Kind colors: the choice segment renders gold, the HUD segment steel
   *    blue, say segments neutral; the pending (hint) segment is dimmed,
   *    dashed, and NOT selectable.
   *  - Text: with "long text" on, labels wrap to ≤ maxLines and shrink through
   *    the tier ladder; the hub always carries the untruncated line.
   *  - Layering: the open wheel sits above the scrim; the scrim swallows
   *    clicks when "scrim blocks" is on.
   */
  import { untrack } from "svelte";
  import WordWheel from "$lib/components/WordWheel.svelte";
  import { gamepadBridgeActive } from "$lib/gamepadBridge";
  import { connectedPadIds } from "$lib/input/controllerInput";
  import { gestures, type GesturePoint } from "$lib/gestures";
  import { setInputOverride, type InputMethod } from "$lib/stores/inputModality";
  import {
    DEFAULT_IDLE_COLLAPSE_MS,
    DEFAULT_WHEEL_GEOMETRY,
    beginWheelDrag,
    segmentGeometry,
    wheelDragHighlight,
    type WheelDrag,
    type WheelGeometry,
    type WheelPosition,
    type WheelSegment,
  } from "$lib/wheel";

  const ALL_SEGMENTS: WheelSegment[] = [
    { position: "right", kind: "choice", text: "Get in the car", source: "choice", choiceIndex: 0 },
    { position: "left", kind: "choice", text: "Walk away", source: "choice", choiceIndex: 1 },
    { position: "up", kind: "say", text: "Take your time. I'm listening.", source: "quoted" },
    { position: "down", kind: "say", text: "I'm done talking.", source: "quoted" },
    { position: "up_right", kind: "say", text: "Sounds good to me.", source: "llm", sentiment: "agree" },
    { position: "down_left", kind: "say", text: "Not a chance.", source: "llm", sentiment: "disagree" },
    { position: "up_left", kind: "hud", text: "Look around", source: "hud", hudActionId: "look" },
    { position: "down_right", kind: "say", text: "hedge without committing", source: "hint", pendingFill: true },
  ];

  /** Deliberately over-length lines — the wrap/shrink/ellipsize stress case. */
  const LONG_TEXT = [
    "I have been thinking about this for a very long time and I am still not sure",
    "Walk away before either of us says something we can't take back",
    "Take your time. I'm listening, and I'm not going anywhere tonight.",
    "I'm done talking about this, and I mean it this time around",
    "That sounds good to me, honestly, more than you probably realize",
    "Not a chance in the world, not now and not after everything",
    "Look around the room for anything that seems out of place",
    "hedge without committing to either side of this argument",
  ];

  // ── Tunables ──────────────────────────────────────────────────────────────

  let segmentCount = $state(8);
  let longText = $state(false);
  let forceOpen = $state(false);
  // OFF by default so the wheel opens showing the THREE kind colors it always
  // has (say / choice / HUD). Sentiment tint is an author opt-in overlay
  // (`# wheel_color_code:`) that adds agree-green / disagree-red / neutral-blue
  // on say segments only — five fills at once, which reads as "why so many
  // colors?" when it's really two systems stacked. Tick it to check that layer.
  let colorCode = $state(false);
  let showAxes = $state(true);
  let scrimBlocks = $state(true);
  let idleCollapseMs = $state(DEFAULT_IDLE_COLLAPSE_MS);
  let inputOverride = $state<InputMethod | "auto">("auto");

  /** Seed sliders from what overlay-system.css ACTUALLY resolves to on this
   *  device, not a hardcoded copy — several tokens have responsive overrides
   *  (e.g. --wheel-collapsed-scale is 0.3 under `pointer: coarse`), and a
   *  hardcoded default would silently retune the wheel the moment the page
   *  loaded and mis-report the shipped value. */
  function readToken(name: string, fallback: number): number {
    if (typeof document === "undefined") return fallback;
    const v = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(name)
    );
    return Number.isFinite(v) ? v : fallback;
  }

  // CSS tokens (written onto <html>; blank/0 removes the override).
  let wheelScale = $state(1);
  let wheelSizePx = $state(0); // 0 = responsive
  let labelScale = $state(1);
  let collapsedScale = $state(readToken("--wheel-collapsed-scale", 0.2));
  let scrimAlpha = $state(readToken("--wheel-scrim-alpha", 0.45));
  let scrimBlur = $state(readToken("--wheel-scrim-blur", 3));

  // Draw geometry (WheelGeometry) — the shipped, hardware-tuned defaults.
  let geom = $state<WheelGeometry>({ ...DEFAULT_WHEEL_GEOMETRY });
  let charAspectSeeded = false;

  const GEOM_FIELDS: Array<{ key: keyof WheelGeometry; min: number; max: number; step: number }> = [
    { key: "outerR", min: 60, max: 100, step: 1 },
    { key: "innerR", min: 10, max: 70, step: 1 },
    { key: "gapDeg", min: 0, max: 10, step: 0.5 },
    { key: "padding", min: 0, max: 12, step: 0.5 },
    { key: "labelRadiusBias", min: 0, max: 0.6, step: 0.01 },
    { key: "baseFontSize", min: 5, max: 20, step: 0.25 },
    { key: "minFontSize", min: 4, max: 14, step: 0.25 },
    { key: "maxLines", min: 1, max: 5, step: 1 },
    { key: "charAspect", min: 0.35, max: 0.8, step: 0.01 },
    { key: "lineHeightFactor", min: 1, max: 1.6, step: 0.01 },
    { key: "diagonalShrink", min: 0, max: 0.6, step: 0.01 },
    { key: "numberRadiusOffset", min: 4, max: 24, step: 0.5 },
    { key: "wideWedgeBoost", min: 1, max: 2.5, step: 0.05 },
  ];

  const segments = $derived(
    ALL_SEGMENTS.slice(0, segmentCount).map((s, i) =>
      longText ? { ...s, text: LONG_TEXT[i] } : s
    )
  );
  const arcs = $derived(segmentGeometry(segments.map((s) => s.position)));

  // Live CSS-token application. Every value is a `--user-*`/`--wheel-*` custom
  // property, the exact same channel Settings uses — so what you tune here is
  // what ships.
  $effect(() => {
    const r = document.documentElement.style;
    r.setProperty("--user-wheel-scale", String(wheelScale));
    r.setProperty("--user-wheel-label-scale", String(labelScale));
    r.setProperty("--user-wheel-scrim-alpha", String(scrimAlpha));
    r.setProperty("--wheel-collapsed-scale", String(collapsedScale));
    r.setProperty("--wheel-scrim-blur", `${scrimBlur}px`);
    if (wheelSizePx > 0) r.setProperty("--user-wheel-size", `${wheelSizePx}px`);
    else r.removeProperty("--user-wheel-size");
    return () => {
      for (const p of [
        "--user-wheel-scale",
        "--user-wheel-label-scale",
        "--user-wheel-scrim-alpha",
        "--user-wheel-size",
        "--wheel-collapsed-scale",
        "--wheel-scrim-blur",
      ]) {
        r.removeProperty(p);
      }
    };
  });

  $effect(() => {
    setInputOverride(inputOverride === "auto" ? null : inputOverride);
    return () => setInputOverride(null);
  });

  // ── Live readout: what the tokens actually resolve to on THIS screen ──────

  let viewport = $state({ w: 0, h: 0 });
  let renderedPx = $state(0);
  /** Start collapsed on a phone — the panel is a bottom sheet there and would
   *  otherwise bury the very thing being tuned. */
  let panelOpen = $state(true);
  let origin = $state("");
  /** Drops the "long-press to summon" coaching once the gesture has landed. */
  let sawLongPress = $state(false);

  $effect(() => {
    const onResize = () => (viewport = { w: window.innerWidth, h: window.innerHeight });
    onResize();
    panelOpen = window.innerWidth > 720;
    origin = window.location.host;
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  const pxPerUnit = $derived(renderedPx / 200);
  const labelPx = $derived(geom.baseFontSize * pxPerUnit);

  /** Rendered into a selectable box so the values are readable even where the
   *  clipboard isn't reachable — which is the NORMAL case here: this page is
   *  served over plain http on a LAN IP, an insecure context, so
   *  `navigator.clipboard` is undefined on the phone that most needs it. */
  let dump = $state("");

  function copyValues(): void {
    const geomLines = GEOM_FIELDS.map((f) => `  ${f.key}: ${geom[f.key]},`).join("\n");
    dump = [
      "// wheel.ts — DEFAULT_WHEEL_GEOMETRY",
      "export const DEFAULT_WHEEL_GEOMETRY: WheelGeometry = {",
      geomLines,
      "};",
      "",
      `export const DEFAULT_IDLE_COLLAPSE_MS = ${idleCollapseMs};`,
      "",
      "/* overlay-system.css — :root */",
      `--wheel-collapsed-scale: ${collapsedScale};`,
      `--wheel-scrim-alpha: ${scrimAlpha};`,
      `--wheel-scrim-blur: ${scrimBlur}px;`,
      "",
      `/* observed: viewport ${viewport.w}x${viewport.h}, wheel ${Math.round(renderedPx)}px,`,
      ` * ${pxPerUnit.toFixed(2)} px/unit, base label ${labelPx.toFixed(1)}px */`,
    ].join("\n");
    console.log(dump);

    // Optional-chain the whole call, not just the property — `clipboard?.write`
    // still evaluates `.then` on undefined and throws.
    const clip = navigator.clipboard;
    if (clip?.writeText) {
      clip.writeText(dump).then(
        () => add("copied to clipboard"),
        () => add("clipboard refused — read the values from the box below")
      );
    } else {
      add("no clipboard on http:// — read the values from the box below");
    }
  }

  function resetGeometry(): void {
    geom = { ...DEFAULT_WHEEL_GEOMETRY };
    idleCollapseMs = DEFAULT_IDLE_COLLAPSE_MS;
    wheelScale = 1;
    wheelSizePx = 0;
    labelScale = 1;
    // Clear the overrides first so the tokens fall back to their responsive
    // values, then read those back — same reason as readToken() above.
    for (const p of ["--wheel-collapsed-scale", "--wheel-scrim-alpha", "--wheel-scrim-blur"]) {
      document.documentElement.style.removeProperty(p);
    }
    collapsedScale = readToken("--wheel-collapsed-scale", 0.2);
    scrimAlpha = readToken("--wheel-scrim-alpha", 0.45);
    scrimBlur = readToken("--wheel-scrim-blur", 3);
    add("geometry reset to shipped defaults");
  }

  interface LogLine {
    t: string;
    msg: string;
  }
  let log = $state<LogLine[]>([]);
  let touchAnchor = $state<{ x: number; y: number } | null>(null);
  let touchHighlight = $state<WheelPosition | null>(null);
  let drag = $state<WheelDrag | null>(null);

  // ── Gamepad diagnostics ───────────────────────────────────────────────────
  // The wheel's controller input needs the STANDARD Gamepad API. Source per
  // platform: in the app on macOS/Linux it's
  // the gilrs native bridge (Rust reads pads at the HID/evdev level and
  // src/lib/gamepadBridge.ts polyfills the API — pads appear as soon as
  // they're connected, no button press needed); on Windows and in plain
  // browsers it's the webview's own implementation (a pad surfaces after
  // its first BUTTON PRESS while the page is focused — why
  // hardwaretester.com always works in Safari/Chrome).
  let gamepadApiAvailable = $state(false);
  let gamepadSource = $state<"bridge" | "native" | "none">("none");
  let connectedPads = $state<string[]>([]);

  function refreshPads(): void {
    connectedPads = connectedPadIds();
  }

  $effect(() => {
    gamepadApiAvailable = typeof navigator !== "undefined" && typeof navigator.getGamepads === "function";
    gamepadSource = !gamepadApiAvailable ? "none" : gamepadBridgeActive() ? "bridge" : "native";
    add(
      gamepadSource === "bridge"
        ? "Gamepad source: native bridge (gilrs) — pads appear as soon as they're connected"
        : gamepadSource === "native"
          ? "Gamepad source: webview native — press any controller button to wake the pad"
          : "Gamepad API: MISSING (in the app see the terminal [Gamepad] log at launch; in a plain browser it should always exist)"
    );
    if (!gamepadApiAvailable) return;
    refreshPads();
    const onConnect = (e: GamepadEvent) => {
      add(`gamepad connected: ${e.gamepad.id}`);
      refreshPads();
    };
    const onDisconnect = (e: GamepadEvent) => {
      add(`gamepad disconnected: ${e.gamepad.id}`);
      refreshPads();
    };
    window.addEventListener("gamepadconnected", onConnect);
    window.addEventListener("gamepaddisconnected", onDisconnect);
    return () => {
      window.removeEventListener("gamepadconnected", onConnect);
      window.removeEventListener("gamepaddisconnected", onDisconnect);
    };
  });

  function stamp(): string {
    const d = new Date();
    return `${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(d.getMilliseconds()).padStart(3, "0")}`;
  }

  /**
   * Append a log line. The read of `log` is UNTRACKED: several callers are
   * `$effect`s, and a tracked read there makes the effect depend on the very
   * state it writes — an infinite re-run loop. That loop is not cosmetic: it
   * re-runs ~3×/second, and starving the frame budget stops
   * `requestAnimationFrame` from polling the gamepad, which freezes the wheel's
   * aiming cursor after its first update.
   */
  function add(msg: string): void {
    untrack(() => {
      log = [{ t: stamp(), msg }, ...log].slice(0, 30);
    });
  }

  /** Big on-surface confirmation of what a release actually picked. The log
   *  scrolls in the corner and is easy to miss mid-gesture — especially on a
   *  phone, where your hand is over the wheel and your eyes are on it. */
  let lastSelection = $state<{ text: string; kind: string; seq: number } | null>(null);
  let selectionTimer: ReturnType<typeof setTimeout> | null = null;

  function onSelect(segment: WheelSegment): void {
    add(`SELECT [${segment.kind}] ${segment.position}: "${segment.text}"`);
    lastSelection = {
      text: segment.text,
      kind: segment.kind,
      // Bumped so {#key} restarts the animation when the same wedge is picked
      // twice in a row.
      seq: (lastSelection?.seq ?? 0) + 1,
    };
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => (lastSelection = null), 2600);
  }

  // Touch long-press-drag. NOT re-implemented here — beginWheelDrag /
  // wheelDragHighlight in wheel.ts are the same functions StoryPlayer calls, so
  // what this page exercises is literally the shipping behaviour (the wheel
  // itself is the real WordWheel.svelte for the same reason).
  function onDragStart(p: GesturePoint): void {
    sawLongPress = true;
    drag = beginWheelDrag(p, renderedPx, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    touchAnchor = drag.anchor;
    touchHighlight = null;
    const moved = Math.round(Math.hypot(drag.anchor.x - p.x, drag.anchor.y - p.y));
    add(`long-press: wheel at finger${moved > 0 ? ` (clamped ${moved}px on-screen)` : ""}`);
  }
  function onDragMove(p: GesturePoint): void {
    if (!drag) return;
    touchHighlight = wheelDragHighlight(drag, p, arcs);
  }
  function onDragEnd(p: GesturePoint | null): void {
    const highlight = touchHighlight;
    touchAnchor = null;
    drag = null;
    touchHighlight = null;
    if (p === null || !highlight) {
      add("drag released in dead zone / cancelled — dismissed");
      return;
    }
    const segment = segments.find((s) => s.position === highlight);
    if (segment) {
      if (segment.pendingFill) {
        add(`release on pending segment "${segment.text}" — correctly NOT selectable`);
      } else {
        onSelect(segment);
      }
    }
  }
</script>

<div
  class="surface"
  use:gestures={{
    onLongPressDragStart: onDragStart,
    onLongPressDragMove: onDragMove,
    onLongPressDragEnd: onDragEnd,
  }}
>
  <header>
    <h1>Word-wheel tester (P5b/P5d)</h1>
    <input type="text" placeholder="type digits here — must not select" />
    <span class="pad-status" class:bad={!gamepadApiAvailable}>
      {#if !gamepadApiAvailable}
        Gamepad API missing
      {:else if connectedPads.length === 0}
        Gamepad {gamepadSource} — no pad{gamepadSource === "native" ? " awake (press a button)" : ""}
      {:else}
        🎮 [{gamepadSource}] {connectedPads.join(", ")}
      {/if}
    </span>
    <span class="hint">In the app: ≡ → Settings → Input → Word Wheel → Save</span>
    <!-- Confirms which address actually reached this page — if you're reading
         this on the phone, THIS is the LAN URL that works. -->
    <span class="hint origin">{origin}</span>
  </header>

  <WordWheel
    {segments}
    axes={{ x: ["Refuse", "Accept"], y: ["Cold", "Warm"] }}
    {showAxes}
    {colorCode}
    {onSelect}
    {touchAnchor}
    externalHighlight={touchHighlight}
    geometry={geom}
    {forceOpen}
    {scrimBlocks}
    {idleCollapseMs}
    onMeasure={(px) => (renderedPx = px)}
    onCharAspect={(ratio) => {
      // Reported, NOT applied — charAspect is a tuned constant, and having the
      // measurement quietly win would make the app lay text out differently
      // from this harness. Surfaced so a font change that invalidates the
      // tuning shows up here instead of as mysterious overflow.
      if (!charAspectSeeded) {
        charAspectSeeded = true;
        const measured = Math.round(ratio * 1000) / 1000;
        add(
          `font measures charAspect ${measured} — tuned value is ${DEFAULT_WHEEL_GEOMETRY.charAspect}` +
            (Math.abs(measured - DEFAULT_WHEEL_GEOMETRY.charAspect) > 0.08
              ? " ⚠️ large gap: re-tune, or the font changed"
              : "")
        );
      }
    }}
  />

  <!-- What the release actually picked, on the surface where you're looking. -->
  {#if lastSelection}
    {#key lastSelection.seq}
      <div class="selection kind-{lastSelection.kind}" aria-live="polite">
        <span class="selection-tag">selected</span>
        <span class="selection-text">{lastSelection.text}</span>
      </div>
    {/key}
  {/if}

  <!-- Touch coaching. Long-press-drag is the ONLY way into the wheel on a
       phone and nothing on screen says so — without this the page reads as a
       wall of sliders with no wheel to test. Retires itself the first time the
       gesture lands. -->
  {#if !sawLongPress && !forceOpen}
    <p class="touch-hint">Long-press anywhere, then drag to aim</p>
  {/if}

  <!-- Thumb-zone quick bar (phone only — desktop has the full panel open).
       The three controls you actually want while poking at the wheel one
       handed, so the editor can stay collapsed. -->
  <div class="quickbar">
    <button class:on={forceOpen} onclick={() => (forceOpen = !forceOpen)}>
      {forceOpen ? "◉ open" : "○ open"}
    </button>
    <button class:on={longText} onclick={() => (longText = !longText)}>Aa long</button>
    <span class="seg">
      <button
        aria-label="fewer segments"
        onclick={() => (segmentCount = Math.max(2, segmentCount - 1))}>−</button
      >
      <output>{segmentCount}</output>
      <button
        aria-label="more segments"
        onclick={() => (segmentCount = Math.min(8, segmentCount + 1))}>+</button
      >
    </span>
  </div>

  <!-- Tuning panel. Above the wheel's open tier so the controls stay reachable
       through the scrim while tuning. -->
  <details class="panel" bind:open={panelOpen}>
    <summary>Tuning</summary>

    <div class="readout">
      {viewport.w}×{viewport.h} · wheel {Math.round(renderedPx)}px ·
      {pxPerUnit.toFixed(2)} px/unit · base label <strong>{labelPx.toFixed(1)}px</strong>
    </div>

    <fieldset>
      <legend>Content</legend>
      <label class="row"
        >segments <input type="range" min="2" max="8" step="1" bind:value={segmentCount} />
        <output>{segmentCount}</output></label
      >
      <label><input type="checkbox" bind:checked={longText} /> long text (wrap stress)</label>
      <label><input type="checkbox" bind:checked={forceOpen} /> force open</label>
      <label><input type="checkbox" bind:checked={showAxes} /> axes</label>
      <label
        ><input type="checkbox" bind:checked={colorCode} /> sentiment tint (adds 3 more fills)</label
      >
    </fieldset>

    <fieldset>
      <legend>Size (CSS tokens)</legend>
      <label class="row"
        >scale <input type="range" min="0.4" max="2" step="0.05" bind:value={wheelScale} />
        <input class="num" type="number" min="0.4" max="2" step="0.05" bind:value={wheelScale} /></label
      >
      <label class="row"
        >absolute px <input type="range" min="0" max="2000" step="10" bind:value={wheelSizePx} />
        <input class="num" type="number" min="0" max="2000" step="10" bind:value={wheelSizePx} /></label
      >
      <label class="row"
        >hub text <input type="range" min="0.7" max="1.6" step="0.02" bind:value={labelScale} />
        <input class="num" type="number" min="0.7" max="1.6" step="0.02" bind:value={labelScale} /></label
      >
      <label class="row"
        >collapsed <input type="range" min="0.1" max="0.6" step="0.01" bind:value={collapsedScale} />
        <input class="num" type="number" min="0.1" max="0.6" step="0.01" bind:value={collapsedScale} /></label
      >
    </fieldset>

    <fieldset>
      <legend>Scrim</legend>
      <label class="row"
        >alpha <input type="range" min="0" max="0.8" step="0.01" bind:value={scrimAlpha} />
        <input class="num" type="number" min="0" max="0.8" step="0.01" bind:value={scrimAlpha} /></label
      >
      <label class="row"
        >blur <input type="range" min="0" max="8" step="0.5" bind:value={scrimBlur} />
        <input class="num" type="number" min="0" max="8" step="0.5" bind:value={scrimBlur} /></label
      >
      <label><input type="checkbox" bind:checked={scrimBlocks} /> blocks clicks</label>
    </fieldset>

    <fieldset>
      <legend>Draw geometry</legend>
      {#each GEOM_FIELDS as f (f.key)}
        <label class="row"
          >{f.key}
          <input type="range" min={f.min} max={f.max} step={f.step} bind:value={geom[f.key]} />
          <input
            class="num"
            type="number"
            min={f.min}
            max={f.max}
            step={f.step}
            bind:value={geom[f.key]}
          /></label
        >
      {/each}
    </fieldset>

    <fieldset>
      <legend>Behaviour</legend>
      <label class="row"
        >idle collapse
        <input type="range" min="1000" max="20000" step="500" bind:value={idleCollapseMs} />
        <input
          class="num"
          type="number"
          min="1000"
          max="20000"
          step="500"
          bind:value={idleCollapseMs}
        /></label
      >
      <label class="row"
        >input method
        <select bind:value={inputOverride}>
          <option value="auto">auto</option>
          <option value="mouse">mouse</option>
          <option value="touch">touch</option>
          <option value="keyboard">keyboard</option>
          <option value="controller">controller</option>
        </select></label
      >
    </fieldset>

    <div class="actions">
      <button onclick={copyValues}>Copy values</button>
      <button onclick={resetGeometry}>Reset</button>
    </div>

    {#if dump}
      <textarea class="dump" readonly rows="6" value={dump}></textarea>
    {/if}
  </details>

  <ol class="log">
    {#each log as line (line.t + line.msg)}
      <li><span class="t">{line.t}</span> {line.msg}</li>
    {/each}
  </ol>
</div>

<style>
  .surface {
    position: fixed;
    inset: 0;
    background: #14161d url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Crect width='40' height='40' fill='%2314161d'/%3E%3Cpath d='M0 39h40M39 0v40' stroke='%231d2029' stroke-width='1'/%3E%3C/svg%3E");
    color: #dfe3ec;
    font-family: system-ui, sans-serif;
    overflow: hidden;
    touch-action: none;
  }

  header {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    gap: 1rem;
    align-items: center;
    padding: 0.6rem 1rem;
    background: rgb(0 0 0 / 0.4);
    /* Above the open wheel so the diagnostics stay readable while tuning. */
    z-index: 200;
    flex-wrap: wrap;
  }

  h1 {
    font-size: 1rem;
    margin: 0;
  }

  header input[type="text"] {
    background: #22252f;
    border: 1px solid #3a3f4e;
    color: inherit;
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
  }

  .pad-status {
    font-size: 0.8rem;
    padding: 0.2rem 0.6rem;
    border-radius: 999px;
    background: rgb(46 94 60 / 0.5);
    border: 1px solid rgb(110 200 140 / 0.4);
  }

  .pad-status.bad {
    background: rgb(105 40 40 / 0.55);
    border-color: rgb(220 120 120 / 0.45);
  }

  .hint {
    font-size: 0.75rem;
    color: #8b93a7;
  }

  /* Tuning panel — above the wheel's open tier (--z-wheel-open: 63) and its
     scrim, so the sliders keep working with the wheel pinned open. */
  .panel {
    position: absolute;
    top: 3.4rem;
    right: 0.75rem;
    z-index: 200;
    width: min(19rem, 46vw);
    max-height: 62vh;
    overflow-y: auto;
    padding: 0.5rem 0.75rem 0.75rem;
    background: rgb(10 12 18 / 0.92);
    border: 1px solid #2c3040;
    border-radius: 8px;
    font-size: 0.75rem;
    touch-action: auto;
  }

  summary {
    cursor: pointer;
    font-weight: 600;
    padding: 0.2rem 0;
  }

  .readout {
    margin: 0.35rem 0 0.5rem;
    padding: 0.35rem 0.5rem;
    background: #1b1e27;
    border-radius: 4px;
    color: #9aa3b8;
    font-variant-numeric: tabular-nums;
  }

  .readout strong {
    color: #dfe3ec;
  }

  fieldset {
    border: 1px solid #2c3040;
    border-radius: 6px;
    margin: 0 0 0.5rem;
    padding: 0.4rem 0.5rem 0.5rem;
  }

  legend {
    padding: 0 0.3rem;
    color: #8b93a7;
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .panel label {
    display: block;
    margin: 0.2rem 0;
  }

  .panel label.row {
    display: grid;
    grid-template-columns: 7.5rem 1fr 3.2rem;
    gap: 0.4rem;
    align-items: center;
  }

  /* Desktop keeps the full panel; the quick bar is phone-only chrome. */
  .quickbar {
    display: none;
  }

  /* Selection confirmation. Bottom-centre: clear of the left-anchored wheel,
     the top-right panel and the bottom-right log. Left border carries the
     segment KIND, matching the wheel's own accent vocabulary. */
  .selection {
    position: absolute;
    left: 50%;
    bottom: 1.25rem;
    transform: translateX(-50%);
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    max-width: min(40rem, 55vw);
    padding: 0.55rem 1rem;
    background: rgb(8 10 15 / 0.92);
    border: 1px solid #3a3f4e;
    border-left: 4px solid #6b7590;
    border-radius: 8px;
    z-index: 210;
    pointer-events: none;
    animation: selection-in 2.6s ease forwards;
  }

  .selection.kind-choice {
    border-left-color: #8a6d1f;
  }
  .selection.kind-hud {
    border-left-color: #2f5d7a;
  }

  .selection-tag {
    flex: none;
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #8b93a7;
  }

  .selection-text {
    font-size: 1.05rem;
    color: #f2f5fb;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @keyframes selection-in {
    0% {
      opacity: 0;
      transform: translateX(-50%) translateY(0.5rem);
    }
    8%,
    80% {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
    100% {
      opacity: 0;
      transform: translateX(-50%) translateY(0);
    }
  }

  .touch-hint {
    position: absolute;
    left: 50%;
    bottom: 22%;
    transform: translateX(-50%);
    margin: 0;
    padding: 0.5rem 0.9rem;
    background: rgb(0 0 0 / 0.6);
    border-radius: 999px;
    color: #b9c1d4;
    font-size: 0.8rem;
    white-space: nowrap;
    pointer-events: none;
    z-index: 150;
  }

  .dump {
    width: 100%;
    margin-top: 0.5rem;
    background: #14161d;
    border: 1px solid #3a3f4e;
    border-radius: 4px;
    color: #9aa3b8;
    font-family: ui-monospace, monospace;
    font-size: 0.65rem;
    resize: vertical;
  }

  .panel output {
    text-align: right;
    color: #9aa3b8;
    font-variant-numeric: tabular-nums;
  }

  /* Every row is slider AND number box: the slider to sweep a range and feel
     where it breaks, the number to type an exact value (and to read one back
     for "Copy values"). */
  .panel input.num {
    width: 100%;
    padding: 0.15rem 0.2rem;
    font-variant-numeric: tabular-nums;
  }

  .panel input[type="range"] {
    width: 100%;
    min-width: 0;
  }

  .panel input[type="number"],
  .panel select {
    background: #22252f;
    border: 1px solid #3a3f4e;
    color: inherit;
    border-radius: 4px;
    padding: 0.15rem 0.3rem;
    width: 100%;
  }

  .actions {
    display: flex;
    gap: 0.5rem;
  }

  .actions button {
    flex: 1;
    padding: 0.35rem 0.5rem;
    background: #2a2f3d;
    border: 1px solid #3a3f4e;
    border-radius: 4px;
    color: inherit;
    cursor: pointer;
    font: inherit;
  }

  .actions button:hover {
    background: #343a4b;
  }

  /* Bottom-right: the wheel now owns the left half of the screen when open. */
  .log {
    position: absolute;
    right: 0.75rem;
    bottom: 0.75rem;
    width: min(46ch, 42vw);
    max-height: 30vh;
    overflow: hidden;
    margin: 0;
    padding: 0.5rem 0.75rem;
    list-style: none;
    background: rgb(0 0 0 / 0.55);
    border-radius: 8px;
    font-size: 0.8rem;
    line-height: 1.45;
    z-index: 200;
    pointer-events: none;
  }

  .t {
    color: #8b93a7;
    font-variant-numeric: tabular-nums;
    margin-right: 0.4em;
  }

  /* ── Phone (the device this page exists to test on) ────────────────────── */
  /* A 19rem/46vw side panel is ~179px on a 390px phone, which is narrower than
     the .row grid's own fixed columns — the sliders collapse to nothing. So on
     narrow screens the panel becomes a full-width bottom SHEET (thumb-reachable,
     real slider width), rows stack label-over-control, and the log gets out of
     its way. Closed by default so it never buries the wheel. */
  @media (max-width: 720px) {
    header {
      gap: 0.4rem;
      padding: 0.4rem 0.6rem;
      font-size: 0.8rem;
    }

    h1 {
      font-size: 0.85rem;
      width: 100%;
    }

    header input[type="text"] {
      flex: 1;
      min-width: 8rem;
    }

    .hint {
      display: none;
    }

    .panel {
      top: auto;
      right: 0.5rem;
      left: 0.5rem;
      bottom: 0.5rem;
      width: auto;
      max-height: 58vh;
    }

    /* Bigger summary = a real tap target for opening the sheet one-handed. */
    summary {
      padding: 0.5rem 0;
      font-size: 0.9rem;
    }

    /* Label text is a bare text node — an ANONYMOUS grid item, which no
       selector can reach. So place only the real elements: controls span a
       second row, and the text + output auto-place into row 1. */
    .panel label.row {
      grid-template-columns: 1fr 3.2rem;
      gap: 0.15rem 0.4rem;
    }

    .panel label.row > input,
    .panel label.row > select {
      grid-column: 1 / -1;
      grid-row: 2;
    }

    /* Fat enough to grab with a thumb. */
    .panel input[type="range"] {
      height: 1.75rem;
    }

    /* Tucked under the header and short — the middle of the screen has to stay
       clear for long-pressing. Already pointer-events:none, so it never eats
       the gesture even where it overlaps. */
    .log {
      left: 0.5rem;
      right: 0.5rem;
      bottom: auto;
      top: 3rem;
      width: auto;
      max-height: 4.5rem;
      font-size: 0.68rem;
      line-height: 1.3;
      padding: 0.3rem 0.5rem;
      opacity: 0.75;
    }

    /* Clear of the quick bar and the collapsed panel sheet. */
    .selection {
      bottom: 7.5rem;
      max-width: calc(100vw - 1.5rem);
    }

    .selection-text {
      font-size: 0.95rem;
    }

    .quickbar {
      position: absolute;
      left: 0.5rem;
      right: 0.5rem;
      bottom: 3.4rem; /* clears the collapsed panel sheet */
      display: flex;
      gap: 0.4rem;
      align-items: stretch;
      z-index: 200;
    }

    .quickbar button {
      flex: 1;
      min-height: 44px; /* touch target floor, overlay-system.css §2 */
      padding: 0 0.5rem;
      background: rgb(10 12 18 / 0.92);
      border: 1px solid #3a3f4e;
      border-radius: 8px;
      color: #dfe3ec;
      font: inherit;
      font-size: 0.8rem;
    }

    .quickbar button.on {
      background: #2f5d7a;
      border-color: #4d86ac;
    }

    .quickbar .seg {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      flex: 1.2;
    }

    .quickbar .seg output {
      min-width: 1.5rem;
      text-align: center;
      font-variant-numeric: tabular-nums;
    }
  }
</style>
