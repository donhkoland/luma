/** The photograph: zoom, pan, before/after, crop tool, pickers. Used by Loupe, Develop, Compare and Fullscreen. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as PE } from 'react';
import { constrain, cropSize, cropToSource, invert, moveCrop, orientedSize, outline, project, resizeCrop } from '../engine/geom.ts';
import type { Affine } from '../engine/geom.ts';
import { MAX_REFS, type Stroke } from '../engine/mask.ts';
import type { Crop, Params } from '../engine/params.ts';
import type { Photo } from '../shared/types.ts';
import { adjust, angleBase, change, commit, editMask, editOf, finishTool, labOf, openMask, neutralize, presetParams, ratioOf, resetCrop, setCrop } from './actions.ts';
import { prefetch, NEUTRAL, PROXY, draw, drawCpu, ensure, fullLimit, main, probe } from './render.ts';
import { Empty } from './Browser.tsx';
import { platform } from './platform.ts';
import { get, set, setPixel, toast, useStore, type Overlay, type ViewState } from './store.ts';
import { useSize } from './ui.tsx';

const MARGIN = 20;
interface Geo { scale: number; toUv: Affine; rect: [number, number, number, number] }
let lastAt = 0;
/** Two photographs ahead in the direction of travel, then the one behind. */
const neighbours = (id: number) => {
  const { order, photos, edits } = get(), i = order.indexOf(id), d = i < lastAt ? -1 : 1; lastAt = i; if (i < 0) return [];
  return [i + d, i + 2 * d, i - d].flatMap((j) => { const photo = photos.get(order[j]); return photo ? [{ photo, params: edits.get(photo.id) }] : []; });
};
/** Crop placement on a canvas of W x H device pixels. */
const layout = (v: ViewState, W: number, H: number, cw: number, ch: number, margin: number): Geo => {
  const fit = Math.max(0.001, Math.min((W - margin * 2) / cw, (H - margin * 2) / ch)), scale = v.fit ? Math.min(fit, 4) : v.scale;
  const w = cw * scale, h = ch * scale, lim = (c: number, size: number, view: number) => (size <= view ? 0.5 : Math.min(1 - view / 2 / size, Math.max(view / 2 / size, c)));
  const cx = v.fit ? 0.5 : lim(v.cx, w, W), cy = v.fit ? 0.5 : lim(v.cy, h, H), x = Math.round(W / 2 - cx * w), y = Math.round(H / 2 - cy * h);
  return { scale, toUv: [1 / w, 0, -x / w, 0, 1 / h, -y / h], rect: [x, y, w, h] };
};

export const Viewer = ({ photo, params, view, onView, mode = 'normal', margin = MARGIN, tools = false }: { photo: Photo; params: Params; view: ViewState; onView: (v: ViewState) => void; mode?: 'normal' | 'before'; margin?: number; tools?: boolean }) => {
  const [box, size] = useSize<HTMLDivElement>(), canvas = useRef<HTMLCanvasElement>(null), [tick, setTick] = useState(0), [shown, setShown] = useState(false), [error, setError] = useState(''), [thumb, setThumb] = useState('');
  const st = useStore((s) => s), dpr = Math.min(devicePixelRatio || 1, 2), W = Math.round(size.w * dpr), H = Math.round(size.h * dpr), cropping = tools && st.tool === 'crop' && photo.status === 'ok';
  const before = mode === 'before' || (tools && st.before === 'full'), shownParams = before ? { ...NEUTRAL, crop: params.crop } : params;
  const [cw, ch] = cropSize(photo.w || 1, photo.h || 1, params.crop), g = layout(view, W || 1, H || 1, cw, ch, margin * dpr);
  const key = `${photo.id}@${photo.mtime}`, need = Math.max(cw, ch) * g.scale > 0 ? g.scale : 0, proxy = Math.min(1, PROXY / Math.max(photo.w, photo.h, 1)), wantFull = !!main && need > proxy * 1.02 && Math.max(photo.w, photo.h) <= fullLimit();

  useEffect(() => { setShown(false); setError(''); let live = true; const u = photo.status === 'ok' ? platform.thumb(photo) : ''; if (typeof u === 'string') setThumb(u); else void u.then((x) => live && setThumb(x), () => {}); return () => { live = false; }; }, [key]);
  useEffect(() => {
    if (photo.status !== 'ok') return; const ctl = new AbortController(); let live = true;
    const t = setTimeout(() => ensure(photo, main ? PROXY : 1280, ctl.signal).then(() => { if (!live) return; setTick((n) => n + 1); if (get().active === photo.id) void prefetch(neighbours(photo.id)); }, (e) => live && e.name !== 'AbortError' && setError(e.message)), st.active === photo.id ? 0 : 60);
    return () => { live = false; clearTimeout(t); };
  }, [key, photo.status]);
  useEffect(() => { if (!wantFull) return; let live = true; const t = setTimeout(() => ensure(photo, 0).then(() => live && setTick((n) => n + 1), () => {}), 120); return () => { live = false; clearTimeout(t); }; }, [key, wantFull]);

  useEffect(() => { if (tools && !cropping && W > 1 && get().renderScale !== g.scale) set({ renderScale: g.scale }); }, [tools, cropping, g.scale, W]);
  const mask = tools && !before && !cropping ? openMask(st) : null, tint = mask?.on && st.maskShow ? mask.id : undefined;
  const stage = stageOf(photo, params.crop, W, H, dpr);
  useLayoutEffect(() => {
    const c = canvas.current; if (!c || W < 2 || H < 2 || photo.status !== 'ok') return;
    const v = { outW: W, outH: H, toUv: cropping ? stage.toUv : g.toUv, outside: cropping, clipLow: tools && st.clipLow && !before, clipHigh: tools && st.clipHigh && !before, split: tools && st.before === 'split' && !cropping ? st.split : undefined, nearest: !cropping && g.scale >= 2, background: [0.0627, 0.0627, 0.0627] as [number, number, number] };
    if (!main) { let live = true; void drawCpu(c, photo, shownParams, v, () => live, tint).then((ok) => { if (ok && live) { setShown(true); set({ cpuFrames: get().cpuFrames + 1 }); } }, (e) => live && setError(e.message)); return () => { live = false; }; }
    const r = draw(c, photo, shownParams, v, tint); if (r.drawn && !shown) setShown(true);
    if (r.pending.length) { let live = true; void Promise.allSettled(r.pending).then(() => live && setTick((n) => n + 1)); return () => { live = false; }; }
  }, [key, photo.status, shownParams.crop, before ? NEUTRAL : params, W, H, g.scale, g.toUv.join(), cropping, stage.toUv.join(), tick, st.clipLow, st.clipHigh, st.before, st.split, tools, tint]);

  // ---- pointer: pan, click to zoom, pinch, wheel, pickers ----
  const ptr = useRef(new Map<number, { x: number; y: number }>()), press = useRef<{ x: number; y: number; moved: boolean } | null>(null), pinch = useRef(0), line = useRef<{ x: number; y: number } | null>(null), [level, setLevel] = useState<number[] | null>(null);
  const zoomAt = useCallback((scale: number, x: number, y: number) => {
    const fit = layout({ ...view, fit: true }, W, H, cw, ch, margin * dpr).scale, s = Math.min(16, Math.max(Math.min(fit, 1) * 0.5, scale)), u = g.toUv[0] * x + g.toUv[2], v = g.toUv[4] * y + g.toUv[5];
    if (s <= fit * 1.001 && scale < g.scale) return onView({ fit: true, scale: fit, cx: 0.5, cy: 0.5 });
    onView({ fit: false, scale: s, cx: u - (x - W / 2) / (cw * s), cy: v - (y - H / 2) / (ch * s) });
  }, [view, g.toUv.join(), W, H, cw, ch]);
  const local = (e: { clientX: number; clientY: number }) => { const r = box.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr }; };
  useEffect(() => { const el = box.current; if (!el || cropping) return; const f = (e: WheelEvent) => { e.preventDefault(); const p = local(e); zoomAt(g.scale * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), p.x, p.y); }; el.addEventListener('wheel', f, { passive: false }); return () => el.removeEventListener('wheel', f); }, [zoomAt, g.scale, cropping]);
  // ---- mask pen: points are kept in the photograph's own space, so a later crop does not move them ----
  const pen = tools && !!mask && st.tool === 'brush' && photo.status === 'ok', stroke = useRef<{ s: Stroke; before: Stroke[] } | null>(null), ring = useRef<HTMLElement>(null), brushR = st.brush.size * Math.max(photo.w, photo.h) * g.scale / dpr;
  const spot = (p: { x: number; y: number }): [number, number] => { const u = g.toUv[0] * p.x + g.toUv[2], v = g.toUv[4] * p.y + g.toUv[5], [X, Y] = project(cropToSource(photo.w, photo.h, params.crop), u, v); return [+(X / photo.w).toFixed(5), +(Y / photo.h).toFixed(5)]; };
  const penDown = (e: PE) => { const erase = st.brush.mode === 'sub' !== e.altKey, fill = st.brush.mode === 'outline'; stroke.current = { before: mask!.strokes, s: { op: erase ? 'sub' : 'add', fill, r: fill ? 0.03 : st.brush.size, soft: st.brush.soft, p: spot(local(e)) } }; if (!st.maskShow) set({ maskShow: true }); if (!fill) penDraw(); };
  const penDraw = () => { const o = stroke.current; if (o && mask) editMask('Mask Pen', { strokes: [...o.before, o.s] }, mask.id, true); };
  const penMove = (e: PE) => { const o = stroke.current!, all = (e.nativeEvent.getCoalescedEvents?.() ?? []).concat(), P = [...o.s.p], gap = Math.max(1.5 / (Math.max(photo.w, photo.h) * g.scale), o.s.fill ? 0.0015 : o.s.r * 0.08); for (const q of all.length ? all : [e.nativeEvent]) { const [x, y] = spot(local(q)), n = P.length, k = photo.h / photo.w; if (Math.hypot(x - P[n - 2], (y - P[n - 1]) * k) >= gap) P.push(x, y); } if (P.length !== o.s.p.length) { o.s = { ...o.s, p: P }; if (o.s.fill) setLasso([...P]); else penDraw(); } };
  const penUp = (e: PE) => { const o = stroke.current; stroke.current = null; setLasso(null); if (!o || !mask) return; if (o.s.fill) { if (o.s.p.length >= 6 && e.type === 'pointerup') editMask('Mask Pen', { strokes: [...o.before, o.s] }, mask.id, true); } commit(); };
  const [lasso, setLasso] = useState<number[] | null>(null), lassoPath = () => { const m = invert(cropToSource(photo.w, photo.h, params.crop)); return Array.from({ length: lasso!.length / 2 }, (_, i) => { const [u, v] = project(m, lasso![i * 2] * photo.w, lasso![i * 2 + 1] * photo.h); return `${i ? 'L' : 'M'}${((u - g.toUv[2]) / g.toUv[0] / dpr).toFixed(1)} ${((v - g.toUv[5]) / g.toUv[4] / dpr).toFixed(1)}`; }).join(''); };
  const pickAt = (p: { x: number; y: number }, more = false) => {
    const u = g.toUv[0] * p.x + g.toUv[2], v = g.toUv[4] * p.y + g.toUv[5]; if (u < 0 || v < 0 || u > 1 || v > 1) return;
    if (st.tool === 'maskColor') { const c = probe(photo, { ...NEUTRAL, crop: params.crop }, u, v); if (c && mask) set({ maskShow: true }); if (c && mask) editMask('Mask Color', { refs: more && mask.refs.length ? [...mask.refs, labOf(c)].slice(-MAX_REFS) : [labOf(c)] }, mask.id); return; }
    if (st.tool === 'wb') { const c = probe(photo, { ...NEUTRAL, crop: params.crop }, u, v); if (!c) return; if (Math.max(...c) > 0.985) return toast('That point is clipped. Pick a lighter grey that still has detail.', true); const n = neutralize(c); adjust('White Balance', () => n); }
    else if (st.tool === 'black' || st.tool === 'white') { const c = probe(photo, { ...params, levels: [0, 255, 0, 255], curveRGB: NEUTRAL.curveRGB, curveR: NEUTRAL.curveR, curveG: NEUTRAL.curveG, curveB: NEUTRAL.curveB, lut: null, vignette: NEUTRAL.vignette, grain: NEUTRAL.grain }, u, v); if (!c) return; const y = Math.round(255 * (c[0] * 0.25 + c[1] * 0.65 + c[2] * 0.1)), dark = st.tool === 'black'; adjust(dark ? 'Black Point' : 'White Point', (q) => { const l = [...q.levels]; if (dark) l[0] = Math.min(y, l[1] - 4); else l[1] = Math.max(y, l[0] + 4); return { levels: l }; }); }
    set({ tool: null });
  };
  const down = (e: PE) => { if (e.button > 1 || cropping && st.tool !== 'level') return; e.currentTarget.setPointerCapture(e.pointerId); const p = local(e); if (pen && e.button === 0 && !ptr.current.size) { penDown(e); ptr.current.set(e.pointerId, p); return; } if (stroke.current) { stroke.current = null; setLasso(null); commit(); } ptr.current.set(e.pointerId, p); press.current = { ...p, moved: false }; if (ptr.current.size === 2) { const [a, b] = [...ptr.current.values()]; pinch.current = Math.hypot(a.x - b.x, a.y - b.y); } if (st.tool === 'level') line.current = p; };
  const lastPixel = useRef(0);
  const move = (e: PE) => {
    const p = local(e), q = ptr.current.get(e.pointerId); if (ring.current) { ring.current.style.transform = `translate(${p.x / dpr}px,${p.y / dpr}px)`; ring.current.style.opacity = '1'; }
    if (stroke.current) return penMove(e);
    if (!q) { const now = performance.now(); if (tools && main && !cropping && now - lastPixel.current > 60) { lastPixel.current = now; const u = g.toUv[0] * p.x + g.toUv[2], v = g.toUv[4] * p.y + g.toUv[5]; setPixel(u >= 0 && v >= 0 && u <= 1 && v <= 1 ? (probe(photo, params, u, v)?.map((c) => Math.round(c * 255)) as [number, number, number]) ?? null : null); } return; }
    if (line.current) { setLevel([line.current.x, line.current.y, p.x, p.y].map((n) => n / dpr)); return; }
    const o = press.current; if (!o) return; if (Math.hypot(p.x - o.x, p.y - o.y) > 4 * dpr) o.moved = true;
    if (ptr.current.size === 2) { ptr.current.set(e.pointerId, p); const [a, b] = [...ptr.current.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch.current) zoomAt((g.scale * d) / pinch.current, (a.x + b.x) / 2, (a.y + b.y) / 2); pinch.current = d; return; }
    if (o.moved && !view.fit) onView({ ...view, cx: Math.min(1, Math.max(0, view.cx - (p.x - q.x) / (cw * g.scale))), cy: Math.min(1, Math.max(0, view.cy - (p.y - q.y) / (ch * g.scale))) });
    ptr.current.set(e.pointerId, p);
  };
  const up = (e: PE) => {
    if (stroke.current) { ptr.current.delete(e.pointerId); return penUp(e); }
    const p = local(e), o = press.current; ptr.current.delete(e.pointerId); pinch.current = 0; if (!ptr.current.size) press.current = null; // a later release that began on the crop frame is not a click here
   
    if (line.current) { const a = line.current; line.current = null; setLevel(null); const dx = p.x - a.x, dy = p.y - a.y; if (Math.hypot(dx, dy) > 20) { let t = (Math.atan2(dy, dx) * 180) / Math.PI; t = ((t + 45 + 360) % 90) - 45; setCrop('Straighten', (c, w, h) => constrain(w, h, { ...c, angle: Math.max(-45, Math.min(45, c.angle + t)) })); } set({ tool: 'crop' }); return; }
    if (e.type !== 'pointerup' || !o || o.moved || ptr.current.size) return;
    if (['wb', 'black', 'white', 'maskColor'].includes(st.tool ?? '') && tools) return pickAt(p, e.shiftKey);
    if (pen) return;
    if (e.button === 0) view.fit ? zoomAt(__PAD__ ? Math.max(g.scale * 2, proxy) : 1, p.x, p.y) : onView({ ...view, fit: true });
  };
  const [rx, ry, rw, rh] = g.rect.map((n) => n / dpr), cursor = pen && st.brush.mode !== 'outline' ? 'none' : st.tool && tools && !cropping ? 'crosshair' : view.fit ? 'zoom-in' : 'grab';
  return <div ref={box} className="viewer" style={{ cursor: cropping ? 'default' : cursor }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { if (tools) setPixel(null); if (ring.current) ring.current.style.opacity = '0'; }}>
    {!shown && thumb && !cropping && <img className="ph" src={thumb} alt="" draggable={false} style={{ left: rx, top: ry, width: rw, height: rh, visibility: params.crop.w === 1 && params.crop.h === 1 && !params.crop.rot && !params.crop.angle && !params.crop.tf ? 'visible' : 'hidden' }} />}
    <canvas ref={canvas} key={main ? 'gpu' : 'cpu'} style={{ width: size.w, height: size.h, opacity: shown ? 1 : 0 }} aria-label={photo.name} role="img" />
    {tools && st.before === 'split' && !cropping && shown && <Split x={rx} y={ry} w={rw} h={rh} max={size} />}
    {tools && st.before === 'full' && <span className="tag">Before</span>}{mode === 'before' && <span className="tag">Before</span>}
    {tools && st.overlayAlways && !cropping && <Guides kind={st.overlay} alpha={st.overlayAlpha} x={rx} y={ry} w={rw} h={rh} />}
    {cropping && <CropFrame stage={stage} dpr={dpr} id={photo.id} />}
    {pen && st.brush.mode !== 'outline' && <i ref={ring} className="ring" style={{ width: brushR * 2, height: brushR * 2, margin: -brushR, opacity: 0 }} />}{lasso && <svg className="guides"><path d={`${lassoPath()}Z`} fill="#ff3b4a22" stroke="#fff" strokeWidth={1} /></svg>}
    {mask && <div className="cropbar" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}><span>{mask.name}</span><button className={`btn${st.maskShow ? ' live' : ''}`} onClick={() => set({ maskShow: !st.maskShow })}>Selection<kbd>O</kbd></button><button className="btn pri" onClick={finishTool}>Done<kbd>Enter</kbd></button></div>}
    {level && <svg className="guides"><line x1={level[0]} y1={level[1]} x2={level[2]} y2={level[3]} stroke="#fff" /></svg>}
    {(error || photo.status === 'error' || photo.status === 'unsupported') && <div className="empty"><p>{error || photo.error || 'This file cannot be shown.'}</p></div>}
  </div>;
};
const Split = ({ x, y, w, h, max }: { x: number; y: number; w: number; h: number; max: { w: number; h: number } }) => {
  const split = useStore((s) => s.split), on = useRef(false), px = x + split * w, top = Math.max(0, y);
  return <div className="split" style={{ left: px, top, height: Math.min(max.h, y + h) - top }} onPointerDown={(e) => { e.stopPropagation(); on.current = true; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={(e) => { if (on.current) { const r = e.currentTarget.parentElement!.getBoundingClientRect(); set({ split: Math.min(1, Math.max(0, (e.clientX - r.left - x) / w)) }); } }} onPointerUp={() => { on.current = false; }}><span>Before</span><span>After</span></div>;
};

// ---- crop --------------------------------------------------------------------------------------------
interface Stage { toUv: Affine; scale: number; rect: [number, number, number, number]; W: number; H: number; crop: Crop; /** Corners of the whole photograph on screen. */ edge: [number, number][] }
/** The whole photograph is always on screen and stays still: only the frame moves, up to the very edge. */
const stageOf = (photo: Photo, crop: Crop, W: number, H: number, dpr: number): Stage => {
  const [iw, ih] = orientedSize(photo.w || 1, photo.h || 1, crop), t = (crop.angle * Math.PI) / 180, C = Math.cos(t), S = Math.sin(t), px = 30 * dpr, py = 48 * dpr;
  const turn = ([x, y]: [number, number]): [number, number] => [C * x + S * y, -S * x + C * y], q = outline(iw, ih, crop).map(turn), xs = q.map((p) => p[0]), ys = q.map((p) => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const s = Math.max(0.001, Math.min((W - px * 2) / (x1 - x0), (H - py * 2) / (y1 - y0))), at = ([x, y]: [number, number]): [number, number] => [W / 2 + (x - (x0 + x1) / 2) * s, H / 2 + (y - (y0 + y1) / 2) * s];
  const [mx, my] = at(turn([crop.cx * iw, crop.cy * ih])), w = crop.w * iw * s, h = crop.h * ih * s, x = mx - w / 2, y = my - h / 2;
  return { toUv: [1 / w, 0, -x / w, 0, 1 / h, -y / h], scale: s, rect: [x, y, w, h], W: iw, H: ih, crop, edge: q.map(at) };
};
const CropFrame = ({ stage, dpr, id }: { stage: Stage; dpr: number; id: number }) => {
  const s = useStore((q) => q), root = useRef<HTMLDivElement>(null), d = useRef<{ x: number; y: number; c: Crop; k: string; a: number; turned: number; w: number; h: number } | null>(null), [turning, setTurning] = useState(false), [x, y, w, h] = stage.rect.map((n) => n / dpr);
  /** Direction from the centre of the frame to the pointer, in degrees. */
  const bearing = (e: PE) => { const r = root.current!.getBoundingClientRect(); return (Math.atan2(e.clientY - r.top - y - h / 2, e.clientX - r.left - x - w / 2) * 180) / Math.PI; };
  const start = (k: string) => (e: PE) => {
    if (e.button) return; e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); const c = stage.crop;
    const b = k === 'turn' ? angleBase(id, c) : c; d.current = { x: e.clientX, y: e.clientY, c, k, a: bearing(e), turned: 0, w: b.w, h: b.h }; if (k === 'turn') setTurning(true);
  };
  const move = (e: PE) => {
    const o = d.current; if (!o) return; const f = dpr / stage.scale, mx = (e.clientX - o.x) * f, my = (e.clientY - o.y) * f, { W, H } = stage;
    if (o.k === 'turn') {
      const a = bearing(e); o.turned += ((a - o.a + 540) % 360) - 180; o.a = a; // the picture follows the hand
      let to = Math.max(-45, Math.min(45, o.c.angle - o.turned)); if (e.shiftKey) to = Math.round(to); else if (Math.abs(to) < 0.15) to = 0;
      const crop = constrain(W, H, { ...o.c, w: o.w, h: o.h, angle: +to.toFixed(2) }); return change('Straighten', () => ({ crop }));
    }
    const crop = o.k === 'move' ? moveCrop(o.c, W, H, mx, my) : resizeCrop(o.c, W, H, o.k, mx, my, ratioOf(o.c.ratio, W, H) ?? (e.shiftKey ? (o.c.w * W) / (o.c.h * H) : null));
    delete crop.auto; change('Crop', () => ({ crop }));
  };
  const up = () => { const o = d.current; if (!o) return; d.current = null; setTurning(false); commit(); }, ev = { onPointerMove: move, onPointerUp: up, onPointerCancel: up };
  const angle = stage.crop.angle, line = `M${stage.edge.map((p) => `${p[0] / dpr} ${p[1] / dpr}`).join('L')}Z`, grid = Array.from({ length: 11 }, (_, i) => (i + 1) / 12);
  return <div ref={root} className="cropper">
    <div className="turn" title="Drag to rotate" onPointerDown={start('turn')} {...ev} />
    <svg className="guides"><path d={line} fill="none" stroke="#fff" strokeOpacity={0.45} strokeWidth={1} /></svg>
    <div className="crop" style={{ left: x, top: y, width: w, height: h }} onPointerDown={start('move')} onDoubleClick={(e) => { if (e.target === e.currentTarget) finishTool(); }} {...ev}>{['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw'].map((k) => <i key={k} className={`h ${k}`} onPointerDown={start(k)} {...ev} />)}<em>{angle ? `${angle > 0 ? '+' : ''}${angle.toFixed(1)}°   ` : ''}{Math.round(stage.crop.w * stage.W)} × {Math.round(stage.crop.h * stage.H)}</em></div>
    {turning ? <svg className="guides" style={{ left: x, top: y, width: w, height: h, opacity: 0.4 }}><path d={grid.map((q) => `M${q * w} 0V${h}M0 ${q * h}H${w}`).join('')} fill="none" stroke="#fff" strokeWidth={0.75} /></svg> : <Guides kind={s.overlay} alpha={s.overlayAlpha} x={x} y={y} w={w} h={h} />}
    <div className="cropbar" onPointerDown={(e) => e.stopPropagation()}><button className="btn" onClick={resetCrop}>Reset</button><button className="btn pri" onClick={finishTool}>Done<kbd>Enter</kbd></button></div>
  </div>;
};
/** Drawn in the interface only. The exporter has no knowledge of these lines. */
export const Guides = ({ kind, alpha, x, y, w, h }: { kind: Overlay; alpha: number; x: number; y: number; w: number; h: number }) => {
  if (kind === 'none') return null; const P = 0.381966, at = (v: number[]) => v.map((q) => `M${q * w} 0V${h}M0 ${q * h}H${w}`).join(''); let d = '';
  if (kind === 'thirds') d = at([1 / 3, 2 / 3]); else if (kind === 'ratio') d = at([P, 1 - P]); else if (kind === 'cross') d = at([0.5]);
  else if (kind === 'symmetry') d = `${at([0.25, 0.5, 0.75])}M0 0L${w} ${h}M${w} 0L0 ${h}`;
  else if (kind === 'diagonal') { const m = Math.min(w, h); d = `M0 0L${m} ${m}M${w} 0L${w - m} ${m}M0 ${h}L${m} ${h - m}M${w} ${h}L${w - m} ${h - m}`; }
  else { // golden spiral: quarter arcs in successive golden rectangles, stretched to the frame
    let a = 0, b = 0, c = 1, e = 1; const g = 0.618034, pts: string[] = [];
    for (let i = 0; i < 9; i++) { const k = i % 4, sx = k % 2 ? c : c * g, sy = k % 2 ? e * g : e; let X = a, Y = b; if (k === 2) X = a + c - sx; if (k === 3) Y = b + e - sy; const [p, q] = k === 0 ? [[X, Y + sy], [X + sx, Y]] : k === 1 ? [[X, Y], [X + sx, Y + sy]] : k === 2 ? [[X + sx, Y], [X, Y + sy]] : [[X + sx, Y + sy], [X, Y]]; pts.push(`${i ? '' : `M${p[0] * w} ${p[1] * h}`}A${sx * w} ${sy * h} 0 0 1 ${q[0] * w} ${q[1] * h}`); if (k === 0) { a += sx; c -= sx; } else if (k === 1) { b += sy; e -= sy; } else if (k === 2) c -= sx; else e -= sy; }
    d = pts.join('');
  }
  return <svg className="guides" style={{ left: x, top: y, width: w, height: h, opacity: alpha }}><path d={d} fill="none" stroke="#fff" strokeWidth={0.75} vectorEffect="non-scaling-stroke" /></svg>;
};

export const MainView = () => {
  const s = useStore((x) => x), photo = s.active !== null ? s.photos.get(s.active) : undefined; if (!photo) return s.photos.size && s.order.length ? <div className="empty"><p>Select a photograph.</p></div> : <Empty />;
  const base = editOf(photo.id, s), hover = s.hoverPreset ? s.presets.find((p) => p.id === s.hoverPreset) : null, params = hover ? hoverParams(base, hover) : base, onView = (view: ViewState) => set({ view }), m = s.distraction || s.fullscreen ? 0 : MARGIN;
  if (s.before === 'side' && s.tool !== 'crop') return <div className="side"><Viewer photo={photo} params={params} view={s.view} onView={onView} mode="before" margin={m} /><Viewer photo={photo} params={params} view={s.view} onView={onView} tools margin={m} /></div>;
  return <Viewer photo={photo} params={params} view={s.view} onView={onView} tools margin={m} />;
};
let hoverMemo: { b: Params; id: string; p: Params } | null = null;
const hoverParams = (b: Params, h: Parameters<typeof presetParams>[0]): Params => { if (hoverMemo?.b !== b || hoverMemo.id !== h.id) hoverMemo = { b, id: h.id, p: presetParams(h, b) }; return hoverMemo.p; };
export const Compare = () => {
  const s = useStore((x) => x), sel = s.order.filter((i) => s.selection.has(i)), i = s.active === null ? -1 : s.order.indexOf(s.active), ids = (sel.length > 1 ? sel : s.order.slice(Math.max(0, Math.min(i, s.order.length - 2)), Math.max(0, Math.min(i, s.order.length - 2)) + 2)).slice(0, 4);
  if (!ids.length) return <div className="empty"><p>Select two to four photographs to compare.</p></div>;
  return <div className={`cmp n${ids.length}`}>{ids.map((id) => { const p = s.photos.get(id)!; return <div key={id} className={id === s.active ? 'act' : ''} onPointerDownCapture={() => { if (s.active !== id) set({ active: id }); }}><Viewer photo={p} params={editOf(id, s)} view={s.view} onView={(view) => set({ view })} margin={10} /><footer><span>{p.name}</span><b className="stars">{'★'.repeat(p.rating)}</b><span className="mono">{p.shutter} {p.aperture ? `f/${p.aperture}` : ''} {p.iso ? `ISO ${p.iso}` : ''}</span></footer></div>; })}</div>;
};
