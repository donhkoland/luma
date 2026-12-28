# LUMA: open-source photo editor for color grading, presets and LUTs

[Download for Windows](https://github.com/donhkoland/luma/releases/latest) · [donhko.land](https://donhko.land) · [Changelog](CHANGELOG.md)

**Grade a whole shoot. Keep every original.**

LUMA is a free desktop workspace for photographers who edit in series. Open a folder, find a look, match it across the set, and export. Everything runs on your computer. There's no account, no upload, and no telemetry.

![LUMA Develop view: a photograph of a mountain lake with color adjustments on the right and preset previews below](docs/images/develop.png)

## What you can do

- **Grade color.** Exposure, white balance, curves, HSL, color wheels, levels, vignette, and grain.
- **Use the presets you own.** Load Lightroom-style XMP and LRTEMPLATE presets, plus CUBE, 3DL, and other LUTs. Preview them on your own photo before you commit.
- **Match a series.** Copy and paste adjustments, sync a selection, or compare frames side by side.
- **Work on part of a photo.** Mask by color, by luminance, or with a brush.
- **Crop and correct perspective.** The frame moves over the picture and never leaves empty corners.
- **Cull quickly.** Star ratings, flags, color labels, filters, and full keyboard control.
- **Export in batches.** JPEG, PNG, WebP, AVIF, and TIFF up to 16-bit, rendered on the GPU.
- **Keep going on an iPad.** Pair over your own Wi-Fi and edit in Safari, with nothing to install.

![LUMA grid view with a folder of mountain landscape photographs](docs/images/grid.png)

## Install on Windows

1. Download `LUMA-Setup-0.4.0.exe` from the [latest release](https://github.com/donhkoland/luma/releases/latest).
2. Run it. It installs for your user only and doesn't need administrator rights.
3. The installer isn't code-signed, so Windows SmartScreen may warn you. Compare the SHA-256 checksum in the release notes, or build it from source.

You need 64-bit Windows 10 or later. A macOS build is configured but hasn't been tested. See [Platforms](docs/PLATFORMS.md).

## Start with one folder

1. Choose **Open folder**. You can browse while LUMA is still reading the photos.
2. Press `D` to open Develop. Presets are below the photo and adjustments are on the right.
3. Press `Ctrl+C`, select more photos, then press `Ctrl+V` to match them.
4. Press `Ctrl+E` to export. Files go to a `LUMA_EXPORT` folder inside the one you opened.

Double-click a control to reset it. Hold `Shift` while dragging for finer steps. The [usage guide](USAGE.md) covers shortcuts, preset packs, and the iPad.

## Your photos stay yours

- LUMA never opens an original for writing. Edits live in a local database.
- Exports never overwrite a file. If a name is taken, LUMA adds `-2`, `-3`, and so on.
- The desktop app blocks outside network requests. iPad access and the optional Google Apps Script relay are off until you turn them on.
- The relay carries adjustments, ratings, and export requests. It never carries photos, thumbnails, or file names.

## Know the limits

- **RAW files use the JPEG preview stored by the camera.** LUMA doesn't develop sensor data. For full dynamic range, convert to 16-bit TIFF first.
- XMP and LRTEMPLATE presets are interpreted by LUMA's own engine, so results are close, not identical. LUTs are applied exactly.
- DCP camera profiles, lens profiles, HEIC, and PSD aren't supported.
- There's no healing or clone tool.
- No presets are included. Bring packs you have the right to use.

Full details: [formats and compatibility](docs/FORMATS.md).

## Questions

**Is LUMA a free Lightroom alternative?**
It covers culling, color, presets, masks, and batch export. It doesn't replace RAW development, healing, or cloud libraries.

**Can I use my Lightroom presets?**
Yes, XMP and LRTEMPLATE files load. Each preset shows how much of it LUMA can reproduce.

**Can I use LUTs on photos?**
Yes. CUBE, 3DL, LOOK, MGA, and PNG tables work, with an amount slider.

**Does it work offline?**
Yes. The only step that needs the internet is the optional iPad setup for working away from home.

## Build from source

You need Node.js 24 or later.

```sh
git clone https://github.com/donhkoland/luma.git
cd luma
npm ci
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm test` | Engine, preset, and service tests |
| `npm run test:gpu` | Compares GPU and CPU color |
| `npm run test:e2e` | Drives the real application window |
| `npm run dist:win` | Builds the Windows installer |

Built with Electron, TypeScript, React, WebGL2, and sharp. Read about the [architecture](docs/ARCHITECTURE.md) or see how to [contribute](CONTRIBUTING.md).

## License

[MIT](LICENSE). Dependencies keep their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md). The photographs in `docs/images` are © [donhko.land](https://donhko.land), all rights reserved, and aren't covered by the MIT license. LUMA isn't affiliated with or endorsed by Adobe, VSCO, or any preset maker. Product names are used only to describe compatibility.

---

Made by [donhko.land](https://donhko.land). Part of [Tools](https://github.com/donhkoland/Tools). If LUMA helps with a shoot, **give @donhkoland a shout**. It's optional.
