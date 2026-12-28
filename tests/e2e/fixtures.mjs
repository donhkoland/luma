// Photographs for tests: drawn locally, with known EXIF. Nothing real is used.
import sharp from 'sharp';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export const scene = async (w, h, seed) => {
  const px = Buffer.alloc(w * h * 3); let r = seed * 7919 + 1; const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 6;
  for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = x / w, v = y / h, sky = v < 0.55, d = Math.hypot(u - 0.3 - seed * 0.04, v - 0.35), n = rnd(), sun = Math.max(0, 1 - d * 6) * 140; const c = sky ? [70 + v * 200, 120 + v * 130, 190 + v * 40] : [150 - v * 90 + u * 40, 110 - v * 50, 70 - v * 30]; px[k++] = Math.min(255, Math.max(0, c[0] + sun + n)); px[k++] = Math.min(255, Math.max(0, c[1] + sun * 0.9 + n)); px[k++] = Math.min(255, Math.max(0, c[2] + sun * 0.5 + n)); }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } });
};
export const makeFolder = async (dir, n = 8) => {
  mkdirSync(join(dir, 'Second day'), { recursive: true });
  await Promise.all(Array.from({ length: n }, async (_, i) => { const w = i % 4 === 3 ? 1200 : 1800, h = i % 4 === 3 ? 1800 : 1200, f = join(dir, i % 3 === 2 ? 'Second day' : '.', `LUMA_${String(i + 1).padStart(4, '0')}.jpg`); await (await scene(w, h, i)).withExif({ IFD0: { Make: 'Test', Model: `Camera ${i % 2 ? 'B' : 'A'}`, Copyright: 'Test author' }, IFD2: { ISOSpeedRatings: '200', FNumber: '28/10', ExposureTime: '1/250', FocalLength: '35/1', DateTimeOriginal: `2026:05:0${1 + (i % 8)} 10:00:00` } }).jpeg({ quality: 92 }).toFile(f); }));
  writeFileSync(join(dir, 'broken.jpg'), Buffer.from('not a photograph'));
  await (await scene(1500, 1000, 5)).tiff({ compression: 'none' }).toFile(join(dir, 'scan.tif'));
};
/** Hundreds of small photographs from a few encoded ones: only the count matters here. */
export const makeMany = async (dir, n) => {
  mkdirSync(dir, { recursive: true }); const src = await Promise.all(Array.from({ length: 6 }, async (_, i) => (await scene(900, 600, i)).jpeg({ quality: 85 }).toBuffer()));
  for (let i = 0; i < n; i++) { const d = join(dir, `Set ${1 + Math.floor(i / 250)}`); if (i % 250 === 0) mkdirSync(d, { recursive: true }); const f = join(d, `P${String(i).padStart(5, '0')}.jpg`); writeFileSync(f, src[i % 6]); utimesSync(f, 1.7e9 + i, 1.7e9 + i); }
};
/** A made-up preset collection, so nothing depends on packs somebody owns. */
export const makePresets = (root) => {
  const dir = join(root, 'presets', 'Test looks'), kinds = ['Portrait', 'Natural', 'Film', 'Cinematic', 'BW', 'Landscape']; mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 120; i++) writeFileSync(join(dir, `${kinds[i % 6]} look ${String(i + 1).padStart(3, '0')}.xmp`), `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:PresetType="Normal" crs:Contrast2012="${10 + (i % 60)}" crs:Vibrance="${(i * 7) % 50}" crs:Shadows2012="${i % 37}"/></rdf:RDF></x:xmpmeta>`);
  for (let k = 0; k < 6; k++) { const n = 9, l = [`LUT_3D_SIZE ${n}`]; for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) l.push([(r / 8) ** (0.8 + k * 0.05), g / 8, (b / 8) * (0.95 - k * 0.04)].map((v) => v.toFixed(5)).join(' ')); writeFileSync(join(dir, `${kinds[k]} table.cube`), l.join('\n')); }
  return root;
};
