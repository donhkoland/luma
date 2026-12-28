/** Turns a messy folder of downloads into tidy packs: which pack a file belongs to, how it is called, and which files are worth keeping. Works on paths only. */

/** Camera whose version is kept when a pack repeats every look per camera. */
export const CAMERA = 'Canon';
/** Not shown until the photographer brings them back. */
export const HIDDEN_BY_DEFAULT: string[] = [];

const plain = (s: string) => s.replace(/^[\s\d—–_.-]+(?=[a-z@])/i, '').trim();
/** Folders that only sort other folders. */
const SORTS = /^([ab] —.*|effects|color-?luts|lightroom presets|photoshop|packs|social|gumroad|store|motion & video|masters|soft|ooo.*)$/i;
/** Folders that only separate formats or programs. */
const FORMAT = /^(lightroom( cc| classic| mobile)?|photoshop( cc)?|(luts?|cube|3dl|look|mga|xmp|lrtemplate|dng)( files)?|lr|lrt|ps|acr|raw|trabajo|presets|color luts|for lightroom|payload|contents|resources|develop presets|settings)$/i;
const JUNK = /^(local ?(adjustments?( ?presets)?|corrections)|curves|camera ?profiles|.*blog templates|_*macosx|\d* ?-? ?utility|manual install for adobe.*|for other (programs|software)|affinityphoto|.*\.fxplug|sony - .*|for flat footage|koji studio 3dl|materials-work)$/i;
const VIDEO = /bmdfilm|canon ?log|red ?log|\bs-?gamut|\b((v|s|c|d|f)-?log ?\d?( l)?|log-?c|dronelog|log|flat footage|technical|ltr|rtl|ltl)\b/i;
const NOTHING = /-{4,}|\breset\b|^\W*auto (tone|wb)|lens correction|\bdiptych\b|\d ?x ?\d grid|^\._/i;
const CAMERAS = 'canon|nikon|sony|fuji x trans|fuji|leica|olympus|panasonic|pentax|standard';
const LETTER: Record<string, string> = { C: 'canon', N: 'nikon', S: 'sony', F: 'fuji', SO: 'sony', L: 'leica', O: 'olympus', P: 'panasonic' };

/** Folders below the base, without the file name. */
const dirs = (rel: string) => rel.split(/[\\/]/).slice(0, -1);
const file = (rel: string) => rel.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
const isFilm = (rel: string) => /vsco (film )?0\d|vsco film pack/i.test(rel);

export const tidyPack = (s: string): string => {
  const m = /vsco mobile presets/i.test(s); if (m) return / raw$/i.test(s.trim()) ? 'VSCO Mobile RAW' : 'VSCO Mobile';
  if (/renaissance/i.test(s)) return 'Renaissance'; if (/sergeykbn/i.test(s)) return 'Sergeykbn Portrait';
  return plain(s).replace(/\.zip$/i, '').replace(/[-_ ]*(freepreset|designoptimal|gfxdrug)\.(net|com)[-_ ]*/gi, ' ').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/[_+]+/g, ' ').replace(/\s\d{5,}$/, '').replace(/^Filtros Lightroom /, '').replace(/\s*-?\s*(lightroom )?presets?( and luts?)?( by .*)?$/i, '').replace(/^Color$/, 'SparkleStock Color').replace(/^TC\s*-\s*/, '').replace(/^Lightroom\s*\.\s*/i, '').replace(/\s+/g, ' ').replace(/[\s-]+$/, '').trim() || s;
};
/** The first folder with a name of its own. */
export const packOf = (rel: string): string => {
  if (isFilm(rel) && !/vsco film luts/i.test(rel)) { if (/toolkit/i.test(rel) || /[\\/]TK - /.test(rel)) return 'VSCO Film Toolkit'; const n = /VSCO (?:Film )?(0\d)(?! ?-)/i.exec(rel.replace(/Pack 0\d-0\d/gi, '')); if (n) return `VSCO Film ${n[1]}`; }
  const d = dirs(rel); let i = 0; while (i < d.length && SORTS.test(plain(d[i]))) i++;
  if (i < d.length && FORMAT.test(plain(d[i])) && i > 0) i--;
  return tidyPack(d[Math.min(i, d.length - 1)] ?? 'Other looks');
};
/** What the pack is divided into, if it is. */
export const partOf = (rel: string): string => dirs(rel).reverse().map(plain).find((x) => !FORMAT.test(x) && !SORTS.test(x) && !new RegExp(`(${CAMERAS})$`, 'i').test(x)) ?? '';

const SHORT = /^([IVX]+|BW|DR|XP|HC|PX|UV|SP|NC|VC|UC|VS|SK|RK|MOA|KOMO|LUT|AI|TC|INK|OG|LC|NW|PRT|USA|NYC)$/;
const caps = (s: string) => (/[a-z]/.test(s.replace(/\bx\d/g, '')) || !/[A-Z]{4}|[A-Z]{3}\s+[A-Z]{2}/.test(s) ? s : s.replace(/[A-Z]{2,}/g, (w) => (SHORT.test(w) ? w : w[0] + w.slice(1).toLowerCase())));
/** A name to read: no camera letters, brands, numbering or underscores. */
export const tidyName = (name: string, rel = ''): string => {
  let s = name.replace(/^[\s_]+/, '').replace(/_100$/, '').replace(/\b1_2$/, '1/2').replace(/_/g, ' ');
  if (isFilm(rel)) s = s.replace(/^(TK|SO|[CNSFLOP]) - /, '').replace(/^(DR|Tone|Color|Tint|Detail|Lens|BW) ?- /, '$1: ');
  if (/mastin/i.test(rel)) s = s.replace(/^ML \w+( [CNSF]P?)? - /, '').replace(/^\d[a-z]\. /, '').replace(/ -? ?[CNSF]F?P?\s*$/, '');
  s = s.replace(/^Koji (Generic )?Rec709 to Rec709 /, 'Koji ').replace(/^(TC|PHLEARN|OBSD)\s*-?\s*/, '').replace(/\s+by @.*$/i, '').replace(/\s*-\s*(standard|std|sparklestock)$/i, '').replace(/\s*-?\s*rec ?709$/i, '').replace(/^IWLTBAP /, '').replace(/^\d+\s*-\s*(?=Kodak)/, '').replace(/^\d\.\d+ (- )?/, '');
  if (/vsco mobile/i.test(rel)) s = s.replace(/\s*-\s*(JPEG|RAW)\b/, '');
  s = caps(s).replace(/\s+/g, ' ').trim(); return s || name;
};
/** The same look whatever its format or spelling. Plus and minus versions stay apart. */
export const lookKey = (name: string, rel = ''): string => { const t = tidyName(name, rel), sign = /((?:\s*[+-])+)\s*$/.exec(t)?.[1].replace(/\s/g, '') ?? ''; return t.toLowerCase().replace(/&|\band\b/g, '').replace(/[^\p{L}\p{N}/]+/gu, '') + sign; };
const cameraOf = (rel: string): string | null => {
  const n = file(rel); if (isFilm(rel)) { const m = /^(SO|[CNSFLOP]) - /.exec(n); if (m) return m[1] === 'S' ? 'standard' : LETTER[m[1]]; }
  if (/mastin/i.test(rel)) { const m = /^ML_\w+?_([CNSF])P? - /.exec(n) ?? /\s([CNSF])F?P?[\s_]*$/.exec(n); if (m) return LETTER[m[1]]; }
  for (const d of dirs(rel).reverse()) { const m = new RegExp(`\\S.*[\\s_-](${CAMERAS})$`, 'i').exec(d); if (m) return m[1].toLowerCase().split(' ')[0]; } return null;
};
const RANK = ['luma', 'xmp', 'lrtemplate', 'cube', '3dl', 'look', 'mga', 'acv', 'dng'];

/** One file for each look, out of everything found below a folder. */
export const cleanFiles = (rels: string[], camera = CAMERA): string[] => {
  const packs = new Map<string, string[]>(), want = camera.toLowerCase();
  for (const r of rels) { if (/\.acv$/i.test(r)) continue; const n = file(r), p = r.split(/[\\/]/); if (p.slice(0, -1).some((d) => JUNK.test(d.trim())) || NOTHING.test(n.replace(/_/g, ' ')) || VIDEO.test(n.replace(/_/g, ' ')) || /^Koji_(?!Generic_Rec709_to_Rec709)/.test(n)) continue; const k = packOf(r), l = packs.get(k); if (l) l.push(r); else packs.set(k, [r]); }
  const out: string[] = [];
  for (const list of packs.values()) {
    const ext = (r: string) => r.split('.').pop()!.toLowerCase(), cams = list.map(cameraOf), own = cams.includes(want), settings = list.some((r) => /^(xmp|lrtemplate)$/.test(ext(r))), steps = list.filter((r) => /_100$/.test(file(r))).length > 2, names = new Set(list.map(file));
    const best = new Map<string, string>(), rank = (r: string) => RANK.indexOf(ext(r)) + (/[\\/](ps|acr|photoshop cc)[\\/]/i.test(r) ? 1.5 : 0);
    list.forEach((r, i) => {
      if (own && cams[i] && cams[i] !== want) return; if (settings && ext(r) === 'dng') return;
      const n = file(r); if (steps && /_(20|40|60|80)$/.test(n) || n.endsWith('_1') && names.has(n.slice(0, -2))) return; // strength steps: LUMA has a slider for that
      const k = `${/@[^\\/]+/.exec(r)?.[0] ?? ''}|${lookKey(n, r)}`, b = best.get(k); if (!b || rank(r) < rank(b)) best.set(k, r);
    });
    out.push(...best.values());
  }
  return out;
};
