# Agentic Story — User Guide

Agentic Story is an AI storytelling app that runs entirely on your device.
There is no account. Once your AI models are downloaded, you don't need an
internet connection, and nothing you write or say leaves your computer.

This guide is for playing. If you're comfortable editing settings files or
replacing programs, there is also an [Advanced Guide](USER_GUIDE_ADVANCED.md).

---

## Contents

1. [System Requirements](#system-requirements)
2. [First Launch](#first-launch)
3. [Downloading a Model](#downloading-a-model)
4. [Playing a Story](#playing-a-story)
5. [Choosing a Character](#choosing-a-character)
6. [Your User Folder](#your-user-folder)
7. [Privacy and the Transparency Pane](#privacy-and-the-transparency-pane)
8. [Troubleshooting](#troubleshooting)

---

## System Requirements

The app runs an **AI model** on your own computer. A model is a large file that
does the writing. Bigger models write better, and need more memory.

| | Minimum | Recommended | Best |
|---|---|---|---|
| **PC with a graphics card** | 8 GB VRAM and 16 GB RAM | 16 GB VRAM and 32 GB RAM | 24 GB VRAM and 64 GB RAM |
| **Apple Silicon / unified memory** | 16 GB | 32 GB | 64 GB |
| **Disk space** | 20 GB free | 40 GB free | 40 GB free |
| **OS** | macOS 13.4 on Apple Silicon; Windows 10 or 11 (x64 or Arm); Linux x64 (Ubuntu 22.04 or newer) | Latest (macOS 26 or newer) | Latest (macOS 26 or newer) |

**RAM** is your computer's main memory. **VRAM** is the graphics card's own
memory. Macs and some PCs have **unified memory**: one pool that does both jobs.

**What to expect:**

- **Minimum:** the app uses a smaller model, Gemma 4 E4B.
- **Recommended:** the app uses Gemma 4 26B, the model the showcase story and
  *Sarah's Corner* were written for, in one of its smaller sizes.
- **Best:** a larger size of Gemma 4 26B fits completely, and characters answer
  in a second or two.

An 8 GB graphics card with 32 GB of RAM also runs the smallest size of Gemma 4
26B, with replies taking a few seconds.

### Windows with an NVIDIA graphics card

**Install the latest NVIDIA driver first.** The app needs driver **620 or
newer**, GeForce or Studio. Get it from
[nvidia.com/drivers](https://www.nvidia.com/drivers) or the NVIDIA app. With an
older driver, the AI may run slowly or not at all. The app checks at startup
and tells you if the driver is too old or missing.

### Mac

**We recommend macOS 26 or newer.** Every Apple Silicon Mac can run it, and
voice input needs it. Versions back to 13.4 may work, but we haven't tested
them. If something goes wrong on an older version, try updating macOS first, or
[open an issue](#i-want-to-report-a-bug) and say which version you have. Intel
Macs are not supported.

### What we've tested

- Macs with Apple Silicon, 32 and 64 GB
- Windows x64: RTX 2080 Super 8 GB with 32 GB of RAM, RTX 5080 16 GB, RTX 5090 32 GB
- Windows on Arm: NVIDIA RTX Spark

The Linux version hasn't been tested on a desktop yet.

If you run it on something else, we'd love to hear how it goes.

---

## First Launch

**If your computer blocks the app,** see
[macOS: "Apple cannot verify this app"](#macos-apple-cannot-verify-this-app) or
[Windows: "Windows protected your PC"](#windows-windows-protected-your-pc). The
warning appears because the app isn't signed with Apple or Microsoft.

The first time it opens, the app asks whether it may contact Hugging Face, a
public website for AI models, to download what it needs.

**Yes** checks what fits your computer. Nothing is downloaded yet. The next
screen lists the models and their sizes:

| Model | What it does | Size |
|---|---|---|
| **Chat model** | Writes what the characters say. Needed to play. | 4–22 GB, depending on your computer |
| **Memory search** | Lets characters find what was said earlier, beyond the last few lines. Optional. | about 128 MB |
| **Image search** | Picks the picture that fits a scene. Optional. | about 1.1 GB |

The best chat model size for your computer is already selected. **More options**
shows the other sizes. Untick anything you don't want, check the total, and
press **Download**.

You can close the screen while the downloads run. A story can start once they
finish. Until then, you can fill in Your Stable Identity, set the text size and
your controller in Settings, or look through the stories and characters.

**No** (or **Not now** on the second screen) downloads nothing. You can come
back to this screen later: open the **Model Manager** and click
**Guided setup…**.

**You download each model once.** After that, the app works fully offline.

### If you skip a model

You need a chat model to play, but the other two are optional:

- Without **memory search**, characters only see the most recent lines.
- Without **image search**, stories can't pick pictures by description.

When you press **Play**, the app tells you which of these is missing and offers
**Download**, **Play anyway** or **Cancel**. After **Play anyway**, it doesn't
ask again until you restart the app.

You don't lose memories by playing without memory search. If you install it
later, the app catches up in the background the next time you start a story.

---

## Downloading a Model

The first-launch screen picks a model for you, so you can skip this section
until you want a different one. Models are managed in the **Model Manager**. Open
it from the **File** menu on Windows and Linux, or the **Agentic Story** menu on
a Mac.

### Which size to choose

The same model comes in several sizes. Smaller sizes are more compressed: they
need less memory, and the writing is a little rougher. The size is given in
bits, and a higher number is better and larger. The app marks the one it
suggests as **Recommended**.

| Model | Graphics card + RAM | Unified memory | What to expect |
|------|-----------|---------|----------|
| Gemma 4 E4B, 4–8 bit | 8 GB VRAM, 16 GB RAM | 16 GB | Good dialogue, fast replies |
| Gemma 4 26B, 3-bit | 8 GB VRAM, 32 GB RAM | 32 GB | Excellent dialogue. Replies take a few seconds. Labelled **Heavily compressed**, but still a better experience than E4B |
| Gemma 4 26B, 4–5 bit | 8–16 GB VRAM, 48–64 GB RAM | 48 GB | As above, with more room to spare |
| Gemma 4 26B, 6-bit | 24 GB VRAM, 64 GB RAM | 64 GB | The best quality, and fast |

Each size has a label that says how well it suits your computer. The exact words
differ a little between screens:

- **Fits:** runs well. A size that keeps most of itself on the graphics card
  and a small part in RAM also reads "Fits": it plays fast.
- **Fits — slower:** too big for the graphics card alone, with a large part of
  it running from RAM. It works, but replies take longer.
- **Tight** or **May not fit — RAM:** should load, with little memory left for
  anything else.
- **Won't fit:** hidden until you ask to see more sizes.

### Using a different chat model

1. In the Model Manager, find **Chat Model** and open **Download another model**.
2. Paste the model's Hugging Face link and click **Show sizes**. No link? Click
   **See the recommended model**.
3. Pick a size and download it.
4. Choose it under **Current chat model**.

The current chat model is used for every story that doesn't name one of its own.
To use it everywhere, turn on **Use one chat model for every story**. To change
the model for a single story, right-click the story on the main screen and
choose **Play with a different model…**.

### When you need the image analysis model

Only if you add **your own pictures** to a story or character. This model writes
a short description of each picture so the app knows when to show it. The
stories and characters that come with the app already have descriptions.

The app offers it the first time it finds pictures without a description. If
your chat model can read images, you only need a small add-on for it (about
1 GB). Otherwise the app suggests a separate model that fits your computer. Your
pictures are never uploaded.

### How long downloads take

A 4 GB model takes a few minutes on a fast connection. A 20 GB model can take
20–40 minutes. You can press **Cancel** in the Model Manager and continue later
with **Resume download**.

Models come from [Hugging Face](https://huggingface.co). If you download one
yourself, get the file whose name ends in `.gguf` and put it in the `models`
folder inside your [user folder](#your-user-folder).

---

## Playing a Story

1. Choose a story on the main screen.
2. Choose who plays each part, or keep the characters already chosen.
   - **Recommended cast** are characters the story was written around.
   - **Your cast** are parts for any character you like. The characters that
     suit a part are listed first.
   - Some stories hide a character behind a spoiler warning to keep them a
     surprise. You can still look, and swap them.
3. Press **Play**. The AI writes each reply as you go.
4. Read, then answer by typing. You can also use the word wheel, a circle of
   suggested replies (**Settings → Input → Dialogue Input**), or
   [your voice](#speaking-instead-of-typing) on a Mac.

Characters remember your choices and conversations the next time you play.

Any character can appear in any story. Their lines aren't written in advance, so
the same scene plays differently each time, and differently with another model
or computer.

### Speaking instead of typing

On macOS 26 or newer you can talk to a character. Turn on **Settings → Input →
Voice Input** and click **Save**. macOS asks for microphone permission once.
Then hold any of these, speak, and let go:

- the **🎤** button next to the text box
- the **Right Option** key, even while you're typing in the box
- **L2** on a game controller

Your words appear as you speak, and letting go sends them. If you say nothing,
nothing is sent. To check the text before it goes, turn off **Send When I Let
Go**.

Your speech is turned into text **on your own Mac**, by the same engine as
Apple's Dictation. It works offline, and the sound is never saved or uploaded.
If your Mac can't do this for your language, the microphone button doesn't
appear.

### Saving and continuing

The app saves by itself as you play, so you can quit at any time.

- The main screen has a **Continue** card that resumes your latest autosave.
- A story's own page shows **Continue** and **New Game** once it has saves.
  **Continue** lists the saves, and any chapters the story marked. **New Game**
  always starts fresh.
- To save yourself, open the **≡ menu → Save / Load** while playing. Each story
  has 10 slots. Saving waits while a character is speaking.

Good to know:

- A save always brings back the characters it was made with. Choosing a
  different character starts a new game.
- You can change models and keep your saves. Characters may just respond a
  little differently.
- When you load a save, a countdown in a scene starts again from the beginning.
  Timers that run through the whole story keep their remaining time.

Your saves are files in `userdata/saves/`, inside your
[user folder](#your-user-folder).

---

## Choosing a Character

Each character has a name, a backstory, a voice and boundaries. A character has
two parts:

- The **Soul** is what the writer wrote, and the character's images. The app
  never changes it.
- **Memories & Experiences** are what the character remembers of you and how
  they feel about you. They grow as you play.

To erase a character's memories and keep the Soul, open a story's page,
right-click the character there and choose **Reset…**.

### Adding characters

Some characters come with the app. To add one that someone shared with you, put
its folder in `characters/` inside your [user folder](#your-user-folder) and
restart the app.

You can also write your own with a text editor. Start with the
[Director's Guide](../authoring-kit/docs/DIRECTORS_GUIDE.md), and see
[Character files](../authoring-kit/docs/reference/characters/character-files.md)
for the format.

### Updating a character you downloaded

Copy the new version's files *into* the existing folder, so they merge. On
Windows, pasting the folder over the old one does this.

**On a Mac, don't choose Replace in Finder.** It deletes the old folder first,
including the character's memories of you.

Your own photos stay. If the update brought a new `image_vectors.bin`, the app
prepares your photos for image search again.

### Sharing a character

**Leave out the `memories` folder.** It holds what the character remembers about
you. Do include `image_vectors.bin`: with it, other players don't have to wait
while the app prepares the images.

You can rename a character's folder and keep their memories, but stories that
ask for the character by the old folder name won't find them.

---

## Your User Folder

Everything the app keeps is in one folder: models, stories, characters, saves
and settings. To open it, go to **Settings → Data → Content → Open User Folder**.

| OS | Default user folder |
|----------|----------|
| **Windows** | `C:\Users\<your name>\Documents\AgenticStory` |
| **macOS** | `~/Documents/AgenticStory/` |
| **Linux** | `~/Documents/AgenticStory/` |

Inside that folder:

```
models/          ← AI models
characters/      ← characters, each with its own memories of you
stories/         ← stories, each with its own story memory
userdata/        ← settings, saves, logs
authoring-kit/   ← how to write your own stories
```

### Sharing a story

Send the story's folder from `stories/`, and **leave out every `memories` folder
in it.** The one directly inside the story holds what was said in it and your
progress. If the story has its own `characters` folder, each character in it
has a `memories` folder of their own, with what they remember about you: leave
those out too. Do include `image_vectors.bin`.

The `memories` folders belong to the app. Don't keep your own pictures, sound
or video in one: the app doesn't use files it finds there.

### Don't edit the samples that came with the app

**Changes you make to them are lost, without a backup.** The first launch after
an app update replaces these files with the new version:

- the stories whose folder name starts with `_` (`_showcase`,
  `_sarah_street_corner`, `_debrief` and `_coach_workout`, with its coach, Reyes
  Mendez)
- the characters `aria_vale_base` and `sarah_baker_base`, with their images
- the `authoring-kit` folder and the file `character.schema.json`

If you delete one of these folders, the next launch puts it back. Files you add
next to them are left alone.

**To change a sample, make a copy:**

- **A story:** copy the folder to a new name without the `_`, such as
  `stories/my_street_corner/`. Then rename the `.ink` file inside to match
  (`my_street_corner.ink`), or the app won't find it.
- **A character:** copy the folder to a new name. If the `.toml` file inside is
  named after the old folder, rename it to `character.toml`.

### Keeping the folder on another drive or a NAS

Models take a lot of space, so you can keep the user folder on a second drive,
an external disk or a network share (a NAS):

1. Open **Settings → Data → Content → Change User Folder…**
2. Pick the folder.
3. Click **Restart Now**.

**Nothing is copied.** An empty folder starts out like a first launch, with only
the samples in it. To bring your models, stories and saves along, close the app
and copy them over yourself.

- **Use the folder from one computer at a time.** Two computers playing from it
  at once can damage saves and memories.
- **If the drive isn't connected at startup,** the app says it can't find the
  folder. Choose **Quit**, reconnect the drive, and start the app again.
  Everything is where you left it. **Make New Folder** starts over in the
  default place and leaves the missing folder alone. (On Windows the buttons may
  read **Cancel** to quit and **OK** to make a new folder.)
- **To go back,** click **Use Default Folder** in the same place in Settings. If
  you can't open the app, delete `user_folder.toml` from the default user
  folder. That small file holds the new location. When you choose **Make New
  Folder**, the app keeps the old setting as `user_folder.toml.old`.
- **On Windows,** a network path like `\\nas\share\AgenticStory` is more
  reliable than a drive letter, which may not be connected yet when the app
  starts.
- Large models load more slowly over a network.

To keep the whole app in one place, such as on an external drive, see
[Portable mode](USER_GUIDE_ADVANCED.md#portable-mode) in the Advanced Guide.

---

## Privacy and the Transparency Pane

Press **Ctrl+D** (**Cmd+D** on a Mac) to open the Transparency Pane. It shows
what the app is doing as it happens: every file it reads, everything it sends to
the AI model, and every reply that comes back.

**What the app never does:**

- Send your stories, conversations or media to any server
- Connect to the internet, except to download a model or check which sizes exist
  (each of these requests shows up in the pane)
- Collect usage statistics or crash reports
- Require an account or login

---

## Troubleshooting

### macOS: "Apple cannot verify this app"

The app isn't registered with Apple. To open it:

1. Try to open the app once, and close the warning.
2. Open **System Settings → Privacy & Security**, scroll down, and click
   **Open Anyway** next to the message about Agentic Story.
3. Confirm with your password if asked.

You only need to do this once. On macOS 14 and earlier, right-clicking the app
and choosing **Open** also works.

**If macOS says the app is damaged and must be deleted,** don't try to get
around it, for example with the `xattr` command. The download is corrupt, or the
app was changed after we built it. Delete it and download it again. If a
checksum was published with the download, compare it.

### Windows: "Windows protected your PC"

Click **More info**, then **Run anyway**. Windows shows this because the
installer isn't signed and Microsoft doesn't know it yet.

### Windows: "Smart App Control blocked part of this app"

Windows can block the parts of the app that use your graphics card, because they
aren't signed. The app still runs, but replies become very slow.

The only fix Windows offers is to turn Smart App Control off, in **Windows
Security → App & browser control → Smart App Control**.

**Before you do:** on Windows 11 updated in April 2026 or later, you can turn it
back on. On older versions, you can't without reinstalling Windows.

To see exactly what was blocked, see
[What Smart App Control blocked](USER_GUIDE_ADVANCED.md#what-smart-app-control-blocked).

### Replies are very slow

Try these in order:

1. **On Windows with an NVIDIA card,** install the
   [latest driver](#windows-with-an-nvidia-graphics-card).
2. Open **Settings → Data → AI Models → Advanced** and check that **Graphics Card Use**
   is `-1`, which means automatic. `0` turns the graphics card off. If you
   change it, click **Save** and restart the app.
3. Use a smaller model. Without a graphics card, Gemma 4 E4B feels much faster
   than a larger one. See
   [Using a different chat model](#using-a-different-chat-model).
4. In the same **Advanced** section, set **Faster Replies** to **Auto**, which
   is right for most people. See
   [Speedup models](USER_GUIDE_ADVANCED.md#speedup-models) for what it does.

### "Model Too Large" or "AI Engine Error"

The model needs more memory than your computer has free. **Pick a smaller model
in the window that appears** and click **Switch to selected model**. It lists
the models you've already downloaded, smallest first.

If this happens during a story, you continue from the latest autosave with the
new model. Your progress and the characters' memories are kept.

If you have no smaller model, download one in the
[Model Manager](#using-a-different-chat-model). To keep the same model, open
**Settings → Data → AI Models → Advanced** and try these in order. Click **Save** and
restart the app after each one:

1. Lower **Context Size**, which is how much text the AI can read at once.
2. Lower **Characters Ready at Once**.
3. Set **Graphics Card Use** to `-1`.

The error can appear even when your computer seems to have memory left. See
[Why a model runs out of memory](USER_GUIDE_ADVANCED.md#why-a-model-runs-out-of-memory).

### The model never finishes loading

There is no time limit on loading, so the app keeps waiting. A large model on a
slow or network drive can take a long time. If you don't want to wait, click
**Cancel**, then:

- try a [smaller model](#using-a-different-chat-model), or
- move your [user folder](#your-user-folder) to a faster drive.

If it still doesn't load, [report it](#i-want-to-report-a-bug) and include the
logs. To look for the cause yourself, see
[Reading the engine log](USER_GUIDE_ADVANCED.md#reading-the-engine-log).

### "llama-server not found"

Part of the app is missing: the program that runs the AI model. The download was
probably damaged. Download the app again and reinstall it.

You can also
[add that program yourself](USER_GUIDE_ADVANCED.md#how-to-upgrade-the-engine).

### The story is looping or behaving strangely

Open **Settings → Data → Images & Memory**. Under **Clear Story Memory**, find the
story and click **Clear**, or click **Clear All Stories**. The app asks you
to type `delete` first. This erases the story's own
record of your conversations, so it starts fresh. Your saves and the characters'
memories are kept.

To erase what a character remembers, open a story's page, right-click the
character there and choose **Reset…**. The app asks you to type `delete` first.
The character's Soul is never touched.

### "Last time, Agentic Story stopped unexpectedly"

The app crashed while it was working on a file, and this window names the file.

- Click **Skip** to leave that file out from now on. Everything else in the
  story or character works normally.
- Click **Keep them** if you closed the app yourself, for example while it was
  going through a lot of images. The file is probably fine.

To use a skipped file again, go to **Settings → Data → Skipped files** and click
**Remove**. If the window names a story, there is nothing to skip: a story only
runs when you press Play.

### A story or character says "... is a symbolic link"

One of its files is only a pointer to a file somewhere else on your computer.
The app doesn't follow these, because a downloaded story could use one to show
you the contents of a private file. Replace the link with a copy of the real
file.

This applies to a story's `.ink` file and a character's `.toml` file. A whole
story or character *folder* may be a link.

### Is there a newer version?

The app never checks by itself. Choose **Help → Check for a New Version…** in
the menu bar to open the download page in your browser. Compare the newest
version there with yours, in **Help → About Agentic Story** (on a Mac,
**Agentic Story → About Agentic Story**). An app you built yourself doesn't have
the **Check for a New Version…** item.

### I want to report a bug

Open an issue at the project's GitHub repository. Include the **Agentic Story**
version and the **AI engine** version. Both are in **Help → About Agentic Story**
(on a Mac, **Agentic Story → About Agentic Story**).

Two things help a lot:

1. A screenshot of the Transparency Pane (Ctrl+D, or Cmd+D on a Mac) from when
   it happened.
2. The log files. Go to **Settings → Data → Logs → Go to Logs Folder** and attach
   `app.log`, `llama-server.log` and, if it's there, `llama-server.log.1`.

**The logs and the Transparency Pane contain story text and your own lines.**
Read them before you share them. They stay on your computer until you do.
