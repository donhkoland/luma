/** Preset library: indexes folders in place, never moves or edits the files it finds. */
import { Worker } from 'node:worker_threads';
import { access, copyFile, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import type { Params } from '../engine/params.ts';
import { HIDDEN_BY_DEFAULT, cleanFiles, packOf, partOf, tidyName, tidyPack } from '../presets/clean.ts';
import { classify, variantKey, variantRank } from '../presets/classify.ts';
import { PRESET_EXT, exportPreset } from '../presets/parse.ts';
import { FAMILIES, type Family, type PackInfo, type Parsed, type PresetInfo } from '../presets/types.ts';
import type { LutPayload } from '../shared/types.ts';
import { PACK_EXT, inside } from './packs.ts';
import type { Store } from './db.ts';
import { safeName, writeNew } from './render.ts';

interface Reply { n: number; id?: string; info?: Omit<Parsed, 'lut'>; lut?: LutPayload | null; error?: string }
class ParserPool {
  private workers: Worker[] = []; private seq = 0; private next = 0; private url: URL; private size: number;
  private waiting = new Map<number, (r: Reply) => void>();
  constructor(url: URL, size: number) { this.url = url; this.size = size; }
  parse(path: string, tables: boolean): Promise<Reply> {
    if (this.workers.length < this.size) {
      const w = new Worker(this.url); w.unref(); this.workers.push(w);
      w.on('message', (r: Reply) => { this.waiting.get(r.n)?.(r); this.waiting.delete(r.n); });
      w.on('error', (e) => { for (const [n, f] of this.waiting) f({ n, error: e.message }); this.waiting.clear(); this.workers = this.workers.filter((x) => x !== w); });
    }
    const n = ++this.seq, w = this.workers[this.next++ % this.workers.length];
    return new Promise((ok) => { this.waiting.set(n, ok); w.postMessage({ n, path, tables }); });
  }
  async close() { await Promise.all(this.workers.map((w) => w.terminate())); this.workers = []; }
}

/** Raise when the parser changes, so files are read again instead of trusting the stored result. */
const PARSER = 3;
export class Library {
  readonly ownDir: string; private lutDir: string;
  private list: PresetInfo[] = []; private byId = new Map<string, PresetInfo>();
  private luts = new Map<string, LutPayload>(); private tables: ParserPool; private scanning: Promise<void> | null = null; private again = false;
  private store: Store; private workerUrl: URL; private roots: () => string[]; private packs: () => string[]; private clean: () => string[]; private info: PackInfo[] = []; private progress: (d: number, t: number) => void; private changed: () => void;
  constructor(o: { store: Store; dir: string; workerUrl: URL; roots: () => string[]; packs?: () => string[]; /** Big folders brought in tidy: one file for each look. */ clean?: () => string[]; progress: (d: number, t: number) => void; changed: () => void }) {
    this.store = o.store; this.workerUrl = o.workerUrl; this.roots = o.roots; this.packs = o.packs ?? (() => []); this.clean = o.clean ?? (() => []); this.progress = o.progress; this.changed = o.changed;
    this.ownDir = join(o.dir, 'presets'); this.lutDir = join(o.dir, 'luts'); this.tables = new ParserPool(o.workerUrl, 2);
    this.rebuild();
  }
  all(): PresetInfo[] { return this.list; }
  packList(): PackInfo[] { return this.info; }
  hidden(): string[] { return this.store.pref<string[]>('hiddenPacks', HIDDEN_BY_DEFAULT); }
  /** Off the list, not off the disk. Photographs that use the pack keep their look. */
  hide(names: string[], on: boolean): void { const h = new Set(this.hidden()); for (const n of names) if (on) h.add(n); else h.delete(n); this.store.setPref('hiddenPacks', [...h]); this.rebuild(); this.changed(); }
  async close() { await this.tables.close(); }

  private deep = false;
  /** Tidy folders are read once and then only on request, so starting LUMA never waits for a big disk. */
  scan(deep = false): Promise<void> {
    this.deep ||= deep; if (this.scanning) { this.again = true; return this.scanning; }
    return (this.scanning = (async () => { do { this.again = false; await this.doScan(); } while (this.again); })().finally(() => { this.scanning = null; }));
  }
  private async doScan() {
    await mkdir(this.ownDir, { recursive: true });
    if (this.store.pref<number>('parser', 0) !== PARSER) { this.store.q('DELETE FROM presets').run(); this.store.setPref('parser', PARSER); }
    const files: string[] = [], roots = [...new Set([...this.roots(), this.ownDir].map((r) => resolve(r)))];
    const packs = this.packs().map((r) => resolve(r)), offline = packs.filter((p) => !existsSync(p));
    const walk = async (d: string, depth: number, ext = PRESET_EXT): Promise<void> => { for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) { const p = join(d, e.name); if (e.isDirectory() && depth < 24) await walk(p, depth + 1, ext); else if (e.isFile() && ext.test(e.name)) files.push(p); } };
    for (const r of roots) await walk(r, 0); for (const r of packs) await walk(r, 0, PACK_EXT);
    const known = new Map(this.store.q('SELECT path,size,mtime FROM presets').all().map((r: any) => [r.path, r])), clean = this.clean().map((r) => resolve(r)), deep = this.deep; this.deep = false; offline.push(...clean.filter((p) => !existsSync(p)));
    const settled = new Set<string>();
    for (const r of clean) { const had = [...known.keys()].filter((p) => inside(r, p as string)) as string[]; if (had.length && !deep) { had.forEach((p) => { files.push(p); settled.add(p); }); continue; } const n = files.length; await walk(r, 0, PACK_EXT); const found = files.splice(n).map((p) => relative(r, p)); files.push(...cleanFiles(found, process.env.LUMA_CAMERA || undefined).map((p) => join(r, p))); }
    files.splice(0, files.length, ...new Set(files));
    const seen = new Set(files), stale: { path: string; size: number; mtime: number }[] = [];
    for (const path of files) { if (settled.has(path)) continue; const s = await stat(path).catch(() => null), k: any = known.get(path); if (s && !(k && k.size === s.size && k.mtime === s.mtimeMs)) stale.push({ path, size: s.size, mtime: s.mtimeMs }); }
    const gone = [...known.keys()].filter((p) => !seen.has(p as string) && !offline.some((o) => inside(o, p as string))); // a disconnected disk is not a deleted pack
    if (gone.length) this.store.tx(() => { for (const p of gone) this.store.q('DELETE FROM presets WHERE path=?').run(p as string); });
    if (stale.length) {
      const pool = new ParserPool(this.workerUrl, 6); let i = 0, done = 0, buffer: any[][] = [];
      const flush = () => { const b = buffer; buffer = []; this.store.tx(() => { for (const r of b) this.store.q('INSERT OR REPLACE INTO presets VALUES(?,?,?,?,?)').run(...(r as [string, string, number, number, string])); }); };
      await Promise.all(Array.from({ length: 6 }, async () => {
        while (i < stale.length) { const f = stale[i++], r = await pool.parse(f.path, false); if (r.id) buffer.push([f.path, r.id, f.size, f.mtime, JSON.stringify(r.info)]); if (buffer.length >= 100) flush(); if (++done % 20 === 0) this.progress(done, stale.length); }
      }));
      flush(); await pool.close(); this.progress(stale.length, stale.length);
    }
    if (stale.length || gone.length || !this.list.length) { this.rebuild(); this.changed(); }
  }

  /** Assemble the library view: user overrides, exact duplicates, equivalent formats, referenced looks. */
  rebuild(): void {
    const user = new Map(this.store.q('SELECT * FROM preset_user').all().map((r: any) => [r.id, r])), packs = this.packs().map((r) => resolve(r)), clean = this.clean().map((r) => resolve(r)), roots = [...packs, ...this.roots(), this.ownDir, ...clean].map((r) => resolve(r)), off = new Set(this.hidden()), count = new Map<string, PackInfo>();
    const rows = this.store.q('SELECT * FROM presets ORDER BY path').all() as any[], first = new Map<string, string>(), groups = new Map<string, PresetInfo[]>(), uuids = new Map<string, string>(), refs: [PresetInfo, string][] = [];
    const list: PresetInfo[] = [], copies = new Map<string, number>();
    for (const r of rows) {
      const p: Omit<Parsed, 'lut'> = JSON.parse(r.parsed), root = roots.find((x) => r.path.startsWith(x + sep)) ?? '', own = root === resolve(this.ownDir), rel = relative(root, r.path), dup = first.get(r.id) ?? null;
      const tidy = clean.includes(root), base = own ? 'My presets' : packs.includes(root) ? basename(root) : tidy ? packOf(rel) : rel.includes(sep) ? rel.split(sep)[0] : basename(root), pack = own || tidy ? base : tidyPack(base), usable = p.hasLut || Object.keys(p.params).length > 0;
      const c = count.get(pack) ?? { name: pack, looks: 0, files: 0, hidden: off.has(pack), clean: tidy }; c.files++; count.set(pack, c); if (off.has(pack)) { if (usable && !dup) c.looks++; if (p.hasLut && p.uuid) uuids.set(p.uuid.toUpperCase(), r.id); continue; }
      const n = copies.get(r.id) ?? 0; copies.set(r.id, n + 1); if (!own) p.name = tidyName(p.name, rel); const where = `${pack}/${tidy ? partOf(rel) : rel}`;
      const u: any = user.get(r.id), info: PresetInfo = {
        id: dup ? `${r.id}~${n}` : r.id, path: r.path, file: rel, name: u?.name || p.name, pack, format: p.format, kind: p.kind,
        family: (u?.family && FAMILIES.includes(u.family) ? u.family : own && FAMILIES.includes(p.group as Family) ? p.group : own ? 'Custom' : classify(where, p as Parsed)) as Family, favorite: !!u?.favorite, own, params: p.params,
        lutId: p.hasLut ? r.id : null, lutAmount: p.lutAmount ?? 100, fidelity: p.fidelity, report: p.report, note: p.note ?? '', variantOf: null, duplicateOf: dup, usable,
      };
      if (!dup) first.set(r.id, r.id);
      if (p.hasLut && p.uuid) uuids.set(p.uuid.toUpperCase(), r.id);
      if (p.lookRef) { refs.push([info, p.lookRef.uuid.toUpperCase()]); info.lutAmount = p.lookRef.amount; }
      list.push(info);
      if (!dup) { const k = variantKey(info.pack, p as Parsed); groups.set(k, [...(groups.get(k) ?? []), info]); }
    }
    const amounts = new Map(list.map((p) => [p.id, p.lutAmount]));
    for (const [p, uuid] of refs) {
      const id = uuids.get(uuid);
      if (id) { p.lutId = id; p.lutAmount = (p.lutAmount * (amounts.get(id) ?? 100)) / 100; p.usable = true; p.report = [...p.report, { setting: 'Linked look', value: 'found in library', status: 'faithful', note: 'Table loaded from the companion profile' }]; if (p.fidelity === 'unsupported') p.fidelity = 'partial'; }
      else { p.report = [...p.report, { setting: 'Linked look', value: uuid, status: 'unsupported', note: 'The profile this preset points to is not in the library' }]; if (p.fidelity === 'faithful') p.fidelity = 'partial'; }
    }
    for (const g of groups.values()) { g.sort((a, b) => variantRank(a) - variantRank(b) || a.path.localeCompare(b.path)); for (const v of g.slice(1)) v.variantOf = g[0].id; }
    for (const p of list) if (p.usable && !p.duplicateOf && !p.variantOf) count.get(p.pack)!.looks++;
    this.info = [...count.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    this.list = list; this.byId = new Map(list.map((p) => [p.id, p]));
  }

  async lut(id: string): Promise<LutPayload | null> {
    if (!/^[\da-f]{20}$/.test(id)) return null;
    const hit = this.luts.get(id);
    if (hit) { this.luts.delete(id); this.luts.set(id, hit); return hit; }
    let lut: LutPayload | null = null;
    const cached = await readFile(join(this.lutDir, `${id}.bin`)).catch(() => null);
    if (cached && cached.length > 8) { const size = cached.readUInt32LE(0); if (cached.length === 8 + size ** 3 * 12) lut = { size, space: cached.readUInt32LE(4) ? 'work' : 'srgb', data: new Float32Array(cached.buffer.slice(cached.byteOffset + 8, cached.byteOffset + cached.length)) }; }
    if (!lut) for (const r of this.store.q('SELECT path FROM presets WHERE id=?').all(id) as any[]) { const p = await this.tables.parse(r.path, true); if (p.lut && p.id === id) { lut = p.lut; break; } }
    if (lut) { this.luts.set(id, lut); if (this.luts.size > 64) this.luts.delete(this.luts.keys().next().value!); }
    return lut;
  }
  /** Keep a private copy of tables that edits rely on, so moving a preset never changes a photograph. */
  async pin(id: string): Promise<void> {
    const path = join(this.lutDir, `${id}.bin`);
    if (existsSync(path)) return;
    const l = await this.lut(id); if (!l) return;
    await mkdir(this.lutDir, { recursive: true });
    const h = Buffer.alloc(8); h.writeUInt32LE(l.size, 0); h.writeUInt32LE(l.space === 'work' ? 1 : 0, 4);
    await writeFile(path, Buffer.concat([h, new Uint8Array(l.data.buffer, l.data.byteOffset, l.data.byteLength)]), { flag: 'wx' }).catch(() => {});
  }

  update(id: string, m: { name?: string; family?: string; favorite?: boolean }): void {
    const key = id.replace(/~\d+$/, '');
    if (!this.byId.has(id)) throw new Error('Preset not found');
    this.store.q('INSERT OR IGNORE INTO preset_user(id) VALUES(?)').run(key);
    if (m.name !== undefined) this.store.q('UPDATE preset_user SET name=? WHERE id=?').run(m.name.trim() || null, key);
    if (m.family !== undefined && FAMILIES.includes(m.family as Family)) this.store.q('UPDATE preset_user SET family=? WHERE id=?').run(m.family, key);
    if (m.favorite !== undefined) this.store.q('UPDATE preset_user SET favorite=? WHERE id=?').run(m.favorite ? 1 : 0, key);
    this.rebuild(); this.changed();
  }
  async save(name: string, family: string, params: Partial<Params>): Promise<string> {
    const lut = params.lut ? await this.lut(params.lut.id) : null;
    if (params.lut && !lut) throw new Error('The table used by this edit is not available');
    const path = await writeNew(this.ownDir, safeName(name), '.luma', Buffer.from(exportPreset(name, family, params, lut)));
    await this.scan(); return this.list.find((p) => p.path === path)?.id ?? '';
  }
  async import(paths: string[]): Promise<number> {
    const dir = join(this.ownDir, 'Imported'); await mkdir(dir, { recursive: true }); let n = 0;
    for (const p of paths) {
      if (!PRESET_EXT.test(p)) continue;
      for (let i = 0; i < 1000; i++) { const to = join(dir, `${basename(p, extname(p))}${i ? `-${i + 1}` : ''}${extname(p)}`); try { await copyFile(p, to, constants.COPYFILE_EXCL); n++; break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; } }
    }
    await this.scan(); return n;
  }
  /** Only presets created or imported inside LUMA can be deleted. The photographer's own folders are read-only. */
  async remove(id: string): Promise<void> {
    const p = this.byId.get(id);
    if (!p?.own || !resolve(p.path).startsWith(resolve(this.ownDir) + sep)) throw new Error('Original preset files are never deleted');
    await unlink(p.path); await this.scan();
  }
  async exportTo(ids: string[], dir: string): Promise<number> {
    let n = 0;
    for (const id of ids) { const p = this.byId.get(id); if (!p?.usable) continue; const lut = p.lutId ? await this.lut(p.lutId) : null; await writeNew(dir, safeName(p.name), '.luma', Buffer.from(exportPreset(p.name, p.family, { ...p.params, ...(lut ? { lut: { id: p.lutId!, name: p.name, amount: p.lutAmount } } : {}) }, lut))); n++; }
    return n;
  }
  inventoryCsv(): string {
    const q = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; }, by = (p: PresetInfo, s: string) => p.report.filter((r) => r.status === s).map((r) => `${r.setting}: ${r.value}`).join(' | ');
    return '\ufeff' + [['Name', 'Pack', 'File', 'Format', 'Family', 'Fidelity', 'Faithful', 'Partial', 'Not supported', 'Relation', 'Note'].map(q).join(','), ...this.list.map((p) => [p.name, p.pack, p.file, p.format, p.family, p.fidelity, by(p, 'faithful'), by(p, 'partial'), by(p, 'unsupported'), p.duplicateOf ? 'identical file' : p.variantOf ? 'same look, other format or camera' : '', p.note].map(q).join(','))].join('\r\n');
  }
  async available(path: string): Promise<boolean> { return access(path).then(() => true, () => false); }
}
