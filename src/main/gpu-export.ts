/** Runs the develop step of an export on the graphics card, in a hidden window that closes itself when idle. */
import { BrowserWindow, MessageChannelMain, type MessagePortMain } from 'electron';
import type { FromPage, ToPage } from '../app/gpu-export.ts';
import type { GpuDevelop, GpuJob } from './exporter.ts';

const IDLE = 20_000, STALL = 15_000, ROWS = 512;
export class GpuExport {
  private win: BrowserWindow | null = null; private port: MessagePortMain | null = null; private opening: Promise<boolean> | null = null;
  private queue: Promise<unknown> = Promise.resolve(); private seq = 0; private failures = 0; private timer: NodeJS.Timeout | null = null;
  private listen: ((m: FromPage) => void) | null = null; private broken: ((e: Error) => void) | null = null; private preload: string;
  constructor(preload: string) { this.preload = preload; }

  private open(): Promise<boolean> {
    return (this.opening ??= new Promise<boolean>((ok) => {
      const win = (this.win = new BrowserWindow({ show: false, width: 64, height: 64, skipTaskbar: true, webPreferences: { preload: this.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } }));
      const { port1, port2 } = new MessageChannelMain(), give = setTimeout(() => ok(false), STALL); this.port = port1;
      port1.on('message', ({ data }: { data: FromPage }) => { if (data.op === 'ready') { clearTimeout(give); ok(data.ok); } else this.listen?.(data); }); port1.start();
      win.webContents.on('render-process-gone', () => { if (this.win === win) { this.broken?.(new Error('Graphics process stopped')); this.close(); } ok(false); });
      win.loadURL('luma://app/export.html').then(() => win.webContents.postMessage('port', null, [port2]), () => ok(false));
    }));
  }
  close(): void { if (this.timer) clearTimeout(this.timer); this.timer = null; this.port?.close(); const w = this.win; this.win = this.port = this.opening = null; if (w && !w.isDestroyed()) w.destroy(); }

  /** Photographs take turns; everything around this step still runs in parallel. */
  readonly develop: GpuDevelop = (j) => { const r = this.queue.then(() => this.run(j)); this.queue = r.catch(() => {}); return r; };
  private async run(j: GpuJob): Promise<void> {
    if (this.failures >= 2) throw new Error('Graphics export is off for this session');
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    try {
      if (!(await this.open())) { this.failures = 2; throw new Error('No suitable graphics card'); }
      const id = ++this.seq, port = this.port!, say = (m: ToPage) => port.postMessage(m), { src, w, h } = j; let seen = 0;
      await new Promise<void>((ok, fail) => {
        let watch: NodeJS.Timeout; const alive = () => { clearTimeout(watch); watch = setTimeout(() => end(new Error('Graphics card did not answer')), STALL); };
        const end = (e?: Error) => { clearTimeout(watch); this.listen = this.broken = null; e ? fail(e) : ok(); };
        this.broken = end; alive();
        this.listen = (m) => {
          if (m.op === 'ready' || m.id !== id) return; alive();
          if (m.op === 'strip') { j.into.set(m.data, m.y * w * 3); seen += m.data.length; j.onProgress(seen / j.into.length); if (j.cancelled()) say({ op: 'stop', id }); }
          else if (m.op === 'done') end(seen === j.into.length ? undefined : new Error('Incomplete result')); else end(new Error(m.error));
        };
        say({ op: 'begin', id, head: { w, h, wide: src instanceof Uint16Array, space: j.space, c: j.c, maps: j.maps, crop: j.crop, out: j.out } });
        // rows go in pieces, with a pause between them, so the main process keeps answering the interface
        const next = (y: number) => { if (y >= h || this.port !== port) return; const rows = Math.min(ROWS, h - y); say({ op: 'rows', id, y, rows, data: src.slice(y * w * 3, (y + rows) * w * 3) }); setImmediate(next, y + rows); };
        next(0);
      });
      this.failures = 0;
    } catch (e) { if ((e as Error).message !== 'cancelled') { this.failures++; this.close(); } throw e; }
    finally { if (this.win) this.timer = setTimeout(() => this.close(), IDLE); }
  }
}
