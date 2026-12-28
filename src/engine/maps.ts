/**
 * Guidance maps for spatially-aware tools (Highlights, Shadows, Clarity, Texture, Dehaze).
 *
 * They depend only on the photograph, never on the edit, and are always computed from the same
 * <=1024 px reduction. Preview at any zoom and full-resolution export therefore read the very same
 * maps, which is what makes local adjustments match between screen and file.
 *
 * Each map stores guided-filter coefficients (a, b): edge-aware base = a * L + b, evaluated with the
 * full-resolution luminance of the pixel, so edges stay sharp although the map is small.
 */
import { LUMA, apply, enc, evalTrc, type SourceSpace } from './color.ts';

export const MAP_EDGE = 1024;
export interface Maps {
  w: number; h: number;
  /** a,b of the wide base layer; a,b of the fine base layer. */
  base: Float32Array;
  /** a,b of the haze estimate; two unused channels keep the texture RGBA. */
  haze: Float32Array;
  airlight: [number, number, number];
}

const boxBlur = (src: Float32Array, w: number, h: number, r: number): Float32Array => {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    let s = 0, n = 0; const o = y * w;
    for (let x = 0; x < Math.min(r, w); x++) { s += src[o + x]; n++; }
    for (let x = 0; x < w; x++) {
      if (x + r < w) { s += src[o + x + r]; n++; }
      if (x - r - 1 >= 0) { s -= src[o + x - r - 1]; n--; }
      tmp[o + x] = s / n;
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let y = 0; y < Math.min(r, h); y++) { s += tmp[y * w + x]; n++; }
    for (let y = 0; y < h; y++) {
      if (y + r < h) { s += tmp[(y + r) * w + x]; n++; }
      if (y - r - 1 >= 0) { s -= tmp[(y - r - 1) * w + x]; n--; }
      out[y * w + x] = s / n;
    }
  }
  return out;
};
const guided = (I: Float32Array, P: Float32Array, w: number, h: number, r: number, eps: number): [Float32Array, Float32Array] => {
  const n = I.length, II = new Float32Array(n), IP = new Float32Array(n);
  for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; IP[i] = I[i] * P[i]; }
  const mI = boxBlur(I, w, h, r), mP = P === I ? mI : boxBlur(P, w, h, r), mII = boxBlur(II, w, h, r), mIP = P === I ? mII : boxBlur(IP, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    a[i] = (mIP[i] - mI[i] * mP[i]) / (Math.max(mII[i] - mI[i] * mI[i], 0) + eps);
    b[i] = mP[i] - a[i] * mI[i];
  }
  return [boxBlur(a, w, h, r), boxBlur(b, w, h, r)];
};
const minFilter = (s: Float32Array, w: number, h: number, r: number): Float32Array => {
  const t = new Float32Array(s.length), o = new Float32Array(s.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 9; for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.min(m, s[y * w + k]); t[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 9; for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.min(m, t[k * w + x]); o[y * w + x] = m;
  }
  return o;
};

export const buildMaps = (px: Uint8Array | Uint8ClampedArray | Uint16Array, w: number, h: number, space: SourceSpace, channels = 3): Maps => {
  const n = w * h, max = px instanceof Uint16Array ? 65535 : 255, edge = Math.max(w, h);
  const L = new Float32Array(n), dark = new Float32Array(n), ratio = new Float32Array(n), lin = new Float32Array(n * 3);
  const lut = new Float32Array(max + 1);
  for (let i = 0; i <= max; i++) lut[i] = evalTrc(space.trc, i / max);
  for (let i = 0; i < n; i++) {
    const c = apply(space.toWorking, [lut[px[i * channels]], lut[px[i * channels + 1]], lut[px[i * channels + 2]]]);
    lin[i * 3] = c[0]; lin[i * 3 + 1] = c[1]; lin[i * 3 + 2] = c[2];
    L[i] = enc(c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2]);
    dark[i] = enc(Math.min(c[0], c[1], c[2]));
  }
  const r = (f: number) => Math.max(1, Math.round(edge * f));
  const [a1, b1] = guided(L, L, w, h, r(0.02), 0.01);
  const [a2, b2] = guided(L, L, w, h, r(0.004), 0.002);

  // Dark-channel prior: haze density, refined with the luminance as guide.
  const dc = minFilter(dark, w, h, r(0.008));
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[Math.min(255, dc[i] * 255 | 0)]++;
  let cut = 255, seen = 0;
  while (cut > 0 && (seen += hist[cut]) < n * 0.002) cut--;
  const A: [number, number, number] = [0, 0, 0];
  let cnt = 0;
  for (let i = 0; i < n; i++) if (dc[i] * 255 >= cut) { A[0] += lin[i * 3]; A[1] += lin[i * 3 + 1]; A[2] += lin[i * 3 + 2]; cnt++; }
  for (let k = 0; k < 3; k++) A[k] = Math.max(A[k] / Math.max(cnt, 1), 0.05);
  // Share of airlight in linear light, the same domain in which it is later subtracted.
  for (let i = 0; i < n; i++) ratio[i] = Math.min(1, lin[i * 3] / A[0], lin[i * 3 + 1] / A[1], lin[i * 3 + 2] / A[2]);
  const T = minFilter(ratio, w, h, r(0.008));
  const [a3, b3] = guided(L, T, w, h, r(0.03), 0.004);

  const base = new Float32Array(n * 4), haze = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    base[i * 4] = a1[i]; base[i * 4 + 1] = b1[i]; base[i * 4 + 2] = a2[i]; base[i * 4 + 3] = b2[i];
    haze[i * 4] = a3[i]; haze[i * 4 + 1] = b3[i];
  }
  return { w, h, base, haze, airlight: A };
};
