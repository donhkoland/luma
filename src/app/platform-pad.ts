/** The iPad: photographs and presets come from LUMA on the computer, over the local network. Nothing is sent anywhere else. Away from it, platform-away.ts takes over. */
import { useSyncExternalStore } from 'react';
import type { Params } from '../engine/params.ts';
import type { Api, Decoded, OpenResult, Photo } from '../shared/types.ts';
import { awayFlush, awayListen, awayPlatform, awayUnsent } from './platform-away.ts';
import type { Platform } from './platform.ts';

/** Set by the page that the Apps Script serves. */
export const AWAY = !!window.LUMA_AWAY;

export interface Link { state: 'connecting' | 'on' | 'off' | 'pair' | /** choose the file */ 'file' | 'away'; /** Edits not yet on the computer. */ unsent: number; /** Photographs waiting to be confirmed there. */ waiting: number; note?: string }
let link: Link = { state: 'connecting', unsent: 0, waiting: 0 }; const subs = new Set<() => void>();
export const setLink = (p: Partial<Link>) => { link = { ...link, ...p }; subs.forEach((f) => f()); };
export const useLink = (): Link => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => link);
const client = Math.random().toString(36).slice(2) + Date.now().toString(36);
class Gone extends Error {}
const ask = async (path: string, init?: RequestInit): Promise<Response> => {
  let r: Response; try { r = await fetch(path, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }); } catch (e) { if ((e as Error).name === 'AbortError') throw e; throw new Gone('The computer is not answering'); }
  if (r.status === 401) { setLink({ state: 'pair' }); throw new Error('This device is not paired'); } if (!r.ok) throw new Error((await r.text()) || 'The computer could not answer'); return r;
};
const post = async (path: string, v: unknown) => (await ask(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-client': client }, body: JSON.stringify(v) })).json();
export const pair = async (code: string): Promise<void> => { await post('/api/pair', { code, name: /iPhone/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? (/Mobile/.test(navigator.userAgent) ? 'Android phone' : 'Android tablet') : 'iPad' }); };

// ---- edits: kept here until the computer says it has them ----
const BOX = 'luma-unsent'; type Item = { params: Params | null; label: string };
const box = new Map<number, Item>((() => { try { return JSON.parse(localStorage.getItem(BOX) ?? '[]'); } catch { return []; } })());
const keep = () => { setLink({ unsent: box.size }); try { if (box.size) localStorage.setItem(BOX, JSON.stringify([...box])); else localStorage.removeItem(BOX); } catch { /* full: they stay in memory */ } };
export const unsent = (id: number): boolean => (AWAY ? awayUnsent(id) : box.has(id));
let sending: Promise<void> | null = null;
export const flush = (): Promise<void> => AWAY ? awayFlush() : sending ??= (async () => {
  const tried = new Set<Item>();
  for (;;) {
    const left = [...box].filter(([, i]) => !tried.has(i)); if (!left.length) return; const label = left[0][1].label, group = left.filter(([, i]) => i.label === label).slice(0, 500); group.forEach(([, i]) => tried.add(i));
    const r = await post('/api/edits', { label, items: group.map(([id, i]) => ({ id, params: i.params })) }) as { saved: number[] }, ok = new Set(r.saved);
    for (const [id, i] of group) if (ok.has(id) && box.get(id) === i) box.delete(id); keep();
  }
})().finally(() => { sending = null; });

// ---- the computer talks back ----
export type Handler = { open(r: OpenResult): void; edits(e: Record<number, Params | null>): void; meta(ids: number[], m: Partial<Photo>): void; presets(): void; job(j: { done: boolean; ok: number; bad: number; total: number }): void };
let es: EventSource | null = null, dog = 0, again = 0, on: Handler | null = null;
const down = () => { es?.close(); es = null; clearTimeout(dog); clearTimeout(again); if (link.state === 'pair') return; setLink({ state: 'off' }); again = window.setTimeout(connect, 2500); };
const alive = () => { clearTimeout(dog); dog = window.setTimeout(down, 25_000); };
const load = async () => { const r = await (await ask('/api/open')).json() as OpenResult & { waiting: number }; for (const [id, i] of box) { if (i.params) r.edits[id] = i.params; else delete r.edits[id]; } setLink({ waiting: r.waiting }); on!.open(r); };
export const connect = (): void => {
  clearTimeout(again); es?.close(); const s = es = new EventSource(`/events?c=${client}`), json = (f: (v: any) => void) => (e: MessageEvent) => { alive(); f(JSON.parse(e.data)); }; alive();
  s.addEventListener('hello', json((v) => { setLink({ state: 'on', waiting: v.waiting }); void (async () => { await flush().catch(() => {}); await load(); on!.presets(); })().catch(() => { if (es === s) down(); }); }));
  s.addEventListener('beat', json(() => {})); s.addEventListener('queue', json((v) => setLink({ waiting: v.waiting })));
  s.addEventListener('folder', json(() => void load().then(flush).catch(() => {}))); s.addEventListener('edits', json((v) => on!.edits(v))); s.addEventListener('meta', json((v) => on!.meta(v.ids, v.m))); s.addEventListener('presets', json(() => on!.presets())); s.addEventListener('job', json((v) => on!.job(v)));
  s.addEventListener('bye', () => { setLink({ state: 'pair' }); down(); });
  s.onerror = () => { if (es !== s) return; down(); void ask('/api/open').catch(() => {}); };
};
export const listen = (h: Handler): void => { if (AWAY) return awayListen(h); on = h; keep(); connect(); const wake = () => { if (document.visibilityState === 'visible' && link.state !== 'pair' && (!es || es.readyState !== 1)) connect(); }; document.addEventListener('visibilitychange', wake); addEventListener('online', wake); };

/** The numbers are wanted exactly as stored: their colour space is in the header. */
export const decodeJpeg = async (blob: Blob, head: any): Promise<Decoded> => {
  const b = await createImageBitmap(blob, { colorSpaceConversion: 'none' }), w = b.width, h = b.height, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(b, 0, 0); b.close();
  const d = g.getImageData(0, 0, w, h).data, data = new Uint8Array(w * h * 3); for (let i = 0, k = 0; i < d.length; i += 4) { data[k++] = d[i]; data[k++] = d[i + 1]; data[k++] = d[i + 2]; } c.width = c.height = 0;
  return { ...head, w, h, data };
};
/** Address of the page for working away, if the computer has it set up. */
export const awayLink = async (): Promise<string | null> => (await (await ask('/api/away')).json()).link;
export const padPlatform = (): Platform => {
  if (AWAY) return awayPlatform();
  const no = async (): Promise<any> => { throw new Error('This is done in LUMA on the computer'); }, known: Partial<Api> = {
    presets: async () => (await ask('/api/presets')).json(), updatePreset: async (id, m) => { if (m.favorite !== undefined) await post('/api/favorite', { id, on: m.favorite }); },
    saveEdits: async (items, label) => { for (const i of items) { box.delete(i.id); box.set(i.id, { params: i.params, label }); } keep(); await flush().catch((e) => { if (!(e instanceof Gone)) throw e; down(); }); },
    setMeta: async (ids, m) => { await post('/api/meta', { ids, m }); }, startExport: async (ids) => { await flush(); if (ids.some(unsent)) throw new Error('Some adjustments are not on the computer yet'); const r = await post('/api/export', { ids }); setLink({ waiting: r.waiting }); return 0; },
    getPrefs: async () => { try { return JSON.parse(localStorage.getItem('luma-prefs') ?? '{}'); } catch { return {}; } }, setPref: async (k, v) => { try { localStorage.setItem('luma-prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('luma-prefs') ?? '{}'), [k]: v })); } catch { /* private mode */ } },
    collections: async () => [], collectionItems: async () => [], history: async () => [], setFullscreen: async () => {},
  };
  return {
    api: new Proxy(known as Api, { get: (t, k) => (t as any)[k] ?? no }), on: () => {}, pickDest: no, thumb: (p) => `/thumb/${p.id}?v=${Math.round(p.mtime)}`,
    image: async (p, edge, signal): Promise<Decoded> => {
      const r = await ask(`/image/${p.id}?edge=${edge || 2560}&v=${Math.round(p.mtime)}`, { signal: signal ?? AbortSignal.timeout(60_000) }), head = JSON.parse(decodeURIComponent(r.headers.get('x-luma')!));
      return decodeJpeg(await r.blob(), head);
    },
    lut: async (id) => { const r = await ask(`/lut/${id}`), [size, space] = r.headers.get('x-luma')!.split(','); return { size: +size, space: space as 'srgb', data: new Float32Array(await r.arrayBuffer()) }; },
  };
};
