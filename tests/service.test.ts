import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import exifr from 'exifr';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { decodeImage, embeddedJpeg } from '../src/main/decode.ts';
import { Service } from '../src/main/service.ts';
import { cleanXmp, tagJpeg } from '../src/main/write.ts';
import { iccName, makeIcc, parseIcc } from '../src/engine/icc.ts';
import { DEFAULT_CROP, defaults } from '../src/engine/params.ts';
import { DEFAULT_EXPORT, type Events, type ExportJob, type ExportSettings } from '../src/shared/types.ts';
import { edit, testImage } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'luma-test-')), photos = join(dir, 'Señal & co'), data = join(dir, 'data'), presets = join(dir, 'presets');
const W = 640, H = 427, px = testImage(W, H), raw = { raw: { width: W, height: H, channels: 3 as const } };
const hash = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const tree = (d: string): Record<string, string> => Object.fromEntries(readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes('LUMA_EXPORT')).map((e) => { const p = join(e.parentPath, e.name); return [p, `${hash(p)} ${statSync(p).mtimeMs}`]; }));
const waiters: { k: string; f: (v: any) => boolean; ok: (v: any) => void }[] = [];
const emit = (k: string, v: unknown) => { for (const w of [...waiters]) if (w.k === k && w.f(v)) { waiters.splice(waiters.indexOf(w), 1); w.ok(v); } };
const once = <K extends keyof Events>(k: K, f: (v: Events[K]) => boolean = () => true) => new Promise<Events[K]>((ok) => waiters.push({ k, f, ok }));
const make = () => new Service({ dataDir: data, presetDirs: [presets], exportWorker: new URL('../src/main/export-worker.ts', import.meta.url), libraryWorker: new URL('../src/main/library-worker.ts', import.meta.url), emit });
let s: Service, originals: Record<string, string>, ids: Record<string, number> = {};
const doExport = async (names: string[], o: Partial<ExportSettings> = {}): Promise<ExportJob> => { const p = once('export:update', (j) => j.done); s.startExport(names.map((n) => ids[n]), { ...DEFAULT_EXPORT, ...o }, photos); return p; };

before(async () => {
  mkdirSync(join(photos, 'sub', 'deep'), { recursive: true }); mkdirSync(presets);
  const exif = { IFD0: { Make: 'Canon', Model: 'Canon EOS R5', Artist: 'Autora', Copyright: '(c) Autora', DateTime: '2024:05:06 07:08:09' }, IFD2: { ExposureTime: '1/250', FNumber: '28/10', ISOSpeedRatings: '400', FocalLength: '50/1', DateTimeOriginal: '2024:05:06 07:08:09', LensModel: 'RF50mm' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '34/1 36/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '58/1 22/1 0/1' } };
  writeFileSync(join(photos, 'a.jpg'), await sharp(px, raw).jpeg({ quality: 97, chromaSubsampling: '4:4:4' }).withExif(exif).toBuffer());
  writeFileSync(join(photos, 'rotated.jpg'), await sharp(px, raw).jpeg({ quality: 95 }).withMetadata({ orientation: 6 }).toBuffer());
  writeFileSync(join(photos, 'adobe.jpg'), tagJpeg(await sharp(px, raw).jpeg({ quality: 97, chromaSubsampling: '4:4:4' }).toBuffer(), { icc: makeIcc('adobe') }));
  writeFileSync(join(photos, 'sub', 'b.png'), await sharp(px, raw).png().toBuffer());
  writeFileSync(join(photos, 'sub', 'deep', 'wide.tif'), await sharp(Uint16Array.from(px, (v, i) => Math.min(65535, v * 257 + (i % 200))), raw).toColourspace('rgb16').tiff({ compression: 'lzw' }).toBuffer());
  writeFileSync(join(photos, 'gray.jpg'), await sharp(px, raw).greyscale().jpeg().toBuffer());
  writeFileSync(join(photos, 'cmyk.jpg'), await sharp(px, raw).toColourspace('cmyk').jpeg().toBuffer());
  writeFileSync(join(photos, 'camera.nef'), Buffer.concat([Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Buffer.alloc(900, 7), await sharp(px, raw).resize(100).jpeg().toBuffer(), Buffer.alloc(50), await sharp(px, raw).jpeg({ progressive: true }).toBuffer(), Buffer.alloc(300, 9)]));
  writeFileSync(join(photos, 'broken.jpg'), Buffer.from('not a jpeg')); writeFileSync(join(photos, 'phone.heic'), Buffer.alloc(64)); writeFileSync(join(photos, 'notes.txt'), 'ignore me');
  writeFileSync(join(presets, 'warm.cube'), `TITLE "Warm"\nLUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r} ${g} ${b * 0.8}`))).join('\n')}\n`);
  writeFileSync(join(presets, 'copy of warm.cube'), readFileSync(join(presets, 'warm.cube')));
  writeFileSync(join(presets, 'Fade.lrtemplate'), 's = {\n\tid = "X-1",\n\tinternalName = "Fade",\n\ttitle = "Fade {1}, \\"q\\"",\n\tvalue = {\n\t\tsettings = {\n\t\t\tContrast2012 = 25,\n\t\t\tConvertToGrayscale = false,\n\t\t\tSaturationAdjustmentRed = -20,\n\t\t\tLensProfileEnable = 1,\n\t\t\tToneCurvePV2012 = {\n\t\t\t\t0,\n\t\t\t\t20,\n\t\t\t\t255,\n\t\t\t\t240,\n\t\t\t},\n\t\t},\n\t\tuuid = "Y",\n\t},\n\tversion = 0,\n}\n');
  originals = { ...tree(photos), ...tree(presets) }; s = make();
  const done = once('scan:done'); s.open(photos); const r = (await done).report;
  assert.equal(r.total, 10); assert.equal(r.unsupported, 1); assert.equal(r.errors, 1); assert.equal(r.raw, 1); assert.equal(r.folders, 3);
  ids = Object.fromEntries((s.store.q('SELECT id,path FROM photos').all() as any[]).map((x) => [basename(x.path), x.id]));
  await s.library.scan();
});
after(async () => { await s.close(); rmSync(dir, { recursive: true, force: true }); });

test('scan reads dimensions, EXIF, bit depth and profiles; second open is served from cache', () => {
  const o = s.open(photos); s.cancelScan();
  const p = (n: string) => o.photos.find((x) => x.name === n)!;
  assert.equal(o.photos.length, 10);
  assert.deepEqual([p('a.jpg').w, p('a.jpg').h, p('a.jpg').camera, p('a.jpg').iso, p('a.jpg').shutter, p('a.jpg').aperture, p('a.jpg').lens], [W, H, 'Canon EOS R5', 400, '1/250', 2.8, 'RF50mm']);
  assert.deepEqual([p('rotated.jpg').w, p('rotated.jpg').h], [H, W]); assert.match(p('adobe.jpg').profile, /Adobe/); assert.equal(p('wide.tif').bits, 16); assert.equal(p('wide.tif').folder, join('sub', 'deep'));
  assert.equal(p('phone.heic').status, 'unsupported'); assert.equal(p('broken.jpg').status, 'error'); assert.deepEqual([p('camera.nef').w, p('camera.nef').h], [W, H]);
});
test('decoder keeps 16-bit data, native profile values, expands gray, converts CMYK, honours orientation', async () => {
  const t = await decodeImage(join(photos, 'sub', 'deep', 'wide.tif')); assert.ok(t.data instanceof Uint16Array); assert.equal(t.data[151], Math.min(65535, px[151] * 257 + 151));
  const b = await decodeImage(join(photos, 'sub', 'b.png')); assert.deepEqual(Buffer.from(b.data as Uint8Array), Buffer.from(px));
  const a = await decodeImage(join(photos, 'adobe.jpg')); assert.match(a.space.name, /Adobe/); assert.ok(Math.abs(a.data[300] - px[300]) < 12);
  const g = await decodeImage(join(photos, 'gray.jpg')); assert.equal(g.data.length, W * H * 3); assert.equal((await decodeImage(join(photos, 'cmyk.jpg'))).data.length, W * H * 3);
  const r = await decodeImage(join(photos, 'rotated.jpg'), 200); assert.deepEqual([r.w, r.h, r.fullW, r.fullH], [133, 200, H, W]);
  assert.equal(embeddedJpeg(new Uint8Array(500)), null);
});
test('unedited PNG export is pixel-identical and lives in LUMA_EXPORT', async () => {
  const j = await doExport(['b.png'], { format: 'png' }); assert.equal(j.items[0].status, 'done', j.items[0].error); assert.equal(j.items[0].out, join(photos, 'LUMA_EXPORT', 'b.png'));
  assert.deepEqual(await sharp(j.items[0].out!).raw().toBuffer(), Buffer.from(px));
});
test('16-bit TIFF: lossless values, ICC, resolution and EXIF survive', async () => {
  const j = await doExport(['wide.tif', 'a.jpg'], { format: 'tiff', bits: 16 }), f = j.items[0].out!, m = await sharp(f).metadata();
  assert.equal(m.depth, 'ushort'); assert.deepEqual([m.width, m.height], [W, H]); assert.match(iccName(m.icc!), /sRGB/);
  const got = (await decodeImage(f)).data, want = (await decodeImage(join(photos, 'sub', 'deep', 'wide.tif'))).data; let e = 0; for (let i = 0; i < got.length; i++) e = Math.max(e, Math.abs(got[i] - want[i])); assert.ok(e <= 2, `max error ${e}`);
  const x = await exifr.parse(j.items[1].out!, true); assert.equal(x.Model, 'Canon EOS R5'); assert.equal(x.ISO, 400); assert.equal(x.LensModel, 'RF50mm');
});
test('every format: valid file, embedded profile, metadata policy', async () => {
  for (const format of ['jpeg', 'png', 'webp', 'tiff'] as const) for (const space of ['srgb', 'adobe', 'p3'] as const) {
    const j = await doExport(['a.jpg'], { format, space }), f = j.items[0].out!; assert.equal(j.items[0].status, 'done', `${format} ${j.items[0].error}`);
    const m = await sharp(f).metadata(); assert.ok(m.icc, `${format} has icc`); assert.ok(parseIcc(m.icc!), 'icc parses'); assert.match(iccName(m.icc!), { srgb: /sRGB/, adobe: /Adobe/, p3: /P3/ }[space]); const tiff = m.exif?.subarray(m.exif.toString('latin1', 0, 4) === 'Exif' ? 6 : 0); // exifr cannot open WebP itself
    assert.equal((await exifr.parse(format === 'webp' ? tiff! : f, { pick: ['Model'] }))?.Model, 'Canon EOS R5', `${format} exif`);
    // through colour management, the picture must look the same as the source
    const a = await sharp(f).toColourspace('srgb').removeAlpha().raw().toBuffer(), b = await sharp(join(photos, 'a.jpg')).raw().toBuffer(); let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]); assert.ok(d / a.length < { png: 0.7, tiff: 0.7, jpeg: 1.3, webp: 2.2 }[format], // WebP lossy is always 4:2:0
      `${format}/${space} mean difference ${(d / a.length).toFixed(2)}`);
  }
  const none = await doExport(['a.jpg'], { metadata: 'none' }), m = await sharp(none.items[0].out!).metadata(); assert.equal(m.exif, undefined);
  const c = await exifr.parse((await doExport(['a.jpg'], { metadata: 'copyright' })).items[0].out!, true); assert.equal(c.Copyright, '(c) Autora'); assert.equal(c.Model, undefined); assert.equal(c.latitude, undefined);
  const av = await doExport(['a.jpg'], { format: 'avif', quality: 60 }); assert.equal((await sharp(av.items[0].out!).metadata()).format, 'heif');
});
test('EXIF survives a second generation: TIFF exported by LUMA back to JPEG', async () => {
  const tif = (await doExport(['a.jpg'], { format: 'tiff', bits: 16, naming: 'gen1' })).items[0].out!, { renderPhoto } = await import('../src/main/render.ts'), { develop } = await import('../src/engine/cpu.ts');
  const f = await renderPhoto({ path: tif, params: defaults(), lut: null, settings: DEFAULT_EXPORT, dir: join(photos, 'LUMA_EXPORT'), name: 'gen2' }, async (...a) => develop(...a), () => {}, () => false), x = await exifr.parse(f, true);
  assert.deepEqual([x.Model, x.ISO, x.Artist, x.LensModel], ['Canon EOS R5', 400, 'Autora', 'RF50mm']); assert.ok(x.latitude < -34);
});
test('exports never overwrite: names are numbered', async () => {
  const a = await doExport(['b.png'], { format: 'png', naming: 'same' }), h = hash(a.items[0].out!), b = await doExport(['b.png', 'a.jpg'], { format: 'png', naming: 'same' });
  assert.equal(new Set([a, b].flatMap((j) => j.items.map((i) => i.out))).size, 3); assert.equal(hash(a.items[0].out!), h);
});
test('edits, crop, resize and LUT reach the exported file', async () => {
  const lut = s.library.all().find((p) => p.format === 'CUBE' && !p.duplicateOf)!;
  await s.saveEdits([{ id: ids['b.png'], params: edit({ lut: { id: lut.id, name: 'Warm', amount: 100 }, crop: { ...DEFAULT_CROP, rot: 1, w: 0.5 } }) }], 'test');
  const j = await doExport(['b.png'], { format: 'png', resize: 'long', edge: 300 }), m = await sharp(j.items[0].out!).metadata(); assert.equal(j.items[0].status, 'done', j.items[0].error);
  assert.deepEqual([m.width, m.height], [100, 300]);
  await s.saveEdits([{ id: ids['b.png'], params: edit({ lut: { id: lut.id, name: 'Warm', amount: 100 } }) }], 'test');
  const o = await sharp((await doExport(['b.png'], { format: 'png' })).items[0].out!).raw().toBuffer(); let e = 0; for (let i = 0; i < o.length; i += 3) e = Math.max(e, Math.abs(o[i + 2] - px[i + 2] * 0.8), Math.abs(o[i] - px[i])); assert.ok(e <= 2.5, `LUT error ${e}`);
});
test('a bad file is reported and does not stop the batch; cancel stops it', async () => {
  const gone = join(photos, 'sub', 'gone.png'); writeFileSync(gone, readFileSync(join(photos, 'sub', 'b.png')));
  const done = once('scan:done'); s.open(photos); await done; ids['gone.png'] = (s.store.q('SELECT id FROM photos WHERE path=?').get(gone) as any).id; rmSync(gone);
  const j = await doExport(['a.jpg', 'gone.png', 'adobe.jpg']); assert.deepEqual(j.items.map((i) => i.status), ['done', 'error', 'done']); assert.ok(j.items[1].error);
  const fin = once('export:update', (x) => x.done), n = s.startExport(Array(30).fill(ids['a.jpg']), { ...DEFAULT_EXPORT, format: 'png', naming: 'c{seq}' }, photos); setTimeout(() => s.exporter.cancel(n), 150);
  const c = await fin; assert.ok(c.items.some((i) => i.status === 'cancelled'), 'some cancelled'); assert.equal(readdirSync(join(photos, 'LUMA_EXPORT')).filter((f) => /^c\d{4}\.png$/.test(f)).length, c.items.filter((i) => i.status === 'done').length);
});
test('preset library: parsing, duplicates, overrides, own presets round-trip with their table', async () => {
  const all = s.library.all(), fade = all.find((p) => p.format === 'LRTEMPLATE')!; assert.equal(fade.name, 'Fade {1}, "q"'); assert.equal(fade.params.contrast, 25); assert.equal(fade.params.hslS![0], -20); assert.deepEqual(fade.params.curveRGB, [[0, 20 / 255], [1, 240 / 255]]); assert.equal(fade.fidelity, 'partial'); assert.ok(fade.report.some((r) => r.setting === 'Lens Corrections' && r.status === 'unsupported'));
  assert.equal(all.filter((p) => p.duplicateOf).length, 1);
  s.library.update(fade.id, { name: 'Mi fade', family: 'Film', favorite: true }); const f = s.library.all().find((p) => p.id === fade.id)!; assert.deepEqual([f.name, f.family, f.favorite], ['Mi fade', 'Film', true]);
  const lut = all.find((p) => p.format === 'CUBE')!, id = await s.library.save('Señal: warm', 'Portrait', { contrast: 10, lut: { id: lut.lutId!, name: 'Warm', amount: 60 } }), own = s.library.all().find((p) => p.id === id)!;
  assert.equal(own.family, 'Portrait'); assert.equal(own.lutAmount, 60); const t = await s.library.lut(own.lutId!); assert.equal(t!.size, 2); assert.ok(Math.abs(t!.data[23] - 0.8) < 1e-6);
  await assert.rejects(s.library.remove(fade.id), /never deleted/); await s.library.remove(id); assert.ok(!s.library.all().some((p) => p.id === id));
  assert.match(s.library.inventoryCsv(), /Mi fade/);
});
test('state survives a restart; history and collections persist; damaged rows are repaired', async () => {
  const id = ids['a.jpg']; await s.saveEdits([{ id, params: edit({ exposure: 0.7 }) }], 'Exposure'); await s.saveEdits([{ id, params: edit({ exposure: 0.7, contrast: 9 }) }], 'Contrast'); s.store.setMeta([id], { rating: 4, label: 2, flag: 1 }); s.store.setPref('x', { a: [1] });
  s.store.q("INSERT INTO collections(name,kind) VALUES('Sel','photo')").run(); s.store.changeCollection(1, [join(photos, 'a.jpg')], []);
  await s.close(); s = make(); const o = s.open(photos); s.cancelScan(); const p = o.photos.find((x) => x.id === id)!;
  assert.deepEqual([p.rating, p.label, p.flag], [4, 2, 1]); assert.equal(o.edits[id].contrast, 9); assert.deepEqual(s.store.history(id).map((h) => h.label).slice(0, 2), ['Contrast', 'Exposure']); assert.deepEqual(s.store.pref('x', null), { a: [1] }); assert.equal(s.openCollection(1).photos.length, 1); assert.equal(s.library.all().length, 3);
  s.store.q('UPDATE photos SET edit=? WHERE id=?').run('{"exposure":"bad","contrast":5}', id); assert.deepEqual(s.store.edit(id), { ...defaults(), contrast: 5 });
});
test('XMP cleaning removes Camera Raw settings but keeps authorship', () => {
  const x = new TextDecoder().decode(cleanXmp(Buffer.from('<x:xmpmeta><rdf:RDF><rdf:Description crs:Exposure2012="+1.00" dc:format="x"><crs:ToneCurve><rdf:Seq/></crs:ToneCurve><dc:creator>Ana</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>'))!); assert.ok(!x.includes('crs:')); assert.ok(x.includes('Ana'));
});
test('originals: content and timestamps are untouched after everything above', () => { assert.deepEqual({ ...tree(photos), ...tree(presets) }, originals); assert.ok(existsSync(join(photos, 'LUMA_EXPORT'))); void cpSync; });

test('preset packs are listed without loading, load on request, and survive a missing disk', async () => {
  const base = join(dir, 'Materials'), pack = join(base, 'LUTs', 'Pack two'), other = join(base, 'LUTs', 'Pack one'); mkdirSync(pack, { recursive: true }); mkdirSync(other); const cube = (k: number) => `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r * k} ${g} ${b}`))).join('\n')}\n`;
  writeFileSync(join(pack, 'Two.cube'), cube(0.9)); writeFileSync(join(pack, 'camera.dcp'), 'x'); writeFileSync(join(other, 'One.cube'), cube(0.7)); const before = tree(base), n = s.library.all().length;
  assert.equal(await s.packs(null), null); s.setPackBase(base); const top = (await s.packs(null))!; assert.deepEqual(top.folders.map((f) => f.name), ['LUTs']); assert.equal(top.up, null); assert.equal(await s.countPack(join(base, 'LUTs')), 2, 'camera profiles are not counted'); assert.equal(s.library.all().length, n, 'listing loads nothing');
  assert.throws(() => s.countPack(dir)); await assert.rejects(s.loadPack(join(base, '..'), true)); assert.equal((await s.packs(join(base, '..')))!.here.path, base, 'never leaves the chosen folder');
  await s.loadPack(pack, true); const got = s.library.all().filter((p) => p.pack === 'Pack two'); assert.deepEqual(got.map((p) => p.name), ['Two']); assert.equal(s.library.all().length, n + 1); assert.deepEqual((await s.packs(join(base, 'LUTs')))!.folders.map((f) => [f.name, f.loaded]), [['Pack one', false], ['Pack two', true]]);
  renameSync(base, `${base}-off`); await s.library.scan(); assert.equal(s.library.all().length, n + 1, 'a disconnected disk keeps its presets listed'); renameSync(`${base}-off`, base);
  await s.loadPack(join(base, 'LUTs'), true); assert.deepEqual(s.packDirs(), [join(base, 'LUTs')], 'a bigger pack replaces the ones inside'); assert.equal(s.library.all().length, n + 2); await s.loadPack(join(base, 'LUTs'), false); assert.equal(s.library.all().length, n); assert.deepEqual(tree(base), before, 'pack files untouched');
});
