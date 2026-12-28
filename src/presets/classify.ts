import type { Family, Parsed } from './types.ts';

/** First guess only: the photographer can move any preset, and that choice always wins. `path` is the pack and what is inside it. */
export const classify = (path: string, p: Parsed): Family => {
  const name = p.name.replace(/_/g, ' ');
  if (/toolkit/i.test(path) || /adjustment|^(tone|color|detail|lens|bw|dr|tint)( tint| tone)?\s?[-:]|^-\s?\w[\w ]*-|grain|sharpen|sharpness|noise reduction|\breset\b|auto (tone|wb)|^(all|highlight|shadow) (hard|soft)\b|\b(paper|filter)\b|^(blacks|contrast|clarity|fade (shadows|highlights)|vignette)\b/i.test(name)) return 'Toolkit';
  if (p.params.mono === 1 || /\b(bw\d*|b&w|b\+w|black ?(and|&)? ?white|mono(chrome)?|noir|hp5|fp4|pan ?f|delta ?\d+|tri-?x|t-?max|plus-?x|neopan|scala|bw400cn|acros|ilford|2302bw)\b/i.test(name) || /black ?& ?white|\bbw\b/i.test(path)) return 'Monochrome';
  if (/vsco mobile/i.test(path)) { const f = VSCO[/^([A-Z]+)\d/.exec(name)?.[1] ?? '']; if (f) return f; }
  const rules: [Family, RegExp][] = [
    ['Portrait', /portrait|skin|\bprt\d*|wedding|beauty|blush|family|studio/i], ['Architecture', /architect|interior|urban|building|real estate/i],
    ['Analog', /analog|vintage|retro|polaroid|\bpx-?\d+|time-?zero|fp-?100|\binstant|faded?\b|lomo|expired?|archiv|nitrate|chrome maps/i],
    ['Film', /\b(fuji\w*|kodak|portra|ektar|ektachrome|e100\w*|velvia|provia|astia|fortia|sensia|superia|agfa|precisa|400h|160(ns|[cs])|pro 400h|800z|t64|elite|gold \d+|ultramax|royal gold|film pack|film print|film emulation|vsco film|kodachrome|koji|super 8)\b/i],
    ['Landscape', /landscape|nature|wildlife|forest|mountain|ocean|travel|desert|snow|tropic(s|al)|underwater|snorkel|sunset|bali\b|autumn|glacier|drone|\bnw\d+|\b(dawn|dusk|north|moraine|wolfswood|skyfall|denali|everest)\b/i],
    ['Cinematic', /cine|movie|teal|orange|blockbuster|mood|gloom|chrome|bleach|\blut\b|\bluts\b/i],
    ['Editorial', /editorial|fashion|magazine|renaissance|baroque|mannerism|business|agency|commercial|\blc\d+|sparklestock/i], ['Natural', /natural|clean|neutral|soft|subtle|pastel|airy/i],
  ];
  // the preset's own name outranks its folder
  for (const [f, re] of rules) if (re.test(name)) return f;
  for (const [f, re] of rules) if (re.test(path)) return f;
  return p.kind === 'lut' ? 'Cinematic' : 'Natural';
};
/** The letters of VSCO Mobile are its own collections. */
const VSCO: Record<string, Family> = { G: 'Portrait', S: 'Natural', C: 'Film', K: 'Film', A: 'Analog', F: 'Analog', P: 'Analog', M: 'Cinematic', T: 'Cinematic', B: 'Monochrome', X: 'Monochrome', E: 'Editorial', LV: 'Editorial', SE: 'Editorial', HB: 'Editorial', KK: 'Editorial', Q: 'Editorial', N: 'Editorial', J: 'Editorial', H: 'Editorial' };

/** Identity of a look across formats and cameras, inside one pack. */
export const variantKey = (pack: string, p: Parsed): string =>
  `${pack}|${p.kind === 'icc' || p.kind === 'document' ? p.format : ''}|${p.name.toLowerCase().replace(/_s(?=_|$)/, ' s').replace(/_\d$/, '').replace(/[_\s]+/g, ' ').trim()}`;
const ORDER = ['LUMA', 'XMP', 'LRTEMPLATE', 'CUBE', '3DL', 'LOOK', 'MGA', 'DNG preset', 'PNG', 'DCP'];
/** Lower is better: full settings first, then the most precise table. */
export const variantRank = (p: { format: string; kind: string }): number => (p.kind === 'settings' && p.format !== 'DNG preset' ? 0 : 10) + (ORDER.indexOf(p.format) + 1 || 20) / 10;
