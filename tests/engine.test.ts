import test from 'node:test';
import { combine, newMask, paintOf, type Mask } from '../src/engine/mask.ts';
import { needsMaps } from '../src/engine/compile.ts';
import { lookColor, stem } from '../src/presets/hue.ts';
import assert from 'node:assert/strict';
import { SPACES, SRGB_SOURCE, apply, dec, enc, evalTrc, invertTrc, sourceFromXyz, whiteBalance, workToOklab } from '../src/engine/color.ts';
import { iccName, makeIcc, parseIcc } from '../src/engine/icc.ts';
import { evalCurve } from '../src/engine/curves.ts';
import { resample, bestCrop, cropSize, cropToSource, constrain, fitScale, invert, moveCrop, project, resizeCrop, transformCrop } from '../src/engine/geom.ts';
import { DEFAULT_CROP, defaults, DEFAULT_COPY_GROUPS, mix, sanitize, type Curve, isDefault } from '../src/engine/params.ts';
import { compile } from '../src/engine/compile.ts';
import { develop, to8bit, vignetteEv } from '../src/engine/cpu.ts';
import { buildMaps } from '../src/engine/maps.ts';
import { edit, run, run8, testImage } from './helpers.ts';

const cube = (n: number, f: (r: number, g: number, b: number) => number[]) => {
  const data = new Float32Array(n ** 3 * 3); let k = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) for (const v of f(r / (n - 1), g / (n - 1), b / (n - 1))) data[k++] = v;
  return { size: n, data, space: 'srgb' as const };
};
/** Every 8-bit level on neutrals and primaries plus a spread of mixed colours. */
const levels = () => {
  const px: number[] = [];
  for (let i = 0; i < 256; i++) px.push(i, i, i, i, 0, 0, 0, i, 0, 0, 0, i);
  for (let r = 0; r < 256; r += 17) for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 17) px.push(r, g, b);
  return Uint8Array.from(px);
};

test('neutral edit is bit-exact for 8-bit sources in every output space', () => {
  const src = levels();
  for (const id of ['srgb', 'adobe', 'p3'] as const) {
    const s = sourceFromXyz(id, SPACES[id].toXyz, SPACES[id].trc);
    assert.deepEqual(run8(src, src.length / 3, 1, {}, { space: s, out: id }), src, id);
  }
});
test('neutral edit preserves 16-bit data to within 2 levels of 65535', () => {
  const src = Uint16Array.from({ length: 30000 }, (_, i) => (i * 7919) % 65536), out = run(src, 10000, 1);
  let e = 0; for (let i = 0; i < src.length; i++) e = Math.max(e, Math.abs(src[i] - out[i]));
  assert.ok(e <= 2, `error ${e}`);
});
test('known conversion: sRGB red in Adobe RGB is (219, 0, 0)', () => {
  const o = run8(Uint8Array.from([255, 0, 0]), 1, 1, {}, { out: 'adobe' });
  assert.ok(Math.abs(o[0] - 219) <= 1 && o[1] <= 1 && o[2] <= 1, String(o));
});
test('exposure +1 EV doubles linear light', () => {
  const o = run(Uint8Array.from([90, 90, 90]), 1, 1, { exposure: 1 });
  assert.ok(Math.abs(dec(o[0] / 65535) / dec(90 / 255) - 2) < 1e-3);
});
test('greys stay grey through tone, curves, saturation and sharpening', () => {
  const src = Uint8Array.from(Array.from({ length: 256 }, (_, i) => [i, i, i]).flat());
  const o = run(src, 256, 1, { contrast: 40, shadows: 30, highlights: -40, saturation: 60, vibrance: 50, curveRGB: [[0, 0.1], [0.5, 0.6], [1, 0.95]], sharpen: [80, 1, 25, 0] });
  for (let i = 0; i < 256; i++) assert.ok(Math.max(o[i * 3], o[i * 3 + 1], o[i * 3 + 2]) - Math.min(o[i * 3], o[i * 3 + 1], o[i * 3 + 2]) <= 24, `level ${i}: ${o.slice(i * 3, i * 3 + 3)}`);
});
test('tone controls are monotonic: no inversions or banding in a 16-bit ramp', () => {
  const n = 8192, src = Uint16Array.from(Array.from({ length: n }, (_, i) => { const v = Math.round((i / (n - 1)) * 65535); return [v, v, v]; }).flat());
  for (const p of [{ contrast: 100 }, { contrast: -100 }, { whites: -100 }, { blacks: 100 }, { gamma: 2 }, { exposure: -2 }, { levels: [20, 235, 10, 245] }]) {
    const o = run(src, n, 1, p); let flat = 0, worst = 0;
    for (let i = 1; i < n; i++) { const d = o[i * 3] - o[i * 3 - 3]; assert.ok(d >= -1, `${JSON.stringify(p)} inverts at ${i}`); if (d === 0 && o[i * 3] > 0 && o[i * 3] < 65535) flat++; worst = Math.max(worst, i > 400 ? d : 0); }
    assert.ok(worst < 200, `${JSON.stringify(p)} step ${worst}`); void flat;
  }
});
test('point curves pass exactly through their nodes', () => {
  const c: Curve = [[0, 0.05], [0.25, 0.2], [0.5, 0.55], [0.75, 0.8], [1, 0.97]];
  for (const [x, y] of c) assert.ok(Math.abs(evalCurve(c, x) - y) < 1e-12);
  const nodes = [0, 64, 128, 192, 255], curve = nodes.map((v, i) => [v / 255, [10, 50, 140, 210, 250][i] / 255]) as Curve;
  const prophoto = sourceFromXyz('w', SPACES.prophoto.toXyz, SRGB_SOURCE.trc);
  const o = run8(Uint8Array.from(nodes.flatMap((v) => [v, v, v])), 5, 1, { curveRGB: curve }, { space: prophoto });
  assert.deepEqual([0, 3, 6, 9, 12].map((i) => o[i]), [10, 50, 140, 210, 250]);
});
test('3D LUT: identity is transparent, inversion is exact, amount scales', () => {
  const src = levels(), n = src.length / 3, lut = { id: 'x', name: 'x', amount: 100 };
  const id = run8(src, n, 1, { lut }, { lut: cube(17, (r, g, b) => [r, g, b]) });
  let e = 0; for (let i = 0; i < src.length; i++) e = Math.max(e, Math.abs(id[i] - src[i]));
  assert.ok(e <= 1, `identity error ${e}`);
  const inv = run8(src, n, 1, { lut }, { lut: cube(2, (r, g, b) => [1 - r, 1 - g, 1 - b]) });
  e = 0; for (let i = 0; i < src.length; i++) e = Math.max(e, Math.abs(inv[i] - (255 - src[i])));
  assert.ok(e <= 1, `inversion error ${e}`);
  assert.deepEqual(run8(src, n, 1, { lut: { ...lut, amount: 0 } }, { lut: cube(2, (r, g, b) => [1 - r, 1 - g, 1 - b]) }), src);
});
test('monochrome removes all chroma', () => {
  const o = run(levels(), levels().length / 3, 1, { mono: 1, bwMix: [40, -20, 10, 0, -30, 50, 0, 0] });
  for (let i = 0; i < o.length; i += 3) assert.ok(Math.max(o[i], o[i + 1], o[i + 2]) - Math.min(o[i], o[i + 1], o[i + 2]) < 40);
});
test('white balance: positive temp warms, positive tint adds magenta', () => {
  const w = apply(whiteBalance(50, 0), [0.5, 0.5, 0.5]); assert.ok(w[0] > w[2] * 1.05);
  const m = apply(whiteBalance(0, 50), [0.5, 0.5, 0.5]); assert.ok(m[1] < m[0] && m[1] < m[2]);
});
test('HSL touches its own band and leaves the opposite one alone', () => {
  const src = Uint8Array.from([220, 40, 40, 40, 200, 200]), a = run8(src, 2, 1), b = run8(src, 2, 1, { hslS: [-100, 0, 0, 0, 0, 0, 0, 0] });
  assert.ok(b[0] - b[1] < 30, `red kept chroma ${b}`); assert.deepEqual(b.slice(3), a.slice(3));
});
test('every control has a measurable effect', () => {
  const w = 96, h = 72, src = testImage(w, h), ref = run(src, w, h);
  const z = (n: number, i: number, v: number, d = 0) => { const a = new Array(n).fill(d); a[i] = v; return a; };
  const cases: Record<string, object> = {
    exposure: { exposure: 0.3 }, contrast: { contrast: 20 }, highlights: { highlights: -40 }, shadows: { shadows: 40 }, whites: { whites: 20 }, blacks: { blacks: -20 }, gamma: { gamma: 1.2 },
    temp: { temp: 20 }, tint: { tint: 20 }, saturation: { saturation: 20 }, vibrance: { vibrance: 30 }, hslH: { hslH: z(8, 5, 40) }, hslL: { hslL: z(8, 3, 40) }, calib: { calib: z(7, 0, 40) }, shadowTint: { calib: z(7, 6, 50) },
    balance: { balance: z(9, 4, 20) }, grade: { grade: [220, 40, 0, 0, 0, 0, 40, 30, 0, 0, 0, 0, 50, 0] }, parametric: { parametric: [20, 0, 0, 0, 25, 50, 75] }, curveB: { curveB: [[0, 0.1], [1, 1]] }, levels: { levels: [10, 245, 0, 255] },
    texture: { texture: 50 }, clarity: { clarity: 50 }, dehaze: { dehaze: 40 }, dehazeNeg: { dehaze: -40 }, sharpen: { sharpen: [80, 1, 25, 0] }, masking: { sharpen: [80, 1, 25, 80] }, noiseLuma: { noise: [60, 50, 0] }, noiseColor: { noise: [0, 50, 80] }, grain: { grain: [50, 25, 50] }, vignette: { vignette: [-50, 50, 0, 50] },
  };
  for (const [k, p] of Object.entries(cases)) { const o = run(src, w, h, p); let s = 0; for (let i = 0; i < o.length; i++) s += Math.abs(o[i] - ref[i]); assert.ok(s / o.length > 20, `${k} mean change ${s / o.length}`); }
});
test('ICC: written profiles parse back to the same space; TRCs invert', () => {
  for (const id of ['srgb', 'adobe', 'p3', 'prophoto'] as const) {
    const icc = makeIcc(id), s = parseIcc(icc)!; assert.ok(s, id); assert.match(iccName(icc), /LUMA/);
    const ref = sourceFromXyz(id, SPACES[id].toXyz, SPACES[id].trc);
    s.toWorking.forEach((v, i) => assert.ok(Math.abs(v - ref.toWorking[i]) < 2e-4, `${id} ${i}`));
    for (let x = 0; x <= 1; x += 0.05) assert.ok(Math.abs(invertTrc(s.trc, evalTrc(s.trc, x)) - x) < 1e-6);
  }
  assert.equal(parseIcc(new Uint8Array(200)), null);
});
test('Oklab: white is L=1, no chroma', () => { const l = workToOklab([1, 1, 1]); assert.ok(Math.abs(l[0] - 1) < 1e-3 && Math.hypot(l[1], l[2]) < 1e-3); assert.ok(Math.abs(dec(enc(0.18)) - 0.18) < 1e-9); });
test('geometry: rotations and flips are lossless and invertible, straighten never exposes corners', () => {
  const w = 7, h = 5, src = Uint16Array.from({ length: w * h * 3 }, (_, i) => i);
  let cur: ReturnType<typeof resample> = { data: src, w, h };
  for (let i = 0; i < 4; i++) cur = resample(cur.data, cur.w, cur.h, { ...DEFAULT_CROP, rot: 1 });
  assert.deepEqual(cur.data, src);
  const r = resample(src, w, h, { ...DEFAULT_CROP, rot: 1 }); assert.deepEqual([r.w, r.h], [5, 7]);
  assert.equal(r.data[(5 - 1) * 3], src[0]); // clockwise: top-left moves to top-right
  const f = resample(src, w, h, { ...DEFAULT_CROP, flipH: true }); assert.equal(f.data[0], src[(w - 1) * 3]);
  assert.deepEqual(cropSize(6000, 4000, { ...DEFAULT_CROP, w: 0.5, h: 0.5 }), [3000, 2000]);
  const c = constrain(6000, 4000, { ...DEFAULT_CROP, angle: 7 }); assert.ok(c.w < 1 && fitScale(6000, 4000, c) > 0.999);
});
test('edits: sanitize repairs damaged data, preset strength interpolates', () => {
  assert.deepEqual(sanitize(null), defaults());
  const s = sanitize({ exposure: 'x', contrast: 12, hslH: [1, null], crop: { w: -1 }, curveR: 5 }); assert.equal(s.exposure, 0); assert.equal(s.contrast, 12); assert.deepEqual(s.hslH, [1, 0, 0, 0, 0, 0, 0, 0]);
  const b = edit({ contrast: 40, curveRGB: [[0, 0.2], [1, 1]] }), h = mix(defaults(), b, 0.5, evalCurve);
  assert.equal(h.contrast, 20); assert.ok(Math.abs(evalCurve(h.curveRGB, 0) - 0.1) < 1e-9); assert.deepEqual(mix(defaults(), b, 1, evalCurve), b);
});

// ---- behaviour found wrong on real photographs (0.1.0) ----
const scene = () => { // dark wooded slope under a bright overcast sky, with a little texture
  const w = 96, h = 64, px = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const t = ((x * 7 + y * 13) % 11) - 5, c = y < 24 ? [236 + t, 238 + t, 242 + t] : [34 + t, 44 + t, 58 + t]; px.set(c, (y * w + x) * 3); }
  return { w, h, px, maps: buildMaps(px, w, h, SRGB_SOURCE) };
};
const shoot = (p: object) => { const s = scene(), o = to8bit(develop(s.px, s.w, s.h, SRGB_SOURCE, compile({ ...defaults(), ...p }), s.maps, { out: 'srgb', crop: DEFAULT_CROP }), false); const mean = (a: number, b: number) => { let t = 0; for (let i = a * s.w * 3; i < b * s.w * 3; i++) t += o[i]; return t / ((b - a) * s.w * 3); }; return { sky: mean(2, 18), land: mean(34, 60), corner: o[1] }; };
test('dehaze deepens dark areas without turning them black', () => {
  const a = shoot({}), b = shoot({ dehaze: 60 }), c = shoot({ dehaze: 100 });
  assert.ok(b.land < a.land && b.land > a.land * 0.6, `60: ${b.land} from ${a.land}`); assert.ok(c.land > a.land * 0.35, `100: ${c.land}`); assert.ok(b.sky > a.sky - 25, `sky ${b.sky}`);
});
test('raising exposure rolls off to white: detail survives, white stays white, order is kept', () => {
  const ramp = Uint16Array.from(Array.from({ length: 4096 }, (_, i) => Array(3).fill(Math.round((i / 4095) * 65535))).flat());
  for (const exposure of [0.3, 1, 1.5, 2, 3]) { const o = run(ramp, 4096, 1, { exposure }); assert.ok(o[4095 * 3] >= 65500, `white at ${exposure}: ${o[4095 * 3]}`); assert.ok(exposure > 2 || o[3700 * 3] < 65300, `highlights kept at ${exposure}`); for (let i = 1; i < 4096; i++) assert.ok(o[i * 3] >= o[i * 3 - 3] - 1, `inverts at ${i}`); }
});
test('highlights -100 brings back a bright sky and leaves the land alone', () => { const a = shoot({}), b = shoot({ highlights: -100 }); assert.ok(a.sky - b.sky > 12, `${a.sky} -> ${b.sky}`); assert.ok(Math.abs(a.land - b.land) < 3); });
test('a dark vignette holds back on white skies', () => { const v = 2 ** (vignetteEv(1, 1, 1.5, -80, 50, 0, 50)); assert.ok(v < 0.3); assert.ok(shoot({ vignette: [-80, 50, 0, 50] }).corner > 235 * v ** (1 / 2.4) * 1.25); });

test('crop gestures slide along the edge and keep the opposite side', () => {
  const W = 6000, H = 4000, half = { ...DEFAULT_CROP, w: 0.5, h: 0.5 };
  const m = moveCrop(half, W, H, 9000, 400); assert.ok(Math.abs(m.cx - 0.75) < 1e-3 && Math.abs(m.cy - 0.6) < 1e-3, 'stops across, keeps moving along');
  const r = resizeCrop(half, W, H, 'se', 9000, 500, null); assert.ok(Math.abs(r.w - 0.75) < 1e-3 && Math.abs(r.h - 0.625) < 1e-3 && Math.abs(r.cx - r.w / 2 - 0.25) < 1e-6 && Math.abs(r.cy - r.h / 2 - 0.25) < 1e-6);
  const q = resizeCrop(half, W, H, 'nw', 600, 0, 1.5); assert.ok(Math.abs((q.w * W) / (q.h * H) - 1.5) < 1e-6 && Math.abs(q.cx + q.w / 2 - 0.75) < 1e-6);
  const t = { ...constrain(W, H, { ...DEFAULT_CROP, angle: 12 }) }; for (const c of [moveCrop(t, W, H, 5000, -3000), resizeCrop(t, W, H, 'ne', 5000, -5000, null), resizeCrop({ ...t, w: t.w / 2, h: t.h / 2 }, W, H, 'e', 9000, 0, 1.5)]) assert.ok(fitScale(W, H, c) > 1 - 1e-6, 'never leaves the photograph');
});
test('perspective: leaves no empty corner, comes back to nothing, turns with the photograph', () => {
  const W = 6000, H = 4000, inside = (c: any) => [[0, 0], [1, 0], [1, 1], [0, 1]].every(([u, v]) => { const [w, h] = c.rot & 1 ? [H, W] : [W, H], [x, y] = project(cropToSource(w, h, c), u, v); return x > -2.5 && y > -2.5 && x < w + 2.5 && y < h + 2.5; /* rounding to whole pixels */ });
  for (const t of [[-100, 0, 0, 100, 0, 0], [100, 100, 0, 100, 0, 0], [0, -60, 40, 80, 10, -10], [30, 20, -50, 150, -20, 20], [0, 0, 0, 50, 0, 0]] as any[]) {
    const c = transformCrop(W, H, DEFAULT_CROP, t); assert.ok(inside(c), `corners ${t}`); assert.ok(c.w > 0.3 && Math.abs((c.w * W) / (c.h * H) - 1.5) < 1e-6, `size ${t} ${c.w}`); assert.equal(c.auto, true);
    const m = cropToSource(W, H, c), q = project(invert(m), ...project(m, 0.3, 0.8)); assert.ok(Math.abs(q[0] - 0.3) < 1e-9 && Math.abs(q[1] - 0.8) < 1e-9);
    const back = transformCrop(W, H, c, [0, 0, 0, 100, 0, 0]); assert.deepEqual([back.w, back.h, back.tf, back.auto], [1, 1, undefined, undefined]);
    const s = sanitize({ crop: c }).crop; assert.deepEqual(s, c); for (const r of [moveCrop(c, W, H, 900, 900), resizeCrop(c, W, H, 'ne', 3000, -3000, null)]) assert.ok(inside(r));
  }
  const own = { ...DEFAULT_CROP, cx: 0.4, cy: 0.5, w: 0.3, h: 0.3 }, kept = transformCrop(W, H, own, [-40, 0, 0, 100, 0, 0]); assert.deepEqual([kept.w, kept.h, kept.cx], [0.3, 0.3, 0.4], 'a chosen frame stays');
  const flat = transformCrop(W, H, DEFAULT_CROP, [0, 0, 0, 100, 5, 0]); assert.ok(flat.w < 1 && flat.w > 0.93); assert.equal(sanitize({ crop: { ...DEFAULT_CROP, ratio: 'original' } }).crop.ratio, 'free'); assert.ok(bestCrop(W, H, DEFAULT_CROP, 1).h === 1);
  const px = new Uint16Array(60 * 40 * 3).fill(30000), o = resample(px, 60, 40, transformCrop(60, 40, DEFAULT_CROP, [-70, 30, 0, 100, 0, 0])); assert.ok(o.data.every((v) => Math.abs(v - 30000) < 2), 'no black edge in the file');
});
test('look colours: K is lime, halves share it, series differ, order does not matter', () => {
  const k = lookColor('K1 - JPEG'), half = lookColor('K1 - JPEG - 1/2'), raw = lookColor('K1 - RAW'); assert.ok(k.hue > 110 && k.hue < 135, `K hue ${k.hue}`); assert.equal(half.hue, k.hue); assert.equal(raw.css, k.css); assert.ok(half.soft && !k.soft && half.css.endsWith('/ 0.5)')); assert.equal(half.text, k.css);
  const gap = (a: string, b: string) => { const x = lookColor(a), y = lookColor(b), r = Math.PI / 180; return Math.hypot(x.light - y.light, x.chroma * Math.cos(x.hue * r) - y.chroma * Math.cos(y.hue * r), x.chroma * Math.sin(x.hue * r) - y.chroma * Math.sin(y.hue * r)); };
  const series = ['A1', 'B1', 'C1', 'E1', 'F1', 'G1', 'H1', 'J1', 'K1', 'M1', 'P1', 'S1', 'T1', 'X1']; for (const a of series) for (const b of series) if (a !== b) assert.ok(gap(a, b) > 0.045, `${a} and ${b} are too alike`); assert.ok(gap('K1', 'K2') < gap('K1', 'M1') && gap('K1', 'C1') > 0.15); assert.equal(stem('Baroque 01 S'), 'Baroque 01');
});
test('the origin of an edit survives storage and never changes the picture', () => {
  const p = { ...edit({ exposure: 0.4 }), from: { name: 'K1 - JPEG', family: 'Film' } }; assert.deepEqual(sanitize(JSON.parse(JSON.stringify(p))).from, p.from); assert.equal(sanitize({ from: 7 }).from, null); assert.equal(compile(p).key, compile({ ...p, from: null }).key); assert.equal(isDefault(defaults()), true);
});

const maskOf = (kind: Mask['kind'], o: Partial<Mask>, adj: Mask['adj']): Mask => ({ ...newMask(kind, 'm', 1.5), ...o, adj });
test('a mask that covers everything equals the same adjustment made on the whole photograph', () => {
  const w = 96, h = 64, px = testImage(w, h), g = { contrast: 20, temp: 10 }, adj = { exposure: -0.7, saturation: 30, curveRGB: [[0, 0.05], [1, 0.9]] as [number, number][] };
  const masked = run(px, w, h, { ...g, masks: [maskOf('luma', { lo: 0, hi: 100 }, adj)] }), whole = run(px, w, h, combine(edit(g), adj)); let max = 0; masked.forEach((v, i) => { max = Math.max(max, Math.abs(v - whole[i])); }); assert.ok(max <= 3, `difference ${max}`);
  assert.deepEqual(combine(edit(g), { contrast: 95, gamma: 2 }).contrast, 100); assert.equal(combine(edit({ gamma: 1.5 }), { gamma: 2 }).gamma, 3);
});
test('masks select by colour and by brightness, and leave the rest exactly as it was', () => {
  const px = new Uint8Array([40, 90, 200, 45, 95, 205, 200, 60, 40, 250, 250, 250, 20, 20, 20, 128, 128, 128]), base = run8(px, 6, 1, { contrast: 10 }), at = (m: Mask) => { const o = run8(px, 6, 1, { contrast: 10, masks: [m] }); return [0, 1, 2, 3, 4, 5].map((i) => o[i * 3] !== base[i * 3] || o[i * 3 + 1] !== base[i * 3 + 1] || o[i * 3 + 2] !== base[i * 3 + 2]); };
  const blue = workToOklab(apply(SRGB_SOURCE.toWorking, [40, 90, 200].map((v) => dec(v / 255)))) as [number, number, number];
  assert.deepEqual(at(maskOf('color', { refs: [blue], range: 25 }, { exposure: -1 })), [true, true, false, false, false, false]); assert.deepEqual(at(maskOf('color', { refs: [blue], range: 25, invert: true }, { exposure: -1 })), [false, false, true, true, true, true]);
  assert.deepEqual(at(maskOf('luma', { lo: 85, hi: 100, soft: 10 }, { exposure: -1 })), [false, false, false, true, false, false]); assert.deepEqual(at(maskOf('luma', { on: false, lo: 0 }, { exposure: -1 })), new Array(6).fill(false)); assert.deepEqual(at(maskOf('color', {}, { exposure: -1 })), new Array(6).fill(false), 'no colour picked yet');
  assert.ok(needsMaps(edit({ masks: [maskOf('luma', {}, { clarity: 10 })] }))); assert.equal(compile(edit({ masks: [maskOf('luma', {}, {})] })).neutral, true, 'an empty mask still exports an exact copy');
});
test('pen strokes add, erase and fill, and are the same painted live or loaded from disk', () => {
  const s = (op: 'add' | 'sub', p: number[], fill = false) => ({ op, fill, r: 0.1, soft: 0.5, p }), m = maskOf('pen', { ar: 1, strokes: [s('add', [0.5, 0.5]), s('sub', [0.5, 0.42]), s('add', [0.7, 0.7, 0.95, 0.7, 0.95, 0.95, 0.7, 0.95], true)] }, { exposure: 1 });
  const a = paintOf(m)!, b = paintOf(structuredClone(m))!, v = (x: number, y: number) => a.data[(Math.round(y * 1024) * 1024 + Math.round(x * 1024)) * 2 + 1]; assert.equal(a.key, b.key); assert.deepEqual(a.data, b.data); assert.ok(v(0.5, 0.56) > 200 && v(0.5, 0.42) < 10 && v(0.82, 0.82) > 250 && v(0.2, 0.2) === 0);
  assert.notEqual(paintOf({ ...m, strokes: m.strokes.slice(0, 2) })!.key, a.key);
  const line = Array.from({ length: 30 }, (_, i) => [0.2 + i * 0.02, 0.5 + 0.3 * Math.sin(i / 4)]).flat(), grown = (n: number) => paintOf({ ...m, strokes: [m.strokes[0], s('add', line.slice(0, n))] })!; for (let n = 2; n < 60; n += 2) grown(n); const live = grown(60); paintOf(maskOf('pen', { ar: 1, strokes: [s('sub', [0.1, 0.1])] }, {})); assert.deepEqual(grown(60).data, live.data); assert.deepEqual(paintOf({ ...m, strokes: structuredClone([m.strokes[0], s('add', line)]) })!.data, live.data, 'growing a line equals drawing it at once');
});
test('masks survive storage, damaged ones are repaired, and they never travel in a normal paste', () => {
  const m = maskOf('color', { refs: [[0.5, 0.1, 0.1]], strokes: [{ op: 'add', fill: false, r: 0.1, soft: 0.5, p: [0.1, 0.2] }] }, { exposure: -1 }), p = edit({ masks: [m] }); assert.deepEqual(sanitize(JSON.parse(JSON.stringify(p))).masks, [m]); assert.equal(isDefault(p), false);
  const bad = sanitize({ masks: [null, { kind: 'x' }, { kind: 'luma', lo: 'a', hi: 900, strokes: [{ p: ['x'] }], adj: { exposure: 2, crop: { w: 0.5 }, lut: { id: 'z' }, sharpen: [90, 1, 1, 1] } }] }).masks; assert.equal(bad.length, 1); assert.deepEqual([bad[0].lo, bad[0].hi, bad[0].strokes.length, bad[0].adj], [75, 100, 0, { exposure: 2 }]);
  assert.ok(!DEFAULT_COPY_GROUPS.includes('masks') && !DEFAULT_COPY_GROUPS.includes('crop')); assert.deepEqual(sanitize({ exposure: 1 }).masks, [], 'older edits load unchanged');
});
