/** Minimal ICC support: read matrix/TRC input profiles, write v2 matrix/TRC output profiles. */
import {
  D50, SPACES, SRGB_TRC, evalTrc, gammaTrc, sourceFromXyz,
  type Mat3, type SourceSpace, type SpaceId, type Trc,
} from './color.ts';

const str = (d: DataView, o: number, n: number) => {
  let s = '';
  for (let i = 0; i < n && o + i < d.byteLength; i++) { const c = d.getUint8(o + i); if (c) s += String.fromCharCode(c); }
  return s;
};
const s15 = (d: DataView, o: number) => d.getInt32(o) / 65536;

const tagTable = (d: DataView) => {
  const t = new Map<string, { o: number; n: number }>();
  const count = Math.min(d.getUint32(128), 200);
  for (let i = 0; i < count; i++) {
    const p = 132 + i * 12;
    t.set(str(d, p, 4), { o: d.getUint32(p + 4), n: d.getUint32(p + 8) });
  }
  return t;
};

export const iccName = (icc: Uint8Array): string => {
  try {
    const d = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
    const t = tagTable(d).get('desc');
    if (!t) return 'Embedded profile';
    if (str(d, t.o, 4) === 'mluc') {
      const n = d.getUint32(t.o + 20), o = t.o + d.getUint32(t.o + 24);
      let s = '';
      for (let i = 0; i < n; i += 2) s += String.fromCharCode(d.getUint16(o + i));
      return s.replace(/\0/g, '').trim() || 'Embedded profile';
    }
    return str(d, t.o + 12, d.getUint32(t.o + 8)).trim() || 'Embedded profile';
  } catch { return 'Embedded profile'; }
};

/** Fit a sampled curve with an analytic one; null when no analytic form is close enough. */
const fitTable = (n: number, at: (i: number) => number): Trc | null => {
  const err = (t: Trc) => {
    let e = 0;
    for (let i = 0; i <= 64; i++) {
      const x = i / 64, p = x * (n - 1), k = Math.min(n - 2, Math.floor(p));
      e = Math.max(e, Math.abs(evalTrc(t, x) - (at(k) + (at(k + 1) - at(k)) * (p - k))));
    }
    return e;
  };
  if (err(SRGB_TRC) < 0.0015) return SRGB_TRC;
  let best = gammaTrc(2.2), be = err(best);
  for (let g = 1; g <= 3; g += 0.005) { const t = gammaTrc(g), e = err(t); if (e < be) { be = e; best = t; } }
  return be < 0.002 ? best : null;
};

const readTrc = (d: DataView, o: number): Trc | null => {
  const type = str(d, o, 4);
  if (type === 'curv') {
    const n = d.getUint32(o + 8);
    if (n === 0) return gammaTrc(1);
    if (n === 1) return gammaTrc(d.getUint16(o + 12) / 256);
    return fitTable(n, (i) => d.getUint16(o + 12 + i * 2) / 65535);
  }
  if (type === 'para') {
    const f = d.getUint16(o + 8), p = (i: number) => s15(d, o + 12 + i * 4);
    if (f === 0) return gammaTrc(p(0));
    if (f === 1) return { g: p(0), a: p(1), b: p(2), c: 0, d: -p(2) / p(1), e: 0, f: 0 };
    if (f === 2) return { g: p(0), a: p(1), b: p(2), c: p(3), d: -p(2) / p(1), e: 0, f: p(3) };
    if (f === 3) return { g: p(0), a: p(1), b: p(2), c: 0, d: p(4), e: p(3), f: 0 };
    if (f === 4) return { g: p(0), a: p(1), b: p(2), c: p(5), d: p(4), e: p(3), f: p(6) };
  }
  return null;
};

/**
 * Returns the source space of an RGB or gray matrix profile, or null when the profile needs a full
 * CMM (CMYK, Lab, LUT-only). The caller then falls back to a libvips/LittleCMS conversion.
 */
export const parseIcc = (icc: Uint8Array): SourceSpace | null => {
  try {
    const d = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
    const space = str(d, 16, 4).trim(), t = tagTable(d);
    if (space === 'GRAY') {
      const k = t.get('kTRC'), trc = k && readTrc(d, k.o);
      return trc ? sourceFromXyz(iccName(icc), SPACES.prophoto.toXyz, trc) : null;
    }
    if (space !== 'RGB' || str(d, 20, 4).trim() !== 'XYZ') return null;
    const [r, g, b, rt, gt, bt] = ['rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC'].map((k) => t.get(k));
    if (!r || !g || !b || !rt || !gt || !bt) return null;
    const trc = readTrc(d, rt.o), tg = readTrc(d, gt.o), tb = readTrc(d, bt.o);
    if (!trc || !tg || !tb) return null;
    for (const o of [tg, tb]) if (Math.abs(evalTrc(trc, 0.5) - evalTrc(o, 0.5)) > 0.002) return null;
    const m: Mat3 = [];
    for (let i = 0; i < 3; i++) m.push(s15(d, r.o + 8 + i * 4), s15(d, g.o + 8 + i * 4), s15(d, b.o + 8 + i * 4));
    return sourceFromXyz(iccName(icc), m, trc);
  } catch { return null; }
};

/** Build a compact v2 display profile for one of the output spaces. */
export const makeIcc = (id: SpaceId): Uint8Array => {
  const sp = SPACES[id], desc = `LUMA ${sp.label}`;
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n: number) => [(n >> 8) & 255, n & 255];
  const fix = (x: number) => u32(Math.round(x * 65536) >>> 0);
  const xyz = (v: number[]) => [...ascii('XYZ '), 0, 0, 0, 0, ...v.flatMap(fix)];
  const m = sp.toXyz;
  const curve = sp.trc.d === 0
    ? [...ascii('curv'), 0, 0, 0, 0, ...u32(1), ...u16(Math.round(sp.trc.g * 256))]
    : [...ascii('curv'), 0, 0, 0, 0, ...u32(1024),
      ...Array.from({ length: 1024 }, (_, i) => u16(Math.round(evalTrc(sp.trc, i / 1023) * 65535))).flat()];
  const tags: [string, number[]][] = [
    ['desc', [...ascii('desc'), 0, 0, 0, 0, ...u32(desc.length + 1), ...ascii(desc), 0, ...new Array(78).fill(0)]],
    ['cprt', [...ascii('text'), 0, 0, 0, 0, ...ascii('No copyright, use freely'), 0]],
    ['wtpt', xyz(D50)],
    ['rXYZ', xyz([m[0], m[3], m[6]])], ['gXYZ', xyz([m[1], m[4], m[7]])], ['bXYZ', xyz([m[2], m[5], m[8]])],
    ['rTRC', curve],
  ];
  const head = 128 + 4 + (tags.length + 2) * 12;
  const body: number[] = [], index: number[] = [];
  let trcAt: number[] = [];
  for (const [k, v] of tags) {
    const at = [...u32(head + body.length), ...u32(v.length)];
    index.push(...ascii(k), ...at);
    if (k === 'rTRC') trcAt = at;
    for (const b of v) body.push(b);
    while (body.length % 4) body.push(0);
  }
  index.push(...ascii('gTRC'), ...trcAt, ...ascii('bTRC'), ...trcAt);
  const h = new Array<number>(128).fill(0);
  const put = (o: number, v: number[]) => v.forEach((b, i) => { h[o + i] = b; });
  put(0, u32(head + body.length)); put(8, [2, 0x10, 0, 0]); put(12, ascii('mntr')); put(16, ascii('RGB ')); put(20, ascii('XYZ '));
  put(24, [...u16(2026), ...u16(1), ...u16(1), 0, 0, 0, 0, 0, 0]);
  put(36, ascii('acsp')); put(68, D50.flatMap(fix));
  return Uint8Array.from([...h, ...u32(tags.length + 2), ...index, ...body]);
};
