/** Browses folders of preset packs one level at a time. Nothing is read or indexed until a pack is loaded. */
import { readdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { PackFolder, PackList } from '../shared/types.ts';

/** Formats that carry a look. Camera profiles and documents are left out of packs. */
export const PACK_EXT = /\.(xmp|lrtemplate|cube|3dl|look|mga|acv|dng|luma)$/i;
export const PACK_LIMIT = 5000;
export const inside = (root: string, p: string): boolean => { const r = resolve(root), x = resolve(p); return x === r || x.startsWith(r.endsWith(sep) ? r : r + sep); };

export const listPacks = async (base: string, dir: string, loaded: string[]): Promise<PackList> => {
  const at = inside(base, dir) ? resolve(dir) : resolve(base), entries = await readdir(at, { withFileTypes: true }), have = new Set(loaded.map((p) => resolve(p)));
  const folder = (path: string): PackFolder => ({ path, name: basename(path) || path, loaded: have.has(path), within: !have.has(path) && loaded.some((l) => inside(l, path)) });
  const folders = entries.filter((e) => e.isDirectory() && !/^[.$]/.test(e.name)).map((e) => folder(join(at, e.name))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { base: resolve(base), here: folder(at), trail: at === resolve(base) ? [] : relative(resolve(base), at).split(sep).map((name, i, a) => ({ name, path: join(resolve(base), ...a.slice(0, i + 1)) })), up: at === resolve(base) ? null : dirname(at), folders };
};
/** Number of presets below a folder. Stops as soon as the limit is passed. */
export const countPacks = async (dir: string): Promise<number> => {
  let n = 0; const todo = [dir];
  const work = async () => { for (let d; n <= PACK_LIMIT && (d = todo.pop()); ) for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) { if (e.isDirectory()) todo.push(join(d, e.name)); else if (PACK_EXT.test(e.name)) n++; } };
  while (todo.length && n <= PACK_LIMIT) await Promise.all(Array.from({ length: Math.min(8, todo.length) }, work));
  return n;
};
