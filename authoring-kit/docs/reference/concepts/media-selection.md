<!-- keywords: how images are picked, image selection is slow, cycle images fast, slideshow without search, search once per scene, change the image pool, media search tester, vlm comparison, share a character, image_vectors.bin, ship image index -->

# How an image gets picked — and how to keep it fast

Most ways of showing an image are fast. One makes the player wait while a
model chooses. Use that one once per scene.

## The four ways, fastest first

| You write | What happens | Speed |
|---|---|---|
| `# media: cart.jpg` | Shows that exact file | Instant |
| `# media_next`, `# media_prev`, `# media_random` | Shows another image from the current list | Instant |
| `# shot: laughing, arms crossed` | Finds the closest image description in the speaker's folder | Fast |
| `# media: a dim rainy alley` | Searches your images, then the chat model picks one | Slow |

**An exact file** has an extension.

- A name (`front.png`) is looked up in the speaker's worn outfit and the
  story's media, then the speaker's whole character folder, then everywhere
  else (with a "found outside scope" warning). Two characters can each have
  a `front.png`.
- A path (`evidence/letter.png`) is exact, from the story folder, then from
  the speaker's character folder. A file in `media/evidence/` is
  `media/evidence/letter.png`.

**A shot** compares your hint with the `.txt` description beside each image
in the speaker's worn outfit folder, or their character folder if no outfit
is worn. An image without a description is matched by its filename.

**A description** has no extension. The app finds the seven closest images,
by their looks and their `.txt` descriptions, and the chat model picks one.
It searches the speaker's worn outfit and the story's media. If nothing fits,
it searches again with the whole character folder. `# media_not:` adds
another model call.

## Where story images live

Anywhere in your story folder, except `characters/` (the story's own cast) and
the main folder's `thumbnail.<ext>` (the launcher picture). To search one
folder, name it from the story folder: `# media_from: media/forest`.

## Search once, then cycle

```ink
=== gallery ===
# media: sunlit forest trails        // one search, when the scene starts
The trail unwinds ahead.

+ [Keep walking]
    # media_next                     // free: the next result
    -> gallery
+ [Head home] -> END
```

Going back to `gallery` does not search again, because the player never left
the knot. A different knot clears the image and the list.

- The list holds the results the model accepted, up to seven, and wraps
  around. `# media_random` avoids showing the same image twice in a row.
- [`# media_count: 20`](../tags/media_count.md) makes a longer list. It also
  skips the model's pick, so the closest match shows first.
- After `# media: cart.jpg` the list is only that file.
- `media_playlist_index` and `media_playlist_count` let a scene show "3 / 7".
  If the same step's text shows them, put `~ media_next()` before the text:
  the tag form runs after the text is filled in.

## No search at all: cycle a folder

With no list yet, cycling makes one from the speaker's worn outfit folder. If
that is empty or no outfit is worn, it uses the character folder and the
story's media. So an outfit can set the images for a scene:

```ink
=== training_montage ===
# speaker: coach
# outfit: workout                    // use this outfit's folder
# media_random                       // a random image from it, no search
```

- **Set `# speaker:`.** Without it, cycling uses the story's images.
- **Use the outfit's exact id.** A description such as `gym clothes` asks the
  model to choose an outfit first.
- The next stage of an outfit series switches to that stage's folder.
- `# media_next` keeps its place when the scene changes, until you cycle a
  different folder.

## Match the image to the line

Leave [`# shot:`](../tags/shot.md) empty on a beat where a character speaks,
and it matches the image to the line they just said.

- It shows the closest image even when none fits well, so describe the
  expression, pose and framing in each `.txt`.
- Don't put it on the same step as `# media:`. The shot runs second and
  replaces that image.
- [`# media_per_line: true`](../tags/media_per_line.md) does this for every
  line in a scene.

## Videos

A description finds photos only. To play a video from a description, use
`~ media_video("rain on a window")`. It matches the words in the filename and
in a `.txt` file with the same name, not what the video shows.
`# media: rain.mp4` plays that file. Animated GIF and WebP files are images.

## Try it before you write

Open **Authoring Tools** in the launcher or the menu bar.

- **Media Search Tester** runs the image search on the folders you choose. It
  shows the closest images, their scores and the model's pick.
- **VLM Comparison** shows how different image analysis models describe the
  same pictures. The one you use writes the `.txt` descriptions.

## Sharing your images with players

Ship the `.txt` descriptions and `image_vectors.bin` with your character or
story folder, and leave out `memories/`. The app makes `image_vectors.bin` for
image search, which is slow. Players who get yours start right away. It
stays valid after a download or rename, on any computer. If a player
adds photos, only those are indexed.

- **Before you share,** wait until "Describing images" is gone from the window. Then open a story that uses the images, wait until "Indexing
  images" is gone, and give it another minute for the descriptions.
- **If you removed private photos,** delete their `.txt` files and
  `image_vectors.bin`, and let the app make a new one. It never holds photos
  or their names, but it can keep search data for deleted ones.
- **For a story,** also leave out every `memories/` folder. Never keep media
  in one: it is ignored.

**See also:** [`# media:`](../tags/media.md),
[`media_video()`](../functions/media_video.md),
[cycling](../tags/media-cycle.md),
[media options](../tags/media-options.md),
[`# outfit:`](../tags/outfit.md),
[the image recipe](../../recipes/right-image-for-the-moment.md).
