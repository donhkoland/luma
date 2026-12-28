/** Parses preset files and tables away from the interface thread. */
import { parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { parsePreset, type PngDecoder } from '../presets/parse.ts';

export const pngDecoder: PngDecoder = async (b) => {
  const m = await sharp(b).metadata(), deep = m.depth === 'ushort';
  const { data, info } = await sharp(b, { ignoreIcc: true }).removeAlpha().toColourspace(deep ? 'rgb16' : 'srgb').raw({ depth: deep ? 'ushort' : 'uchar' }).toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error('Not an RGB image');
  return { w: info.width, h: info.height, rgb: deep ? new Uint16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) : data, max: deep ? 65535 : 255 };
};
parentPort?.on('message', async (m: { n: number; path: string; tables: boolean }) => {
  try {
    const bytes = await readFile(m.path), id = createHash('sha1').update(bytes).digest('hex').slice(0, 20), parsed = await parsePreset(m.path, bytes, pngDecoder);
    const { lut, ...info } = parsed;
    parentPort!.postMessage({ n: m.n, id, info, lut: m.tables ? lut ?? null : null });
  } catch (e) { parentPort!.postMessage({ n: m.n, error: (e as Error).message }); }
});
