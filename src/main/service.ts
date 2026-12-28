/** Application core without any window: everything here also runs in the test suite. */
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { availableParallelism } from 'node:os';
import type { Params } from '../engine/params.ts';
import { PACK_LIMIT, countPacks, inside, listPacks } from './packs.ts';
import type { Events, PackList, ExportSettings, OpenResult, Photo } from '../shared/types.ts';
import { Store } from './db.ts';
import { Exporter, type GpuDevelop } from './exporter.ts';
import { Library } from './library.ts';
import { EXPORT_DIR } from './paths.ts';
import { safeName } from './render.ts';
import { scan } from './scanner.ts';
import { Thumbs } from './thumbs.ts';

export interface ServiceOptions { dataDir: string; presetDirs: string[]; exportWorker: URL; libraryWorker: URL; gpu?: GpuDevelop; emit: <K extends keyof Events>(k: K, v: Events[K]) => void }
export class Service {
  readonly store: Store; readonly library: Library; readonly exporter: Exporter; readonly thumbs: Thumbs;
  private scanCtl: AbortController | null = null; private o: ServiceOptions; private warm: AbortController | null = null; private now: { root: string; collection: number | null; ids: Set<number> | null } | null = null;
  constructor(o: ServiceOptions) {
    this.o = o; this.store = new Store(o.dataDir); this.thumbs = new Thumbs(o.dataDir, Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2))));
    this.library = new Library({ store: this.store, dir: o.dataDir, workerUrl: o.libraryWorker, roots: () => this.presetDirs(), packs: () => this.packDirs(), clean: () => this.cleanDirs(), progress: (done, total) => o.emit('presets:progress', { done, total }), changed: () => o.emit('presets:changed', null) });
    this.exporter = new Exporter(o.exportWorker, (j) => o.emit('export:update', j), o.gpu ?? null);
  }
  presetDirs(): string[] { return [...new Set([...this.o.presetDirs, ...this.store.pref<string[]>('presetDirs', [])].map((p) => resolve(p)))].filter((p) => existsSync(p)); }
  cleanDirs(): string[] { return this.store.pref<string[]>('cleanDirs', []); }
  /** The whole folder at once, one preset for each look. Packs loaded one by one from the same folder give way to it. */
  async bringPacks(on: boolean): Promise<void> {
    const base = this.store.pref<string | null>('packBase', null); if (on && (!base || !existsSync(base))) throw new Error('Choose the folder of your presets first');
    if (on) this.store.setPref('packDirs', this.packDirs().filter((p) => !inside(base!, p)));
    this.store.setPref('cleanDirs', on ? [resolve(base!)] : []); await this.library.scan(on);
  }
  packDirs(): string[] { return this.store.pref<string[]>('packDirs', []); }
  async packs(dir: string | null): Promise<PackList | null> { const base = this.store.pref<string | null>('packBase', null); if (!base) return null; if (!existsSync(base)) throw new Error(`${base} is not available`); return listPacks(base, dir ?? base, this.packDirs()); }
  setPackBase(p: string): void { this.store.setPref('packBase', resolve(p)); }
  private packPath(p: string): string { const base = this.store.pref<string | null>('packBase', null); if (!base || !inside(base, p)) throw new Error('That folder is outside the chosen one'); return resolve(p); }
  countPack(p: string): Promise<number> { return countPacks(this.packPath(p)); }
  async loadPack(p: string, on: boolean): Promise<void> {
    const now = this.packDirs(), path = on ? this.packPath(p) : resolve(p); if (on && (await countPacks(path)) > PACK_LIMIT) throw new Error('This folder has too many presets. Open it and load the packs you need.');
    this.store.setPref('packDirs', on ? [...now.filter((x) => !inside(path, x)), path] : now.filter((x) => resolve(x) !== path)); await this.library.scan();
  }
  addPresetDir(p: string): void { this.store.setPref('presetDirs', [...new Set([...this.store.pref<string[]>('presetDirs', []), resolve(p)])]); }

  /** Cached rows return immediately; the scan continues in the background and streams changes. */
  open(root: string): OpenResult {
    if (!isAbsolute(root) || !existsSync(root)) throw new Error('Folder not found');
    root = resolve(root); this.cancelScan();
    this.now = { root, collection: null, ids: null }; const rows = this.rowsIn(root), here = this.now;
    const photos = rows.map((r) => this.store.toPhoto(r, root)), before = new Set(photos.map((p) => p.id)), ctl = (this.scanCtl = new AbortController());
    void scan(root, this.store, ctl.signal, (batch, done, total) => {
      if (ctl.signal.aborted) return;
      const fresh = batch.filter((p) => !before.has(p.id)).map((p) => this.store.photo(p.id));
      this.o.emit('scan:photos', { root, photos: batch, edits: this.store.editsOf(fresh), done, total });
    }).then(({ report, ids }) => { if (ctl.signal.aborted) return; here.ids = ids; this.o.emit('scan:done', { root, report, removed: [...before].filter((id) => !ids.has(id)) }); void this.prewarm([...ids]); }).catch((e) => console.error('scan', e));
    return { root, photos, edits: this.store.editsOf(rows) };
  }
  private rowsIn(root: string): any[] {
    const prefix = root.endsWith('\\') || root.endsWith('/') ? root : root + (process.platform === 'win32' ? '\\' : '/');
    return (this.store.q('SELECT * FROM photos WHERE substr(path,1,?)=? ORDER BY path').all(prefix.length, prefix) as any[]).filter((r) => r.status !== 'pending' && !r.path.includes(EXPORT_DIR));
  }
  /** What is open on this computer right now, without reading the folder again. */
  view(): OpenResult { const n = this.now; if (!n) return { root: '', photos: [], edits: {} }; if (n.collection !== null) return this.collection(n.collection); const rows = this.rowsIn(n.root).filter((r) => !n.ids || n.ids.has(r.id)); return { root: n.root, photos: rows.map((r) => this.store.toPhoto(r, n.root)), edits: this.store.editsOf(rows) }; }
  visible(): Set<number> { const n = this.now; return n?.ids ?? new Set(this.view().photos.map((p) => p.id)); }
  cancelScan(): void { this.scanCtl?.abort(); this.warm?.abort(); }
  private async prewarm(ids: number[]): Promise<void> {
    const ctl = (this.warm = new AbortController()); let i = 0;
    await Promise.all(Array.from({ length: 3 }, async () => { while (i < ids.length && !ctl.signal.aborted) { const r = this.store.photo(ids[i++]); if (r?.status === 'ok') await this.thumbs.get(r, true, ctl.signal).catch(() => {}); } }));
  }
  openCollection(id: number): OpenResult { this.now = { root: '', collection: id, ids: null }; return this.collection(id); }
  private collection(id: number): OpenResult {
    const rows = this.store.items(id).map((p) => this.store.q('SELECT * FROM photos WHERE path=?').get(p) as any).filter((r) => r && r.status !== 'pending' && existsSync(r.path));
    return { root: '', photos: rows.map((r) => this.store.toPhoto(r, '')), edits: this.store.editsOf(rows) };
  }
  async saveEdits(items: { id: number; params: Params | null }[], label: string): Promise<void> {
    this.store.saveEdits(items, label);
    for (const id of new Set(items.map((i) => i.params?.lut?.id).filter((x): x is string => !!x))) await this.library.pin(id);
  }
  startExport(ids: number[], settings: ExportSettings, root: string): number {
    const photos: Photo[] = ids.map((id) => this.store.photo(id)).filter(Boolean).map((r) => this.store.toPhoto(r, root)).filter((p) => p.status === 'ok');
    if (!photos.length) throw new Error('Nothing to export');
    const base = root || resolve(photos[0].path, '..'), top = settings.dest && isAbsolute(settings.dest) ? settings.dest : join(base, EXPORT_DIR), dest = settings.sub?.trim() ? join(top, safeName(settings.sub.trim())) : top;
    return this.exporter.start(photos.map((photo) => { const params = this.store.edit(photo.id); return { photo, params, lut: async () => { if (!params.lut) return null; const l = await this.library.lut(params.lut.id); if (!l) throw new Error(`Look "${params.lut.name}" is no longer available`); return l; } }; }), settings, dest);
  }
  async close(): Promise<void> { this.cancelScan(); await this.library.close(); this.store.close(); }
}
