# Agentic Story

**A free, open-source app for playing and creating interactive stories with dynamic
characters who form lasting memories, so each new story plays out differently.**

A good story takes months to write and an evening to play. When it ends, the characters
you got to know forget that you ever met. **We wanted them to remember, so we built Agentic
Story:** writers craft the plot and setting, and the app handles each character's memory and
reactions using the latest local AI models. Every character is dynamic: they remember your
adventures, bring them up naturally, and grow alongside you. The more you play, the richer
they get. Remixing is permissionless by design: share a story, and anyone can cast their own
characters in it.

<img src=".github/images/screenshot-memory.jpg" alt="A character brings up something that happened in an earlier story" width="800">

**This is the directed, dynamic, highly replayable storytelling experience
we always wanted:** free, no cloud, no subscription. Their stories, run with your characters,
on your machine, so nobody can take them away.

## Will it run on my computer?

The rule of thumb is: more memory = better dialogue and instruction following. The app picks the right AI
models for your system.

**Dedicated GPU:** Windows PCs with an AMD or NVIDIA graphics card.

| | Graphics memory (VRAM) | System memory (RAM) |
|---|---|---|
| **Min Spec** | 8 GB | 16 GB |
| **Recommended** | 16 GB | 32 GB |
| **Best** | 24 GB | 64 GB |

**Unified memory:** Mac (M1 or newer), RTX Spark, Ryzen AI Max*

| | Unified memory |
|---|---|
| **Min Spec** | 16 GB |
| **Recommended** | 32 GB |
| **Best** | 64 GB |

**macOS 26 or newer is recommended.** Older versions, back to 13.4, may work but are untested.

*\*We haven't tested AMD or Intel graphics yet, so please report back your findings.*

[Full requirements](guides/USER_GUIDE.md#system-requirements)

## Get started

### 1. Download

[![Download for macOS](.github/images/download-mac.svg)](../../releases/latest/download/AgenticStory-v0.90-Mac.dmg)
[![Download for Windows](.github/images/download-windows.svg)](../../releases/latest/download/AgenticStory-v0.90-Windows.exe)
[![Download for Windows on Arm (RTX Spark)](.github/images/download-windows-arm.svg)](../../releases/latest/download/AgenticStory-v0.90-Windows-Arm.exe)
[![Download for Linux](.github/images/download-linux.svg)](../../releases/latest)


### 2. Install and open it

**Your computer will show a security warning the first time,** because the app isn't signed with
Apple or Microsoft.

**Mac:** close the warning, go to **System Settings → Privacy & Security**, and click
**Open Anyway**.

**Windows:** click **More info**, then **Run anyway**.

<img src=".github/images/screenshot-security-windows.png" alt="The Run anyway button in the Windows security warning" width="420">

### 3. Pick a story and play

<img src=".github/images/screenshot-stories.png" alt="The story list in Agentic Story" width="800">

The app has sample stories to show you what you can do with Agentic Story. **Start with *Sarah's Corner***
and replay it several times to see how your choices and the character's memory affect the same story script.

### 4. Add more stories and characters

Stories and characters are folders with images and data files, and they live in your **user
folder**. To find it from inside the app, go to **Settings → Data → Content → Open User Folder**.

When someone shares a story or character with you, unzip it, put its folder in `stories/` or
`characters/`, and restart the app.

**Sharing a character or story of your own?** Leave out every `memories/` folder inside it. A
character's holds what they remember about you. A story's holds what was said in it and your
progress.

| OS | Default user folder |
|---|---|
| **Windows** | `C:\Users\<your name>\Documents\AgenticStory` |
| **macOS** | `~/Documents/AgenticStory/` |
| **Linux** | `~/Documents/AgenticStory/` |


The [User Guide](guides/USER_GUIDE.md) covers everything else, including
[troubleshooting](guides/USER_GUIDE.md#troubleshooting).

> **Preview (version 0.90).** Core functionality for writing and experiencing stories is fully baked. The [API is stable](guides/API_STABILITY.md): we may add to it, but what you make now will keep working. The best way to help right now is to **create your own stories and
> characters** and [open an issue](../../issues/new/choose) to tell us what you need to make better stories.

---

## How stories and characters work

Think of it as theater. The story is the script, the characters are the cast, and the AI is
what lets them improvise. Each one is a folder of ordinary files:

| | What it decides | What's in the folder |
|---|---|---|
| **Story** | *What happens:* the plot, the scenes, the mood | A script (`.ink`), plus images, video and sound |
| **Character** | *Who it happens with:* personality, voice, looks | A character sheet (`.toml`), images, and their memories |

### Stories: the script

You draft the beats and the flow: where the scene opens, what each moment is about, where the
player gets a choice, and how it can end. You don't have to write every line. At each beat,
the AI and the character you cast improvise the dialogue and stay on script.

Stories are written in [Ink](https://github.com/inkle/ink), a free scripting language made for
interactive stories. You add [stage directions](guides/INK_EXTENSIONS.md) that tell the cast what to
do.

### Characters: the cast

Characters are the people in your story. They're modular, so you can recast any story with
anyone you like each time you start it.

They also remember. A character's memories are saved in their own folder and go with them
from story to story. Writers can place a beat that tells characters to 
remember a moment and speak in their own words. The same beat plays differently for different characters, and differently if that character is a
stranger or an old friend.

**Those memories are private.** They stay on your computer, and Agentic Story reads them only
to play the character. They are never sent outside your PC.

### Make your own

**Open your user folder (`Documents/AgenticStory` by default) in an AI agent and tell it
your idea.** Use any agent that can edit files on your computer, such as Claude Code, VS Code,
Grok Build or ChatGPT Codex.

The `AGENTS.md` file in that folder already teaches the agent how to write stories and
characters, so you don't have to. When it's done, restart Agentic Story to play what you made.

**Cloud and local AI models both work.** We've made new stories and characters with Qwen 4
and just 128K of context.

**Prefer to write it yourself?** Stories and characters are text files, and these are good
ones to learn from:

- **A story:** *The Ink Gallery* ([see its script](stories/_showcase/_showcase.ink)) shows
  every feature, with notes explaining each part.
- **A character:** [Aria Vale](characters/aria_vale_base/) has a character sheet with every
  field explained.

**Make a copy before you change anything that came with the app.** Stories whose folder name
starts with `_`, and the included characters, are refreshed when the app is updated, so
your edits would be lost. Give the copied folder a new name without the `_`, and rename the
`.ink` or `.toml` file inside to match.

The [Director's Guide](authoring-kit/docs/DIRECTORS_GUIDE.md) walks you through your first one,
and the [authoring guide](authoring-kit/docs/START_HERE.md) takes you from there.

## Privacy

Press **Ctrl+D** (**Cmd+D** on a Mac) to open
the **Transparency Pane**, a live view backstage. It shows:

- **what the AI was told,** and what it said back
- **what a character is remembering** as they speak
- **every file** the app opens
- **every time it goes online,** such as to download an AI model

There are no accounts and no tracking, and your stories, conversations and memories are never
uploaded.

## For developers

The app is Rust and Svelte on [Tauri](https://tauri.app). To build it yourself, see
[BUILDING.md](guides/BUILDING.md). To contribute, see [CONTRIBUTING.md](.github/CONTRIBUTING.md).
