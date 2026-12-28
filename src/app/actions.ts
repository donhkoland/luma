import { apply as mat, dec, whiteBalance, workToOklab, SRGB_SOURCE } from '../engine/color.ts';
import { evalCurve } from '../engine/curves.ts';
import { MASK_KEYS, MAX_MASKS, newMask, type Mask } from '../engine/mask.ts';
import { bestCrop, transformCrop, constrain, orientedSize } from '../engine/geom.ts';
import { COLOR_ONLY_GROUPS, DEFAULTS, DEFAULT_CROP, NO_TRANSFORM, OWN_GROUPS, maskAdjustments, changedKeys, defaults, isDefault, keysOf, mix, pick, same, type Crop, type Group, type ParamKey, type Params } from '../engine/params.ts';
import type { PresetInfo } from '../presets/types.ts';
import type { ExportSettings, OpenResult, Photo } from '../shared/types.ts';
import { recognise } from '../presets/hue.ts';
import { platform } from './platform.ts';
import { NO_FILTERS, attempt, get, set, toast, type Mode, type State, type UndoEntry } from './store.ts';

const NEUTRAL = defaults();
export const editOf = (id: number | null, s: State = get()): Params => (id !== null && s.edits.get(id)) || NEUTRAL;
export const activePhoto = (s: State = get()): Photo | null => (s.active !== null ? s.photos.get(s.active) ?? null : null);
export const selected = (s: State = get()): number[] => { const v = s.order.filter((i) => s.selection.has(i)); return v.length ? v : s.active !== null ? [s.active] : []; };
const usable = (ids: number[]) => ids.filter((i) => get().photos.get(i)?.status === 'ok');

// ---- browsing ------------------------------------------------------------------------------------
export const reorder = (s: State = get()): number[] => {
  const f = s.filters, t = f.text.trim().toLowerCase(), list = [...s.photos.values()].filter((p) =>
    (f.folder === null || p.folder === f.folder || p.folder.startsWith(`${f.folder}\\`) || p.folder.startsWith(`${f.folder}/`) || f.folder === '') && (!t || `${p.name} ${p.camera} ${p.lens} ${p.folder}`.toLowerCase().includes(t)) &&
    p.rating >= f.minRating && (!f.flags.length || f.flags.includes(p.flag)) && (!f.labels.length || f.labels.includes(p.label)) && (!f.edited || (f.edited === 'yes') === s.edits.has(p.id)) && (!f.ext || p.ext === f.ext));
  const col = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }), k = s.sort, dir = s.desc ? -1 : 1, name = (a: Photo, b: Photo) => col.compare(a.folder, b.folder) || col.compare(a.name, b.name);
  const val = (p: Photo) => k === 'taken' ? p.taken || p.mtime : k === 'res' ? p.w * p.h : k === 'mtime' ? p.mtime : k === 'size' ? p.size : p.rating;
  return list.sort((a, b) => dir * (k === 'name' ? name(a, b) : k === 'ext' ? col.compare(a.ext, b.ext) : val(a) - val(b)) || name(a, b)).map((p) => p.id);
};
const refresh = (p: Partial<State> = {}) => set((s) => { const n = { ...s, ...p }, order = reorder(n); let active = n.active; if (active === null || !order.includes(active)) { const i = active === null ? order.findIndex((x) => n.photos.get(x)!.status === 'ok') : Math.max(0, s.order.indexOf(active)); active = order[Math.min(i, order.length - 1)] ?? null; } const keep = new Set([...n.selection].filter((i) => n.photos.has(i) && order.includes(i))); if (!keep.size && active !== null) keep.add(active); return { ...p, order, active, selection: keep }; });
export const setFilters = (f: Partial<State['filters']>) => refresh({ filters: { ...get().filters, ...f } });
export const setSort = (sort: State['sort'], desc = get().desc) => { refresh({ sort, desc }); void platform.api.setPref('sort', { sort, desc }); };

const load = (r: OpenResult, collection: number | null) => {
  commit(); const photos = new Map(r.photos.map((p) => [p.id, p])), edits = new Map(Object.entries(r.edits).map(([k, v]) => [+k, v]));
  refresh({ root: r.root, collection, photos, edits, filters: NO_FILTERS, selection: new Set(), active: null, anchor: null, undo: [], redo: [], applied: new Map(), report: null, scan: collection === null ? { done: 0, total: 0 } : null, history: [], historyFor: null, tool: null, view: { fit: true, scale: 1, cx: 0.5, cy: 0.5 } });
  markOrigins();
};
export const openFolder = async (path?: string | null): Promise<void> => {
  const dir = path ?? await attempt(platform.api.pickFolder()); if (!dir) return;
  const r = await attempt(platform.api.openFolder(dir)); if (!r) return;
  load(r, null); const recent = [r.root, ...get().recent.filter((x) => x !== r.root)].slice(0, 8); set({ recent, mode: get().mode === 'export' ? 'grid' : get().mode }); void platform.api.setPref('recent', recent); saveSession();
};
export const openCollection = async (id: number) => { const r = await attempt(platform.api.openCollection(id)); if (r) { load(r, id); setMode('grid'); } };
let sessionTimer = 0;
export const saveSession = () => { clearTimeout(sessionTimer); sessionTimer = window.setTimeout(() => { const s = get(); if (s.collection === null && s.root) void platform.api.setPref('session', { folder: s.root, active: activePhoto(s)?.path ?? null, mode: s.mode }); }, 500); };

export const select = (id: number, how: 'one' | 'toggle' | 'range' = 'one') => {
  commit(); const s = get(); let sel = new Set(s.selection), anchor = s.anchor ?? s.active;
  if (how === 'one') { sel = new Set([id]); anchor = id; } else if (how === 'toggle') { if (sel.has(id) && sel.size > 1) { sel.delete(id); set({ selection: sel, active: s.active === id ? [...sel][0] : s.active }); return; } sel.add(id); anchor = id; }
  else { const a = s.order.indexOf(anchor ?? id), b = s.order.indexOf(id); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) sel.add(s.order[i]); }
  set({ selection: sel, active: id, anchor, tool: null, mask: null }); saveSession();
};
export const activate = (id: number) => { commit(); set((s) => ({ active: id, selection: s.selection.has(id) ? s.selection : new Set([id]), tool: null, mask: null })); saveSession(); };
export const step = (d: number, extend = false) => { const s = get(); if (!s.order.length) return; const i = Math.min(s.order.length - 1, Math.max(0, (s.active === null ? 0 : s.order.indexOf(s.active)) + d)); if (extend) select(s.order[i], 'range'); else if (s.selection.size > 1 && s.selection.has(s.order[i]) && s.mode !== 'grid' && s.mode !== 'list') activate(s.order[i]); else select(s.order[i]); };
export const selectAll = () => set((s) => ({ selection: new Set(s.order) }));
export const deselect = () => set((s) => ({ selection: new Set(s.active !== null ? [s.active] : []) }));
export const setMode = (mode: Mode) => { commit(); const s = get(); set({ mode, back: s.mode === mode ? s.back : s.mode, tool: null, mask: null, hoverPreset: null, ...(innerWidth < 900 ? { panels: { ...s.panels, left: false, right: mode === 'develop' || mode === 'export' } } : {}), ...(mode === 'develop' && s.leftTab === 'library' ? { leftTab: 'presets' as const } : mode === 'grid' && s.leftTab !== 'library' ? { leftTab: 'library' as const } : {}) }); saveSession(); };

// ---- history -------------------------------------------------------------------------------------
const put = (map: Map<number, Params>, id: number, p: Params | null) => { if (isDefault(p)) map.delete(id); else map.set(id, p!); };
const persist = (e: { id: number; params: Params | null }[], label: string) => { void attempt(platform.api.saveEdits(e, label).then(() => { const a = get().active; if (a !== null && get().leftTab === 'history') void loadHistory(a); })); };
const record = (u: UndoEntry) => set((s) => ({ undo: [...s.undo.slice(-199), u], redo: [] }));
export const loadHistory = async (id: number) => { const h = await attempt(platform.api.history(id)); if (h && get().active === id) set({ history: h, historyFor: id }); };

/** The mask being edited, if the photograph on screen has it. */
export const openMask = (s: State = get()): Mask | null => (s.mask && s.mode === 'develop' && s.active !== null ? s.edits.get(s.active)?.masks.find((m) => m.id === s.mask) ?? null : null);
/** What the sliders show: the edit, or the adjustments of the open mask. */
export const panelOf = (p: Params, m: Mask | null): Params => (m ? { ...p, ...Object.fromEntries(MASK_KEYS.map((k) => [k, DEFAULTS[k]])), ...m.adj } : p);
const local = new Set<string>(MASK_KEYS);
/** While a mask is open its controls change the mask; anything a mask cannot hold still changes the photograph. */
const toMask = (f: (p: Params, photo: Photo) => Partial<Params>, m: Mask) => (p: Params, photo: Photo): Partial<Params> => {
  const now = p.masks.find((x) => x.id === m.id); if (!now) return f(p, photo);
  const d = f(panelOf(p, now), photo), mine = Object.entries(d).filter(([k]) => local.has(k)); if (!mine.length) return d;
  return { ...Object.fromEntries(Object.entries(d).filter(([k]) => !local.has(k))), masks: p.masks.map((x) => (x === now ? { ...x, adj: maskAdjustments({ ...x.adj, ...Object.fromEntries(mine) }) } : x)) };
};

/** Photographs an adjustment applies to: the active one, or the whole selection with Auto Sync. */
const targets = (): number[] => { const s = get(); if (openMask(s)) return usable([s.active!]); return usable(s.autoSync && s.selection.size > 1 ? selected(s) : s.active !== null ? [s.active] : []); };
let pending: { label: string; before: Map<number, Params | null> } | null = null;
/** Live change. Nothing is written until commit(), so a slider drag is one history step. */
export const change = (label: string, f: (p: Params, photo: Photo) => Partial<Params>, ids = targets()): void => {
  if (!ids.length) return;
  const m = openMask(); if (m && ids.length === 1 && ids[0] === get().active) { const g = toMask(f, m); f = (p, ph) => { const d = g(p, ph); if (d.masks && get().maskShow && !label.startsWith('Mask ')) set({ maskShow: false }); return d; }; if (!/Mask/.test(label)) label = `${m.name}: ${label}`; }
  if (pending && (pending.label !== label || pending.before.size !== ids.length)) commit();
  const lead = ids.includes(get().active!) ? get().active! : ids[0], delta = f(editOf(lead), get().photos.get(lead)!), s = get(), edits = new Map(s.edits); pending ??= { label, before: new Map(ids.map((i) => [i, s.edits.get(i) ?? null])) };
  for (const id of ids) put(edits, id, { ...editOf(id, s), ...(id === lead ? delta : 'crop' in delta ? f(editOf(id, s), s.photos.get(id)!) : delta) });
  set({ edits });
};
export const commit = (): void => {
  if (!pending) return; const { label, before } = pending; pending = null;
  const s = get(), edits = [...before].map(([id, b]) => ({ id, before: b, after: s.edits.get(id) ?? null })).filter((e) => !same(e.before, e.after));
  if (!edits.length) return; record({ label, edits }); persist(edits.map((e) => ({ id: e.id, params: e.after })), label);
};
/** Edits made on another device. The photograph being dragged here is left alone: its own change is about to be saved. */
export const mergeEdits = (e: Record<number, Params | null>, label: string, skip: (id: number) => boolean = () => false): void => {
  const s = get(), edits = new Map(s.edits), log = Object.entries(e).map(([k, after]) => ({ id: +k, before: s.edits.get(+k) ?? null, after })).filter((x) => s.photos.has(x.id) && !pending?.before.has(x.id) && !skip(x.id) && !same(x.before, x.after)); if (!log.length) return;
  log.forEach((x) => put(edits, x.id, x.after)); set({ edits }); record({ label, edits: log }); markOrigins();
};
export const adjust = (label: string, f: (p: Params, photo: Photo) => Partial<Params>, ids?: number[]) => { commit(); change(label, f, ids); commit(); };
const replay = (u: UndoEntry, side: 'before' | 'after') => {
  const s = get(), edits = new Map(s.edits), photos = new Map(s.photos);
  u.edits?.forEach((e) => put(edits, e.id, e[side])); u.meta?.forEach((m) => { const p = photos.get(m.id); if (p) photos.set(m.id, { ...p, ...m[side] }); });
  set({ edits, photos }); if (get().mask && !openMask()) set({ mask: null, tool: null });
  if (u.edits) persist(u.edits.map((e) => ({ id: e.id, params: e[side] })), `${side === 'before' ? 'Undo' : 'Redo'}: ${u.label}`);
  u.meta?.forEach((m) => void attempt(platform.api.setMeta([m.id], m[side] as any)));
};
export const undo = () => { commit(); const s = get(), u = s.undo.at(-1); if (!u) return; set({ undo: s.undo.slice(0, -1), redo: [...s.redo, u] }); replay(u, 'before'); toast(`Undo ${u.label}`); };
export const redo = () => { commit(); const s = get(), u = s.redo.at(-1); if (!u) return; set({ redo: s.redo.slice(0, -1), undo: [...s.undo, u] }); replay(u, 'after'); toast(`Redo ${u.label}`); };

// ---- masks ---------------------------------------------------------------------------------------
export const showMask = (on: boolean) => set({ maskShow: on });
export const editMask = (label: string, d: Partial<Mask>, id: string, live = false) => (live ? change : adjust)(label, (p) => ({ masks: p.masks.map((m) => (m.id === id ? { ...m, ...d } : m)) }), get().active === null ? [] : usable([get().active!]));
export const addMask = (kind: Mask['kind']) => {
  const ph = activePhoto(); if (!ph || ph.status !== 'ok') return; commit(); if (get().mode !== 'develop') setMode('develop');
  const list = editOf(ph.id).masks; if (list.length >= MAX_MASKS) return toast(`A photograph can have up to ${MAX_MASKS} masks`, true);
  const base = { color: 'Color', luma: 'Luminance', pen: 'Pen' }[kind]; let n = 1; while (list.some((m) => m.name === `${base} ${n}`)) n++;
  const m = newMask(kind, `${base} ${n}`, ph.w / ph.h); set({ mask: null }); adjust(`Add Mask ${m.name}`, (p) => ({ masks: [...p.masks, m] }), [ph.id]);
  set({ mask: m.id, maskShow: true, before: 'off', tool: kind === 'color' ? 'maskColor' : kind === 'pen' ? 'brush' : null, ...(kind === 'pen' && get().brush.mode === 'sub' ? { brush: { ...get().brush, mode: 'add' as const } } : {}) });
};
export const dropMask = (id: string) => { if (get().mask === id) set({ mask: null, tool: null }); adjust('Delete Mask', (p) => ({ masks: p.masks.filter((m) => m.id !== id) }), usable([get().active!])); };
export const duplicateMask = (id: string, invert = false) => {
  const p = editOf(get().active), m = p.masks.find((x) => x.id === id); if (!m) return; if (p.masks.length >= MAX_MASKS) return toast(`A photograph can have up to ${MAX_MASKS} masks`, true);
  const c: Mask = { ...structuredClone(m), id: newMask(m.kind, '', 1).id, name: `${m.name} ${invert ? 'inverted' : 'copy'}`, ...(invert ? { invert: !m.invert, adj: {} } : {}) };
  adjust('Duplicate Mask', (q) => ({ masks: [...q.masks, c] }), usable([get().active!])); set({ mask: c.id, tool: null, maskShow: true });
};
/** Working-space Oklab of a colour read from the untouched photograph (sRGB 0..1). */
export const labOf = (rgb: number[]): [number, number, number] => { const l = workToOklab(mat(SRGB_SOURCE.toWorking, rgb.map(dec))); return [+l[0].toFixed(4), +l[1].toFixed(4), +l[2].toFixed(4)]; };

export const setMeta = (m: Partial<Pick<Photo, 'rating' | 'label' | 'flag'>>, label: string, ids = selected()) => {
  if (!ids.length) return; const photos = new Map(get().photos), keys = Object.keys(m) as (keyof typeof m)[], meta = ids.map((id) => { const p = photos.get(id)!; photos.set(id, { ...p, ...m }); return { id, before: Object.fromEntries(keys.map((k) => [k, p[k]])), after: m }; });
  record({ label, meta }); set({ photos }); void attempt(platform.api.setMeta(ids, m)); toast(ids.length > 1 ? `${label} · ${ids.length} photographs` : label);
};

// ---- batch ---------------------------------------------------------------------------------------
const pasteTo = (src: Partial<Params>, ids: number[], label: string) => {
  ids = usable(ids); if (!ids.length) return;
  commit(); const s = get(), edits = new Map(s.edits), log = ids.map((id) => { const before = s.edits.get(id) ?? null; let next = { ...editOf(id, s), ...structuredClone(src) }; if (src.crop) { const p = s.photos.get(id)!, [W, H] = orientedSize(p.w, p.h, src.crop); next = { ...next, crop: constrain(W, H, src.crop) }; } put(edits, id, next); return { id, before, after: edits.get(id) ?? null }; }).filter((e) => !same(e.before, e.after));
  set({ edits }); if (log.length) { record({ label, edits: log }); persist(log.map((e) => ({ id: e.id, params: e.after })), label); }
  toast(`${label} · ${ids.length} photograph${ids.length > 1 ? 's' : ''}`);
};
export const copyWith = (groups: Group[], id = get().active) => { commit(); set({ clipboard: pick(editOf(id), keysOf(groups)), copyGroups: groups }); void platform.api.setPref('copyGroups', groups); toast(`Adjustments of ${(id !== null && get().photos.get(id)?.name) || 'this photograph'} copied`); };
export const copyAdjustments = () => { if (activePhoto()) set({ dialog: { kind: 'copy' } }); };
/** Straight to the clipboard with the groups chosen last time. */
export const quickCopy = (id = get().active) => { if (id !== null) copyWith(get().copyGroups.filter((g) => !OWN_GROUPS.includes(g)), id); };
export const paste = () => { const c = get().clipboard; if (c) pasteTo(c, selected(), 'Paste Adjustments'); else toast('Nothing copied yet'); };
export const pasteColor = () => { const c = get().clipboard; if (!c) return toast('Nothing copied yet'); const k = new Set<string>(keysOf(COLOR_ONLY_GROUPS)); pasteTo(Object.fromEntries(Object.entries(c).filter(([x]) => k.has(x))), selected(), 'Paste Color Only'); };
export const syncTo = (scope: 'selected' | 'all', groups: Group[]) => { const s = get(); if (s.active === null) return; pasteTo(pick(editOf(s.active), keysOf(groups)), (scope === 'all' ? s.order : selected(s)).filter((i) => i !== s.active), scope === 'all' ? 'Sync All' : 'Sync Selected'); set({ copyGroups: groups }); };
export const reset = (scope: 'selected' | 'all') => {
  const ids = (scope === 'all' ? get().order : selected()).filter((i) => get().edits.has(i)); if (!ids.length) return toast('No adjustments to reset');
  const run = () => { pasteTo(defaults(), ids, scope === 'all' ? 'Reset All' : 'Reset Selected'); set({ applied: new Map() }); };
  if (scope === 'all' && ids.length > 1) set({ dialog: { kind: 'confirm', data: { title: 'Reset all photographs', text: `Removes the adjustments of ${ids.length} photographs. You can undo this.`, action: 'Reset All', run } } }); else run();
};

// ---- presets -------------------------------------------------------------------------------------
export const presetParams = (p: PresetInfo, base: Params): Params => ({ ...base, ...structuredClone(p.params), ...(p.lutId ? { lut: { id: p.lutId, name: p.name, amount: p.lutAmount } } : {}), from: p.family === 'Toolkit' ? base.from : { name: p.name, family: p.family }, crop: base.crop });
export const strength = (base: Params, p: PresetInfo, amount: number): Params => mix(base, presetParams(p, base), amount / 100, evalCurve);
/** Give edits made before origins were kept the colour of the look they match. Saved with the next change. */
export const markOrigins = (): void => {
  const s = get(); if (!s.presets.length || ![...s.edits.values()].some((p) => !p.from)) return;
  const find = recognise(s.presets), edits = new Map(s.edits); let n = 0; for (const [id, p] of edits) if (!p.from) { const from = find(p); if (from) { edits.set(id, { ...p, from }); n++; } }
  if (n) set({ edits });
};
export const applyPreset = (p: PresetInfo) => {
  if (!p.usable) return toast('This file has nothing LUMA can apply', true);
  commit(); const s = get(), ids = usable(s.mode === 'develop' && !s.autoSync ? [s.active!] : selected(s)); if (!ids.length) return;
  const applied = new Map(s.applied), edits = new Map(s.edits), log = ids.map((id) => { const prev = applied.get(id), cur = editOf(id, s); const base = prev && same(cur, { ...strengthOf(prev), crop: cur.crop, masks: cur.masks }) ? { ...prev.base, crop: cur.crop, masks: cur.masks } : cur; applied.set(id, { id: p.id, amount: 100, base }); const before = s.edits.get(id) ?? null; put(edits, id, presetParams(p, base)); return { id, before, after: edits.get(id) ?? null }; });
  set({ edits, applied, hoverPreset: null }); record({ label: p.name, edits: log }); persist(log.map((e) => ({ id: e.id, params: e.after })), `Preset: ${p.name}`); if (ids.length > 1) toast(`${p.name} · ${ids.length} photographs`);
};
const strengthOf = (a: { id: string; amount: number; base: Params }): Params => { const p = get().presets.find((x) => x.id === a.id); return p ? strength(a.base, p, a.amount) : a.base; };
export const setPresetAmount = (amount: number) => {
  const s = get(), ids = targets().filter((i) => s.applied.has(i)); if (!ids.length) return;
  const applied = new Map(s.applied);
  for (const id of ids) { const a = applied.get(id)!; applied.set(id, { ...a, amount }); }
  set({ applied });
  const byId = new Map(ids.map((id) => { const a = applied.get(id)!, p = s.presets.find((x) => x.id === a.id); return [id, p ? pick(strength(a.base, p, amount), [...Object.keys(p.params), ...(p.lutId ? ['lut'] : [])] as ParamKey[]) : {}]; }));
  if (pending && pending.label !== 'Preset Amount') commit();
  pending ??= { label: 'Preset Amount', before: new Map(ids.map((i) => [i, s.edits.get(i) ?? null])) };
  const edits = new Map(get().edits); for (const id of ids) put(edits, id, { ...editOf(id), ...byId.get(id) }); set({ edits });
};
export const saveAsPreset = async (name: string, family: string, groups: Group[]) => {
  const p = editOf(get().active), keys = keysOf(groups).filter((k) => k !== 'crop' && k !== 'from' && k !== 'masks' && changedKeys(NEUTRAL, p).includes(k)); if (!keys.length) return toast('The selected groups have no adjustments', true);
  if (await attempt(platform.api.savePreset(name, family, pick(p, keys))) !== undefined) toast(`Preset “${name}” saved`);
};

// ---- crop, pickers -------------------------------------------------------------------------------
export const ratioOf = (r: string, W: number, H: number): number | null => { if (r === 'free' || r === 'original') return null; if (r === 'same') return W / H; const [a, b] = r.split(':').map(Number); return a > 0 && b > 0 ? a / b : null; };
/** Largest crop of a ratio around the current centre. */
export const cropToRatio = (c: Crop, W: number, H: number, ratio: string): Crop => {
  const q = ratioOf(ratio, W, H); if (!q) return { ...c, ratio }; if (c.tf) return bestCrop(W, H, { ...c, ratio }, q);
  const w = Math.min(1, (H * q) / W), h = Math.min(1, W / q / H); return constrain(W, H, { ...c, ratio, w, h, cx: Math.min(1 - w / 2, Math.max(w / 2, c.cx)), cy: Math.min(1 - h / 2, Math.max(h / 2, c.cy)) });
};
export const setCrop = (label: string, f: (c: Crop, W: number, H: number) => Crop, live = false) => (live ? change : adjust)(label, (p, ph) => { const [W, H] = orientedSize(ph.w, ph.h, p.crop); return { crop: f(p.crop, W, H) }; });
export const rotate = (d: 1 | -1) => adjust(d > 0 ? 'Rotate Right' : 'Rotate Left', (p) => { const c = p.crop, flip = c.flipH !== c.flipV ? -d : d; return { crop: { ...c, rot: (((c.rot + flip) % 4 + 4) % 4) as Crop['rot'], flipH: c.flipH, flipV: c.flipV, cx: d > 0 ? 1 - c.cy : c.cy, cy: d > 0 ? c.cx : 1 - c.cx, w: c.h, h: c.w, ...(c.tf ? { tf: d > 0 ? [c.tf[1], -c.tf[0], -c.tf[2], c.tf[3], -c.tf[5], c.tf[4]] : [-c.tf[1], c.tf[0], -c.tf[2], c.tf[3], c.tf[5], -c.tf[4]] } : {}), ratio: /^\d/.test(c.ratio) ? c.ratio.split(':').reverse().join(':') : c.ratio } }; }, selected());
export const flip = (axis: 'H' | 'V') => adjust(axis === 'H' ? 'Flip Horizontal' : 'Flip Vertical', (p) => { const c = p.crop; return { crop: axis === 'H' ? { ...c, flipH: !c.flipH, cx: 1 - c.cx, angle: -c.angle, ...(c.tf ? { tf: [c.tf[0], -c.tf[1], c.tf[2], c.tf[3], -c.tf[4], c.tf[5]] } : {}) } : { ...c, flipV: !c.flipV, cy: 1 - c.cy, angle: -c.angle, ...(c.tf ? { tf: [-c.tf[0], c.tf[1], c.tf[2], c.tf[3], c.tf[4], -c.tf[5]] } : {}) } }; }, selected());
/** Straightening back and forth must not keep shrinking the frame: size is measured from where the gesture began. */
let ab: { id: number; w: number; h: number; c: string; t: number } | null = null;
export const angleBase = (id: number, c: { w: number; h: number; cx: number; cy: number }) => { const k = `${c.cx}|${c.cy}`, now = Date.now(); if (!ab || ab.id !== id || ab.c !== k || now - ab.t > 20000 || c.w > ab.w + 1e-6) ab = { id, w: c.w, h: c.h, c: k, t: now }; ab.t = now; return ab; };
/** Leave the current tool and keep what was done. */
export const finishTool = () => { commit(); set({ tool: null, mask: null }); };
export const resetCrop = () => setCrop('Reset Crop', (c, W, H) => (c.tf ? bestCrop(W, H, { ...DEFAULT_CROP, tf: c.tf }, W / H) : DEFAULT_CROP));
export const resetTransform = () => setCrop('Reset Transform', (c, W, H) => transformCrop(W, H, c, NO_TRANSFORM));
/** Temp/tint that bring a picked colour closest to neutral. */
export const neutralize = (rgb: number[]): { temp: number; tint: number } => {
  const c = mat(SRGB_SOURCE.toWorking, rgb.map(dec)), cost = (t: number, g: number) => { const l = workToOklab(mat(whiteBalance(t, g), c)); return Math.hypot(l[1], l[2]) / Math.max(l[0], 0.05); };
  let t = 0, g = 0, d = 40; while (d > 0.4) { let best = cost(t, g), nt = t, ng = g; for (const [a, b] of [[d, 0], [-d, 0], [0, d], [0, -d]]) { const x = Math.min(100, Math.max(-100, t + a)), y = Math.min(100, Math.max(-100, g + b)), v = cost(x, y); if (v < best - 1e-9) { best = v; nt = x; ng = y; } } if (nt === t && ng === g) d /= 2; else { t = nt; g = ng; } }
  return { temp: Math.round(t), tint: Math.round(g) };
};

// ---- export, panels ------------------------------------------------------------------------------
export const setExport = (p: Partial<ExportSettings>) => { const e = { ...get().exportSettings, ...p }; set({ exportSettings: e }); void platform.api.setPref('exportSettings', e); };
export const startExport = async (ids = selected()) => { commit(); const ok = usable(ids); if (!ok.length) return toast('Select at least one photograph', true); if (await attempt(platform.api.startExport(ok, get().exportSettings, get().root)) !== undefined) toast(`Exporting ${ok.length} photograph${ok.length > 1 ? 's' : ''}`); };
export const setPanels = (p: Partial<State['panels']>, save = true) => { const panels = { ...get().panels, ...p }; set({ panels }); if (save) void platform.api.setPref('panels', panels); };
export const swapped = (s: State) => s.panels.swap && s.mode === 'develop' && innerWidth >= 900;
/** Previews are what presets are chosen by, so they get almost half of the window unless told otherwise. */
export const stripHeight = (s: State) => Math.min(Math.round(innerHeight * 0.68), s.panels.stripH || Math.round(innerHeight * 0.43));
export const toggleFavorite = (p: PresetInfo) => void attempt(platform.api.updatePreset(p.id, { favorite: !p.favorite }).then(() => toast(p.favorite ? `${p.name} removed from favorites` : `${p.name} added to favorites`)));
/** From the keyboard: the preset under the pointer, or the one on the photograph. */
export const favoritePreset = () => { const s = get(), id = s.hoverPreset ?? (s.active !== null ? s.applied.get(s.active)?.id : undefined), p = id && s.presets.find((x) => x.id === id); if (p) toggleFavorite(p); else toast('Point at a preset, or apply one, to mark it as a favorite', true); };
export const toggleSwap = () => { const on = !get().panels.swap; if (get().mode !== 'develop') setMode('develop'); setPanels(on ? { swap: true, left: true, film: true } : { swap: false }); if (on) set({ leftTab: 'presets' }); };
export const togglePanels = (all: boolean) => { const p = get().panels, on = all ? p.left || p.right || p.film : p.left || p.right; setPanels(all ? { left: !on, right: !on, film: !on } : { left: !on, right: !on }); };
let beforeFull: Mode | null = null;
/** From a grid it opens the photograph; leaving returns to that grid. */
export const fullscreen = (on = !get().fullscreen) => {
  const s = get(), browsing = ['grid', 'list', 'export'].includes(s.mode);
  if (on) { beforeFull = browsing ? s.mode : null; set({ fullscreen: true, ...(browsing ? { back: s.mode, mode: 'loupe' as const } : {}) }); }
  else { set({ fullscreen: false, ...(beforeFull && s.mode === 'loupe' ? { mode: beforeFull } : {}) }); beforeFull = null; }
  void platform.api.setFullscreen(on);
};
export const refreshPhotos = refresh;
