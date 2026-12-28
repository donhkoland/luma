/** Grid, list and filmstrip. All three are virtualised: only what is on screen exists in the DOM. */
import { memo, useEffect, useRef, useState } from 'react';
import type { Params } from '../engine/params.ts';
import { lookVars } from '../presets/hue.ts';
import type { Photo } from '../shared/types.ts';
import { activate, copyAdjustments, quickCopy, paste, pasteColor, reset, select, selected, setMeta, setMode, startExport } from './actions.ts';
import { platform } from './platform.ts';
import { drawSmall } from './render.ts';
import { attempt, get, set, toast, useStore } from './store.ts';
import { Icon, LABELS, LABEL_NAMES, bytes, menu, useSize } from './ui.tsx';

/** Picture of a photograph with its edits applied. Falls back to the plain thumbnail until rendered. */
export const Thumb = memo(({ photo, params, edge }: { photo: Photo; params: Params | undefined; edge: number }) => {
  const canvas = useRef<HTMLCanvasElement>(null), [url, setUrl] = useState<string | null>(null), [failed, setFailed] = useState(false), ok = photo.status === 'ok';
  useEffect(() => { let live = true; setFailed(false); if (ok) { const u = platform.thumb(photo); if (typeof u === 'string') setUrl(u); else void u.then((x) => live && setUrl(x), () => live && setFailed(true)); } return () => { live = false; }; }, [photo.id, photo.mtime, ok]);
  useEffect(() => { const c = canvas.current; if (!c || !params || !ok) return; let live = true; const t = setTimeout(() => drawSmall(c, photo, params, edge, () => live), 60); return () => { live = false; clearTimeout(t); }; }, [params, photo.id, photo.mtime, edge, ok]);
  if (!ok || failed) return <span className="none">{photo.status === 'pending' ? '' : photo.status === 'unsupported' ? photo.ext.toUpperCase() : 'Unreadable'}</span>;
  return <>{url && <img src={url} alt="" draggable={false} decoding="async" onError={() => setFailed(true)} />}{params && <canvas ref={canvas} key={photo.id} className="edited" />}</>;
}, (a, b) => a.photo.id === b.photo.id && a.photo.mtime === b.photo.mtime && a.photo.status === b.photo.status && a.params === b.params && a.edge === b.edge);

const click = (e: React.MouseEvent, id: number) => { if (__PAD__ && !get().multi) { if (get().mode !== 'develop') { select(id); setMode('develop'); } else if (id !== get().active) select(id); } else select(id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey || get().multi ? 'toggle' : 'one'); };
export const photoMenu = (e: React.MouseEvent, id: number) => {
  if (!get().selection.has(id)) select(id);
  const n = selected().length, s = get(), photo = s.photos.get(id)!, cols = s.collections.filter((c) => c.kind === 'photo'), paths = () => selected().map((i) => get().photos.get(i)!.path);
  menu(e, [
    { label: 'Open in Develop', run: () => setMode('develop'), key: 'D' }, { label: 'Compare', run: () => setMode('compare'), key: 'C' }, { sep: true, label: '' },
    { label: 'Copy Adjustments', run: () => quickCopy(id), key: 'Ctrl+C' }, { label: 'Choose What to Copy…', run: copyAdjustments }, { label: 'Create Preset from This Photo…', run: () => { select(id); set({ dialog: { kind: 'savePreset' } }); }, disabled: !s.edits.has(id), key: 'Ctrl+Shift+N' }, { label: `Paste Adjustments${n > 1 ? ` to ${n}` : ''}`, run: paste, disabled: !s.clipboard, key: 'Ctrl+V' }, { label: 'Paste Color Only', run: pasteColor, disabled: !s.clipboard }, { label: 'Reset Selected', run: () => reset('selected') }, { sep: true, label: '' },
    ...cols.map((c) => ({ label: `Add to “${c.name}”`, run: () => void attempt(platform.api.changeCollection(c.id, paths(), []).then(async () => { set({ collections: await platform.api.collections() }); toast(`Added to ${c.name}`); })) })),
    ...(s.collection !== null ? [{ label: 'Remove from this collection', run: () => { const ids = selected(), c = s.collection!; void attempt(platform.api.changeCollection(c, [], paths()).then(async () => { const photos = new Map(get().photos); ids.forEach((i) => photos.delete(i)); set({ photos, order: get().order.filter((i) => !ids.includes(i)), active: null, selection: new Set(), collections: await platform.api.collections() }); })); } }] : []),
    { label: 'New collection from selection…', run: () => set({ dialog: { kind: 'prompt', data: { title: 'New collection', label: 'Name', action: 'Create', run: async (name: string) => { const c = await platform.api.createCollection(name, 'photo'); await platform.api.changeCollection(c, paths(), []); set({ collections: await platform.api.collections() }); } } } }) },
    { sep: true, label: '' }, ...LABEL_NAMES.map((l, i) => ({ label: `Label: ${l}`, run: () => setMeta({ label: i }, i ? `Label ${l}` : 'Label removed') })), { sep: true, label: '' },
    { label: `Export ${n > 1 ? `${n} photographs` : 'photograph'}`, run: () => void startExport() }, { label: 'Show in folder', run: () => void platform.api.reveal(photo.path), disabled: __WEB__ },
  ]);
};
const Marks = ({ p, edited }: { p: Photo; edited: boolean }) => <>{p.flag === 1 && <Icon n="flag" size={10} fill />}{p.flag === -1 && <Icon n="reject" size={10} />}{p.rating > 0 && <b className="stars">{'★'.repeat(p.rating)}</b>}{edited && <i className="ed" title="Edited" />}{p.label > 0 && <i className="lb" style={{ background: LABELS[p.label] }} />}</>;

/** Frame in the colour of the look the photograph started from. */
const origin = (p: Params | undefined) => (p?.from ? lookVars(p.from.name, p.from.family) : undefined);
const Cell = memo(({ photo, params, x, y, w, h, on, active }: { photo: Photo; params: Params | undefined; x: number; y: number; w: number; h: number; on: boolean; active: boolean }) =>
  <div className={`cell${on ? ' on' : ''}${active ? ' act' : ''}${photo.flag === -1 ? ' rej' : ''}`} role="option" aria-selected={on} aria-label={photo.name} style={{ transform: `translate(${x}px,${y}px)`, width: w, height: h }} onClick={(e) => click(e, photo.id)} onDoubleClick={() => { if (!__PAD__) setMode('loupe'); }} onContextMenu={(e) => photoMenu(e, photo.id)}>
    <div className={`pic${params?.from ? ' from' : ''}`} style={origin(params)}><Thumb photo={photo} params={params} edge={Math.min(512, Math.round(w * devicePixelRatio))} />{params?.from && w > 120 && <span className="nm">{params.from.name}</span>}</div>
    <div className="cap"><span>{photo.name}</span><Marks p={photo} edited={!!params} /></div>
  </div>);

export const useScroll = (rowH: number, rows: number, view: number, horizontal = false) => {
  const [top, setTop] = useState(0), first = Math.max(0, Math.floor(top / rowH) - 2), last = Math.min(rows, Math.ceil((top + view) / rowH) + 2);
  return { first, last, onScroll: (e: React.UIEvent<HTMLElement>) => setTop(horizontal ? e.currentTarget.scrollLeft : e.currentTarget.scrollTop) };
};
export const Empty = () => {
  const s = useStore((x) => x); if (s.photos.size) return <div className="empty"><p>No photographs match the current filters.</p><button className="btn" onClick={() => { void import('./actions.ts').then((a) => a.setFilters({ text: '', folder: null, minRating: 0, flags: [], labels: [], edited: '', ext: '' })); }}>Clear filters</button></div>;
  if (s.root || s.collection !== null) return <div className="empty"><p>{s.scan ? 'Reading folder…' : 'There are no photographs here.'}</p></div>;
  return <div className="empty start"><h1>LUMA</h1><p>Open a folder of photographs to begin. Originals are only read, never changed.</p><button className="btn pri" onClick={() => void import('./actions.ts').then((a) => a.openFolder())}>Open folder</button>
    {s.recent.length > 0 && <ul>{s.recent.slice(0, 5).map((r) => <li key={r}><button onClick={() => void import('./actions.ts').then((a) => a.openFolder(r))}>{r}</button></li>)}</ul>}</div>;
};
export const Grid = () => {
  const s = useStore((x) => x), [ref, size] = useSize<HTMLDivElement>(), pad = 14, gap = 10, cols = Math.max(1, Math.floor((size.w - pad * 2 + gap) / (s.thumb + gap))), w = Math.floor((size.w - pad * 2 + gap) / cols) - gap, h = Math.round(w * 0.8) + 24, rowH = h + gap, rows = Math.ceil(s.order.length / cols);
  const v = useScroll(rowH, rows, size.h);
  useEffect(() => { gridCols = cols; }, [cols]);
  useEffect(() => { const el = ref.current, i = s.active === null ? -1 : s.order.indexOf(s.active); if (!el || i < 0 || !size.h) return; const y = Math.floor(i / cols) * rowH; if (y < el.scrollTop) el.scrollTop = y; else if (y + rowH + pad > el.scrollTop + size.h) el.scrollTop = y + rowH + pad * 2 - size.h; }, [s.active, cols, size.h]);
  if (!s.order.length) return <Empty />;
  return <div className="scroll grid" ref={ref} onScroll={v.onScroll} role="listbox" aria-multiselectable aria-label="Photographs" onWheel={(e) => { if (e.ctrlKey) set({ thumb: Math.min(480, Math.max(90, get().thumb - Math.sign(e.deltaY) * 20)) }); }}><div style={{ height: rows * rowH + pad * 2, position: 'relative' }}>
    {size.w > 0 && s.order.slice(v.first * cols, v.last * cols).map((id, k) => { const i = v.first * cols + k, p = s.photos.get(id)!; return <Cell key={id} photo={p} params={s.edits.get(id)} x={pad + (i % cols) * (w + gap)} y={pad + Math.floor(i / cols) * rowH} w={w} h={h} on={s.selection.has(id)} active={id === s.active} />; })}
  </div></div>;
};
export let gridCols = 1;
const COLS: [string, string, (p: Photo) => string][] = [['name', 'Name', (p) => p.name], ['folder', 'Folder', (p) => p.folder], ['ext', 'Format', (p) => p.ext.toUpperCase()], ['res', 'Dimensions', (p) => (p.w ? `${p.w} × ${p.h}` : p.error)], ['bits', 'Depth', (p) => (p.bits ? `${p.bits}-bit` : '')], ['profile', 'Profile', (p) => p.profile], ['size', 'Size', (p) => bytes(p.size)], ['taken', 'Captured', (p) => (p.taken ? new Date(p.taken).toLocaleString() : '')], ['camera', 'Camera', (p) => p.camera], ['exif', 'Exposure', (p) => [p.shutter, p.aperture && `f/${p.aperture}`, p.iso && `ISO ${p.iso}`].filter(Boolean).join('  ')]];
export const List = () => {
  const s = useStore((x) => x), [ref, size] = useSize<HTMLDivElement>(), rowH = 40, v = useScroll(rowH, s.order.length, size.h);
  useEffect(() => { const el = ref.current, i = s.active === null ? -1 : s.order.indexOf(s.active); if (!el || i < 0) return; const y = i * rowH; if (y < el.scrollTop) el.scrollTop = y; else if (y + rowH + 28 > el.scrollTop + size.h) el.scrollTop = y + rowH + 28 - size.h; }, [s.active, size.h]);
  if (!s.order.length) return <Empty />;
  return <div className="scroll list" ref={ref} onScroll={v.onScroll}><div className="lh"><span />{COLS.map(([k, l]) => <span key={k}>{l}</span>)}<span /></div><div style={{ height: s.order.length * rowH, position: 'relative' }}>
    {s.order.slice(v.first, v.last).map((id, k) => { const p = s.photos.get(id)!; return <div key={id} className={`lr${s.selection.has(id) ? ' on' : ''}`} style={{ transform: `translateY(${(v.first + k) * rowH}px)` }} onClick={(e) => click(e, id)} onDoubleClick={() => setMode('loupe')} onContextMenu={(e) => photoMenu(e, id)}><span className="pic"><Thumb photo={p} params={s.edits.get(id)} edge={96} /></span>{COLS.map(([c, , f]) => <span key={c} title={f(p)}>{f(p)}</span>)}<span className="cap"><Marks p={p} edited={s.edits.has(id)} /></span></div>; })}
  </div></div>;
};
export const Filmstrip = () => {
  const s = useStore((x) => x), [ref, size] = useSize<HTMLDivElement>(), h = s.panels.filmH - 14, w = Math.round(h * 1.25), step = w + 6, v = useScroll(step, s.order.length, size.w, true);
  useEffect(() => { const el = ref.current, i = s.active === null ? -1 : s.order.indexOf(s.active); if (el && i >= 0) el.scrollLeft = i * step - size.w / 2 + step / 2; }, [s.active, size.w, step]);
  return <div className="film scroll" ref={ref} style={{ height: s.panels.filmH }} onScroll={v.onScroll} onWheel={(e) => { if (!e.shiftKey) e.currentTarget.scrollLeft += e.deltaY; }}><div style={{ width: s.order.length * step + 12, height: '100%', position: 'relative' }}>
    {s.order.slice(v.first, v.last).map((id, k) => { const p = s.photos.get(id)!; return <div key={id} className={`fc${s.selection.has(id) ? ' on' : ''}${id === s.active ? ' act' : ''}${p.flag === -1 ? ' rej' : ''}${s.edits.get(id)?.from ? ' from' : ''}`} title={`${p.name}${s.edits.get(id)?.from ? `\n${s.edits.get(id)!.from!.name}` : ''}`} style={{ ...origin(s.edits.get(id)), transform: `translateX(${6 + (v.first + k) * step}px)`, width: w, height: h }} onClick={(e) => { if (!e.shiftKey && !e.ctrlKey && !e.metaKey && get().selection.size > 1 && get().selection.has(id)) activate(id); else click(e, id); }} onContextMenu={(e) => photoMenu(e, id)}><Thumb photo={p} params={s.edits.get(id)} edge={200} />{p.label > 0 && <i className="lb" style={{ background: LABELS[p.label] }} />}{s.edits.has(id) && <i className="ed" />}</div>; })}
  </div></div>;
};
/** The filmstrip standing up, for the layout with presets along the bottom. */
export const Roll = () => {
  const s = useStore((x) => x), [ref, size] = useSize<HTMLDivElement>(), w = size.w - 24, h = Math.round(w * 0.72), step = h + 10, v = useScroll(step, s.order.length, size.h);
  useEffect(() => { const el = ref.current, i = s.active === null ? -1 : s.order.indexOf(s.active); if (!el || i < 0 || !size.h) return; const y = i * step; if (y < el.scrollTop) el.scrollTop = y; else if (y + step > el.scrollTop + size.h) el.scrollTop = y + step + 6 - size.h; }, [s.active, size.h, step]);
  return <div className="scroll roll" ref={ref} onScroll={v.onScroll}>{w > 40 && <div style={{ height: s.order.length * step + 12, position: 'relative' }}>
    {s.order.slice(v.first, v.last).map((id, k) => { const p = s.photos.get(id)!, e = s.edits.get(id); return <div key={id} className={`fc${s.selection.has(id) ? ' on' : ''}${id === s.active ? ' act' : ''}${p.flag === -1 ? ' rej' : ''}${e?.from ? ' from' : ''}`} title={`${p.name}${e?.from ? `\n${e.from.name}` : ''}`} aria-label={p.name} style={{ ...origin(e), transform: `translate(12px,${(v.first + k) * step + 3}px)`, width: w, height: h }} onClick={(x) => { if (!x.shiftKey && !x.ctrlKey && !x.metaKey && get().selection.size > 1 && get().selection.has(id)) activate(id); else click(x, id); }} onContextMenu={(x) => photoMenu(x, id)}><Thumb photo={p} params={e} edge={Math.min(512, Math.round(w * devicePixelRatio))} />{p.label > 0 && <i className="lb" style={{ background: LABELS[p.label] }} />}{e && <i className="ed" />}</div>; })}
  </div>}</div>;
};
