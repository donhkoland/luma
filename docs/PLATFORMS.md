# Platforms

| Platform | Status |
| --- | --- |
| Windows 10 or later, x64 | Supported and tested |
| macOS, Apple silicon and Intel | Configured, **not tested**. Build it on a Mac with `npm ci` and `npm run dist:mac` |
| LUMA Remote on iPad, iPhone, and Android | Tested in WebKit and Chromium engines at tablet and phone sizes; more feedback from real devices is welcome |
| Web app | Tested in Chromium; real phones and tablets still need testing |
| Linux | Not configured |

## Web app

`npm run build:web` creates `dist/web`, an installable web app with the same engine and interface. Serve it over **HTTPS**. Photos are processed on the device.

| | Desktop | Web |
| --- | --- | --- |
| Open folders | Yes | Desktop Chrome and compatible browsers; pick photos on iPhone and iPad |
| Return to a session | Automatic | Choose the photos again; edits come back |
| Export | JPEG, PNG, TIFF, WebP, AVIF; up to 16-bit | JPEG, PNG, WebP; 8-bit sRGB, without metadata |

To try it locally:

```sh
npm run web
```
