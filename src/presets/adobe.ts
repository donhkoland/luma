/** Mapping of Camera Raw settings (XMP and lrtemplate share the vocabulary) to LUMA parameters. */
import { BANDS, DEFAULTS, type Curve, type Params } from '../engine/params.ts';
import type { ReportItem } from './types.ts';

export type Settings = Record<string, string | number | boolean | number[]>;
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v)) return +v;
  return undefined;
};
const flag = (v: unknown): boolean | undefined => (v === undefined ? undefined : v === true || /^(true|1)$/i.test(String(v)));

const IGNORED = /^(Version|ProcessVersion|UUID|PresetType|Cluster|Supports\w*|CameraModelRestriction|Copyright|ContactInfo|HasSettings|ToneCurveName\w*|Enable\w*|RGBTable\w*|Table_\w*|OverrideLookVignette|RawFileName|AlreadyApplied|Name|ShortName|SortName|Group|Description|Look|LensProfileSetup|orientation|RequiresRGBTables|ShowInPresets|ShowInQuickActions|CropConstrain\w*|DefringePurpleHue\w*|DefringeGreenHue\w*|ColorNoiseReductionDetail|ColorNoiseReductionSmoothness|LuminanceNoiseReductionContrast|PostCropVignetteStyle|PostCropVignetteHighlightContrast|CompatibleVersion|HDR\w*|SDR\w*|CurveRefineSaturation|UprightVersion|PerspectiveScale|CameraProfileDigest|LensProfileSetup|AutoLateralCA|EnableMask\w*|Upright\w*)$/;

export const mapSettings = (s: Settings): { params: Partial<Params>; report: ReportItem[] } => {
  const p: Partial<Params> = {}, report: ReportItem[] = [], used = new Set<string>();
  const n = (k: string) => { const v = num(s[k]); if (v !== undefined) used.add(k); return v; };
  const say = (setting: string, value: unknown, status: ReportItem['status'], note?: string) => report.push({ setting, value: value && typeof value === 'object' ? 'data' : String(value), status, note });
  const on = (k: string) => flag(s[k]) !== false;
  const scalar = (key: keyof Params, names: string[], label: string, f: (v: number) => number = (v) => v, status: ReportItem['status'] = 'partial', note = 'Same control and direction, LUMA response curve') => {
    for (const k of names) {
      const v = n(k);
      if (v === undefined) continue;
      (p as any)[key] = f(v);
      if (v) say(label, v, status, note);
      return;
    }
  };
  const list = (key: keyof Params, names: string[], label: string, f: (v: number, i: number) => number = (v) => v, note = 'Band centres and falloff differ slightly') => {
    const vals = names.map((k) => (k ? n(k) : undefined));
    if (vals.every((v) => v === undefined)) return;
    const base = (p[key] ?? DEFAULTS[key]) as number[];
    (p as any)[key] = base.map((d, i) => (vals[i] === undefined ? d : f(vals[i]!, i)));
    const active = vals.map((v, i) => (v ? `${names[i].replace(/^(HueAdjustment|SaturationAdjustment|LuminanceAdjustment|GrayMixer|Parametric|SplitToning|ColorGrade)/, '')} ${v > 0 ? '+' : ''}${v}` : '')).filter(Boolean);
    if (active.length) say(label, active.join(', '), 'partial', note);
  };

  const modern = Object.keys(s).some((k) => /2012$/.test(k));
  scalar('exposure', ['Exposure2012', 'Exposure'], 'Exposure');
  scalar('contrast', modern ? ['Contrast2012'] : ['Contrast2012', 'Contrast'], 'Contrast');
  scalar('highlights', ['Highlights2012'], 'Highlights'); scalar('shadows', ['Shadows2012'], 'Shadows');
  if (!modern) {
    scalar('highlights', ['HighlightRecovery'], 'Highlight Recovery', (v) => -v, 'partial', 'Legacy process version, approximated');
    scalar('shadows', ['FillLight'], 'Fill Light', (v) => v, 'partial', 'Legacy process version, approximated');
    if (n('Brightness')) say('Brightness', s.Brightness, 'unsupported', 'Legacy RAW control');
    n('Shadows');
  }
  scalar('whites', ['Whites2012'], 'Whites'); scalar('blacks', ['Blacks2012'], 'Blacks');
  scalar('temp', ['IncrementalTemperature'], 'Temperature (relative)'); scalar('tint', ['IncrementalTint'], 'Tint (relative)');
  if (n('Temperature') !== undefined) say('White Balance', `${s.Temperature} K / ${s.Tint ?? 0}`, 'unsupported', 'Absolute Kelvin only has meaning on RAW sensor data');
  n('Tint');
  scalar('saturation', ['Saturation'], 'Saturation'); scalar('vibrance', ['Vibrance'], 'Vibrance');
  scalar('texture', ['Texture'], 'Texture'); scalar('clarity', ['Clarity2012', 'Clarity'], 'Clarity'); scalar('dehaze', ['Dehaze'], 'Dehaze');

  if (on('EnableColorAdjustments')) {
    list('hslH', BANDS.map((b) => `HueAdjustment${b}`), 'HSL Hue');
    list('hslS', BANDS.map((b) => `SaturationAdjustment${b}`), 'HSL Saturation');
    list('hslL', BANDS.map((b) => `LuminanceAdjustment${b}`), 'HSL Luminance');
  }
  const gray = flag(s.ConvertToGrayscale); used.add('ConvertToGrayscale');
  if (gray !== undefined) { p.mono = gray ? 1 : 0; if (gray) say('Black & White', 'on', 'faithful'); }
  if (on('EnableGrayscaleMix')) list('bwMix', BANDS.map((b) => `GrayMixer${b}`), 'B&W Mix');

  if (on('EnableCalibration')) list('calib', ['RedHue', 'RedSaturation', 'GreenHue', 'GreenSaturation', 'BlueHue', 'BlueSaturation', 'ShadowTint'], 'Camera Calibration', undefined, 'Primaries shifted in linear light; Adobe applies it on camera primaries');

  if (on('EnableSplitToning')) {
    const g = [...DEFAULTS.grade], src = [
      ['SplitToningShadowHue', 0], ['SplitToningShadowSaturation', 1], ['ColorGradeShadowLum', 2], ['ColorGradeMidtoneHue', 3], ['ColorGradeMidtoneSat', 4], ['ColorGradeMidtoneLum', 5],
      ['SplitToningHighlightHue', 6], ['SplitToningHighlightSaturation', 7], ['ColorGradeHighlightLum', 8], ['ColorGradeGlobalHue', 9], ['ColorGradeGlobalSat', 10], ['ColorGradeGlobalLum', 11], ['ColorGradeBlending', 12], ['SplitToningBalance', 13],
    ] as const;
    let any = false;
    for (const [k, i] of src) { const v = n(k); if (v !== undefined) { g[i] = v; any = true; } }
    if (any) {
      p.grade = g;
      const zones = ['Shadows', 'Midtones', 'Highlights', 'Global'].map((z, i) => (g[i * 3 + 1] || g[i * 3 + 2] ? `${z} ${g[i * 3]}°/${g[i * 3 + 1]}` : '')).filter(Boolean);
      if (zones.length) say('Color Grading / Split Toning', zones.join(', '), 'partial', 'Tint applied at constant perceptual lightness');
    }
  }

  const curve = (key: 'curveRGB' | 'curveR' | 'curveG' | 'curveB', names: string[], label: string) => {
    for (const k of names) {
      const v = s[k];
      if (!Array.isArray(v) || v.length < 4) continue;
      used.add(k);
      const c: Curve = [];
      for (let i = 0; i + 1 < v.length; i += 2) c.push([v[i] / 255, v[i + 1] / 255]);
      c.sort((a, b) => a[0] - b[0]);
      p[key] = c.filter((q, i) => !i || q[0] > c[i - 1][0]);
      if (c.some(([x, y]) => Math.abs(x - y) > 1e-6)) say(label, `${c.length} points`, 'faithful', 'Exact at every point');
      return;
    }
  };
  curve('curveRGB', ['ToneCurvePV2012', 'ToneCurve'], 'Tone Curve'); curve('curveR', ['ToneCurvePV2012Red', 'ToneCurveRed'], 'Red Curve');
  curve('curveG', ['ToneCurvePV2012Green', 'ToneCurveGreen'], 'Green Curve'); curve('curveB', ['ToneCurvePV2012Blue', 'ToneCurveBlue'], 'Blue Curve');
  ['ToneCurve', 'ToneCurveRed', 'ToneCurveGreen', 'ToneCurveBlue'].forEach((k) => used.add(k));
  {
    const names = ['Highlights', 'Lights', 'Darks', 'Shadows'], v = names.map((x) => n(`Parametric${x}`)), sp = ['ShadowSplit', 'MidtoneSplit', 'HighlightSplit'].map((x) => n(`Parametric${x}`));
    if (v.some((x) => x !== undefined)) {
      p.parametric = [...v.map((x) => x ?? 0), ...sp.map((x, i) => x ?? DEFAULTS.parametric[4 + i])];
      const a = v.map((x, i) => (x ? `${names[i]} ${x}` : '')).filter(Boolean);
      if (a.length) say('Parametric Curve', a.join(', '), 'partial', 'Region shape approximated');
    }
  }

  if (on('EnableDetail')) {
    list('sharpen', ['Sharpness', 'SharpenRadius', 'SharpenDetail', 'SharpenEdgeMasking'], 'Sharpening', undefined, 'Unsharp mask with halo limit instead of Adobe deconvolution');
    if (num(s.Sharpness) === 0) report.splice(0, report.length, ...report.filter((r) => r.setting !== 'Sharpening'));
    list('noise', ['LuminanceSmoothing', 'LuminanceNoiseReductionDetail', 'ColorNoiseReduction'], 'Noise Reduction', undefined, 'Bilateral filter, different algorithm');
    if (!num(s.LuminanceSmoothing) && !num(s.ColorNoiseReduction)) report.splice(0, report.length, ...report.filter((r) => r.setting !== 'Noise Reduction'));
  }
  if (on('EnableEffects')) {
    list('grain', ['GrainAmount', 'GrainSize', 'GrainFrequency'], 'Grain', undefined, 'Own grain structure with the same three controls');
    if (!num(s.GrainAmount)) report.splice(0, report.length, ...report.filter((r) => r.setting !== 'Grain'));
    const post = num(s.PostCropVignetteAmount);
    list('vignette', post === undefined && num(s.VignetteAmount) !== undefined ? ['VignetteAmount', 'VignetteMidpoint'] : ['PostCropVignetteAmount', 'PostCropVignetteMidpoint', 'PostCropVignetteRoundness', 'PostCropVignetteFeather'], 'Vignette', undefined, 'Same controls, LUMA falloff');
    if (!(p.vignette?.[0])) report.splice(0, report.length, ...report.filter((r) => r.setting !== 'Vignette'));
  }
  if (post0(s) && num(s.VignetteAmount)) say('Lens Vignetting', s.VignetteAmount, 'unsupported', 'Combined with a post-crop vignette');
  used.add('VignetteAmount'); used.add('VignetteMidpoint');

  const profile = String(s.CameraProfile ?? ''); used.add('CameraProfile');
  if (profile && !/^(Adobe Standard|Adobe Color|Embedded|Default|Camera Standard|ACR .*)$/i.test(profile)) say('Camera Profile', profile, 'unsupported', 'RAW camera profile');
  const wb = String(s.WhiteBalance ?? ''); used.add('WhiteBalance');
  if (/auto/i.test(wb)) say('White Balance', 'Auto', 'unsupported', 'Depends on Adobe automatic analysis');
  for (const [re, label, note] of [
    [/^Auto(Brightness|Contrast|Exposure|Shadows|Tone|GrayscaleMix)$/, 'Auto Tone', 'Depends on Adobe automatic analysis'],
    [/^(LensProfileEnable|LensManualDistortionAmount|LensProfile\w+)$/, 'Lens Corrections', 'Needs the lens profile database'],
    [/^(AutoLateralCA|ChromaticAberration[RB]|Defringe\w*Amount|Defringe)$/, 'Chromatic Aberration', 'Not implemented'],
    [/^Perspective\w+$/, 'Perspective', 'Not implemented'],
    [/^(Crop\w+|HasCrop)$/, 'Crop', 'Presets never change framing in LUMA'],
    [/(Corrections|Mask\w*|RetouchInfo|RetouchAreas|RedEyeInfo)$/, 'Local Adjustments', 'Masks and retouching are not supported'],
  ] as const) {
    const hit = Object.keys(s).filter((k) => re.test(k) && !used.has(k) && !IGNORED.test(k)); hit.forEach((k) => used.add(k));
    const live = hit.filter((k) => { const v = s[k]; return flag(v) === true || (num(v) ?? 0) !== 0 || (typeof v === 'string' && num(v) === undefined && !/^(false|)$/i.test(v)); });
    if (live.length) say(label, live.map((k) => `${k}=${s[k]}`).join(', ').slice(0, 120), 'unsupported', note);
  }
  for (const k of Object.keys(s)) if (!used.has(k) && !IGNORED.test(k)) {
    const v = s[k]; if (num(v) === 0 || flag(v) === false && !num(v) && !(typeof v === 'string' && v && !/^false$/i.test(v))) continue;
    say(k, Array.isArray(v) ? 'data' : v, 'unsupported', 'Not recognised by LUMA');
  }
  return { params: p, report };
};
const post0 = (s: Settings) => !!num(s.PostCropVignetteAmount);

// ---- containers ----------------------------------------------------------------------------------
/** Lua table literal used by .lrtemplate files. */
export const parseLua = (text: string): Record<string, any> => {
  let i = text.indexOf('{');
  const ws = () => { for (;;) { while (/\s/.test(text[i] ?? '')) i++; if (text.startsWith('--', i)) { while (i < text.length && text[i] !== '\n') i++; } else return; } };
  const value = (depth: number): any => {
    ws();
    if (depth > 40) throw new Error('Nesting too deep');
    const c = text[i];
    if (c === '{') {
      i++; const arr: any[] = [], obj: Record<string, any> = Object.create(null); let keyed = false;
      for (;;) {
        ws();
        if (text[i] === '}') { i++; break; }
        if (i >= text.length) throw new Error('Unterminated table');
        const m = /^(?:([A-Za-z_]\w*)|\[\s*"((?:[^"\\]|\\.)*)"\s*\])\s*=(?!=)/.exec(text.slice(i, i + 300));
        if (m) { i += m[0].length; obj[m[1] ?? m[2]] = value(depth + 1); keyed = true; } else arr.push(value(depth + 1));
        ws(); if (text[i] === ',' || text[i] === ';') i++;
      }
      return keyed ? obj : arr;
    }
    if (c === '"' || c === "'") {
      let s = ''; i++;
      while (i < text.length && text[i] !== c) { if (text[i] === '\\') { i++; s += ({ n: '\n', t: '\t', r: '' } as any)[text[i]] ?? text[i]; } else s += text[i]; i++; }
      i++; return s;
    }
    const m = /^(true|false|nil|-?(?:0x[\da-f]+|[\d.]+(?:e[-+]?\d+)?))/i.exec(text.slice(i, i + 60));
    if (!m) throw new Error(`Unexpected "${text.slice(i, i + 12)}"`);
    i += m[0].length;
    return m[0] === 'true' ? true : m[0] === 'false' ? false : m[0] === 'nil' ? undefined : Number(m[0]);
  };
  return value(0);
};

const unescape = (s: string) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, h, n) => d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as any)[n] ?? m);
export interface Xmp { settings: Settings; look: Settings | null; name: string; group: string; tables: Map<string, string> }
export const parseXmp = (text: string): Xmp => {
  const tables = new Map<string, string>();
  text = text.replace(/crs:Table_(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, id, a, b) => { tables.set(id, unescape(a ?? b)); return ''; });
  text = text.replace(/<crs:Table_(\w+)>([^<]*)<\/crs:Table_\1>/g, (_, id, a) => { tables.set(id, unescape(a)); return ''; });
  const attrs = (t: string): Settings => {
    const o: Settings = {};
    for (const m of t.matchAll(/crs:(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) o[m[1]] = unescape(m[2] ?? m[3]);
    for (const m of t.matchAll(/<crs:(\w+)>\s*<rdf:Seq>([\s\S]*?)<\/rdf:Seq>\s*<\/crs:\1>/g)) {
      const v = [...m[2].matchAll(/<rdf:li>\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*<\/rdf:li>/g)].flatMap((q) => [+q[1], +q[2]]);
      o[m[1]] = v.length ? v : 'data';
    }
    for (const m of t.matchAll(/<crs:(\w+)>([^<>]*)<\/crs:\1>/g)) if (m[2].trim()) o[m[1]] = unescape(m[2].trim());
    return o;
  };
  const alt = (k: string) => unescape((new RegExp(`<crs:${k}>\\s*<rdf:Alt>\\s*<rdf:li[^>]*>([^<]*)`).exec(text)?.[1] ?? '').trim());
  let look: Settings | null = null;
  const name = alt('Name'), group = alt('Group');
  const body = text.replace(/<crs:Look\b(?:[^>]*\/>|[\s\S]*?<\/crs:Look>)/, (m) => { look = attrs(m); return ''; });
  const settings = attrs(body.replace(/<crs:(Name|ShortName|SortName|Group|Description)>[\s\S]*?<\/crs:\1>/g, ''));
  return { settings, look, name: name || String(settings.Name ?? ''), group, tables };
};
