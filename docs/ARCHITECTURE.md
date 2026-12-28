# Architecture

```
src/engine    Color math. No dependencies; shared by everything else.
src/presets   Readers for XMP, LRTEMPLATE, CUBE, 3DL and more, with a compatibility report.
src/main      Desktop process: files, SQLite, thumbnails, export, LUMA Remote server.
src/app       Interface (React). Reaches the computer only through platform.ts.
src/away      The Google Apps Script relay for LUMA Remote.
src/shared    Contract between the interface and its host (desktop, web, or remote).
tests         Engine, presets, service, GPU/CPU parity, and end-to-end runs.
```

## Why Electron

Color tools need predictable WebGL and color management. Electron ships the same Chromium on every system, and Node can read and write 16-bit files through libvips. The cost is a larger installer. The core (`engine`, `presets`, `app`) doesn't depend on Electron.

## One set of math, two implementations

- Preview and export use WebGL2 (`glsl.ts`, `gpu.ts`). `cpu.ts` does the same work on the processor and is the fallback for both.
- Export runs at full size, in strips, with 32-bit intermediates and 16-bit output, in a hidden window that closes itself.
- The working space is linear ProPhoto, D50. HSL, saturation, and color grading work in Oklab.
- `npm run test:gpu` compares both paths across combinations of adjustments at 8 and 16 bits.
- Highlights, shadows, clarity, texture, and dehaze use maps built from the same 1024 px reduction, so zooming or cropping doesn't change the result.

Order: decode and denoise → dehaze → white balance, exposure, calibration → highlights, shadows, clarity, texture → tone → HSL, vibrance, saturation → color balance → levels and curves → grading → LUT → sharpening → vignette → grain → output profile, with dithering at 8 bits.

## Originals

- No function opens an original for writing.
- Exports are created only if the file doesn't exist yet.
- Tests compare the hash and date of every original before and after each run.

## Performance

- Grid, list, and filmstrip create only the visible cells.
- Scanning delivers names first and metadata afterwards.
- Up to four photos export in parallel; GPU rendering is one at a time. If the GPU fails, that photo finishes on the processor.
- `LUMA_EXPORT_CPU=1` forces processor export.

## Privacy

The main process blocks requests that don't belong to the application, and the interface can't connect to other sites. There are two exceptions, both off by default: the local LUMA Remote server and the Apps Script relay you deploy yourself.

`src/main/sync.ts` defines a contract for syncing preferences. It has no provider, address, or credentials, and it rejects file paths, images, and binary data.
