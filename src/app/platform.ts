import type { Lut3D } from '../engine/lut.ts';
import type { Api, Decoded, Events, Photo } from '../shared/types.ts';

export interface Platform {
  api: Api;
  on<K extends keyof Events>(k: K, f: (v: Events[K]) => void): void;
  thumb(p: Photo): string | Promise<string>;
  image(p: Photo, edge: number, signal?: AbortSignal): Promise<Decoded>;
  lut(id: string): Promise<Lut3D | null>;
  pickDest(): Promise<string | null>;
}
const unpack = async (r: Response): Promise<{ head: any; data: any } | null> => {
  if (r.status === 404) return null;
  if (!r.ok) throw new Error((await r.text()) || 'Could not read the file');
  const b = await r.arrayBuffer(), n = new DataView(b).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n)));
  const T = { Uint8Array, Buffer: Uint8Array, Uint16Array, Float32Array }[head.type as string] as any;
  return { head, data: new T(b, 4 + n) };
};
const native = (): Platform => {
  const n = window.lumaNative!;
  return {
    api: n.api, on: (k, f) => n.on(k, f as (v: any) => void), pickDest: () => n.api.pickDest(),
    thumb: (p) => `/thumb/${p.id}?v=${Math.round(p.mtime)}`,
    image: async (p, edge, signal) => { const r = await unpack(await fetch(`/image/${p.id}?edge=${edge}`, { signal })); if (!r) throw new Error('Photograph not found'); return { ...r.head, data: r.data }; },
    lut: async (id) => { const r = await unpack(await fetch(`/lut/${id}`)); return r && { size: r.head.size, space: r.head.space, data: r.data }; },
  };
};
export let platform: Platform;
export const initPlatform = async (): Promise<void> => { platform = __PAD__ ? (await import('./platform-pad.ts')).padPlatform() : __WEB__ ? await (await import('./platform-web.ts')).webPlatform() : native(); };
