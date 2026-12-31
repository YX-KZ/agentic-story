<#
.SYNOPSIS
  Build Agentic Story on Windows (x64 or ARM64 / RTX Spark), or run it in dev.

.DESCRIPTION
  Stages the native llama.cpp runtime the app needs, then builds the installer:
    - llama-server + its DLLs from the pinned llama.cpp release
      (src-tauri/LLAMA_VERSION), plus the CUDA runtime DLLs for the CUDA
      backends and ggml-vulkan.dll for cuda+vulkan (the x64 default)
    - the app-local MSVC C++ runtime (clean Windows on Arm installs lack it)

  Everything lands in src-tauri/binaries/windows-runtime/ and is mapped next to
  the app exe by a generated Tauri config, so the shared release config stays
  platform-neutral. Re-runs reuse the staged files unless versions change.

  FFmpeg is NOT downloaded. The app links our own decode-only static LGPL
  FFmpeg (scripts/build-ffmpeg.sh -> src-tauri/vendor/ffmpeg-<triple>).
  When it is missing this script builds it: it enters the
  MSVC dev env for this arch (vcvarsall x64/arm64) in a child cmd and runs
  build-ffmpeg.sh in an MSYS2 login shell that inherits it (MSYS2 at
  C:\msys64 or $env:MSYS2_ROOT, with make diffutils perl [+ nasm on x64]).
  It then points PKG_CONFIG_PATH at it and builds with --features static-media.
  Tool setup: guides/BUILDING.md, Windows.

  The installer it writes is a local build for testing: it can contain paths
  from this machine, so don't distribute it. Published installers are built
  by the release workflow (.github/workflows/release.yml).

.PARAMETER Backend
  llama.cpp GPU backend(s). auto = cuda+vulkan on x64 (the release: one
  installer, llama.cpp loads both and prefers CUDA on NVIDIA, Vulkan elsewhere);
  on ARM64, cuda when nvidia-smi exists, else vulkan. cuda / vulkan / cpu stage
  a single backend (benchmarks, debugging).

.PARAMETER Dev
  Stage runtimes into src-tauri/target/debug and run `pnpm tauri dev`.

.PARAMETER Clean
  Re-download llama.cpp even if already staged.

.PARAMETER StageOnly
  Stage runtimes + write the generated Tauri config, then stop (CI: the
  release workflow's tauri-action does the build). Under GitHub Actions
  LIBCLANG_PATH and clang's directory are exported to later steps.

.EXAMPLE
  .\scripts\build-windows.ps1                 # installer, auto backend (x64: CUDA + Vulkan)
  .\scripts\build-windows.ps1 -Dev            # dev run with native deps
  .\scripts\build-windows.ps1 -Backend vulkan -Clean
#>
[CmdletBinding()]
param(
  [ValidateSet('auto', 'cuda+vulkan', 'cuda', 'vulkan', 'cpu')] [string]$Backend = 'auto',
  [switch]$Dev,
  [switch]$Clean,
  [switch]$StageOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Expand-Archive progress is very slow on 5.1

function Info($m)    { Write-Host "> $m" }
function Success($m) { Write-Host "OK $m" -ForegroundColor Green }
function Warn($m)    { Write-Host "!! $m" -ForegroundColor Yellow }
function Die($m)     { Write-Host "XX $m" -ForegroundColor Red; exit 1 }

$RepoRoot = Split-Path -Parent $PSScriptRoot
$Tauri = Join-Path $RepoRoot 'src-tauri'

# -- Architecture ---------------------------------------------------------------
# The machine's real architecture comes from the native PROCESSOR_ARCHITECTURE in
# the registry. Do NOT trust OSArchitecture / $env:PROCESSOR_ARCHITECTURE first:
# an emulated x64 Windows PowerShell 5.1 (e.g. launched from Git Bash on a Windows
# on Arm box) reports X64/AMD64 there and would build the wrong target. Fall back
# to OSArchitecture only if the registry value is unreadable.
$osArch = $null
try {
  $osArch = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' -ErrorAction Stop).PROCESSOR_ARCHITECTURE
} catch { }
if (-not $osArch) {
  $osArch = "$([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture)"
}
switch ($osArch) {
  { $_ -in 'Arm64', 'ARM64' } { $Triple = 'aarch64-pc-windows-msvc'; $Arch = 'arm64'; $VsArch = 'ARM64'; $VsComp = 'Microsoft.VisualStudio.Component.VC.Tools.ARM64' }
  { $_ -in 'X64', 'AMD64' } { $Triple = 'x86_64-pc-windows-msvc';  $Arch = 'x64';   $VsArch = 'x64';   $VsComp = 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64' }
  default { Die "Unsupported Windows architecture: $osArch" }
}

if ($Backend -eq 'auto') {
  $Backend = if ($Arch -eq 'x64') { 'cuda+vulkan' }
             elseif (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { 'cuda' } else { 'vulkan' }
}
Info "Target $Triple, llama.cpp backend: $Backend"

# -- Toolchain ------------------------------------------------------------------
foreach ($tool in 'cargo', 'pnpm', 'curl.exe') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Die "$tool not found - see guides/BUILDING.md, Windows" }
}

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path $vswhere)) { Die 'Visual Studio Build Tools not found (vswhere.exe missing)' }
$Vs = & $vswhere -latest -products * -requires $VsComp -property installationPath
if (-not $Vs) { Die "No Visual Studio install with $VsComp" }

# Clang/libclang from the VS "C++ Clang tools" component: bindgen (ffmpeg-sys-next)
# needs libclang.dll, and ring's aarch64-pc-windows-msvc build needs clang.exe.
$LlvmBin = Join-Path $Vs "VC\Tools\Llvm\$VsArch\bin"
if (-not (Test-Path (Join-Path $LlvmBin 'libclang.dll'))) {
  Die "libclang.dll not found in $LlvmBin - add the VS component Microsoft.VisualStudio.Component.VC.Llvm.Clang"
}
$env:LIBCLANG_PATH = $LlvmBin
$env:PATH = "$LlvmBin;$env:PATH"

# -- Pinned versions ------------------------------------------------------------
$LlamaVersion = (Get-Content (Join-Path $Tauri 'LLAMA_VERSION') -Raw).Trim()

$LlamaAsset = "win-$Backend-$Arch"
$CudartAsset = $null
$ExtraVulkan = $false
# CUDA toolkit in the release asset names. It moves with the pin (b11721 shipped
# 13.4, b12242 ships 13.5) and sets the minimum NVIDIA driver players need:
# update MIN_NVIDIA_DRIVER_MAJOR in src-tauri/src/llm/hardware.rs alongside it.
$CudaVersion = '13.5'
if ($Backend -in 'cuda', 'cuda+vulkan') {
  $LlamaAsset = "win-cuda-$CudaVersion-$Arch"
  $CudartAsset = "cudart-llama-bin-win-cuda-$CudaVersion-$Arch.zip"
  $ExtraVulkan = $Backend -eq 'cuda+vulkan'
}

$Stage = Join-Path $Tauri 'binaries\windows-runtime'
$Sidecar = Join-Path $Tauri "binaries\llama-server-$Triple.exe"
$StampFile = Join-Path $Stage '.stamp'
$Stamp = "llama=$LlamaVersion asset=$LlamaAsset$(if ($ExtraVulkan) { '+vulkan' })"

function Get-Zip([string]$Url) {
  $dir = Join-Path ([IO.Path]::GetTempPath()) ("as-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $dir | Out-Null
  $zip = "$dir.zip"
  & curl.exe -fL --progress-bar $Url -o $zip
  if ($LASTEXITCODE -ne 0) { Die "Download failed: $Url" }
  Expand-Archive -Path $zip -DestinationPath $dir
  Remove-Item $zip
  return $dir
}

# -- Stage native runtimes ------------------------------------------------------
$current = if (Test-Path $StampFile) { (Get-Content $StampFile -Raw).Trim() } else { '' }
if ($Clean -or $current -ne $Stamp -or -not (Test-Path $Sidecar)) {
  Remove-Item $Stage -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $Stage | Out-Null

  # llama.cpp: llama-server.exe is a thin launcher; the server lives in
  # llama-server-impl.dll + llama/ggml/mtmd DLLs, which must sit beside it.
  Info "Downloading llama.cpp $LlamaVersion ($LlamaAsset)..."
  $llama = Get-Zip "https://github.com/ggml-org/llama.cpp/releases/download/$LlamaVersion/llama-$LlamaVersion-bin-$LlamaAsset.zip"
  Copy-Item (Join-Path $llama 'llama-server.exe') $Sidecar -Force
  # Dev copy beside the DLLs: ggml finds ggml-cpu/ggml-cuda only in the exe's own
  # folder. Not a bundle resource (the map below is *.dll only); the app also
  # self-heals this copy (llm_commands.rs windows_dev_runtime_exe).
  Copy-Item $Sidecar (Join-Path $Stage 'llama-server.exe') -Force
  # Skip the other tools' llama-<tool>-impl.dll (cli, bench, quantize, ...).
  Get-ChildItem $llama -Filter *.dll |
    Where-Object { $_.Name -notmatch '^llama-.+-impl\.dll$' -or $_.Name -eq 'llama-server-impl.dll' } |
    Copy-Item -Destination $Stage
  Remove-Item $llama -Recurse -Force

  if ($CudartAsset) {
    Info 'Downloading CUDA runtime DLLs (cudart, cuBLAS)...'
    $cudart = Get-Zip "https://github.com/ggml-org/llama.cpp/releases/download/$LlamaVersion/$CudartAsset"
    Copy-Item (Join-Path $cudart '*.dll') $Stage
    Remove-Item $cudart -Recurse -Force
  }

  if ($ExtraVulkan) {
    # ggml loads every ggml-*.dll beside the exe, dedupes a GPU seen by two
    # backends (same PCI id) and keeps CUDA; without an NVIDIA driver CUDA finds
    # no device and Vulkan serves (measured on both kinds of GPU). Only
    # ggml-vulkan.dll is added - the zips share the rest,
    # and a mismatch would mean mixing two builds' ABIs, so stop on one.
    Info "Downloading llama.cpp $LlamaVersion (win-vulkan-$Arch) for ggml-vulkan.dll..."
    $vk = Get-Zip "https://github.com/ggml-org/llama.cpp/releases/download/$LlamaVersion/llama-$LlamaVersion-bin-win-vulkan-$Arch.zip"
    foreach ($dll in Get-ChildItem $vk -Filter *.dll) {
      $staged = Join-Path $Stage $dll.Name
      if ((Test-Path $staged) -and (Get-FileHash $staged).Hash -ne (Get-FileHash $dll.FullName).Hash) {
        Die "$($dll.Name) differs between the CUDA and Vulkan $LlamaVersion zips - cannot combine them"
      }
    }
    Copy-Item (Join-Path $vk 'ggml-vulkan.dll') $Stage
    Remove-Item $vk -Recurse -Force
  }

  # App-local MSVC runtime: llama.cpp and the app both import MSVCP140 /
  # VCRUNTIME140, which a clean Windows on Arm machine doesn't have.
  $crt = Get-ChildItem (Join-Path $Vs "VC\Redist\MSVC\*\$Arch\Microsoft.VC*.CRT") -Directory |
    Sort-Object FullName -Descending | Select-Object -First 1
  if (-not $crt) { Die "MSVC redistributable not found under $Vs\VC\Redist" }
  Copy-Item (Join-Path $crt.FullName '*.dll') $Stage

  Set-Content -Path $StampFile -Value $Stamp
  $mb = [math]::Round(((Get-ChildItem $Stage -File | Measure-Object Length -Sum).Sum) / 1MB)
  Success "Staged $((Get-ChildItem $Stage -Filter *.dll).Count) runtime DLLs ($mb MB) -> $Stage"
} else {
  Success "Runtimes already staged ($Stamp) - pass -Clean to re-download"
}

# ONNX Runtime is statically linked via ort's download-binaries; a stale
# override would switch it to dynamic linking.
Remove-Item Env:ORT_LIB_PATH, Env:ORT_LIB_LOCATION, Env:ORT_PREFER_DYNAMIC_LINK -ErrorAction SilentlyContinue
# FFMPEG_DIR bypasses pkg-config inside ffmpeg-sys-next (drops -lz) - never set.
Remove-Item Env:FFMPEG_DIR -ErrorAction SilentlyContinue

# Map each staged DLL next to the installed exe ($INSTDIR is the resource dir).
$resources = [ordered]@{}
Get-ChildItem $Stage -Filter *.dll | ForEach-Object { $resources["binaries/windows-runtime/$($_.Name)"] = $_.Name }
$GenConfig = Join-Path $Tauri 'target\tauri.windows-runtime.conf.json'
New-Item -ItemType Directory -Force -Path (Split-Path $GenConfig) | Out-Null
# The resources map merges into the release config's key by key.
@{ bundle = @{ resources = $resources } } |
  ConvertTo-Json -Depth 4 | Set-Content -Path $GenConfig -Encoding utf8

# -- Bundled content must not carry player data ---------------------------------
# Tauri copies each resource from the working tree as it is, so whatever the dev
# app wrote there would ship too: a memories folder, a memory store, story
# stats. Player data is never deleted by a script: the build stops and names
# it. Same rule as build-mac.sh and build-linux.sh. A dev run bundles nothing.
if (-not $Dev) {
  $ReleaseConf = Get-Content (Join-Path $Tauri 'tauri.release.conf.json') -Raw | ConvertFrom-Json
  $PlayerNames = '*.mv2', '*.mv2.idx', '*.embeddings.bin', '*_state.yml', 'stats.yaml', '*.unreadable-*', '*.pre-*'
  $PlayerFiles = foreach ($rel in $ReleaseConf.bundle.resources.PSObject.Properties.Name) {
    # A key is a file, a folder or a wildcard, relative to src-tauri.
    foreach ($source in @(Get-Item -Path (Join-Path $Tauri $rel) -Force -ErrorAction SilentlyContinue)) {
      $files = if ($source.PSIsContainer) {
        Get-ChildItem -LiteralPath $source.FullName -Recurse -File -Force
      } else { $source }
      foreach ($file in $files) {
        $inMemories = $file.FullName -match '[\\/]memories[\\/]'
        $named = @($PlayerNames | Where-Object { $file.Name -like $_ }).Count -gt 0
        if ($inMemories -or $named) { $file.FullName }
      }
    }
  }
  if ($PlayerFiles) {
    $list = (@($PlayerFiles) | Sort-Object -Unique) -join "`n"
    Die "Player data inside a bundled resource - move it out before building:`n$list"
  }
  Success 'No player data in the bundled resources'
}

if ($StageOnly) {
  if ($env:GITHUB_ENV) {
    Add-Content -Path $env:GITHUB_ENV -Value "LIBCLANG_PATH=$LlvmBin"
    Add-Content -Path $env:GITHUB_PATH -Value $LlvmBin
  }
  Success "Staged for $Triple ($Backend). Build with: --config src-tauri/tauri.release.conf.json --config $GenConfig --features static-media"
  exit 0
}

# -- Vendored static FFmpeg (scripts/build-ffmpeg.sh) ---------------------------
$FfmpegPrefix = Join-Path $Tauri "vendor\ffmpeg-$Triple"
$FfmpegPkgConfig = Join-Path $FfmpegPrefix 'lib\pkgconfig'
if (Get-ChildItem (Join-Path $FfmpegPrefix 'bin') -Filter 'avcodec*.dll' -ErrorAction SilentlyContinue) {
  Die "$FfmpegPrefix is a SHARED FFmpeg build (DLLs), not our static one - move it aside and re-run."
}
$Msys = if ($env:MSYS2_ROOT) { $env:MSYS2_ROOT } else { 'C:\msys64' }
if (-not (Test-Path (Join-Path $FfmpegPkgConfig 'libavcodec.pc'))) {
  $MsysBash = Join-Path $Msys 'usr\bin\bash.exe'
  if (-not (Test-Path $MsysBash)) {
    Die "Vendored FFmpeg missing and MSYS2 not found at $Msys (set MSYS2_ROOT). winget install MSYS2.MSYS2, then in it: pacman -S make diffutils perl$(if ($Arch -eq 'x64') { ' nasm' })"
  }
  $VcVars = Join-Path $Vs 'VC\Auxiliary\Build\vcvarsall.bat'
  Info "Vendored FFmpeg missing - building it (MSVC $Arch via MSYS2, a few minutes)..."
  # Child cmd: the MSVC env and the MSYS2 switches live only in that process.
  # path-type inherit keeps cl/nmake visible; CHERE_INVOKING keeps the cwd.
  # A .cmd file, because PowerShell 7 re-escapes quotes passed to cmd /c.
  $FfmpegCmd = Join-Path ([IO.Path]::GetTempPath()) ("as-ffmpeg-" + [guid]::NewGuid() + '.cmd')
  Set-Content -Path $FfmpegCmd -Encoding ascii -Value @(
    '@echo off'
    "call `"$VcVars`" $Arch >nul || exit /b 1"
    'set MSYS2_PATH_TYPE=inherit'
    'set CHERE_INVOKING=1'
    'set MSYSTEM=MSYS'
    "`"$MsysBash`" -lc ./scripts/build-ffmpeg.sh"
  )
  Push-Location $RepoRoot
  try {
    & cmd.exe /d /c $FfmpegCmd
    if ($LASTEXITCODE -ne 0) { Die 'scripts/build-ffmpeg.sh failed (output above)' }
  } finally {
    Pop-Location
    Remove-Item $FfmpegCmd -ErrorAction SilentlyContinue
  }
  if (-not (Test-Path (Join-Path $FfmpegPkgConfig 'libavcodec.pc'))) { Die "build-ffmpeg.sh finished but $FfmpegPkgConfig is missing" }
}
# On ARM64, prefer MSYS2's native pkgconf (pacman -S mingw-w64-clang-aarch64-pkgconf)
# over pkgconfiglite, an x86 exe that runs emulated. Cargo's pkg-config crate
# reads PKG_CONFIG, so only that one path is used: clangarm64\bin never goes on
# PATH (it holds a clang and GNU tools that would shadow the MSVC toolchain).
# The output matches pkgconfiglite's, apart from dropping repeated -l flags.
$NativePkgConfig = Join-Path $Msys 'clangarm64\bin\pkg-config.exe'
if ($Arch -eq 'arm64' -and (Test-Path $NativePkgConfig)) {
  $env:PKG_CONFIG = $NativePkgConfig
  Info "pkg-config: native ARM64 pkgconf ($NativePkgConfig)"
} elseif (-not (Get-Command pkg-config -ErrorAction SilentlyContinue)) {
  Die "pkg-config not found (cargo needs it to resolve the vendored FFmpeg): $(if ($Arch -eq 'arm64') { "in MSYS2: pacman -S mingw-w64-clang-aarch64-pkgconf (native), or " })choco install pkgconfiglite"
}
$env:PKG_CONFIG_PATH = $FfmpegPkgConfig

Push-Location $RepoRoot
try {
  Info 'Installing pnpm dependencies...'
  pnpm install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { Die 'pnpm install failed' }

  if ($Dev) {
    # The dev exe resolves llama-server and its DLLs from its own directory.
    $debug = Join-Path $Tauri 'target\debug'
    New-Item -ItemType Directory -Force -Path $debug | Out-Null
    Copy-Item (Join-Path $Stage '*.dll') $debug -Force
    Copy-Item $Sidecar (Join-Path $debug 'llama-server.exe') -Force
    Info 'Starting pnpm tauri dev...'
    pnpm tauri dev -- --features static-media
    exit $LASTEXITCODE
  }

  # authoring-kit/book is a bundled resource (tauri.release.conf.json); the raw
  # docs are committed but the site is built here, as in build-mac.sh.
  if (-not (Get-Command mdbook -ErrorAction SilentlyContinue)) {
    Info 'Installing mdbook (cargo, one-time)...'
    cargo install mdbook --locked
    if ($LASTEXITCODE -ne 0) { Die 'cargo install mdbook failed' }
  }
  Info 'Building the authoring-kit docs site (mdbook)...'
  pnpm docs:build
  if ($LASTEXITCODE -ne 0) { Die 'pnpm docs:build failed' }

  # Tauri copies each resource DLL beside the exe in target\<triple>\release, and
  # its WiX (MSI) step packs EVERY *.dll in that folder, listed or not. After a
  # backend switch the previous runtime's DLLs (CUDA's ~600 MB) would ship in the
  # MSI; NSIS uses only the config. Drop root DLLs that aren't staged now.
  $ReleaseDir = Join-Path $Tauri "target\$Triple\release"
  $staged = @(Get-ChildItem $Stage -Filter *.dll | ForEach-Object Name)
  Get-ChildItem $ReleaseDir -Filter *.dll -File -ErrorAction SilentlyContinue |
    Where-Object { $staged -notcontains $_.Name } |
    ForEach-Object { Info "Removing stale $($_.Name) from the release dir"; Remove-Item $_.FullName -Force }

  Info 'Building Agentic Story (this takes a few minutes)...'
  pnpm tauri build --target $Triple --config src-tauri/tauri.release.conf.json --config $GenConfig --features static-media
  if ($LASTEXITCODE -ne 0) { Die 'tauri build failed' }
} finally {
  Pop-Location
}

$bundle = Join-Path $Tauri "target\$Triple\release\bundle"
Write-Host ''
Success 'Build complete!'
Get-ChildItem $bundle -Recurse -Include *.exe, *.msi | ForEach-Object { Write-Host "  $($_.FullName)" }
Write-Host ''
Warn "Local build: it may contain paths from this machine. Test with it; don't distribute it."
Warn 'The installer is unsigned: SmartScreen shows "Windows protected your PC" -> More info -> Run anyway.'
