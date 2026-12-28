/** The edit model: one plain JSON object per photograph. Originals are never touched. */

import { MASK_KEYS, sanitizeMasks, type Mask } from './mask.ts';

export type Curve = [number, number][]; // points in 0..1

/** Perspective, in percent of the frame: vertical, horizontal, aspect, scale (100 = as is), x, y. */
export type Transform = [number, number, number, number, number, number];
export const NO_TRANSFORM: Transform = [0, 0, 0, 100, 0, 0];
export interface Crop {
  /** Absent when nothing is corrected, so older edits stay the same. */
  tf?: Transform;
  /** The frame was found by LUMA, to leave out the empty corners of a transform. */
  auto?: boolean;
  /** Crop rectangle centre and size, normalised to the oriented (rot90 + flip) image. */
  cx: number; cy: number; w: number; h: number;
  /** Straighten angle in degrees, applied around the crop centre. */
  angle: number;
  rot: 0 | 1 | 2 | 3;
  flipH: boolean; flipV: boolean;
  /** 'free' | 'original' | 'W:H' — UI memory only. */
  ratio: string;
}
/** The preset an edit started from. Only a memory for the interface; it has no effect on the picture. */
export interface Origin { name: string; family: string }
export interface LutRef { id: string; name: string; amount: number }

export interface Params {
  exposure: number; contrast: number; highlights: number; shadows: number;
  whites: number; blacks: number; gamma: number;
  temp: number; tint: number; saturation: number; vibrance: number;
  /** Eight bands: red orange yellow green aqua blue purple magenta. */
  hslH: number[]; hslS: number[]; hslL: number[];
  mono: number; bwMix: number[];
  /** Primary calibration: rHue rSat gHue gSat bHue bSat shadowTint. */
  calib: number[];
  /** Shadows RGB, midtones RGB, highlights RGB. */
  balance: number[];
  /** h,s,l for shadows, midtones, highlights, global; then blending, balance. */
  grade: number[];
  /** highlights lights darks shadows, then the three split points (0..100). */
  parametric: number[];
  curveRGB: Curve; curveR: Curve; curveG: Curve; curveB: Curve;
  /** inBlack inWhite outBlack outWhite, 0..255. */
  levels: number[];
  lut: LutRef | null;
  from: Origin | null;
  texture: number; clarity: number; dehaze: number;
  /** amount radius detail masking */
  sharpen: number[];
  /** luminance detail color */
  noise: number[];
  /** amount size roughness */
  grain: number[];
  /** amount midpoint roundness feather */
  vignette: number[];
  masks: Mask[];
  crop: Crop;
}
export type ParamKey = keyof Params;

export const BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'] as const;
const z = (n: number) => new Array<number>(n).fill(0);
export const LINEAR: Curve = [[0, 0], [1, 1]];
export const DEFAULT_CROP: Crop = { cx: 0.5, cy: 0.5, w: 1, h: 1, angle: 0, rot: 0, flipH: false, flipV: false, ratio: 'free' };

export const DEFAULTS: Readonly<Params> = Object.freeze({
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, gamma: 1,
  temp: 0, tint: 0, saturation: 0, vibrance: 0,
  hslH: z(8), hslS: z(8), hslL: z(8), mono: 0, bwMix: z(8),
  calib: z(7), balance: z(9), grade: [...z(12), 50, 0],
  parametric: [0, 0, 0, 0, 25, 50, 75],
  curveRGB: LINEAR, curveR: LINEAR, curveG: LINEAR, curveB: LINEAR,
  levels: [0, 255, 0, 255],
  lut: null, from: null,
  texture: 0, clarity: 0, dehaze: 0,
  sharpen: [0, 1, 25, 0], noise: [0, 50, 0], grain: [0, 25, 50], vignette: [0, 50, 0, 50],
  masks: [],
  crop: DEFAULT_CROP,
});

export type Group = 'light' | 'color' | 'curves' | 'lut' | 'detail' | 'effects' | 'crop' | 'masks';
export const GROUPS: { id: Group; label: string; keys: ParamKey[] }[] = [
  { id: 'light', label: 'Light', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'gamma'] },
  { id: 'color', label: 'Color', keys: ['temp', 'tint', 'saturation', 'vibrance', 'hslH', 'hslS', 'hslL', 'mono', 'bwMix', 'calib', 'balance', 'grade', 'from'] },
  { id: 'curves', label: 'Curves & Levels', keys: ['parametric', 'curveRGB', 'curveR', 'curveG', 'curveB', 'levels'] },
  { id: 'lut', label: 'LUT / Profile', keys: ['lut'] },
  { id: 'detail', label: 'Detail', keys: ['sharpen', 'noise'] },
  { id: 'effects', label: 'Effects', keys: ['texture', 'clarity', 'dehaze', 'grain', 'vignette'] },
  { id: 'crop', label: 'Crop & Geometry', keys: ['crop'] },
  { id: 'masks', label: 'Masks', keys: ['masks'] },
];
/** Masks belong to one photograph, like framing. */
export const OWN_GROUPS: readonly Group[] = ['crop', 'masks'];
/** Framing is never transferred unless it is ticked explicitly. */
export const DEFAULT_COPY_GROUPS: Group[] = ['light', 'color', 'curves', 'lut', 'detail', 'effects'];
export const COLOR_ONLY_GROUPS: Group[] = ['color', 'curves', 'lut'];
export const keysOf = (groups: Iterable<Group>): ParamKey[] => {
  const s = new Set(groups);
  return GROUPS.filter((g) => s.has(g.id)).flatMap((g) => g.keys);
};

export const clone = <T>(v: T): T => structuredClone(v);
export const defaults = (): Params => clone(DEFAULTS) as Params;
export const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
export const isDefault = (p: Params | null | undefined): boolean =>
  !p || (Object.keys(DEFAULTS) as ParamKey[]).every((k) => k === 'crop' ? isDefaultCrop(p.crop) : same(p[k], DEFAULTS[k]));
export const isDefaultCrop = (c: Crop): boolean => same({ ...c, ratio: '' }, { ...DEFAULT_CROP, ratio: '' });
export const pick = (p: Params, keys: ParamKey[]): Partial<Params> =>
  clone(Object.fromEntries(keys.map((k) => [k, p[k]])) as Partial<Params>);
export const changedKeys = (a: Params, b: Params): ParamKey[] =>
  (Object.keys(DEFAULTS) as ParamKey[]).filter((k) => !same(a[k], b[k]));

/** Repair anything loaded from disk: missing keys, wrong types, NaN, out-of-range curves. */
export const sanitize = (raw: unknown): Params => {
  const out = defaults();
  if (!raw || typeof raw !== 'object') return out;
  const src = raw as Record<string, unknown>;
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  for (const k of Object.keys(DEFAULTS) as ParamKey[]) {
    const v = src[k], d = DEFAULTS[k];
    if (v === undefined) continue;
    if (k === 'masks') out.masks = sanitizeMasks(v, maskAdjustments);
    else if (typeof d === 'number') { if (num(v)) (out as any)[k] = v; }
    else if (k.startsWith('curve')) {
      if (Array.isArray(v) && v.length >= 2 && v.every((p) => Array.isArray(p) && num(p[0]) && num(p[1])))
        (out as any)[k] = (v as Curve).map(([x, y]) => [clamp01(x), clamp01(y)]).sort((a, b) => a[0] - b[0]);
    } else if (Array.isArray(d)) {
      if (Array.isArray(v)) (out as any)[k] = (d as number[]).map((x, i) => (num(v[i]) ? v[i] : x));
    } else if (k === 'lut') {
      const l = v as LutRef | null;
      out.lut = l && typeof l.id === 'string' ? { id: l.id, name: String(l.name ?? ''), amount: num(l.amount) ? l.amount : 100 } : null;
    } else if (k === 'from') {
      const o = v as Origin | null;
      out.from = o && typeof o.name === 'string' ? { name: o.name.slice(0, 200), family: String(o.family ?? '') } : null;
    } else if (k === 'crop' && v && typeof v === 'object') {
      const c = { ...DEFAULT_CROP, ...(v as Crop) };
      if ([c.cx, c.cy, c.w, c.h, c.angle].every(num) && c.w > 0 && c.h > 0) {
        c.rot = (((Math.round(c.rot) || 0) % 4 + 4) % 4) as Crop['rot'];
        c.flipH = !!c.flipH; c.flipV = !!c.flipV; c.ratio = c.ratio === 'original' ? 'free' : String(c.ratio); // 'original' was forced on every photograph up to 0.2
        const t = c.tf, lim = [100, 100, 100, 150, 100, 100]; delete c.tf; if (Array.isArray(t) && t.length === 6 && t.every(num)) { const f = t.map((x, i) => Math.min(lim[i], Math.max(i === 3 ? 50 : -lim[i], x))) as Transform; if (!same(f, NO_TRANSFORM)) c.tf = f; }
        if (!c.tf || !c.auto) delete c.auto; else c.auto = true;
        out.crop = c;
      }
    }
  }
  return out;
};
/** Only what a mask may change, and only where it differs from doing nothing. */
export const maskAdjustments = (raw: unknown): Partial<Params> => { if (!raw || typeof raw !== 'object') return {}; const { masks: _m, ...rest } = raw as Params, p = sanitize(rest); return Object.fromEntries(MASK_KEYS.filter((k) => !same(p[k], DEFAULTS[k])).map((k) => [k, p[k]])) as Partial<Params>; };
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Interpolate every adjustment between two edits; t may exceed 1 to exaggerate a look.
 * Curves are blended by the caller-supplied evaluator so node positions need not match.
 */
export const mix = (a: Params, b: Params, t: number, evalCurve: (c: Curve, x: number) => number): Params => {
  if (t === 1) return clone(b);
  const out = clone(a);
  const lerp = (x: number, y: number) => x + (y - x) * t;
  for (const k of Object.keys(DEFAULTS) as ParamKey[]) {
    const x = a[k], y = b[k];
    if (k === 'crop' || same(x, y)) continue;
    if (k === 'from') out.from = t > 0 ? b.from : a.from;
    else if (k === 'masks') out.masks = t > 0 ? clone(b.masks) : out.masks;
    else if (k === 'gamma') out.gamma = Math.max(0.2, lerp(a.gamma, b.gamma));
    else if (typeof x === 'number') (out as any)[k] = lerp(x, y as number);
    else if (k === 'grade') out.grade = mixGrade(a.grade, b.grade, t);
    else if (k.startsWith('curve')) {
      const xs = [...new Set([...(x as Curve), ...(y as Curve)].map((p) => p[0]).concat([0, 0.25, 0.5, 0.75, 1]))].sort((p, q) => p - q);
      (out as any)[k] = xs.map((v) => [v, clamp01(lerp(evalCurve(x as Curve, v), evalCurve(y as Curve, v)))]);
    } else if (k === 'lut') {
      const la = a.lut, lb = b.lut;
      out.lut = lb ? { ...lb, amount: Math.min(100, lb.amount * t) } : la && t < 1 ? { ...la, amount: la.amount * (1 - t) } : null;
    } else (out as any)[k] = (x as number[]).map((v, i) => lerp(v, (y as number[])[i]));
  }
  out.mono = clamp01(out.mono);
  return out;
};
/** Hue is an angle: a colourless wheel takes the other wheel's hue instead of sweeping through others. */
const mixGrade = (a: number[], b: number[], t: number): number[] => {
  const r = a.map((v, i) => v + (b[i] - v) * t);
  for (let i = 0; i < 12; i += 3) {
    if (a[i + 1] === 0) r[i] = b[i];
    else if (b[i + 1] === 0) r[i] = a[i];
    else r[i] = (a[i] + ((((b[i] - a[i]) % 360) + 540) % 360 - 180) * t + 360) % 360;
    r[i + 1] = Math.min(100, Math.max(0, r[i + 1]));
  }
  return r;
};
