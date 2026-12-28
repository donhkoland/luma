# Formats and compatibility

## Photos

| Format | Open | Export |
| --- | --- | --- |
| JPEG, PNG, WebP | Yes | Yes |
| TIFF | Yes, 8 and 16-bit | Yes, 8 and 16-bit |
| AVIF | Yes | sRGB, without metadata |
| RAW (CR2, CR3, NEF, ARW, RAF, DNG, and others) | The JPEG the camera stores inside | No |
| HEIC, PSD, JPEG XL | Listed, not opened | No |

**RAW:** LUMA doesn't develop sensor data. It works on the camera's 8-bit preview, which may have a lower resolution. For full dynamic range, develop to 16-bit TIFF first.

Input ICC profiles are respected. Export to sRGB, Adobe RGB, Display P3, or ProPhoto with an embedded profile. EXIF, GPS, author, and descriptive XMP are kept, so **check location data before you publish an export**. Private maker notes and Adobe develop settings are removed. Transparency is discarded.

## Presets and LUTs

Each preset has a dot: full means faithful, half means partial, empty means unsupported. **Compatibility details** explains every setting. **Compatibility inventory** summarizes your library and exports it as CSV.

| Format | Result |
| --- | --- |
| CUBE, 3DL, MGA, LOOK, PNG table | Faithful: the same table is used |
| XMP with an embedded table | Faithful: the table is read from the file |
| ACV curves | Faithful at every point |
| XMP and LRTEMPLATE settings | Partial: same controls and direction, LUMA's own response |
| DNG preset | Partial, like XMP |
| DCP camera profile | Unsupported |
| ICC / ICM | Unsupported: it describes a device, not a look |

**Why no DCP?** These profiles also correct each camera's sensor. Applied to a photo that's already developed, they produce false colors.

Lens profiles, chromatic aberration, preset masks, and automatic tone or white balance are reported, not simulated.

## Other limits

- The preview uses sRGB, or P3 if the display supports it. It doesn't use your monitor's own calibration profile.
- Up to eight masks per photo. There's no healing or clone tool.
- The installer isn't code-signed.
