/** Client side of the engine: loading, caching and drawing. */
import { compile, needsMaps, type Compiled } from '../engine/compile.ts';
import { SRGB_SOURCE } from '../engine/color.ts';
import { GpuEngine, fitView, type SourceImage, type View } from '../engine/gpu.ts';
import { develop, to8bit } from '../engine/cpu.ts';
import { cropSize, cropToSource, project } from '../engine/geom.ts';
import type { Lut3D } from '../engine/lut.ts';
import { MAP_EDGE, type Maps } from '../engine/maps.ts';
import { DEFAULT_CROP, defaults, type Params } from '../engine/params.ts';
import type { Decoded, Photo } from '../shared/types.ts';
import { platform } from './platform.ts';
import { set, toast } from './store.ts';
import { runJob, type WorkerJob } from './jobs.ts';

export const PROXY = 2560;
export const NEUTRAL: Params = defaults();
class LRU<K, V> extends Map<K, V> { private max: number; constructor(max: number) { super(); this.max = max; } hit(k: K): V | undefined { const v = this.get(k); if (v !== undefined) { this.delete(k); this.set(k, v); } return v; } put(k: K, v: V): V { this.set(k, v); if (this.size > this.max) this.delete(this.keys().next().value!); return v; } }

const sheet = (w: number, h: number): HTMLCanvasElement => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
// ---- worker ----
let worker: Worker | null = null, seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
type Job = WorkerJob extends infer T ? (T extends any ? Omit<T, 'n'> : never) : never;
let here = false; /* a page that may not start workers does the work itself */
export const offload = <T,>(job: Job): Promise<T> => {
  if (__PAD__ && window.LUMA_AWAY && !worker && !here) try { worker = null; const w = new Worker(window.LUMA_AWAY.worker); w.terminate(); } catch { here = true; }
  const local = async (): Promise<T> => { await new Promise((r) => setTimeout(r)); return runJob({ ...job, n: 0 } as WorkerJob)[0]; }; if (here) return local();
  if (!worker) {
    worker = new Worker(window.LUMA_AWAY?.worker ?? 'worker.js');
    worker.onmessage = (e) => { const w = waiting.get(e.data.n); waiting.delete(e.data.n); if (e.data.error) w?.fail(new Error(e.data.error)); else w?.ok(e.data.r); };
    worker.onerror = (e) => { if (__PAD__ && window.LUMA_AWAY) here = true; waiting.forEach((w) => w.fail(new Error(e.message))); waiting.clear(); worker = null; };
  }
  const n = ++seq, r = new Promise<T>((ok, fail) => { waiting.set(n, { ok, fail }); worker!.postMessage({ ...job, n }); });
  return __PAD__ && window.LUMA_AWAY ? r.catch((e) => { if (here) return local(); throw e; }) : r;
};

// ---- engines ----
export let main: GpuEngine | null = null;
export let mini: GpuEngine | null = null;
export const initEngines = (): void => {
  const p3 = matchMedia('(color-gamut: p3)').matches ? 'p3' as const : 'srgb' as const;
  try { main = new GpuEngine({ display: p3, budgetMB: __PAD__ ? 320 : __WEB__ ? 500 : 1600 }); mini = new GpuEngine({ budgetMB: 160 }); set({ gpu: main.renderer.replace(/^ANGLE \(([^,]*), ([^,(]*).*$/, '$2').trim() }); }
  catch (e) { console.warn(e); main = mini = null; set({ gpu: 'CPU' }); }
};
const alive = () => { if (main?.lost || mini?.lost) { toast('Graphics driver was reset, restoring the preview'); initEngines(); } };

// ---- luts, maps, compiled edits ----
const luts = new LRU<string, Promise<Lut3D | null>>(80), ready = new WeakMap<Promise<Lut3D | null>, Lut3D | null>();
export const loadLut = (id: string): Promise<Lut3D | null> => {
  let p = luts.hit(id); if (p) return p;
  p = platform.lut(id).catch(() => null); const q = p; void p.then((l) => { if (l) ready.set(q, l); else luts.delete(id); });
  return luts.put(id, p);
};
const lutNow = (id: string) => { const p = luts.get(id); return p ? ready.get(p) ?? null : null; };
const compiled = new WeakMap<Params, { c: Compiled; lut: Lut3D | null }>();
export const compiledFor = (p: Params, lut: Lut3D | null = p.lut ? lutNow(p.lut.id) : null): Compiled => {
  const hit = compiled.get(p); if (hit && hit.lut === lut) return hit.c;
  const c = compile(p, lut); compiled.set(p, { c, lut }); return c;
};
const fileKey = (p: Photo) => `${p.id}@${p.mtime}`;
const maps = new LRU<string, Promise<Maps>>(16), mapsReady = new Map<string, Maps>();
export const loadMaps = (p: Photo): Promise<Maps> => {
  const k = fileKey(p), hit = maps.hit(k); if (hit) return hit;
  const m = platform.image(p, MAP_EDGE).then((d) => offload<Maps>({ op: 'maps', data: d.data, w: d.w, h: d.h, space: d.space }));
  void m.then((v) => { mapsReady.set(k, v); if (mapsReady.size > 16) mapsReady.delete(mapsReady.keys().next().value!); }, () => maps.delete(k));
  return maps.put(k, m);
};

// ---- main view ----
const loads = new Map<string, Promise<void>>();
/** Bring a photograph to the GPU at a given size (0 = every pixel). */
export const ensure = (p: Photo, edge: number, signal?: AbortSignal): Promise<void> => {
  const key = `${fileKey(p)}:${edge}`;
  if (main?.has(key)) return Promise.resolve();
  let l = loads.get(key);
  if (!l) { l = platform.image(p, edge, signal).then((d) => { main?.upload({ ...d, key }); if (!main) cpuSources.put(key, d); }).finally(() => loads.delete(key)); loads.set(key, l); }
  return l;
};
let ahead = 0;
/** Reads the neighbours of the photograph on screen, so that moving to them is immediate. A newer call replaces an older one. */
export const prefetch = async (list: { photo: Photo; params?: Params }[]): Promise<void> => {
  const mine = ++ahead; if (!main) return;
  const one = async ({ photo, params }: { photo: Photo; params?: Params }) => {
    if (mine !== ahead || photo.status !== 'ok') return;
    await Promise.all([ensure(photo, PROXY), params && needsMaps(params) ? loadMaps(photo) : null, params?.lut ? loadLut(params.lut.id) : null]).catch(() => {});
  };
  await Promise.all(list.slice(0, 2).map(one)); for (const x of list.slice(2)) await one(x);
};
const cpuSources = new LRU<string, Decoded>(4);
const bestKey = (p: Photo): string | null => { for (const e of [0, PROXY, 1280, 320]) { const k = `${fileKey(p)}:${e}`; if (main?.has(k)) return k; } return null; };
export const fullLimit = () => (__PAD__ ? 0 : main?.maxSize ?? 0);

/** Draws now with whatever is available and returns what is still missing. */
export const draw = (canvas: HTMLCanvasElement, p: Photo, params: Params, view: View, mask?: string): { drawn: boolean; pending: Promise<unknown>[] } => {
  alive();
  const pending: Promise<unknown>[] = [];
  if (params.lut && !lutNow(params.lut.id)) pending.push(loadLut(params.lut.id));
  let m: Maps | null = null;
  if (needsMaps(params)) { m = mapsReady.get(fileKey(p)) ?? null; if (!m) pending.push(loadMaps(p)); }
  if (!main) return { drawn: false, pending };
  const key = bestKey(p); if (!key) return { drawn: false, pending };
  const c = compiledFor(params), at = mask ? c.masks.findIndex((x) => x.id === mask) : -1; main.render(key, c, params.crop, m, at >= 0 ? { ...view, mask: at } : view);
  main.present(canvas, view.outW, view.outH, true);
  return { drawn: true, pending };
};
/** CPU path: whole crop at reduced size, positioned with 2D transforms. */
let cpuFrame: { key: string; bmp: ImageBitmap } | null = null;
const cpuCache = new LRU<string, Promise<ImageBitmap>>(6);
const frameCpu = async (p: Photo, params: Params, mask?: string): Promise<ImageBitmap | null> => {
  const key = `${fileKey(p)}:1280`; await ensure(p, 1280); const d = cpuSources.hit(key); if (!d) return null;
  const lut = params.lut ? await loadLut(params.lut.id) : null, k = `${key}|${mask}|${JSON.stringify(params)}`, hit = cpuCache.hit(k); if (hit) return hit;
  return cpuCache.put(k, (async () => { const m = needsMaps(params) ? await loadMaps(p) : null, r = await offload<{ data: Uint8ClampedArray<ArrayBuffer>; w: number; h: number }>({ op: 'develop', data: d.data, w: d.w, h: d.h, space: d.space, c: compiledFor(params, lut), maps: m, o: { out: 'srgb', crop: params.crop, scale: d.w / d.fullW, show: mask ? compiledFor(params, lut).masks.findIndex((x) => x.id === mask) : -1 }, sharpen: 0 }); return createImageBitmap(new ImageData(r.data, r.w, r.h)); })());
};
let cpuBusy: Promise<unknown> = Promise.resolve(), cpuNewest = 0;
/** Renders one at a time and drops requests that a newer one has replaced, so a slider drag never piles up. */
export const drawCpu = (canvas: HTMLCanvasElement, p: Photo, params: Params, view: View, live: () => boolean, mask?: string): Promise<boolean> => {
  const mine = ++cpuNewest;
  const job = cpuBusy.then(async () => {
    if (!live()) return false;
    const k = params.crop, whole = !!view.outside, bmp = await frameCpu(p, whole ? { ...params, crop: { ...DEFAULT_CROP, rot: k.rot, flipH: k.flipH, flipV: k.flipV, ...(k.tf ? { tf: k.tf } : {}) } } : params, mask), before = view.split !== undefined ? await frameCpu(p, { ...NEUTRAL, crop: params.crop }) : null; if (!bmp || !live()) return false;
    if (mine === cpuNewest && !whole) cpuFrame = { key: fileKey(p), bmp };
    canvas.width = view.outW; canvas.height = view.outH;
    const g = canvas.getContext('2d')!, [a, , c, , e, f] = view.toUv, x = -c / a, y = -f / e, w = 1 / a, h = 1 / e; g.imageSmoothingEnabled = !view.nearest; g.fillStyle = '#101010'; g.fillRect(0, 0, view.outW, view.outH); if (whole) { // crop tool: the full photograph turns under a fixed frame, dimmed outside it
      const s = w / k.w; g.save(); g.translate(x + w / 2, y + h / 2); g.rotate((-k.angle * Math.PI) / 180); g.drawImage(bmp, -k.cx * s, (-k.cy * h) / k.h, s, h / k.h); g.restore();
      g.fillStyle = '#101010b8'; g.beginPath(); g.rect(0, 0, view.outW, view.outH); g.rect(x, y, w, h); g.fill('evenodd');
    } else g.drawImage(bmp, x, y, w, h);
    if (view.clipLow || view.clipHigh) { const m = g.getImageData(0, 0, view.outW, view.outH), q = m.data, x0 = Math.max(0, Math.ceil(x)), x1 = Math.min(view.outW, Math.floor(x + w)), y0 = Math.max(0, Math.ceil(y)), y1 = Math.min(view.outH, Math.floor(y + h)); for (let j = y0; j < y1; j++) for (let i = (j * view.outW + x0) * 4, z = (j * view.outW + x1) * 4; i < z; i += 4) { if (view.clipHigh && (q[i] >= 255 || q[i + 1] >= 255 || q[i + 2] >= 255)) { q[i] = 235; q[i + 1] = 46; q[i + 2] = 36; } else if (view.clipLow && !q[i] && !q[i + 1] && !q[i + 2]) { q[i] = 41; q[i + 1] = 92; q[i + 2] = 242; } } g.putImageData(m, 0, 0); }
    if (before) { g.save(); g.beginPath(); g.rect(x, y, w * view.split!, h); g.clip(); g.drawImage(before, x, y, w, h); g.restore(); }
    return true;
  });
  cpuBusy = job.catch(() => {}); return job;
};
/** Small deterministic render of the finished picture for the histogram: RGBA, bottom-up. */
export const sample = (p: Photo, params: Params, edge = 400): Uint8Array | null => {
  if (!main) { if (cpuFrame?.key !== fileKey(p)) return null; const b = cpuFrame.bmp, k = Math.min(1, edge / Math.max(b.width, b.height)), c = sheet(Math.max(1, Math.round(b.width * k)), Math.max(1, Math.round(b.height * k))), g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(b, 0, 0, c.width, c.height); return new Uint8Array(g.getImageData(0, 0, c.width, c.height).data.buffer); }
  const key = bestKey(p); if (!key) return null;
  const [cw, ch] = cropSize(p.w, p.h, params.crop), k = Math.min(1, edge / Math.max(cw, ch)), w = Math.max(1, Math.round(cw * k)), h = Math.max(1, Math.round(ch * k));
  main.render(key, compiledFor(params), params.crop, needsMaps(params) ? mapsReady.get(fileKey(p)) ?? null : null, { outW: w, outH: h, toUv: fitView(w, h), out: 'srgb' });
  return main.read();
};
/** The same reading on the processor: a 3 x 3 patch of the source goes through the engine. */
const probeCpu = (p: Photo, params: Params, u: number, v: number): [number, number, number] | null => {
  const d = cpuSources.hit(`${fileKey(p)}:1280`); if (!d) return null;
  const [sx, sy] = project(cropToSource(d.w, d.h, params.crop), u, v), X = Math.min(d.w - 2, Math.max(1, Math.floor(sx))), Y = Math.min(d.h - 2, Math.max(1, Math.floor(sy)));
  const patch = d.data instanceof Uint16Array ? new Uint16Array(27) : new Uint8Array(27); for (let j = 0; j < 3; j++) patch.set(d.data.subarray(((Y - 1 + j) * d.w + X - 1) * 3, ((Y - 1 + j) * d.w + X + 2) * 3), j * 9);
  const o = to8bit(develop(patch, 3, 3, d.space, compiledFor(params), null, { out: 'srgb', crop: DEFAULT_CROP, scale: d.w / d.fullW }), false), s = [0, 0, 0]; for (let i = 0; i < 27; i++) s[i % 3] += o[i] / 2295; return s as [number, number, number];
};
/** Colour (sRGB 0..1) of one point given in crop uv. */
export const probe = (p: Photo, params: Params, u: number, v: number): [number, number, number] | null => {
  if (!main) return probeCpu(p, params, u, v);
  const key = bestKey(p); if (!key) return null;
  main.render(key, compiledFor(params), params.crop, null, { outW: 3, outH: 3, toUv: [2e-3, 0, u - 3e-3, 0, 2e-3, v - 3e-3], out: 'srgb' });
  const b = main.read(), s = [0, 0, 0]; for (let i = 0; i < 9; i++) for (let c = 0; c < 3; c++) s[c] += b[i * 4 + c] / 2295; return s as [number, number, number];
};

// ---- small pictures: edited thumbnails and preset previews ----
const small = new LRU<string, Promise<SourceImage | null>>(120), smallMaps = new LRU<string, Promise<Maps>>(120);
const smallSource = (p: Photo): Promise<SourceImage | null> => {
  const key = fileKey(p), hit = small.hit(key); if (hit) return hit;
  return small.put(key, (async () => {
    const r = await fetch(await platform.thumb(p)); if (!r.ok) return null;
    const b = await createImageBitmap(await r.blob()), c = sheet(b.width, b.height), g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(b, 0, 0);
    const d = g.getImageData(0, 0, b.width, b.height).data, o = new Uint8Array(b.width * b.height * 3); for (let i = 0, k = 0; i < d.length; i += 4) { o[k++] = d[i]; o[k++] = d[i + 1]; o[k++] = d[i + 2]; }
    return { key, data: o, w: b.width, h: b.height, fullW: p.w || b.width, fullH: p.h || b.height, space: SRGB_SOURCE };
  })().catch(() => null));
};
const queue: { run: () => Promise<void>; alive: () => boolean }[] = []; let pumping = false;
const pump = async () => { if (pumping) return; pumping = true; while (queue.length) { const j = queue.shift()!; if (j.alive()) await j.run().catch((e) => console.warn(e)); if (queue.length % 4 === 0) await new Promise((r) => setTimeout(r)); } pumping = false; };
/** Queue a small render; `alive` lets scrolled-away requests be skipped. */
export const drawSmall = (canvas: HTMLCanvasElement, p: Photo, params: Params, edge: number, alive: () => boolean): void => {
  queue.push({ alive, run: async () => {
    const src = await smallSource(p); if (!src) return;
    const lut = params.lut ? await loadLut(params.lut.id) : null, c = compiledFor(params, lut);
    const m = needsMaps(params) ? await (smallMaps.hit(src.key) ?? smallMaps.put(src.key, offload<Maps>({ op: 'maps', data: src.data, w: src.w, h: src.h, space: src.space }))) : null;
    if (!alive()) return;
    const [cw, ch] = cropSize(src.fullW, src.fullH, params.crop), k = Math.min(1, edge / Math.max(cw, ch)), w = Math.max(1, Math.round(cw * k)), h = Math.max(1, Math.round(ch * k));
    if (mini) { mini.upload(src); mini.render(src.key, c, params.crop, m, { outW: w, outH: h, toUv: fitView(w, h) }); mini.present(canvas, w, h); }
    else { const r = await offload<{ data: Uint8ClampedArray<ArrayBuffer>; w: number; h: number }>({ op: 'develop', data: src.data, w: src.w, h: src.h, space: src.space, c, maps: m, o: { out: 'srgb', crop: params.crop, scale: src.w / src.fullW }, sharpen: 0 }); canvas.width = r.w; canvas.height = r.h; canvas.getContext('2d')!.putImageData(new ImageData(r.data, r.w, r.h), 0, 0); }
    canvas.dataset.ready = '1';
  } });
  void pump();
};
export const withoutCrop = (p: Params): Params => ({ ...p, crop: DEFAULT_CROP });
