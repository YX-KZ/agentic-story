<script lang="ts">
  /**
   * Word wheel — radial response picker.
   *
   * Pure presentation + local interaction. Segment CONTENT and selection
   * side effects live in StoryPlayer (assembly via wheel.ts, dispatch via
   * onSelect); this component renders the proportional pie and turns mouse /
   * keys 1–8 / gamepad stick / externally-driven touch drags into onSelect
   * calls.
   *
   * Interaction sources:
   *  - Mouse: hover expands, segment click confirms.
   *  - Keyboard: digits 1–8 pick segments clockwise from the top (numbers are
   *    drawn in the segments; guarded against typing in inputs).
   *  - Gamepad (wheel-scoped controller support): the wheel opens while the
   *    left stick leaves the dead zone; the stick aims (a cursor rides the ring
   *    at the live stick vector), A confirms, B dismisses (stays closed until
   *    the stick re-centers — same after any confirm, so a held stick never
   *    re-pops the wheel). Re-centering does NOT collapse it: the idle timer
   *    takes over, so you can release the stick to read the hub preview.
   *    Polled via rAF only while this component is mounted.
   *  - Touch long-press-drag: StoryPlayer feeds `touchAnchor` (wheel moves to
   *    the finger) + `externalHighlight` (aim) through the P4 gesture layer;
   *    release-confirm happens in StoryPlayer, not here.
   *
   * Kind-based coloring is ALWAYS ON (scene-moving choice/HUD segments get
   * distinct accents — an affordance, not a style); it renders as a colored
   * EDGE + faint tint so the full accent fill can mean exactly one thing:
   * the segment currently under the cursor. Author `color_code` sentiment
   * tinting layers under it on say segments only.
   *
   * Layering: the wheel spans TWO z tiers. Collapsed it sits at
   * --z-wheel, below the HUD; OPEN it jumps to --z-wheel-open, above the HUD
   * bar and toasts that used to paint over it, with a click-swallowing scrim
   * behind it. It stays below --z-corner so the hamburger menu and timers are
   * always reachable. `onOpenChange` lets StoryPlayer mirror that state onto
   * .story-player, which is what fades the HUD tier out.
   *
   * Sizing: every dimension below is in SVG user units against a
   * FIXED viewBox of 200, so the container size alone scales the type — see
   * --wheel-size in overlay-system.css. Geometry defaults live in wheel.ts
   * (`DEFAULT_WHEEL_GEOMETRY`) so the layout maths is unit-testable and
   * /wheel-tester can drive every value live.
   */
  import { hapticTick } from "$lib/haptics";
  import { claimController, type PadFrame } from "$lib/input/controllerInput";
  import {
    DEFAULT_IDLE_COLLAPSE_MS,
    DEFAULT_WHEEL_GEOMETRY,
    layoutSegmentLabel,
    segmentGeometry,
    stickAngleDeg,
    stickMagnitude,
    hitTestWheel,
    type WheelAxis,
    type WheelGeometry,
    type WheelPosition,
    type WheelSegment,
    type WheelSegmentArc,
  } from "$lib/wheel";

  interface Props {
    segments: WheelSegment[];
    axes: { x?: WheelAxis; y?: WheelAxis };
    showAxes?: boolean;
    colorCode?: boolean;
    /** Blocks confirms while the engine is mid-walk (mirrors choice buttons). */
    disabled?: boolean;
    onSelect: (segment: WheelSegment) => void;
    /** Player-relative touch point — moves the wheel under the finger and
     *  forces it open (mobile long-press). StoryPlayer clamps it
     *  so the wheel never hangs off-screen. */
    touchAnchor?: { x: number; y: number } | null;
    /** Touch-drag aim from StoryPlayer (null = finger in the dead zone). */
    externalHighlight?: WheelPosition | null;
    /** Draw-geometry overrides; merged over DEFAULT_WHEEL_GEOMETRY. Used by
     *  /wheel-tester to dial the numbers in on real hardware. */
    geometry?: Partial<WheelGeometry>;
    /** Mirrors open/closed out to the parent (drives the HUD-tier fade). */
    onOpenChange?: (open: boolean) => void;
    /** Rendered edge length in CSS px — the touch dead zone scales off it. */
    onMeasure?: (sizePx: number) => void;
    /** The live font's measured glyph advance ratio. Diagnostic — it does NOT
     *  override the tuned `charAspect`; /wheel-tester reports the two side by
     *  side so a font change that invalidates the tuning is visible. */
    onCharAspect?: (ratio: number) => void;
    idleCollapseMs?: number;
    /** Whether the open-state scrim swallows clicks. */
    scrimBlocks?: boolean;
    /** Tester escape hatch: pin the wheel open while tuning. */
    forceOpen?: boolean;
  }

  let {
    segments,
    axes,
    showAxes = false,
    colorCode = false,
    disabled = false,
    onSelect,
    touchAnchor = null,
    externalHighlight = null,
    geometry,
    onOpenChange,
    onMeasure,
    onCharAspect,
    idleCollapseMs = DEFAULT_IDLE_COLLAPSE_MS,
    scrimBlocks = true,
    forceOpen = false,
  }: Props = $props();

  // ── Geometry ──────────────────────────────────────────────────────────────

  const geom = $derived<WheelGeometry>({ ...DEFAULT_WHEEL_GEOMETRY, ...geometry });

  const arcs = $derived(segmentGeometry(segments.map((s) => s.position)));
  const arcByPosition = $derived(new Map(arcs.map((a) => [a.position, a])));

  /** Segments in clockwise-from-top order — the keys 1–8 mapping and the
   *  drawn numbers both use this order. */
  const clockwise = $derived(
    [...segments].sort((a, b) => {
      const ka = (90 - (arcByPosition.get(a.position)?.centerDeg ?? 0) + 360) % 360;
      const kb = (90 - (arcByPosition.get(b.position)?.centerDeg ?? 0) + 360) % 360;
      return ka - kb;
    })
  );

  function polar(angleDeg: number, r: number): [number, number] {
    const rad = (angleDeg * Math.PI) / 180;
    // Math convention is y-up; SVG is y-down.
    return [r * Math.cos(rad), -r * Math.sin(rad)];
  }

  function sectorPath(arc: WheelSegmentArc): string {
    const extent = Math.max(8, arc.extentDeg - geom.gapDeg);
    const a0 = arc.centerDeg - extent / 2;
    const a1 = arc.centerDeg + extent / 2;
    const [x0o, y0o] = polar(a0, geom.outerR);
    const [x1o, y1o] = polar(a1, geom.outerR);
    const [x0i, y0i] = polar(a0, geom.innerR);
    const [x1i, y1i] = polar(a1, geom.innerR);
    const large = extent > 180 ? 1 : 0;
    return [
      `M ${x0o.toFixed(2)} ${y0o.toFixed(2)}`,
      `A ${geom.outerR} ${geom.outerR} 0 ${large} 0 ${x1o.toFixed(2)} ${y1o.toFixed(2)}`,
      `L ${x1i.toFixed(2)} ${y1i.toFixed(2)}`,
      `A ${geom.innerR} ${geom.innerR} 0 ${large} 1 ${x0i.toFixed(2)} ${y0i.toFixed(2)}`,
      "Z",
    ].join(" ");
  }

  function numberPoint(arc: WheelSegmentArc): [number, number] {
    return polar(arc.centerDeg, geom.innerR + geom.numberRadiusOffset);
  }

  /** Wrapped label layout per position — replaces the old 16-char truncation.
   *  Pure and resolution-independent (wheel.ts); the hub preview carries
   *  anything that still didn't fit. */
  const labels = $derived(
    new Map(
      segments.map((s) => {
        const arc = arcByPosition.get(s.position);
        return [
          s.position,
          arc
            ? layoutSegmentLabel(s.pendingFill && !s.text ? "generating…" : s.text, arc, geom)
            : null,
        ] as const;
      })
    )
  );

  // ── Interaction state ─────────────────────────────────────────────────────

  let expanded = $state(false);
  let hovered = $state<WheelPosition | null>(null);
  let padHighlight = $state<WheelPosition | null>(null);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let rootEl = $state<HTMLDivElement | null>(null);
  let measureEl = $state<SVGTextElement | null>(null);

  /** Touch press-and-hold aim (see the pointer handlers below). */
  let pressHighlight = $state<WheelPosition | null>(null);

  const activeHighlight = $derived(
    externalHighlight ?? pressHighlight ?? padHighlight ?? hovered
  );
  const isOpen = $derived(expanded || touchAnchor !== null || forceOpen);
  const highlightedSegment = $derived(
    segments.find((s) => s.position === activeHighlight) ?? null
  );

  function poke(): void {
    expanded = true;
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      // A finger still down — long-press anchor or an in-progress press — is
      // the OPPOSITE of idle: it's someone reading the hub, or moving around
      // the ring. Touch never idles out on its own; it closes when you let go
      // (on a wedge picks it, on blank space dismisses), so this timer only
      // ever ends up governing mouse and controller.
      if (touchAnchor === null && !pressing) {
        expanded = false;
        hovered = null;
        padHighlight = null;
      }
    }, idleCollapseMs);
  }

  function dismiss(): void {
    expanded = false;
    hovered = null;
    padHighlight = null;
    pressHighlight = null;
  }

  // ── Touch: press to preview, orbit to change, release to confirm ──────────
  //
  // A tap that fires immediately is wrong here — segment labels wrap but can
  // still ellipsize, so a single tap could commit the player to a line they
  // never got to read. Instead a press LIGHTS the segment (the hub shows its
  // full text), sliding around the ring moves the highlight, sliding into the
  // hub cancels, and lifting confirms. That's the same hold-preview-release
  // shape as the long-press summon, so touch has exactly one grammar.
  //
  // Mouse keeps single-click: a cursor can hover to preview already, and a
  // pointer that precise doesn't need the safety.

  /** True while a non-mouse pointer is down on the wheel. */
  let pressing = false;
  /** The press that OPENED a collapsed wheel must not also select — the first
   *  touch just summons it. Aiming still works if that press turns into a drag. */
  let pressOpened = false;
  /** Swallows the synthetic click that follows a handled touch release. */
  let swallowClick = false;

  /** Hit-test a client point against the wheel as DRAWN (the rect is already
   *  transform-scaled, so this works collapsed or open). Null outside the RING
   *  in either direction: the hub and the blank space past the rim are both
   *  "no selection". */
  function hitFromClient(clientX: number, clientY: number): WheelPosition | null {
    const el = rootEl;
    if (!el) return null;
    const box = el.getBoundingClientRect();
    if (box.width === 0) return null;
    const dx = clientX - (box.left + box.width / 2);
    const dy = clientY - (box.top + box.height / 2);
    const r = Math.hypot(dx, dy);
    const scale = box.width / 200;
    if (r < geom.innerR * scale || r > geom.outerR * scale) return null;
    return hitTestWheel(stickAngleDeg(dx, dy), 1, arcs, 0);
  }

  function onPointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse") return;
    swallowClick = false;
    const wasOpen = isOpen;
    pressing = true;
    pressOpened = !wasOpen;
    poke();
    // Only aim from the press point when the wheel was ALREADY open. Pressing a
    // collapsed wheel should summon it, not pick whatever wedge happened to be
    // under the finger.
    pressHighlight = wasOpen ? hitFromClient(e.clientX, e.clientY) : null;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e: PointerEvent): void {
    if (!pressing) return;
    const next = hitFromClient(e.clientX, e.clientY);
    // Tick on every CHANGE, including onto/off nothing, so the ring feels
    // detented and leaving it is felt rather than only seen.
    if (next !== pressHighlight) hapticTick();
    pressHighlight = next;
  }

  function onPointerUp(): void {
    if (!pressing) return;
    pressing = false;
    pressOpened = false;
    swallowClick = true;
    const target = pressHighlight;
    pressHighlight = null;
    if (target) {
      confirm(segments.find((s) => s.position === target) ?? null);
    } else {
      // Lifting with nothing selected — hub or the blank space past the rim —
      // dismisses IMMEDIATELY. It's the deliberate "never mind", so it must not
      // sit there waiting on a timer. This includes the press that summoned a
      // collapsed wheel: on touch the wheel exists between press and release,
      // and there is no lingering open-but-untouched state.
      dismiss();
    }
  }

  function onPointerCancel(): void {
    // A cancelled touch (incoming call, notification, palm) selected nothing —
    // same outcome as lifting on blank space, and it must not strand the wheel
    // open with no finger down and no timer pending.
    pressing = false;
    pressOpened = false;
    pressHighlight = null;
    dismiss();
  }

  function confirm(segment: WheelSegment | null): void {
    if (!segment || disabled || segment.pendingFill) return;
    onSelect(segment);
    expanded = false;
    hovered = null;
    padHighlight = null;
  }

  // ── Keyboard: digits 1–8, clockwise from top ─────────────────────────────

  function isTypingTarget(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    return (
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable
    );
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    const n = parseInt(e.key, 10);
    if (isNaN(n) || n < 1 || n > clockwise.length) return;
    e.preventDefault();
    e.stopPropagation();
    poke();
    confirm(clockwise[n - 1]);
  }

  // ── Gamepad: stick out of the dead zone opens + aims, re-centering hands
  //    over to the idle timer, A confirms, B dismisses ──────────────────────

  const PAD_DEAD_ZONE = 0.35;

  let padWasAiming = false;
  /** After a confirm or B-dismiss, stay closed until the stick re-centers —
   *  otherwise a still-deflected stick re-pops the wheel the next frame. */
  let padSuppressed = false;
  /** Raw left-stick vector (W3C axes: +x right, +y down — same as SVG).
   *  Drives the hub cursor dot; null when no pad is connected. */
  let padStick = $state<{ x: number; y: number } | null>(null);

  /**
   * One frame from the virtual controller ($lib/input/controllerInput). The
   * wheel is a RAW claim scoped to itself: it gets the stick every frame and
   * ACTION/CANCEL edges once armed (a stick already deflected as the wheel
   * mounts is aim, not a leaked press), and it stands down by the claim
   * rules whenever a modal opens over it. No poll of its own.
   */
  function onPadFrame(frame: PadFrame): void {
    const { lx: x, ly: y } = frame.axes;
    const mag = stickMagnitude(x, y);
    if (!padStick || padStick.x !== x || padStick.y !== y) {
      padStick = { x, y };
    }
    if (mag >= PAD_DEAD_ZONE && !padSuppressed) {
      padWasAiming = true;
      poke();
      padHighlight = hitTestWheel(stickAngleDeg(x, y), mag, arcs, PAD_DEAD_ZONE);
    } else {
      if (mag < PAD_DEAD_ZONE) padSuppressed = false;
      if (padWasAiming) {
        // Stick released back into the dead zone. The wheel STAYS OPEN with
        // its highlight intact and the idle timer takes over from here —
        // releasing the stick is how you stop pushing in order to READ the
        // hub preview, and collapsing on re-center (the pre-hub behaviour)
        // snatched the text away at exactly that moment. A still confirms the
        // segment you last aimed at; the idle collapse clears it, so the
        // window where a stray A can fire is bounded by idleCollapseMs.
        padWasAiming = false;
        poke();
      }
    }
    if (frame.pressed.has("ACTION") && padHighlight) {
      confirm(segments.find((s) => s.position === padHighlight) ?? null);
      padWasAiming = false;
      padSuppressed = true;
    }
    if (frame.pressed.has("CANCEL")) {
      expanded = false;
      padHighlight = null;
      padWasAiming = false;
      padSuppressed = true;
    }
  }

  /**
   * Live "where am I aiming" cursor — CONTROLLER ONLY.
   *
   * A stick has no on-screen position of its own, so it needs a proxy. A mouse
   * and a finger already ARE the position: they point straight at a wedge and
   * the highlight says which, so a second marker trailing them is noise. No
   * pad connected, no dot.
   *
   * It rides the RING, not the hub: the hub is the full-text preview panel,
   * an opaque HTML sibling painted over the SVG, so a dot inside it was
   * invisible exactly when the player was aiming — the one moment it has a job.
   * Radius is continuous from centre to rim so the cursor never stops tracking:
   * inside the dead zone it travels within the hub (a centred stick reads as
   * "connected and centred", not frozen), past it the cursor crosses to the
   * ring and runs toward the rim. The jump at the boundary is the "you're now
   * aiming" cue.
   */
  const aimCursor = $derived.by(() => {
    if (!padStick) return null;
    const lo = geom.innerR + 5;
    const hi = geom.outerR - 5;
    const m = Math.hypot(padStick.x, padStick.y);
    // Direction only — magnitude drives radius.
    const unit = m > 0 ? 1 / m : 0;
    const aiming = m >= PAD_DEAD_ZONE;
    const r = aiming
      ? Math.min(hi, lo + ((m - PAD_DEAD_ZONE) / (1 - PAD_DEAD_ZONE)) * (hi - lo))
      : (m / PAD_DEAD_ZONE) * (geom.innerR - 8);
    return { x: padStick.x * unit * r, y: padStick.y * unit * r, aiming };
  });

  $effect(() => {
    window.addEventListener("keydown", onWindowKeydown);
    const releasePad = claimController({ raw: true, onFrame: onPadFrame, scope: () => rootEl });
    return () => {
      window.removeEventListener("keydown", onWindowKeydown);
      releasePad();
      if (idleTimer !== null) clearTimeout(idleTimer);
      // Unmounting mid-open must not strand `.wheel-open` on the player and
      // leave the HUD tier permanently faded.
      onOpenChange?.(false);
    };
  });

  $effect(() => {
    onOpenChange?.(isOpen);
  });


  /** Report the rendered size so the parent can scale the touch dead zone to
   *  the DRAWN hub — a fixed px dead zone stops matching once the wheel grows. */
  $effect(() => {
    const el = rootEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    const report = () => onMeasure?.(el.offsetWidth);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  });

  /**
   * Report the live font's real mean glyph advance ÷ font size.
   *
   * DIAGNOSTIC ONLY — `geom.charAspect` is a hardware-tuned constant and this
   * does not override it. It briefly did, and that was wrong: it silently beat
   * the value tuned in /wheel-tester, so the app and the harness would have
   * laid text out differently. The measurement is still worth surfacing —
   * /wheel-tester logs it beside the configured value, so a font change that
   * invalidates the tuning is visible rather than mysterious.
   *
   * Resolution-independent like the rest of the layout: the reference text is
   * drawn at a known user-unit size, so the ratio holds at every wheel size.
   */
  const CHAR_SAMPLE = "The quick brown fox jumps over 0123456789";
  const CHAR_SAMPLE_SIZE = 10;
  $effect(() => {
    const el = measureEl;
    // jsdom has no SVG text metrics — the estimate stands there (and in tests).
    if (!el || typeof el.getComputedTextLength !== "function") return;
    let width = 0;
    try {
      width = el.getComputedTextLength();
    } catch {
      return;
    }
    if (width > 0) {
      onCharAspect?.(width / (CHAR_SAMPLE.length * CHAR_SAMPLE_SIZE));
    }
  });

  // ── Per-segment presentation ──────────────────────────────────────────────

  function segmentClass(segment: WheelSegment): string {
    const classes = ["segment", `kind-${segment.kind}`];
    if (segment.pendingFill) classes.push("pending-fill");
    if (segment.unavailable) classes.push("unavailable");
    if (colorCode && segment.kind === "say" && segment.sentiment) {
      classes.push(`sentiment-${segment.sentiment}`);
    }
    if (segment.position === activeHighlight) classes.push("highlighted");
    return classes.join(" ");
  }
</script>

<!-- Open-state scrim: dims + blurs everything below the wheel's
     open tier and swallows the click, so nothing behind competes for the eye
     and a stray tap can't advance the story mid-choice. Emitted BEFORE the
     wheel so it paints underneath. Clicking it dismisses. -->
{#if isOpen}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div
    class="wheel-scrim"
    class:blocking={scrimBlocks}
    role="presentation"
    aria-hidden="true"
    onclick={(e) => {
      if (!scrimBlocks) return;
      e.stopPropagation();
      dismiss();
    }}
  ></div>
{/if}

<!-- Clicks inside the wheel must never bubble into the player's
     tap-to-advance surface (stopPropagation container); keyboard access is
     the global digits-1–8 listener, not per-element handlers. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<!-- data-gesture-exempt: a touch that STARTS on the wheel is a wheel
     interaction, never a surface gesture. Segments are `role="button"`, which
     INTERACTIVE_SELECTOR deliberately excludes (`.story-player` carries that
     role too), so without this a finger resting on a segment for 500ms fires
     the long-press recognizer and teleports the wheel out from under it —
     re-anchoring mid-read and confirming whatever direction the finger ends up
     in. Long-press-to-summon still works everywhere else on the player. -->
<div
  bind:this={rootEl}
  class="word-wheel"
  data-gesture-exempt
  class:open={isOpen}
  class:at-touch-point={touchAnchor !== null}
  style:--wheel-anchor-x={touchAnchor ? `${touchAnchor.x}px` : null}
  style:--wheel-anchor-y={touchAnchor ? `${touchAnchor.y}px` : null}
  onclick={(e) => e.stopPropagation()}
  onmousemove={poke}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={onPointerUp}
  onpointercancel={onPointerCancel}
  role="group"
  aria-label="Response wheel"
>
  <svg viewBox="-100 -100 200 200" class="wheel-svg">
    <!-- Font metric probe. Deliberately NOT .segment-label: it must not match
         selectors (or test queries) that mean "a real label", and the family it
         needs is inherited from the SVG anyway — the class only adds stroke,
         which doesn't affect advance width. Parked outside the viewBox. -->
    <text
      bind:this={measureEl}
      class="char-probe"
      x="-160"
      y="-160"
      font-size={CHAR_SAMPLE_SIZE}
      aria-hidden="true">{CHAR_SAMPLE}</text
    >
    {#if showAxes && isOpen}
      <g class="axes" aria-hidden="true">
        {#if axes.x}
          <text x={-geom.outerR - 2} y="4" text-anchor="end" class="axis-label">{axes.x[0]}</text>
          <text x={geom.outerR + 2} y="4" text-anchor="start" class="axis-label">{axes.x[1]}</text>
        {/if}
        {#if axes.y}
          <text x="0" y={geom.outerR + 8} text-anchor="middle" class="axis-label">{axes.y[0]}</text>
          <text x="0" y={-geom.outerR - 3} text-anchor="middle" class="axis-label">{axes.y[1]}</text>
        {/if}
      </g>
    {/if}

    {#each segments as segment (segment.position)}
      {@const arc = arcByPosition.get(segment.position)}
      {#if arc}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        {@const generating = segment.pendingFill && !segment.text}
        <path
          d={sectorPath(arc)}
          class={segmentClass(segment)}
          role="button"
          tabindex="-1"
          aria-label={generating
            ? "Generating suggestion"
            : segment.pendingFill
              ? `${segment.text} (not ready)`
              : segment.unavailable
                ? `${segment.text} (cooling down)`
                : segment.text}
          aria-disabled={disabled || segment.pendingFill}
          onmouseenter={() => {
            hovered = segment.position;
            poke();
          }}
          onmouseleave={() => {
            // Per-segment, because the container is pointer-events:none and its
            // mouseleave never fires.
            if (hovered === segment.position) hovered = null;
          }}
          onclick={(e) => {
            e.stopPropagation();
            // A touch release already resolved this press (confirm or cancel);
            // the compatibility click that follows must not fire it again.
            if (swallowClick) {
              swallowClick = false;
              return;
            }
            if (!isOpen) {
              poke();
              return;
            }
            confirm(segment);
          }}
        />
        {#if isOpen}
          {@const label = labels.get(segment.position)}
          {#if label}
            <!-- Wrapped label: `x` must be repeated on EVERY tspan — SVG does
                 not carry it across a dy advance. -->
            <text
              x={label.x}
              y={label.y}
              text-anchor="middle"
              class="segment-label"
              class:generating
              style:font-size="{label.fontSize}px"
              aria-hidden="true"
            >
              {#each label.lines as line, i (i)}
                <tspan x={label.x} dy={i === 0 ? label.firstDy : label.lineHeight}>{line}</tspan>
              {/each}
            </text>
          {/if}
          {@const [nx, ny] = numberPoint(arc)}
          <text x={nx} y={ny} text-anchor="middle" class="segment-number" aria-hidden="true">
            {clockwise.indexOf(segment) + 1}
          </text>
        {/if}
      {/if}
    {/each}

    <!-- Dead-zone center: no selection; click toggles open/closed. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <circle
      cx="0"
      cy="0"
      r={geom.innerR - 4}
      class="dead-zone"
      role="button"
      tabindex="-1"
      aria-label={isOpen ? "Collapse response wheel" : "Expand response wheel"}
      onclick={(e) => {
        e.stopPropagation();
        if (swallowClick) {
          swallowClick = false;
          return;
        }
        if (isOpen) dismiss();
        else poke();
      }}
    />

  </svg>

  <!-- Hub preview: the highlighted segment's FULL line,
       wrapped, in the center. Segment labels wrap and shrink but can still run
       out of wedge; this is where the untruncated text always lives. In the hub
       it can never leave the screen, and on touch it's never under the finger —
       a segment only highlights once the finger is out past the dead zone. -->
  {#if isOpen && highlightedSegment}
    <div class="wheel-caption" aria-live="polite">
      {#if highlightedSegment.pendingFill && !highlightedSegment.text}
        Generating…
      {:else}
        {highlightedSegment.text}{highlightedSegment.pendingFill ? " (not ready)" : ""}
      {/if}
    </div>
  {/if}

  <!-- Aiming cursor, in its OWN layer above the hub preview. It has to outrank
       the preview: inside the dead zone the cursor travels within the hub,
       which is exactly where that opaque panel sits — drawn in the main SVG it
       was buried by the very thing it overlaps. -->
  {#if isOpen && aimCursor}
    <svg viewBox="-100 -100 200 200" class="cursor-layer" aria-hidden="true">
      <circle
        cx={aimCursor.x}
        cy={aimCursor.y}
        r="5"
        class="stick-dot"
        class:aiming={aimCursor.aiming}
      />
    </svg>
  {/if}
</div>

<style>
  /* Placement. The wheel is LEFT-ANCHORED and grows rightward:
     `left` names the wheel's CENTER, so parking it at
     `inset + size × scale / 2` keeps its visual LEFT EDGE on the inset in every
     state. Collapsed → open therefore animates as a bloom out of a fixed edge.

     transform-origin stays `center` in EVERY state — that's what makes the
     motion interpolable. With a constant origin, `translate(-50%,-50%) scale(k)`
     lands the element's center exactly on the `left`/`top` anchor for any k, so
     only left/top/transform/opacity animate and both `left` values are plain
     calc() lengths that tween cleanly. Switching origin per state (the old
     `left center` → `center`) made the touch case jump. */
  .word-wheel {
    position: absolute;
    left: calc(
      var(--overlay-inset-left, 1rem) + var(--wheel-size-effective, min(44vmin, 340px)) *
        var(--wheel-collapsed-scale, 0.2) / 2
    );
    top: 50%;
    width: var(--user-wheel-size, var(--wheel-size-effective, min(44vmin, 340px)));
    aspect-ratio: 1;
    transform: translate(-50%, -50%) scale(var(--wheel-collapsed-scale, 0.2));
    transform-origin: center;
    z-index: var(--z-wheel, 30);
    opacity: 0.3;
    /* Aiming is a DRAG. Without this the browser claims the same movement for
       panning / pull-to-refresh / edge-back on mobile, and the wheel gets a
       truncated touchmove stream mid-aim. `.story-player` doesn't set one, so
       the wheel has to declare its own. */
    touch-action: none;
    /* Nothing here is text to be COPIED — it's a control surface. Without this
       a long press (which is also how the wheel is summoned) starts a native
       selection and drops the blue selection handles over the labels.
       -webkit-touch-callout suppresses the iOS press-and-hold sheet as well. */
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    /* The container's LAYOUT box is always the full open size — only `transform`
       scales it — so a collapsed wheel still occupies a full-size invisible
       rectangle. Left hit-testable, that rectangle covers most of a TV screen:
       the wheel expanded when the cursor was nowhere near it and, because
       mousemove kept re-poking the idle timer, never collapsed again. Hit
       testing therefore follows the DRAWN pie: the box is transparent to the
       pointer and the wedges/hub opt back in. */
    pointer-events: none;
    transition:
      left 0.18s ease,
      top 0.18s ease,
      transform 0.18s ease,
      opacity 0.18s ease;
  }

  .segment,
  .dead-zone {
    pointer-events: auto;
  }


  /* Open: full size, and up onto the tier ABOVE the HUD bar/toasts that used
     to paint over it. Still below --z-corner, so the hamburger
     menu and timers stay clickable. */
  .word-wheel.open {
    left: var(
      --wheel-open-left,
      calc(var(--overlay-inset-left, 1rem) + var(--wheel-size-effective, min(44vmin, 340px)) / 2)
    );
    transform: translate(-50%, -50%) scale(1);
    opacity: 1;
    z-index: var(--z-wheel-open, 63);
  }

  /* Mobile long-press: the wheel appears centered under the finger. The anchor
     arrives pre-clamped from StoryPlayer so it never hangs off-screen. */
  .word-wheel.at-touch-point {
    left: var(--wheel-anchor-x);
    top: var(--wheel-anchor-y);
    opacity: 1;
  }

  .wheel-scrim {
    position: absolute;
    inset: 0;
    z-index: var(--z-wheel-scrim, 62);
    /* A drag that starts on the scrim (just outside the wheel) must not pan
       the page either — it's part of the same aiming surface. */
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    background: rgb(0 0 0 / var(--user-wheel-scrim-alpha, var(--wheel-scrim-alpha, 0.45)));
    backdrop-filter: blur(var(--wheel-scrim-blur, 3px));
    -webkit-backdrop-filter: blur(var(--wheel-scrim-blur, 3px));
    pointer-events: none;
    animation: wheel-scrim-in 0.18s ease;
  }

  /* Blocking is the shipped default: while the wheel is open it owns the
     screen, so a stray tap can't advance the story mid-choice. The trade-off is
     that the text box's choice buttons are unreachable until the wheel closes —
     clicking the scrim dismisses it. /wheel-tester can toggle this off. */
  .wheel-scrim.blocking {
    pointer-events: auto;
  }

  @keyframes wheel-scrim-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  :global([data-reduce-motion]) .word-wheel,
  :global(html[data-reduce-motion]) .word-wheel,
  :global([data-reduce-motion]) .wheel-scrim,
  :global(html[data-reduce-motion]) .wheel-scrim {
    transition: none;
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .word-wheel {
      transition: none;
    }
    .wheel-scrim {
      animation: none;
    }
  }

  .wheel-svg {
    width: 100%;
    height: 100%;
    display: block;
    /* Axis pole labels are anchored just past outerR and read OUTWARD, so a
       long pole ("Refuse"/"Accept") runs past the 200-unit viewBox and an <svg>
       clips it by default — "Refuse" rendered as "use". Nothing else reaches
       the edge, and the container is transparent to the pointer, so letting the
       overflow paint is cheaper than shrinking the pie to make room. */
    overflow: visible;
  }

  .segment {
    /* Neutral say surface; kind accents override below. */
    fill: rgb(18 20 30 / 0.78);
    stroke: rgb(255 255 255 / 0.18);
    stroke-width: 1;
    cursor: pointer;
    transition:
      fill 0.12s ease,
      transform 0.12s ease;
  }

  /* Scene-moving affordances — ALWAYS distinct, but
     as a colored EDGE + faint tint: the full accent fill is reserved for the
     highlighted segment, so "filled = what you're selecting" stays
     unambiguous. */
  .segment.kind-choice {
    fill: color-mix(
      in srgb,
      var(--theme-wheel-choice-accent, #8a6d1f) 18%,
      rgb(18 20 30 / 0.78)
    );
    stroke: var(--theme-wheel-choice-accent, #8a6d1f);
    stroke-width: 1.5;
  }
  .segment.kind-hud {
    fill: color-mix(in srgb, var(--theme-wheel-hud-accent, #2f5d7a) 20%, rgb(18 20 30 / 0.78));
    stroke: var(--theme-wheel-hud-accent, #2f5d7a);
    stroke-width: 1.5;
  }
  /* A HUD button that is cooling down: still there, but dimmed. */
  .segment.unavailable {
    opacity: 0.45;
  }

  /* Author-opt-in sentiment tint, say segments only, under the kind layer. */
  .segment.sentiment-agree {
    fill: rgb(24 58 34 / 0.82);
  }
  .segment.sentiment-disagree {
    fill: rgb(66 26 26 / 0.82);
  }
  .segment.sentiment-neutral {
    fill: rgb(26 38 62 / 0.82);
  }

  /* Selection focus — the ONLY place the full accent fill appears. Last of
     the fill rules on purpose: equal specificity, source order wins. */
  .segment.highlighted {
    fill: var(--theme-wheel-choice-accent, #8a6d1f);
    filter: brightness(1.45);
    stroke: rgb(255 255 255 / 0.85);
    stroke-width: 2;
  }

  .segment.pending-fill {
    opacity: 0.35;
    stroke-dasharray: 3 3;
    cursor: default;
  }

  /* Size comes from the layout pass (per-segment tier) as an inline
     style; the stroke halo is what keeps labels legible over any media and is
     the main reason these stay real SVG text rather than a foreignObject. */
  .segment-label {
    fill: #fff;
    pointer-events: none;
    paint-order: stroke;
    stroke: rgb(0 0 0 / 0.7);
    stroke-width: 2px;
  }

  /* Fill slot awaiting its LLM line: low-visibility grey, breathing —
     "content is coming here" without inviting a selection. */
  .segment-label.generating {
    fill: rgb(255 255 255 / 0.45);
    font-style: italic;
    animation: generating-pulse 1.6s ease-in-out infinite;
  }

  @keyframes generating-pulse {
    0%,
    100% {
      opacity: 0.25;
    }
    50% {
      opacity: 0.8;
    }
  }

  :global([data-reduce-motion]) .segment-label.generating,
  :global(html[data-reduce-motion]) .segment-label.generating {
    animation: none;
    opacity: 0.5;
  }
  @media (prefers-reduced-motion: reduce) {
    .segment-label.generating {
      animation: none;
      opacity: 0.5;
    }
  }

  .char-probe {
    visibility: hidden;
    pointer-events: none;
  }

  .segment-number {
    font-size: 7px;
    fill: rgb(255 255 255 / 0.55);
    pointer-events: none;
  }

  .axis-label {
    font-size: 7px;
    fill: rgb(255 255 255 / 0.45);
    pointer-events: none;
  }

  .dead-zone {
    fill: rgb(0 0 0 / 0.55);
    stroke: rgb(255 255 255 / 0.25);
    stroke-width: 1;
    cursor: pointer;
  }

  .cursor-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  /* Rides over segment fills AND the hub preview, so it needs its own contrast
     rather than relying on the dark hub behind it. */
  .stick-dot {
    fill: rgb(255 255 255 / 0.55);
    stroke: rgb(0 0 0 / 0.7);
    stroke-width: 1.5;
    pointer-events: none;
    transition: fill 0.12s ease;
  }

  .stick-dot.aiming {
    fill: #fff;
    stroke: rgb(0 0 0 / 0.85);
  }

  /* Hub preview. Sized as a PERCENTAGE of the wheel so it tracks every size
     from a phone to a 4K TV; 36% ≈ 72 user units, which clears the label ring's
     inner edge. Type is a fraction of the rendered wheel for the same reason —
     a fixed rem would be a postage stamp on a TV. */
  .wheel-caption {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 36%;
    max-height: 34%;
    padding: 0.35em 0.55em;
    border-radius: 8px;
    background: rgb(0 0 0 / 0.72);
    color: #fff;
    font-size: calc(
      var(--wheel-size-effective, 340px) * 0.038 * var(--user-wheel-label-scale, 1)
    );
    line-height: 1.25;
    text-align: center;
    text-shadow: var(--user-text-shadow, 0 1px 2px rgb(0 0 0 / 0.8));
    pointer-events: none;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    overflow: hidden;
  }
</style>
