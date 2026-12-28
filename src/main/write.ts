/** File writers: metadata, ICC embedding and a small 8/16-bit TIFF encoder. */
import { deflateSync } from 'node:zlib';

// ---- EXIF ------------------------------------------------------------------------------------------
interface Entry { tag: number; type: number; count: number; data: Uint8Array } // little endian
const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8], UNIT = [0, 1, 1, 2, 4, 4, 1, 1, 2, 4, 4, 4, 8];
const readIfd = (b: Uint8Array, d: DataView, at: number, le: boolean): Entry[] => {
  const out: Entry[] = [];
  if (at <= 0 || at + 2 > b.length) return out;
  const n = d.getUint16(at, le);
  for (let i = 0; i < n && at + 14 + i * 12 <= b.length; i++) {
    const p = at + 2 + i * 12, tag = d.getUint16(p, le), type = d.getUint16(p + 2, le), count = d.getUint32(p + 4, le), len = (SIZE[type] ?? 0) * count;
    if (!len || len > 65000) continue;
    const o = len <= 4 ? p + 8 : d.getUint32(p + 8, le);
    if (o + len > b.length) continue;
    const data = b.slice(o, o + len), u = UNIT[type];
    if (!le && u > 1) for (let k = 0; k + u <= len; k += u) data.subarray(k, k + u).reverse();
    out.push({ tag, type, count, data });
  }
  return out;
};
const short = (tag: number, v: number): Entry => ({ tag, type: 3, count: 1, data: Uint8Array.of(v & 255, v >> 8) });
const long = (tag: number, v: number): Entry => ({ tag, type: 4, count: 1, data: Uint8Array.of(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24) });
const ascii = (tag: number, s: string): Entry => { const data = new TextEncoder().encode(`${s}\0`); return { tag, type: 2, count: data.length, data }; };
const STRUCTURAL = new Set([254, 255, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 317, 318, 319, 320, 322, 323, 324, 325, 330, 332, 338, 339, 347, 513, 514, 529, 530, 531, 532, 700, 33723, 34377, 34665, 34675, 34853, 50341]);
export interface ExifSets { ifd0: Entry[]; exif: Entry[]; gps: Entry[] }
/** Descriptive EXIF of the source, without anything that would be wrong in the exported file. */
export const cleanExif = (blob: Uint8Array | undefined, w: number, h: number, srgb: boolean, mode: 'all' | 'copyright', software: string): ExifSets => {
  const r: ExifSets = { ifd0: [], exif: [], gps: [] };
  try {
    if (blob?.length) {
      const b = blob[0] === 0x45 ? blob.slice(6) : blob, d = new DataView(b.buffer, b.byteOffset, b.byteLength), le = b[0] === 0x49;
      const ifd = readIfd(b, d, d.getUint32(4, le), le), ptr = (t: number) => { const e = ifd.find((x) => x.tag === t); return e ? new DataView(e.data.buffer, e.data.byteOffset).getUint32(0, true) : 0; };
      r.ifd0 = ifd.filter((e) => mode === 'all' ? !STRUCTURAL.has(e.tag) && e.tag !== 305 && e.tag < 50000 : e.tag === 315 || e.tag === 33432);
      if (mode === 'all') { r.exif = readIfd(b, d, ptr(34665), le).filter((e) => ![0x927c, 40961, 40962, 40963, 40965].includes(e.tag)); r.gps = readIfd(b, d, ptr(34853), le); }
    }
  } catch { /* unreadable metadata is dropped, never fatal */ }
  r.ifd0.push(short(274, 1), ascii(305, software));
  if (mode === 'all') r.exif.push(short(40961, srgb ? 1 : 65535), long(40962, w), long(40963, h));
  return r;
};
/** Serialise IFDs at `base`; returns bytes and offset of IFD0. */
const writeIfds = (s: ExifSets, base: number): { bytes: Uint8Array; ifd0: number } => {
  const chunks: Uint8Array[] = []; let pos = base;
  const put = (entries: Entry[]): number => {
    const list = [...new Map(entries.map((e) => [e.tag, e])).values()].sort((a, b) => a.tag - b.tag), head = new Uint8Array(2 + list.length * 12 + 4), d = new DataView(head.buffer);
    const at = pos, extra: Uint8Array[] = []; let o = at + head.length;
    d.setUint16(0, list.length, true);
    list.forEach((e, i) => {
      const p = 2 + i * 12; d.setUint16(p, e.tag, true); d.setUint16(p + 2, e.type, true); d.setUint32(p + 4, e.count, true);
      if (e.data.length <= 4) head.set(e.data, p + 8);
      else { d.setUint32(p + 8, o, true); const x = new Uint8Array(e.data.length + (e.data.length & 1)); x.set(e.data); extra.push(x); o += x.length; }
    });
    chunks.push(head, ...extra); pos = o; return at;
  };
  const ifd0 = [...s.ifd0];
  if (s.exif.length) ifd0.push(long(34665, put(s.exif)));
  if (s.gps.length) ifd0.push(long(34853, put(s.gps)));
  const at = put(ifd0);
  return { bytes: Buffer.concat(chunks), ifd0: at };
};
export const exifBlob = (s: ExifSets): Uint8Array => {
  const r = writeIfds(s, 8), h = new Uint8Array(8); h.set([0x49, 0x49, 42, 0]); new DataView(h.buffer).setUint32(4, r.ifd0, true);
  return Buffer.concat([h, r.bytes]);
};
/** Remove Camera Raw settings: another editor must not apply the source's old edits a second time. */
export const cleanXmp = (x: Uint8Array | undefined): Uint8Array | undefined => {
  if (!x?.length) return undefined;
  const t = new TextDecoder().decode(x).replace(/<crs:(\w+)\b[^>]*?\/>/g, '').replace(/<crs:(\w+)\b[^>]*>[\s\S]*?<\/crs:\1>/g, '').replace(/\s(?:crs|crd|tiff):\w+\s*=\s*(?:"[^"]*"|'[^']*')/g, '').replace(/<tiff:(\w+)\b[^>]*>[\s\S]*?<\/tiff:\1>/g, '');
  return t.includes('<rdf:RDF') ? new TextEncoder().encode(t) : undefined;
};

// ---- containers ------------------------------------------------------------------------------------
export interface Extras { icc?: Uint8Array; exif?: ExifSets; xmp?: Uint8Array }
const be32 = (n: number) => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const le32 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
const lat = (s: string) => Buffer.from(s, 'latin1');

export const tagJpeg = (jpg: Buffer, x: Extras): Buffer => {
  const seg = (m: number, ...d: Uint8Array[]) => { const n = d.reduce((s, q) => s + q.length, 2); return Buffer.concat([Uint8Array.of(0xff, m, n >> 8, n & 255), ...d]); };
  const out: Uint8Array[] = [];
  if (x.exif) { const b = exifBlob(x.exif); if (b.length < 65500) out.push(seg(0xe1, lat('Exif\0\0'), b)); }
  if (x.xmp && x.xmp.length < 65500) out.push(seg(0xe1, lat('http://ns.adobe.com/xap/1.0/\0'), x.xmp));
  if (x.icc) { const n = Math.ceil(x.icc.length / 65519); for (let i = 0; i < n; i++) out.push(seg(0xe2, lat('ICC_PROFILE\0'), Uint8Array.of(i + 1, n), x.icc.subarray(i * 65519, (i + 1) * 65519))); }
  const at = jpg[2] === 0xff && jpg[3] === 0xe0 ? 4 + jpg.readUInt16BE(4) : 2; // after JFIF
  return Buffer.concat([jpg.subarray(0, at), ...out, jpg.subarray(at)]);
};
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const chunk = (type: string, data: Uint8Array) => { const b = Buffer.concat([lat(type), data]); let c = ~0; for (const v of b) c = CRC[(c ^ v) & 255] ^ (c >>> 8); return Buffer.concat([be32(data.length), b, be32(~c >>> 0)]); };
export const tagPng = (png: Buffer, x: Extras): Buffer => {
  const out: Uint8Array[] = [];
  if (x.icc) out.push(chunk('iCCP', Buffer.concat([lat('ICC\0\0'), deflateSync(x.icc)])));
  if (x.exif) out.push(chunk('eXIf', exifBlob(x.exif)));
  if (x.xmp) out.push(chunk('iTXt', Buffer.concat([lat('XML:com.adobe.xmp\0\0\0\0\0'), x.xmp])));
  return Buffer.concat([png.subarray(0, 33), ...out, png.subarray(33)]);
};
export const tagWebp = (webp: Buffer, w: number, h: number, x: Extras): Buffer => {
  const ck = (id: string, d: Uint8Array) => Buffer.concat([lat(id), le32(d.length), d, new Uint8Array(d.length & 1)]);
  const parts: Buffer[] = []; // keep only the picture itself
  for (let p = 12; p + 8 <= webp.length;) { const n = webp.readUInt32LE(p + 4), end = p + 8 + n + (n & 1); if (/^(VP8 |VP8L|ALPH)$/.test(webp.toString('latin1', p, p + 4))) parts.push(webp.subarray(p, end)); p = end; }
  const v = new Uint8Array(10); v[0] = (x.icc ? 32 : 0) | (x.exif ? 8 : 0) | (x.xmp ? 4 : 0); v.set(le32(w - 1).subarray(0, 3), 4); v.set(le32(h - 1).subarray(0, 3), 7);
  const body = Buffer.concat([lat('WEBP'), ck('VP8X', v), ...(x.icc ? [ck('ICCP', x.icc)] : []), ...parts, ...(x.exif ? [ck('EXIF', exifBlob(x.exif))] : []), ...(x.xmp ? [ck('XMP ', x.xmp)] : [])]);
  return Buffer.concat([lat('RIFF'), le32(body.length), body]);
};

/** Deflate + horizontal predictor: lossless and readable by every current editor. */
export const encodeTiff = (px: Uint8Array | Uint16Array, w: number, h: number, x: Extras): Buffer => {
  const bits = px instanceof Uint16Array ? 16 : 8, rows = Math.max(1, Math.floor(1048576 / (w * 3 * (bits / 8)))), strips: Buffer[] = [];
  for (let y = 0; y < h; y += rows) {
    const s = px.slice(y * w * 3, Math.min(h, y + rows) * w * 3), n = w * 3;
    for (let r = 0; r < s.length; r += n) for (let i = r + n - 1; i >= r + 3; i--) s[i] -= s[i - 3];
    strips.push(deflateSync(new Uint8Array(s.buffer, s.byteOffset, s.byteLength), { level: 5 }));
  }
  const pad = strips.map((s) => (s.length & 1 ? Buffer.concat([s, Buffer.alloc(1)]) : s)), offs: number[] = []; let pos = 8;
  for (const s of pad) { offs.push(pos); pos += s.length; }
  if (pos > 0xfff00000) throw new Error('Image too large for TIFF');
  const longs = (tag: number, v: number[]): Entry => ({ tag, type: 4, count: v.length, data: Buffer.concat(v.map(le32)) });
  const set: ExifSets = { ifd0: [...(x.exif?.ifd0 ?? []).filter((e) => e.tag !== 274), long(256, w), long(257, h), { tag: 258, type: 3, count: 3, data: Uint8Array.of(bits, 0, bits, 0, bits, 0) }, short(259, 8), short(262, 2), longs(273, offs), short(274, 1), short(277, 3), long(278, rows), longs(279, strips.map((s) => s.length)), short(284, 1), short(317, 2)], exif: x.exif?.exif ?? [], gps: x.exif?.gps ?? [] };
  if (x.icc) set.ifd0.push({ tag: 34675, type: 7, count: x.icc.length, data: x.icc });
  if (x.xmp) set.ifd0.push({ tag: 700, type: 1, count: x.xmp.length, data: x.xmp });
  const r = writeIfds(set, pos), head = new Uint8Array(8); head.set([0x49, 0x49, 42, 0]); head.set(le32(r.ifd0), 4);
  return Buffer.concat([head, ...pad, r.bytes]);
};
