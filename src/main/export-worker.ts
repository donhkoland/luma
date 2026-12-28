/** One export worker handles one photograph at a time and fans the pixel work out to strip threads. */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';
import { Cancelled, develop } from '../engine/cpu.ts';
import { renderPhoto, type Developer, type Task } from './render.ts';

const port = parentPort!;
if (!isMainThread && workerData?.role === 'strip') {
  port.on('message', (m) => {
    const flag = new Int32Array(m.flag);
    try {
      let last = 0;
      develop(m.src, m.w, m.h, m.space, m.c, m.maps, { ...m.o, rows: m.rows, into: m.out, cancelled: () => Atomics.load(flag, 0) === 1, onProgress: (p: number) => { const d = p - last; last = p; port.postMessage({ progress: d }); } });
      port.postMessage({ done: true });
    } catch (e) { port.postMessage({ error: e instanceof Cancelled ? 'cancelled' : (e as Error).message }); }
  });
} else if (!isMainThread) {
  sharp.concurrency(Math.max(1, Math.ceil(workerData.threads / 2)));
  let threads: Worker[] | null = null; // started only if the graphics card does not take the job
  const workers = () => (threads ??= Array.from({ length: workerData.threads }, () => new Worker(new URL(import.meta.url), { workerData: { role: 'strip' } })));
  let answer: ((ok: boolean) => void) | null = null;
  const share = (a: Uint8Array | Uint16Array) => { const C = a.constructor as any, s = new C(new SharedArrayBuffer(a.byteLength)); s.set(a); return s; };
  port.on('message', async ({ task, flag, developed }: { task: Task; flag: SharedArrayBuffer; developed?: boolean }) => {
    if (developed !== undefined) { answer?.(developed); return; }
    let engine: 'gpu' | 'cpu' = 'cpu';
    const f = new Int32Array(flag), cancelled = () => Atomics.load(f, 0) === 1, t0 = performance.now();
    const run: Developer = async (src, w, h, space, c, maps, o) => {
      const shared = share(src), out = new Uint16Array(new SharedArrayBuffer(w * h * 6));
      // an untouched photograph is copied exactly by the processor
      if (workerData.gpu && !c.neutral && w * h > 1e6) {
        const ok = await new Promise<boolean>((r) => { answer = r; port.postMessage({ develop: { src: shared, w, h, space, c, maps, crop: o.crop, out: o.out, into: out } }); }); answer = null;
        if (cancelled()) throw new Cancelled(); if (ok) { engine = 'gpu'; return out; }
      }
      const pool = workers(), n = Math.min(pool.length, Math.max(1, Math.ceil(h / 96))), part = Math.ceil(h / n);
      let sum = 0;
      const { onProgress, cancelled: _c, ...rest } = o;
      await Promise.all(pool.slice(0, n).map((worker, i) => new Promise<void>((ok, fail) => {
        const rows: [number, number] = [Math.min(h, i * part), Math.min(h, (i + 1) * part)];
        if (rows[0] === rows[1]) return ok();
        const end = (e?: Error) => { worker.off('message', on); worker.off('error', end); e ? fail(e) : ok(); };
        const on = (m: any) => { if (m.progress) { sum += m.progress / n; onProgress?.(sum); } else end(m.error ? (m.error === 'cancelled' ? new Cancelled() : new Error(m.error)) : undefined); };
        worker.on('message', on); worker.on('error', end);
        worker.postMessage({ src: shared, w, h, space, c, maps, o: rest, rows, out, flag });
      })));
      return out;
    };
    let last = 0;
    try {
      const out = await renderPhoto(task, run, (p) => { if (p - last > 0.04) { last = p; port.postMessage({ progress: p }); } }, cancelled);
      port.postMessage({ out, ms: performance.now() - t0, engine });
    } catch (e) { port.postMessage(e instanceof Cancelled ? { cancelled: true } : { error: (e as Error).message }); }
  });
}
