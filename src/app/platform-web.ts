/**
 * Browser host for iPhone, iPad and Android. Same interface and engine as the desktop app, within what a
 * browser allows: folders where the File System Access API exists, picked files everywhere else. Files are
 * read on the device and never uploaded; edits and presets live in IndexedDB.
 */
import { SRGB_SOURCE } from '../engine/color.ts';
import { compile, needsMaps } from '../engine/compile.ts';
import type { Lut3D } from '../engine/lut.ts';
import { MAP_EDGE, type Maps } from '../engine/maps.ts';
import { defaults, isDefault, type Params } from '../engine/params.ts';
import { classify } from '../presets/classify.ts';
import { exportPreset, parsePreset, type PngDecoder } from '../presets/parse.ts';
import { FAMILIES, type Family, type Parsed, type PresetInfo } from '../presets/types.ts';
import type { Api, Collection, Decoded, Events, ExportJob, ExportSettings, HistoryEntry, OpenResult, Photo, ScanReport } from '../shared/types.ts';
import type { Platform } from './platform.ts';
import { offload } from './render.ts';

const NO_PAD = { on: false, error: '', urls: [], code: null, until: 0, devices: [], queue: [], away: { on: false, url: '', at: 0, error: '', note: '' } };
const IMG = /\.(jpe?g|png|webp|avif|heic|heif|gif|bmp)$/i, SKIP = 'LUMA_EXPORT';
const req = <T,>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
interface PhotoRow { key: string; id: number; rating: number; label: number; flag: number; params: Params | null; history: HistoryEntry[] }
interface PresetRow { id: string; file: string; bytes: ArrayBuffer; name?: string; family?: Family; favorite?: boolean }
interface CollectionRow { id: number; name: string; kind: Collection['kind']; items: string[] }

export const webPlatform = async (): Promise<Platform> => {
  const open = indexedDB.open('luma', 1);
  open.onupgradeneeded = () => { const d = open.result; d.createObjectStore('photos', { keyPath: 'key' }); d.createObjectStore('presets', { keyPath: 'id' }); d.createObjectStore('prefs'); d.createObjectStore('collections', { keyPath: 'id' }); };
  const db = await req(open), store = (n: string, w = false) => db.transaction(n, w ? 'readwrite' : 'readonly').objectStore(n);
  void navigator.storage?.persist?.();
  const listeners = new Map<string, ((v: any) => void)[]>(), emit = <K extends keyof Events>(k: K, v: Events[K]) => listeners.get(k)?.forEach((f) => f(v));

  // ---- photographs ----
  const files = new Map<number, File>(), photos = new Map<number, Photo>(), urls = new Map<number, Promise<string>>(), rows = new Map<number, PhotoRow>();
  let nextId = Math.max(0, ...(await req(store('photos').getAll() as IDBRequest<PhotoRow[]>)).map((r) => r.id)), run = 0, picked: { root: string; list: () => AsyncIterable<{ file: File; folder: string }> } | null = null;
  const save = (r: PhotoRow) => req(store('photos', true).put(r));
  const choose = (accept: string, multiple = true) => new Promise<File[]>((ok) => { const i = document.createElement('input'); i.type = 'file'; i.multiple = multiple; if (accept) i.accept = accept; i.onchange = () => ok([...(i.files ?? [])]); i.oncancel = () => ok([]); i.click(); });
  async function* walk(d: any, folder = ''): AsyncGenerator<{ file: File; folder: string }> { for await (const e of d.values()) { if (e.kind === 'file' && IMG.test(e.name)) yield { file: await e.getFile(), folder }; else if (e.kind === 'directory' && e.name !== SKIP && !e.name.startsWith('.')) yield* walk(e, folder ? `${folder}/${e.name}` : e.name); } }
  const bitmap = async (f: File, edge: number): Promise<{ b: ImageBitmap; w: number; h: number }> => { const full = await createImageBitmap(f, { colorSpaceConversion: 'default', imageOrientation: 'from-image' }), w = full.width, h = full.height, k = edge ? Math.min(1, edge / Math.max(w, h)) : 1; if (k >= 1) return { b: full, w, h }; const b = await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: 'high' }); full.close(); return { b, w, h }; };
  const canvasOf = (b: ImageBitmap) => { const c = new OffscreenCanvas(b.width, b.height), g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(b, 0, 0); return { c, g }; };
  const image = async (p: Photo, edge: number): Promise<Decoded> => {
    const f = files.get(p.id); if (!f) throw new Error('Open this photograph again to continue'); const { b, w: fullW, h: fullH } = await bitmap(f, edge), { g } = canvasOf(b), w = b.width, h = b.height, d = g.getImageData(0, 0, w, h).data; b.close();
    const data = new Uint8Array(w * h * 3); for (let i = 0, k = 0; i < d.length; i += 4) { data[k++] = d[i]; data[k++] = d[i + 1]; data[k++] = d[i + 2]; }
    return { data, w, h, fullW, fullH, space: SRGB_SOURCE };
  };
  let lane: Promise<unknown> = Promise.resolve();
  const thumb = (p: Photo) => { let u = urls.get(p.id); if (!u) { u = lane.then(async () => { const { b } = await bitmap(files.get(p.id)!, 512), { c } = canvasOf(b); b.close(); return URL.createObjectURL(await c.convertToBlob({ type: 'image/jpeg', quality: 0.86 })); }); lane = u.catch(() => {}); urls.set(p.id, u); } return u; };
  const scan = async (root: string, list: AsyncIterable<{ file: File; folder: string }>) => {
    const me = ++run, t0 = performance.now(), rep: ScanReport = { folder: root, total: 0, folders: 0, bytes: 0, ms: 0, formats: {}, profiles: {}, cameras: {}, minMP: Infinity, maxMP: 0, raw: 0, unsupported: 0, errors: 0, edited: 0, from: 0, to: 0 }, dirs = new Set<string>();
    for await (const { file, folder } of list) {
      if (me !== run) return;
      const key = `${folder}/${file.name}|${file.size}|${file.lastModified}`, old = await req(store('photos').get(key) as IDBRequest<PhotoRow | undefined>), row: PhotoRow = old ?? { key, id: ++nextId, rating: 0, label: 0, flag: 0, params: null, history: [] };
      const p: Photo = { id: row.id, path: key, name: file.name, folder, ext: file.name.split('.').pop()!.toLowerCase(), size: file.size, mtime: file.lastModified, status: 'pending', error: '', w: 0, h: 0, bits: 8, profile: 'sRGB view', raw: false, camera: '', lens: '', iso: 0, shutter: '', aperture: 0, focal: 0, taken: 0, rating: row.rating, label: row.label, flag: row.flag as Photo['flag'] };
      try { const b = await createImageBitmap(file, { imageOrientation: 'from-image' }); p.w = b.width; p.h = b.height; b.close(); p.status = 'ok'; } catch { p.status = 'unsupported'; p.error = 'This browser cannot decode the file'; rep.unsupported++; }
      if (me !== run) return;
      files.set(p.id, file); photos.set(p.id, p); rows.set(p.id, row); if (!old) await save(row);
      rep.total++; rep.bytes += p.size; dirs.add(folder); rep.formats[p.ext.toUpperCase()] = (rep.formats[p.ext.toUpperCase()] ?? 0) + 1; if (row.params) rep.edited++; if (p.w) { const mp = (p.w * p.h) / 1e6; rep.minMP = Math.min(rep.minMP, mp); rep.maxMP = Math.max(rep.maxMP, mp); }
      emit('scan:photos', { root, photos: [p], edits: row.params ? { [p.id]: row.params } : {}, done: rep.total, total: rep.total });
    }
    if (!Number.isFinite(rep.minMP)) rep.minMP = 0; rep.folders = dirs.size; rep.ms = performance.now() - t0; emit('scan:done', { root, report: rep, removed: [] });
  };

  // ---- presets ----
  const png: PngDecoder = async (bytes) => { const b = await createImageBitmap(new Blob([bytes as BlobPart]), { colorSpaceConversion: 'none' }), { g } = canvasOf(b), d = g.getImageData(0, 0, b.width, b.height).data, rgb = new Uint8Array(b.width * b.height * 3); for (let i = 0, k = 0; i < d.length; i += 4) { rgb[k++] = d[i]; rgb[k++] = d[i + 1]; rgb[k++] = d[i + 2]; } return { w: b.width, h: b.height, rgb, max: 255 }; };
  const presets = new Map<string, PresetInfo>(), tables = new Map<string, Lut3D>(), presetRows = new Map<string, PresetRow>();
  const addRow = async (r: PresetRow) => {
    const p: Parsed = await parsePreset(r.file, new Uint8Array(r.bytes), png), own = r.file.endsWith('.luma'); if (p.lut) tables.set(r.id, p.lut); presetRows.set(r.id, r);
    presets.set(r.id, { id: r.id, path: r.file, file: r.file, name: r.name || p.name, pack: own ? 'My presets' : 'Imported', format: p.format, kind: p.kind, family: r.family ?? (own ? (FAMILIES.includes(p.group as Family) ? (p.group as Family) : 'Custom') : classify(r.file, p)), favorite: !!r.favorite, own: true, params: p.params, lutId: p.lut ? r.id : null, lutAmount: p.lutAmount ?? 100, fidelity: p.fidelity, report: p.report, note: p.note ?? '', variantOf: null, duplicateOf: null, usable: !!p.lut || Object.keys(p.params).length > 0 });
  };
  for (const r of await req(store('presets').getAll() as IDBRequest<PresetRow[]>)) await addRow(r).catch(() => {});
  const keep = async (file: string, bytes: ArrayBuffer): Promise<string | null> => { const id = [...new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 20); if (presets.has(id)) return null; const r: PresetRow = { id, file, bytes }; await req(store('presets', true).put(r)); await addRow(r); return id; };
  const download = (b: Blob, name: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };

  // ---- export: engine on a worker, sRGB, one photograph at a time ----
  let jobs = 0, exporting: Promise<void> = Promise.resolve(); const stopped = new Set<number>();
  const startExport = (ids: number[], s: ExportSettings): number => {
    const id = ++jobs, job: ExportJob = { id, created: Date.now(), dest: 'Browser downloads', settings: s, done: false, items: ids.map((i) => ({ photoId: i, name: photos.get(i)!.name, status: 'queued', progress: 0 })) }, push = () => emit('export:update', { ...job, items: job.items.map((x) => ({ ...x })) }), edits = new Map(ids.map((i) => [i, structuredClone(rows.get(i)?.params ?? defaults())]));
    push(); exporting = exporting.then(async () => {
      for (const [n, item] of job.items.entries()) {
        if (stopped.has(id)) { item.status = 'cancelled'; continue; } item.status = 'running'; push();
        try {
          const p = photos.get(item.photoId)!, params = edits.get(p.id)!, lut = params.lut ? tables.get(params.lut.id) ?? null : null; if (params.lut && !lut) throw new Error(`Look "${params.lut.name}" is no longer available`);
          let maps: Maps | null = null; if (needsMaps(params)) { const m = await image(p, MAP_EDGE); maps = await offload<Maps>({ op: 'maps', data: m.data, w: m.w, h: m.h, space: m.space }); }
          const d = await image(p, 0), r = await offload<{ data: Uint8ClampedArray<ArrayBuffer>; w: number; h: number }>({ op: 'develop', data: d.data, w: d.w, h: d.h, space: d.space, c: compile(params, lut), maps, o: { out: 'srgb', crop: params.crop, scale: 1 }, sharpen: s.resize === 'original' ? [0, 0.35, 0.7, 1.1][s.sharpen] : 0 });
          let c = new OffscreenCanvas(r.w, r.h); c.getContext('2d')!.putImageData(new ImageData(r.data, r.w, r.h), 0, 0);
          const k = s.resize === 'long' ? s.edge / Math.max(r.w, r.h) : s.resize === 'short' ? s.edge / Math.min(r.w, r.h) : s.resize === 'custom' ? Math.min(s.width / r.w, s.height / r.h) : 1;
          if (k < 1) { const w = Math.max(1, Math.round(r.w * k)), h = Math.max(1, Math.round(r.h * k)), b = await createImageBitmap(c, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }); c = new OffscreenCanvas(w, h); c.getContext('2d')!.drawImage(b, 0, 0); }
          const type = `image/${s.format === 'png' || s.format === 'webp' ? s.format : 'jpeg'}`, b = await c.convertToBlob({ type, quality: s.quality / 100 }); if (b.type !== type) throw new Error('This browser cannot write the chosen format');
          const t = new Date(p.taken || p.mtime), z = (v: number) => String(v).padStart(2, '0'), name = `${(s.naming || '{name}').replace(/\{(\w+)\}/g, (m, q) => ({ name: p.name.replace(/\.[^.]+$/, ''), seq: String(n + 1).padStart(4, '0'), date: `${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())}`, rating: String(p.rating) } as Record<string, string>)[q] ?? m).replace(/[\\/:*?"<>|]/g, '_')}.${type === 'image/jpeg' ? 'jpg' : s.format}`;
          if (stopped.has(id)) { item.status = 'cancelled'; continue; } download(b, name); item.status = 'done'; item.progress = 1; item.out = name;
        } catch (e) { item.status = 'error'; item.error = (e as Error).message; } push();
      }
      job.done = true; push();
    }); return id;
  };

  const col = async () => req(store('collections').getAll() as IDBRequest<CollectionRow[]>), pref = (k: string, v: unknown) => req(store('prefs', true).put(v, k));
  const upCol = async (id: number, f: (c: CollectionRow) => void) => { const c = await req(store('collections').get(id) as IDBRequest<CollectionRow | undefined>); if (c) { f(c); await req(store('collections', true).put(c)); } };
  const presetRow = async (id: string, f: (r: PresetRow) => void) => { const r = presetRows.get(id); if (!r) throw new Error('Preset not found'); f(r); await req(store('presets', true).put(r)); await addRow(r); emit('presets:changed', null); };
  const api: Api = {
    info: async () => ({ version: __VERSION__, platform: 'web', dataDir: 'This browser', presetDirs: [], web: true }),
    pickFolder: async () => {
      const dir = (window as any).showDirectoryPicker;
      if (dir) { try { const h = await dir.call(window, { mode: 'read' }); picked = { root: h.name, list: () => walk(h) }; await pref('handle', h); return h.name; } catch (e) { if ((e as Error).name === 'AbortError') return null; throw e; } }
      const l = await choose('image/*'); if (!l.length) return null; picked = { root: 'Photographs', list: async function* () { for (const file of l) yield { file, folder: '' }; } }; return 'Photographs';
    },
    openFolder: async (path): Promise<OpenResult> => {
      if (picked?.root !== path) { const h: any = await req(store('prefs').get('handle')); if (!h || h.name !== path) throw new Error('Choose the folder again to continue'); if ((await h.queryPermission({ mode: 'read' })) !== 'granted' && (await h.requestPermission({ mode: 'read' }).catch(() => 'denied')) !== 'granted') throw new Error('Allow access to the folder to continue'); picked = { root: h.name, list: () => walk(h) }; }
      for (const u of urls.values()) void u.then(URL.revokeObjectURL, () => {}); urls.clear(); files.clear(); photos.clear(); const src = picked; setTimeout(() => void scan(path, src.list()), 0); return { root: path, photos: [], edits: {} };
    },
    cancelScan: async () => { run++; },
    setMeta: async (ids, m) => { for (const i of ids) { const r = rows.get(i); if (r) { Object.assign(r, m); Object.assign(photos.get(i) ?? {}, m); await save(r); } } },
    saveEdits: async (items, label) => { for (const { id, params } of items) { const r = rows.get(id); if (r) { r.params = isDefault(params) ? null : params; r.history = [{ seq: (r.history[0]?.seq ?? 0) + 1, at: Date.now(), label, params: r.params }, ...r.history].slice(0, 100); await save(r); } } },
    history: async (id) => rows.get(id)?.history ?? [], presets: async () => [...presets.values()],
    importPresets: async () => { let n = 0; for (const f of await choose('')) if (/\.(xmp|lrtemplate|dcp|cube|3dl|look|mga|acv|icc|icm|luma|dng|png)$/i.test(f.name) && (await keep(f.name, await f.arrayBuffer()))) n++; emit('presets:changed', null); return n; },
    rescanPresets: async () => {}, packs: async () => null, choosePacks: async () => null, countPack: async () => 0, loadPack: async () => {}, bringPacks: async () => {}, presetPacks: async () => ({ packs: [], brought: false }), hidePack: async () => {}, updatePreset: (id, m) => presetRow(id, (r) => Object.assign(r, m)),
    savePreset: async (name, family, params) => { const lut = params.lut ? tables.get(params.lut.id) ?? null : null; if (params.lut && !lut) throw new Error('The table used by this edit is not available'); const id = await keep(`${name}.luma`, new TextEncoder().encode(exportPreset(name, family, params, lut)).buffer as ArrayBuffer); emit('presets:changed', null); return id ?? ''; },
    deletePreset: async (id) => { await req(store('presets', true).delete(id)); presets.delete(id); emit('presets:changed', null); },
    exportPreset: async (ids) => { for (const id of ids) { const p = presets.get(id)!, lut = p.lutId ? tables.get(p.lutId)! : null; download(new Blob([exportPreset(p.name, p.family, { ...p.params, ...(lut ? { lut: { id: p.lutId!, name: p.name, amount: p.lutAmount } } : {}) }, lut)]), `${p.name.replace(/[\\/:*?"<>|]/g, '_')}.luma`); } return ids.length; },
    exportInventory: async () => { download(new Blob(['\ufeffName,Format,Family,Fidelity\r\n' + [...presets.values()].map((p) => [p.name, p.format, p.family, p.fidelity].map((v) => `"${v.replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`).join(',')).join('\r\n')]), 'LUMA preset inventory.csv'); return 'LUMA preset inventory.csv'; },
    collections: async () => (await col()).map((c) => ({ id: c.id, name: c.name, kind: c.kind, count: c.items.length })), createCollection: async (name, kind) => { const id = Math.max(0, ...(await col()).map((c) => c.id)) + 1; await req(store('collections', true).put({ id, name: name.trim() || 'Untitled', kind, items: [] })); return id; },
    renameCollection: (id, name) => upCol(id, (c) => { c.name = name.trim() || c.name; }), deleteCollection: async (id) => { await req(store('collections', true).delete(id)); }, collectionItems: async (id) => (await col()).find((c) => c.id === id)?.items ?? [],
    changeCollection: (id, add, remove) => upCol(id, (c) => { c.items = [...new Set([...c.items, ...add])].filter((x) => !remove.includes(x)); }),
    openCollection: async (id) => { const items = new Set((await col()).find((c) => c.id === id)?.items), l = [...photos.values()].filter((p) => items.has(p.path)); return { root: picked?.root ?? '', photos: l, edits: Object.fromEntries(l.flatMap((p) => { const e = rows.get(p.id)?.params; return e ? [[p.id, e]] : []; })) }; },
    getPrefs: async () => { const s = store('prefs'), [k, v] = await Promise.all([req(s.getAllKeys()), req(s.getAll())]); return Object.fromEntries(k.map((x, i) => [x, v[i]]).filter(([x]) => x !== 'handle')); }, setPref: async (k, v) => { await pref(k, v); },
    startExport: async (ids, s) => startExport(ids, s), cancelExport: async (id) => { stopped.add(id); }, reveal: async () => {},
    padState: async () => NO_PAD, padSet: async () => NO_PAD, padPairing: async () => NO_PAD, padForget: async () => NO_PAD, padAnswer: async () => {}, awayScript: async () => {}, awaySet: async () => NO_PAD, awayCheck: async () => NO_PAD,
    setFullscreen: async (on) => { if (on) await document.documentElement.requestFullscreen?.().catch(() => {}); else if (document.fullscreenElement) await document.exitFullscreen(); },
  };
  return { api, on: (k, f) => { listeners.set(k, [...(listeners.get(k) ?? []), f as (v: any) => void]); }, thumb, image, lut: async (id) => tables.get(id) ?? null, pickDest: async () => null };
};
