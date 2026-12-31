<!-- keywords: change ui colors, story visual theme, dark mood styling -->

# `# theme:`

Apply a named theme declared in the /* THEMES: */ header block. Sticky GLOBAL: stays active across knot changes until the next # theme: tag (never auto-cleared). Unknown names warn and play (current theme keeps). User settings override theme values (user > theme > app default).

- **Lifecycle:** per-beat (fires once, then clears)
- **Value:** prose
- **Expands `$var$`:** no

**Related:** [`/* THEMES: */`](../blocks/themes.md), [`undeclared-theme`](../../diagnostics/undeclared-theme.md)
