import type { Group, Params } from '../engine/params.ts';
import type { SourceSpace, SpaceId } from '../engine/color.ts';
import type { PackInfo, PresetInfo } from '../presets/types.ts';

export type Flag = -1 | 0 | 1;
export interface Photo {
  id: number;
  path: string;
  name: string;
  /** Path relative to the opened folder, '' for its root. */
  folder: string;
  ext: string;
  size: number;
  mtime: number;
  status: 'pending' | 'ok' | 'unsupported' | 'error';
  error: string;
  w: number; h: number;
  bits: number;
  profile: string;
  raw: boolean;
  camera: string; lens: string; iso: number; shutter: string; aperture: number; focal: number;
  taken: number;
  rating: number; label: number; flag: Flag;
}
export interface ScanReport {
  folder: string; total: number; folders: number; bytes: number; ms: number;
  formats: Record<string, number>; profiles: Record<string, number>; cameras: Record<string, number>;
  minMP: number; maxMP: number; raw: number; unsupported: number; errors: number; edited: number; from: number; to: number;
}
export interface ExportSettings {
  format: 'jpeg' | 'png' | 'tiff' | 'webp' | 'avif';
  quality: number;
  bits: 8 | 16;
  space: SpaceId;
  embedIcc: boolean;
  metadata: 'all' | 'copyright' | 'none';
  resize: 'original' | 'long' | 'short' | 'custom';
  edge: number; width: number; height: number;
  sharpen: 0 | 1 | 2 | 3;
  naming: string;
  /** null: LUMA_EXPORT inside the photographed folder. */
  dest: string | null;
  /** Folder created inside the destination, or empty. */
  sub: string;
}
/** Every session starts from JPEG at full quality; the other choices are remembered. */
export const DEFAULT_EXPORT: ExportSettings = { format: 'jpeg', quality: 100, bits: 8, space: 'srgb', embedIcc: true, metadata: 'all', resize: 'original', edge: 2560, width: 1920, height: 1920, sharpen: 0, naming: '{name}', dest: null, sub: '' };
export interface ExportItem { photoId: number; name: string; status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'; progress: number; out?: string; error?: string; ms?: number; /** Where the photograph was developed. */ engine?: 'gpu' | 'cpu' }
export interface ExportJob { id: number; created: number; dest: string; settings: ExportSettings; items: ExportItem[]; done: boolean }
export interface HistoryEntry { seq: number; at: number; label: string; params: Params | null }
export interface Collection { id: number; name: string; kind: 'photo' | 'preset'; count: number }
export interface Decoded { data: Uint8Array | Uint16Array; w: number; h: number; fullW: number; fullH: number; space: SourceSpace }
export interface PackFolder { path: string; name: string; loaded: boolean; /** Part of a bigger pack that is loaded. */ within: boolean }
export interface PackList { base: string; here: PackFolder; trail: { name: string; path: string }[]; up: string | null; folders: PackFolder[] }
export interface LutPayload { size: number; space: 'srgb' | 'work'; data: Float32Array }

export interface Session {
  folder: string | null; selection: number[]; active: number | null; mode: string;
}
export interface OpenResult { root: string; photos: Photo[]; edits: Record<number, Params> }
export interface AppInfo { version: string; platform: string; dataDir: string; presetDirs: string[]; web: boolean; /** Folder given on the command line or dropped on the launcher. */ open?: string }

/** Export asked for from an iPad. It waits until someone confirms it on the computer. */
export interface PadRequest { id: string; at: number; device: string; root: string; photos: { id: number; name: string }[] }
export interface PadState { on: boolean; error: string; urls: string[]; /** Shown only while the pairing window is open. */ code: string | null; until: number; devices: { id: string; name: string; at: number; online: boolean }[]; queue: PadRequest[]; away: AwayState }
/** Working away through the person's own script. */
export interface AwayState { on: boolean; url: string; /** Last time the script answered. */ at: number; error: string; note: string }

export type Events = {
  'pad:state': PadState;
  'pad:edits': { edits: Record<number, Params | null>; label: string };
  'pad:meta': { ids: number[]; m: Partial<Pick<Photo, 'rating' | 'label' | 'flag'>> };
  'scan:photos': { root: string; photos: Photo[]; edits: Record<number, Params>; done: number; total: number };
  'scan:done': { root: string; report: ScanReport; removed: number[] };
  'presets:progress': { done: number; total: number };
  'presets:changed': null;
  'export:update': ExportJob;
  'open:folder': { path: string };
};

/** Everything the interface may ask of its host. Implemented by Electron IPC and by the web build. */
export interface Api {
  info(): Promise<AppInfo>;
  pickFolder(): Promise<string | null>;
  openFolder(path: string): Promise<OpenResult>;
  cancelScan(): Promise<void>;
  setMeta(ids: number[], m: Partial<Pick<Photo, 'rating' | 'label' | 'flag'>>): Promise<void>;
  saveEdits(items: { id: number; params: Params | null }[], label: string): Promise<void>;
  history(id: number): Promise<HistoryEntry[]>;
  presets(): Promise<PresetInfo[]>;
  importPresets(kind: 'files' | 'folder'): Promise<number>;
  rescanPresets(): Promise<void>;
  /** Preset packs on disk, one level at a time. Null until a folder has been chosen. */
  packs(dir: string | null): Promise<PackList | null>;
  choosePacks(): Promise<PackList | null>;
  countPack(path: string): Promise<number>;
  loadPack(path: string, on: boolean): Promise<void>;
  /** Everything in the chosen folder, tidied: one preset for each look. False takes it off the list. */
  bringPacks(on: boolean): Promise<void>;
  /** Packs in the library, also those taken off the list. */
  presetPacks(): Promise<{ packs: PackInfo[]; brought: boolean }>;
  hidePack(name: string, on: boolean): Promise<void>;
  updatePreset(id: string, m: { name?: string; family?: string; favorite?: boolean }): Promise<void>;
  savePreset(name: string, family: string, params: Partial<Params>): Promise<string>;
  deletePreset(id: string): Promise<void>;
  exportPreset(ids: string[]): Promise<number>;
  exportInventory(): Promise<string | null>;
  collections(): Promise<Collection[]>;
  createCollection(name: string, kind: Collection['kind']): Promise<number>;
  renameCollection(id: number, name: string): Promise<void>;
  deleteCollection(id: number): Promise<void>;
  collectionItems(id: number): Promise<string[]>;
  changeCollection(id: number, add: string[], remove: string[]): Promise<void>;
  openCollection(id: number): Promise<OpenResult>;
  getPrefs(): Promise<Record<string, unknown>>;
  setPref(key: string, value: unknown): Promise<void>;
  startExport(ids: number[], settings: ExportSettings, root: string): Promise<number>;
  cancelExport(jobId: number): Promise<void>;
  reveal(path: string): Promise<void>;
  setFullscreen(on: boolean): Promise<void>;
  padState(): Promise<PadState>;
  padSet(on: boolean): Promise<PadState>;
  /** A new code, or none. */
  padPairing(on: boolean): Promise<PadState>;
  padForget(id: string): Promise<PadState>;
  /** Puts the script on the clipboard and opens the page where it is pasted. */
  awayScript(open: boolean): Promise<void>;
  /** Address of the script, or null to stop using it. */
  awaySet(url: string | null): Promise<PadState>;
  awayCheck(): Promise<PadState>;
  /** Export what an iPad asked for, or discard it with null. */
  padAnswer(id: string, settings: ExportSettings | null): Promise<void>;
}
export const API_METHODS = ['info', 'pickFolder', 'openFolder', 'cancelScan', 'setMeta', 'saveEdits', 'history', 'presets', 'importPresets', 'rescanPresets', 'packs', 'choosePacks', 'countPack', 'loadPack', 'bringPacks', 'presetPacks', 'hidePack', 'updatePreset', 'savePreset', 'deletePreset', 'exportPreset', 'exportInventory', 'collections', 'createCollection', 'renameCollection', 'deleteCollection', 'collectionItems', 'changeCollection', 'openCollection', 'getPrefs', 'setPref', 'startExport', 'cancelExport', 'reveal', 'setFullscreen', 'padState', 'padSet', 'padPairing', 'padForget', 'padAnswer', 'awayScript', 'awaySet', 'awayCheck'] as const satisfies readonly (keyof Api)[];
export const EVENT_NAMES = ['scan:photos', 'scan:done', 'presets:progress', 'presets:changed', 'export:update', 'open:folder', 'pad:state', 'pad:edits', 'pad:meta'] as const satisfies readonly (keyof Events)[];
export type { Group };
