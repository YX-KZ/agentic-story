# Agentic Story Ink - Code Modifications

Detailed code changes to inkjs v2.3.2.

All changes are marked with "Agentic Story extension" comments.

> **Rebuilding the bundle:** run `pnpm build:ink` (not a bare `cp`). The built
> `ink-full.mjs` gets a `// @ts-nocheck` pragma prepended so `svelte-check`
> ignores the minified bundle; a plain copy drops it and re-floods `pnpm check`
> with ~1500 bundle errors. See `scripts/build-ink.sh`.

---

## Story.ts Modifications

### 1. Constructor (~line 183)

```typescript
// Async external function support (Agentic Story extension)
this._asyncExternals = new Map();
this._pendingAsyncCall = null;
```

### 2. canContinue Getter (~line 346)

```typescript
get canContinue() {
  // Modified for async external function support (Agentic Story extension)
  return this.state.canContinue && !this._pendingAsyncCall;
}
```

### 3. ContinueInternal Error Check (~line 425)

Skip "ran out of content" error when paused on async:

```typescript
if (
  this.state.generatedChoices.length == 0 &&
  !this.state.didSafeExit &&
  this._temporaryEvaluationContainer == null &&
  this._pendingAsyncCall == null  // Added this check
) {
```

### 4. CalculateNewlineOutputStateChange (~line 592)

Stop at "..." pause markers:

```typescript
// Agentic Story extension: "..." is a hard stop (pause marker)
const isPauseMarker = prevText.trimEnd() === "...";
if (isPauseMarker && currTagCount > 0 && newlineStillExists) {
  return Story.OutputStateChange.ExtendedBeyondNewline;
}
```

**Why:** Standard inkjs compares tag count to decide when to stop. Two knots with the same tag count would both be returned. We want `...` to force a stop regardless.

### 5. CallExternalFunction (~line 1877)

Check async externals first:

```typescript
// Check async externals first (Agentic Story extension)
let asyncFuncDef = this._asyncExternals.get(funcName);
if (asyncFuncDef) {
  // Pop arguments, store in _pendingAsyncCall, return early
  let args: any[] = [];
  for (let i = 0; i < numberOfArguments; ++i) {
    let poppedObj = asOrThrows(this.state.PopEvaluationStack(), Value);
    args.push(poppedObj.valueObject);
  }
  args.reverse();
  // ... store and pause
}
```

### 6. New Async Methods (~line 2045)

```typescript
// ========== Async External Function Support (Agentic Story extension) ==========

public BindExternalFunctionAsync(
  funcName: string,
  func: Story.ExternalFunction,
  lookaheadSafe: boolean = false
) { ... }

get isPausedOnAsyncFunction(): boolean { ... }
get pendingAsyncFunctionName(): string | null { ... }
get pendingAsyncFunctionArgs(): any[] | null { ... }

public ResumeFromAsyncFunction(returnValue: any) { ... }
```

### 7. ValidateExternalBindings (~line 2175)

Check both sync and async externals:

```typescript
// Check both sync and async externals (Agentic Story extension)
if (!this._externals.has(name) && !this._asyncExternals.has(name)) {
```

### 8. Private Members (~line 2645)

```typescript
// Async external function support (Agentic Story extension)
private _asyncExternals: Map<string, Story.ExternalFunctionDef>;
private _pendingAsyncCall: Story.PendingAsyncCall | null = null;
```

### 9. Namespace Types (~line 2690)

```typescript
// Async external function support (Agentic Story extension)
export interface PendingAsyncCall {
  funcName: string;
  args: any[];
  funcDef: ExternalFunctionDef;
}
```

### 10. Contentless-Knot Tag Flush (~lines 375, 405, 2120)

Tags emitted in a contentless knot flush as their own empty line the moment
the flow diverts to a DIFFERENT knot, so the host's tag handlers run in
document order — BEFORE the destination knot's routing logic executes. Base
ink would let them "ride" to the destination's first text line, arriving too
late. Stitch-local diverts and knot functions/tunnels are exempt.

Three parts:

```typescript
// (a) ContinueInternal fresh-continue init block:
this._pendingTagFlushOrigin = null;
this._lastContinueEndedOnTagFlush = false;

// (b) ContinueInternal do-loop, after the outputStreamEndsInNewline break:
if (this.CheckContentlessTagFlushAtKnotExit()) {
  this._lastContinueEndedOnTagFlush = true;
  outputStreamEndsInNewline = true; // complete as an (empty) line
  break;
}

// (c) New method + members after the async-externals section:
get lastContinueEndedOnTagFlush(): boolean
private CheckContentlessTagFlushAtKnotExit(): boolean
private _pendingTagFlushOrigin: { knot: string | null; stackHeight: number } | null
private _lastContinueEndedOnTagFlush: boolean
```

Conformance lock: `stories/conformance_tagflush_test/` +
`src/lib/conformance/tagFlush.test.ts`.

### 10b. One-Shot Stitch-Exit Tag Flush (same three sites)

A host-armed extension of the flush above for ONE `Continue()`: the flush
also fires when the flow leaves the named STITCH the pending tags were
emitted in (same knot). Used for a conversation goal's detour stitch
(`# on_reply: decide`): tags-only, it diverts back to its conversation's
stitch, whose `# beat:` would otherwise overwrite the detour's.

```typescript
// (a) fresh-continue init block, after the two resets above:
this._stitchExitTagFlushActive = this._stitchExitTagFlushArmed;
this._stitchExitTagFlushArmed = false;

// (c) beside CheckContentlessTagFlushAtKnotExit:
public ArmStitchExitTagFlush(): void            // host: call after ChoosePathString
private static NamedStitchOf(path): string | null
// _pendingTagFlushOrigin gains `stitch`; the check gains a second branch:
// same knot + origin stitch named + current stitch differs → flush, disarm.
private _stitchExitTagFlushArmed: boolean
private _stitchExitTagFlushActive: boolean
```

Unarmed, stitch-local diverts ride through exactly as before. Conformance
lock: `stories/conformance_on_reply_test/` + `src/lib/conformance/onReply.test.ts`.
The hand-kept declaration is `src/lib/ink/engine/Story.d.ts`.

### 11. Last-Content-Path Tracking (~lines 137, 296, 800)

`currentPathString`/`previousPathString` both go null when flow runs dry
(loose end under a timer-gate hold) or rests at a choice, so the host could
not answer "which knot did that content come from?" — sticky-tag clearing
keyed off a stale knot (wiping `# speaker:`/`# max_exchanges:` on same-knot
timer jumps), and run-dry warnings reported knot `null`. `Step()` now records
the path of the container it executes content in (cached by container
identity, so the path is stringified only when flow moves):

```typescript
// (a) Public field + private cache near the other host callbacks:
public lastContentPathString: string | null = null;
private _lastContentContainer: Container | null = null;

// (b) Step(), after `this.state.currentPointer = pointer.copy()`:
const stepContainer = pointer.container;
if (stepContainer !== null && stepContainer !== this._lastContentContainer) {
  this._lastContentContainer = stepContainer;
  if (stepContainer.path !== null) {
    this.lastContentPathString = stepContainer.path.toString();
  }
}

// (c) ResetState() clears both.
```

Consumed by `InkEngine.currentNamedPath()` (inkEngine.ts) as the fallback
when the live pointer has no author-named prefix. Regression tests:
`src/lib/inkEngine.test.ts` ("single-line terminal knot") and the mounted
`src/lib/components/timerStitchRepro.test.ts`.

### 12. Traversed-Path Tracking (~lines 160, 320, 770, 830)

A single `Continue()` can ride THROUGH containers that never appear in any
pointer sample — a logic-only stitch (tags/logic + divert) is entered and
left inside one step run — so path polling alone cannot tell the host the
flow passed it, and the Transparency Pane's flow log dropped exactly the
location the author diverted to. `Step()` now appends every distinct
container path it moves content execution into (same site as the
`lastContentPathString` cache) to a drainable record:

```typescript
// (a) Public field + cap next to lastContentPathString:
public visitedContentPathsThisContinue: string[] = [];
private static readonly VISITED_CONTENT_PATHS_CAP = 1000;

// (b) Step(), inside the last-content cache block — push alongside the
//     lastContentPathString update, skipped once the cap is reached.

// (c) StateSnapshot()/RestoreStateSnapshot(): the newline lookahead steps
//     into containers whose execution is rolled back. The snapshot records
//     the array length + last-content markers; the restore truncates the
//     array and restores the markers, so lookahead-only visits never
//     surface as real traversal (this also snaps lastContentPathString
//     back to the last real content on rollback).

// (d) ResetState() clears the array.
```

Contract: the host DRAINS the array (`splice(0)`) — `InkEngine.continue()` /
`continueAsync()` do so per built segment, exposing author-named prefixes as
`StoryContent.namedPathsTraversed` (consecutive duplicates dropped). An
undrained instance (e.g. the shadow peek story) stops recording at the cap.
Regression tests: `src/lib/inkEngine.test.ts` ("namedPathsTraversed") and the
mounted `src/lib/components/flowPassThroughLog.test.ts`.

---

## InkParser.ts Modifications

### 1. ContentTextNoEscape - nonTextRule (~line 1185)

Allow `->` and `<-` inside tags:

```typescript
// When inside a tag (tagActive), don't parse -> or <- as arrows
// This allows tags like `# after_exchanges: 4 -> pattern5_timeout` (Agentic Story extension)
const nonTextRule: ParseRule = () =>
  this.OneOf(
    this.tagActive
      ? [this.EndOfLine, this.Glue]
      : [this.ParseDivertArrow, this.ParseThreadArrow, this.EndOfLine, this.Glue]
  );
```

---

## Historical Note: V2 LLM Detection (Removed)

We previously had V2 modifications that made inkjs "smart" about LLM generation pauses. This was removed because it caused desync bugs - state was split across inkjs, InkEngine, and StoryPlayer.

The current architecture keeps inkjs passive. It just executes Ink and returns content. StoryPlayer handles all flow control decisions by examining tags after each `Continue()` call.
