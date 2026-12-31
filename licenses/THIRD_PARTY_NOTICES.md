# Third-Party Notices

Agentic Story is licensed under the MIT License. See `LICENSE` at the
repository root.

This file lists third-party code, formats, and binaries that are included in,
adapted by, or shipped with Agentic Story. Third-party material remains under
its original license.

## Incorporated or Adapted Code

### Memvid

- Source: https://github.com/memvid/memvid
- License: Apache License 2.0
- Upstream package: `memvid-core`
- Upstream version referenced: `2.0.139`
- Used in: `src-tauri/src/memory/`

Agentic Story adapts Memvid's MV2 storage design and portions of its Rust
storage implementation for the local memory engine. The adapted areas include
the MV2 file format, frame model, header/footer codecs, table-of-contents
handling, time index handling, write-ahead log behavior, crash recovery
patterns, and embedding helper patterns.

Agentic Story changes this code substantially for interactive narrative use:
document-ingestion features are removed, the schema is narrowed to story and
character memory, and Agentic Story-specific query, recall, director, and
dialogue storage layers are added.

Relevant Agentic Story source files include:

- `src-tauri/src/memory/mod.rs`
- `src-tauri/src/memory/text_embed.rs`
- `src-tauri/src/memory/frame/`
- `src-tauri/src/memory/format/`
- `src-tauri/src/memory/engine/`

The source files adapted from Memvid include comments identifying the relevant
Memvid reference module where practical.

### Ink / inkjs

- Ink source: https://github.com/inkle/ink
- inkjs source: https://github.com/y-lohse/inkjs
- License: MIT
- Used in: `src/lib/ink/` and `packages/inkjs-async/`

Agentic Story includes and modifies Ink/inkjs code to support async external
functions and Agentic Story-specific runtime integration.

Preserved license files:

- `src/lib/ink/LICENSE`
- `packages/inkjs-async/LICENSE.md`

Modification notes are tracked in `src/lib/ink/MODIFICATIONS.md`; every
changed site in the code carries an "Agentic Story extension" comment.

## Statically Linked Libraries

### FFmpeg

- Source: https://ffmpeg.org (git mirror: https://github.com/FFmpeg/FFmpeg)
- Version: the exact upstream tag pinned in `src-tauri/FFMPEG_VERSION`
  (currently `n8.1.2`). The source is **unmodified** — we build it as-is with
  a restricted configuration.
- License: **LGPL-2.1-or-later.** The build enables no `--enable-gpl`,
  `--enable-nonfree`, or `--enable-version3` components; the build script
  aborts unless FFmpeg's configure reports "License: LGPL version 2.1 or
  later". Only FFmpeg-native decoders are enabled (no external codec
  libraries).
- Linkage: statically linked into the application binary, decode-only
  (libavcodec, libavformat, libavutil, libswscale, libswresample), via the
  `ffmpeg-next` Rust crate.
- License text: `licenses/LGPL-2.1.txt` (also shipped inside release bundles).

**Relinking (LGPL §6):** the complete application source code is published
under the MIT license, and the exact FFmpeg build recipe — configure flags
included — is `scripts/build-ffmpeg.sh`. Anyone can obtain the FFmpeg source
at the pinned tag, modify it, rebuild it with that script, and relink the
application by building from source. This satisfies the LGPL's requirement
that users be able to modify the library and relink the combined work.

### zlib (Windows builds only)

- Source: https://zlib.net (git mirror: https://github.com/madler/zlib),
  version pinned in `scripts/build-ffmpeg.sh` (`ZLIB_VERSION`)
- License: zlib License
- Linkage: statically compiled into Windows artifacts as an FFmpeg
  dependency (PNG decoding). macOS and Linux builds link the system zlib.

### rav1d (AV1 decoder — AVIF image analysis)

- Source: https://github.com/memorysafety/rav1d (crate `rav1d`, version in
  `src-tauri/Cargo.lock`) — the Rust port of dav1d. Unmodified; built
  without its assembly (pure Rust).
- License: BSD-2-Clause — Copyright © 2018-2019, VideoLAN and dav1d authors;
  Copyright © 2023-2024, VideoLAN, dav1d authors, and Internet Security
  Research Group. All rights reserved. Redistributions in binary form must
  reproduce this notice, the conditions and the disclaimer in the crate's
  `COPYING` file.
- Used in: `src-tauri/src/media/avif.rs` (decoding AVIF stills for CLIP/VLM).

### avif-parse (AVIF container parser)

- Source: https://github.com/kornelski/avif-parse (crate `avif-parse`)
- License: MPL-2.0. Unmodified; its source is available at the link above
  and on crates.io.
- Used in: `src-tauri/src/media/avif.rs`.

## Bundled Executables and Runtime Libraries

### llama.cpp (`llama-server` and its libraries)

- Source: https://github.com/ggml-org/llama.cpp
- Version: the upstream release tag pinned in `src-tauri/LLAMA_VERSION`.
- License: MIT (full text below).
- Shipped as: the **unmodified** prebuilt release binaries published by the
  llama.cpp project for that tag — `llama-server` plus its llama/ggml/mtmd
  shared libraries (and, on Windows, the CUDA and/or Vulkan ggml backends) —
  bundled beside the application, which runs it as a separate local process.
  Agentic Story does not compile or modify llama.cpp.

```
MIT License

Copyright (c) 2023-2026 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The llama.cpp binaries include libraries vendored in its `vendor/` directory,
each under its own license (as of the pinned release):

- cpp-httplib — Copyright (c) Yuji Hirose — MIT
- nlohmann/json — Copyright (c) 2013-2025 Niels Lohmann — MIT
- stb (stb_image) — Sean Barrett — MIT or public domain (choice)
- miniaudio — David Reid — public domain or MIT-0 (choice)
- subprocess.h (sheredom) — public domain (The Unlicense)
- xxHash — Copyright (C) 2012-2023 Yann Collet — BSD 2-Clause
- rotate-bits — Copyright (c) 2021 William Casarin — MIT
- SHA-1 (Steve Reid) and SHA-256 (Igor Pavlov) — public domain

The MIT and BSD notices above apply to those components; their full license
texts are in the llama.cpp source at the pinned tag (`vendor/`, `licenses/`).

### NVIDIA CUDA runtime (Windows CUDA builds only)

- Files: the CUDA runtime and cuBLAS DLLs (`cudart`, `cublas`, `cublasLt`)
  from the llama.cpp release's `cudart` archive for the pinned tag.
- License: NVIDIA CUDA Toolkit End User License Agreement
  (https://docs.nvidia.com/cuda/eula/), which lists these runtime libraries
  as redistributable with an application. They are NVIDIA's property,
  unmodified, and remain under NVIDIA's terms.

### Microsoft Visual C++ runtime (Windows builds only)

- Files: the app-local MSVC runtime DLLs (`msvcp140`, `vcruntime140`, …)
  copied from the Visual Studio redistributable folder.
- License: Microsoft Visual Studio license terms ("Distributable Code").
  Unmodified; they remain under Microsoft's terms.

## Models, Tooling, and External Binaries

Models, GPU runtimes, and other external binary dependencies may carry their
own licenses. Distribution builds should include the applicable license text
and notices for any bundled binary or model artifact.
