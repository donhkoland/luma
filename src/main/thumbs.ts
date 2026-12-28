/** Disk-backed thumbnails. Newest request first: what is on screen beats what was scrolled past. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, unlink, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { makeThumb } from './decode.ts';

export const THUMB_EDGE = 512;
interface Job { run: () => Promise<void>; low: boolean }
export class Thumbs {
  private stack: Job[] = []; private active = 0; private dir: string; private pending = new Map<string, Promise<Buffer>>(); private limit: number;
  constructor(dir: string, limit = 6) { this.dir = join(dir, 'thumbs'); this.limit = limit; }
  private file(p: { path: string; size: number; mtime: number }) { const h = createHash('sha1').update(`${p.path}|${p.size}|${p.mtime}|${THUMB_EDGE}`).digest('hex'); return join(this.dir, h.slice(0, 2), `${h}.jpg`); }
  get(p: { path: string; size: number; mtime: number }, low = false, signal?: AbortSignal): Promise<Buffer> {
    const file = this.file(p), old = this.pending.get(file);
    if (old) return old;
    const r = (async () => {
      const hit = await readFile(file).catch(() => null);
      if (hit?.length) return hit;
      return new Promise<Buffer>((ok, fail) => {
        this.stack.push({ low, run: async () => {
          if (signal?.aborted) return fail(new Error('aborted'));
          try { const b = await makeThumb(p.path, THUMB_EDGE); ok(b); await mkdir(dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; await writeFile(tmp, b); await rename(tmp, file); } catch (e) { fail(e as Error); }
        } });
        this.pump();
      });
    })().finally(() => this.pending.delete(file));
    this.pending.set(file, r); return r;
  }
  private pump() {
    while (this.active < this.limit && this.stack.length) {
      let i = this.stack.length - 1; while (i > 0 && this.stack[i].low) i--; // visible requests first, latest first
      if (this.stack[i].low) i = 0;
      const [j] = this.stack.splice(i, 1); this.active++;
      void j.run().finally(() => { this.active--; this.pump(); });
    }
  }
  /** Drop the oldest files once the cache outgrows its budget. */
  async prune(maxBytes = 3e9): Promise<void> {
    const all: { f: string; s: number; t: number }[] = [];
    for (const d of await readdir(this.dir).catch(() => [])) for (const f of await readdir(join(this.dir, d)).catch(() => [])) { const p = join(this.dir, d, f), s = await stat(p).catch(() => null); if (s) all.push({ f: p, s: s.size, t: s.mtimeMs }); }
    let sum = all.reduce((a, x) => a + x.s, 0);
    for (const x of all.sort((a, b) => a.t - b.t)) { if (sum <= maxBytes) break; await unlink(x.f).catch(() => {}); sum -= x.s; }
  }
}
