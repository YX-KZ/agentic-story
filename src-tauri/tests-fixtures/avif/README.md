# AVIF decode fixtures

Synthetic 64×48 frames of solid `#C03020`, used by `src-tauri/src/media/avif.rs`
tests. Regenerate with any FFmpeg that has `libaom-av1`:

```bash
ffmpeg -f lavfi -i color=c=0xC03020:s=64x48 -frames:v 1 -c:v libaom-av1 -still-picture 1 -pix_fmt yuv420p -crf 10 yuv420_8bit.avif
ffmpeg -f lavfi -i color=c=0xC03020:s=64x48 -frames:v 1 -c:v libaom-av1 -still-picture 1 -pix_fmt yuv444p10le -crf 10 yuv444_10bit.avif
ffmpeg -f lavfi -i color=c=0xC03020:s=64x48:r=10:d=0.5 -c:v libaom-av1 -pix_fmt yuv420p -crf 10 animated.avif
```

`animated.avif` has major brand `avis` (an image sequence that also carries a
primary still item).
