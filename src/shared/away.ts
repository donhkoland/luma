/**
 * Working away from the computer. Photographs leave it only as one file of reduced copies that the iPad downloads at
 * home. Afterwards only adjustments, ratings and export requests travel, as text, through the person's own Apps Script.
 */
import type { OpenResult } from './types.ts';
import type { PresetInfo } from '../presets/types.ts';

export const TAKE_MAGIC = 'LUMATAKE';
export interface TakeIndex {
  v: 1; trip: string; at: number; open: OpenResult; presets: PresetInfo[];
  thumbs: Record<number, [number, number]>; /** offset, length, header as sent with a picture over the network */ images: Record<number, [number, number, string]>;
  /** offset, length, size, space, lowest value, span. See lutBytes. */ luts: Record<string, [number, number, number, string, number, number]>;
}
/** p: adjustments, m: rating, label and flag, f: favourite preset, x: export request */
export type AwayKind = 'p' | 'm' | 'f' | 'x';
export interface AwayItem { k: AwayKind; id: string; trip: string; s: number; d: string }
/** Largest single change, once compressed. */
export const AWAY_ITEM = 60_000;

const through = async (b: Uint8Array, t: { readable: ReadableStream; writable: WritableStream }): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(t as any)).arrayBuffer());
export const squeeze = (b: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => through(b, new CompressionStream('gzip'));
export const expand = (b: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => through(b, new DecompressionStream('gzip'));
export const packText = async (v: unknown): Promise<string> => { const b = await squeeze(new TextEncoder().encode(JSON.stringify(v))); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const unpackText = async (s: string): Promise<any> => JSON.parse(new TextDecoder().decode(await expand(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)))));

/**
 * Tables in 4096 steps, a sixteenth of a level of an 8-bit picture. Each value is kept as its difference from the one
 * before it along red, low bytes first and high bytes after, which compresses several times better than the values.
 */
export const lutBytes = (d: ArrayLike<number>): { data: Uint8Array; lo: number; span: number } => {
  let lo = Infinity, hi = -Infinity; const n = d.length; for (let i = 0; i < n; i++) { if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; } const span = hi - lo || 1, q = new Uint16Array(n), data = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { q[i] = Math.round(((d[i] - lo) / span) * 4095); const e = q[i] - (i < 3 ? 0 : q[i - 3]), z = e < 0 ? -2 * e - 1 : 2 * e; data[i] = z & 255; data[n + i] = z >> 8; } return { data, lo, span };
};
export const lutValues = (b: Uint8Array, lo: number, span: number): Float32Array<ArrayBuffer> => {
  const n = b.length / 2, q = new Uint16Array(n), out = new Float32Array(n); for (let i = 0; i < n; i++) { const z = b[i] | (b[n + i] << 8), e = z & 1 ? -(z + 1) / 2 : z / 2; q[i] = e + (i < 3 ? 0 : q[i - 3]); out[i] = lo + (q[i] / 4095) * span; } return out;
};
/** The index goes last, so the file can be written while it is being made. A file cut short has no ending and is refused. */
export const tail = (x: TakeIndex): Uint8Array => { const j = new TextEncoder().encode(JSON.stringify(x)), o = new Uint8Array(j.length + 12); o.set(j); new DataView(o.buffer).setUint32(j.length, j.length, true); o.set(new TextEncoder().encode(TAKE_MAGIC), j.length + 4); return o; };
export const readIndex = async (f: Blob): Promise<TakeIndex> => {
  const bad = new Error('This file is not a LUMA selection, or its download did not finish'); if (f.size < 20) throw bad; const e = await f.slice(f.size - 12).arrayBuffer(); if (new TextDecoder().decode(e.slice(4)) !== TAKE_MAGIC) throw bad;
  const n = new DataView(e).getUint32(0, true); if (n > f.size - 12) throw bad; const x = JSON.parse(await f.slice(f.size - 12 - n, f.size - 12).text()) as TakeIndex; if (x.v !== 1) throw new Error('This selection was made by a newer LUMA'); return x;
};
