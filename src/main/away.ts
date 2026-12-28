/**
 * The computer's side of working away from home. Off until the person has made the script in their own Google account
 * and pasted its address here. Every request goes to that address, carries a key only this library knows, and holds no
 * photograph, thumbnail, path or file name.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDefault, sanitize, type Params } from '../engine/params.ts';
import { lutBytes, squeeze, tail, unpackText, type AwayItem, type TakeIndex } from '../shared/away.ts';
import type { AwayState, Events, Photo } from '../shared/types.ts';
import type { PresetInfo } from '../presets/types.ts';
import type { Service } from './service.ts';

interface Saved { url: string; key: string; on: boolean; since: number; at: number }
export interface Trip { id: string; at: number; root: string; ids: number[] }
export interface AwayOptions { service: Service; ui: string; emit: <K extends keyof Events>(k: K, v: Events[K]) => void; changed: () => void; queue: (id: string, device: string, root: string, ids: number[]) => void; fetch?: typeof fetch; /** Tests answer from another address. */ any?: boolean }
export const SCRIPT_URL = /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]{20,200}\/exec$/;
const EVERY = 120_000, MARK = '(away)', EMPTY: Saved = { url: '', key: '', on: false, since: 0, at: 0 };

export class Away {
  private o: AwayOptions; private error = ''; private note = ''; private timer: NodeJS.Timeout | null = null; private busy: Promise<void> | null = null; private tried = 0;
  constructor(o: AwayOptions) { this.o = o; }
  private get saved(): Saved { return { ...EMPTY, ...this.o.service.store.pref<Partial<Saved>>('padAway', {}) }; }
  private save(p: Partial<Saved>): void { this.o.service.store.setPref('padAway', { ...this.saved, ...p }); }
  private get trips(): Trip[] { return this.o.service.store.pref<Trip[]>('padTrips', []); }
  state(): AwayState { const s = this.saved; return { on: s.on, url: s.url, at: s.at, error: this.error, note: this.note }; }
  /** What the iPad opens outside. The key stays after the #, which browsers do not send. */
  link(): string | null { const s = this.saved; return s.on ? `${s.url}#${s.key}` : null; }
  /** The text to paste in Apps Script. Only the fingerprint of the key is in it. */
  async script(): Promise<string> { let { key } = this.saved; if (!key) { key = randomBytes(32).toString('base64url'); this.save({ key }); } return (await readFile(join(this.o.ui, 'away.gs'), 'utf8')).replace('__KEY__', createHash('sha256').update(key).digest('hex')); }
  private async ask(url: string, body: object): Promise<any> {
    let r: Response; try { r = await (this.o.fetch ?? fetch)(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ ...body, key: this.saved.key }), signal: AbortSignal.timeout(45_000) }); } catch { throw new Error('Google could not be reached'); }
    const t = await r.text(); let v: any; try { v = JSON.parse(t); } catch { throw new Error('That address does not answer as the LUMA script. Check that it was deployed as a web app open to anyone with the link.'); }
    if (v.error === 'key') throw new Error('The script belongs to another key. Copy the script again and deploy a new version.'); if (v.error) throw new Error(`The script could not answer (${v.error})`); return v;
  }
  async connect(address: string): Promise<AwayState> {
    const url = address.trim().replace(/[?#].*$/, ''); if (!this.o.any && !SCRIPT_URL.test(url)) throw new Error('Paste the web app address. It starts with https://script.google.com and ends with /exec'); if (!this.saved.key) throw new Error('Copy the script first');
    const v = await this.ask(url, { op: 'ping' }); if (v.luma !== 1) throw new Error('That address is not the LUMA script'); this.error = ''; this.save({ url, on: true, ...(url === this.saved.url ? {} : { since: 0 }) }); this.start(); return this.state();
  }
  /** The key is dropped too: the script still online stops being useful to anyone. */
  stop(): AwayState { if (this.timer) clearInterval(this.timer); this.timer = null; this.error = this.note = ''; this.o.service.store.setPref('padAway', EMPTY); return this.state(); }
  start(): void { if (!this.saved.on || this.timer) return; this.timer = setInterval(() => void this.check(), EVERY); void this.check(); }
  close(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  /** When the window comes back to the front. */
  wake(): void { if (this.timer && Date.now() - this.tried > 20_000) void this.check(); }
  check(): Promise<void> {
    return this.busy ??= (async () => {
      this.tried = Date.now(); 
      try { for (let n = 0; n < 20; n++) { const s = this.saved; if (!s.on) return; const r = await this.ask(s.url, { op: 'pull', since: s.since, trips: this.trips.slice(-4).map((t) => t.id) }); if (!this.saved.on) return; await this.take(r.items ?? []); this.save({ since: Number(r.seq) || 0, at: Date.now() }); if (!r.more) break; } this.error = ''; }
      catch (e) { this.error = (e as Error).message; }
      this.o.changed();
    })().finally(() => { this.busy = null; });
  }
  private async take(items: AwayItem[]): Promise<void> {
    const { service, emit } = this.o, trips = new Map(this.trips.map((t) => [t.id, { ...t, set: new Set(t.ids) }])), seen = service.visible(), edits: { id: number; params: Params | null }[] = [], groups = new Map<string, { id: number; params: Params | null }[]>(); let kept = 0;
    for (const i of items) {
      const t = trips.get(i.trip); if (!t) continue; let v: any; try { v = await unpackText(i.d); } catch { continue; } const id = Number(i.id), own = t.set.has(id) && service.store.photo(id);
      if (i.k === 'p' && own) {
        // Something newer was done here: it stays, and the change from outside is left out.
        const h = service.store.q('SELECT at,label FROM history WHERE photo=? ORDER BY seq DESC LIMIT 1').get(id) as { at: number; label: string } | undefined; if (h && h.at > Number(v.at) && !h.label.endsWith(MARK)) { kept++; continue; }
        const p = v.params ? { ...sanitize(v.params), masks: service.store.edit(id).masks } : null, params = isDefault(p) ? null : p, label = `${String(v.label ?? 'Adjustment').slice(0, 90)} ${MARK}`, e = { id, params }; edits.push(e); groups.set(label, [...(groups.get(label) ?? []), e]);
      } else if (i.k === 'm' && own) {
        const m: Partial<Pick<Photo, 'rating' | 'label' | 'flag'>> = {}, n = (k: 'rating' | 'label' | 'flag', lo: number, hi: number) => { const x = v.m?.[k]; if (Number.isInteger(x) && x >= lo && x <= hi) m[k] = x; }; n('rating', 0, 5); n('label', 0, 5); n('flag', -1, 1);
        service.store.setMeta([id], m); if (seen.has(id)) emit('pad:meta', { ids: [id], m });
      } else if (i.k === 'f') { if (service.library.all().some((p) => p.id === i.id)) { service.library.update(i.id, { favorite: !!v.on }); } }
      else if (i.k === 'x') { const ids = [...new Set((Array.isArray(v.ids) ? v.ids : []).map(Number))].filter((x) => t.set.has(x as number) && service.store.photo(x as number)?.status === 'ok') as number[]; if (ids.length) { this.o.queue(i.id, 'Remote, away', t.root, ids); } }
    }
    for (const [label, g] of groups) await service.saveEdits(g, label);
    const here = edits.filter((e) => seen.has(e.id)); if (here.length) emit('pad:edits', { edits: Object.fromEntries(here.map((e) => [e.id, e.params])), label: 'Remote, away' });
    if (edits.length || kept) this.note = `${edits.length} photograph${edits.length === 1 ? '' : 's'} updated from your other device${kept ? `. ${kept} kept as they are here, because they were changed later on this computer` : ''}`;
  }

  /** One file with reduced copies, made while it is being downloaded. Originals are only read. */
  async *file(root: string, open: TakeIndex['open'], presets: PresetInfo[], image: (id: number) => Promise<{ body: Buffer; head: string }>, thumb: (id: number) => Promise<Buffer>): AsyncGenerator<Uint8Array> {
    const trip = randomBytes(6).toString('hex'), photos = open.photos.filter((p) => p.status === 'ok'), x: TakeIndex = { v: 1, trip, at: Date.now(), open: { ...open, photos, edits: Object.fromEntries(photos.filter((p) => open.edits[p.id]).map((p) => [p.id, open.edits[p.id]])) }, presets, thumbs: {}, images: {}, luts: {} }; let at = 0;
    const ahead: Promise<{ body: Buffer; head: string }>[] = [], lost = new Set<number>(); let next = 0; const fill = () => { while (ahead.length < 4 && next < photos.length) { const j = image(photos[next++].id); j.catch(() => {}); ahead.push(j); } };
    for (const p of photos) {
      fill(); const j = ahead.shift()!; try { const i = await j, t = await thumb(p.id); x.images[p.id] = [at, i.body.length, i.head]; at += i.body.length; yield i.body; x.thumbs[p.id] = [at, t.length]; at += t.length; yield t; } catch { lost.add(p.id); }
    }
    x.open.photos = photos.filter((p) => !lost.has(p.id)); if (!x.open.photos.length) throw new Error('None of these photographs could be read');
    const want = new Set([...presets.map((p) => p.lutId), ...Object.values(x.open.edits).map((e) => e.lut?.id)].filter((i): i is string => !!i)), gone = new Set<string>();
    const list = [...want], looks: Promise<{ id: string; b: Uint8Array | null; h: [number, string, number, number] }>[] = []; let first = 0; const more = () => { while (looks.length < 8 && first < list.length) { const id = list[first++]; looks.push(this.o.service.library.lut(id).then(async (l) => { if (!l) throw new Error('gone'); const { data, lo, span } = lutBytes(l.data); return { id, b: await squeeze(data), h: [l.size, l.space, lo, span] as [number, string, number, number] }; }).catch(() => ({ id, b: null, h: [0, '', 0, 0] as [number, string, number, number] }))); } };
    for (more(); looks.length; more()) { const { id, b, h } = await looks.shift()!; if (!b) { gone.add(id); continue; } x.luts[id] = [at, b.length, ...h]; at += b.length; yield b; }
    x.presets = presets.filter((p) => !p.lutId || !gone.has(p.lutId));
    // Known here before the end of the file is sent: nothing can come back from a selection this computer does not remember.
    this.o.service.store.setPref('padTrips', [...this.trips, { id: trip, at: x.at, root, ids: x.open.photos.map((p) => p.id) }].slice(-12)); yield tail(x);
  }
}
