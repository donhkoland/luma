/** Reads every supported preset container. Pure functions over bytes: usable in Node, workers and the PWA. */
import { convertLut, lutFrom1D, type Lut3D } from '../engine/lut.ts';
import { iccName } from '../engine/icc.ts';
import { sanitize, type Curve, type Params } from '../engine/params.ts';
import { mapSettings, parseLua, parseXmp, type Settings } from './adobe.ts';
import type { Fidelity, Parsed, ReportItem } from './types.ts';

export type PngDecoder = (bytes: Uint8Array) => Promise<{ w: number; h: number; rgb: Uint8Array | Uint16Array; max: number }>;
export const PRESET_EXT = /\.(xmp|lrtemplate|dcp|cube|3dl|look|mga|acv|icc|icm|luma|dng|png|pdf|txt|zip)$/i;

const text = (b: Uint8Array) => new TextDecoder(b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(b);
const worst = (r: ReportItem[]): Fidelity => {
  if (!r.length) return 'faithful';
  const ok = r.filter((x) => x.status !== 'unsupported');
  return !ok.length ? 'unsupported' : r.every((x) => x.status === 'faithful') ? 'faithful' : 'partial';
};

// ---- Adobe embedded RGB tables -------------------------------------------------------------------
const B85 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?`'|()[]{}@%$#";
const inflate = async (b: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
export const decodeTable = async (s: string): Promise<{ lut: Lut3D; note: string }> => {
  const out = new Uint8Array(Math.ceil((s.length * 4) / 5) + 4);
  let n = 0;
  for (let i = 0; i < s.length; i += 5) {
    const len = Math.min(5, s.length - i); let v = 0, m = 1;
    for (let j = 0; j < len; j++) { const d = B85.indexOf(s[i + j]); if (d < 0) throw new Error('Invalid table text'); v += d * m; m *= 85; }
    for (let j = 0; j < len - 1; j++) out[n++] = Math.floor(v / 256 ** j) & 255;
  }
  const size = new DataView(out.buffer).getUint32(0, true), raw = await inflate(out.subarray(4, n));
  if (raw.length !== size) throw new Error('Table size mismatch');
  const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), u = (o: number) => d.getUint32(o, true);
  if (u(0) !== 1) throw new Error('Not an RGB table');
  const dims = u(8), div = u(12), cnt = dims === 3 ? div ** 3 : div, nop = (i: number) => Math.floor((i * 65535 + (div >> 1)) / (div - 1));
  if (div < 2 || div > 4096 || (dims === 3 && div > 64) || raw.length < 16 + cnt * 6 + 12) throw new Error('Unsupported table');
  const data = new Float32Array(cnt * 3), tail = 16 + cnt * 6;
  for (let i = 0; i < cnt; i++) {
    // stored with blue fastest; each sample is a 16-bit difference from identity
    const idx = dims === 3 ? [Math.floor(i / (div * div)), Math.floor(i / div) % div, i % div] : [i, i, i];
    const o = dims === 3 ? (idx[0] + idx[1] * div + idx[2] * div * div) * 3 : i * 3;
    for (let c = 0; c < 3; c++) data[o + c] = ((d.getUint16(16 + i * 6 + c * 2, true) + nop(idx[c])) & 0xffff) / 65535;
  }
  const prim = u(tail), gamma = u(tail + 4), base = dims === 3 ? { size: div, data } : lutFrom1D(div, data);
  return { lut: convertLut(base.size, base.data, prim, gamma), note: `${dims}D table, ${div} steps, ${['sRGB', 'Adobe RGB', 'ProPhoto', 'Display P3', 'Rec. 2020'][prim]}` };
};

// ---- LUT files -----------------------------------------------------------------------------------
const rows = (t: string): number[][] => {
  const r: number[][] = [];
  for (const line of t.split(/\r?\n/)) { const l = line.trim(); if (!/^[-+.\d]/.test(l)) continue; const v = l.split(/[\s,]+/).map(Number); if (v.every(Number.isFinite)) r.push(v); }
  return r;
};
const root = (n: number) => { const s = Math.round(Math.cbrt(n)); return s ** 3 === n ? s : 0; };
const blueFastest = (v: number[][], size: number, max: number, skip = 0): Float32Array => {
  const d = new Float32Array(size ** 3 * 3);
  for (let i = 0; i < v.length; i++) {
    const r = Math.floor(i / (size * size)), g = Math.floor(i / size) % size, b = i % size, o = (r + g * size + b * size * size) * 3;
    for (let c = 0; c < 3; c++) d[o + c] = v[i][c + skip] / max;
  }
  return d;
};
/** A table measured between `lo` and `hi`, read again at even steps of 0–1. */
const toUnit = (d: Float32Array, n: number, lo: number[], hi: number[]): Float32Array => {
  const o = new Float32Array(d.length), ax = [0, 1, 2].map((c) => Array.from({ length: n }, (_, i) => { const x = Math.min(1, Math.max(0, (i / (n - 1) - lo[c]) / (hi[c] - lo[c]))) * (n - 1), j = Math.min(n - 2, Math.floor(x)); return [j, x - j]; }));
  for (let b = 0, k = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++, k += 3) { const [rj, rf] = ax[0][r], [gj, gf] = ax[1][g], [bj, bf] = ax[2][b]; for (let q = 0; q < 8; q++) { const w = (q & 1 ? rf : 1 - rf) * (q & 2 ? gf : 1 - gf) * (q & 4 ? bf : 1 - bf); if (w) { const i = (rj + (q & 1) + (gj + ((q >> 1) & 1)) * n + (bj + (q >> 2)) * n * n) * 3; o[k] += d[i] * w; o[k + 1] += d[i + 1] * w; o[k + 2] += d[i + 2] * w; } } }
  return o;
};
export const parseCube = (t: string): { lut: Lut3D; title: string; note: string } => {
  const title = /^\s*TITLE\s+"?([^"\r\n]*)"?/m.exec(t)?.[1]?.trim() ?? '', s3 = +(/^\s*LUT_3D_SIZE\s+(\d+)/m.exec(t)?.[1] ?? 0), s1 = +(/^\s*LUT_1D_SIZE\s+(\d+)/m.exec(t)?.[1] ?? 0);
  const v3 = (k: string, d: number) => { const m = new RegExp(`^\\s*${k}\\s+(\\S+)\\s+(\\S+)\\s+(\\S+)`, 'm').exec(t); return m ? m.slice(1, 4).map(Number) : [d, d, d]; };
  const lo = v3('DOMAIN_MIN', 0), hi = v3('DOMAIN_MAX', 1), v = rows(t);
  const dom = lo.some((x) => x !== 0) || hi.some((x) => x !== 1); if (dom && (!s3 || hi.some((x, i) => !(x - lo[i] > 0.05)))) throw new Error('Input domain other than 0–1 is not supported');
  if (s3 && s1) throw new Error('Combined 1D + 3D tables are not supported');
  const n = s3 ? s3 ** 3 : s1;
  if (!n || s3 > 129 || v.length !== n || v.some((x) => x.length !== 3)) throw new Error(`Expected ${n} rows, found ${v.length}`);
  const data = dom ? toUnit(Float32Array.from(v.flat()), s3, lo, hi) : Float32Array.from(v.flat());
  return { lut: s3 ? { size: s3, data, space: 'srgb' } : lutFrom1D(s1, data), title, note: s3 ? `${s3}³ table` : `1D table, ${s1} steps` };
};
const parse3dl = (t: string) => {
  let v = rows(t); let mesh: number[] | null = null;
  if (v.length && (v[0].length > 3 || (!root(v.length) && root(v.length - 1)))) { mesh = v[0]; v = v.slice(1); }
  v = v.filter((x) => x.length === 3);
  const size = root(v.length); if (!size) throw new Error(`Not a cubic table (${v.length} rows)`);
  let top = 0; for (const x of v) for (const y of x) top = Math.max(top, y);
  const max = top <= 1 ? 1 : top <= 1023 ? 1023 : top <= 4095 ? 4095 : 65535;
  if (mesh) { const m = mesh, e = m[m.length - 1], bad = m.some((x, i) => Math.abs(x / e - i / (m.length - 1)) > 0.01); if (bad || m.length !== size) throw new Error('Non-uniform input mesh is not supported'); }
  return { lut: { size, data: blueFastest(v, size, max), space: 'srgb' as const }, note: `${size}³ table, ${Math.round(Math.log2(max + 1))}-bit` };
};
const parseMga = (t: string) => {
  const size = root(+(/^in\s+(\d+)/m.exec(t)?.[1] ?? 0)), out = +(/^out\s+(\d+)/m.exec(t)?.[1] ?? 65536), v = rows(t).filter((x) => x.length === 4);
  if (!size || v.length !== size ** 3) throw new Error('Unexpected table length');
  return { lut: { size, data: blueFastest(v, size, out - 1, 1), space: 'srgb' as const }, note: `${size}³ table, 16-bit` };
};
const parseLook = (t: string) => {
  const size = +(/<size>\s*"?(\d+)/.exec(t)?.[1] ?? 0), hex = (/<data>\s*"?([\s\da-fA-F]+)/.exec(t)?.[1] ?? '').replace(/\s/g, '');
  if (!size || hex.length !== size ** 3 * 24) throw new Error('No 3D table inside');
  const b = new Uint8Array(hex.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return { lut: { size, data: new Float32Array(b.buffer), space: 'srgb' as const }, note: `${size}³ table, float` };
};
const parsePng = async (b: Uint8Array, dec: PngDecoder) => {
  const { w, h, rgb, max } = await dec(b), size = root(w * h), t = Math.round(Math.sqrt(size));
  if (w !== h || !size || t * t !== size || t * size !== w) throw new Error('Not a LUT image');
  // tiled (OBS) and sequential (HALD) layouts share dimensions: the right one is the smoother table
  const build = (tiled: boolean) => {
    const d = new Float32Array(size ** 3 * 3); let rough = 0;
    for (let bl = 0; bl < size; bl++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
      const px = tiled ? ((Math.floor(bl / t) * size + g) * w + (bl % t) * size + r) * 3 : (r + g * size + bl * size * size) * 3, o = (r + g * size + bl * size * size) * 3;
      for (let c = 0; c < 3; c++) { d[o + c] = rgb[px + c] / max; if (g) rough += Math.abs(d[o + c] - d[o + c - size * 3]); }
    }
    return { d, rough };
  };
  const a = build(true), q = build(false);
  return { lut: { size, data: (a.rough <= q.rough ? a : q).d, space: 'srgb' as const }, note: `${size}³ table from image, ${max > 255 ? 16 : 8}-bit` };
};

// ---- DCP, ACV ------------------------------------------------------------------------------------
const parseDcp = (b: Uint8Array) => {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), le = b[0] === 0x49, ifd = d.getUint32(4, le), n = d.getUint16(ifd, le);
  const tags = new Map<number, { type: number; count: number; at: number }>();
  for (let i = 0; i < n; i++) { const p = ifd + 2 + i * 12, type = d.getUint16(p + 2, le), count = d.getUint32(p + 4, le), sz = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8][type] ?? 1; tags.set(d.getUint16(p, le), { type, count, at: count * sz <= 4 ? p + 8 : d.getUint32(p + 8, le) }); }
  const str = (t: number) => { const e = tags.get(t); return e ? text(b.subarray(e.at, e.at + e.count)).replace(/\0.*$/s, '') : ''; };
  return { name: str(50936), camera: str(50708) };
};
const parseAcv = (b: Uint8Array): Curve[] => {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), n = d.getUint16(2); let o = 4; const out: Curve[] = [];
  for (let i = 0; i < Math.min(n, 5); i++) { const k = d.getUint16(o), c: Curve = []; o += 2; for (let j = 0; j < k; j++, o += 4) c.push([d.getUint16(o + 2) / 255, d.getUint16(o) / 255]); if (k < 2 || k > 19) throw new Error('Damaged curve'); out.push(c.sort((p, q) => p[0] - q[0])); }
  return out;
};

// ---- entry point ---------------------------------------------------------------------------------
export const parsePreset = async (file: string, bytes: Uint8Array, png: PngDecoder): Promise<Parsed> => {
  const r = await parse(file, bytes, png);
  r.hasLut ||= !!r.lut;
  return r;
};
const parse = async (file: string, bytes: Uint8Array, png: PngDecoder): Promise<Parsed> => {
  const ext = (/\.([^.]+)$/.exec(file)?.[1] ?? '').toLowerCase(), stem = file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const base: Parsed = { name: stem, group: '', format: ext.toUpperCase(), kind: 'unknown', params: {}, hasLut: false, report: [], fidelity: 'unsupported' };
  const settings = async (s: Settings, x?: ReturnType<typeof parseXmp>): Promise<Parsed> => {
    const { params, report } = mapSettings(s), out: Parsed = { ...base, kind: 'settings', params, report };
    // a table may sit in the preset itself or inside its Look block
    const look = x?.look ?? null, id = String(s.RGBTable ?? look?.RGBTable ?? '');
    if (id) {
      const t = x?.tables.get(id), amount = 100 * Number(s.RGBTableAmount ?? look?.RGBTableAmount ?? 1) * Number(look?.Amount ?? 1);
      if (t) { const { lut, note } = await decodeTable(t); out.lut = lut; out.lutAmount = Math.min(100, amount); report.push({ setting: 'Embedded LUT', value: note, status: 'faithful', note: 'Decoded from the file, no approximation' }); }
      else report.push({ setting: 'Embedded LUT', value: id, status: 'unsupported', note: 'Table missing from the file' });
    } else if (look?.UUID && look.Name) out.lookRef = { uuid: String(look.UUID), name: String(look.Name), amount: 100 * Number(look.Amount ?? 1) };
    if (look && !out.lookRef) { const l = mapSettings(look), extra = l.report.filter((r) => !/^(Name|Amount|Stubbed)$/.test(r.setting)); if (extra.length) { Object.assign(out.params, { ...l.params, ...out.params }); report.push(...extra); } }
    if (s.PresetType === 'Look') out.kind = 'look';
    out.uuid = s.UUID ? String(s.UUID) : undefined;
    out.fidelity = worst(report);
    return out;
  };
  const lutResult = (r: { lut: Lut3D; note: string; title?: string }): Parsed => {
    const log = /(^|[^a-z])(log|s-?log\d?|v-?log|c-?log\d?|logc|n-?log|f-?log)([^a-z]|$)/i.test(file);
    return { ...base, kind: 'lut', lut: r.lut, lutAmount: 100, fidelity: log ? 'partial' : 'faithful',
      report: [{ setting: '3D LUT', value: r.note, status: log ? 'partial' : 'faithful', note: log ? 'Name suggests log footage as input; photographs are display-referred' : 'Tetrahedral interpolation, sRGB in and out' }] };
  };
  try {
    switch (ext) {
      case 'lrtemplate': {
        const t = parseLua(text(bytes)), s = t.value?.settings;
        if (!s) throw new Error('No develop settings inside');
        const r = await settings(s as Settings); r.name = String(t.title || t.internalName || stem); r.uuid = t.id; return r;
      }
      case 'xmp': case 'dng': {
        let t: string;
        if (ext === 'dng') {
          const s = new TextDecoder('latin1').decode(bytes), a = s.indexOf('<x:xmpmeta'), b = s.indexOf('</x:xmpmeta>');
          if (a < 0 || b < 0) throw new Error('DNG without develop settings');
          t = text(bytes.subarray(a, b + 12));
        } else t = text(bytes);
        const x = parseXmp(t); if (!Object.keys(x.settings).length && !x.look) throw new Error('No Camera Raw settings inside');
        const r = await settings(x.settings, x); r.name = x.name || stem; r.group = x.group; if (ext === 'dng') r.format = 'DNG preset'; return r;
      }
      case 'cube': return lutResult(parseCube(text(bytes)));
      case '3dl': return lutResult(parse3dl(text(bytes)));
      case 'mga': return lutResult(parseMga(text(bytes)));
      case 'look': return lutResult(parseLook(text(bytes)));
      case 'png': return lutResult(await parsePng(bytes, png));
      case 'acv': {
        const c = parseAcv(bytes), k = ['curveRGB', 'curveR', 'curveG', 'curveB'] as const, params: Partial<Params> = {};
        k.forEach((n, i) => { if (c[i]) params[n] = c[i]; });
        return { ...base, kind: 'settings', params, fidelity: 'faithful', report: [{ setting: 'Curves', value: `${c.length} channels`, status: 'faithful', note: 'Exact at every point' }] };
      }
      case 'dcp': {
        // Look tables differ between cameras for the same film: they also undo each sensor's hue errors, so on a finished picture they give false colour.
        const r = parseDcp(bytes);
        return { ...base, name: r.name || stem, kind: 'profile', report: [{ setting: 'Camera profile', value: r.camera || 'any camera', status: 'unsupported', note: 'Made for the RAW data of this camera. On a finished photograph it would give false colors' }], fidelity: 'unsupported' };
      }
      case 'icc': case 'icm': return { ...base, name: iccName(bytes), kind: 'icc', report: [{ setting: 'Color profile', value: iccName(bytes), status: 'unsupported', note: 'Describes a device or space, it is not a look' }] };
      case 'luma': {
        const j = JSON.parse(text(bytes)); if (j.type !== 'luma-preset') throw new Error('Not a LUMA preset');
        const full = sanitize(j.params), params = Object.fromEntries(Object.keys(j.params).filter((k) => k in full && k !== 'crop').map((k) => [k, (full as any)[k]])) as Partial<Params>;
        const r: Parsed = { ...base, name: String(j.name || stem), group: String(j.family ?? ''), kind: 'settings', params, fidelity: 'faithful', report: [{ setting: 'LUMA preset', value: `v${j.version}`, status: 'faithful' }] };
        if (j.lut) { const b = Uint8Array.from(atob(j.lut.data), (c) => c.charCodeAt(0)); r.lut = { size: j.lut.size, space: j.lut.space, data: new Float32Array(b.buffer) }; r.lutAmount = full.lut?.amount ?? 100; if (r.lut.data.length !== r.lut.size ** 3 * 3) throw new Error('Damaged table'); }
        return r;
      }
      case 'pdf': case 'txt': return { ...base, kind: 'document', note: 'Documentation' };
      default: return { ...base, note: 'Format not supported' };
    }
  } catch (e) {
    return { ...base, note: `Could not be read: ${(e as Error).message}`, report: [{ setting: 'File', value: stem, status: 'unsupported', note: (e as Error).message }] };
  }
};

export const exportPreset = (name: string, family: string, params: Partial<Params>, lut: Lut3D | null): string => {
  let data = '';
  if (lut) { const b = new Uint8Array(lut.data.buffer, lut.data.byteOffset, lut.data.byteLength); for (let i = 0; i < b.length; i += 32768) data += String.fromCharCode(...b.subarray(i, i + 32768)); }
  const { crop: _c, ...p } = params;
  return JSON.stringify({ type: 'luma-preset', version: 1, name, family, params: p, lut: lut ? { size: lut.size, space: lut.space, data: btoa(data) } : null }, null, 1);
};
