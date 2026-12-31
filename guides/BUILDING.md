# Building Agentic Story from source

Source code is only needed for development. To play, [download a packaged version](../README.md#get-started).

| Platform | Build status |
|---|---|
| macOS, Apple Silicon | Builds and runs (`scripts/build-mac.sh`). macOS 26 recommended; the app's minimum is 13.4 |
| Windows x64 | Builds and runs (`scripts/build-windows.ps1`) |
| Windows on Arm (ARM64) | Builds and runs (`scripts/build-windows.ps1`) |
| Linux x64 | `scripts/build-linux.sh` and the release workflow; not yet verified on a Linux desktop (see [Linux](#linux-x64)) |
| macOS, Intel | Not supported |

**What the build fetches by itself** (don't install these yourself):

- **llama.cpp**: the prebuilt release pinned in `src-tauri/LLAMA_VERSION`. You never compile llama.cpp.
- **ONNX Runtime** (image search): downloaded and statically linked by the `ort` crate. Don't
  install a system ONNX Runtime or set `ORT_LIB_PATH`; either one switches to dynamic linking.
- **FFmpeg**: built from source by `scripts/build-ffmpeg.sh` as a minimal decode-only, static,
  LGPL build into `src-tauri/vendor/`. The first build takes about 10 minutes; later builds
  reuse it.
- **CUDA runtime** (Windows): comes from llama.cpp's release archive. No CUDA Toolkit needed.
- **mdBook** (the offline authoring docs bundled in the app): installed with `cargo install` on
  the first build if it's missing.

The build scripts produce **unsigned** apps; this project never code-signs. See
[Install an unsigned build](#install-an-unsigned-build) below.

**Local builds are for testing.** The build scripts make a real release build (installer
included) so you can test it on your own machine. A binary you build yourself can contain
paths from your machine, such as your user folder (compilers record source locations), so
don't redistribute it. Published installers are built only by the release workflow
(`.github/workflows/release.yml`) on GitHub's build machines, for macOS Apple Silicon,
Windows x64, Windows on Arm and Linux x64. Running that workflow by hand from the Actions
tab builds every platform and keeps the installers as downloadable artifacts, without
publishing a release.

## macOS (Apple Silicon)

Install the tools once:

```bash
xcode-select --install                   # Command Line Tools are enough
# Homebrew: https://brew.sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
brew install node pnpm pkg-config ffmpeg # Node 20+, pnpm 9; ffmpeg is only for dev builds
```

Then, from the repo root:

```bash
pnpm install
./scripts/build-mac.sh       # release: .app + DMG
pnpm tauri dev               # development (never bare `pnpm dev`: it has no app shell)
```

`build-mac.sh` stages the pinned llama-server, builds the vendored FFmpeg, and writes the app
and DMG to `src-tauri/target/aarch64-apple-darwin/release/bundle/`. Run it once before
developing too: `pnpm tauri dev` uses the llama-server it stages (with nothing staged, it falls
back to a `llama-server` on your `PATH`). Dev builds link Homebrew's FFmpeg. To link the
vendored one exactly as releases do:

```bash
PKG_CONFIG_PATH="$PWD/src-tauri/vendor/ffmpeg-aarch64-apple-darwin/lib/pkgconfig" \
  pnpm tauri dev -- --features static-media
```

Dictation needs a small native helper that only builds with full Xcode and the macOS 26 SDK.
`build-mac.sh` builds and bundles it when that SDK is present and says so at the end;
without it the app is built without the helper, dictation reports itself unavailable, and
everything else works. For development, build it on its own with
`bash scripts/build-speech-bridge.sh`.

## Windows (x64 and ARM64)

Install the tools once. Run the Visual Studio line in an **elevated** PowerShell; on ARM64,
replace `VC.Tools.x86.x64` with `VC.Tools.ARM64`:

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --override "--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.VC.Tools.x86.x64 --add Microsoft.VisualStudio.Component.Windows11SDK.26100 --add Microsoft.VisualStudio.Component.VC.Llvm.Clang --add Microsoft.VisualStudio.Component.VC.Llvm.ClangToolset --includeRecommended"
winget install --id Rustlang.Rustup --exact --source winget
winget install OpenJS.NodeJS.LTS   # Node 20 or newer; 24 LTS verified
winget install Git.Git
npm install -g pnpm@9
winget install --id MSYS2.MSYS2 --exact --source winget
C:\msys64\usr\bin\bash.exe -lc "pacman -Syu --noconfirm"     # run it twice
C:\msys64\usr\bin\bash.exe -lc "pacman -S --needed --noconfirm make diffutils perl nasm"
winget install --id bloodrock.pkg-config-lite --exact --source winget
```

On ARM64, winget installs the native ARM64 build of each tool by itself. Two lines change.
`nasm` is x64-only, so leave it out of the `pacman` line. Instead of pkg-config-lite (an x86
program that runs emulated), install MSYS2's native pkgconf; the build script picks it up:

```powershell
C:\msys64\usr\bin\bash.exe -lc "pacman -S --needed --noconfirm make diffutils perl mingw-w64-clang-aarch64-pkgconf"
```

If Build Tools are already installed, `winget` won't add components. Add the two
`VC.Llvm.Clang*` components in the Visual Studio Installer instead: the build needs
`libclang.dll`, and on ARM64 also `clang.exe`. Any recent Windows 10/11 SDK works: the line
above installs 26100, and 22621 has also been verified. You don't need a separate LLVM, CMake,
CUDA Toolkit or Vulkan SDK. Open a **new** terminal afterwards so the new tools are on `PATH`.

Then, from the repo root:

```powershell
pnpm install
powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1        # release: NSIS + MSI
powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -Dev   # development
```

The script detects x64 or ARM64. It stages the pinned llama.cpp runtime: on x64 both the CUDA
and Vulkan backends (llama.cpp picks CUDA on NVIDIA, Vulkan otherwise); on ARM64 CUDA when
`nvidia-smi` exists, Vulkan otherwise. It builds the vendored FFmpeg on the first run and
writes the installers to `src-tauri\target\<triple>\release\bundle\`. For development, run it
with `-Dev` the first time and after `src-tauri/LLAMA_VERSION` changes. In between,
`pnpm tauri dev` works on its own: it finds the FFmpeg and Clang that the script set up.
`-Backend vulkan|cuda|cpu` stages a single backend; `-Clean` re-downloads llama.cpp.

The test scripts need Git's `bash` and `sh`. Git for Windows' default install puts only
`Git\cmd` on `PATH`, and `bash` then resolves to the WSL launcher. Add
`C:\Program Files\Git\bin` to your user `PATH` **ahead of** `WindowsApps`, open a new terminal,
and check that `where.exe bash` lists Git's `bash.exe` first.

## Linux x64

Install the tools once (Ubuntu 22.04 or newer; other distributions need the same packages
under their own names), plus Rust, Node 20+ and pnpm 9:

```bash
sudo apt-get install -y build-essential curl libwebkit2gtk-4.1-dev libappindicator3-dev \
  librsvg2-dev libgtk-3-dev libudev-dev libssl-dev libvulkan1 patchelf pkg-config nasm zlib1g-dev
```

Then, from the repo root:

```bash
pnpm install
./scripts/build-linux.sh     # release: .deb, .rpm and .AppImage
```

`build-linux.sh` stages the pinned llama-server together with its shared libraries (the
packages install them beside it), builds the vendored FFmpeg, and writes the packages to
`src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/`. The release workflow runs the
same staging step (`./scripts/build-linux.sh --stage-only`). For `pnpm tauri dev`, copy the
llama.cpp archive's `llama-server` and all its `.so` files into your `models/` folder (see
[Keeping the AI engine current](USER_GUIDE_ADVANCED.md#keeping-the-ai-engine-current)): ggml
finds its backends only beside the binary.

No Linux build has been verified on a Linux desktop yet. Reports from anyone who tries this
are welcome.

## Tests

```bash
pnpm check          # Svelte/TypeScript
pnpm test           # unit tests
pnpm test:stories   # compiles every story + playthroughs + the strict Ink audit
pnpm test:rust      # Rust tests
```

`pnpm test:rust` needs FFmpeg. On Windows it uses the vendored one, which any
`build-windows.ps1` run builds. To run `cargo` directly there, set the paths yourself:

```powershell
$env:PKG_CONFIG_PATH = "$PWD\src-tauri\vendor\ffmpeg-x86_64-pc-windows-msvc\lib\pkgconfig"   # aarch64-pc-windows-msvc on ARM64
$env:LIBCLANG_PATH = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\x64\bin'   # Llvm\ARM64\bin on ARM64
# ARM64 only: ring needs clang.exe itself on PATH
#   $env:Path = "$env:LIBCLANG_PATH;$env:Path"
# ARM64 with MSYS2's pkgconf: $env:PKG_CONFIG = 'C:\msys64\clangarm64\bin\pkg-config.exe'
cargo test --manifest-path src-tauri/Cargo.toml --features static-media
cargo test --manifest-path src-tauri/tests-standalone/Cargo.toml
```

## Install an unsigned build

- **macOS:** drag the app to Applications and try to open it once. Then open
  **System Settings → Privacy & Security** and click **Open Anyway** (on macOS 14
  and earlier, right-click the app → **Open** also works).
- **Windows:** SmartScreen says "Windows protected your PC". Click **More info** →
  **Run anyway**.
