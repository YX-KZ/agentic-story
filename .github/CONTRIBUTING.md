# Contributing to Agentic Story

- **Write a story or a character** and share it, or just report what tripped you up.
- **File an issue**: bugs, confusing behavior, missing features, or anything in the
  docs that is wrong or out of date.
- **Improve the docs.** The project moves fast and the docs can lag behind.
- **Fix a bug or build a feature.** Look at the open issues first.

You don't need permission to open an issue or a small pull request. For anything large,
open an issue first so we can agree on the approach before you spend time on it.

## Reporting a bug

Use the [bug report form](../../../issues/new?template=bug_report.yml). It asks for what
we need to reproduce the problem.

**Official builds only.** We take bug reports for the releases published on this
repository's Releases page. If something goes wrong on a build you made yourself or on a
fork, try it again on an official release first.

**Characters are not deterministic.** What a character says depends on the model, your
hardware and the inference engine. A reply you didn't like is not a bug by itself. A
story that breaks, stalls or loses state is.

**Security problems:** use GitHub's private vulnerability reporting on the repository
instead of a public issue.

## Writing stories and characters (no code required)

This is the easiest on-ramp, and it is the most useful one too.

- **Stories** are written in [Ink](https://github.com/inkle/ink). Learn the language
  from the [official Ink docs](https://github.com/inkle/ink/blob/master/Documentation/WritingWithInk.md),
  then read [INK_EXTENSIONS.md](../guides/INK_EXTENSIONS.md) for the layer we add on top and
  [INK_REFERENCE.md](../guides/INK_REFERENCE.md) for every tag. The bundled, fully commented
  [`_showcase`](../stories/_showcase/_showcase.ink) story demonstrates the features, and
  [authoring-kit/docs/](../authoring-kit/docs/START_HERE.md) has recipes and the rules
  that keep a story out of trouble.
- New stories declare `VAR _agentic_ink_schema = "2.0"` (Agentic Ink 2.0).
- **Check your story** before you share it:

  ```bash
  pnpm ink:check stories/my_story/my_story.ink
  ```

  The installed app ships the same checker (Settings → Data → Reveal
  Documentation shows where).
- **Characters** are folders: a TOML file plus images. Copy an existing one, such as
  [characters/aria_vale_base/](../characters/aria_vale_base/), and give the copy a
  `first_last_<suffix>` folder name (`sarah_baker_hunter`) so it can't collide with
  someone else's. The folder name is the character's identity: don't rename it once
  people have played it.

If something behaves differently from standard Ink and isn't documented, that's a gap
worth reporting.

**You own what you make.** Stories, characters and images you create are yours, and you
choose their licence. When you contribute content to this repository, it is licensed
under MIT like the rest of the project (see [License](#license)). Only contribute images
you have the right to share.

## Development setup

Follow [BUILDING.md](../guides/BUILDING.md)
for your platform: the tools to install once, the build script, and how to run in
development. A plain `pnpm install && pnpm tauri dev` is not enough on a fresh machine:
the build scripts stage the pinned llama.cpp runtime and build the FFmpeg the app links
against.

**Local release builds are for testing.** The platform build scripts produce an
installable app so you can test a release build on your own machine. Keep those builds to
yourself: they can contain paths from your machine, such as your user folder, because
compilers record where the source files were. Published releases are built only by
GitHub Actions on a clean machine. If you need to share a build, run the release workflow
in your own fork. Like the official releases, your build is unsigned: see
[Install an unsigned build](../guides/BUILDING.md#install-an-unsigned-build).

### Forking

The project is MIT-licensed, and you're welcome to fork it. If you distribute your fork:

- **Give it another name.** "Agentic Story" means this project and its releases.
- **Change the app identifier and the data folder** (`identifier` and `productName` in
  `src-tauri/tauri.conf.json`, the `AgenticStory` folder in `src-tauri/src/fs/paths.rs`).
  Otherwise your fork installs over Agentic Story and opens the player's saves,
  memories and stats as if they were its own.
- **Expect story incompatibilities.** Stories and characters are tested against the
  official builds. An engine that has changed can make them behave differently or break,
  and stories written for your fork may not run here. Only a lot of testing catches that.

Coding agents (Claude Code, Codex, Cline, …) should read [AGENTS.md](../AGENTS.md). It holds
the project's rules for code changes, and human contributors should read it too.

### Before you open a pull request

- `pnpm check`: Svelte/TypeScript checks are clean.
- `pnpm test` and `pnpm test:stories` pass. The second compiles every story, walks the
  playthrough tests and runs the strict Ink audit.
- `pnpm test:rust` passes if you touched `src-tauri/`.
- If you changed the tag registry, lint rules or a `recipe_*` story, run
  `pnpm docs:generate`. If you changed the checker, run `scripts/build-checker.sh`. CI
  fails on stale generated files.
- Keep changes focused: one logical change per pull request.
- Match the style of the surrounding code.
- Never commit `models/`, `userdata/`, `build/`, anything in a `memories/` folder (a
  story's or a character's), `.mv2` files or saves. `pnpm test` fails when a file in a
  `memories/` folder is tracked.

## Stability rules

Stories, characters and player data have to keep working across app updates. Read
[API stability](../guides/API_STABILITY.md) before changing any of them.

A breaking change to the Ink or character formats, the Bridge API
(`src-tauri/src/commands/` + `src/lib/bridge.ts`) or the way player data is stored needs
an issue with a short proposal first: what changes, what breaks, which examples and
conformance stories need updating. Never rename a shipped story or character folder: the
folder name is the identity key for saves, memories and stats.

## Design principles

This is a **local-first, privacy-first** app. Please keep contributions aligned with
its core commitments:

- **No telemetry, no accounts, no cloud sync.** Nothing leaves the user's device unless
  they ask for it (model downloads, for example).
- **Transparency.** Every file read and model call is visible to the user in the
  Transparency Pane. State changes go through the app's bridge so they stay logged.
  Don't add hidden side effects.
- **Graceful degradation.** Features should degrade (CPU fallback, placeholders,
  offline) rather than fail hard.
- **Any character in any story.** Stories may suggest characters but never require
  them.

## AI-assisted contributions

**AI tools are welcome here.** Coding assistants like Claude Code and Codex are genuinely
useful, and we don't pretend otherwise. The rule is simple:

> **A human must fully vet, understand, and test every AI-assisted contribution before
> it is submitted. You are the author and you are responsible for the code — not the model.**

Don't outsource judgment to the model.

**What we ask:**

- **Own your code.** You must understand every line well enough to explain it, answer
  review questions, and debug it *without the AI present*. "The model wrote it" is not an
  answer to a review comment.
- **Test it for real.** Run the app (`pnpm tauri dev`), exercise the change, and confirm
  it actually works. Run `pnpm test` and `pnpm check`. Untested AI output is the single
  biggest source of wasted review time.
- **Disclose meaningful AI use.** If a model generated, substantially wrote, or designed a
  change, say so in the PR description (a sentence is fine: "drafted with Claude Code, then
  reviewed and tested by me"). Trivial autocomplete doesn't need disclosing.
- **No drive-by AI PRs.** Don't open bulk, unreviewed, or speculative PRs/issues generated
  by a model. Low-effort AI noise wastes maintainer time and will be closed.
- **Check correctness, not just plausibility.** AI output is confidently wrong often enough
  that it matters — especially for security claims, API usage, and anything touching the
  privacy/transparency guarantees above.

A well-tested, well-understood AI-assisted PR is just a good PR. An unreviewed dump of model
output is not — and that's the line.

## Commit and PR conventions

- Write clear commit messages describing *what* and *why*.
- Reference the issue your PR addresses, if there is one.

### Authorship and credit

Your commits carry whatever name and email your git config holds, and you'll be credited
as their author. To keep your email address private, turn on **Keep my email addresses
private** in GitHub's email settings and commit with the `noreply` address GitHub gives
you there.

A pull request always comes from a GitHub account, and the account name is shown on the
PR, your fork and your comments. A generic name and email in your commits keep your
identity out of the git history, but not out of GitHub.

Either way, please don't include other people's personal information, and don't sign
commits with a key you don't want associated with this project.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](../LICENSE), the same license as the project.

## Code of conduct

- **Act with professionalism.** Be constructive and assume good faith.
- **No personal attacks.** Critique ideas and code, never people.
- **Stay aligned with the project's goals.** Every comment, pull request, and feature
  request should serve the project's purpose — a local-first, privacy-respecting AI
  storytelling app. Proposals that work against those goals are out of scope.
- **AI is part of the project, and it is young technology.** This project exists
  *because* of AI — it uses AI to tell stories. Contributions and discussion that use or
  build on AI are expected and welcome (see
  [AI-assisted contributions](#ai-assisted-contributions)). Expect this section to change
  as the models and the technology improve.

Maintainers may edit, hide, or remove comments, PRs, and issues that don't meet these
standards, and may block repeat offenders.

To report a problem, contact the repository owner on GitHub (open an issue, or use
GitHub's private reporting if it's sensitive).
