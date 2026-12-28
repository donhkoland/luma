/**
 * CPU engine: float math on strips, 16-bit output. Used for every export and as preview fallback.
 * The arithmetic mirrors glsl.ts; tests/gpu/parity.mjs keeps both honest.
 */
import { LAB_TO_LMS, LMS_TO_LAB, LMS_TO_WORK, LUMA, SPACES, WORK_TO_LMS, dec as decExact, enc as encExact, evalTrc, invertTrc, workingTo, type SourceSpace, type SpaceId } from './color.ts';
import { TAB, type Compiled, type LocalEdit } from './compile.ts';
import { cropSize, cropToSource, invert } from './geom.ts';
import { sampleLut } from './lut.ts';
import type { Maps } from './maps.ts';
import { PAINT } from './mask.ts';
import type { Crop } from './params.ts';

// ---- fast transfer functions (tables with linear interpolation, error < 1e-6) ------------------
const DN = 32768, DEC = new Float64Array(DN + 2);
for (let i = 0; i <= DN + 1; i++) DEC[i] = decExact((i / DN) * 4);
const dec = (x: number): number => {
  if (x <= 0) return 0;
  if (x >= 4) return decExact(x);
  const p = x * (DN / 4), i = p | 0;
  return DEC[i] + (DEC[i + 1] - DEC[i]) * (p - i);
};
const F = new Float32Array(1), U = new Uint32Array(F.buffer);
const E0 = 112, EN = 20, ENC = new Float64Array(EN * 2048 + 2); // 2^-15 .. 2^5
for (let i = 0; i < ENC.length; i++) { U[0] = (E0 << 23) + (i << 12); ENC[i] = encExact(F[0]); }
const enc = (x: number): number => {
  if (x < 3.1e-5) return x <= 0 ? 0 : x * 12.92;
  if (x >= 31) return encExact(x);
  F[0] = x;
  const u = U[0] - (E0 << 23), i = u >>> 12;
  return ENC[i] + (ENC[i + 1] - ENC[i]) * ((u & 4095) / 4096);
};
const CBRT = new Float64Array(ENC.length);
for (let i = 0; i < CBRT.length; i++) { U[0] = (E0 << 23) + (i << 12); CBRT[i] = Math.cbrt(F[0]); }
const cbrt = (x: number): number => {
  if (x < 3.1e-5 || x >= 31) return Math.cbrt(x);
  F[0] = x;
  const u = U[0] - (E0 << 23), i = u >>> 12;
  return CBRT[i] + (CBRT[i + 1] - CBRT[i]) * ((u & 4095) / 4096);
};
/** 2^x on [-8, 8]. */
const EXP = new Float64Array(16386);
for (let i = 0; i < EXP.length; i++) EXP[i] = 2 ** (i / 1024 - 8);
const exp2 = (x: number): number => {
  if (x <= -8 || x >= 8) return 2 ** x;
  const p = (x + 8) * 1024, i = p | 0;
  return EXP[i] + (EXP[i + 1] - EXP[i]) * (p - i);
};
const max3 = (a: number, b: number, c: number): number => (a > b ? (a > c ? a : c) : b > c ? b : c);
const min3 = (a: number, b: number, c: number): number => (a < b ? (a < c ? a : c) : b < c ? b : c);
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Highlights/Shadows response on the encoded base layer. */
export const localTone = (e: number, hi: number, sh: number): number => {
  const u = Math.min(e, 1), v = 1 - u;
  let y = e + (sh > 0 ? 1.8 : 0.9) * sh * u * v * v * v + (hi < 0 ? 1.5 : 0.9) * hi * v * u * u * u;
  if (hi < 0 && e > 1) y = 1 + (e - 1) * (1 + 0.85 * hi);
  return Math.max(y, 0);
};

/** Integer-hash value noise: identical bits on GPU and CPU. */
const hash = (x: number, y: number): number => {
  let h = (Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 8) / 8388607.5 - 1;
};
const noise = (x: number, y: number): number => {
  const xi = Math.floor(x), yi = Math.floor(y), a = x - xi, b = y - yi;
  const u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b);
  const p = hash(xi, yi), q = hash(xi + 1, yi), r = hash(xi, yi + 1), s = hash(xi + 1, yi + 1);
  return p + (q - p) * u + (r - p) * v + (p - q - r + s) * u * v;
};

export const gaussian = (sigma: number): Float64Array => {
  const r = Math.min(8, Math.ceil(2.5 * sigma)), k = new Float64Array(r + 1);
  let s = 0;
  for (let i = 0; i <= r; i++) { k[i] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += i ? 2 * k[i] : k[i]; }
  return k.map((v) => v / s);
};

export interface DevelopOptions {
  out: SpaceId;
  crop: Crop;
  /** Source pixels per original pixel (1 for exports, < 1 for reduced previews). */
  scale?: number;
  onProgress?: (done: number) => void;
  cancelled?: () => boolean;
  /** Process only rows [from, to) into a shared full-size buffer: lets several threads share a photograph. */
  rows?: [number, number];
  into?: Uint16Array;
  /** Tint the selection of this mask (previews only). */
  show?: number;
}
export class Cancelled extends Error { constructor() { super('Cancelled'); } }

/** Colour laid over a selection while it is being made. */
export const TINT = [0.94, 0.2, 0.24];
/** How much of a mask each pixel receives, from its original colour and what was painted by hand. */
const select = (m: LocalEdit, src: Float32Array, W: Float32Array, a: number, b: number, w: number, h: number): void => {
  const [Lr, Lg, Lb] = LUMA, K = WORK_TO_LMS, Q = LMS_TO_LAB, [s0, s1, s2] = m.sel, R = m.refs, d = m.paint?.data, P = PAINT;
  for (let y = a, i = 0, p = 0; y < b; y++) {
    const ty = Math.max(0, ((y + 0.5) / h) * P - 0.5), y0 = Math.min(P - 1, Math.floor(ty)), y1 = Math.min(P - 1, y0 + 1), fy = ty - y0;
    for (let x = 0; x < w; x++, i++, p += 3) {
      const r = src[p], g = src[p + 1], bl = src[p + 2]; let v = 0;
      if (m.kind === 1) { const e = enc(r * Lr + g * Lg + bl * Lb); v = smooth(s0 - s2, s0, e) * (1 - smooth(s1, s1 + s2, e)); }
      else if (m.kind === 0 && R.length) {
        const l = cbrt(K[0] * r + K[1] * g + K[2] * bl), n = cbrt(K[3] * r + K[4] * g + K[5] * bl), s = cbrt(K[6] * r + K[7] * g + K[8] * bl), L = Q[0] * l + Q[1] * n + Q[2] * s, A = Q[3] * l + Q[4] * n + Q[5] * s, B = Q[6] * l + Q[7] * n + Q[8] * s; let q = 1e9;
        for (let k = 0; k < R.length; k += 3) { const x0 = (L - R[k]) * s1, x1 = (A - R[k + 1]) * s0, x2 = (B - R[k + 2]) * s0; q = Math.min(q, x0 * x0 + x1 * x1 + x2 * x2); }
        v = 1 - smooth(1 - s2, 1 + s2, Math.sqrt(q));
      }
      if (m.invert === 1) v = 1 - v;
      if (d) {
        const tx = Math.max(0, ((x + 0.5) / w) * P - 0.5), x0 = Math.min(P - 1, Math.floor(tx)), x1 = Math.min(P - 1, x0 + 1), fx = tx - x0, i00 = (y0 * P + x0) * 2, i10 = (y0 * P + x1) * 2, i01 = (y1 * P + x0) * 2, i11 = (y1 * P + x1) * 2;
        const at = (c: number) => ((d[i00 + c] * (1 - fx) + d[i10 + c] * fx) * (1 - fy) + (d[i01 + c] * (1 - fx) + d[i11 + c] * fx) * fy) / 255;
        v = Math.min(1, v * at(0) + at(1));
      }
      if (m.invert === 2) v = 1 - v;
      W[i] = v * m.amount;
    }
  }
};

const STRIP = 96;
/** Working buffers kept between strips: allocating them again for each one makes parallel threads wait for the system. Contents are not cleared. */
const kept = new Map<string, Float32Array>();
const scratch = (name: string, n: number): Float32Array => {
  let b = kept.get(name); if (!b || b.length < n) kept.set(name, (b = new Float32Array(n)));
  return b.length === n ? b : b.subarray(0, n);
};
export const develop = (
  src: Uint8Array | Uint8ClampedArray | Uint16Array, w: number, h: number, space: SourceSpace,
  c: Compiled, maps: Maps | null, o: DevelopOptions,
): Uint16Array => {
  const out = o.into ?? new Uint16Array(w * h * 3), scale = o.scale ?? 1, [from, to] = o.rows ?? [0, h];
  const max = src instanceof Uint16Array ? 65535 : 255;
  const lut = new Float64Array(max + 1);
  for (let i = 0; i <= max; i++) lut[i] = evalTrc(space.trc, i / max);
  const S = space.toWorking, N = TAB - 1;
  const [Lr, Lg, Lb] = LUMA;
  const sigma = c.sharpen[1] * scale, doSharp = c.sharpen[0] > 0 && sigma >= 0.3;
  const kern = doSharp ? gaussian(sigma) : new Float64Array(1), R = doSharp ? Math.max(kern.length - 1, 1) : 0;
  const nrFade = Math.min(1, Math.max(0, (scale - 0.25) / 0.5));
  const nl = (c.noise[0] / 100) * nrFade, nc = (c.noise[2] / 100) * nrFade, doNoise = nl > 0 || nc > 0;

  const OM = workingTo(o.out), trc = SPACES[o.out].trc, OT = new Float64Array(65537);
  for (let i = 0; i <= 65536; i++) OT[i] = Math.min(1, Math.max(0, invertTrc(trc, (i / 65536) ** 2))) * 65535;
  const quant = (x: number): number => {
    const p = Math.sqrt(x <= 0 ? 0 : x >= 1 ? 1 : x) * 65536, i = Math.min(65535, p | 0);
    return OT[i] + (OT[i + 1] - OT[i]) * (p - i) + 0.5;
  };
  const inv = invert(cropToSource(w, h, o.crop)), [cw, ch] = cropSize(w, h, o.crop);
  const [va, vm, vr, vf] = c.vignette, doVig = va !== 0, [ga, gs, gr] = c.grain, doGrain = ga > 0;
  const aspect = cw / ch, cell = 1 + (gs / 100) * 3, gScale = 4000 / Math.max(w, h) / cell, gAmp = (ga / 100) * 0.18 * Math.min(1, (cell * Math.max(w, h)) / 4000);

  const load = (y0: number, y1: number): Float32Array => {
    const a = scratch('load', (y1 - y0) * w * 3);
    for (let i = 0, k = y0 * w * 3; i < a.length; i += 3, k += 3) {
      const r = lut[src[k]], g = lut[src[k + 1]], b = lut[src[k + 2]];
      a[i] = S[0] * r + S[1] * g + S[2] * b; a[i + 1] = S[3] * r + S[4] * g + S[5] * b; a[i + 2] = S[6] * r + S[7] * g + S[8] * b;
    }
    return a;
  };
  // Range weights exp(-d*d/2s*s) as tables out to 5 sigma; beyond that a neighbour no longer counts.
  const RN = 4096, ranges = (s: number): [Float64Array, number] => { const t = new Float64Array(RN + 2); for (let i = 0; i < RN; i++) t[i] = Math.exp(-0.5 * ((i + 0.5) * 5 / RN) ** 2); return [t, RN / (5 * s)]; };
  const [TL, kl] = ranges((0.015 + 0.1 * nl) * (1.2 - 0.8 * (c.noise[1] / 100))), [TC, kc] = ranges(0.1);
  const spread = (step: number, f: number) => Float64Array.from({ length: 25 }, (_, n) => { const i = ((n % 5) - 2) * step, j = (Math.floor(n / 5) - 2) * step; return Math.exp((i * i + j * j) * f); });
  const GL = spread(1, -0.2), GC = spread(2, -0.05);
  const denoised = (y0: number, y1: number): Float32Array => {
    const a = Math.max(0, y0 - 4), b = Math.min(h, y1 + 4), f = load(a, b), rows = b - a, pw = w + 8;
    // Edge pixels are repeated 4 times on both sides, so the inner loops need no bounds checks.
    const Y = scratch('Y', rows * pw), A0 = scratch('A0', rows * pw), A1 = scratch('A1', rows * pw), A2 = scratch('A2', rows * pw);
    for (let y = 0, p = 0; y < rows; y++) {
      const o0 = y * pw + 4;
      for (let x = 0; x < w; x++, p += 3) {
        const v = enc(f[p] * Lr + f[p + 1] * Lg + f[p + 2] * Lb);
        Y[o0 + x] = v; A0[o0 + x] = enc(f[p]) - v; A1[o0 + x] = enc(f[p + 1]) - v; A2[o0 + x] = enc(f[p + 2]) - v;
      }
      for (const P of [Y, A0, A1, A2]) { P.fill(P[o0], o0 - 4, o0); P.fill(P[o0 + w - 1], o0 + w, o0 + w + 4); }
    }
    const res = scratch('res', (y1 - y0) * w * 3), mixL = Math.min(1, nl * 1.5), line = [0, 0, 0, 0, 0], lineC = [0, 0, 0, 0, 0];
    let k = 0;
    for (let y = y0; y < y1; y++) {
      for (let j = 0; j < 5; j++) { line[j] = (Math.min(h - 1, Math.max(0, y + j - 2)) - a) * pw + 4; lineC[j] = (Math.min(h - 1, Math.max(0, y + (j - 2) * 2)) - a) * pw + 4; }
      const row = (y - a) * pw + 4;
      for (let x = 0; x < w; x++) {
        const at = row + x, y0v = Y[at];
        let ly = y0v, r = A0[at], g = A1[at], bl = A2[at];
        if (nl > 0) {
          let s = 0, q = 0;
          for (let j = 0, n = 0; j < 5; j++) for (let i = line[j] + x - 2, e = i + 5; i < e; i++, n++) {
            const v = Y[i], d = Math.abs(v - y0v) * kl; if (d < RN) { const m = GL[n] * TL[d | 0]; s += v * m; q += m; }
          }
          ly += (s / q - y0v) * mixL;
        }
        if (nc > 0) {
          let s0 = 0, s1 = 0, s2 = 0, q = 0;
          for (let j = 0, n = 0; j < 5; j++) for (let i = lineC[j] + x - 4, e = i + 10; i < e; i += 2, n++) {
            const d = Math.abs(Y[i] - y0v) * kc; if (d < RN) { const m = GC[n] * TC[d | 0]; s0 += A0[i] * m; s1 += A1[i] * m; s2 += A2[i] * m; q += m; }
          }
          r += (s0 / q - r) * nc; g += (s1 / q - g) * nc; bl += (s2 / q - bl) * nc;
        }
        res[k++] = dec(ly + r); res[k++] = dec(ly + g); res[k++] = dec(ly + bl);
      }
    }
    return res;
  };

  const K = WORK_TO_LMS, KI = LMS_TO_WORK, Q = LMS_TO_LAB, QI = LAB_TO_LMS, lutTmp = [0, 0, 0];
  const mw = maps?.w ?? 1, mh = maps?.h ?? 1, base = maps?.base, hz = maps?.haze, air = maps?.airlight ?? [1, 1, 1];
  /** Tone and colour of rows a..b, read from one buffer and written to another (or the same). */
  const toneRows = (c: Compiled, from: Float32Array, to: Float32Array, a: number, b: number) => {
    const M = c.m1, T = c.tab;
    const { useLocal, useA, useColor, useHue, useBalance, useCurves, useGrade, useLut, dehaze, highlights, shadows, clarity, texture, sat, vib, mono, balance: B, grade: G } = c;
    const LT = c.lutTo, LF = c.lutFrom;
    const srgbLut = c.lut?.space === 'srgb';
    const spatial = !!maps && (useLocal || dehaze !== 0);
    for (let y = a, p = 0; y < b; y++) {
      let my = 0, mfy = 0, my1 = 0;
      if (spatial) { const t = Math.max(0, ((y + 0.5) / h) * mh - 0.5); my = Math.min(mh - 1, Math.floor(t)); my1 = Math.min(mh - 1, my + 1); mfy = t - my; }
      for (let x = 0; x < w; x++, p += 3) {
        let r = from[p], g = from[p + 1], bl = from[p + 2];
        let ys = 0, ls = 0, b1 = 0, b2 = 0;
        if (spatial) {
          ys = r * Lr + g * Lg + bl * Lb; ls = enc(ys);
          const t = Math.max(0, ((x + 0.5) / w) * mw - 0.5), mx = Math.min(mw - 1, Math.floor(t)), mx1 = Math.min(mw - 1, mx + 1), fx = t - mx;
          const i00 = (my * mw + mx) * 4, i10 = (my * mw + mx1) * 4, i01 = (my1 * mw + mx) * 4, i11 = (my1 * mw + mx1) * 4;
          const w00 = (1 - fx) * (1 - mfy), w10 = fx * (1 - mfy), w01 = (1 - fx) * mfy, w11 = fx * mfy;
          if (useLocal) {
            const d = base!;
            b1 = (d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11) * ls + d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11;
            if (texture) b2 = (d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11) * ls + d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11;
          }
          if (dehaze) {
            const d = hz!, hv = Math.min(1, Math.max(0, (d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11) * ls + d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11));
            if (dehaze > 0) {
              // never remove more light than the pixel has, so shadows cannot collapse to black
              const tr = 1 - 0.8 * dehaze * Math.max(0, Math.min(hv, r / air[0], g / air[1], bl / air[2]));
              r = (r - air[0] * (1 - tr)) / tr; g = (g - air[1] * (1 - tr)) / tr; bl = (bl - air[2] * (1 - tr)) / tr;
            } else { const k = -dehaze * 0.6 * (0.35 + 0.65 * hv); r += (air[0] - r) * k; g += (air[1] - g) * k; bl += (air[2] - bl) * k; }
          }
        }
        let R1 = M[0] * r + M[1] * g + M[2] * bl, G1 = M[3] * r + M[4] * g + M[5] * bl, B1 = M[6] * r + M[7] * g + M[8] * bl;
        if (R1 < 0) R1 = 0; if (G1 < 0) G1 = 0; if (B1 < 0) B1 = 0;
        if (useLocal && spatial) {
          const Y = R1 * Lr + G1 * Lg + B1 * Lb, gn = Y / Math.max(ys, 1e-5);
          const l1 = Math.max(dec(b1) * gn, 1e-5), l2 = texture ? Math.max(dec(b2) * gn, 1e-5) : 1;
          let gain = highlights || shadows ? dec(localTone(enc(l1), highlights, shadows)) / l1 : 1;
          if (clarity) { const e = Math.min(1, enc(Y)), d = Math.min(2, Math.max(-2, Math.log2((Y + 1e-3) / (l1 + 1e-3)))); gain *= exp2(d * clarity * 0.8 * Math.sqrt(Math.max(4 * e * (1 - e), 0))); }
          if (texture) gain *= exp2(Math.min(2, Math.max(-2, Math.log2((Y + 1e-3) / (l2 + 1e-3)))) * texture);
          R1 *= gain; G1 *= gain; B1 *= gain;
        }
        let er = enc(R1), eg = enc(G1), eb = enc(B1);
        if (useA) {
          const mx = max3(er, eg, eb), mn = min3(er, eg, eb), md = er + eg + eb - mx - mn;
          const f0 = Math.min(mx * 0.5, 1) * N, i0 = Math.min(N - 1, f0 | 0), nx = T[i0 * 4] + (T[i0 * 4 + 4] - T[i0 * 4]) * (f0 - i0);
          const f1 = Math.min(mn * 0.5, 1) * N, i1 = Math.min(N - 1, f1 | 0), nn = T[i1 * 4] + (T[i1 * 4 + 4] - T[i1 * 4]) * (f1 - i1);
          const nm = mx - mn > 1e-6 ? nn + ((nx - nn) * (md - mn)) / (mx - mn) : nn;
          er = er === mx ? nx : er === mn ? nn : nm; eg = eg === mx ? nx : eg === mn ? nn : nm; eb = eb === mx ? nx : eb === mn ? nn : nm;
        }
        if (useColor) {
          const lr = dec(er), lg = dec(eg), lb = dec(eb);
          const l0 = cbrt(K[0] * lr + K[1] * lg + K[2] * lb), m0 = cbrt(K[3] * lr + K[4] * lg + K[5] * lb), s0 = cbrt(K[6] * lr + K[7] * lg + K[8] * lb);
          let L = Q[0] * l0 + Q[1] * m0 + Q[2] * s0, A = Q[3] * l0 + Q[4] * m0 + Q[5] * s0, Bb = Q[6] * l0 + Q[7] * m0 + Q[8] * s0;
          const C0 = Math.sqrt(A * A + Bb * Bb), cw0 = C0 >= 0.06 ? 1 : smooth(0, 0.06, C0);
          let C = C0, hue = 0, turn = 0, bw = 0;
          if (useHue || vib) { hue = C > 1e-6 ? Math.atan2(Bb, A) : 0; if (hue < 0) hue += 6.283185307179586; }
          if (useHue) {
            const q = (hue / 6.283185307179586) * N, i = Math.min(N - 1, q | 0), t = q - i, z = TAB * 8 + i * 4;
            turn = (T[z] + (T[z + 4] - T[z]) * t) * cw0; hue += turn;
            C *= Math.max(0, 1 + T[z + 1] + (T[z + 5] - T[z + 1]) * t);
            L *= 1 + (T[z + 2] + (T[z + 6] - T[z + 2]) * t) * cw0;
            bw = (T[z + 3] + (T[z + 7] - T[z + 3]) * t) * cw0;
          }
          if (vib) {
            const d = Math.abs(hue - 0.95), skin = 1 - 0.5 * (1 - smooth(0.25, 0.6, d));
            C *= vib > 0 ? 1 + vib * 0.9 * (1 - smooth(0, 0.25, C)) * skin : 1 + vib * 0.8 * (1 - 0.5 * smooth(0, 0.25, C));
          }
          C *= 1 + sat;
          if (mono) { L *= 1 + bw * mono; C *= 1 - mono; }
          const k0 = C0 > 1e-9 ? C / C0 : 0;
          A *= k0; Bb *= k0;
          if (turn) { const cs = Math.cos(turn), sn = Math.sin(turn), q = A * cs - Bb * sn; Bb = A * sn + Bb * cs; A = q; }
          const a1 = QI[0] * L + QI[1] * A + QI[2] * Bb, a2 = QI[3] * L + QI[4] * A + QI[5] * Bb, a3 = QI[6] * L + QI[7] * A + QI[8] * Bb;
          const c1 = a1 * a1 * a1, c2 = a2 * a2 * a2, c3 = a3 * a3 * a3;
          er = enc(KI[0] * c1 + KI[1] * c2 + KI[2] * c3); eg = enc(KI[3] * c1 + KI[4] * c2 + KI[5] * c3); eb = enc(KI[6] * c1 + KI[7] * c2 + KI[8] * c3);
        }
        if (useBalance) {
          const l = Math.min(1, er * Lr + eg * Lg + eb * Lb), s = (1 - l) * (1 - l), hi = l * l, m = 4 * l * (1 - l);
          er = Math.max(0, er + B[0] * s + B[3] * m + B[6] * hi); eg = Math.max(0, eg + B[1] * s + B[4] * m + B[7] * hi); eb = Math.max(0, eb + B[2] * s + B[5] * m + B[8] * hi);
        }
        if (useCurves) {
          er = Math.min(er, 1); eg = Math.min(eg, 1); eb = Math.min(eb, 1);
          const mx = max3(er, eg, eb), mn = min3(er, eg, eb), md = er + eg + eb - mx - mn;
          const f0 = mx * N, i0 = Math.min(N - 1, f0 | 0), nx = T[i0 * 4 + 1] + (T[i0 * 4 + 5] - T[i0 * 4 + 1]) * (f0 - i0);
          const f1 = mn * N, i1 = Math.min(N - 1, f1 | 0), nn = T[i1 * 4 + 1] + (T[i1 * 4 + 5] - T[i1 * 4 + 1]) * (f1 - i1);
          const nm = mx - mn > 1e-6 ? nn + ((nx - nn) * (md - mn)) / (mx - mn) : nn;
          er = er === mx ? nx : er === mn ? nn : nm; eg = eg === mx ? nx : eg === mn ? nn : nm; eb = eb === mx ? nx : eb === mn ? nn : nm;
          const Z = TAB * 4;
          let q = er * N, i = Math.min(N - 1, q | 0), z = Z + i * 4; er = T[z] + (T[z + 4] - T[z]) * (q - i);
          q = eg * N; i = Math.min(N - 1, q | 0); z = Z + i * 4 + 1; eg = T[z] + (T[z + 4] - T[z]) * (q - i);
          q = eb * N; i = Math.min(N - 1, q | 0); z = Z + i * 4 + 2; eb = T[z] + (T[z + 4] - T[z]) * (q - i);
        }
        if (useGrade) {
          const lr = dec(er), lg = dec(eg), lb = dec(eb);
          const l0 = cbrt(K[0] * lr + K[1] * lg + K[2] * lb), m0 = cbrt(K[3] * lr + K[4] * lg + K[5] * lb), s0 = cbrt(K[6] * lr + K[7] * lg + K[8] * lb);
          let L = Q[0] * l0 + Q[1] * m0 + Q[2] * s0, A = Q[3] * l0 + Q[4] * m0 + Q[5] * s0, Bb = Q[6] * l0 + Q[7] * m0 + Q[8] * s0;
          const wh = smooth(c.pivot - c.width, c.pivot + c.width, L), ws = 1 - wh, wm = 4 * wh * ws, fd = Math.min(1, Math.max(0, 8 * L * (1 - L)));
          A += (G[0] * ws + G[3] * wm + G[6] * wh + G[9]) * fd; Bb += (G[1] * ws + G[4] * wm + G[7] * wh + G[10]) * fd; L = Math.max(0, L + G[2] * ws + G[5] * wm + G[8] * wh + G[11]);
          const a1 = QI[0] * L + QI[1] * A + QI[2] * Bb, a2 = QI[3] * L + QI[4] * A + QI[5] * Bb, a3 = QI[6] * L + QI[7] * A + QI[8] * Bb;
          const c1 = a1 * a1 * a1, c2 = a2 * a2 * a2, c3 = a3 * a3 * a3;
          er = enc(KI[0] * c1 + KI[1] * c2 + KI[2] * c3); eg = enc(KI[3] * c1 + KI[4] * c2 + KI[5] * c3); eb = enc(KI[6] * c1 + KI[7] * c2 + KI[8] * c3);
        }
        R1 = dec(er); G1 = dec(eg); B1 = dec(eb);
        if (useLut) {
          let x0 = R1, x1 = G1, x2 = B1;
          if (srgbLut) { x0 = LT[0] * R1 + LT[1] * G1 + LT[2] * B1; x1 = LT[3] * R1 + LT[4] * G1 + LT[5] * B1; x2 = LT[6] * R1 + LT[7] * G1 + LT[8] * B1; }
          sampleLut(c.lut!, enc(x0), enc(x1), enc(x2), lutTmp);
          // colours outside the table keep their distance to its boundary
          let n0 = dec(lutTmp[0]) + x0 - Math.min(1, Math.max(0, x0)), n1 = dec(lutTmp[1]) + x1 - Math.min(1, Math.max(0, x1)), n2 = dec(lutTmp[2]) + x2 - Math.min(1, Math.max(0, x2));
          if (srgbLut) { const q0 = n0, q1 = n1, q2 = n2; n0 = LF[0] * q0 + LF[1] * q1 + LF[2] * q2; n1 = LF[3] * q0 + LF[4] * q1 + LF[5] * q2; n2 = LF[6] * q0 + LF[7] * q1 + LF[8] * q2; }
          const k = c.lutAmount;
          R1 = dec(er + (enc(n0) - er) * k); G1 = dec(eg + (enc(n1) - eg) * k); B1 = dec(eb + (enc(n2) - eb) * k);
        }
        to[p] = R1; to[p + 1] = G1; to[p + 2] = B1;
      }
    }
  };

  for (let y0 = from; y0 < to; y0 += STRIP) {
    if (o.cancelled?.()) throw new Cancelled();
    const y1 = Math.min(to, y0 + STRIP), a = Math.max(0, y0 - R), b = Math.min(h, y1 + R);
    const f = doNoise ? denoised(a, b) : load(a, b);
    const locals = c.masks.filter((m, i) => !m.idle || i === o.show), rows3 = (b - a) * w * 3; let shown: Float32Array | null = null;
    if (!locals.length) { if (!c.neutral) toneRows(c, f, f, a, b); }
    else {
      const src0 = scratch('src0', rows3), D = scratch('D', rows3), acc = scratch('acc', rows3), W = scratch('W', rows3 / 3); src0.set(f);
      toneRows(c, f, f, a, b); acc.fill(0);
      for (const m of locals) {
        select(m, src0, W, a, b, w, h); if (m === c.masks[o.show ?? -1]) { shown = scratch('shown', rows3 / 3); shown.set(W); } if (m.idle) continue;
        toneRows(m.c, src0, D, a, b);
        for (let i = 0, p = 0; p < rows3; i++) { const q = W[i]; if (q > 0) for (let k = 0; k < 3; k++, p++) acc[p] += q * (enc(D[p]) - enc(f[p])); else p += 3; }
      }
      for (let p = 0; p < rows3; p++) if (acc[p]) f[p] = dec(Math.max(0, enc(f[p]) + acc[p]));
    }

    if (doSharp) {
      const rows = b - a, E = scratch('E', rows * w), H = scratch('H', rows * w);
      for (let i = 0; i < E.length; i++) E[i] = enc(f[i * 3] * Lr + f[i * 3 + 1] * Lg + f[i * 3 + 2] * Lb);
      const kn = kern.length, V = scratch('V', w);
      for (let y = 0; y < rows; y++) {
        const o0 = y * w;
        for (let x = 0; x < w; x++) {
          let v = E[o0 + x] * kern[0];
          if (x >= kn && x < w - kn) for (let k = 1; k < kn; k++) v += (E[o0 + x - k] + E[o0 + x + k]) * kern[k];
          else for (let k = 1; k < kn; k++) v += (E[o0 + Math.max(0, x - k)] + E[o0 + Math.min(w - 1, x + k)]) * kern[k];
          H[o0 + x] = v;
        }
      }
      const amt = (c.sharpen[0] / 100) * 1.5, lim = 0.03 + 0.27 * (c.sharpen[2] / 100), mk = c.sharpen[3] / 100;
      for (let y = y0; y < y1; y++) {
        const o0 = (y - a) * w, up = (Math.max(0, y - 1) - a) * w, dn = (Math.min(h - 1, y + 1) - a) * w;
        for (let x = 0; x < w; x++) V[x] = H[o0 + x] * kern[0];
        for (let k = 1; k < kn; k++) {
          const u = (Math.max(0, y - k) - a) * w, d = (Math.min(h - 1, y + k) - a) * w, q = kern[k];
          for (let x = 0; x < w; x++) V[x] += (H[u + x] + H[d + x]) * q;
        }
        for (let x = 0; x < w; x++) {
          const at = o0 + x, e = E[at], d = lim * Math.tanh((e - V[x]) / lim);
          let m = 1;
          if (mk > 0) {
            const gx = E[o0 + Math.min(w - 1, x + 1)] - E[o0 + Math.max(0, x - 1)], gy = E[dn + x] - E[up + x];
            m = 1 - mk + mk * smooth(0, 0.02 + 0.15 * mk, Math.sqrt(gx * gx + gy * gy));
          }
          const k = dec(Math.max(0, e + d * amt * m)) / Math.max(dec(e), 1e-5);
          f[at * 3] *= k; f[at * 3 + 1] *= k; f[at * 3 + 2] *= k;
        }
      }
    }

    for (let y = y0, q = y0 * w * 3, p = (y0 - a) * w * 3; y < y1; y++) for (let x = 0; x < w; x++, p += 3, q += 3) {
      let r = f[p], g = f[p + 1], bl = f[p + 2];
      if (doVig) {
        const px = x + 0.5, py = y + 0.5, iw = inv[6] * px + inv[7] * py + inv[8], u = ((inv[0] * px + inv[1] * py + inv[2]) / iw) * 2 - 1, v = ((inv[3] * px + inv[4] * py + inv[5]) / iw) * 2 - 1;
        const e = vignetteEv(u, v, aspect, va, vm, vr, vf), k = exp2(va < 0 ? e * (1 - 0.65 * smooth(0.3, 1, r * Lr + g * Lg + bl * Lb)) : e); r *= k; g *= k; bl *= k;
      }
      if (doGrain) {
        const gx = (x + 0.5) * gScale, gy = (y + 0.5) * gScale, rough = gr / 100;
        const n = noise(gx, gy) * (1 - 0.5 * rough) + noise(gx * 2.3 + 17, gy * 2.3 + 31) * (0.3 + 0.5 * rough);
        const er = enc(r), eg = enc(g), eb = enc(bl), l = Math.min(1, er * Lr + eg * Lg + eb * Lb), d = n * gAmp * (0.25 + 3 * l * (1 - l));
        r = dec(er + d); g = dec(eg + d); bl = dec(eb + d);
      }
      out[q] = quant(OM[0] * r + OM[1] * g + OM[2] * bl); out[q + 1] = quant(OM[3] * r + OM[4] * g + OM[5] * bl); out[q + 2] = quant(OM[6] * r + OM[7] * g + OM[8] * bl);
      if (shown) { const t = shown[p / 3] * 0.55; for (let k = 0; k < 3; k++) out[q + k] += (TINT[k] * 65535 - out[q + k]) * t; }
    }
    o.onProgress?.((y1 - from) / (to - from));
  }
  return out;
};

/** Vignette in stops. Darkening is held back on bright tones, so white skies do not turn into flat grey. */
export const vignetteEv = (u: number, v: number, aspect: number, amount: number, mid: number, round: number, feather: number): number => {
  // roundness > 0 moves from a frame-shaped ellipse towards a true circle, < 0 towards the rectangle
  const k = Math.max(0, round) / 100, ax = aspect > 1 ? 1 : 1 + (aspect - 1) * k, ay = aspect > 1 ? 1 + (1 / aspect - 1) * k : 1;
  const x = Math.abs(u) * ax, y = Math.abs(v) * ay, n = 2 + (Math.max(0, -round) / 100) * 6;
  const d = n === 2 ? Math.sqrt((x * x + y * y) * 0.5) : (x ** n + y ** n) ** (1 / n) / 2 ** (1 / n);
  const m = 0.25 + 0.65 * (mid / 100), f = 0.02 + 0.5 * (feather / 100);
  return (amount / 100) * 2.5 * smooth(m - f, m + f, d);
};

/** Unsharp mask for output sharpening, in place on 16-bit data. */
export const outputSharpen = (px: Uint16Array, w: number, h: number, amount: number): void => {
  const k = gaussian(0.6), r = k.length - 1, L = new Float32Array(w * h), H = new Float32Array(w * h);
  for (let i = 0; i < L.length; i++) L[i] = px[i * 3] * 0.25 + px[i * 3 + 1] * 0.65 + px[i * 3 + 2] * 0.1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = L[y * w + x] * k[0]; for (let i = 1; i <= r; i++) s += (L[y * w + Math.max(0, x - i)] + L[y * w + Math.min(w - 1, x + i)]) * k[i]; H[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = H[y * w + x] * k[0]; for (let i = 1; i <= r; i++) s += (H[Math.max(0, y - i) * w + x] + H[Math.min(h - 1, y + i) * w + x]) * k[i];
    const d = (L[y * w + x] - s) * amount, o = (y * w + x) * 3;
    for (let c = 0; c < 3; c++) px[o + c] = Math.min(65535, Math.max(0, px[o + c] + d + 0.5));
  }
};

/** 16 -> 8 bit. Dither hides the quantisation steps of edited gradients; untouched files stay exact. */
export const to8bit = (px: Uint16Array, dither: boolean): Uint8Array => {
  const out = new Uint8Array(px.length);
  for (let i = 0; i < px.length; i++) out[i] = Math.min(255, Math.max(0, px[i] / 257 + 0.5 + (dither ? hash(i, 7919) * 0.5 : 0)));
  return out;
};
