/** Reads photographs. Source files are only ever opened for reading. */
import sharp, { type Sharp } from 'sharp';
import exifr from 'exifr';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { SRGB_SOURCE } from '../engine/color.ts';
import { iccName, parseIcc } from '../engine/icc.ts';
import type { Decoded } from '../shared/types.ts';

sharp.cache(false);
export const RASTER = new Set(['.jpg', '.jpeg', '.jpe', '.jfif', '.png', '.tif', '.tiff', '.webp', '.avif']);
export const RAW = new Set(['.cr2', '.cr3', '.nef', '.nrw', '.arw', '.sr2', '.raf', '.orf', '.rw2', '.dng', '.pef', '.srw', '.3fr', '.fff', '.iiq', '.rwl', '.x3f', '.erf', '.mrw']);
/** Recognised so that they show up in the report, but there is no decoder available offline. */
export const KNOWN_UNSUPPORTED = new Set(['.heic', '.heif', '.psd', '.psb', '.jxl', '.jp2', '.exr', '.hdr']);
export const isRaw = (path: string) => RAW.has(extname(path).toLowerCase());
const OPTS = { failOn: 'none', limitInputPixels: false, sequentialRead: true } as const;

/** Largest baseline/progressive JPEG stored inside a RAW container: the camera's own rendering. */
export const embeddedJpeg = (b: Uint8Array): Uint8Array | null => {
  let best: Uint8Array | null = null, area = 0;
  const measure = (start: number): { end: number; dims: number } | null => {
    let p = start + 2, dims = 0;
    while (p < b.length - 9) {
      if (b[p] !== 0xff) return null;
      const m = b[p + 1];
      if (m === 0xff) { p++; continue; }
      if (m === 0xd9) return { end: p + 2, dims };
      if (m === 0xc3) return null; // lossless sensor data
      if (m >= 0xc0 && m <= 0xc2 && b[p + 4] === 8 && b[p + 9] === 3) dims = ((b[p + 5] << 8) | b[p + 6]) * ((b[p + 7] << 8) | b[p + 8]);
      p += 2 + ((b[p + 2] << 8) | b[p + 3]);
      // entropy-coded data runs until a marker that is neither stuffing nor a restart
      if (m === 0xda) while (p < b.length - 1 && !(b[p] === 0xff && b[p + 1] !== 0 && b[p + 1] !== 0xff && (b[p + 1] < 0xd0 || b[p + 1] > 0xd7))) p++;
    }
    return null;
  };
  for (let i = 0; i < b.length - 4; i++) {
    if (b[i] !== 0xff || b[i + 1] !== 0xd8 || b[i + 2] !== 0xff) continue;
    const r = measure(i);
    if (!r) continue;
    if (r.dims > area) { area = r.dims; best = b.subarray(i, r.end); }
    i = r.end - 1;
  }
  return best;
};

const EXIF_TO_OPS: Record<number, [number, boolean]> = { 1: [0, false], 2: [0, true], 3: [180, false], 4: [180, true], 5: [90, true], 6: [90, false], 7: [270, true], 8: [270, false] };
export interface Input { input: string | Buffer; orientation: number | null }
export const openInput = async (path: string): Promise<Input> => {
  if (!isRaw(path)) return { input: path, orientation: null };
  const file = await readFile(path), jpg = embeddedJpeg(file);
  if (!jpg) throw new Error('No embedded preview in this RAW file');
  const input = Buffer.from(jpg), own = (await sharp(input, OPTS).metadata()).orientation;
  return { input, orientation: own ?? (await exifr.orientation(file).catch(() => 1)) ?? 1 };
};
const orient = (s: Sharp, i: Input) => {
  if (i.orientation === null) return s.autoOrient();
  const [angle, flop] = EXIF_TO_OPS[i.orientation] ?? [0, false];
  return (flop ? s.flop() : s).rotate(angle);
};

export const decodeImage = async (path: string, edge = 0, opened?: Input): Promise<Decoded> => {
  const src = opened ?? await openInput(path), meta = await sharp(src.input, OPTS).metadata();
  const parsed = meta.icc ? parseIcc(meta.icc) : null;
  const cmyk = meta.space === 'cmyk', managed = !!meta.icc && !parsed; // needs a full CMM
  const space = parsed ?? (managed || cmyk ? { ...SRGB_SOURCE, name: iccName(meta.icc ?? new Uint8Array()) } : SRGB_SOURCE);
  const wide = meta.depth === 'ushort' || meta.depth === 'float' || meta.bitsPerSample! > 8;
  let s = orient(sharp(src.input, { ...OPTS, ignoreIcc: !(managed || cmyk) }), src).removeAlpha();
  const turned = (src.orientation ?? meta.orientation ?? 1) > 4;
  const fullW = turned ? meta.height! : meta.width!, fullH = turned ? meta.width! : meta.height!;
  if (edge && Math.max(fullW, fullH) > edge) s = s.resize({ width: edge, height: edge, fit: 'inside' });
  s = s.toColourspace(wide ? 'rgb16' : 'srgb');
  const { data, info } = await s.raw({ depth: wide ? 'ushort' : 'uchar' }).toBuffer({ resolveWithObject: true });
  let px: Uint8Array | Uint16Array = wide ? new Uint16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (info.channels === 1) { const o = wide ? new Uint16Array(px.length * 3) : new Uint8Array(px.length * 3); for (let i = 0; i < px.length; i++) o[i * 3] = o[i * 3 + 1] = o[i * 3 + 2] = px[i]; px = o; }
  else if (info.channels !== 3) throw new Error(`Unexpected channel count ${info.channels}`);
  return { data: px, w: info.width, h: info.height, fullW, fullH, space };
};

export const makeThumb = async (path: string, edge: number): Promise<Buffer> => {
  const src = await openInput(path);
  return orient(sharp(src.input, OPTS), src).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#181818' }).toColourspace('srgb').jpeg({ quality: 84 }).toBuffer();
};

export interface FileInfo { w: number; h: number; bits: number; profile: string; camera: string; lens: string; iso: number; shutter: string; aperture: number; focal: number; taken: number }
export const readInfo = async (path: string): Promise<FileInfo> => {
  const src = await openInput(path), m = await sharp(src.input, OPTS).metadata();
  let x: any = {};
  try {
    const pick = ['Make', 'Model', 'LensModel', 'ISO', 'ExposureTime', 'FNumber', 'FocalLength', 'DateTimeOriginal', 'CreateDate'];
    const exif = m.exif && m.exif.subarray(0, 4).toString('latin1') === 'Exif' ? m.exif.subarray(6) : m.exif;
    x = (isRaw(path) || /\.tiff?$/i.test(path) ? await exifr.parse(path, { pick }) : exif ? await exifr.parse(exif, { pick }) : null) ?? {};
  } catch { /* damaged metadata never blocks a photograph */ }
  const turned = (src.orientation ?? m.orientation ?? 1) > 4, t: number = x.ExposureTime ?? 0, when = x.DateTimeOriginal ?? x.CreateDate;
  const make = String(x.Make ?? '').trim(), model = String(x.Model ?? '').trim();
  return {
    w: (turned ? m.height : m.width) ?? 0, h: (turned ? m.width : m.height) ?? 0,
    bits: m.depth === 'ushort' ? 16 : m.depth === 'float' ? 32 : m.bitsPerSample ?? 8,
    profile: m.icc ? iccName(m.icc) : m.space === 'cmyk' ? 'CMYK (untagged)' : 'Untagged (sRGB)',
    camera: model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`.trim(), lens: String(x.LensModel ?? '').replace(/\0/g, '').trim(),
    iso: Number(Array.isArray(x.ISO) ? x.ISO[0] : x.ISO) || 0, shutter: t ? (t >= 0.3 ? `${+t.toFixed(1)}s` : `1/${Math.round(1 / t)}`) : '', aperture: +(x.FNumber ?? 0), focal: Math.round(x.FocalLength ?? 0),
    taken: when instanceof Date && !Number.isNaN(+when) ? +when : 0,
  };
};

/** EXIF block of the source. TIFF and most RAW files are themselves the EXIF container. */
export const sourceExif = async (path: string, embedded: Uint8Array | undefined): Promise<Uint8Array | undefined> => {
  if (!isRaw(path) && !/\.tiff?$/i.test(path)) return embedded;
  const b = await readFile(path), sig = b.readUInt32BE(0);
  return sig === 0x49492a00 || sig === 0x4d4d002a ? b : embedded;
};
