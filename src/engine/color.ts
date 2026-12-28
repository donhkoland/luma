/**
 * Color science primitives.
 *
 * Working space: linear-light ProPhoto primaries, D50, float. Every source is brought here with
 * its own ICC matrix/TRC and every output leaves from here. "Encoded" values in the engine mean
 * working RGB with the sRGB transfer curve (perceptually even, good domain for tone curves).
 */

export type Mat3 = number[]; // row-major, 9 entries
export type Vec3 = [number, number, number];

/** ICC parametric curve type 4: x >= d ? (a x + b)^g + c : e x + f. Covers sRGB and pure gamma. */
export interface Trc { g: number; a: number; b: number; c: number; d: number; e: number; f: number }

export interface SourceSpace {
  name: string;
  toWorking: Mat3;
  trc: Trc;
}

export const SRGB_TRC: Trc = { g: 2.4, a: 1 / 1.055, b: 0.055 / 1.055, c: 0, d: 0.04045, e: 1 / 12.92, f: 0 };
export const gammaTrc = (g: number): Trc => ({ g, a: 1, b: 0, c: 0, d: 0, e: 0, f: 0 });

export const evalTrc = (t: Trc, x: number): number =>
  x >= t.d ? Math.pow(Math.max(t.a * x + t.b, 0), t.g) + t.c : t.e * x + t.f;

/** Inverse of a monotonic parametric curve. */
export const invertTrc = (t: Trc, y: number): number => {
  const knee = t.d > 0 ? t.e * t.d + t.f : -Infinity;
  if (t.d > 0 && y < knee) return t.e ? (y - t.f) / t.e : 0;
  return (Math.pow(Math.max(y - t.c, 0), 1 / t.g) - t.b) / t.a;
};

export const enc = (x: number): number =>
  x <= 0 ? 0 : x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
export const dec = (x: number): number =>
  x <= 0 ? 0 : x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);

export const mul = (a: Mat3, b: Mat3): Mat3 => {
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
};
export const apply = (m: Mat3, v: ArrayLike<number>): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
export const invert = (m: Mat3): Mat3 => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d]
    .map((x) => x / det);
};
export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const diag = (x: number, y: number, z: number): Mat3 => [x, 0, 0, 0, y, 0, 0, 0, z];
/** Scale rows so that (1,1,1) maps to (1,1,1): keeps neutrals neutral despite profile rounding. */
export const normalizeRows = (m: Mat3): Mat3 => {
  const r = m.slice();
  for (let i = 0; i < 3; i++) {
    const s = m[i * 3] + m[i * 3 + 1] + m[i * 3 + 2];
    for (let j = 0; j < 3; j++) r[i * 3 + j] /= s;
  }
  return r;
};

const xyToXyz = (x: number, y: number): Vec3 => [x / y, 1, (1 - x - y) / y];
export const D50: Vec3 = [0.9642, 1, 0.8249]; // ICC PCS illuminant
const D65 = xyToXyz(0.3127, 0.329);

const BRADFORD: Mat3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
export const adapt = (from: Vec3, to: Vec3): Mat3 => {
  const a = apply(BRADFORD, from), b = apply(BRADFORD, to);
  return mul(invert(BRADFORD), mul(diag(b[0] / a[0], b[1] / a[1], b[2] / a[2]), BRADFORD));
};

/** RGB -> XYZ (D50) from chromaticities. */
const fromPrimaries = (p: number[], white: Vec3): Mat3 => {
  const r = xyToXyz(p[0], p[1]), g = xyToXyz(p[2], p[3]), b = xyToXyz(p[4], p[5]);
  const m: Mat3 = [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]];
  const s = apply(invert(m), white);
  return mul(adapt(white, D50), mul(m, diag(s[0], s[1], s[2])));
};

export type SpaceId = 'srgb' | 'adobe' | 'p3' | 'prophoto';
export interface OutputSpace { id: SpaceId; label: string; toXyz: Mat3; trc: Trc }

export const SPACES: Record<SpaceId, OutputSpace> = {
  srgb: { id: 'srgb', label: 'sRGB', toXyz: fromPrimaries([0.64, 0.33, 0.3, 0.6, 0.15, 0.06], D65), trc: SRGB_TRC },
  adobe: { id: 'adobe', label: 'Adobe RGB compatible', toXyz: fromPrimaries([0.64, 0.33, 0.21, 0.71, 0.15, 0.06], D65), trc: gammaTrc(563 / 256) },
  p3: { id: 'p3', label: 'Display P3', toXyz: fromPrimaries([0.68, 0.32, 0.265, 0.69, 0.15, 0.06], D65), trc: SRGB_TRC },
  prophoto: { id: 'prophoto', label: 'ProPhoto RGB', toXyz: fromPrimaries([0.7347, 0.2653, 0.1596, 0.8404, 0.0366, 0.0001], D50), trc: gammaTrc(1.8) },
};

export const WORK_TO_XYZ = SPACES.prophoto.toXyz;
export const XYZ_TO_WORK = invert(WORK_TO_XYZ);
/** Luminance weights of the working space. */
export const LUMA: Vec3 = [WORK_TO_XYZ[3], WORK_TO_XYZ[4], WORK_TO_XYZ[5]];

export const sourceFromXyz = (name: string, toXyz: Mat3, trc: Trc): SourceSpace =>
  ({ name, toWorking: normalizeRows(mul(XYZ_TO_WORK, toXyz)), trc });
export const SRGB_SOURCE = sourceFromXyz('sRGB', SPACES.srgb.toXyz, SRGB_TRC);
export const workingTo = (id: SpaceId): Mat3 => invert(normalizeRows(mul(XYZ_TO_WORK, SPACES[id].toXyz)));

// ---- Oklab, driven directly from working RGB ---------------------------------------------------
const XYZ65_TO_LMS: Mat3 = [
  0.8189330101, 0.3618667424, -0.1288597137,
  0.0329845436, 0.9293118715, 0.0361456387,
  0.0482003018, 0.2643662691, 0.633851707,
];
export const WORK_TO_LMS = normalizeRows(mul(XYZ65_TO_LMS, mul(adapt(D50, D65), WORK_TO_XYZ)));
export const LMS_TO_WORK = invert(WORK_TO_LMS);
export const LMS_TO_LAB: Mat3 = [
  0.2104542553, 0.793617785, -0.0040720468,
  1.9779984951, -2.428592205, 0.4505937099,
  0.0259040371, 0.7827717662, -0.8086757660,
];
// a and b rows must sum to exactly zero so that greys carry no chroma
LMS_TO_LAB[5] = -(LMS_TO_LAB[3] + LMS_TO_LAB[4]);
LMS_TO_LAB[8] = -(LMS_TO_LAB[6] + LMS_TO_LAB[7]);
export const LAB_TO_LMS = invert(LMS_TO_LAB);

export const workToOklab = (c: ArrayLike<number>): Vec3 => {
  const l = apply(WORK_TO_LMS, c);
  return apply(LMS_TO_LAB, [Math.cbrt(l[0]), Math.cbrt(l[1]), Math.cbrt(l[2])]);
};

export const hsvToRgb = (h: number, s: number, v: number): Vec3 => {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5), f(3), f(1)];
};
/** Unit direction in the Oklab a/b plane for a conventional HSV hue angle (what color wheels show). */
export const hueDirection = (h: number): [number, number] => {
  const lin = hsvToRgb(((h % 360) + 360) % 360, 1, 1).map(dec);
  const lab = workToOklab(apply(SRGB_SOURCE.toWorking, lin));
  const n = Math.hypot(lab[1], lab[2]);
  return [lab[1] / n, lab[2] / n];
};

// ---- White balance -----------------------------------------------------------------------------
/** Planckian locus (Kim et al.), offset by Duv perpendicular-ish in CIE 1960 v. */
const whiteAt = (mired: number, dv: number): Vec3 => {
  const T = 1e6 / mired, t = 1e3 / T;
  const x = T <= 4000
    ? -0.2661239 * t ** 3 - 0.234358 * t ** 2 + 0.8776956 * t + 0.17991
    : -3.0258469 * t ** 3 + 2.1070379 * t ** 2 + 0.2226347 * t + 0.24039;
  const y = T <= 2222
    ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
    : T <= 4000
      ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
      : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  const d = -2 * x + 12 * y + 3;
  const u = (4 * x) / d, v = (6 * y) / d + dv;
  const e = 2 * u - 8 * v + 4;
  return xyToXyz((3 * u) / e, (2 * v) / e);
};
/** Relative white balance for already-rendered images. Positive temp warms, positive tint adds magenta. */
export const whiteBalance = (temp: number, tint: number): Mat3 => {
  if (!temp && !tint) return IDENTITY;
  const cat = adapt(whiteAt(200 - temp * 0.75, tint * 0.0002), whiteAt(200, 0));
  return mul(XYZ_TO_WORK, mul(cat, WORK_TO_XYZ));
};
