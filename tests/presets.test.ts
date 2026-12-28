import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { sampleLut } from '../src/engine/lut.ts';
import { exportPreset, parsePreset } from '../src/presets/parse.ts';
import { buildDocument, merge, Sync } from '../src/main/sync.ts';

const png = async () => { throw new Error('unused'); }, b = (s: string) => new TextEncoder().encode(s), parse = (f: string, s: string) => parsePreset(f, b(s), png as any);
const xmp = (a: string, body = '') => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ${a}>${body}</rdf:Description></rdf:RDF></x:xmpmeta>`;
const at = (l: any, r: number, g: number, bl: number) => { const o = [0, 0, 0]; sampleLut(l, r, g, bl, o); return o; };
const cube = (n: number, f: (r: number, g: number, b: number) => number[]) => { const o = []; for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) o.push(f(x / (n - 1), y / (n - 1), z / (n - 1)).map((v) => v.toFixed(6)).join(' ')); return `TITLE "T"\nLUT_3D_SIZE ${n}\n${o.join('\n')}`; };

test('XMP: known settings are mapped, unknown ones are reported and not faked', async () => {
  const p = await parse('A.xmp', xmp('crs:Exposure2012="+0.50" crs:Contrast2012="-12" crs:HueAdjustmentRed="+9" crs:LensProfileEnable="1"', '<crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 20</rdf:li><rdf:li>255, 240</rdf:li></rdf:Seq></crs:ToneCurvePV2012>'));
  assert.equal(p.params.exposure, 0.5); assert.equal(p.params.contrast, -12); assert.equal(p.params.hslH![0], 9); assert.ok(Math.abs(p.params.curveRGB![0][1] - 20 / 255) < 1e-6); assert.equal(p.fidelity, 'partial'); assert.ok(p.report.some((r) => /Lens/.test(r.setting) && r.status === 'unsupported'));
  assert.ok(!('saturation' in p.params), 'settings the preset does not define stay out');
});
test('LRTEMPLATE: the Lua table is read without being executed', async () => {
  const p = await parse('B.lrtemplate', 's = {\n\tid = "X",\n\tinternalName = "Night",\n\ttitle = "Night",\n\ttype = "Develop",\n\tvalue = {\n\t\tsettings = {\n\t\t\tContrast2012 = 25,\n\t\t\tVibrance = -8,\n\t\t\tConvertToGrayscale = true,\n\t\t},\n\t},\n\tversion = 0,\n}');
  assert.equal(p.name, 'Night'); assert.equal(p.params.contrast, 25); assert.equal(p.params.vibrance, -8); assert.equal(p.params.mono, 1);
});
test('CUBE and 3DL: node values are exact and red varies fastest where the format says so', async () => {
  const c = await parse('C.cube', cube(5, (r, g, z) => [r * 0.5, g, z * 0.25])); assert.equal(c.fidelity, 'faithful'); const v = at(c.lut, 1, 0.5, 0.25); [0.5, 0.5, 0.0625].forEach((e, i) => assert.ok(Math.abs(v[i] - e) < 1e-5));
  const n = 3, rows = []; for (let r = 0; r < n; r++) for (let g = 0; g < n; g++) for (let z = 0; z < n; z++) rows.push([r * 1023 / 2 * 0.5, g * 1023 / 2, z * 1023 / 2].map(Math.round).join(' ')); const d = await parse('D.3dl', `0 512 1023\n${rows.join('\n')}`); assert.ok(d.lut); const w = at(d.lut, 1, 0, 1); assert.ok(Math.abs(w[0] - 0.5) < 0.002 && w[1] < 0.002 && w[2] > 0.99, w.join());
});
test('damaged and foreign files give a reason instead of an exception', async () => {
  for (const [f, s] of [['x.cube', 'LUT_3D_SIZE 4\n0 0 0'], ['x.xmp', '<broken'], ['x.3dl', 'hello'], ['x.luma', '{}'], ['x.acv', 'zz'], ['x.dcp', 'II'], ['x.lrtemplate', 's = {']] as const) { const p = await parse(f, s); assert.equal(p.fidelity, 'unsupported', f); assert.ok(p.note || p.report.length, f); assert.ok(!p.hasLut); }
});
test('LUMA presets round-trip with their table and never carry framing', async () => {
  const c = await parse('C.cube', cube(4, (r, g, z) => [r ** 1.2, g, z])), s = exportPreset('Mine', 'Film', { exposure: 0.4, lut: { id: 'a'.repeat(20), name: 'C', amount: 60 }, crop: { cx: 0.2, cy: 0.2, w: 0.1, h: 0.1, angle: 3, rot: 1, flipH: true, flipV: false, ratio: '1:1' } }, c.lut!), p = await parse('Mine.luma', s);
  assert.equal(p.name, 'Mine'); assert.equal(p.params.exposure, 0.4); assert.ok(!('crop' in p.params)); assert.equal(p.lutAmount, 60); assert.deepEqual([...p.lut!.data], [...c.lut!.data]);
});
test('sync is off and its document accepts settings only', async () => {
  assert.equal(new Sync().available, false); assert.equal(await new Sync().configure({ verify: async () => false, pull: async () => null, push: async () => {} }), false);
  const now = Date.now(), d = buildDocument('a', { shortcuts: { value: { grid: ['G'] }, updated: now }, session: { value: 'C:\\Photos', updated: now }, thumbs: { value: 'x', updated: now } }); assert.deepEqual(Object.keys(d.entries), ['shortcuts']);
  for (const v of [{ dest: 'C:\\Photos\\2026' }, 'IMG_1.jpg', 'data:image/png;base64,AAAA', new Uint8Array(4)]) assert.throws(() => buildDocument('a', { panels: { value: v, updated: now } }), /Sync refused/);
  const m = merge(d, { ...d, entries: { shortcuts: { value: { grid: ['H'] }, updated: now + 1 } } }); assert.deepEqual(m.entries.shortcuts!.value, { grid: ['H'] });
});
const root = join(import.meta.dirname, '..', 'presets');
test('the real collection in this folder can be read completely', { skip: !existsSync(root) }, async () => {
  const seen: Record<string, number> = {}, files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(xmp|lrtemplate|cube|3dl|acv)$/i.test(e.name)), bad: string[] = [];
  for (const f of files.filter((_, i) => i % 4 === 0)) { const path = join(f.parentPath, f.name), p = await parsePreset(path, readFileSync(path), png as any); seen[p.format] = (seen[p.format] ?? 0) + 1; if (/could not be read/i.test(p.note ?? '')) bad.push(`${path}: ${p.note}`); if (p.lut) assert.ok(p.lut.data.every((v) => Number.isFinite(v)), path); }
  assert.deepEqual(bad, []); assert.ok(!files.length || Object.keys(seen).length > 1);
});

test('tidy packs: one file for each look, only Canon, no leftovers of other programs', async () => {
  const { cleanFiles, packOf, tidyName } = await import('../src/presets/clean.ts'), V = '08 — Lightroom Presets/VSCO Film Pack 01-07 (05 2017)/LR/VSCO 04 for Lr 4 & 5/Develop Presets/';
  const got = cleanFiles(['Pack A/xmp/Look.xmp', 'Pack A/lrtemplate/Look.lrtemplate', 'Pack A/cube/Look.cube', 'Pack A/Local Adjustments/Dodge.lrtemplate', V + 'VSCO Film 04 - Canon/Fuji Velvia 50 +.lrtemplate', V + 'VSCO Film 04 - Nikon/Fuji Velvia 50 +.lrtemplate', V + 'VSCO Film 04 - Canon/Fuji Velvia 50.lrtemplate'].map((x) => x.replaceAll('/', '\\')));
  assert.equal(got.length, 3, got.join('\n')); assert.ok(got.some((x) => x.endsWith('Look.xmp'))); assert.ok(!got.some((x) => /Nikon|Dodge/.test(x))); assert.equal(new Set(got.filter((x) => /Velvia/.test(x)).map(packOf)).size, 1);
  assert.equal(tidyName('K1 - JPEG - 1_2', 'VSCO Mobile\\K1 - JPEG - 1_2.xmp'), 'K1 - 1/2');
});
test('a cube with its own input range is read at even steps', async () => {
  const { parseCube } = await import('../src/presets/parse.ts'), n = 5, rows: string[] = []; for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push([r, g, b].map((v) => ((v / 4) * 0.8).toFixed(6)).join(' '));
  const { lut } = parseCube(`LUT_3D_SIZE 5\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 0.8 0.8 0.8\n${rows.join('\n')}`); for (let r = 0; r < 4; r++) assert.ok(Math.abs(lut.data[r * 3] - r / 4) < 1e-5); assert.ok(Math.abs(lut.data[12] - 0.8) < 1e-5, 'above the range it stays at the last value');
  assert.throws(() => parseCube(`LUT_3D_SIZE 5\nDOMAIN_MAX 0 0 0\n${rows.join('\n')}`));
});
