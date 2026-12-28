import type { Curve } from './params.ts';

const cache = new WeakMap<Curve, number[]>();
/** Fritsch–Carlson tangents: passes through every node and never overshoots between them. */
const tangents = (c: Curve): number[] => {
  let m = cache.get(c);
  if (m) return m;
  const n = c.length, d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((c[i + 1][1] - c[i][1]) / Math.max(c[i + 1][0] - c[i][0], 1e-6));
  m = c.map((_, i) => i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  cache.set(c, m);
  return m;
};
/** Evaluate a point curve; constant beyond the end nodes. */
export const evalCurve = (c: Curve, x: number): number => {
  const n = c.length;
  if (x <= c[0][0]) return c[0][1];
  if (x >= c[n - 1][0]) return c[n - 1][1];
  const m = tangents(c);
  let i = 0;
  while (x > c[i + 1][0]) i++;
  const h = c[i + 1][0] - c[i][0], t = (x - c[i][0]) / h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * c[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (3 * t2 - 2 * t3) * c[i + 1][1] + (t3 - t2) * h * m[i + 1];
};
export const isLinear = (c: Curve): boolean =>
  c[0][0] === 0 && c[c.length - 1][0] === 1 && c.every(([x, y]) => Math.abs(x - y) < 1e-6);

/** Region sliders rendered as an ordinary monotone curve. */
export const parametricCurve = (p: number[]): Curve => {
  const [hi, li, da, sh] = p.map((v) => v / 100);
  const s = [p[4] / 100, p[5] / 100, p[6] / 100];
  const c = [s[0] / 2, (s[0] + s[1]) / 2, (s[1] + s[2]) / 2, (s[2] + 1) / 2];
  const pts: Curve = [[0, 0], [c[0], c[0] + sh * c[0] * 0.8], [c[1], c[1] + da * 0.14], [c[2], c[2] + li * 0.14], [c[3], c[3] + hi * (1 - c[3]) * 0.8], [1, 1]];
  for (let i = 1; i < pts.length; i++) pts[i][1] = Math.min(1, Math.max(pts[i - 1][1], pts[i][1]));
  return pts;
};
