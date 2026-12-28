# Using LUMA

## Browse and choose

Open a folder, or drop one on `Luma.cmd` when you run from source. The counter at the bottom left opens a report of what was read and what wasn't.

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| G / E / D / C | Grid, Loupe, Develop, Compare | Ctrl+C / Ctrl+V | Copy / paste adjustments |
| F | Full screen | Ctrl+Shift+C / V | Choose what to copy / paste it |
| Space | Enlarge, or 100% in Develop | Ctrl+Alt+V | Paste color only |
| Arrows | Move (add Shift to extend) | Ctrl+Shift+S | Sync the selection |
| 0–5 | Star rating | Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| P / X / U | Pick, reject, clear flag | R / W | Crop / gray picker |
| 6–9 | Color labels | \ · Y · J | Before, split view, clipping |
| K | Brush mask (`[` and `]` change its size) | Shift+K / Shift+L | Mask by color / luminance |
| S | Favorite the preset | Tab / Shift+Tab | Hide panels |

Change any of them in **Settings › Keyboard shortcuts**. LUMA warns you if a key is already taken.

Crop and masks aren't copied between photos unless you select them in the copy dialog.

## Load preset packs

**Load packs…** looks through a folder and lists its packs without loading them. Load only the ones you need and unload them when you're done. Your files aren't moved, renamed, or changed, and photos keep their look after a pack is unloaded.

Packs often repeat each look for several cameras and formats. LUMA keeps one version of each look, preferring Canon. To prefer another camera, set the `LUMA_CAMERA` environment variable to `nikon`, `sony`, `fuji`, `leica`, `olympus`, `panasonic`, or `pentax` before starting LUMA.

## Edit from a tablet or phone at home

1. On the computer, open a folder and press the **LUMA Remote** button in the top bar. Turn on **Let paired devices connect**.
2. If Windows asks, allow LUMA on private networks.
3. On the tablet or phone, on the same Wi-Fi, scan the QR code. You can also type the address in the browser and then the code.

You can pair up to 8 devices; each one needs its own code. Remove a device from the same window. For one-tap access, add the page to your home screen.

LUMA must stay open on the computer. Devices receive reduced copies, not originals. **The Wi-Fi connection isn't encrypted, so use a network you trust.** You need Safari 16 or later, or a current version of Chrome.

**It can't find the computer?** Check that both use the same Wi-Fi and that Windows treats it as a private network.

## Edit away from home

Set this up once on the computer: **LUMA Remote › Away from home › Set up…**

1. Copy the script, open Google Apps Script in your own account, paste, and save.
2. Choose **Deploy › New deployment › Web app**. Execute as **Me**. Who has access: **Anyone**.
3. Paste the address ending in `/exec` into LUMA and press **Connect**.

Before you leave, press **Take away…** on the tablet or phone to download a file with reduced copies. Away from home, open the LUMA page and pick that file. You need the internet to open the page and send changes, not to edit. This needs Safari 16.4 or later, or a current version of Chrome.

"Anyone" lets your device reach the script without signing in to Google. Requests need a key that LUMA generates for you, so don't share the key or the setup link. The relay has been tested against a simulated Apps Script; treat it as experimental.

## Where LUMA keeps things

| What | Where |
| --- | --- |
| Edits, ratings, history, collections, preferences | `%APPDATA%\LUMA\luma.db` |
| Your own and imported presets (copies) | `%APPDATA%\LUMA\presets` |
| Color tables used by your edits | `%APPDATA%\LUMA\luts` |
| Thumbnails (safe to delete) | `%APPDATA%\LUMA\thumbs` |

Uninstalling LUMA leaves this folder in place. Back up `luma.db` with LUMA closed.

---

[Back to the README](README.md) · [donhko.land](https://donhko.land)
