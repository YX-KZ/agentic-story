# Agentic Story — Advanced Guide

For people who are comfortable editing files and replacing programs. Nothing
here is needed to play: the app works without any of it. For everything else,
see the [User Guide](USER_GUIDE.md).

---

## Contents

1. [Customizing Models](#customizing-models)
   - [How the app picks a model size](#how-the-app-picks-a-model-size)
   - [Choosing the image analysis model](#choosing-the-image-analysis-model)
   - [Using a different memory model](#using-a-different-memory-model)
2. [Keeping the AI Engine Current](#keeping-the-ai-engine-current)
   - [What version is bundled?](#what-version-is-bundled)
   - [How to upgrade the engine](#how-to-upgrade-the-engine)
3. [Portable Mode](#portable-mode)
4. [Troubleshooting Details](#troubleshooting-details)
   - [What Smart App Control blocked](#what-smart-app-control-blocked)
   - [Why a model runs out of memory](#why-a-model-runs-out-of-memory)
   - [Speedup models](#speedup-models)
   - [Reading the engine log](#reading-the-engine-log)
   - [Crash notes and skipped files](#crash-notes-and-skipped-files)

---

## Customizing Models

Your model choices are kept in `userdata/models.yml`, in your
[user folder](USER_GUIDE.md#your-user-folder). The Model Manager writes it for you when
you pick a different image analysis model. Models you never changed follow the app's
defaults, so updates bring you improved ones. Models you did change are kept.

You can also edit the file by hand, for example to replace the instructions the image
analysis model gets for each picture, or to add a token for private Hugging Face repos.
Every option is there, commented out, with an explanation. The commented `prompt:` under
`vlm:` is the app's built-in prompt, so you can uncomment it and edit from there.

Uncomment what you need, then reopen the Model Manager. Changes under `clip:` and
`text_embedding:` need an app restart.

You can share the file to share your setup. **Take out your `hf_token` first** if you
added one: it is a key to your Hugging Face account.

The size of the chat model you picked is not in this file. It's in
`userdata/settings.json`, because the right size depends on the computer.

### How the app picks a model size

Models are GGUF files, published in several quantizations: the same model stored with
fewer or more bits per weight. The app recommends one per computer:

1. A size you already have comes first, starting with one that has run well here.
2. Otherwise, the widest size up to 6 bits per weight that fits your graphics card.
3. Otherwise, the widest size up to 6 bits that runs with part of the model in system
   RAM. Gemma 4 26B can do this because it is a mixture-of-experts model: its expert
   layers can run from RAM while the rest stays on the graphics card.

It never recommends less than 3 bits. If no size of Gemma 4 26B suits the computer, the
app offers Gemma 4 E4B instead. Larger sizes stay listed for anyone who knows their
machine can take them.

With 32 GB of RAM and an 8 GB card, the 4-bit size of Gemma 4 26B reads
**May not fit — RAM**. A 16 GB card holds more of the model, so less of it has to go
into RAM.

### Choosing the image analysis model

The image analysis model (a vision model) writes the description of each picture you add.
Unless you pick one in the Model Manager, the app uses the best one you have installed. If
you already have a Gemma 4 chat model that suits the job, the app uses that and downloads
only its image reader (the `mmproj` file).

Larger models follow the description rules more closely, such as framing and which way a
person faces or looks. You can also write or edit any description by hand: it's the `.txt`
file with the same name as the picture.

When an app update brings a new default image analysis model, the Model Manager offers it
and lets you keep your current one. Old model files are only removed when you click
**Remove old models**.

### Using a different memory model

The default memory model (BGE-small) works best with English. If you play in another
language, or want to try another model, describe it under `text_embedding:` in
`models.yml` and restart the app. You can name a model the app knows
(`qwen3-embedding-0.6b`, `embeddinggemma-2`) or describe any ONNX embedding model:

```yaml
text_embedding:
  model: my-multilingual-model
  model_path: embeddings/my-model/model.onnx
  tokenizer_path: embeddings/my-model/tokenizer.json
  dimension: 768
  pooling: mean          # cls, mean or last_token
  query_prefix: "query: "
  document_prefix: "passage: "
```

Put the two files in your `models` folder at the paths you name. Both paths are required,
also for a model the app knows. The file's own comments list every option.

**Your memories are never changed by this.** They are stored as text, and only the search
index beside them depends on the model. After a switch, the app makes that index again in
the background the next time you start a story, and the Transparency Pane shows it.
Switching back does the same. If the description has a mistake, the app uses the default
model and says why in the Transparency Pane.

Image descriptions are searched with the same model, so those are indexed again too.
Folders you got from someone else keep the vectors their author shipped, for players on
the default model.

---

## Keeping the AI Engine Current

Agentic Story bundles a specific version of **llama-server**, the engine that runs the
language model. New AI models are released often, and some need a newer engine to work. You
don't have to wait for an app update to get it.

### What version is bundled?

**Help → About Agentic Story** (on a Mac, **Agentic Story → About Agentic Story**)
shows it as **AI engine (llama.cpp build)**. Compare it with the
[llama.cpp releases page](https://github.com/ggml-org/llama.cpp/releases).

### How to upgrade the engine

1. Go to [github.com/ggml-org/llama.cpp/releases](https://github.com/ggml-org/llama.cpp/releases).
2. Find the latest release (for example `b12242`). Download the archive for your platform:

   | Platform | File to download |
   |----------|-----------------|
   | macOS Apple Silicon | `llama-b{N}-bin-macos-arm64.tar.gz` |
   | Windows x64 | `llama-b{N}-bin-win-cuda-13.5-x64.zip` **and** `cudart-llama-bin-win-cuda-13.5-x64.zip`, plus `ggml-vulkan.dll` from `llama-b{N}-bin-win-vulkan-x64.zip` (keeps AMD / Intel GPUs working). CUDA 13.5 needs NVIDIA driver 620 or newer |
   | Windows on Arm, NVIDIA (RTX Spark) | `llama-b{N}-bin-win-cuda-13.5-arm64.zip` **and** `cudart-llama-bin-win-cuda-13.5-arm64.zip`. Needs NVIDIA driver 620 or newer |
   | Windows on Arm, other GPUs | `llama-b{N}-bin-win-vulkan-arm64.zip` |
   | Linux | `llama-b{N}-bin-ubuntu-vulkan-x64.tar.gz` |

3. Open the archive and copy **everything in it** into the `models` folder in your
   [user folder](USER_GUIDE.md#your-user-folder): `llama-server` (or `llama-server.exe`)
   **plus all the library files next to it** (`.dll` on Windows, `.dylib` on macOS, `.so`
   on Linux). For a CUDA download, also copy the files from the `cudart-…` archive.
   `llama-server` won't start on its own, because the engine itself is in those library
   files.
4. Restart the app. It uses the engine in your `models` folder instead of the bundled one.

**To go back to the bundled version,** delete `llama-server` and the library files you
copied from your `models` folder, then restart.

**If your user folder is on a shared drive,** anyone who can write to its `models` folder
can choose the program the app runs. Only share it with people you trust. The `models`
folder is the only place the app looks for your own engine.

> **Why Vulkan on Linux?**
> One Vulkan build works on NVIDIA, AMD and Intel Arc cards. It uses your graphics driver's
> Vulkan support, which on Ubuntu can mean installing `libvulkan1` and
> `mesa-vulkan-drivers`. If you have an NVIDIA card and want CUDA instead, check the same
> release page for a CUDA build. (The Windows x64 app already bundles both: CUDA on NVIDIA,
> Vulkan on AMD and Intel Arc.)

---

## Portable Mode

Portable mode keeps the app and all its files in one place, for example on an external
drive. To turn it on, create a folder named `userdata` in the same directory as the app's
program file. That directory then becomes your user folder, with `characters/`, `stories/`
and `models/` beside the app.

- Existing files are not moved. Copy them over yourself, with the app closed.
- The user-folder setting in **Settings → Data → Content** is ignored.
- The sample stories and characters are not added.
- It's meant for Windows. On macOS the program file is inside the sealed app bundle, which
  shouldn't be modified.

---

## Troubleshooting Details

The fixes are in the User Guide's [Troubleshooting](USER_GUIDE.md#troubleshooting) section.
This is the background.

### What Smart App Control blocked

With Smart App Control on, Windows can block the app's graphics-card libraries because they
are unsigned. The AI engine then falls back to the CPU. To list what was blocked, run this
in PowerShell:

```powershell
Get-WinEvent -LogName 'Microsoft-Windows-CodeIntegrity/Operational' | ? Id -eq 3077 | Select TimeCreated, Message | Format-List
```

The fix: [Smart App Control](USER_GUIDE.md#windows-smart-app-control-blocked-part-of-this-app).

### Why a model runs out of memory

The app catches this when a model loads (a quick test runs before the load counts as
successful) and during a story. The engine's raw output is in the Transparency Pane and in
`llama-server.log`.

The error normally means the engine's complete memory request did not fit, even if macOS
Memory Pressure is green and Activity Monitor shows only a few gigabytes for
`llama-server`. The total has several separate parts:

- the model itself (its weights)
- memory reserved on the graphics side (Metal, on a Mac)
- the space kept for each character's conversation
- working space for the computation

For example, a 17 GB model file on a Mac with 24 GB of unified memory leaves little room
once macOS, the app, the context and several characters are counted.

That is why lowering **Context Size** and **Characters Ready at Once** helps. Leave
**Graphics Card Use** at `-1`, so the engine can fit the model itself. A positive number
puts that many layers of the model on the graphics card. `0` is a useful test, but it is
much slower and still needs enough memory.

The fix: ["Model Too Large"](USER_GUIDE.md#model-too-large-or-ai-engine-error).

### Speedup models

Some model downloads include a small companion "speedup model" (sometimes labelled MTP). It
guesses several words ahead, so the real model has fewer full passes to make. The dialogue
is the same either way.

**Settings → Data → AI Models → Advanced → Faster Replies** controls it. **Auto** turns it on
everywhere except on Macs. Story dialogue is hard to predict, and on Apple Silicon the
guessing costs more time than it saves: we measured about 18% slower. You can set it to
**On** to try it yourself.

It does nothing unless a matching speedup model is installed. The Transparency Pane reports
whether it was used each time a model loads.

### Reading the engine log

Everything the engine prints goes to `llama-server.log` in the logs folder
(**Settings → Data → Logs → Go to Logs Folder**). Its header shows which engine program ran
and with what arguments. The previous run is kept as `llama-server.log.1`. For a failed
load, the last lines are also in the Transparency Pane.

If a model never finishes loading, look at the end of the log:

- **Still loading layer by layer:** the disk is slow, or the model is too large.
- **The log just stops:** include it in a
  [bug report](USER_GUIDE.md#i-want-to-report-a-bug). Logs contain story text and your own
  lines, so read them first.

### Crash notes and skipped files

The app keeps a small note, `userdata/logs/in_progress.json`, of the file it is working on
whenever it decodes an image or video, reads photo metadata, loads a model or compiles a
story. If the app dies in the middle, the next launch reads that note and offers to skip
the file. Files you skip are listed in `userdata/skip_files.json`, and the app never
decodes or loads them again until you remove them from the list.

What to click:
["Last time, Agentic Story stopped unexpectedly"](USER_GUIDE.md#last-time-agentic-story-stopped-unexpectedly).
