/** Guidance maps, CPU preview fallback and web export, off the interface thread. */
import type { Compiled } from '../engine/compile.ts';
import { develop, outputSharpen, to8bit, type DevelopOptions } from '../engine/cpu.ts';
import type { SourceSpace } from '../engine/color.ts';
import { resample } from '../engine/geom.ts';
import { buildMaps, type Maps } from '../engine/maps.ts';

export type WorkerJob =
  | { n: number; op: 'maps'; data: Uint8Array | Uint16Array; w: number; h: number; space: SourceSpace }
  | { n: number; op: 'develop'; data: Uint8Array | Uint16Array; w: number; h: number; space: SourceSpace; c: Compiled; maps: Maps | null; o: DevelopOptions; sharpen: number };
/** The answer and what can be handed over without copying. */
export const runJob = (m: WorkerJob): [any, Transferable[]] => {
  if (m.op === 'maps') { const r = buildMaps(m.data, m.w, m.h, m.space); return [r, [r.base.buffer, r.haze.buffer] as Transferable[]]; }
  const full = develop(m.data, m.w, m.h, m.space, m.c, m.maps, m.o), g = resample(full, m.w, m.h, m.o.crop);
  if (m.sharpen) outputSharpen(g.data, g.w, g.h, m.sharpen);
  const p = to8bit(g.data, !m.c.neutral), out = new Uint8ClampedArray(g.w * g.h * 4);
  for (let i = 0, k = 0; i < out.length; i += 4, k += 3) { out[i] = p[k]; out[i + 1] = p[k + 1]; out[i + 2] = p[k + 2]; out[i + 3] = 255; }
  return [{ data: out, w: g.w, h: g.h }, [out.buffer]];
};
