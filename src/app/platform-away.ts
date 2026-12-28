/**
 * The iPad away from the computer. Photographs come from the file it downloaded at home and never leave it.
 * Changes are kept here and sent, as text only, to the person's own Apps Script, where the computer collects them.
 */
import type { Params } from '../engine/params.ts';
import { AWAY_ITEM, expand, lutValues, packText, readIndex, unpackText, type AwayItem, type AwayKind, type TakeIndex } from '../shared/away.ts';
import type { Api, Photo } from '../shared/types.ts';
import { decodeJpeg, setLink, type Handler } from './platform-pad.ts';
import type { Platform } from './platform.ts';

declare const google: any;
let file: File | null = null, index: TakeIndex | null = null, key = '', handler: Handler | null = null, again = 0, soon = 0;
type Kept = { k: AwayKind; id: string; v: any };
let box = new Map<string, Kept>(), sending: Promise<void> | null = null, wait = 4000, trouble = '';
const name = () => `luma-away-${index!.trip}`;
const mem = (f: () => void) => { try { f(); } catch { /* Safari may refuse storage inside the page: it stays in memory */ } };
const keep = () => { setLink({ unsent: box.size, note: trouble }); mem(() => { if (box.size) localStorage.setItem(name(), JSON.stringify([...box])); else localStorage.removeItem(name()); }); };
const call = (op: object): Promise<any> => new Promise((ok, no) => {
  if (!key) return no(new Error('Open this page from the link in LUMA at home')); const t = setTimeout(() => no(new Error('No answer')), 45_000), end = (f: () => void) => { clearTimeout(t); f(); };
  try { google.script.run.withSuccessHandler((r: string) => end(() => { const v = JSON.parse(r); if (v.error) no(new Error(v.error === 'full' ? 'The script is full. Open LUMA on the computer so it collects your changes' : v.error === 'key' ? 'This link is no longer valid. Get a new one in LUMA at home' : 'The script could not answer')); else ok(v); })).withFailureHandler((e: Error) => end(() => no(e))).luma(JSON.stringify({ ...op, key })); } catch (e) { end(() => no(e as Error)); }
});
export const awayFlush = (): Promise<void> => sending ??= (async () => {
  clearTimeout(again); clearTimeout(soon);
  try {
    while (index && box.size) {
      const group = [...box].slice(0, 30), items: { k: AwayKind; id: string; d: string }[] = []; let size = 0; const sent: [string, Kept][] = [];
      for (const [q, i] of group) { const d = await packText(i.v); if (d.length > AWAY_ITEM) { trouble = 'One change is too large to send'; continue; } if (size && size + d.length > 200_000) break; size += d.length; items.push({ k: i.k, id: i.id, d }); sent.push([q, i]); }
      if (!items.length) return; await call({ op: 'push', trip: index.trip, items }); for (const [q, i] of sent) if (box.get(q) === i) box.delete(q); wait = 4000; trouble = ''; keep();
    }
  } catch (e) { trouble = (e as Error).message; keep(); again = window.setTimeout(() => void awayFlush(), wait); wait = Math.min(wait * 2, 120_000); throw e; }
})().finally(() => { sending = null; });
const put = (k: AwayKind, id: string | number, v: any) => { box.delete(k + id); box.set(k + id, { k, id: String(id), v }); keep(); clearTimeout(soon); soon = window.setTimeout(() => void awayFlush().catch(() => {}), 1500); };
export const awayUnsent = (id: number): boolean => box.has(`p${id}`);

/** The photographs of the file, with everything done since it was made. */
export const openTake = async (f: File): Promise<void> => {
  const x = await readIndex(f); file = f; index = x; box = new Map(); mem(() => { box = new Map(JSON.parse(localStorage.getItem(name()) ?? '[]')); }); trouble = '';
  const open = structuredClone(x.open), byId = new Map(open.photos.map((p) => [p.id, p])), change = (i: { k: AwayKind; id: string }, v: any) => { const id = +i.id, p = byId.get(id); if (!p) return; if (i.k === 'p') { if (v.params) open.edits[id] = { ...v.params, masks: x.open.edits[id]?.masks ?? [] }; else delete open.edits[id]; } else if (i.k === 'm') Object.assign(p, v.m); };
  if (key) await call({ op: 'state', trip: x.trip }).then(async (r: { items: AwayItem[] }) => { for (const i of r.items) change(i, await unpackText(i.d)); }).catch((e) => { trouble = (e as Error).message; });
  for (const i of box.values()) change(i, i.v); setLink({ state: 'away', unsent: box.size, note: key ? trouble : 'Open this page from the link in LUMA at home, or changes cannot be sent' });
  handler!.open(open); handler!.presets(); void awayFlush().catch(() => {});
};
export const awayListen = (h: Handler): void => {
  handler = h; const got = (hash: string) => { const k = /^#?([\w-]{43})$/.exec(hash)?.[1]; mem(() => { key = k ?? localStorage.getItem('luma-away-key') ?? ''; if (k) localStorage.setItem('luma-away-key', k); }); if (k) key = k; setLink({ state: 'file' }); };
  try { google.script.url.getLocation((l: { hash: string }) => got(l.hash)); } catch { got(location.hash); }
  addEventListener('online', () => void awayFlush().catch(() => {})); document.addEventListener('visibilitychange', () => { if (box.size) void awayFlush().catch(() => {}); });
};

const urls = new Map<number, string>(), part = (a: number, n: number, type = '') => file!.slice(a, a + n, type);
export const awayPlatform = (): Platform => {
  const no = async (): Promise<any> => { throw new Error('This is done in LUMA on the computer'); };
  const known: Partial<Api> = {
    presets: async () => index?.presets ?? [], updatePreset: async (id, m) => { const p = index?.presets.find((q) => q.id === id); if (p && m.favorite !== undefined) { p.favorite = m.favorite; put('f', id, { on: m.favorite }); } },
    saveEdits: async (items, label) => { const at = Date.now(); for (const i of items) { let params: Partial<Params> | null = null; if (i.params) { const { masks: _m, ...rest } = i.params; params = rest; } put('p', i.id, { at, label, params }); } },
    setMeta: async (ids, m) => { for (const id of ids) put('m', id, { at: Date.now(), m: { ...box.get(`m${id}`)?.v.m, ...m } }); },
    startExport: async (ids) => { put('x', Math.random().toString(36).slice(2, 12) + Date.now().toString(36), { at: Date.now(), ids }); await awayFlush().catch(() => {}); return 0; },
    getPrefs: async () => { try { return JSON.parse(localStorage.getItem('luma-prefs') ?? '{}'); } catch { return {}; } }, setPref: async (k, v) => { mem(() => localStorage.setItem('luma-prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('luma-prefs') ?? '{}'), [k]: v }))); },
    collections: async () => [], collectionItems: async () => [], history: async () => [], setFullscreen: async () => {},
  };
  return {
    api: new Proxy(known as Api, { get: (t, k) => (t as any)[k] ?? no }), on: () => {}, pickDest: no,
    thumb: (p: Photo) => { let u = urls.get(p.id); if (!u) { const t = index?.thumbs[p.id]; if (!t) return ''; urls.set(p.id, (u = URL.createObjectURL(part(t[0], t[1], 'image/jpeg')))); } return u; },
    image: async (p) => { const i = index?.images[p.id]; if (!i) throw new Error('This photograph is not in the file'); return decodeJpeg(part(i[0], i[1], 'image/jpeg'), JSON.parse(decodeURIComponent(i[2]))); },
    lut: async (id) => { const l = index?.luts[id]; if (!l) return null; const b = await expand(new Uint8Array(await part(l[0], l[1]).arrayBuffer())); return { size: l[2], space: l[3] as 'srgb', data: lutValues(b, l[4], l[5]) }; },
  };
};
