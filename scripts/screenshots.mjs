// Takes the README screenshots from the real application, with a folder of your photos or with drawn landscapes.
// The folder is copied first. Anything visible in it ends up in a public image.
//   npm run build && node scripts/screenshots.mjs [folder]
import sharp from 'sharp';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launch, sleep } from '../tests/e2e/cdp.mjs';

const own = process.argv[2], T = mkdtempSync(join(tmpdir(), 'luma-shots-')), dir = join(T, 'Lake series'), root = join(T, 'root'), pack = join(root, 'presets', 'Field Notes'), out = resolve('docs/images'), W = 2100, H = 1400;
const SKY = [['#6d8fb0', '#dfe5e4', '#4a6172'], ['#33456b', '#f0b08a', '#3b4560'], ['#93aab4', '#e9e6dc', '#566b62'], ['#25324f', '#d98d76', '#2f3b55'], ['#7fa3bd', '#f3ead6', '#5a7466'], ['#58708c', '#e8cdb8', '#46566b']];
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
const landscape = (seed) => {
  let r = seed * 7919 + 13; const rnd = () => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, [top, low, land] = SKY[seed % SKY.length], water = H * 0.72;
  const ridge = (base, amp) => { let p = Array.from({ length: 5 }, () => base - rnd() * amp); for (let k = 0, a = amp * 0.45; k < 7; k++, a *= 0.52) p = p.flatMap((v, i) => (i < p.length - 1 ? [v, (v + p[i + 1]) / 2 + (rnd() - 0.5) * a] : [v])); return `M0 ${water}` + p.map((v, i) => `L${((i / (p.length - 1)) * W).toFixed(1)} ${Math.min(v, water).toFixed(1)}`).join('') + `L${W} ${water}Z`; };
  const hills = [0, 1, 2, 3].map((i) => `<path d="${ridge(H * (0.44 + i * 0.075), H * (0.24 - i * 0.045))}" fill="${mix(low, mix(land, '#101a18', i * 0.24), 0.35 + i * 0.2)}"/>`).join(''), sun = W * (0.2 + rnd() * 0.6);
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="${top}"/><stop offset=".62" stop-color="${low}"/></linearGradient><radialGradient id="g"><stop stop-color="#fff6df" stop-opacity=".85"/><stop offset="1" stop-color="#fff6df" stop-opacity="0"/></radialGradient><linearGradient id="w" x2="0" y2="1"><stop stop-color="${mix(low, land, 0.25)}"/><stop offset="1" stop-color="${mix(top, '#0c1418', 0.6)}"/></linearGradient><filter id="n" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency=".003 .07" numOctaves="3" seed="${seed}"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .9 0 0 0 -.33"/></filter></defs><rect width="100%" height="100%" fill="url(#s)"/><circle cx="${sun}" cy="${H * 0.36}" r="${H * 0.42}" fill="url(#g)"/>${hills}<rect y="${water}" width="100%" height="${H - water}" fill="url(#w)"/><rect y="${water}" width="100%" height="${H - water}" filter="url(#n)" opacity=".5"/></svg>`));
};
const cube = (f) => { const n = 17, l = [`LUT_3D_SIZE ${n}`]; for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) l.push(f(r / (n - 1), g / (n - 1), b / (n - 1)).map((v) => Math.min(1, Math.max(0, v)).toFixed(5)).join(' ')); return l.join('\n'); };
const gray = (r, g, b) => r * 0.3 + g * 0.59 + b * 0.11, looks = {
  'Warm film': (r, g, b) => [r ** 0.86, g ** 0.97, b * 0.84 + 0.04], 'Cold cinematic': (r, g, b) => [r * 0.88, g ** 0.98, b ** 0.84 * 0.95 + 0.05], 'Soft portrait': (r, g, b) => [r * 0.88 + 0.1, g * 0.86 + 0.09, b * 0.84 + 0.1],
  'Black & white': (r, g, b) => Array(3).fill(gray(r, g, b) ** 1.15), 'Faded film': (r, g, b) => [r * 0.8 + 0.13, g * 0.8 + 0.12, b * 0.72 + 0.17], 'Deep landscape': (r, g, b) => { const y = gray(r, g, b); return [r, g, b].map((v) => Math.max(0, y + (v - y) * 1.4) ** 1.18); } };
try {
  mkdirSync(dir, { recursive: true }); mkdirSync(pack, { recursive: true }); mkdirSync(out, { recursive: true });
  if (own) cpSync(resolve(own), dir, { recursive: true });
  else await Promise.all(Array.from({ length: 18 }, (_, i) => landscape(i + 1).jpeg({ quality: 93 }).toFile(join(dir, `LAKE_${String(i + 1).padStart(4, '0')}.jpg`))));
  for (const [n, f] of Object.entries(looks)) writeFileSync(join(pack, `${n}.cube`), cube(f));
  const l = await launch({ data: join(T, 'data'), folder: dir, env: { LUMA_ROOT: root }, plain: true, size: [1600, 1000] });
  const save = async (n) => { const f = await l.shot(join(T, `${n}.png`)); await sharp(f).png({ palette: true, quality: 95, effort: 10 }).toFile(join(out, `${n}.png`)); };
  try {
    await l.until(`!window.__luma.get().scan&&window.__luma.get().report&&window.__luma.get().active!==null&&window.__luma.get().presets.length>=6`); await sleep(4000);
    await l.press('.slot .card', undefined); await sleep(2500); await save('develop');
    await l.key('G'); await sleep(2500); await save('grid'); if (l.errors.length) throw new Error(l.errors.join('\n'));
  } finally { await l.close(); }
} finally { rmSync(T, { recursive: true, force: true }); }
