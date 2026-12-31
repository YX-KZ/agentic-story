<!-- keywords: player asks character to change clothes, resolve a clothing request, request an activity outfit, outfit request target slot, which character the request is for, clarify an ambiguous request, fallback when request fails -->

# outfit request

## `# outfit_request:`

Resolve a free-text request that the story has already classified as belonging to this capability domain against the target character's outfits. Verdict written to \<slot>_request_outcome (exact|substitute|unresolved) / \<slot>_request_outfit (stable id) / \<slot>_request_label (short human-facing outfit label, falling back to a humanized id) / \<slot>_request_reason. exact/substitute AUTO-APPLY the winner and fall through; unresolved applies nothing and takes # on_unresolved: so the story can ask for clarification. Target resolution mirrors # outfit: (outfit_request_for → speaker → sole slot).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** yes

**Related:** [`# on_unresolved:`](outfit-request.md), [`# outfit:`](outfit.md), [`# outfit_menu:`](outfit-menu.md), [`outfit-request-without-unresolved`](../../diagnostics/outfit-request-without-unresolved.md)

## `# outfit_request_for:`

Character slot # outfit_request: applies to (mirrors # outfit_for:).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`# outfit_request:`](outfit-request.md)

## `# on_unresolved:`

Clarification divert taken when # outfit_request: returns `unresolved` because it cannot responsibly identify an exact or substitute option. exact/substitute ignore it and fall through.

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** `-> knot_name`
- **Expands `$var$`:** no

**Related:** [`# outfit_request:`](outfit-request.md)
