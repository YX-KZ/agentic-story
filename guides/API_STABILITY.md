# API stability

> **The API is stable; this page is a draft.** We're looking for
> [feedback](../../../issues/new/choose) on how we describe the promise, and will finalize
> the wording in Agentic Story 1.0.

**What you make now will keep working.** We can't predict how the API will grow, but we can
promise that growing it won't break what you've made.

## Three version numbers

| Name | What it covers | Version now | Where to find it |
|---|---|---|---|
| **Agentic Story** | The app, your save files and memory files, default models, llama.cpp and FFmpeg versions | 0.90 | Help → About Agentic Story |
| **Agentic Ink** | Stories: tags, functions, variables and the `CHARACTERS:` block | 2.0 | `VAR _agentic_ink_schema = "2.0"` |
| **Character files** | Characters: the fields in the `.toml` file | 2.0 | `format = 2` (optional; leaving it out means 2) |

**The app's version** tracks the program. Most updates are bug fixes and component updates.
A new major version means a big change in how you use the app, such as a redesigned
interface. It doesn't by itself change what your stories and characters mean.

**Ink and character versions** track your files:

- **Minor (2.0 to 2.1):** something was added. Everything made for 2.0 works unchanged.
- **Major (2.x to 3.0):** something existing changed. This is the only time that can happen.

## The promise for your files

- **Nothing is removed.** A function you rely on stays for the whole major version.
- **Improvements live side by side.** A newer or better version of something gets its own
  name. The old one keeps working, and you switch only if you want to.
- **Behavior stays the same.** Names, meanings and defaults don't change. The one exception
  is [fixing bugs](#bug-fixes).
- **Breaking changes wait for the next major version.** We avoid them, and aim to keep
  older stories and characters working even then.

## If a file is newer than your app

- A story made for a newer version doesn't start, and the app asks you to update.
- A character with a newer `format` doesn't load, and the app says it needs a newer version.
- A character that only uses a newer optional field still loads. The app ignores that field
  and shows a warning. `format` holds only the major version, so added fields don't change it.

## How we decide

Anyone proposing a change to either format answers these questions first. One "yes" makes it
a breaking change.

1. Would community stories or characters behave substantially differently afterwards?
2. Does it remove or rename something without keeping the old name working?
3. Does it change a default?
4. Could a new name clash with one an author already uses?

If so, we look for a way to add it as something new instead. If there isn't one, it waits
for the next major version.

**We test every release** against the stories in the `stories/conformance_*_test/` folders.

**New names come from reserved ones,** so they don't clash with yours. See
[Names you can and can't use](INK_EXTENSIONS.md#names-you-can-and-cant-use). A function
added later never replaces a function, knot or stitch your story already has. In a character
file, use only the documented fields: a field you make up is ignored today, and could mean
something later.

## Bug fixes

The documentation describes how each function works. If something doesn't work that way,
including in an edge case nobody planned for, we fix it within the current version. The
Agentic Story maintainers have the final say on what counts as a bug. If your work relies on
the current behavior, [tell us](../../../issues/new/choose).

## What isn't covered

- **What characters say.** That depends on the AI model, your hardware and the AI engine.
  Name the model you tested with, so players can use the same one.
- **The app itself.** Menus, settings, speed and recommended models can change in any release.
- **The app's internal code,** including the commands between its interface and its backend.

## Your memories and saves

These belong to the player, so the rule is stricter: **an update never wipes them.** If the
way they are stored has to change, the app converts them and keeps the originals.

## Suggest a change

[Open an issue](../../../issues/new/choose) and describe what you wanted to make and what
stopped you. For code changes, see [CONTRIBUTING.md](../.github/CONTRIBUTING.md#stability-rules).
