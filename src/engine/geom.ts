/** Geometry shared by the preview shader, the crop tool and the exporter. */
import { NO_TRANSFORM, same, type Crop, type Transform } from './params.ts';

export type Affine = [number, number, number, number, number, number]; // x' = a x + b y + c ; y' = d x + e y + f
/** The same with a third row: divide both by g x + h y + i. */
export type Mat = [number, number, number, number, number, number, number, number, number];
export const project = (m: Mat, x: number, y: number): [number, number] => { const q = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / q, (m[3] * x + m[4] * y + m[5]) / q]; };
const times = (a: Mat, b: Mat): Mat => Array.from({ length: 9 }, (_, i) => { const r = Math.floor(i / 3) * 3, c = i % 3; return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]; }) as Mat;
export const invert = (m: Mat): Mat => {
  const [a, b, c, d, e, f, g, h, i] = m, o = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d], k = 1 / (a * o[0] + b * o[3] + c * o[6]);
  return o.map((x) => x * k) as Mat;
};
const KEYSTONE = 0.7;
/** Corrected frame -> photograph as it was taken, both in oriented pixels. */
const frameToPhoto = (W: number, H: number, t: Transform): Mat => {
  const s = t[3] / 100, r = 2 ** (t[2] / 200), ax = 1 / (s * r * W), ay = r / (s * H), v = (KEYSTONE * t[0]) / 100, h = (KEYSTONE * t[1]) / 100;
  const x: number[] = [ax, 0, -(0.5 + t[4] / 100) * W * ax], y = [0, ay, -(0.5 + t[5] / 100) * H * ay], w = [h * x[0], v * y[1], 1 + h * x[2] + v * y[2]];
  return [...x.map((q, i) => W * (q + w[i] / 2)), ...y.map((q, i) => H * (q + w[i] / 2)), ...w] as Mat;
};
/** Corners of the photograph on the corrected frame, clockwise from the top left. */
export const outline = (W: number, H: number, c: Crop): [number, number][] => { const p: [number, number][] = [[0, 0], [W, 0], [W, H], [0, H]]; if (!c.tf) return p; const m = invert(frameToPhoto(W, H, c.tf)); return p.map(([x, y]) => project(m, x, y)); };

export const orientedSize = (w: number, h: number, c: Crop): [number, number] => (c.rot & 1 ? [h, w] : [w, h]);
/** Pixel size of the crop at source resolution. */
export const cropSize = (w: number, h: number, c: Crop): [number, number] => {
  const [W, H] = orientedSize(w, h, c);
  return [Math.max(1, Math.round(c.w * W)), Math.max(1, Math.round(c.h * H))];
};
/** Oriented pixel -> source pixel (continuous coordinates, pixel edges at integers). */
const orientedToSource = (x: number, y: number, w: number, h: number, c: Crop): [number, number] => {
  const [W, H] = orientedSize(w, h, c);
  if (c.flipH) x = W - x;
  if (c.flipV) y = H - y;
  return c.rot === 0 ? [x, y] : c.rot === 1 ? [y, h - x] : c.rot === 2 ? [w - x, h - y] : [w - y, x];
};
/** Crop uv (0..1) -> source pixels. */
export const cropToSource = (w: number, h: number, c: Crop): Mat => {
  const [W, H] = orientedSize(w, h, c);
  // Snap an unrotated crop to whole pixels so that it is a lossless copy.
  const [pw, ph] = cropSize(w, h, c);
  const free = c.angle || c.tf, x0 = free ? c.cx * W - pw / 2 : Math.round(Math.min(Math.max(c.cx * W - pw / 2, 0), W - pw));
  const y0 = free ? c.cy * H - ph / 2 : Math.round(Math.min(Math.max(c.cy * H - ph / 2, 0), H - ph));
  const cx = x0 + pw / 2, cy = y0 + ph / 2;
  const t = (c.angle * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
  if (c.tf) {
    const o = orientedToSource(0, 0, w, h, c), a = orientedToSource(1, 0, w, h, c), b = orientedToSource(0, 1, w, h, c);
    const place: Mat = [cs * pw, -sn * ph, cx - (cs * pw - sn * ph) / 2, sn * pw, cs * ph, cy - (sn * pw + cs * ph) / 2, 0, 0, 1];
    return times([a[0] - o[0], b[0] - o[0], o[0], a[1] - o[1], b[1] - o[1], o[1], 0, 0, 1], times(frameToPhoto(W, H, c.tf), place));
  }
  const p = (u: number, v: number) => {
    const dx = (u - 0.5) * pw, dy = (v - 0.5) * ph;
    return orientedToSource(cx + dx * cs - dy * sn, cy + dx * sn + dy * cs, w, h, c);
  };
  const o = p(0, 0), a = p(1, 0), b = p(0, 1);
  return [a[0] - o[0], b[0] - o[0], o[0], a[1] - o[1], b[1] - o[1], o[1], 0, 0, 1];
};
/** A photograph stays a convex shape under perspective, so the four corners of the frame decide. */
const inPhoto = (W: number, H: number, c: Crop, m: Mat, s: number): boolean => {
  const t = (c.angle * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t), hw = (c.w * W * s) / 2, hh = (c.h * H * s) / 2, e = 1e-4 * Math.max(W, H);
  for (const [a, b] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) { const x = c.cx * W + a * cs - b * sn, y = c.cy * H + a * sn + b * cs; if (m[6] * x + m[7] * y + m[8] < 0.02) return false; const [X, Y] = project(m, x, y); if (X < -e || Y < -e || X > W + e || Y > H + e) return false; }
  return true;
};
const fitTransformed = (W: number, H: number, c: Crop, m = frameToPhoto(W, H, c.tf!)): number => { if (inPhoto(W, H, c, m, 1)) return 1; if (!inPhoto(W, H, c, m, 0)) return 0; let lo = 0, hi = 1; for (let i = 0; i < 18; i++) { const q = (lo + hi) / 2; if (inPhoto(W, H, c, m, q)) lo = q; else hi = q; } return lo; };
/** Largest frame of a shape without empty corners, as near the middle as it can be. */
export const bestCrop = (W: number, H: number, c: Crop, ratio: number): Crop => {
  const w = Math.min(1, (H * ratio) / W), h = Math.min(1, W / ratio / H), k: Crop = { ...c, w, h, cx: 0.5, cy: 0.5 }; if (!c.tf) { delete k.auto; return constrain(W, H, k); }
  const m = frameToPhoto(W, H, c.tf); let best = { x: 0.5, y: 0.5, s: 0, q: -1 };
  for (let step = 0.1, n = 0; n < 5; n++, step /= 3.5) { const { x, y } = best; for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) { const X = x + i * step, Y = y + j * step, s = fitTransformed(W, H, { ...k, cx: X, cy: Y }, m), q = s - 0.05 * Math.hypot(X - 0.5, Y - 0.5); if (q > best.q) best = { x: X, y: Y, s, q }; } }
  return { ...k, cx: best.x, cy: best.y, w: w * best.s, h: h * best.s, auto: true };
};
/** Change the perspective. A frame the photographer chose is only made smaller when it has to be. */
export const transformCrop = (W: number, H: number, c: Crop, tf: Transform): Crop => {
  const whole = c.auto || (c.w === 1 && c.h === 1 && !c.angle), n: Crop = { ...c, tf }; if (same(tf, NO_TRANSFORM)) delete n.tf;
  if (whole) { const a = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(c.ratio); return bestCrop(W, H, n, a ? +a[1] / +a[2] : W / H); }
  return constrain(W, H, n);
};
/** Largest scale (<= 1) at which the rotated crop fits inside the image around its centre. */
export const fitScale = (W: number, H: number, c: Crop): number => {
  if (c.tf) return fitTransformed(W, H, c);
  const t = (c.angle * Math.PI) / 180, cs = Math.abs(Math.cos(t)), sn = Math.abs(Math.sin(t));
  const hw = (c.w * W) / 2, hh = (c.h * H) / 2;
  const ex = hw * cs + hh * sn, ey = hw * sn + hh * cs;
  const ax = Math.min(c.cx, 1 - c.cx) * W, ay = Math.min(c.cy, 1 - c.cy) * H;
  return Math.min(1, ax / ex, ay / ey);
};
/** Shrink a crop, if needed, so that no empty corner shows. */
export const constrain = (W: number, H: number, c: Crop): Crop => {
  const s = fitScale(W, H, c); if (s < 0.05 && c.tf) { const b = bestCrop(W, H, c, (c.w * W) / (c.h * H)); delete b.auto; return b; }
  return s < 1 ? { ...c, w: c.w * s, h: c.h * s } : c;
};

const fits = (W: number, H: number, c: Crop) => fitScale(W, H, c) >= 1 - 1e-9;
/** Furthest point of 0..1 at which the crop still lies on the photograph. */
const furthest = (W: number, H: number, at: (q: number) => Crop): number => {
  if (fits(W, H, at(1))) return 1;
  let lo = 0, hi = 1; for (let i = 0; i < 16; i++) { const q = (lo + hi) / 2; if (fits(W, H, at(q))) lo = q; else hi = q; }
  return lo;
};
const shift = (c: Crop, W: number, H: number, x: number, y: number): Crop => { const t = (c.angle * Math.PI) / 180; return { ...c, cx: c.cx + (Math.cos(t) * x - Math.sin(t) * y) / W, cy: c.cy + (Math.sin(t) * x + Math.cos(t) * y) / H }; };
/** Move by pixels along the axes of the frame. At an edge it slides along instead of stopping. */
export const moveCrop = (c: Crop, W: number, H: number, x: number, y: number): Crop => {
  if (fits(W, H, shift(c, W, H, x, y))) return shift(c, W, H, x, y);
  for (const [a, b] of [[x, 0], [0, y], [x, 0]]) { const from = c; c = shift(from, W, H, a * furthest(W, H, (q) => shift(from, W, H, a * q, b * q)), b * furthest(W, H, (q) => shift(from, W, H, a * q, b * q))); if (a) x = 0; else y = 0; }
  return c;
};
/** Drag a handle ("n", "se"...) by pixels. The opposite side stays where it was. */
export const resizeCrop = (c: Crop, W: number, H: number, k: string, mx: number, my: number, ratio: number | null): Crop => {
  const w0 = c.w * W, h0 = c.h * H, min = 24;
  let w = Math.max(min, w0 + (k.includes('e') ? mx : k.includes('w') ? -mx : 0)), h = Math.max(min, h0 + (k.includes('s') ? my : k.includes('n') ? -my : 0));
  if (ratio) { if (k === 'n' || k === 's') w = h * ratio; else if (k === 'w' || k === 'e') h = w / ratio; else if (w / h > ratio) h = w / ratio; else w = h * ratio; }
  const to = (a: number, b: number): Crop => shift({ ...c, w: a / W, h: b / H }, W, H, k.includes('w') ? (w0 - a) / 2 : k.includes('e') ? (a - w0) / 2 : 0, k.includes('n') ? (h0 - b) / 2 : k.includes('s') ? (b - h0) / 2 : 0);
  if (ratio) { const q = furthest(W, H, (t) => to(w0 + (w - w0) * t, h0 + (h - h0) * t)); return to(w0 + (w - w0) * q, h0 + (h - h0) * q); }
  // free: each side goes as far as it can by itself
  const a = w0 + (w - w0) * furthest(W, H, (t) => to(w0 + (w - w0) * t, h0)), b = h0 + (h - h0) * furthest(W, H, (t) => to(a, h0 + (h - h0) * t)); return to(a, b);
};

export const isIdentityGeometry = (c: Crop): boolean =>
  !c.tf && !c.angle && !c.rot && !c.flipH && !c.flipV && c.w === 1 && c.h === 1;

/** Render the crop at 1:1 from a 16-bit RGB buffer. Whole-pixel copy unless straightened (Catmull-Rom). */
export const resample = (src: Uint16Array, w: number, h: number, crop: Crop): { data: Uint16Array; w: number; h: number } => {
  if (isIdentityGeometry(crop)) return { data: src, w, h };
  const [ow, oh] = cropSize(w, h, crop), out = new Uint16Array(ow * oh * 3);
  const m = cropToSource(w, h, crop);
  const ax = m[0] / ow, bx = m[1] / oh, ay = m[3] / ow, by = m[4] / oh;
  const wx = new Float64Array(4), wy = new Float64Array(4);
  const cubic = (t: number, o: Float64Array) => {
    const t2 = t * t, t3 = t2 * t;
    o[0] = -0.5 * t3 + t2 - 0.5 * t; o[1] = 1.5 * t3 - 2.5 * t2 + 1; o[2] = -1.5 * t3 + 2 * t2 + 0.5 * t; o[3] = 0.5 * t3 - 0.5 * t2;
  };
  let k = 0; const tf = !!crop.tf, aw = m[6] / ow, bw = m[7] / oh;
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    let sx = m[2] + ax * (x + 0.5) + bx * (y + 0.5) - 0.5, sy = m[5] + ay * (x + 0.5) + by * (y + 0.5) - 0.5;
    if (tf) { const q = m[8] + aw * (x + 0.5) + bw * (y + 0.5); sx = (sx + 0.5) / q - 0.5; sy = (sy + 0.5) / q - 0.5; if (q <= 0 || sx < -1 || sy < -1 || sx > w || sy > h) { k += 3; continue; } }
    if (!crop.angle && !tf) {
      const i = (Math.min(h - 1, Math.max(0, Math.round(sy))) * w + Math.min(w - 1, Math.max(0, Math.round(sx)))) * 3;
      out[k++] = src[i]; out[k++] = src[i + 1]; out[k++] = src[i + 2];
      continue;
    }
    const xi = Math.floor(sx), yi = Math.floor(sy);
    cubic(sx - xi, wx); cubic(sy - yi, wy);
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < 4; j++) {
      const yy = Math.min(h - 1, Math.max(0, yi - 1 + j)) * w;
      for (let i = 0; i < 4; i++) {
        const o = (yy + Math.min(w - 1, Math.max(0, xi - 1 + i))) * 3, q = wx[i] * wy[j];
        r += src[o] * q; g += src[o + 1] * q; b += src[o + 2] * q;
      }
    }
    out[k++] = Math.min(65535, Math.max(0, r + 0.5)); out[k++] = Math.min(65535, Math.max(0, g + 0.5)); out[k++] = Math.min(65535, Math.max(0, b + 0.5));
  }
  return { data: out, w: ow, h: oh };
};
