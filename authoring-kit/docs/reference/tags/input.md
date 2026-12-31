<!-- keywords: disable typing, block player input, wheel only input, free text on or off -->

# `# input:`

Input availability: blocked, open, or wheel_only (wheel selection only; free text hidden; forces the wheel regardless of ui.input_method).

- **Lifecycle:** sticky (persists within the knot, clears on knot change)
- **Value:** one of `blocked` · `open` · `wheel_only`
- **Expands `$var$`:** no

**Related:** [`# input_var:`](input_var.md), [`dialogue_text(prompt)`](../functions/dialogue_text.md), [`# wheel:`](wheel.md)

**Showcase example:** `stories/_showcase/_showcase.ink`, `stories/_showcase/wings/conversation.ink`
