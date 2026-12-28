/** Folder scan: names first, metadata after, always in small batches so the grid is usable at once. */
import { readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { EXPORT_DIR } from './paths.ts';
import { KNOWN_UNSUPPORTED, RASTER, RAW, readInfo } from './decode.ts';
import type { Store } from './db.ts';
import type { Photo, ScanReport } from '../shared/types.ts';

export interface FoundFile { path: string; size: number; mtime: number }
export async function* walk(dir: string, signal: AbortSignal, depth = 0): AsyncGenerator<FoundFile[]> {
  if (signal.aborted) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []), files: FoundFile[] = [];
  await Promise.all(entries.filter((e) => e.isFile() && !e.name.startsWith('._')).map(async (e) => {
    const x = extname(e.name).toLowerCase(); if (!RASTER.has(x) && !RAW.has(x) && !KNOWN_UNSUPPORTED.has(x)) return;
    const path = join(dir, e.name), s = await stat(path).catch(() => null); if (s) files.push({ path, size: s.size, mtime: s.mtimeMs });
  }));
  if (files.length) yield files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  if (depth < 32) for (const e of entries) if (e.isDirectory() && e.name !== EXPORT_DIR && !e.name.startsWith('.') && e.name !== '$RECYCLE.BIN') yield* walk(join(dir, e.name), signal, depth + 1);
}

export const scan = async (root: string, store: Store, signal: AbortSignal, emit: (photos: Photo[], done: number, total: number) => void): Promise<{ report: ScanReport; ids: Set<number> }> => {
  const t0 = performance.now(), ids = new Set<number>(), stale: { id: number; path: string }[] = [], dirs = new Set<string>(), all: number[] = [];
  let total = 0, done = 0;
  for await (const files of walk(root, signal)) {
    for (let i = 0; i < files.length; i += 250) {
      const rows = store.tx(() => files.slice(i, i + 250).map((f) => { const r = store.touch(f.path, f.size, f.mtime); if (r.stale) stale.push({ id: r.row.id, path: f.path }); else done++; ids.add(r.row.id); all.push(r.row.id); return r.row; }));
      total += rows.length; const photos = rows.map((r) => store.toPhoto(r, root)); photos.forEach((p) => dirs.add(p.folder)); emit(photos, done, total);
      await new Promise((r) => setImmediate(r));
    }
  }
  let next = 0, batch: number[] = [];
  const flush = () => { if (batch.length) { emit(batch.map((id) => store.toPhoto(store.photo(id), root)), done, total); batch = []; } }, timer = setInterval(flush, 200);
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < stale.length && !signal.aborted) {
      const f = stale[next++], x = extname(f.path).toLowerCase();
      if (KNOWN_UNSUPPORTED.has(x)) store.setInfo(f.id, 'unsupported', null, `${x.slice(1).toUpperCase()} cannot be decoded offline`);
      else try { const i = await readInfo(f.path); if (!i.w || !i.h) throw new Error('Unknown dimensions'); store.setInfo(f.id, 'ok', i); } catch (e) { store.setInfo(f.id, 'error', null, (e as Error).message.split('\n')[0]); }
      done++; batch.push(f.id);
    }
  }));
  clearInterval(timer); flush();
  const report: ScanReport = { folder: root, total, folders: dirs.size, bytes: 0, ms: performance.now() - t0, formats: {}, profiles: {}, cameras: {}, minMP: Infinity, maxMP: 0, raw: 0, unsupported: 0, errors: 0, edited: 0, from: 0, to: 0 };
  const inc = (o: Record<string, number>, k: string) => { if (k) o[k] = (o[k] ?? 0) + 1; };
  for (const id of all) {
    const r = store.photo(id), p = store.toPhoto(r, root); report.bytes += p.size; inc(report.formats, p.ext.toUpperCase()); if (r.edit) report.edited++;
    if (RAW.has(`.${p.ext}`)) report.raw++;
    if (p.status === 'unsupported') report.unsupported++; else if (p.status === 'error') report.errors++; else if (p.status === 'ok') { inc(report.profiles, p.profile); inc(report.cameras, p.camera); const mp = (p.w * p.h) / 1e6; report.minMP = Math.min(report.minMP, mp); report.maxMP = Math.max(report.maxMP, mp); }
    if (p.taken) { report.from = report.from ? Math.min(report.from, p.taken) : p.taken; report.to = Math.max(report.to, p.taken); }
  }
  if (!Number.isFinite(report.minMP)) report.minMP = 0;
  return { report, ids };
};
