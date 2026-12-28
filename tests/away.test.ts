import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PadServer } from '../src/main/pad.ts';
import { SCRIPT_URL } from '../src/main/away.ts';
import { Service } from '../src/main/service.ts';
import { expand, lutBytes, lutValues, packText, readIndex, type AwayKind } from '../src/shared/away.ts';
import { edit, testImage } from './helpers.ts';
// @ts-ignore a plain module shared with the application tests
import { gas } from './gas.mjs';

const dir = mkdtempSync(join(tmpdir(), 'luma-away-')), open = join(dir, 'Trip ñ'), ui = join(dir, 'ui'), presets = join(dir, 'presets'), px = testImage(900, 600), raw = { raw: { width: 900, height: 600, channels: 3 as const } };
let s: Service, pad: PadServer, base = '', cookie = '', script: any, ids: number[] = [], sent: { url: string; body: string }[] = [], original = '', offline = false; const said: [string, any][] = [], wait: (() => void)[] = [];
const sums = () => readdirSync(open).sort().map((f) => createHash('sha256').update(readFileSync(join(open, f))).digest('hex')).join();
const answer = (async (url: any, o: any) => { sent.push({ url: String(url), body: o.body }); if (offline) throw new TypeError('fetch failed'); return new Response(script.post(o.body)); }) as typeof fetch;
const key = () => (s.store.pref('padAway', {}) as any).key, op = (o: object, k = key()) => JSON.parse(script.luma(JSON.stringify({ ...o, key: k })));
const push = async (trip: string, ...l: [AwayKind, string | number, unknown][]) => op({ op: 'push', trip, items: await Promise.all(l.map(async ([k, id, v]) => ({ k, id: String(id), d: await packText(v) }))) });
const take = async (q = '') => { const r = await fetch(`${base}/take${q}`, { headers: { cookie } }); return { r, b: r.ok ? await r.blob() : new Blob() }; };
before(async () => {
  for (const d of [open, ui, presets]) mkdirSync(d); writeFileSync(join(ui, 'away.gs'), `${readFileSync('src/away/script.gs', 'utf8')}\nvar PAGE=['<p>LUMA</p>'];`);
  for (const n of ['a', 'b', 'c']) writeFileSync(join(open, `${n}.jpg`), await sharp(px, raw).jpeg({ quality: 95 }).toBuffer()); writeFileSync(join(open, 'broken.jpg'), 'no'); original = sums();
  let cube = 'LUT_3D_SIZE 5\n'; for (let b = 0; b < 5; b++) for (let g = 0; g < 5; g++) for (let r = 0; r < 5; r++) cube += `${(r / 4) ** 1.2} ${g / 4} ${b / 5}\n`; writeFileSync(join(presets, 'Warm film.cube'), cube);
  s = new Service({ dataDir: join(dir, 'data'), presetDirs: [presets], exportWorker: new URL('../src/main/export-worker.ts', import.meta.url), libraryWorker: new URL('../src/main/library-worker.ts', import.meta.url), emit: (k: string) => { if (k === 'scan:done') wait.shift()?.(); } });
  await new Promise<void>((ok) => { wait.push(ok); s.open(open); }); await s.library.scan(); ids = s.view().photos.filter((p) => p.status === 'ok').map((p) => p.id); assert.equal(ids.length, 3);
  s.store.setPref('padPort', 0); pad = new PadServer({ service: s, ui, host: '127.0.0.1', emit: (k, v) => said.push([k, v]), fetch: answer }); base = (await pad.set(true)).urls[0];
  const r = await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ code: pad.pairing(true).code, name: 'iPad' }) }); cookie = r.headers.get('set-cookie')!.split(';')[0];
});
after(async () => { pad.away.close(); await pad.close(); await s.close(); rmSync(dir, { recursive: true, force: true }); });
const URL_ = `https://script.google.com/macros/s/${'A'.repeat(40)}/exec`;

test('off by default, and only an Apps Script address is accepted', async () => {
  assert.equal(pad.state().away.on, false); await pad.away.check(); assert.equal(sent.length, 0, 'nothing is asked of anyone'); assert.equal((await (await fetch(`${base}/api/away`, { headers: { cookie } })).json()).link, null); assert.equal((await fetch(`${base}/api/away`)).status, 401); assert.equal((await fetch(`${base}/take`)).status, 401);
  for (const u of ['http://script.google.com/macros/s/AAAAAAAAAAAAAAAAAAAAAAAA/exec', 'https://script.google.com.evil.example/macros/s/AAAAAAAAAAAAAAAAAAAAAAAA/exec', 'https://evil.example/?https://script.google.com/macros/s/AAAAAAAAAAAAAAAAAAAAAAAA/exec', URL_.replace('exec', 'dev')]) { assert.ok(!SCRIPT_URL.test(u), u); await assert.rejects(pad.away.connect(u)); } assert.equal(sent.length, 0);
});
test('the script holds only the fingerprint of the key, and refuses any other', async () => {
  const text = await pad.away.script(); assert.ok(!text.includes(key())); assert.equal(await pad.away.script(), text, 'copying again gives the same'); script = gas(text);
  assert.ok((await pad.away.connect(`${URL_}?x=1`)).on); await pad.away.check(); assert.equal(sent[0].url, URL_); for (const k of ['', 'x', null]) assert.equal(op({ op: 'ping' }, k as string).error, 'key'); assert.equal(JSON.parse(script.luma('nonsense')).error, 'failed'); assert.equal(op({ op: 'state', trip: 'x' }).items.length, 0);
  const { link } = await (await fetch(`${base}/api/away`, { headers: { cookie } })).json(); assert.equal(link, `${URL_}#${key()}`);
});
let trip = '';
test('one file holds the photographs, presets and looks, and a cut one is refused', async () => {
  await s.saveEdits([{ id: ids[0], params: edit({ exposure: 0.5 }) }], 'Exposure'); const { r, b } = await take(); assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition')!, /Trip%20%C3%B1\.lumatake/); const x = await readIndex(b); trip = x.trip;
  assert.deepEqual(x.open.photos.map((p) => p.id), ids); assert.equal(x.open.edits[ids[0]].exposure, 0.5); assert.ok(!JSON.stringify(x).includes('luma-away-'), 'no path of this computer');
  for (const id of ids) { const [o, n, h] = x.images[id], m = await sharp(Buffer.from(await b.slice(o, o + n).arrayBuffer())).metadata(); assert.deepEqual([m.width, m.height, JSON.parse(decodeURIComponent(h)).fullW], [900, 600, 900]); const t = x.thumbs[id]; assert.ok((await sharp(Buffer.from(await b.slice(t[0], t[0] + t[1]).arrayBuffer())).metadata()).width); }
  const p = x.presets.find((q) => q.lutId)!, l = x.luts[p.lutId!], real = (await s.library.lut(p.lutId!))!, got = lutValues(await expand(new Uint8Array(await b.slice(l[0], l[0] + l[1]).arrayBuffer())), l[4], l[5]); assert.equal(got.length, real.data.length); got.forEach((v, i) => assert.ok(Math.abs(v - real.data[i]) < 1.3e-4));
  await assert.rejects(readIndex(b.slice(0, b.size - 40)), /did not finish/); await assert.rejects(readIndex(new Blob(['x'.repeat(100)]))); const some = await readIndex((await take(`?ids=${ids[1]},99999`)).b); assert.deepEqual(some.open.photos.map((q) => q.id), [ids[1]]); assert.equal((await take('?ids=99999')).r.status, 400);
  const w = lutBytes([-0.5, 1.5, 0.25]); assert.ok(Math.abs(lutValues(w.data, w.lo, w.span)[2] - 0.25) < 3e-4, 'values outside 0 to 1 survive');
});
test('adjustments made away arrive once, clean, and only for photographs of that file', async () => {
  const at = Date.now() + 5, before = s.store.edit(ids[2]); await push(trip, ['p', ids[0], { at, label: 'Contrast', params: { ...edit({ contrast: 20 }), evil: 1 } }], ['p', ids[1], { at, label: 'x', params: edit({ exposure: 1 }) }], ['m', ids[1], { at, m: { rating: 5, flag: 7, path: 'x' } }], ['p', 99999, { at, params: edit({ exposure: 1 }) }]); await push('0123456789ab', ['p', ids[2], { at, params: edit({ exposure: 3 }) }]);
  await pad.away.check(); assert.equal(pad.away.state().error, ''); assert.equal(s.store.edit(ids[0]).contrast, 20); assert.ok(!('evil' in s.store.edit(ids[0]))); assert.equal(s.store.edit(ids[1]).exposure, 1); assert.equal(s.store.photo(ids[1]).rating, 5); assert.equal(s.store.photo(ids[1]).flag, 0); assert.deepEqual(s.store.edit(ids[2]), before, 'another selection is ignored'); assert.match(s.store.history(ids[0])[0].label, /^Contrast \(iPad away\)$/);
  const n = s.store.history(ids[0]).length; await pad.away.check(); assert.equal(s.store.history(ids[0]).length, n, 'not twice'); assert.equal(op({ op: 'state', trip }).items.length, 3 + 1, 'the iPad still finds what it did');
});
test('what was changed later on this computer stays; a second change from the iPad does not count as such', async () => {
  await push(trip, ['p', ids[0], { at: Date.now() - 1, label: 'Second', params: edit({ contrast: 30 }) }]); await pad.away.check(); assert.equal(s.store.edit(ids[0]).contrast, 30);
  await s.saveEdits([{ id: ids[0], params: edit({ contrast: -5 }) }], 'Here'); await push(trip, ['p', ids[0], { at: Date.now() - 60_000, label: 'Old', params: edit({ contrast: 60 }) }]); await pad.away.check(); assert.equal(s.store.edit(ids[0]).contrast, -5); assert.match(pad.state().away.note, /1 kept/);
});
test('masks made on the computer are not lost', async () => {
  const masks = [{ id: 'm1', name: 'Sky', on: true, invert: false, kind: 'luma', adj: { exposure: -1 } }] as any; await s.saveEdits([{ id: ids[2], params: edit({ masks }) }], 'Mask'); const had = s.store.edit(ids[2]).masks; assert.equal(had.length, 1); const { masks: _m, ...rest } = edit({ exposure: 0.7 }); await push(trip, ['p', ids[2], { at: Date.now() + 5, label: 'E', params: rest }]); await pad.away.check(); assert.equal(s.store.edit(ids[2]).exposure, 0.7); assert.deepEqual(s.store.edit(ids[2]).masks, had);
});
test('exports wait for a yes, favourites arrive', async () => {
  const f = s.library.all().find((p) => p.usable)!; await push(trip, ['x', 'abc123', { ids: [ids[0], ids[1], 99999] }], ['f', f.id, { on: true }]); await pad.away.check(); const [q] = pad.state().queue; assert.equal(q.device, 'iPad away'); assert.deepEqual(q.photos.map((p) => p.name), ['a.jpg', 'b.jpg']); assert.ok(s.library.all().find((p) => p.id === f.id)!.favorite); assert.ok(!readdirSync(open).includes('LUMA_EXPORT')); pad.take(q.id); await pad.away.check(); assert.equal(pad.state().queue.length, 0, 'asked once');
});
test('long changes are split, a full script says so, and collecting makes room', async () => {
  const noise = randomBytes(30_000).toString('base64'), d = (await push(trip, ['p', ids[0], { at: 1, noise }])); assert.ok(d.seq); const back = op({ op: 'state', trip }).items.find((i: any) => i.id === String(ids[0])); const { unpackText } = await import('../src/shared/away.ts'); assert.equal((await unpackText(back.d)).noise, noise);
  let r: any = {}, n = 0; for (; n < 40 && !r.error; n++) r = await push(trip, ['p', 1000 + n, { noise: randomBytes(25_000).toString('base64') }]); assert.equal(r.error, 'full'); assert.ok(n > 8); await pad.away.check(); assert.equal(pad.away.state().error, ''); await pad.away.check(); assert.ok((await push(trip, ['p', 5000, { noise }])).seq, 'room again');
  for (const items of [[{ k: 'z', id: '1', d: 'AA' }], [{ k: 'p', id: '../1', d: 'AA' }], [{ k: 'p', id: '1', d: 'data:image/jpeg' }], [{ k: 'p', id: '1', d: 'A'.repeat(60_001) }]]) assert.equal(op({ op: 'push', trip, items }).error, 'request');
});
test('without network it says so and recovers; nothing sent names or shows a photograph', async () => {
  offline = true; await pad.away.check(); assert.match(pad.away.state().error, /could not be reached/); offline = false; await pad.away.check(); assert.equal(pad.away.state().error, '');
  for (const { url, body } of sent) { assert.equal(url, URL_); const v = JSON.parse(body); assert.ok(Object.keys(v).every((k) => ['op', 'since', 'trips', 'key'].includes(k)), body); } assert.equal(sums(), original, 'originals untouched');
  const old = key(); pad.away.stop(); assert.equal(pad.away.link(), null); assert.equal(key(), ''); await pad.away.check(); assert.ok(old); assert.equal(pad.state().away.on, false);
});
