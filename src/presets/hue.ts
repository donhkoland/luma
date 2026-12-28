/** A colour for every look, worked out from its name alone, so it never changes when presets are added or removed. */
import { DEFAULTS, same, type ParamKey, type Params } from '../engine/params.ts';
import type { PresetInfo } from './types.ts';

/** "K1 - JPEG - 1/2" -> "K", "Baroque 01" -> "Baroque" */
export const series = (name: string): string => stem(name).replace(/[\s._-]*\d+[a-z]?\b.*$/i, '').replace(/:.*$/, '').trim() || stem(name);
export const isHalf = (name: string): boolean => HALF.test(name);
export interface LookColor { /** CSS colour. */ css: string; /** The same without transparency, for text. */ text: string; /** Half-strength version of a look. */ soft: boolean; hue: number; light: number; chroma: number }
const HALF = /(?:\b1\/2|½|\bhalf|[ _]s)\s*$/i;
/** "K1 - JPEG - 1/2" -> "K1" */
export const stem = (name: string): string => name.replace(HALF, '').replace(/[\s_-]*\b(jpe?g|raw)\b[\s_-]*$/i, '').replace(/[\s_-]+$/, '').trim() || name;
/**
 * The alphabet goes once around the colour wheel, with K at lime. Neighbouring series are neighbouring colours,
 * told apart by lightness; numbers inside a series are small steps around it.
 */
export const lookColor = (name: string, family = ''): LookColor => {
  const s = stem(name), soft = HALF.test(name), n = Number(/(\d+)(?!.*\d)/.exec(s)?.[1] ?? 0), word = s.replace(/[^a-z]/gi, '').toUpperCase() || 'A', at = (i: number) => (i < word.length ? Math.min(25, Math.max(0, word.charCodeAt(i) - 65)) : 0);
  if (family === 'Toolkit') return { css: `oklch(0.7 0 0${soft ? ' / 0.5' : ''})`, text: 'oklch(0.7 0 0)', soft, hue: 0, light: 0.7, chroma: 0 };
  const first = at(0), long = word.length > 2, hue = (((first + (long ? (at(1) + at(2) / 26) / 26 : 0)) * (360 / 26) - 13.5 + (n ? ((n - 1) % 10) * 1.4 - 5 : 0)) % 360 + 360) % 360;
  const light = (long ? [0.72, 0.84, 0.66] : [0.8, 0.7, 0.87])[first % 3] - (n ? ((n - 1) % 10) * 0.007 : 0), chroma = long ? 0.105 : 0.155;
  return { css: `oklch(${light.toFixed(3)} ${chroma} ${hue.toFixed(1)}${soft ? ' / 0.5' : ''})`, text: `oklch(${light.toFixed(3)} ${chroma} ${hue.toFixed(1)})`, soft, hue, light, chroma };
};

const MARKS: ParamKey[] = ['hslH', 'hslS', 'hslL', 'bwMix', 'calib', 'grade', 'balance', 'curveRGB', 'curveR', 'curveG', 'curveB'];
/** The look an older edit started from, recognised by its curves and colour tables, which are seldom touched by hand. */
export const recognise = (presets: PresetInfo[]): ((p: Params) => Params['from']) => {
  const list = presets.filter((p) => p.usable && !p.duplicateOf && p.family !== 'Toolkit').map((p) => ({ p, keys: MARKS.filter((k) => p.params[k] !== undefined && !same(p.params[k], DEFAULTS[k])) })).filter((x) => x.keys.length > 1 || x.p.lutId);
  return (e) => {
    let best: (typeof list)[number] | null = null, score = 0;
    for (const x of list) { if (x.p.lutId && e.lut?.id !== x.p.lutId) continue; const v = x.keys.length + (x.p.lutId ? 20 : 0); if (v > score && x.keys.every((k) => same(e[k], x.p.params[k]))) { best = x; score = v; } }
    return best && { name: best.p.name, family: best.p.family };
  };
};
/** For a style attribute: --c is the frame, --t the lettering. */
export const lookVars = (name: string, family: string): Record<string, string> => { const c = lookColor(name, family); return { '--c': c.css, '--t': c.text }; };
