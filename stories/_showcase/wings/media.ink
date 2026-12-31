// THE INK GALLERY — wings/media.ink
// One wing of the showcase. The main file (_showcase.ink) INCLUDEs this file;
// its knots can be reached from every other file, and it can reach theirs.

// ============================================================================
// SECTION 6: MEDIA WING - Images and Video
// Features: # media: (knot-sticky), ~ media() function, # media_from,
//           # media_not, # media_transition, # media_persistent (mode toggle),
//           ~ clear_media(), media result variables, and the Media Lifecycle
//           exhibit (knots media_lifecycle_1..4 below the wing)
// ============================================================================

=== wing_media ===

{ not visited_media:
    ~ visited_media = true
    ~ wings_visited = wings_visited + 1
    ~ badges += media_badge
}

// scene: "Media Wing - Images and Video"

# speaker: guide
# max_exchanges: 0
# beat: Welcome them to the Media Wing. Here they'll see how Ink controls what images and videos are displayed. One engine, two front doors: the sticky media tag and the media function call do the same search — they just fire differently.
...

-> media_tag_demo

// ----------------------------------------------------------------------------
// Stitch: Media Tag Demo
// Features: # media: (sticky background tag)
// ----------------------------------------------------------------------------

= media_tag_demo
// scene: "Exhibit: Sticky Media Tag"

# media: a rainy city street at night with neon lights
// # media: sets a KNOT-STICKY background image.
// The value is a semantic search query - the app searches story media
// for the best match (here: city_rain.jpeg). If no media files exist, it
// gracefully shows nothing.
// KNOT-sticky means: the image stays up across every beat and stitch in this
// knot, and only re-fires if the tag's VALUE changes. Moving to a DIFFERENT
// knot clears it (unless persistence mode is on). The Media Lifecycle exhibit
// below walks through exactly when media appears, survives, and disappears.

# speaker: guide
# max_exchanges: 0
"The Media Tag allows the AI to pick a image from the story's media folder that matches the description you provide. It is knot-sticky, meaning it stays up for the whole scene and only re-fires if the value changes. Moving to a different knot clears it (unless persistence mode is on)."

...

+ [See the media function] -> media_function_demo
+ [See media options] -> media_options
+ [See video playback] -> media_video_demo
+ [Walk the media lifecycle exhibit] -> media_lifecycle_1
+ [See outfit transitions] -> outfit_transition_enter
+ [See outfit series — the silent advance] -> outfit_series_demo
+ [Open the outfit menu — pick from a list] -> outfit_menu_enter
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Media Function Demo
// Features: ~ media() with semantic search, result variables
// ----------------------------------------------------------------------------

= media_function_demo
// scene: "Exhibit: Media Function"

// The media() FUNCTION is the SAME engine as the # media: tag — one resolver,
// two front doors. Both run the semantic search, both honor every # media_*
// option tag, and both set the same last_media_* result variables. Neither is
// "more powerful". What differs is HOW they fire:
//   # media:    sticky — (re)loads only when its VALUE changes; re-arms on
//               each knot change
//   ~ media()   imperative — fires EVERY time the line runs, and its argument
//               can be COMPUTED: ~ media(saved_backdrop), ~ media("scene " + n)
// Reach for the function when the query lives in a variable, when you need to
// re-fire the SAME value (a sticky tag won't reload an unchanged value), or in
// a logic-only knot with no prose to hang a tag on. Otherwise prefer the tag.

~ media("a sunset over a quiet park")
// This sends a semantic search query to the media system (here: sunset_park.jpeg).
// The system finds the closest matching image/video in the story's media folder.
// If nothing matches well enough, it gracefully degrades.

// RESULT VARIABLES - auto-declared by the runtime (no VAR block needed) and
// set by BOTH front doors. Check what the media system found:
{ last_media_filename != "":
    Found: {last_media_filename}
    // last_media_filename: the filename of the matched media.

    Confidence: {last_media_confidence}
    // last_media_confidence: how confident the match is (0.0–1.0 float).
- else:
    No matching media was found - that's okay! The story works without images.
    // Graceful degradation: the story continues normally even without media.
}
...

// The matched file's sidecar .txt description rides along as last_media_description.
// Hand it to a beat and the guide can describe whatever loaded — regardless of
// what it is — without the engine ever "seeing" the pixels.
# speaker: guide
# max_exchanges: 0
# beat: You're a gallery guide pointing at the image now on screen. Describe it to the player in your own words, working from its catalog note — "$last_media_description$". One or two sentences, in character.
...
+ [See media options] -> media_options
+ [See video playback] -> media_video_demo
+ [Back to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Media Options
// Features: # media_from, # media_not, # media_transition, clear_media
// ----------------------------------------------------------------------------

= media_options
// scene: "Exhibit: Media Options"

# speaker: guide
# max_exchanges: 0
# beat: Explain the media option tags. These modify HOW media is searched and displayed: media_from restricts which folder to search, media_not excludes certain matches, and media_transition controls the visual transition effect.
...

// MEDIA CONSTRAINT TAGS - These modify the next media() call:

# media_from: story
// # media_from: restricts where media is searched.
// Values: "story" (only this story's folder), "character_name" (that character's folder),
// or "subfolder/" (a specific subfolder path).

# media_not: people, faces
// # media_not: excludes media matching these keywords.
// Useful for avoiding specific content types.

# media_transition: fade
// # media_transition: controls the visual effect when switching media.
// Values: "fade", "slide_left", "slide_right", "slide_up", "slide_down"

~ media("a peaceful forest or ocean nature scene")
// This search is constrained by the tags above (here it lands on a nature/ image):
// - Only searches this story's folder (media_from: story)
// - Excludes anything matching "people" or "faces" (media_not)
// - Uses a fade transition (media_transition: fade)
I've searched for "A peaceful forest or ocean nature scene" with the media function.
...

// CLEAR THE SCREEN ON DEMAND:
~ clear_media()
// clear_media() wipes whatever is on screen right now (image, video, playlist,
// result variables). It does NOT change the # media_persistent: mode toggle —
// persistence (keeping media alive across scene changes) is demonstrated in
// the Media Lifecycle exhibit on this wing's menu.
Now I've cleared the media by using the [[clear_media]] function.
...
+ [See video playback] -> media_video_demo
+ [Walk the media lifecycle exhibit] -> media_lifecycle_1
+ [Return to hub] -> hub

// ----------------------------------------------------------------------------
// Stitch: Video Demo
// Features: video playback via media_video(), # media_loop
// ----------------------------------------------------------------------------

= media_video_demo
// scene: "Exhibit: Video Playback"

# speaker: guide
# max_exchanges: 0
# beat: Explain that the media system isn't limited to still images. The media_video function searches only the story's video clips and plays the best match inline. Tell them to watch the screen.
...

// ~ media_video() is media() restricted to videos: it only ever returns an
// .mp4/.webm/.mov (a miss shows the placeholder, never a photo). Videos are
// found by their .txt sidecar and filename words — the VLM describes photos
// only, so write a sidecar for every clip. A plain ~ media() search never
// returns a video, and animated GIF/WebP are images that loop on their own
// (# media_loop: controls videos only).

# media_loop: true
~ media_video("a looping video test pattern with color bars")
// This search matches test_video.mp4 (SMPTE color bars).
// # media_loop: true makes the clip repeat continuously.

{ last_media_filename != "":
    Now playing: {last_media_filename}
- else:
    No video matched — the wing still works without it.
}
...

// Same trick as the image exhibit, but for a VIDEO: last_media_description holds
// the clip's sidecar text, so the guide can narrate footage it never actually saw.
# speaker: guide
# max_exchanges: 0
# beat: Narrate the video now playing on screen for the player, working from its catalog note — "$last_media_description$". Point out that this is a moving video, not a still image. Keep it short and in character.
...

# media_loop: 3
~ media_video("a short animated looping motion pattern")
// This search matches short_clip.mp4.
// # media_loop: 3 plays the clip three times, then stops on its last frame.
This clip plays three times, then stops.
...

+ [See media options] -> media_options
+ [Return to hub] -> hub

// ----------------------------------------------------------------------------
// THE MEDIA LIFECYCLE EXHIBIT - four rooms, four rules.
// These are separate KNOTS on purpose: the whole point is to watch what a
// KNOT CHANGE does to media (a stitch change inside one knot never clears it).
// Rule 1: # media_* option tags are PER-FIRE (consumed by the next media fire).
// Rule 2: # media: is KNOT-STICKY (survives beats/stitches, re-fires on value change).
// Rule 3: a knot change CLEARS media (image, playlist, result vars) by default.
// Rule 4: # media_persistent: true/false is the MODE TOGGLE that changes rule 3;
//         ~ clear_media() wipes the screen on demand without touching the mode.
// ----------------------------------------------------------------------------

=== media_lifecycle_1 ===
// scene: "Lifecycle Room 1: Option Tags and the Sticky Tag"

// RULE 1 - option tags are PER-FIRE. This transition is consumed by the
// # media: fire just below; it does not linger for later media.
# media_transition: fade

// RULE 2 - # media: is KNOT-STICKY. This image stays up for every beat, tap,
// and stitch in THIS knot, and only re-fires if the tag's VALUE changes.
# media: a rainy city street at night with neon lights

# speaker: guide
# max_exchanges: 0
# beat: Room one of the lifecycle exhibit. Point at the rainy street on screen and explain it is knot-sticky - it stays up for everything said in this room. Tell the player to watch the screen closely as they step into the next room.
...

The rain holds steady on the screen, patient as the exhibit itself.

+ [Step into room two] -> media_lifecycle_2

=== media_lifecycle_2 ===
// scene: "Lifecycle Room 2: The Knot-Change Clear"

// RULE 3 - this knot declares NO media, and the rain from room one is GONE.
// Leaving a knot wipes the image, the playlist, and the last_media_* result
// variables. Every scene starts visually clean unless it sets its own media -
// or unless persistence mode is on (next room).

# speaker: guide
# max_exchanges: 0
# beat: Look at the screen - the rain is gone. Explain that crossing into a new knot cleared it. Every scene starts clean unless it declares its own media or the story has turned persistence mode on, which is exactly what the next room demonstrates.
...

An empty screen. Not a bug - the default.

+ [Step into room three] -> media_lifecycle_3

=== media_lifecycle_3 ===
// scene: "Lifecycle Room 3: Persistence Mode"

// RULE 4 - # media_persistent: true is a MODE TOGGLE: "do not clear media on
// knot changes". It works on its own line - no media fire needed in the same
// segment - and stays on until the story sets # media_persistent: false.
// PLACEMENT MATTERS: set it in (or before) the knot whose image you want to
// keep. The clear happens as you ENTER the next knot, before that knot's tags
// are read - a persistence tag written in the NEXT knot arrives too late.
# media_persistent: true
# media: a sunset over a quiet park

# speaker: guide
# max_exchanges: 0
# beat: Present the sunset now on screen and announce the trick - persistence mode is on, so this image will refuse to disappear when they leave the room. Invite them to test it by walking out.
...

The sunset glows, unbothered by doorways.

+ [Walk out - test it] -> media_lifecycle_4

=== media_lifecycle_4 ===
// scene: "Lifecycle Room 4: Survival, and Taking It Down"

// No media tags here - yet the sunset from room three is still on screen:
// persistence mode survived the knot change.

# speaker: guide
# max_exchanges: 0
# beat: The sunset followed them into this room - persistence mode at work. Announce that you will now take it down by hand, and that clearing the screen and turning the mode off are two separate controls.
...

// ~ clear_media() wipes the screen NOW (image, video, playlist, result vars).
// It does NOT turn persistence mode off - that is the toggle's job:
~ clear_media()
# media_persistent: false
// From here media behaves normally again: cleared on every knot change.

The screen goes dark on command.
Two controls, two jobs: clear-media wipes the screen; the persistence toggle decides what knot changes do.

+ [Back to the media wing] -> wing_media.media_tag_demo
