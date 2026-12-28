import { compile, needsMaps } from '../src/engine/compile.ts';
import { SRGB_SOURCE, type SourceSpace, type SpaceId } from '../src/engine/color.ts';
import { develop, to8bit } from '../src/engine/cpu.ts';
import { buildMaps } from '../src/engine/maps.ts';
import { DEFAULT_CROP, defaults, type Params } from '../src/engine/params.ts';
import type { Lut3D } from '../src/engine/lut.ts';

export const edit = (p: Partial<Params>): Params => ({ ...defaults(), ...p });
export const run = (src: Uint8Array | Uint16Array, w: number, h: number, p: Partial<Params> = {}, o: { lut?: Lut3D; out?: SpaceId; space?: SourceSpace } = {}): Uint16Array => {
  const e = edit(p), s = o.space ?? SRGB_SOURCE;
  return develop(src, w, h, s, compile(e, o.lut), needsMaps(e) ? buildMaps(src, w, h, s) : null, { out: o.out ?? 'srgb', crop: DEFAULT_CROP });
};
export const run8 = (...a: Parameters<typeof run>): Uint8Array => to8bit(run(...a), false);
/** Deterministic picture with gradients, saturated patches, edges and fine detail. */
export const testImage = (w: number, h: number): Uint8Array => {
  const d = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / (w - 1), v = y / (h - 1), i = (y * w + x) * 3;
    let c = [u, u, u];
    if (v > 0.2 && v <= 0.6) { const k = (n: number) => { const q = (n + u * 6) % 6, a = 1 - Math.abs((v - 0.4) / 0.2); return (v < 0.4 ? 1 : 1 - (v - 0.4) * 4) * (1 - a * Math.max(0, Math.min(q, 4 - q, 1))); }; c = [k(5), k(3), k(1)]; }
    else if (v > 0.6 && v <= 0.8) c = [0.75 + 0.1 * Math.sin(u * 40), 0.55 + 0.1 * Math.sin(u * 40), 0.45 + 0.05 * Math.sin(v * 90)];
    else if (v > 0.8) { const e = (Math.floor(x / 9) + Math.floor(y / 9)) & 1; c = e ? [0.15, 0.2, 0.3] : [0.6 * u + 0.3, 0.7, 0.8]; }
    for (let k = 0; k < 3; k++) d[i + k] = Math.round(Math.min(1, Math.max(0, c[k])) * 255);
  }
  return d;
};
