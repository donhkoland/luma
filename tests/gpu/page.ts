import { compile, needsMaps } from '../../src/engine/compile.ts';
import { SRGB_SOURCE } from '../../src/engine/color.ts';
import { develop, to8bit } from '../../src/engine/cpu.ts';
import { GpuEngine, fitView } from '../../src/engine/gpu.ts';
import { newMask, type Mask } from '../../src/engine/mask.ts';
import { buildMaps } from '../../src/engine/maps.ts';
import { DEFAULT_CROP, type Params } from '../../src/engine/params.ts';
import { cropSize, resample, transformCrop } from '../../src/engine/geom.ts';
import type { Lut3D } from '../../src/engine/lut.ts';
import { edit, testImage } from '../helpers.ts';

const w = 480, h = 320, src = testImage(w, h), wide = Uint16Array.from(src, (v) => v * 257);
// A warped picture is interpolated in linear light on screen and as written in the file. Without hard detail both have to agree.
const soft = new Uint8Array(src.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) soft[(y * w + x) * 3 + k] = Math.round(127 + 110 * Math.sin(x / (23 + k * 9) + k) * Math.cos(y / (31 - k * 5)));
const maps = buildMaps(src, w, h, SRGB_SOURCE);
const lut = (space: Lut3D['space']): Lut3D => { const n = 17, d = new Float32Array(n ** 3 * 3); let k = 0; for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) { d[k++] = (r / 16) ** 1.2; d[k++] = (g / 16) * 0.9 + 0.05; d[k++] = (b / 16) ** 0.8 * 0.9; } return { size: n, data: d, space }; };
const z = (n: number, o: Record<number, number>) => Array.from({ length: n }, (_, i) => o[i] ?? 0);
const mask = (kind: Mask['kind'], o: Partial<Mask>, adj: Partial<Params>): Mask => ({ ...newMask(kind, '', w / h), ...o, adj });
const cases: Record<string, [Partial<Params>, Lut3D?]> = {
  neutral: [{}], light: [{ exposure: 0.4, contrast: 30, whites: 20, blacks: -20, gamma: 1.1 }], local: [{ highlights: -60, shadows: 60, clarity: 40, texture: 40 }],
  dehaze: [{ dehaze: 50 }], fog: [{ dehaze: -50 }], wb: [{ temp: 40, tint: -20 }], calib: [{ calib: [40, 20, -30, 10, 20, -20, 30] }],
  hsl: [{ hslH: z(8, { 0: 40, 5: -50 }), hslS: z(8, { 2: 50, 4: -60 }), hslL: z(8, { 3: 40, 6: -30 }) }], vibrance: [{ saturation: 20, vibrance: 40 }], mono: [{ mono: 1, bwMix: z(8, { 0: 40, 5: -50 }) }],
  curves: [{ curveRGB: [[0, 0.06], [0.5, 0.55], [1, 0.96]], curveB: [[0, 0.1], [1, 0.9]], levels: [8, 245, 5, 250], parametric: [20, -20, 10, 30, 25, 50, 75] }], balance: [{ balance: z(9, { 0: 30, 4: -20, 8: 40 }) }],
  grade: [{ grade: [220, 40, 10, 120, 10, 0, 40, 30, -10, 300, 5, 0, 60, 20] }], cube: [{ lut: { id: 'x', name: '', amount: 80 } }, lut('srgb')], profile: [{ lut: { id: 'y', name: '', amount: 100 } }, lut('work')],
  sharpen: [{ sharpen: [90, 1.4, 40, 40] }], noise: [{ noise: [60, 50, 60] }], vignette: [{ vignette: [-60, 40, 50, 60] }], grain: [{ grain: [60, 60, 40] }], geometry: [{ crop: { ...DEFAULT_CROP, rot: 1, flipH: true, cx: 0.45, cy: 0.5, w: 0.7, h: 0.8 } }],
  perspective: [{ exposure: 0.2, vignette: [-50, 40, 30, 50], crop: transformCrop(w, h, { ...DEFAULT_CROP, angle: 3 }, [-60, 25, 10, 100, 0, 5]) }], perspectiveTurned: [{ crop: transformCrop(h, w, { ...DEFAULT_CROP, rot: 1, flipV: true }, [40, 0, 0, 100, 0, 0]) }],
  maskColor: [{ masks: [mask('color', { refs: [[0.62, 0.02, 0.05], [0.7, -0.08, 0.06]], range: 50 }, { exposure: -0.8, saturation: 40, temp: 20 })] }],
  maskLuma: [{ contrast: 15, masks: [mask('luma', { lo: 55, hi: 100 }, { exposure: -1, highlights: -50, dehaze: 30, curveRGB: [[0, 0.05], [0.5, 0.45], [1, 0.9]] })] }],
  maskPen: [{ exposure: 0.2, masks: [mask('pen', { strokes: [{ op: 'add', fill: false, r: 0.12, soft: 0.6, p: [0.2, 0.2, 0.6, 0.5, 0.9, 0.3] }, { op: 'sub', fill: false, r: 0.05, soft: 0.3, p: [0.3, 0.1, 0.5, 0.9] }, { op: 'add', fill: true, r: 0.05, soft: 0.4, p: [0.1, 0.6, 0.4, 0.65, 0.3, 0.95] }] }, { clarity: 50, tint: 30, hslS: z(8, { 2: 60 }) })] }],
  masksAll: [{ temp: 10, shadows: 20, sharpen: [50, 1, 25, 20], lut: { id: 'x', name: '', amount: 50 }, masks: [mask('luma', { lo: 0, hi: 40, invert: true, amount: 70 }, { whites: 40, levels: [10, 240, 0, 255] }), mask('pen', { invert: true, strokes: [{ op: 'add', fill: false, r: 0.2, soft: 1, p: [0.5, 0.5] }] }, { exposure: -1.5 }), mask('color', { refs: [[0.5, 0.1, -0.1]], strokes: [{ op: 'sub', fill: false, r: 0.1, soft: 0.5, p: [0.7, 0.4] }] }, { mono: 1, grade: [40, 60, 10, 0, 0, 0, 200, 30, 0, 0, 0, 0, 50, 0] })] }, lut('srgb')],
  everything: [{ exposure: 0.2, contrast: 20, shadows: 30, highlights: -40, clarity: 20, dehaze: 15, temp: 10, hslS: z(8, { 2: -20 }), vibrance: 20, curveRGB: [[0, 0.05], [1, 0.98]], grade: [220, 20, 0, 0, 0, 0, 40, 15, 0, 0, 0, 0, 50, 0], sharpen: [50, 1, 25, 20], vignette: [-30, 50, 0, 50], lut: { id: 'x', name: '', amount: 50 } }, lut('srgb')],
};
(window as any).run = async () => {
  const gpu = new GpuEngine(), out: object[] = [];
  gpu.upload({ key: '8', data: src, w, h, fullW: w, fullH: h, space: SRGB_SOURCE });
  gpu.upload({ key: 'soft', data: soft, w, h, fullW: w, fullH: h, space: SRGB_SOURCE });
  gpu.upload({ key: '16', data: wide, w, h, fullW: w, fullH: h, space: SRGB_SOURCE });
  for (const [name, [p, l]] of Object.entries(cases)) for (const key of ['8', '16']) {
    const e = edit(p), c = compile(e, l ?? null), m = needsMaps(e) ? maps : null;
    const full = develop(e.crop.tf ? soft : key === '8' ? src : wide, w, h, SRGB_SOURCE, c, m, { out: 'srgb', crop: e.crop }), g = resample(full, w, h, e.crop), cpu = to8bit(g.data, false);
    const [ow, oh] = cropSize(w, h, e.crop);
    gpu.render(e.crop.tf ? 'soft' : key, c, e.crop, m, { outW: ow, outH: oh, toUv: fitView(ow, oh), out: 'srgb' });
    const px = gpu.read(); let max = 0, sum = 0, over = 0;
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) for (let k = 0; k < 3; k++) { const d = Math.abs(px[((oh - 1 - y) * ow + x) * 4 + k] - cpu[(y * ow + x) * 3 + k]); max = Math.max(max, d); sum += d; if (d > 2) over++; }
    out.push({ name: `${name}/${key}`, mean: +(sum / (ow * oh * 3)).toFixed(3), max, over: +(over / (ow * oh * 3) * 100).toFixed(3) });
  }
  // exporter: 16-bit strips against the processor, in levels of 65535; odd width and thin strips expose packing and seams
  const files: object[] = [];
  for (const [name, [p, l]] of Object.entries(cases)) for (const W of [w, w - 3]) for (const out16 of name === 'everything' ? ['srgb', 'adobe', 'p3', 'prophoto'] as const : ['srgb'] as const) {
    const e = edit(p), c = compile(e, l ?? null), m = needsMaps(e) ? maps : null, s = W === w ? wide : wide.filter((_, i) => Math.floor(i / 3) % w < W);
    const cpu = develop(s, W, h, SRGB_SOURCE, c, m, { out: out16, crop: e.crop }), got = new Uint16Array(W * h * 3);
    await gpu.developFull({ w: W, h, space: SRGB_SOURCE, wide: true }, c, m, { out: out16, crop: e.crop }, (put) => { for (let y = 0; y < h; y += 100) { const n = Math.min(100, h - y); put(y, n, s.subarray(y * W * 3, (y + n) * W * 3)); } }, (y, _n, d) => got.set(d, y * W * 3), 37);
    let max = 0, sum = 0, over = 0; for (let i = 0; i < got.length; i++) { const d = Math.abs(got[i] - cpu[i]); max = Math.max(max, d); sum += d; if (d > 128) over++; }
    files.push({ name: `${name}/${W}/${out16}`, mean: +(sum / got.length).toFixed(2), max, over: +(over / got.length * 100).toFixed(3) });
  }
  // slider latency on a 24 MP photograph
  const W = 6000, H = 4000, big = new Uint8Array(W * H * 3); for (let i = 0; i < big.length; i++) big[i] = src[i % src.length];
  const t0 = performance.now(); gpu.upload({ key: 'big', data: big, w: W, h: H, fullW: W, fullH: H, space: SRGB_SOURCE });
  const frame = (x: number) => { gpu.render('big', compile(edit({ exposure: x, contrast: 20, vibrance: 10 })), DEFAULT_CROP, null, { outW: 1600, outH: 1067, toUv: fitView(1600, 1067) }); gpu.gl.readPixels(0, 0, 1, 1, gpu.gl.RGBA, gpu.gl.UNSIGNED_BYTE, new Uint8Array(4)); };
  frame(0); const first = performance.now() - t0, t1 = performance.now(); for (let i = 1; i <= 20; i++) frame(i / 40);
  const ms = ((performance.now() - t1) / 20), local = [mask('color', { refs: [[0.62, 0.02, 0.05]] }, { saturation: 20 }), mask('luma', {}, { exposure: -1 }), mask('pen', { strokes: [{ op: 'add', fill: false, r: 0.1, soft: 0.5, p: [0.2, 0.2, 0.8, 0.8] }] }, { temp: 20 })];
  const fm = (x: number) => { gpu.render('big', compile(edit({ exposure: 0.1, masks: [local[0], { ...local[1], adj: { exposure: x } }, local[2]] })), DEFAULT_CROP, null, { outW: 1600, outH: 1067, toUv: fitView(1600, 1067), mask: 1 }); gpu.gl.readPixels(0, 0, 1, 1, gpu.gl.RGBA, gpu.gl.UNSIGNED_BYTE, new Uint8Array(4)); };
  const t2 = performance.now(); fm(0.01); const firstMask = Math.round(performance.now() - t2), t3 = performance.now(); for (let i = 1; i <= 20; i++) fm(-i / 40); const masked = +((performance.now() - t3) / 20).toFixed(1);
  return { firstMask, masked, renderer: gpu.renderer, error: gpu.gl.getError(), results: out, files, first24MP: Math.round(first), slider24MP: +ms.toFixed(1) };
};
