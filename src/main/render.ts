/** Full-resolution export of one photograph: decode, develop, geometry, resize, sharpen, encode. */
import sharp from 'sharp';
import { open, mkdir, unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { compile, needsMaps, type Compiled } from '../engine/compile.ts';
import type { SourceSpace } from '../engine/color.ts';
import { Cancelled, develop, outputSharpen, to8bit, type DevelopOptions } from '../engine/cpu.ts';
import { resample } from '../engine/geom.ts';
import { makeIcc } from '../engine/icc.ts';
import { MAP_EDGE, buildMaps, type Maps } from '../engine/maps.ts';
import type { Params } from '../engine/params.ts';
import type { ExportSettings, LutPayload } from '../shared/types.ts';
import { decodeImage, openInput, sourceExif } from './decode.ts';
import { cleanExif, cleanXmp, encodeTiff, tagJpeg, tagPng, tagWebp, type Extras } from './write.ts';

export const SOFTWARE = 'LUMA 0.1';
export const EXT = { jpeg: '.jpg', png: '.png', tiff: '.tif', webp: '.webp', avif: '.avif' } as const;
export interface Task { path: string; params: Params; lut: LutPayload | null; settings: ExportSettings; dir: string; name: string }
export type Developer = (src: Uint8Array | Uint16Array, w: number, h: number, space: SourceSpace, c: Compiled, maps: Maps | null, o: DevelopOptions) => Promise<Uint16Array>;

/** Characters Windows rejects, reserved device names and trailing dots. */
export const safeName = (s: string): string => {
  const n = s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 180);
  return !n ? 'photo' : /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? `_${n}` : n;
};
/** Create a file that did not exist before. Existing files are never opened for writing. */
export const writeNew = async (dir: string, name: string, ext: string, data: Uint8Array): Promise<string> => {
  await mkdir(dir, { recursive: true });
  for (let i = 0; ; i++) {
    const path = join(dir, `${name}${i ? `-${i + 1}` : ''}${ext}`);
    let f;
    try { f = await open(path, 'wx'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST' && i < 10000) continue; throw e; }
    try { await f.writeFile(data); await f.close(); return path; } catch (e) { await f.close().catch(() => {}); await unlink(path).catch(() => {}); throw e; }
  }
};
const targetSize = (w: number, h: number, s: ExportSettings): [number, number] => {
  const k = s.resize === 'long' ? s.edge / Math.max(w, h) : s.resize === 'short' ? s.edge / Math.min(w, h) : s.resize === 'custom' ? Math.min(s.width / w, s.height / h) : 1;
  return k >= 1 || !(k > 0) ? [w, h] : [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
};

export const renderPhoto = async (t: Task, run: Developer, onProgress: (p: number) => void, cancelled: () => boolean): Promise<string> => {
  const stop = () => { if (cancelled()) throw new Cancelled(); };
  const s = t.settings, input = await openInput(t.path);
  const [img, small] = await Promise.all([decodeImage(t.path, 0, input), needsMaps(t.params) ? decodeImage(t.path, MAP_EDGE, input) : null]); stop(); onProgress(0.1);
  const c = compile(t.params, t.lut);
  let maps: Maps | null = null;
  if (small) { maps = buildMaps(small.data, small.w, small.h, small.space); stop(); }
  const space = s.format === 'avif' ? 'srgb' : s.space;
  const full = await run(img.data, img.w, img.h, img.space, c, maps, { out: space, crop: t.params.crop, onProgress: (p) => onProgress(0.1 + p * 0.6), cancelled }); stop();
  let { data, w, h } = resample(full, img.w, img.h, t.params.crop); stop(); onProgress(0.75);
  const [tw, th] = targetSize(w, h, s), resized = tw !== w || th !== h;
  if (resized) {
    const r = await sharp(data, { raw: { width: w, height: h, channels: 3 }, limitInputPixels: false }).toColourspace('rgb16').resize(tw, th, { fit: 'fill', kernel: 'lanczos3' }).raw({ depth: 'ushort' }).toBuffer({ resolveWithObject: true });
    data = new Uint16Array(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength)); w = r.info.width; h = r.info.height;
  }
  if (s.sharpen) outputSharpen(data, w, h, [0, 0.35, 0.7, 1.1][s.sharpen]);
  stop(); onProgress(0.85);

  const deep = s.bits === 16 && (s.format === 'tiff' || s.format === 'png');
  const px = deep ? data : to8bit(data, !c.neutral || resized || space !== 'srgb'), raw = { raw: { width: w, height: h, channels: 3 as const }, limitInputPixels: false };
  const meta = await sharp(input.input, { failOn: 'none', limitInputPixels: false }).metadata(), x: Extras = {};
  if (s.embedIcc) x.icc = makeIcc(space);
  if (s.metadata !== 'none') { x.exif = cleanExif(await sourceExif(t.path, meta.exif), w, h, space === 'srgb', s.metadata, SOFTWARE); if (s.metadata === 'all') x.xmp = cleanXmp(meta.xmp); }
  let out: Buffer;
  if (s.format === 'tiff') out = encodeTiff(px, w, h, x);
  else if (s.format === 'jpeg') out = tagJpeg(await sharp(px, raw).jpeg({ quality: s.quality, chromaSubsampling: s.quality >= 90 ? '4:4:4' : '4:2:0', optimiseCoding: true }).toBuffer(), x);
  else if (s.format === 'png') out = tagPng(await (deep ? sharp(px, raw).toColourspace('rgb16') : sharp(px, raw)).png({ compressionLevel: 6 }).toBuffer(), x);
  else if (s.format === 'webp') out = tagWebp(await sharp(px, raw).webp({ quality: s.quality, smartSubsample: true }).toBuffer(), w, h, x);
  else out = await sharp(px, raw).avif({ quality: s.quality, chromaSubsampling: '4:4:4', effort: 4 }).toBuffer();
  stop(); onProgress(0.95);
  return writeNew(t.dir, t.name, EXT[s.format], out);
};
export const outputName = (pattern: string, v: { path: string; seq: number; taken: number; rating: number; preset?: string }): string => {
  const d = new Date(v.taken || Date.now()), p2 = (n: number) => String(n).padStart(2, '0');
  return safeName((pattern || '{name}').replace(/\{(\w+)\}/g, (m, k) => ({ name: basename(v.path, extname(v.path)), seq: String(v.seq).padStart(4, '0'), date: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`, rating: String(v.rating) } as Record<string, string>)[k] ?? m));
};
