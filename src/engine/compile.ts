/** Turns an edit into the flat set of numbers and tables both the GPU and the CPU engines consume. */
import { combine, selection, type Select } from './mask.ts';
import { BANDS, DEFAULTS, LINEAR, same, type Params } from './params.ts';
import { IDENTITY, SRGB_SOURCE, apply, diag, hsvToRgb, hueDirection, mul, normalizeRows, dec, enc, whiteBalance, workToOklab, workingTo, type Mat3 } from './color.ts';
import { evalCurve, isLinear, parametricCurve } from './curves.ts';
import { lutMatrices, type Lut3D } from './lut.ts';

export const TAB = 4096;
export interface Compiled {
  key: string;
  neutral: boolean;
  /** White balance, exposure and primary calibration collapsed into one linear matrix. */
  m1: Mat3;
  dehaze: number; highlights: number; shadows: number; clarity: number; texture: number;
  useLocal: boolean; useA: boolean; useColor: boolean; useHue: boolean; useBalance: boolean; useCurves: boolean; useGrade: boolean; useLut: boolean;
  /** 3 rows x TAB x RGBA. Row 0: master tone (R, domain 0..2), master curve (G). Row 1: R,G,B curves. Row 2: hue bands. */
  tab: Float32Array;
  sat: number; vib: number; mono: number;
  balance: number[];
  /** a,b,L offsets for shadows, midtones, highlights, global. */
  grade: number[]; pivot: number; width: number;
  lut: Lut3D | null; lutTo: Mat3; lutFrom: Mat3; lutAmount: number;
  sharpen: number[]; noise: number[]; grain: number[]; vignette: number[];
  /** Local adjustments, each with the whole edit it leads to. `idle` masks change nothing and are only drawn while being edited. */
  masks: LocalEdit[];
}
export interface LocalEdit extends Select { id: string; c: Compiled; idle: boolean }

/** Band centres as Oklab hue angles of the corresponding display colours. */
const CENTRES = [0, 30, 60, 120, 180, 240, 275, 310].map((h) => {
  const lab = workToOklab(apply(SRGB_SOURCE.toWorking, hsvToRgb(h, 1, 1).map(dec)));
  return (Math.atan2(lab[2], lab[1]) + 2 * Math.PI) % (2 * Math.PI);
});
export const bandWeights = (hue: number): number[] => {
  const w = new Array<number>(8).fill(0), T = 2 * Math.PI;
  for (let i = 0; i < 8; i++) {
    const a = CENTRES[i], b = CENTRES[(i + 1) % 8];
    const span = (b - a + T) % T, t = ((hue - a + T) % T) / span;
    if (t < 1) { const s = t * t * (3 - 2 * t); w[i] = 1 - s; w[(i + 1) % 8] = s; break; }
  }
  return w;
};

const calibration = (c: number[]): Mat3 => {
  if (c.slice(0, 6).every((v) => !v)) return IDENTITY;
  const k = 0.25, cols = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // hue + : red -> yellow, green -> aqua, blue -> purple ; hue - : the opposite neighbour
  const to = [[1, 2], [2, 0], [0, 1]];
  for (let i = 0; i < 3; i++) {
    const h = c[i * 2] / 100, s = c[i * 2 + 1] / 100;
    cols[i][to[i][h >= 0 ? 0 : 1]] += Math.abs(h) * k;
    const g = cols[i][0] * 0.2126 + cols[i][1] * 0.7152 + cols[i][2] * 0.0722;
    cols[i] = cols[i].map((v) => g + (v - g) * (1 + s * 0.6));
  }
  const m: Mat3 = [cols[0][0], cols[1][0], cols[2][0], cols[0][1], cols[1][1], cols[2][1], cols[0][2], cols[1][2], cols[2][2]];
  return mul(SRGB_SOURCE.toWorking, mul(normalizeRows(m), workingTo('srgb')));
};

/**
 * Raising exposure rolls off towards white instead of clipping: identity up to the knee, then a
 * smooth shoulder that takes the brightest value the photograph can hold exactly to white.
 */
const shoulder = (exposure: number) => {
  const k = 0.6, w = Math.min(2, enc(2 ** exposure)), m = (w - k) / (1 - k);
  return (x: number): number => { if (exposure <= 0 || x <= k) return x; const t = (x - k) / (w - k); return k + ((1 - k) * m * t) / (1 + (m - 1) * t); };
};
const masterTone = (p: Params) => {
  const c = p.contrast / 100, w = p.whites / 100, b = p.blacks / 100;
  const roll = shoulder(p.exposure);
  return (e: number): number => {
    const x = roll(e), u = Math.min(x, 1), v = 1 - u;
    let y = x + 0.12 * b * v ** 6 + 0.15 * w * u ** 4;
    if (y > 0 && y < 1) y -= c * (c > 0 ? 0.09 : 0.07) * Math.sin(2 * Math.PI * y);
    y = Math.max(y, 0);
    return p.gamma === 1 ? y : Math.pow(y, 1 / p.gamma);
  };
};

export const compile = (p: Params, lut: Lut3D | null = null): Compiled => {
  const ev = 2 ** p.exposure;
  const m1 = mul(diag(ev, ev, ev), mul(calibration(p.calib), whiteBalance(p.temp, p.tint)));
  const tab = new Float32Array(TAB * 4 * 3), N = TAB - 1;
  const useA = !!(p.contrast || p.whites || p.blacks || p.gamma !== 1 || p.exposure > 0);
  const useParam = p.parametric.slice(0, 4).some(Boolean), useLevels = !same(p.levels, DEFAULTS.levels);
  const curves = [p.curveR, p.curveG, p.curveB], useCurves = useParam || useLevels || !isLinear(p.curveRGB) || curves.some((c) => !isLinear(c));
  const A = masterTone(p), par = useParam ? parametricCurve(p.parametric) : LINEAR;
  const [ib, iw, ob, ow] = p.levels.map((v) => v / 255);
  const tau = 2 * Math.PI;
  const useHue = [...p.hslH, ...p.hslS, ...p.hslL].some(Boolean) || (p.mono > 0 && p.bwMix.some(Boolean));
  for (let i = 0; i < TAB; i++) {
    const x = i / N, o = i * 4;
    if (useA) tab[o] = A(x * 2);
    if (useCurves) {
      let y = useParam ? evalCurve(par, x) : x;
      if (useLevels) y = ob + (ow - ob) * Math.min(1, Math.max(0, (y - ib) / Math.max(iw - ib, 1e-3)));
      tab[o + 1] = evalCurve(p.curveRGB, y);
      for (let c = 0; c < 3; c++) tab[TAB * 4 + o + c] = evalCurve(curves[c], x);
    }
    if (useHue) {
      // the last entry equals the first, so interpolation wraps seamlessly
      const w = bandWeights((x * tau) % tau), dot = (v: number[]) => w.reduce((s, q, k) => s + q * v[k], 0) / 100, r = TAB * 8 + o;
      tab[r] = dot(p.hslH) * 0.5; tab[r + 1] = dot(p.hslS); tab[r + 2] = dot(p.hslL) * 0.3; tab[r + 3] = dot(p.bwMix) * 0.5;
    }
  }
  const st = p.calib[6] / 100;
  const balance = p.balance.map((v, i) => (v / 100) * 0.2 + (i < 3 ? st * [0.04, -0.08, 0.04][i] : 0));
  const grade: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [h, s, l] = p.grade.slice(i * 3, i * 3 + 3), d = hueDirection(h);
    grade.push(d[0] * (s / 100) * 0.12, d[1] * (s / 100) * 0.12, (l / 100) * 0.15);
  }
  const lm = lut ? lutMatrices(lut.space) : null, lutAmount = lut && p.lut ? p.lut.amount / 100 : 0;
  const c: Compiled = {
    key: '', neutral: false, m1,
    dehaze: p.dehaze / 100, highlights: p.highlights / 100, shadows: p.shadows / 100, clarity: p.clarity / 100, texture: p.texture / 100,
    useLocal: !!(p.highlights || p.shadows || p.clarity || p.texture),
    useA, useHue, useColor: useHue || !!(p.saturation || p.vibrance || p.mono),
    useBalance: balance.some(Boolean), useCurves, useGrade: grade.some(Boolean), useLut: lutAmount > 0,
    tab, sat: p.saturation / 100, vib: p.vibrance / 100, mono: p.mono, balance, grade,
    pivot: 0.5 - (p.grade[13] / 100) * 0.3, width: 0.12 + 0.38 * (p.grade[12] / 100),
    lut, lutTo: lm?.to ?? IDENTITY, lutFrom: lm?.from ?? IDENTITY, lutAmount,
    sharpen: p.sharpen, noise: p.noise, grain: p.grain, vignette: p.vignette, masks: [],
  };
  c.neutral = !(p.dehaze || c.useLocal || c.useA || c.useColor || c.useBalance || c.useCurves || c.useGrade || c.useLut
    || p.sharpen[0] || p.noise[0] || p.noise[2] || p.grain[0] || p.vignette[0]) && same(m1, IDENTITY);
  const { crop: _crop, from: _from, sharpen: _s, noise: _n, grain: _g, vignette: _v, masks, ...tone } = p;
  c.key = JSON.stringify([tone, !!lut]);
  for (const m of masks) if (m.on) {
    const s = selection(m), q = local(combine(p, m.adj), lut); c.masks.push({ ...s, id: m.id, c: q, idle: q.key === c.key || !s.amount });
    c.key += `|${s.kind}${s.sel}/${s.refs}/${s.amount}/${s.invert}/${s.paint?.key}/${q.key}`;
  }
  if (c.masks.some((m) => !m.idle)) c.neutral = false;
  return c;
};
/** Moving a mask's slider leaves the other masks as they were. */
const recent = new Map<string, { lut: Lut3D | null; c: Compiled }>();
const local = (p: Params, lut: Lut3D | null): Compiled => {
  const k = JSON.stringify(p), hit = recent.get(k); if (hit && hit.lut === lut) return hit.c;
  const c = compile(p, lut); recent.set(k, { lut, c }); if (recent.size > 24) recent.delete(recent.keys().next().value!); return c;
};
const spatial = (p: Partial<Params>): boolean => !!(p.dehaze || p.highlights || p.shadows || p.clarity || p.texture);
export const needsMaps = (p: Params): boolean => spatial(p) || p.masks.some((m) => m.on && spatial(m.adj));
