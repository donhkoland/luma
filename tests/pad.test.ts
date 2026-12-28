import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeImage } from '../src/main/decode.ts';
import { PadServer, TRIES, isPrivate } from '../src/main/pad.ts';
import { Service } from '../src/main/service.ts';
import { tagJpeg } from '../src/main/write.ts';
import { makeIcc } from '../src/engine/icc.ts';
import { qr } from '../src/app/qr.ts';
import { defaults, isDefault } from '../src/engine/params.ts';
import { edit, testImage } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'luma-pad-')), open = join(dir, 'open'), other = join(dir, 'private'), ui = join(dir, 'pad'), W = 640, H = 427, px = testImage(W, H), raw = { raw: { width: W, height: H, channels: 3 as const } };
let s: Service, pad: PadServer, port = 0, cookie = '', a = 0, hidden = 0; const said: [string, any][] = [];
interface Answer { status: number; body: Buffer; text: string; json: any; headers: http.IncomingHttpHeaders }
const call = (path: string, o: { method?: string; body?: unknown; headers?: Record<string, string>; as?: string; raw?: string } = {}): Promise<Answer> => new Promise((ok, no) => {
  const post = 'body' in o || 'raw' in o, headers: Record<string, string> = { ...(post ? { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` } : {}), ...((o.as ?? cookie) ? { cookie: o.as ?? cookie } : {}), ...o.headers };
  const q = http.request({ host: '127.0.0.1', port, path, method: o.method ?? (post ? 'POST' : 'GET'), headers }, (r) => { const b: Buffer[] = []; r.on('data', (c) => b.push(c)); r.on('end', () => { const body = Buffer.concat(b), text = body.toString('utf8'); let json; try { json = JSON.parse(text); } catch { /* not json */ } ok({ status: r.statusCode!, body, text, json, headers: r.headers }); }); }); q.on('error', no); q.end(o.raw ?? (post ? JSON.stringify(o.body) : undefined));
});
const pairUp = async (name = 'iPad') => { const { code } = pad.pairing(true), r = await call('/api/pair', { body: { code, name }, as: 'x=1' }); assert.equal(r.status, 200, r.text); return r.headers['set-cookie']![0]; };
const hashes = () => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(jpe?g|tif)$/.test(e.name) && !e.parentPath.includes('data')).map((e) => `${e.name} ${createHash('sha256').update(readFileSync(join(e.parentPath, e.name))).digest('hex')}`).sort().join('\n');
let originals = '';
before(async () => {
  for (const d of [open, other, ui]) mkdirSync(d); writeFileSync(join(ui, 'index.html'), '<!doctype html>LUMA'); writeFileSync(join(ui, 'app.js'), '1'); writeFileSync(join(dir, 'secret.js'), 'secret');
  writeFileSync(join(open, 'a.jpg'), await sharp(px, raw).jpeg({ quality: 97, chromaSubsampling: '4:4:4' }).toBuffer()); writeFileSync(join(open, 'adobe.jpg'), tagJpeg(await sharp(px, raw).jpeg({ quality: 97, chromaSubsampling: '4:4:4' }).toBuffer(), { icc: makeIcc('adobe') })); writeFileSync(join(open, 'broken.jpg'), 'no'); writeFileSync(join(other, 'hidden.jpg'), await sharp(px, raw).jpeg().toBuffer()); originals = hashes();
  const done: ((v: unknown) => void)[] = []; s = new Service({ dataDir: join(dir, 'data'), presetDirs: [], exportWorker: new URL('../src/main/export-worker.ts', import.meta.url), libraryWorker: new URL('../src/main/library-worker.ts', import.meta.url), emit: (k: string) => { if (k === 'scan:done') done.shift()?.(0); } });
  const load = (d: string) => new Promise((ok) => { done.push(ok); s.open(d); }); await load(other); hidden = s.view().photos[0].id; await load(open); a = s.view().photos.find((p) => p.name === 'a.jpg')!.id;
  s.store.setPref('padPort', 0); pad = new PadServer({ service: s, ui, host: '127.0.0.1', emit: (k, v) => said.push([k, v]) });
});
after(async () => { await pad.close(); await s.close(); rmSync(dir, { recursive: true, force: true }); });

test('off until it is turned on, and private addresses only', async () => {
  assert.equal(pad.state().on, false); assert.deepEqual(pad.state().urls, []); assert.equal(pad.pairing(true).code, null, 'no code while it is off');
  const st = await pad.set(true); assert.ok(st.on); port = +new URL(st.urls[0]).port; assert.equal(st.code, null, 'no code until the window is open');
  for (const ip of ['192.168.1.5', '10.0.0.1', '172.16.0.1', '172.31.9.9', '127.0.0.1', '::ffff:192.168.0.2', '::1', 'fe80::1']) assert.ok(isPrivate(ip), ip); for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '11.0.0.1', '2001:db8::1', '', 'x', '::ffff:1.1.1.1']) assert.ok(!isPrivate(ip), ip);
});
test('nothing is given to a device that is not paired', async () => {
  for (const p of ['/api/open', '/api/presets', `/image/${a}?edge=2560`, `/thumb/${a}`, '/lut/00000000000000000000', '/events']) assert.equal((await call(p)).status, 401, p);
  for (const p of ['/api/edits', '/api/meta', '/api/export', '/api/favorite']) assert.equal((await call(p, { body: {} })).status, 401, p);
  assert.equal((await call('/api/open', { as: `luma_pad=${'A'.repeat(43)}` })).status, 401); const page = await call('/'); assert.equal(page.status, 200); assert.match(String(page.headers['content-security-policy']), /default-src 'none'/);
});
test('pairing: closed without a window, few attempts, single use', async () => {
  assert.equal((await call('/api/pair', { body: { code: '000000' } })).status, 403); const { code } = pad.pairing(true); assert.match(code!, /^\d{6}$/); const bad = code === '111111' ? '222222' : '111111';
  for (let i = 0; i < TRIES; i++) assert.equal((await call('/api/pair', { body: { code: bad } })).status, 403); assert.equal((await call('/api/pair', { body: { code } })).status, 403, 'the code is replaced after too many attempts');
  for (let i = 0; i < 20; i++) await call('/api/pair', { body: { code: 'zzz' } }); assert.equal((await call('/api/pair', { body: { code: pad.state().code } })).status, 429, 'guessing is stopped even with the right code');
  const good = pad.pairing(true).code, r = await call('/api/pair', { body: { code: good, name: 'My iPad <script>' } }); assert.equal(r.status, 200); const c = r.headers['set-cookie']![0]; assert.match(c, /HttpOnly; SameSite=Strict/); assert.equal((await call('/api/pair', { body: { code: good } })).status, 403, 'used once');
  cookie = c.split(';')[0]; assert.equal((await call('/api/open')).status, 200); const d = pad.state().devices[0]; assert.equal(d.name, 'My iPad script'); assert.ok(!JSON.stringify(s.store.prefs()).includes(cookie.split('=')[1]), 'the key itself is not stored');
});
test('other sites and other names are refused', async () => {
  assert.equal((await call('/api/open', { headers: { host: `evil.example:${port}` } })).status, 421); assert.equal((await call('/api/open', { headers: { host: '127.0.0.1:1' } })).status, 421);
  for (const origin of ['http://evil.example', 'null', `https://127.0.0.1:${port}`]) assert.equal((await call('/api/meta', { body: { ids: [a], m: { rating: 1 } }, headers: { origin } })).status, 403, origin);
  assert.equal((await call('/api/meta', { raw: '{}', headers: { 'content-type': 'text/plain' } })).status, 415); assert.equal((await call('/api/meta', { raw: '{' })).status, 400); for (const m of ['PUT', 'DELETE', 'OPTIONS']) assert.equal((await call('/api/open', { method: m })).status, 405);
  assert.equal((await call('/api/edits', { raw: `"${'x'.repeat(9e6)}"` }).catch(() => ({ status: 413 }))).status, 413); assert.equal(s.store.photo(a).rating, 0);
});
test('only the open photographs, and no way to other files', async () => {
  const o = (await call('/api/open')).json; assert.equal(o.photos.length, 3); assert.equal(o.root, 'open'); assert.ok(!JSON.stringify(o).includes('luma-pad-'), 'no path of this computer is told');
  for (const p of [`/image/${hidden}?edge=2560`, `/thumb/${hidden}`, '/image/99999', '/image/x', `/image/${o.photos.find((p: any) => p.name === 'broken.jpg').id}`]) assert.equal((await call(p)).status, 404, p);
  for (const p of ['/../secret.js', '/..%2fsecret.js', '/%2e%2e/secret.js', '/..%5csecret.js', '/C:/Windows/win.ini', '/data/luma.db']) assert.ok((await call(p)).status >= 400, p); assert.equal((await call('/app.js')).text, '1');
  assert.deepEqual((await call('/api/edits', { body: { label: 'x', items: [{ id: hidden, params: edit({ exposure: 1 }) }] } })).json.saved, []); assert.ok(isDefault(s.store.edit(hidden))); assert.equal((await call('/api/export', { body: { ids: [hidden] } })).status, 400);
  for (const p of ['openFolder', 'reveal', 'setPref', 'deletePreset', 'startExport', 'packs', 'pair/x']) assert.ok((await call(`/api/${p}`, { body: {} })).status >= 400, p);
});
test('the reduced copy keeps the numbers and the colour space of the original', async () => {
  for (const name of ['a.jpg', 'adobe.jpg']) {
    const p = s.view().photos.find((x) => x.name === name)!, r = await call(`/image/${p.id}?edge=2560`), head = JSON.parse(decodeURIComponent(String(r.headers['x-luma']))), d = await decodeImage(join(open, name), 2560); assert.deepEqual(head, JSON.parse(JSON.stringify({ fullW: d.fullW, fullH: d.fullH, space: d.space })));
    const { data, info } = await sharp(r.body).raw().toBuffer({ resolveWithObject: true }); assert.deepEqual([info.width, info.height], [d.w, d.h]); let e = 0; for (let i = 0; i < data.length; i++) e += Math.abs(data[i] - d.data[i]); assert.ok(e / data.length < 1.5, `${name}: ${e / data.length}`);
  }
});
test('edits arrive clean, reach the computer and the other devices, and can be sent again', async () => {
  const heard: string[] = [], q = http.get({ host: '127.0.0.1', port, path: '/events?c=second', headers: { cookie } }, (r) => r.on('data', (b) => heard.push(String(b)))); q.on('error', () => {}); const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((ok) => setTimeout(ok, 20)); assert.ok(f()); }; await until(() => heard.join('').includes('hello')); assert.ok(pad.state().devices[0].online);
  const r = await call('/api/edits', { body: { label: 'Exposure', items: [{ id: a, params: { ...defaults(), exposure: 2, contrast: 'x', evil: 1 } }] }, headers: { 'x-client': 'first' } }); assert.deepEqual(r.json.saved, [a]);
  const e = s.store.edit(a)!; assert.equal(e.exposure, 2); assert.equal(e.contrast, 0); assert.ok(!('evil' in e)); assert.equal(said.filter((x) => x[0] === 'pad:edits').at(-1)![1].edits[a].exposure, 2); await until(() => heard.join('').includes('event: edits')); assert.match(s.store.history(a)[0].label, /^Exposure \(My iPad/);
  pad.edits([{ id: a, params: null }, { id: hidden, params: edit({ exposure: 1 }) }]); await until(() => heard.join('').includes(`{"${a}":null}`)); assert.ok(!heard.join('').includes(`"${hidden}"`));
  await call('/api/meta', { body: { ids: [a, hidden], m: { rating: 4, flag: 9, path: 'x' } } }); assert.equal(s.store.photo(a).rating, 4); assert.equal(s.store.photo(a).flag, 0); assert.equal(s.store.photo(hidden).rating, 0); q.destroy();
});
test('an export waits for the computer', async () => {
  assert.equal((await call('/api/export', { body: { ids: [a, a, hidden] } })).json.waiting, 1); const [r] = pad.state().queue; assert.deepEqual(r.photos.map((p) => p.name), ['a.jpg']); assert.equal(r.root, open); assert.ok(!readdirSync(open).includes('LUMA_EXPORT'), 'nothing is written by asking');
  let ran = 0; assert.throws(() => pad.take(r.id, () => { throw new Error('disk'); })); assert.equal(pad.state().queue.length, 1, 'kept if it could not start'); pad.take(r.id, () => ran++); assert.equal(pad.take(r.id, () => ran++), null); assert.equal(ran, 1); assert.equal(pad.state().queue.length, 0);
});
test('a removed device is out at once, and turning it off closes the door', async () => {
  const keep = cookie, second = (await pairUp('Otro')).split(';')[0]; assert.equal((await call('/api/open', { as: second })).status, 200); pad.forget(pad.state().devices.find((d) => d.name === 'Otro')!.id); assert.equal((await call('/api/open', { as: second })).status, 401); assert.equal((await call('/api/open', { as: keep })).status, 200);
  await pad.set(false); await assert.rejects(call('/')); assert.equal(s.store.pref('padOn', true), false); const st = await pad.set(true); port = +new URL(st.urls[0]).port; assert.equal((await call('/api/open')).status, 200, 'still paired after turning it on again');
});
test('originals are untouched and the QR has the right shape', () => { assert.equal(hashes(), originals); const m = qr('http://127.100.100.200:4870/#123456'); assert.equal(m.length, 29); assert.ok(m.every((r) => r.every((v) => typeof v === 'boolean'))); assert.throws(() => qr('x'.repeat(54))); });
