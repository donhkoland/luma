/**
 * Masks: a selection plus adjustments of its own. A masked pixel is developed twice, once with the
 * general edit and once with the general edit and the mask's together, and the two are blended.
 */
import { evalCurve, isLinear } from './curves.ts';
import type { Curve, ParamKey, Params } from './params.ts';

/** Painted by hand, in fractions of the photograph before any crop or rotation. */
export interface Stroke { op: 'add' | 'sub'; /** Closed outline that is filled instead of a line. */ fill: boolean; /** Radius as a fraction of the long edge. */ r: number; /** 0 hard, 1 fades from the centre. */ soft: number; /** x0 y0 x1 y1 … */ p: number[] }
export interface Mask {
  id: string; name: string; on: boolean; kind: 'color' | 'luma' | 'pen'; invert: boolean; /** 0..100 */ amount: number;
  /** Oklab colours that were clicked. */
  refs: [number, number, number][];
  range: number; soft: number; /** Brightness limits, 0..100. */ lo: number; hi: number;
  /** Width / height of the photograph the strokes were drawn on. */
  ar: number; strokes: Stroke[];
  adj: Partial<Params>;
}
export const MAX_MASKS = 8, MAX_REFS = 5, PAINT = 1024;
/** Everything except the look table, sharpening, noise, grain, vignette and framing, which belong to the whole picture. */
export const MASK_KEYS: readonly ParamKey[] = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'gamma', 'temp', 'tint', 'saturation', 'vibrance', 'hslH', 'hslS', 'hslL', 'mono', 'bwMix', 'calib', 'balance', 'grade', 'parametric', 'curveRGB', 'curveR', 'curveG', 'curveB', 'levels', 'texture', 'clarity', 'dehaze'];
export const newMask = (kind: Mask['kind'], name: string, ar: number): Mask => ({ id: Math.random().toString(36).slice(2, 10), name, on: true, kind, invert: false, amount: 100, refs: [], range: 35, soft: kind === 'luma' ? 25 : 50, lo: 75, hi: 100, ar, strokes: [], adj: {} });

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
export const sanitizeMasks = (v: unknown, adj: (raw: unknown) => Partial<Params>): Mask[] => !Array.isArray(v) ? [] : v.slice(0, MAX_MASKS).flatMap((m: any, i) => {
  if (!m || typeof m !== 'object' || !['color', 'luma', 'pen'].includes(m.kind)) return [];
  const d = newMask(m.kind, `Mask ${i + 1}`, 1.5), fin = (a: unknown, n: number) => Array.isArray(a) && a.length >= n && a.every((x) => typeof x === 'number' && Number.isFinite(x));
  return [{ ...d, id: typeof m.id === 'string' && m.id ? m.id : d.id, name: String(m.name ?? d.name).slice(0, 80), on: m.on !== false, invert: !!m.invert, amount: num(m.amount, 100, 0, 100), refs: (Array.isArray(m.refs) ? m.refs : []).filter((r: unknown) => fin(r, 3)).slice(0, MAX_REFS).map((r: number[]) => [r[0], r[1], r[2]] as [number, number, number]), range: num(m.range, d.range, 0, 100), soft: num(m.soft, d.soft, 0, 100), lo: num(m.lo, d.lo, 0, 100), hi: num(m.hi, d.hi, 0, 100), ar: num(m.ar, 1.5, 0.05, 20),
    strokes: (Array.isArray(m.strokes) ? m.strokes : []).filter((s: any) => s && fin(s.p, 2)).map((s: any) => ({ op: s.op === 'sub' ? 'sub' as const : 'add' as const, fill: !!s.fill, r: num(s.r, 0.05, 0.0005, 1), soft: num(s.soft, 0.5, 0, 1), p: s.p.slice(0, s.p.length & ~1) })), adj: adj(m.adj) }];
});

// ---- adjustments ---------------------------------------------------------------------------------
const LIN: Curve = [[0, 0], [1, 1]];
const isDefaultLevels = (l: number[]) => l[0] === 0 && l[1] === 255 && l[2] === 0 && l[3] === 255;
/** One curve after another, as a single curve. */
const chain = (a: Curve, b: Curve, levels: number[] | null): Curve => {
  if (isLinear(b) && !levels) return a; if (isLinear(a) && !levels) return b;
  const xs = [...new Set([...Array.from({ length: 33 }, (_, i) => i / 32), ...a.map((p) => p[0]), ...b.map((p) => p[0]), ...(levels ? [levels[0] / 255, levels[1] / 255] : [])])].sort((p, q) => p - q);
  return xs.map((x) => { let y = evalCurve(a, x); if (levels) y = (levels[2] + (levels[3] - levels[2]) * Math.min(1, Math.max(0, (y * 255 - levels[0]) / Math.max(levels[1] - levels[0], 0.25)))) / 255; return [x, Math.min(1, Math.max(0, evalCurve(b, y)))]; });
};
const wheel = (h: number, s: number) => [Math.cos((h * Math.PI) / 180) * s, Math.sin((h * Math.PI) / 180) * s];
/** The general edit with the adjustments of a mask added to it. */
export const combine = (p: Params, adj: Partial<Params>): Params => {
  const o: Params = { ...p, masks: [] }, w = o as unknown as Record<string, unknown>;
  for (const k of MASK_KEYS) {
    const v = adj[k]; if (v === undefined || k === 'levels') continue;
    if (k === 'gamma') o.gamma = Math.min(5, Math.max(0.2, p.gamma * (v as number)));
    else if (k === 'mono') o.mono = Math.min(1, p.mono + (v as number));
    else if (k.startsWith('curve')) { if (k !== 'curveRGB') w[k] = chain(p[k] as Curve, v as Curve, null); }
    else if (k === 'grade') { const a = v as number[], g = [...p.grade]; for (let i = 0; i < 12; i += 3) if (a[i + 1]) { const q = wheel(g[i], g[i + 1]), r = wheel(a[i], a[i + 1]), x = q[0] + r[0], y = q[1] + r[1]; g[i] = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360; g[i + 1] = Math.min(100, Math.hypot(x, y)); } for (let i = 2; i < 12; i += 3) g[i] = Math.min(100, Math.max(-100, g[i] + a[i])); g[12] = Math.min(100, Math.max(0, g[12] + a[12] - 50)); g[13] = Math.min(100, Math.max(-100, g[13] + a[13])); o.grade = g; }
    else if (k === 'parametric') o.parametric = p.parametric.map((x, i) => (i < 4 ? Math.min(100, Math.max(-100, x + (v as number[])[i])) : x));
    else if (typeof v === 'number') { const lim = k === 'exposure' ? 8 : 100; w[k] = Math.min(lim, Math.max(-lim, (p[k] as number) + v)); }
    else w[k] = (p[k] as number[]).map((x, i) => Math.min(100, Math.max(-100, x + (v as number[])[i])));
  }
  const levels = adj.levels && !isDefaultLevels(adj.levels) ? adj.levels : null;
  if (adj.curveRGB || levels) o.curveRGB = chain(p.curveRGB, adj.curveRGB ?? LIN, levels);
  return o;
};

// ---- painted part --------------------------------------------------------------------------------
/** Two bytes per cell: the selection becomes w * keep + add. */
export interface Paint { key: string; data: Uint8Array }
/** Recent results only: each takes 2 MB, and undo keeps every stroke alive. */
let done: { last: Stroke; n: number; prev: Stroke | null; paint: Paint }[] = [];
const remember = (e: (typeof done)[number]) => { done = [...done.filter((x) => x !== e), e].slice(-20); };
const hash = (h: number, v: number) => Math.imul(h ^ v, 0x01000193) >>> 0;
/** Distances of the line being drawn: while it grows only its new part is measured. */
let live: { base: Paint | null; s: Stroke; ar: number; D: Float32Array } | null = null;
const grows = (s: Stroke, base: Paint | null, ar: number) => !!live && !s.fill && !live.s.fill && live.base === base && live.ar === ar && live.s.r === s.r && live.s.op === s.op && live.s.soft === s.soft && live.s.p.length >= 4 && live.s.p.length <= s.p.length && live.s.p.every((v, i) => v === s.p[i]);
const apply = (base: Paint | null, s: Stroke, ar: number): Paint => {
  const N = PAINT, d = base ? base.data.slice() : new Uint8Array(N * N * 2), kx = ar >= 1 ? 1 : 1 / ar, ky = ar >= 1 ? ar : 1, rx = Math.max(s.r * N * kx, 0.75), ry = Math.max(s.r * N * ky, 0.75);
  if (!base) for (let i = 0; i < d.length; i += 2) d[i] = 255;
  // a filled outline only needs distances near its edge
  const reach = s.fill ? Math.max(s.soft, 0.02) : 1, P = s.p, n = P.length / 2;
  let x0 = N, y0 = N, x1 = -1, y1 = -1; for (let i = 0; i < n; i++) { const x = P[i * 2] * N, y = P[i * 2 + 1] * N; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  x0 = Math.max(0, Math.floor(x0 - rx * reach - 1)); y0 = Math.max(0, Math.floor(y0 - ry * reach - 1)); x1 = Math.min(N - 1, Math.ceil(x1 + rx * reach + 1)); y1 = Math.min(N - 1, Math.ceil(y1 + ry * reach + 1));
  const w = x1 - x0 + 1, h = y1 - y0 + 1; if (w > 0 && h > 0) {
    const cont = grows(s, base, ar), D = live?.D ?? new Float32Array(N * N), segs = s.fill && n > 2 ? n : Math.max(1, n - 1);
    if (!cont) D.fill(9);
    for (let i = cont ? live!.s.p.length / 2 - 1 : 0; i < segs; i++) {
      const j = (i + 1) % n, ax = (P[i * 2] * N) / rx, ay = (P[i * 2 + 1] * N) / ry, bx = (P[j * 2] * N) / rx - ax, by = (P[j * 2 + 1] * N) / ry - ay, len = bx * bx + by * by;
      const X0 = Math.max(x0, Math.floor((Math.min(ax, ax + bx) - reach) * rx - 1)), X1 = Math.min(x1, Math.ceil((Math.max(ax, ax + bx) + reach) * rx + 1)), Y0 = Math.max(y0, Math.floor((Math.min(ay, ay + by) - reach) * ry - 1)), Y1 = Math.min(y1, Math.ceil((Math.max(ay, ay + by) + reach) * ry + 1));
      for (let y = Y0; y <= Y1; y++) { const py = (y + 0.5) / ry - ay; for (let x = X0, o = y * N + X0; x <= X1; x++, o++) { const px = (x + 0.5) / rx - ax, t = len > 0 ? Math.min(1, Math.max(0, (px * bx + py * by) / len)) : 0, u = px - t * bx, v = py - t * by, q = u * u + v * v; if (q < D[o]) D[o] = q; } }
    }
    live = { base, s, ar, D };
    const inside = new Uint8Array(s.fill ? w * h : 0), soft = Math.max(s.soft, 0.02);
    if (s.fill && n > 2) for (let y = 0; y < h; y++) { const Y = y + y0 + 0.5, cross: number[] = []; for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = P[i * 2 + 1] * N, b = P[j * 2 + 1] * N; if (a <= Y !== b <= Y) cross.push(P[i * 2] * N + ((Y - a) / (b - a)) * (P[j * 2] - P[i * 2]) * N); } cross.sort((a, b) => a - b); for (let i = 0; i + 1 < cross.length; i += 2) for (let x = Math.max(0, Math.ceil(cross[i] - x0 - 0.5)), e = Math.min(w - 1, Math.floor(cross[i + 1] - x0 - 0.5)); x <= e; x++) inside[y * w + x] = 1; }
    for (let y = 0, k = 0; y < h; y++) for (let x = 0, o = ((y + y0) * N + x0) * 2; x < w; x++, k++, o += 2) {
      const q = Math.sqrt(D[o >> 1]); let t = s.fill ? (inside[k] ? q : -q) / (2 * soft) + 0.5 : (1 - q) / soft; if (t <= 0) continue; if (t > 1) t = 1; t = t * t * (3 - 2 * t);
      d[o] = d[o] * (1 - t) + 0.5; d[o + 1] = d[o + 1] * (1 - t) + (s.op === 'add' ? 255 * t : 0) + 0.5;
    }
  }
  let a = base ? parseInt(base.key, 36) >>> 0 : 0x811c9dc5, b = P.length; for (const v of [s.op === 'add' ? 1 : 2, s.fill ? 1 : 0, s.r * 1e6, s.soft * 1e4, ar * 1e4, ...P.map((x) => x * 1e5)]) { a = hash(a, Math.round(v)); b = (Math.imul(b, 31) + Math.round(v)) >>> 0; }
  return { key: `${a.toString(36)}.${b.toString(36)}`, data: d };
};
/** Strokes are only ever appended, so painting continues from the picture of the previous one. */
export const paintOf = (m: Mask): Paint | null => {
  const L = m.strokes; let from = 0, p: Paint | null = null;
  for (let i = L.length; i > 0; i--) { const h = done.find((x) => x.last === L[i - 1] && x.n === i && x.prev === (L[i - 2] ?? null)); if (h) { remember(h); from = i; p = h.paint; break; } }
  for (let i = from; i < L.length; i++) { p = apply(p, L[i], m.ar); remember({ last: L[i], n: i + 1, prev: L[i - 1] ?? null, paint: p }); }
  return p;
};

// ---- selection -----------------------------------------------------------------------------------
/** Numbers both engines use. sel: colour = 1/chroma radius, 1/lightness radius, softness; luminance = low, high, softness. */
export interface Select { kind: 0 | 1 | 2; sel: [number, number, number]; refs: number[]; amount: number; /** 1 before the strokes, 2 after them. */ invert: 0 | 1 | 2; paint: Paint | null }
export const selection = (m: Mask): Select => ({
  kind: m.kind === 'color' ? 0 : m.kind === 'luma' ? 1 : 2, refs: m.refs.flat(), amount: m.amount / 100, invert: !m.invert ? 0 : m.kind === 'pen' ? 2 : 1, paint: paintOf(m),
  sel: m.kind === 'color' ? [1 / (0.008 + 0.0015 * m.range), 1 / (0.03 + 0.005 * m.range), 0.02 + 0.0088 * m.soft] : [Math.min(m.lo, m.hi) / 100, Math.max(m.lo, m.hi) / 100, 0.004 + 0.005 * m.soft],
});
