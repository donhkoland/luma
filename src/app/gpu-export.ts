/** Hidden page that develops full-size photographs on the graphics card. Talks to the main process over one port. */
import type { Compiled } from '../engine/compile.ts';
import type { SourceSpace, SpaceId } from '../engine/color.ts';
import { GpuEngine } from '../engine/gpu.ts';
import type { Maps } from '../engine/maps.ts';
import type { Crop } from '../engine/params.ts';

export interface GpuHead { w: number; h: number; wide: boolean; space: SourceSpace; c: Compiled; maps: Maps | null; crop: Crop; out: SpaceId }
export type ToPage = { op: 'begin'; id: number; head: GpuHead } | { op: 'rows'; id: number; y: number; rows: number; data: Uint8Array | Uint16Array } | { op: 'stop'; id: number };
export type FromPage = { op: 'ready'; ok: boolean; renderer: string } | { op: 'strip'; id: number; y: number; data: Uint16Array } | { op: 'done'; id: number } | { op: 'error'; id: number; error: string };

window.addEventListener('message', (e) => {
  if (e.source !== window || e.data !== 'luma:port' || !e.ports[0]) return;
  const port = e.ports[0], send = (m: FromPage) => port.postMessage(m);
  let gpu: GpuEngine;
  try { gpu = new GpuEngine(); } catch { return send({ op: 'ready', ok: false, renderer: '' }); }
  // A software renderer would be slower than the exporter's own threads.
  const real = !/swiftshader|llvmpipe|basic render|software/i.test(gpu.renderer);
  let id = -1, put: ((m: Extract<ToPage, { op: 'rows' }>) => void) | null = null, stop: (() => void) | null = null, early: Extract<ToPage, { op: 'rows' }>[] = [];
  port.onmessage = ({ data: m }: MessageEvent<ToPage>) => {
    if (m.op === 'rows') { if (m.id === id) put ? put(m) : early.push(m); return; }
    if (m.op === 'stop') { if (m.id === id) stop?.(); return; }
    const mine = (id = m.id), { w, h, wide, space, c, maps, crop, out } = m.head; early = []; put = null; let stopped = false; stop = () => { stopped = true; };
    void gpu.developFull({ w, h, wide, space }, c, maps, { out, crop },
      (upload) => new Promise<void>((ok, fail) => {
        let left = h; stop = () => { stopped = true; fail(new Error('cancelled')); };
        put = (r) => { try { upload(r.y, r.rows, r.data); if ((left -= r.rows) <= 0) { put = null; ok(); } } catch (x) { fail(x as Error); } };
        early.forEach((r) => put?.(r)); early = [];
      }),
      async (y, _rows, data) => { send({ op: 'strip', id: mine, y, data }); await new Promise((r) => setTimeout(r)); if (stopped) throw new Error('cancelled'); },
    ).then(() => send({ op: 'done', id: mine }), (x) => send({ op: 'error', id: mine, error: String((x as Error).message) }));
  };
  send({ op: 'ready', ok: real, renderer: gpu.renderer });
});
