/**
 * The iPad companion: a small server on the local network. Off until it is turned on. It answers only private
 * addresses, only paired devices, and only for the photographs that are open on this computer. Pictures are sent
 * as reduced copies made in memory; there is no request that returns an original or that writes to one.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { gzip } from 'node:zlib';
import sharp from 'sharp';
import { isDefault, sanitize, type Params } from '../engine/params.ts';
import type { Events, ExportJob, PadRequest, PadState, Photo } from '../shared/types.ts';
import { decodeImage } from './decode.ts';
import { Away } from './away.ts';
import type { Service } from './service.ts';

interface Device { id: string; name: string; hash: string; at: number }
export interface PadOptions { service: Service; /** Folder with the built interface. */ ui: string; emit: <K extends keyof Events>(k: K, v: Events[K]) => void; host?: string; /** A device is connected, so the computer should stay awake. */ awake?: (on: boolean) => void; fetch?: typeof fetch; anyScript?: boolean }
export const EDGES = [1024, 1280, 2560], CODE_MS = 5 * 60_000, TRIES = 5;
const COOKIE = 'luma_pad', MAX_BODY = 8e6, MAX_DEVICES = 8, CACHE = 120e6;
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' blob:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Home and office networks only; nothing that is routed on the internet. */
export const isPrivate = (ip: string): boolean => {
  const a = ip.replace(/^::ffff:/i, ''); if (isIP(a) === 6) return a === '::1' || /^f[cd]/i.test(a) || /^fe[89ab]/i.test(a);
  const [x, y] = a.split('.').map(Number); return isIP(a) === 4 && (x === 10 || x === 127 || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168) || (x === 169 && y === 254));
};
/** Addresses to type on the iPad. Adapters of virtual machines go last. */
export const addresses = (): string[] => Object.entries(networkInterfaces()).flatMap(([n, l]) => (l ?? []).filter((a) => a.family === 'IPv4' && !a.internal && isPrivate(a.address) && !a.address.startsWith('169.254')).map((a) => ({ a: a.address, v: /virtual|vethernet|vmware|vbox|docker|wsl|hyper|tap|tun/i.test(n) ? 1 : 0 }))).sort((p, q) => p.v - q.v).map((x) => x.a);
class Refused extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }

export class PadServer {
  private o: PadOptions; private server: Server | null = null; private port = 0; private error = ''; private code: { value: string; until: number; left: number } | null = null; private wrong: number[] = [];
  private live = new Map<ServerResponse, { device: string; client: string }>(); private beat: NodeJS.Timeout | null = null;
  private proxies = new Map<string, Promise<{ body: Buffer; head: string }>>(); private held = 0; private lanes = 0; private line: (() => void)[] = []; private changing: Promise<void> = Promise.resolve();
  readonly away: Away;
  constructor(o: PadOptions) { this.o = o; this.away = new Away({ service: o.service, ui: o.ui, emit: (k, v) => { o.emit(k, v); if (k === 'pad:edits') this.broadcast('edits', (v as Events['pad:edits']).edits); else if (k === 'pad:meta') this.broadcast('meta', v); }, changed: () => this.tell(), queue: (id, device, root, ids) => this.enqueue(id, device, root, ids), fetch: o.fetch, any: o.anyScript }); }
  private get store() { return this.o.service.store; }
  private get devices(): Device[] { return this.store.pref<Device[]>('pads', []); }
  private get queue(): PadRequest[] { return this.store.pref<PadRequest[]>('padQueue', []); }

  // ---- for the interface of this computer ----
  state(): PadState {
    if (this.code && Date.now() > this.code.until) this.code = null; const on = new Set([...this.live.values()].map((x) => x.device));
    return { on: !!this.server, error: this.error, urls: this.server ? (this.o.host ? [this.o.host] : addresses()).map((a) => `http://${a}:${this.port}`) : [], code: this.server ? this.code?.value ?? null : null, until: this.code?.until ?? 0, devices: this.devices.map((d) => ({ id: d.id, name: d.name, at: d.at, online: on.has(d.id) })), queue: this.queue, away: this.away.state() };
  }
  private tell(): void { this.o.emit('pad:state', this.state()); this.o.awake?.(this.live.size > 0); }
  /** A code exists only while the pairing window is open. */
  pairing(on: boolean): PadState { this.code = on && this.server ? { value: String(randomInt(0, 1e6)).padStart(6, '0'), until: Date.now() + CODE_MS, left: TRIES } : null; if (on) this.wrong = []; return this.state(); }
  set(on: boolean, remember = true): Promise<PadState> { const p = this.changing.then(async () => { if (remember) this.store.setPref('padOn', on); if (on) await this.open(); else await this.close(); this.tell(); return this.state(); }); this.changing = p.then(() => {}, () => {}); return p; }
  forget(id: string): PadState { this.store.setPref('pads', this.devices.filter((d) => d.id !== id)); for (const [r, d] of this.live) if (d.device === id) { this.send(r, 'bye', null); r.end(); this.live.delete(r); } this.tell(); return this.state(); }
  /** Requests leave the queue only here, from the computer. */
  take(id: string, run?: (r: PadRequest) => void): PadRequest | null { const r = this.queue.find((x) => x.id === id) ?? null; if (r) { run?.(r); this.store.setPref('padQueue', this.queue.filter((x) => x.id !== id)); this.tell(); this.broadcast('queue', this.waiting()); } return r; }
  private enqueue(id: string, device: string, root: string, ids: number[]): void { if (this.queue.some((r) => r.id === id) || this.queue.length >= 50) return; const req: PadRequest = { id, at: Date.now(), device, root, photos: ids.map((i) => ({ id: i, name: String(this.store.photo(i)?.path ?? '').split(/[\\/]/).pop()! })) }; this.store.setPref('padQueue', [...this.queue, req]); this.tell(); this.broadcast('queue', this.waiting()); }
  private waiting() { return { waiting: this.queue.reduce((a, r) => a + r.photos.length, 0) }; }

  private async open(): Promise<void> {
    if (this.server) return; this.error = ''; const first = this.store.pref<number>('padPort', 4870), host = this.o.host ?? '0.0.0.0';
    for (let i = 0; i < 10; i++) {
      const s = createServer((q, r) => void this.handle(q, r)); s.headersTimeout = 10_000; s.requestTimeout = 60_000; s.maxConnections = 64;
      const e = await new Promise<NodeJS.ErrnoException | null>((ok) => { s.once('error', ok); s.listen(first ? first + i : 0, host, () => { s.removeListener('error', ok); ok(null); }); });
      if (!e) { this.server = s; this.port = (s.address() as { port: number }).port; s.on('error', (x) => console.error('pad', x)); this.beat = setInterval(() => { for (const r of this.live.keys()) this.send(r, 'beat', 0); }, 10_000); return; }
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') { this.error = e.message; return; }
    }
    this.error = 'No free port was found';
  }
  async close(): Promise<void> {
    if (this.beat) clearInterval(this.beat); this.beat = null; this.code = null; const s = this.server; this.server = null; for (const r of this.live.keys()) r.end(); this.live.clear(); this.proxies.clear(); this.held = 0;
    if (s) await new Promise<void>((ok) => { s.close(() => ok()); s.closeAllConnections(); });
  }

  // ---- events towards the devices ----
  private send(r: ServerResponse, k: string, v: unknown): void { r.write(`event: ${k}\ndata: ${JSON.stringify(v)}\n\n`); }
  private broadcast(k: string, v: unknown, except = ''): void { for (const [r, d] of this.live) if (!except || d.client !== except) this.send(r, k, v); }
  /** What happens on this computer. */
  edits(items: { id: number; params: Params | null }[]): void { if (this.live.size) { const v = this.o.service.visible(); this.broadcast('edits', Object.fromEntries(items.filter((i) => v.has(i.id)).map((i) => [i.id, isDefault(i.params) ? null : i.params]))); } }
  meta(ids: number[], m: Partial<Pick<Photo, 'rating' | 'label' | 'flag'>>): void { this.broadcast('meta', { ids, m }); }
  opened(): void { this.broadcast('folder', null); }
  event<K extends keyof Events>(k: K, v: Events[K]): void { if (k === 'scan:done') this.opened(); else if (k === 'presets:changed') this.broadcast('presets', null); else if (k === 'export:update') { const j = v as ExportJob; this.broadcast('job', { id: j.id, done: j.done, ok: j.items.filter((i) => i.status === 'done').length, bad: j.items.filter((i) => i.status === 'error').length, total: j.items.length }); } }

  // ---- requests ----
  private who(q: IncomingMessage): Device | null {
    const t = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(q.headers.cookie ?? '')?.[1]; if (!t) return null; const h = Buffer.from(sha(t), 'hex');
    return this.devices.find((d) => timingSafeEqual(Buffer.from(d.hash, 'hex'), h)) ?? null;
  }
  private async body(q: IncomingMessage): Promise<any> {
    if (!/^application\/json\b/.test(q.headers['content-type'] ?? '')) throw new Refused(415, 'JSON expected'); const parts: Buffer[] = []; let n = 0;
    for await (const c of q) { n += c.length; if (n > MAX_BODY) throw new Refused(413, 'Too large'); parts.push(c); } try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new Refused(400, 'Malformed request'); }
  }
  private async json(q: IncomingMessage, r: ServerResponse, v: unknown): Promise<void> {
    let b: Buffer = Buffer.from(JSON.stringify(v)); const z = b.length > 2000 && /\bgzip\b/.test(String(q.headers['accept-encoding'] ?? '')); if (z) b = await new Promise<Buffer>((ok, no) => gzip(b, (e, x) => (e ? no(e) : ok(x))));
    r.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': b.length, ...(z ? { 'content-encoding': 'gzip' } : {}) }); r.end(b);
  }
  private async handle(q: IncomingMessage, r: ServerResponse): Promise<void> {
    for (const [k, v] of Object.entries({ 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY' })) r.setHeader(k, v);
    try {
      if (!isPrivate(q.socket.remoteAddress ?? '')) { q.socket.destroy(); return; }
      // Only our own addresses: a web page elsewhere cannot reach this server under another name.
      const host = q.headers.host ?? ''; if (![...(this.o.host ? [this.o.host] : addresses()), '127.0.0.1', 'localhost'].some((a) => host === `${a}:${this.port}`)) throw new Refused(421, 'Unknown address');
      const url = new URL(q.url ?? '/', 'http://pad'), [, kind, id] = url.pathname.split('/'), post = q.method === 'POST';
      if (!post && q.method !== 'GET') throw new Refused(405, 'Not allowed');
      if (post && q.headers.origin !== `http://${host}`) throw new Refused(403, 'Refused');
      if (post && url.pathname === '/api/pair') return await this.pair(q, r);
      if (!['api', 'thumb', 'image', 'lut', 'events', 'take'].includes(kind)) { if (post) throw new Refused(404, 'Not found'); return await this.file(url.pathname, r); }
      const me = this.who(q); if (!me) throw new Refused(401, 'Pair this device first');
      if (post) return await this.write(kind === 'api' ? id : '', await this.body(q), String(q.headers['x-client'] ?? '').slice(0, 40), me, q, r);
      if (kind === 'events') return this.listen(q, r, me, String(url.searchParams.get('c') ?? '').slice(0, 40));
      if (kind === 'thumb' || kind === 'image') return await this.picture(kind, Number(id), Number(url.searchParams.get('edge')), r);
      if (kind === 'lut') { const l = await this.o.service.library.lut(id ?? ''); if (!l) throw new Refused(404, 'Not found'); const b = Buffer.from(l.data.buffer, l.data.byteOffset, l.data.byteLength); r.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=86400', 'x-luma': `${l.size},${l.space}`, 'content-length': b.length }); r.end(b); return; }
      if (kind === 'take') return await this.pack(url.searchParams.get('ids'), q, r);
      if (id === 'away') return await this.json(q, r, { link: this.away.link() });
      if (id === 'open') return await this.json(q, r, this.opening());
      if (id === 'presets') return await this.json(q, r, this.presets());
      throw new Refused(404, 'Not found');
    } catch (e) {
      const s = e instanceof Refused ? e.status : 500; if (s === 500) console.error('pad', e); if (r.headersSent) { r.destroy(); return; }
      r.writeHead(s, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...(q.method === 'POST' ? { connection: 'close' } : {}) }); r.end(s === 500 ? 'The computer could not answer' : (e as Error).message);
    }
  }
  private presets() { return this.o.service.library.all().filter((p) => p.usable && !p.variantOf && !p.duplicateOf).map((p) => ({ ...p, path: '', file: '', note: '', report: [], own: false })); }
  /** The selection for working away, as one download. */
  private async pack(only: string | null, q: IncomingMessage, r: ServerResponse): Promise<void> {
    const { waiting: _w, ...open } = this.opening(), root = this.o.service.view().root, ids = only ? new Set(only.split(',').map(Number)) : null; if (ids) open.photos = open.photos.filter((p) => ids.has(p.id)); if (!open.photos.some((p) => p.status === 'ok')) throw new Refused(400, 'There are no photographs to take');
    const row = (id: number) => this.store.photo(id), it = this.away.file(root, open, this.presets(), (id) => this.proxy(row(id), 2048, false), (id) => this.o.service.thumbs.get(row(id))), name = `LUMA ${open.root}`.replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 60).trim();
    r.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="LUMA.lumatake"; filename*=UTF-8''${encodeURIComponent(name)}.lumatake` }); q.socket.setTimeout(0); let left = false; r.on('close', () => { left = true; });
    try { for await (const b of it) { if (left) return; if (!r.write(b)) await new Promise<void>((ok) => { const f = () => { r.off('drain', f); r.off('close', f); ok(); }; r.on('drain', f); r.on('close', f); }); } r.end(); } catch (e) { console.error('take', e); r.destroy(); }
  }
  private opening() {
    const v = this.o.service.view(); return { root: v.root.split(/[\\/]/).filter(Boolean).pop() ?? 'Collection', edits: v.edits, ...this.waiting(), photos: v.photos.map((p) => ({ ...p, path: p.name, folder: /^([a-z]:|[\\/])/i.test(p.folder) ? p.folder.split(/[\\/]/).pop()! : p.folder })) };
  }
  private async pair(q: IncomingMessage, r: ServerResponse): Promise<void> {
    const b = await this.body(q), now = Date.now(); this.wrong = this.wrong.filter((t) => now - t < 10 * 60_000);
    if (this.wrong.length >= 20) throw new Refused(429, 'Too many attempts. Open the LUMA Remote window on the computer again.');
    if (!this.code || now > this.code.until) throw new Refused(403, 'Open the LUMA Remote window on the computer to get a code.');
    const a = Buffer.from(sha(String(b?.code ?? ''))), c = Buffer.from(sha(this.code.value));
    if (!timingSafeEqual(a, c)) { this.wrong.push(now); if (--this.code.left <= 0) { const w = this.wrong; this.pairing(true); this.wrong = w; this.tell(); } throw new Refused(403, 'That code is not right.'); }
    const token = randomBytes(32).toString('base64url'), d: Device = { id: randomBytes(6).toString('hex'), name: String(b?.name ?? '').replace(/[^\p{L}\p{N} .,'()_-]/gu, '').trim().slice(0, 40) || 'Device', hash: sha(token), at: now };
    this.store.setPref('pads', [...this.devices, d].slice(-MAX_DEVICES)); this.pairing(true); this.tell();
    r.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; Max-Age=15552000; HttpOnly; SameSite=Strict`); await this.json(q, r, { ok: true });
  }
  private listen(q: IncomingMessage, r: ServerResponse, d: Device, client: string): void {
    r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' }); this.send(r, 'hello', this.waiting()); this.live.set(r, { device: d.id, client }); q.socket.setTimeout(0);
    r.on('close', () => { if (this.live.delete(r)) this.tell(); }); this.tell();
  }
  private async write(what: string, b: any, client: string, me: Device, q: IncomingMessage, r: ServerResponse): Promise<void> {
    const { service } = this.o, seen = service.visible(), known = (l: unknown) => (Array.isArray(l) ? l : []).map(Number).filter((i) => seen.has(i));
    if (what === 'edits') {
      const label = String(b?.label ?? 'Adjustment').slice(0, 100), items = (Array.isArray(b?.items) ? b.items : []).slice(0, 5000).filter((i: any) => seen.has(Number(i?.id))).map((i: any) => { const p = i.params ? sanitize(i.params) : null; return { id: Number(i.id), params: isDefault(p) ? null : p }; });
      await service.saveEdits(items, `${label} (${me.name})`); const edits = Object.fromEntries(items.map((i: { id: number; params: Params | null }) => [i.id, i.params])); this.o.emit('pad:edits', { edits, label: `${me.name}: ${label}` }); this.broadcast('edits', edits, client); return this.json(q, r, { saved: items.map((i: { id: number }) => i.id) });
    }
    if (what === 'meta') {
      const ids = known(b?.ids), m: Partial<Pick<Photo, 'rating' | 'label' | 'flag'>> = {}, n = (k: 'rating' | 'label' | 'flag', lo: number, hi: number) => { const v = b?.m?.[k]; if (Number.isInteger(v) && v >= lo && v <= hi) (m as Record<string, number>)[k] = v; }; n('rating', 0, 5); n('label', 0, 5); n('flag', -1, 1);
      service.store.setMeta(ids, m); this.o.emit('pad:meta', { ids, m }); this.broadcast('meta', { ids, m }, client); return this.json(q, r, { saved: ids.length });
    }
    if (what === 'favorite') { const p = service.library.all().find((x) => x.id === b?.id); if (!p) throw new Refused(404, 'Preset not found'); service.library.update(p.id, { favorite: !!b.on }); return this.json(q, r, { ok: true }); }
    if (what === 'export') {
      const v = service.view(), by = new Map(v.photos.map((p) => [p.id, p])), ids = [...new Set(known(b?.ids))].filter((i) => by.get(i)?.status === 'ok'); if (!ids.length) throw new Refused(400, 'Nothing to export'); if (this.queue.length >= 50) throw new Refused(429, 'Too many exports are waiting on the computer');
      this.enqueue(randomBytes(6).toString('hex'), me.name, v.root, ids); return this.json(q, r, this.waiting());
    }
    throw new Refused(404, 'Not found');
  }
  private async file(path: string, r: ServerResponse): Promise<void> {
    const f = resolve(this.o.ui, `.${path === '/' ? '/index.html' : path}`), type = MIME[extname(f)]; if (!f.startsWith(this.o.ui + sep) || !type || !/^[\w./-]+$/.test(path)) throw new Refused(404, 'Not found');
    const b = await readFile(f).catch(() => null); if (!b) throw new Refused(404, 'Not found'); r.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'content-length': b.length }); r.end(b);
  }
  private async picture(kind: 'thumb' | 'image', id: number, edge: number, r: ServerResponse): Promise<void> {
    const { service } = this.o, row = service.visible().has(id) ? service.store.photo(id) : null; if (!row || row.status !== 'ok') throw new Refused(404, 'Not found'); const cache = { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' };
    if (kind === 'thumb') { const b = await service.thumbs.get(row); r.writeHead(200, { ...cache, 'content-length': b.length }); r.end(b); return; }
    const p = await this.proxy(row, EDGES.includes(edge) ? edge : 2560); r.writeHead(200, { ...cache, 'x-luma': p.head, 'content-length': p.body.length }); r.end(p.body);
  }
  /** Reduced copy in the numbers of the original file. Its colour space travels beside it, so nothing is converted twice. */
  private proxy(row: { id: number; path: string; mtime: number }, edge: number, keep = true): Promise<{ body: Buffer; head: string }> {
    const key = `${row.id}@${row.mtime}:${edge}`, hit = this.proxies.get(key); if (hit) { this.proxies.delete(key); this.proxies.set(key, hit); return hit; }
    const made = (async () => {
      if (this.lanes >= 3) await new Promise<void>((ok) => this.line.push(ok)); this.lanes++;
      try {
        const d = await decodeImage(row.path, edge), px = d.data instanceof Uint16Array ? Uint8Array.from(d.data, (v) => (v + 128) / 257) : d.data;
        const body = await sharp(px, { raw: { width: d.w, height: d.h, channels: 3 }, limitInputPixels: false }).jpeg({ quality: edge > 1280 ? 92 : 95, chromaSubsampling: '4:4:4' }).toBuffer();
        return { body, head: encodeURIComponent(JSON.stringify({ fullW: d.fullW, fullH: d.fullH, space: d.space })) };
      } finally { this.lanes--; this.line.shift()?.(); }
    })();
    if (!keep) return made; this.proxies.set(key, made); made.then(async ({ body }) => { this.held += body.length; for (const [k, p] of this.proxies) { if (this.held <= CACHE || k === key) break; this.proxies.delete(k); void p.then((x) => { this.held -= x.body.length; }, () => {}); this.held = Math.max(0, this.held); await p.catch(() => {}); } }, () => this.proxies.delete(key));
    return made;
  }
}
export const padUi = (here: string): string => join(here, '..', 'pad');
