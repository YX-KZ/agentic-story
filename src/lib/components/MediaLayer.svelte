<script lang="ts">
  // Background media layer (SPLIT-P9a) — the video / image+transition /
  // starfield-placeholder branch carved out of StoryPlayer. Props are named
  // identically to the parent's media $state so the markup below is
  // byte-identical to what lived in StoryPlayer; the handlers are the
  // parent's destructured mediaController functions passed straight through
  // (they read event.target only). `videoElement` is bindable so the media
  // controller's ctx getter keeps reading the parent variable.
  //
  // No silent failures: when the web view can't decode the file (or the
  // story names one that's missing/unsupported) the controller sets
  // `mediaFailure` and this layer draws "Can't decode <file>" where the media
  // would be, instead of a black or placeholder screen.

  import type { MediaFailure } from "$lib/player/mediaFailure";

  interface Props {
    currentVideo: string | null;
    currentImage: string | null;
    mediaFailure: MediaFailure | null;
    previousImage: string | null;
    currentTransition: string | null;
    currentFit: string;
    currentEffect: string | null;
    videoLoopMode: boolean | number;
    videoEndTime: number | null;
    themeCssVars: Record<string, string | null>;
    videoElement?: HTMLVideoElement | null;
    handleVideoLoadedMetadata: (event: Event) => void;
    handleVideoTimeUpdate: (event: Event) => void;
    handleVideoEnded: (event: Event) => void;
    handleTransitionEnd: () => void;
    handleMediaError: (event: Event) => void;
    handleImageLoad: (event: Event) => void;
  }

  let {
    currentVideo,
    currentImage,
    mediaFailure,
    previousImage,
    currentTransition,
    currentFit,
    currentEffect,
    videoLoopMode,
    videoEndTime,
    themeCssVars,
    videoElement = $bindable(null),
    handleVideoLoadedMetadata,
    handleVideoTimeUpdate,
    handleVideoEnded,
    handleTransitionEnd,
    handleMediaError,
    handleImageLoad,
  }: Props = $props();
</script>

<!-- Background media -->
<div class="media-layer">
  {#if mediaFailure}
    <div class="media-failure" role="status">
      <div class="media-failure-title">{mediaFailure.title}</div>
      {#if mediaFailure.detail}
        <div class="media-failure-detail">{mediaFailure.detail}</div>
      {/if}
    </div>
  {:else if currentVideo}
    <video
      bind:this={videoElement}
      src={currentVideo}
      class="background-video"
      style={`object-fit: ${currentFit}${currentEffect ? `; filter: ${currentEffect}` : ''}`}
      autoplay
      playsinline
      muted
      loop={videoLoopMode === true && videoEndTime === null}
      onloadedmetadata={handleVideoLoadedMetadata}
      ontimeupdate={videoEndTime !== null ? handleVideoTimeUpdate : undefined}
      onended={handleVideoEnded}
      onerror={handleMediaError}
    ></video>
  {:else if currentImage}
    <!-- Outgoing image during transition -->
    {#if previousImage && currentTransition}
      <img
        src={previousImage}
        alt=""
        class="background-image transition-out {currentTransition}"
        style={`object-fit: ${currentFit}`}
        onanimationend={handleTransitionEnd}
      />
    {/if}
    <img
      src={currentImage}
      alt=""
      class="background-image"
      class:transition-in={currentTransition !== null}
      class:fade={currentTransition === 'fade'}
      class:slide_left={currentTransition === 'slide_left'}
      class:slide_right={currentTransition === 'slide_right'}
      class:slide_up={currentTransition === 'slide_up'}
      class:slide_down={currentTransition === 'slide_down'}
      style={`object-fit: ${currentFit}${currentEffect ? `; filter: ${currentEffect}` : ''}`}
      onload={handleImageLoad}
      onerror={handleMediaError}
    />
  {:else if !themeCssVars['--theme-bg-color'] && !themeCssVars['--theme-bg-pattern']}
    <!-- Default starfield placeholder — a theme backdrop replaces it -->
    <div class="placeholder-bg">
      <svg class="placeholder-icon" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="starGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" style="stop-color:#5e81ac;stop-opacity:0.6" />
            <stop offset="100%" style="stop-color:#88c0d0;stop-opacity:0.3" />
          </linearGradient>
        </defs>
        <circle cx="20" cy="25" r="1" fill="#d8dee9" opacity="0.8"/>
        <circle cx="75" cy="15" r="1.5" fill="#d8dee9" opacity="0.6"/>
        <circle cx="85" cy="40" r="1" fill="#d8dee9" opacity="0.9"/>
        <circle cx="15" cy="60" r="1.2" fill="#d8dee9" opacity="0.7"/>
        <circle cx="60" cy="30" r="0.8" fill="#d8dee9" opacity="0.5"/>
        <circle cx="40" cy="10" r="1" fill="#d8dee9" opacity="0.6"/>
        <circle cx="70" cy="25" r="8" fill="url(#starGrad)" opacity="0.8"/>
        <path d="M0 100 L25 60 L50 85 L75 50 L100 80 L100 100 Z" fill="#3b4252" opacity="0.9"/>
        <path d="M0 100 L30 75 L55 90 L80 65 L100 85 L100 100 Z" fill="#434c5e" opacity="0.8"/>
        <g transform="translate(35, 55)">
          <rect x="0" y="0" width="30" height="25" rx="2" fill="#4c566a" opacity="0.9"/>
          <rect x="3" y="3" width="24" height="19" fill="#3b4252"/>
          <line x1="15" y1="5" x2="15" y2="20" stroke="#5e81ac" stroke-width="0.5" opacity="0.6"/>
          <line x1="6" y1="8" x2="13" y2="8" stroke="#d8dee9" stroke-width="0.5" opacity="0.4"/>
          <line x1="6" y1="11" x2="12" y2="11" stroke="#d8dee9" stroke-width="0.5" opacity="0.4"/>
          <line x1="6" y1="14" x2="11" y2="14" stroke="#d8dee9" stroke-width="0.5" opacity="0.4"/>
          <line x1="17" y1="8" x2="24" y2="8" stroke="#d8dee9" stroke-width="0.5" opacity="0.4"/>
          <line x1="17" y1="11" x2="23" y2="11" stroke="#d8dee9" stroke-width="0.5" opacity="0.4"/>
          <line x1="17" y1="14" x2="22" y2="14" stroke="#d8dee9" stroke-width="0.5" opacity="0.4"/>
        </g>
      </svg>
    </div>
  {/if}
</div>

<style>
  /* Media layer */
  .media-layer {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 1;
  }

  .background-image,
  .background-video {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  /* Transition animations — outgoing sits on top (z-index 2) and fades/slides away,
     incoming sits behind (z-index 1) and is already visible (or animates in for slides) */
  .background-image.transition-out {
    z-index: 2;
  }
  .background-image.transition-in {
    z-index: 1;
  }

  /* Fade: outgoing fades to transparent, incoming just appears instantly behind it */
  .background-image.transition-out.fade {
    animation: fadeOut 1s ease-in-out forwards;
  }

  /* Slides: both images animate */
  .background-image.transition-in.slide_left {
    animation: slideLeftIn 0.5s ease-in-out;
  }
  .background-image.transition-out.slide_left {
    animation: slideLeftOut 0.5s ease-in-out forwards;
  }

  .background-image.transition-in.slide_right {
    animation: slideRightIn 0.5s ease-in-out;
  }
  .background-image.transition-out.slide_right {
    animation: slideRightOut 0.5s ease-in-out forwards;
  }

  .background-image.transition-in.slide_up {
    animation: slideUpIn 0.5s ease-in-out;
  }
  .background-image.transition-out.slide_up {
    animation: slideUpOut 0.5s ease-in-out forwards;
  }

  .background-image.transition-in.slide_down {
    animation: slideDownIn 0.5s ease-in-out;
  }
  .background-image.transition-out.slide_down {
    animation: slideDownOut 0.5s ease-in-out forwards;
  }

  @keyframes fadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes fadeOut {
    from { opacity: 1; }
    to { opacity: 0; }
  }
  @keyframes slideLeftIn {
    from { transform: translateX(100%); }
    to { transform: translateX(0); }
  }
  @keyframes slideLeftOut {
    from { transform: translateX(0); }
    to { transform: translateX(-100%); }
  }
  @keyframes slideRightIn {
    from { transform: translateX(-100%); }
    to { transform: translateX(0); }
  }
  @keyframes slideRightOut {
    from { transform: translateX(0); }
    to { transform: translateX(100%); }
  }
  @keyframes slideUpIn {
    from { transform: translateY(100%); }
    to { transform: translateY(0); }
  }
  @keyframes slideUpOut {
    from { transform: translateY(0); }
    to { transform: translateY(-100%); }
  }
  @keyframes slideDownIn {
    from { transform: translateY(-100%); }
    to { transform: translateY(0); }
  }
  @keyframes slideDownOut {
    from { transform: translateY(0); }
    to { transform: translateY(100%); }
  }

  /* "Can't decode <file>" — centered where the media would be. Plain and
     readable on any theme: its own dark panel, selectable text so the player
     can copy the file name / error into a search. */
  .media-failure {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    max-width: min(80%, 40rem);
    padding: 1rem 1.25rem;
    border-radius: 8px;
    background: rgba(20, 22, 30, 0.88);
    border: 1px solid rgba(235, 203, 139, 0.6);
    color: #eceff4;
    text-align: center;
    user-select: text;
    -webkit-user-select: text;
  }

  .media-failure-title {
    font-size: 1.1rem;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .media-failure-detail {
    margin-top: 0.4rem;
    font-size: 0.85rem;
    opacity: 0.8;
    overflow-wrap: anywhere;
  }

  .placeholder-bg {
    width: 100%;
    height: 100%;
    background: linear-gradient(135deg, #1a1a2e 0%, #16213e 50%, #0f3460 100%);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .placeholder-icon {
    width: 40%;
    max-width: 300px;
    height: auto;
    opacity: 0.6;
  }
</style>
