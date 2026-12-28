/** Export queue: progress, cancellation, per-file errors. A failing file never stops the batch. */
import { Worker } from 'node:worker_threads';
import { availableParallelism, freemem } from 'node:os';
import type { ExportItem, ExportJob, ExportSettings, LutPayload, Photo } from '../shared/types.ts';
import type { Compiled } from '../engine/compile.ts';
import type { SourceSpace, SpaceId } from '../engine/color.ts';
import type { Maps } from '../engine/maps.ts';
import type { Crop, Params } from '../engine/params.ts';
import { outputName, type Task } from './render.ts';

export interface GpuJob { src: Uint8Array | Uint16Array; w: number; h: number; space: SourceSpace; c: Compiled; maps: Maps | null; crop: Crop; out: SpaceId; /** Shared buffer that receives 16-bit RGB. */ into: Uint16Array; onProgress: (p: number) => void; cancelled: () => boolean }
export type GpuDevelop = (j: GpuJob) => Promise<void>;
export interface ExportInput { photo: Photo; params: Params; lut: () => Promise<LutPayload | null> }
export class Exporter {
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  private jobs = new Map<number, { job: ExportJob; flag: SharedArrayBuffer }>();
  private workerUrl: URL;
  private notify: (j: ExportJob) => void;
  private gpu: GpuDevelop | null;
  constructor(workerUrl: URL, notify: (j: ExportJob) => void, gpu: GpuDevelop | null = null) { this.workerUrl = workerUrl; this.notify = notify; this.gpu = gpu; }
  get busy(): boolean { return [...this.jobs.values()].some((j) => !j.job.done); }

  start(inputs: ExportInput[], settings: ExportSettings, dest: string): number {
    const id = ++this.seq, job: ExportJob = { id, created: Date.now(), dest, settings, done: false, items: inputs.map((i): ExportItem => ({ photoId: i.photo.id, name: i.photo.name, status: 'queued', progress: 0 })) };
    const flag = new SharedArrayBuffer(4);
    this.jobs.set(id, { job, flag }); this.notify(job);
    this.queue = this.queue.then(() => this.run(job, flag, inputs)).catch((e) => { console.error(e); job.done = true; this.notify(job); });
    return id;
  }
  cancel(id: number): void { const j = this.jobs.get(id); if (j) Atomics.store(new Int32Array(j.flag), 0, 1); }
  /** Resolves when everything queued so far has finished. */
  idle(): Promise<void> { return this.queue; }

  private async run(job: ExportJob, flag: SharedArrayBuffer, inputs: ExportInput[]) {
    const cpu = availableParallelism(), lanes = Math.max(1, Math.min(inputs.length, Math.floor(cpu / (this.gpu ? 4 : 6)), Math.floor(freemem() / 1.5e9), 4));
    const threads = Math.max(1, Math.floor((cpu - 2) / lanes)), stopped = () => Atomics.load(new Int32Array(flag), 0) === 1;
    let next = 0, dirty = false;
    const timer = setInterval(() => { if (dirty) { dirty = false; this.notify(job); } }, 150);
    const lane = async () => {
      let worker: Worker | null = null;
      try {
        while (next < inputs.length) {
          const i = next++, item = job.items[i], { photo, params, lut } = inputs[i];
          if (stopped()) { item.status = 'cancelled'; dirty = true; continue; }
          item.status = 'running'; dirty = true;
          try {
            const task: Task = { path: photo.path, params, lut: await lut(), settings: job.settings, dir: job.dest, name: outputName(job.settings.naming, { path: photo.path, seq: i + 1, taken: photo.taken || photo.mtime, rating: photo.rating }) };
            worker ??= new Worker(this.workerUrl, { workerData: { threads, gpu: !!this.gpu } });
            const w: Worker = worker;
            await new Promise<void>((ok, fail) => {
              const off = () => { w.off('message', msg); w.off('error', err); w.off('exit', exit); };
              const err = (e: Error) => { off(); worker = null; fail(e); }, exit = () => err(new Error('Export worker stopped unexpectedly'));
              const msg = (m: any) => {
                if (m.progress) { item.progress = m.progress; dirty = true; return; }
                if (m.develop) { this.gpu!({ ...m.develop, onProgress: (p) => { item.progress = 0.1 + p * 0.6; dirty = true; }, cancelled: stopped }).then(() => w.postMessage({ developed: true }), (e) => { if (!stopped()) console.warn('Export continues on the processor:', (e as Error).message); w.postMessage({ developed: false }); }); return; }
                off();
                if (m.cancelled) item.status = 'cancelled'; else if (m.error) return fail(new Error(m.error)); else { item.status = 'done'; item.progress = 1; item.out = m.out; item.ms = m.ms; item.engine = m.engine; }
                ok();
              };
              w.on('message', msg); w.on('error', err); w.on('exit', exit);
              w.postMessage({ task, flag });
            });
          } catch (e) { item.status = 'error'; item.error = (e as Error).message; }
          dirty = true;
        }
      } finally { await worker?.terminate(); }
    };
    try { await Promise.all(Array.from({ length: lanes }, lane)); } finally { clearInterval(timer); job.done = true; this.notify(job); }
  }
}
