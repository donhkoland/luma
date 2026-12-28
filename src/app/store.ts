import { useSyncExternalStore } from 'react';
import type { Group, Params } from '../engine/params.ts';
import { DEFAULT_COPY_GROUPS } from '../engine/params.ts';
import type { PresetInfo } from '../presets/types.ts';
import { DEFAULT_EXPORT, type AppInfo, type Collection, type PadState, type ExportJob, type ExportSettings, type HistoryEntry, type Photo, type ScanReport } from '../shared/types.ts';

export type Mode = 'grid' | 'list' | 'loupe' | 'develop' | 'compare' | 'export';
export type SortKey = 'name' | 'taken' | 'mtime' | 'size' | 'rating' | 'ext' | 'res';
export interface Filters { text: string; folder: string | null; minRating: number; flags: number[]; labels: number[]; edited: '' | 'yes' | 'no'; ext: string }
export const NO_FILTERS: Filters = { text: '', folder: null, minRating: 0, flags: [], labels: [], edited: '', ext: '' };
export type Tool = null | 'crop' | 'wb' | 'black' | 'white' | 'level' | 'maskColor' | 'brush';
export type Overlay = 'none' | 'thirds' | 'ratio' | 'spiral' | 'cross' | 'diagonal' | 'symmetry';
export const OVERLAYS: [Overlay, string][] = [['none', 'None'], ['thirds', 'Rule of Thirds'], ['ratio', 'Golden Ratio'], ['spiral', 'Golden Spiral'], ['cross', 'Center Cross'], ['diagonal', 'Diagonal Grid'], ['symmetry', 'Symmetry Grid']];
export interface ViewState { fit: boolean; scale: number; cx: number; cy: number }
export interface Dialog { kind: 'report' | 'packs' | 'copy' | 'sync' | 'savePreset' | 'preset' | 'settings' | 'shortcuts' | 'inventory' | 'prompt' | 'confirm' | 'pad' | 'padExport' | 'padTake'; data?: any }
export interface UndoEntry { label: string; edits?: { id: number; before: Params | null; after: Params | null }[]; meta?: { id: number; before: Partial<Photo>; after: Partial<Photo> }[] }

export interface State {
  info: AppInfo | null; root: string; collection: number | null;
  photos: Map<number, Photo>; edits: Map<number, Params>; order: number[]; selection: Set<number>; active: number | null; anchor: number | null;
  mode: Mode; back: Mode; distraction: boolean; fullscreen: boolean;
  filters: Filters; sort: SortKey; desc: boolean; thumb: number; showFilters: boolean;
  panels: { left: boolean; right: boolean; film: boolean; leftW: number; rightW: number; filmH: number; /** Develop with the photographs at the left and the presets along the bottom. */ swap: boolean; /** 0: as tall as the window allows. */ stripH: number }; leftTab: 'library' | 'presets' | 'history'; closed: Record<string, boolean>;
  presets: PresetInfo[]; presetFilter: { text: string; family: string; variants: boolean; fav: boolean; collection: number | null; pack: string; /** Split into series, and choose full or half strength. */ smart: boolean; half: '' | 'full' | 'half'; series: string }; hoverPreset: string | null; applied: Map<number, { id: string; amount: number; base: Params }>;
  collections: Collection[]; clipboard: Partial<Params> | null; copyGroups: Group[]; autoSync: boolean; /** Touch: taps add to the selection. */ multi: boolean;
  undo: UndoEntry[]; redo: UndoEntry[]; history: HistoryEntry[]; historyFor: number | null;
  view: ViewState; before: 'off' | 'split' | 'side' | 'full'; split: number; clipLow: boolean; clipHigh: boolean; tool: Tool; /** Mask whose controls are open, and whether its selection is tinted. */ mask: string | null; maskShow: boolean; brush: { mode: 'add' | 'sub' | 'outline'; size: number; soft: number }; overlay: Overlay; overlayAlpha: number; overlayAlways: boolean;
  scan: { done: number; total: number } | null; report: ScanReport | null; presetScan: { done: number; total: number } | null; jobs: ExportJob[]; exportSettings: ExportSettings;
  dialog: Dialog | null; toast: { id: number; text: string; error?: boolean } | null; shortcuts: Record<string, string[]>; recent: string[]; gpu: string; renderScale: number; /** Counts finished processor renders, so the histogram knows when to read again. */ cpuFrames: number;
  /** Connection with iPads, on the computer. */ pad: PadState | null;
}
const small = typeof innerWidth !== 'undefined' && innerWidth < 900;
let state: State = {
  info: null, root: '', collection: null, photos: new Map(), edits: new Map(), order: [], selection: new Set(), active: null, anchor: null,
  mode: small ? 'grid' : 'develop', back: 'grid', distraction: false, fullscreen: false, filters: NO_FILTERS, sort: 'name', desc: false, thumb: small ? 110 : 200, showFilters: false,
  panels: { left: !small, right: !small, film: !small, leftW: 272, rightW: 300, filmH: 92, swap: !small, stripH: 0 }, leftTab: small ? 'library' : 'presets', closed: { calibration: true, balance: true, levels: true, detail: true, effects: false },
  presets: [], presetFilter: { text: '', family: '', variants: false, fav: false, collection: null, pack: '', smart: false, half: '', series: '' }, hoverPreset: null, applied: new Map(),
  collections: [], clipboard: null, copyGroups: DEFAULT_COPY_GROUPS, autoSync: false, multi: false, undo: [], redo: [], history: [], historyFor: null,
  view: { fit: true, scale: 1, cx: 0.5, cy: 0.5 }, before: 'off', split: 0.5, clipLow: false, clipHigh: false, tool: null, mask: null, maskShow: true, brush: { mode: 'add', size: 0.06, soft: 0.6 }, overlay: 'thirds', overlayAlpha: 0.35, overlayAlways: false,
  scan: null, report: null, presetScan: null, jobs: [], exportSettings: DEFAULT_EXPORT, dialog: null, toast: null, shortcuts: {}, recent: [], gpu: '', renderScale: 1, cpuFrames: 0, pad: null,
};
const subs = new Set<() => void>();
export const get = (): State => state;
export const set = (p: Partial<State> | ((s: State) => Partial<State>)): void => { state = { ...state, ...(typeof p === 'function' ? p(state) : p) }; subs.forEach((f) => f()); };
export const subscribe = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useStore = <T,>(sel: (s: State) => T): T => useSyncExternalStore(subscribe, () => sel(state));

let toastId = 0;
export const toast = (text: string, error = false): void => {
  const id = ++toastId; set({ toast: { id, text, error } });
  setTimeout(() => { if (get().toast?.id === id) set({ toast: null }); }, error ? 7000 : 2600);
};
export const attempt = async <T,>(p: Promise<T>): Promise<T | undefined> => { try { return await p; } catch (e) { toast(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), true); return undefined; } };

/** Colour under the pointer. Separate from the main store because it changes on every mouse move. */
type Pixel = [number, number, number] | null;
let pixel: Pixel = null; const pixelSubs = new Set<() => void>();
export const setPixel = (p: Pixel): void => { if (p === pixel) return; pixel = p; pixelSubs.forEach((f) => f()); };
export const usePixel = (): Pixel => useSyncExternalStore((f) => { pixelSubs.add(f); return () => { pixelSubs.delete(f); }; }, () => pixel);
