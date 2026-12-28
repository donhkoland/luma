// Six made-up looks for the README screenshots.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const cube = (f) => { const n = 17, l = [`LUT_3D_SIZE ${n}`]; for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) l.push(f(r / (n - 1), g / (n - 1), b / (n - 1)).map((v) => Math.min(1, Math.max(0, v)).toFixed(5)).join(' ')); return l.join('\n'); };
const gray = (r, g, b) => r * 0.3 + g * 0.59 + b * 0.11, looks = {
  'Warm film': (r, g, b) => [r ** 0.86, g ** 0.97, b * 0.84 + 0.04], 'Cold cinematic': (r, g, b) => [r * 0.88, g ** 0.98, b ** 0.84 * 0.95 + 0.05], 'Soft portrait': (r, g, b) => [r * 0.88 + 0.1, g * 0.86 + 0.09, b * 0.84 + 0.1],
  'Black & white': (r, g, b) => Array(3).fill(gray(r, g, b) ** 1.15), 'Faded film': (r, g, b) => [r * 0.8 + 0.13, g * 0.8 + 0.12, b * 0.72 + 0.17], 'Deep landscape': (r, g, b) => { const y = gray(r, g, b); return [r, g, b].map((v) => Math.max(0, y + (v - y) * 1.4) ** 1.18); } };
export const writeLooks = (dir) => { mkdirSync(dir, { recursive: true }); for (const [n, f] of Object.entries(looks)) writeFileSync(join(dir, `${n}.cube`), cube(f)); };
