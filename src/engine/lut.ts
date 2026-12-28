/** 3D lookup tables. Data is RGB float, red index fastest. */
import { SPACES, SRGB_SOURCE, XYZ_TO_WORK, apply, dec, enc, evalTrc, gammaTrc, invert, invertTrc, mul, normalizeRows, workingTo, SRGB_TRC, type Trc } from './color.ts';

export interface Lut3D {
  size: number;
  data: Float32Array;
  /** 'srgb': sRGB-encoded in and out (the .cube convention). 'work': encoded working space. */
  space: 'srgb' | 'work';
}

/** Tetrahedral interpolation; the GLSL version in glsl.ts mirrors this line for line. */
export const sampleLut = (l: { size: number; data: Float32Array }, r: number, g: number, b: number, out: Float64Array | number[]): void => {
  const n = l.size, m = n - 1, d = l.data;
  const x = (r < 0 ? 0 : r > 1 ? 1 : r) * m, y = (g < 0 ? 0 : g > 1 ? 1 : g) * m, z = (b < 0 ? 0 : b > 1 ? 1 : b) * m;
  const xi = Math.min(Math.floor(x), m - 1), yi = Math.min(Math.floor(y), m - 1), zi = Math.min(Math.floor(z), m - 1);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const X = 3, Y = 3 * n, Z = 3 * n * n, o = xi * X + yi * Y + zi * Z, e = o + X + Y + Z;
  let p: number, q: number, w0: number, w1: number, w2: number, w3: number;
  if (fx >= fy) {
    if (fy >= fz) { p = o + X; q = o + X + Y; w0 = 1 - fx; w1 = fx - fy; w2 = fy - fz; w3 = fz; }
    else if (fx >= fz) { p = o + X; q = o + X + Z; w0 = 1 - fx; w1 = fx - fz; w2 = fz - fy; w3 = fy; }
    else { p = o + Z; q = o + X + Z; w0 = 1 - fz; w1 = fz - fx; w2 = fx - fy; w3 = fy; }
  } else if (fz >= fy) { p = o + Z; q = o + Y + Z; w0 = 1 - fz; w1 = fz - fy; w2 = fy - fx; w3 = fx; }
  else if (fz >= fx) { p = o + Y; q = o + Y + Z; w0 = 1 - fy; w1 = fy - fz; w2 = fz - fx; w3 = fx; }
  else { p = o + Y; q = o + X + Y; w0 = 1 - fy; w1 = fy - fx; w2 = fx - fz; w3 = fz; }
  out[0] = d[o] * w0 + d[p] * w1 + d[q] * w2 + d[e] * w3;
  out[1] = d[o + 1] * w0 + d[p + 1] * w1 + d[q + 1] * w2 + d[e + 1] * w3;
  out[2] = d[o + 2] * w0 + d[p + 2] * w1 + d[q + 2] * w2 + d[e + 2] * w3;
};

const bake = (size: number, f: (lin: number[]) => number[]): Lut3D => {
  const data = new Float32Array(size ** 3 * 3), m = size - 1;
  let k = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const o = f([dec(r / m), dec(g / m), dec(b / m)]);
    data[k++] = enc(o[0]); data[k++] = enc(o[1]); data[k++] = enc(o[2]);
  }
  return { size, data, space: 'work' };
};

/** Tables declared in other primaries or gammas are resampled into the working space. */
export const convertLut = (size: number, data: Float32Array, primaries: number, gamma: number): Lut3D => {
  if (primaries === 0 && gamma === 1) return { size, data, space: 'srgb' };
  const rec2020 = [0.6734241, 0.1656411, 0.1251286, 0.2790177, 0.6753402, 0.0456377, -0.0019300, 0.0299784, 0.7973330];
  const toXyz = [SPACES.srgb.toXyz, SPACES.adobe.toXyz, SPACES.prophoto.toXyz, SPACES.p3.toXyz, rec2020][primaries];
  const bt2020: Trc = { g: 1 / 0.45, a: 1 / 1.0993, b: 0.0993 / 1.0993, c: 0, d: 0.08145, e: 1 / 4.5, f: 0 };
  const trc = [gammaTrc(1), SRGB_TRC, gammaTrc(1.8), gammaTrc(2.2), bt2020][gamma];
  if (!toXyz || !trc) throw new Error('Unsupported table color space');
  const toW = normalizeRows(mul(XYZ_TO_WORK, toXyz)), fromW = invert(toW), t = [0, 0, 0], src = { size, data };
  return bake(48, (lin) => {
    const v = apply(fromW, lin).map((x) => invertTrc(trc, Math.min(1, Math.max(0, x))));
    sampleLut(src, v[0], v[1], v[2], t);
    return apply(toW, t.map((x) => evalTrc(trc, x)));
  });
};

/** 1D per-channel tables become an ordinary cube. */
export const lutFrom1D = (n: number, t: Float32Array): Lut3D => {
  const size = 33, data = new Float32Array(size ** 3 * 3), at = (x: number, c: number) => {
    const p = x * (n - 1), i = Math.min(n - 2, Math.floor(p)); return t[i * 3 + c] + (t[i * 3 + 3 + c] - t[i * 3 + c]) * (p - i);
  };
  let k = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    data[k++] = at(r / 32, 0); data[k++] = at(g / 32, 1); data[k++] = at(b / 32, 2);
  }
  return { size, data, space: 'srgb' };
};
/** Matrices around the LUT stage, working-linear to LUT-linear and back. */
export const lutMatrices = (space: Lut3D['space']): { to: number[]; from: number[] } =>
  space === 'srgb' ? { to: workingTo('srgb'), from: SRGB_SOURCE.toWorking } : { to: [1, 0, 0, 0, 1, 0, 0, 0, 1], from: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
