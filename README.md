# LUMA: open-source photo editor for desktop, tablet and phone

[Download for Windows](https://github.com/donhkoland/luma/releases/latest) · [donhko.land](https://donhko.land) · [Changelog](CHANGELOG.md)

**Your desktop does the work. Your hands are free to roam.**

![The same mountain lake photo open in LUMA on a computer, a tablet and a phone, all showing the same color look](docs/images/remote.png)

Pick up a tablet or phone, scan a code, and your whole shoot is there. Choose a look on the sofa and watch it land on the big screen. No app to install, no account, no cloud.

LUMA is a free, open-source workspace for photographers who edit in series. Open a folder, find a look, match it across the set, and export at full quality from your computer.

## LUMA Remote: edit from your tablet or phone

**Scan. Touch. Done.**

1. Open a folder in LUMA on your computer and press the **LUMA Remote** button.
2. Scan the QR code with your tablet or phone, on the same Wi-Fi.
3. Start editing. Changes appear on both screens as you make them.

| From your hand | On your computer |
| --- | --- |
| Browse the open folder and select photos | Originals stay where they are |
| Try presets and LUTs on the photo itself | Every edit is saved in your library |
| Adjust light and color, crop, copy and paste | Masks and advanced edits are kept |
| Ask for an export | You confirm it, and it renders at full quality |

<p align="center"><img src="docs/images/phone.png" width="560" alt="LUMA Remote on a phone: a grid of mountain photographs, and a lake photo with its histogram and light controls"></p>

![LUMA Remote on a tablet: a lake photo with presets on the right and the filmstrip below](docs/images/tablet.png)

**Lose the Wi-Fi? Keep going.** Changes wait on your device and arrive when it reconnects.

**Leaving home? Take the shoot with you.** Download one file with reduced copies and your presets, then edit anywhere, even with the computer off. Only your adjustments travel back, through a script in your own Google account. This part is optional and experimental. [Set it up](USAGE.md#edit-away-from-home).

**Private by design.** Remote is off until you turn it on. It accepts only devices on your local network that you've paired with a one-time code. Your originals never leave the computer. The Wi-Fi connection isn't encrypted, so use a network you trust.

Works in Safari 16 or later on iPad and iPhone, and in Chrome on Android. It's tested in both browser engines at tablet and phone sizes; [reports from real devices](https://github.com/donhkoland/luma/issues) are very welcome.

## The desktop workspace

![LUMA Develop view: a photograph of a mountain lake with color adjustments on the right and preset previews below](docs/images/develop.png)

## What you can do

- **Grade color.** Exposure, white balance, curves, HSL, color wheels, levels, vignette, and grain.
- **Use the presets you own.** Load Lightroom-style XMP and LRTEMPLATE presets, plus CUBE, 3DL, and other LUTs. Preview them on your own photo before you commit.
- **Match a series.** Copy and paste adjustments, sync a selection, or compare frames side by side.
- **Work on part of a photo.** Mask by color, by luminance, or with a brush.
- **Crop and correct perspective.** The frame moves over the picture and never leaves empty corners.
- **Cull quickly.** Star ratings, flags, color labels, filters, and full keyboard control.
- **Export in batches.** JPEG, PNG, WebP, AVIF, and TIFF up to 16-bit, rendered on the GPU.

![LUMA grid view with a folder of mountain landscape photographs](docs/images/grid.png)

## Install on Windows

1. Download `LUMA-Setup-0.5.0.exe` from the [latest release](https://github.com/donhkoland/luma/releases/latest).
2. Run it. It installs for your user only and doesn't need administrator rights.
3. The installer isn't code-signed, so Windows SmartScreen may warn you. Compare the SHA-256 checksum in the release notes, or build it from source.

You need 64-bit Windows 10 or later. A macOS build is configured but hasn't been tested. See [Platforms](docs/PLATFORMS.md).

## Start with one folder

1. Choose **Open folder**. You can browse while LUMA is still reading the photos.
2. Press `D` to open Develop. Presets are below the photo and adjustments are on the right.
3. Press `Ctrl+C`, select more photos, then press `Ctrl+V` to match them.
4. Press `Ctrl+E` to export. Files go to a `LUMA_EXPORT` folder inside the one you opened.

Double-click a control to reset it. Hold `Shift` while dragging for finer steps. The [usage guide](USAGE.md) covers shortcuts, preset packs, and LUMA Remote.

## Your photos stay yours

- LUMA never opens an original for writing. Edits live in a local database.
- Exports never overwrite a file. If a name is taken, LUMA adds `-2`, `-3`, and so on.
- The desktop app blocks outside network requests. LUMA Remote and the optional Google Apps Script relay are off until you turn them on.
- The relay carries adjustments, ratings, and export requests. It never carries photos, thumbnails, or file names.

## Know the limits

- **RAW files use the JPEG preview stored by the camera.** LUMA doesn't develop sensor data. For full dynamic range, convert to 16-bit TIFF first.
- XMP and LRTEMPLATE presets are interpreted by LUMA's own engine, so results are close, not identical. LUTs are applied exactly.
- DCP camera profiles, lens profiles, HEIC, and PSD aren't supported.
- There's no healing or clone tool.
- No presets are included. Bring packs you have the right to use.

Full details: [formats and compatibility](docs/FORMATS.md).

## Questions

**Can I edit photos on my iPad or phone without an app?**
Yes. LUMA Remote opens in the browser and works with the photos on your computer.

**Do my photos go to the cloud?**
No. On your Wi-Fi they travel straight from your computer to your device, as reduced copies.

**Is LUMA a free Lightroom alternative?**
It covers culling, color, presets, masks, and batch export. It doesn't replace RAW development, healing, or cloud libraries.

**Can I use my Lightroom presets?**
Yes, XMP and LRTEMPLATE files load. Each preset shows how much of it LUMA can reproduce.

**Can I use LUTs on photos?**
Yes. CUBE, 3DL, LOOK, MGA, and PNG tables work, with an amount slider.

**Does it work offline?**
Yes. LUMA Remote needs your local Wi-Fi, not the internet. Only the optional setup for working away from home goes online.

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
