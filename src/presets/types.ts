import type { Params } from '../engine/params.ts';
import type { Lut3D } from '../engine/lut.ts';

export type Fidelity = 'faithful' | 'partial' | 'unsupported';
export interface ReportItem { setting: string; value: string; status: Fidelity; note?: string }
export type Kind = 'settings' | 'look' | 'lut' | 'profile' | 'icc' | 'document' | 'unknown';

export interface Parsed {
  name: string;
  group: string;
  format: string;
  kind: Kind;
  /** Only the settings the preset actually defines. */
  params: Partial<Params>;
  lut?: Lut3D;
  /** True when the file carries a usable table, even if it was not decoded (inventory scans). */
  hasLut: boolean;
  /** Strength the author stored together with the table, 0..100. */
  lutAmount?: number;
  uuid?: string;
  /** Settings that point to a Look stored in another file. */
  lookRef?: { uuid: string; name: string; amount: number };
  report: ReportItem[];
  fidelity: Fidelity;
  note?: string;
}

export const FAMILIES = ['Custom', 'Portrait', 'Natural', 'Film', 'Analog', 'Cinematic', 'Monochrome', 'Editorial', 'Landscape', 'Architecture', 'Toolkit'] as const;
export type Family = (typeof FAMILIES)[number];
/** Words on screen. The stored names stay as they were. */
export const familyName = (f: string): string => (f === 'Custom' ? 'User presets' : f === 'Monochrome' ? 'Black & White' : f);
/** A pack of the library, on or off the list. */
export interface PackInfo { name: string; looks: number; files: number; hidden: boolean; clean: boolean }

/** What the interface receives; tables are loaded separately on demand. */
export interface PresetInfo {
  id: string;
  path: string;
  file: string;
  name: string;
  pack: string;
  format: string;
  kind: Kind;
  family: Family;
  favorite: boolean;
  own: boolean;
  params: Partial<Params>;
  /** Preset id that carries the table (itself or a referenced Look). */
  lutId: string | null;
  lutAmount: number;
  fidelity: Fidelity;
  report: ReportItem[];
  note: string;
  /** Files with the same look in another format or for another camera. */
  variantOf: string | null;
  duplicateOf: string | null;
  usable: boolean;
}
