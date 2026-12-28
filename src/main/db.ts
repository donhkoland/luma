/** Local persistence. SQLite in WAL mode: a crash or power cut never loses more than the last write. */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { isDefault, sanitize, type Params } from '../engine/params.ts';
import type { Collection, HistoryEntry, Photo } from '../shared/types.ts';
import type { FileInfo } from './decode.ts';

const SCHEMA = [`
CREATE TABLE photos(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, size INTEGER, mtime REAL, status TEXT, error TEXT DEFAULT '', info TEXT, rating INTEGER DEFAULT 0, label INTEGER DEFAULT 0, flag INTEGER DEFAULT 0, edit TEXT);
CREATE TABLE history(photo INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE, seq INTEGER NOT NULL, at INTEGER, label TEXT, edit TEXT, PRIMARY KEY(photo, seq)) WITHOUT ROWID;
CREATE TABLE collections(id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL);
CREATE TABLE collection_items(collection INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE, item TEXT NOT NULL, PRIMARY KEY(collection, item)) WITHOUT ROWID;
CREATE TABLE presets(path TEXT PRIMARY KEY, id TEXT NOT NULL, size INTEGER, mtime REAL, parsed TEXT NOT NULL);
CREATE TABLE preset_user(id TEXT PRIMARY KEY, name TEXT, family TEXT, favorite INTEGER DEFAULT 0);
CREATE TABLE prefs(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`];
const HISTORY_LIMIT = 200;

export class Store {
  readonly db: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(join(dir, 'luma.db'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;');
    const v = (this.db.prepare('PRAGMA user_version').get() as any).user_version as number;
    if (v > SCHEMA.length) throw new Error('This library was created by a newer version of LUMA');
    for (let i = v; i < SCHEMA.length; i++) this.tx(() => { this.db.exec(SCHEMA[i]); this.db.exec(`PRAGMA user_version=${i + 1}`); });
  }
  q(sql: string): StatementSync { let s = this.cache.get(sql); if (!s) this.cache.set(sql, (s = this.db.prepare(sql))); return s; }
  tx<T>(f: () => T): T { this.db.exec('BEGIN IMMEDIATE'); try { const r = f(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  close(): void { this.cache.clear(); this.db.close(); }

  toPhoto(r: any, root: string): Photo {
    const i: Partial<FileInfo> = r.info ? JSON.parse(r.info) : {}, name = r.path.replace(/^.*[\\/]/, ''), rel = relative(root, dirname(r.path));
    return {
      id: r.id, path: r.path, name, folder: rel.startsWith('..') ? dirname(r.path) : rel, ext: (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase(), size: r.size, mtime: r.mtime, status: r.status, error: r.error ?? '',
      w: i.w ?? 0, h: i.h ?? 0, bits: i.bits ?? 0, profile: i.profile ?? '', raw: r.raw ?? false, camera: i.camera ?? '', lens: i.lens ?? '', iso: i.iso ?? 0, shutter: i.shutter ?? '', aperture: i.aperture ?? 0, focal: i.focal ?? 0, taken: i.taken ?? 0,
      rating: r.rating, label: r.label, flag: r.flag,
    };
  }
  photo(id: number): any { return this.q('SELECT * FROM photos WHERE id=?').get(id); }
  /** Registers a file; returns true when its metadata must be read again. */
  touch(path: string, size: number, mtime: number): { row: any; stale: boolean } {
    const old: any = this.q('SELECT * FROM photos WHERE path=?').get(path);
    if (old && old.size === size && old.mtime === mtime && old.status !== 'pending') return { row: old, stale: false };
    if (old) this.q("UPDATE photos SET size=?, mtime=?, status='pending' WHERE id=?").run(size, mtime, old.id);
    else this.q("INSERT INTO photos(path,size,mtime,status) VALUES(?,?,?,'pending')").run(path, size, mtime);
    return { row: this.q('SELECT * FROM photos WHERE path=?').get(path), stale: true };
  }
  setInfo(id: number, status: Photo['status'], info: FileInfo | null, error = ''): void { this.q('UPDATE photos SET status=?, info=?, error=? WHERE id=?').run(status, info ? JSON.stringify(info) : null, error, id); }
  setMeta(ids: number[], m: { rating?: number; label?: number; flag?: number }): void {
    this.tx(() => { for (const k of ['rating', 'label', 'flag'] as const) if (m[k] !== undefined) for (const id of ids) this.q(`UPDATE photos SET ${k}=? WHERE id=?`).run(Math.round(Number(m[k])), id); });
  }
  edit(id: number): Params { const r: any = this.q('SELECT edit FROM photos WHERE id=?').get(id); return sanitize(r?.edit ? JSON.parse(r.edit) : null); }
  editsOf(rows: any[]): Record<number, Params> { const o: Record<number, Params> = {}; for (const r of rows) if (r.edit) o[r.id] = sanitize(JSON.parse(r.edit)); return o; }
  saveEdits(items: { id: number; params: Params | null }[], label: string): void {
    this.tx(() => {
      for (const { id, params } of items) {
        const json = isDefault(params) ? null : JSON.stringify(sanitize(params)), last: any = this.q('SELECT max(seq) s FROM history WHERE photo=?').get(id), seq = (last?.s ?? 0) + 1;
        const r = this.q('UPDATE photos SET edit=? WHERE id=?').run(json, id);
        if (!r.changes) continue;
        this.q('INSERT INTO history(photo,seq,at,label,edit) VALUES(?,?,?,?,?)').run(id, seq, Date.now(), label.slice(0, 120), json);
        this.q('DELETE FROM history WHERE photo=? AND seq<=?').run(id, seq - HISTORY_LIMIT);
      }
    });
  }
  history(id: number): HistoryEntry[] { return this.q('SELECT * FROM history WHERE photo=? ORDER BY seq DESC').all(id).map((r: any) => ({ seq: r.seq, at: r.at, label: r.label, params: r.edit ? sanitize(JSON.parse(r.edit)) : null })); }

  pref<T>(key: string, fallback: T): T { const r: any = this.q('SELECT value FROM prefs WHERE key=?').get(key); if (!r) return fallback; try { return JSON.parse(r.value); } catch { return fallback; } }
  setPref(key: string, value: unknown): void { this.q('INSERT INTO prefs VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value ?? null)); }
  prefs(): Record<string, unknown> { return Object.fromEntries(this.q('SELECT key FROM prefs').all().map((r: any) => [r.key, this.pref(r.key, null)])); }

  collections(): Collection[] { return this.q('SELECT c.id,c.name,c.kind,count(i.item) count FROM collections c LEFT JOIN collection_items i ON i.collection=c.id GROUP BY c.id ORDER BY c.name COLLATE NOCASE').all() as any; }
  items(id: number): string[] { return this.q('SELECT item FROM collection_items WHERE collection=?').all(id).map((r: any) => r.item); }
  changeCollection(id: number, add: string[], remove: string[]): void {
    this.tx(() => { for (const a of add) this.q('INSERT OR IGNORE INTO collection_items VALUES(?,?)').run(id, String(a)); for (const r of remove) this.q('DELETE FROM collection_items WHERE collection=? AND item=?').run(id, String(r)); });
  }
}
