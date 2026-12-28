import { closeMenu } from './ui.tsx';
import { gridCols } from './Browser.tsx';
import * as a from './actions.ts';
import { platform } from './platform.ts';
import { get, set } from './store.ts';

export interface Command { id: string; group: string; label: string; keys: string[]; run: () => void }
const zoom = (f: number | null) => { const v = get().view, now = v.fit ? get().renderScale : v.scale; set({ view: f === null ? { ...v, fit: !v.fit, scale: 1 } : { ...v, fit: false, scale: Math.min(16, Math.max(0.05, now * f)) } }); };
const grid = () => ['grid', 'list', 'export'].includes(get().mode);
const loupeBack = () => { const b = get().back; a.setMode(b === 'list' ? 'list' : 'grid'); };
const tool = (t: 'crop' | 'wb') => { a.commit(); if (get().mode !== 'develop') a.setMode('develop'); set({ tool: get().tool === t ? null : t, mask: null, before: 'off' }); };
export const escape = (): void => {
  if (closeMenu()) return; const s = get();
  if (s.dialog) return set({ dialog: null });
  if (a.openMask(s)) return a.finishTool();
  if (s.tool) { a.commit(); return set({ tool: s.tool === 'level' ? 'crop' : null }); }
  if (s.fullscreen) { a.fullscreen(false); return; }
  if (s.distraction) return set({ distraction: false });
  if (s.mode === 'loupe' || s.mode === 'compare' || s.mode === 'export') return loupeBack();
  if (s.selection.size > 1) a.deselect();
};
const move = (dx: number, dy: number, extend = false) => a.step(get().mode === 'grid' ? dx + dy * gridCols : dx || dy, extend);
const flag = (v: -1 | 1, on: string) => { const now = a.activePhoto()?.flag; if (now !== undefined) a.setMeta({ flag: now === v ? 0 : v }, now === v ? 'Unflagged' : on); };
const C = (group: string, id: string, label: string, keys: string, run: () => void): Command => ({ id, group, label, keys: keys ? keys.split(' ') : [], run });
export const COMMANDS: Command[] = [
  C('Views', 'grid', 'Grid', 'G', () => a.setMode('grid')), C('Views', 'loupe', 'Loupe', 'E', () => a.setMode('loupe')), C('Views', 'develop', 'Develop', 'D', () => a.setMode('develop')), C('Views', 'compare', 'Compare', 'C', () => a.setMode('compare')), C('Views', 'export', 'Export', 'Mod+E', () => a.setMode('export')),
  C('Views', 'fullscreen', 'Fullscreen', 'F', () => a.fullscreen()), C('Views', 'enlarge', 'Enlarged view / 1:1', 'Space', () => { if (grid()) a.setMode('loupe'); else if (get().mode === 'loupe' && get().view.fit && !get().fullscreen) loupeBack(); else zoom(null); }), C('Views', 'distraction', 'Distraction free', 'Shift+F', () => set({ distraction: !get().distraction })),
  C('Views', 'sides', 'Side panels', 'Tab', () => a.togglePanels(false)), C('Views', 'panels', 'All panels', 'Shift+Tab', () => a.togglePanels(true)), C('Views', 'film', 'Filmstrip', 'T', () => a.setPanels({ film: !get().panels.film })), C('Views', 'swap', 'Presets along the bottom', 'Shift+T', a.toggleSwap), C('Views', 'escape', 'Close / back', 'Escape', escape),
  C('Zoom', 'zoomIn', 'Zoom in', 'Mod++ Mod+=', () => zoom(1.4142)), C('Zoom', 'zoomOut', 'Zoom out', 'Mod+-', () => zoom(1 / 1.4142)), C('Zoom', 'zoomFit', 'Fit', 'Mod+0', () => set({ view: { ...get().view, fit: true } })), C('Zoom', 'zoom100', 'Actual size', 'Z', () => zoom(null)),
  C('Navigation', 'next', 'Next photograph', 'ArrowRight', () => move(1, 0)), C('Navigation', 'prev', 'Previous photograph', 'ArrowLeft', () => move(-1, 0)), C('Navigation', 'down', 'Row down', 'ArrowDown', () => move(0, 1)), C('Navigation', 'up', 'Row up', 'ArrowUp', () => move(0, -1)),
  C('Navigation', 'extNext', 'Extend selection forward', 'Shift+ArrowRight', () => move(1, 0, true)), C('Navigation', 'extPrev', 'Extend selection back', 'Shift+ArrowLeft', () => move(-1, 0, true)), C('Navigation', 'extDown', 'Extend selection down', 'Shift+ArrowDown', () => move(0, 1, true)), C('Navigation', 'extUp', 'Extend selection up', 'Shift+ArrowUp', () => move(0, -1, true)),
  C('Navigation', 'first', 'First photograph', 'Home', () => a.step(-1e9)), C('Navigation', 'last', 'Last photograph', 'End', () => a.step(1e9)), C('Navigation', 'all', 'Select all', 'Mod+A', a.selectAll), C('Navigation', 'none', 'Deselect', 'Mod+D', a.deselect), C('Navigation', 'open', 'Open folder', 'Mod+O', () => void a.openFolder()),
  ...[0, 1, 2, 3, 4, 5].map((n) => C('Rating', `rate${n}`, n ? `${n} star${n > 1 ? 's' : ''}` : 'No rating', String(n), () => a.setMeta({ rating: n }, n ? `Rating ${n}` : 'Rating removed'))),
  C('Rating', 'pick', 'Pick', 'P', () => flag(1, 'Picked')), C('Rating', 'reject', 'Reject', 'X', () => flag(-1, 'Rejected')), C('Rating', 'unflag', 'Unflag', 'U', () => a.setMeta({ flag: 0 }, 'Unflagged')),
  ...[['Red', '6'], ['Yellow', '7'], ['Green', '8'], ['Blue', '9'], ['Purple', '']].map(([l, k], i) => C('Rating', `label${i + 1}`, `${l} label`, k, () => { const on = a.activePhoto()?.label === i + 1; a.setMeta({ label: on ? 0 : i + 1 }, on ? 'Label removed' : `Label ${l}`); })),
  C('Editing', 'quickCopy', 'Copy adjustments', 'Mod+C', () => a.quickCopy()), C('Editing', 'copy', 'Choose what to copy', 'Mod+Shift+C', a.copyAdjustments), C('Editing', 'paste', 'Paste adjustments', 'Mod+V Mod+Shift+V', a.paste), C('Editing', 'pasteColor', 'Paste color only', 'Mod+Alt+V', a.pasteColor), C('Editing', 'sync', 'Sync selected', 'Mod+Shift+S', () => { if (get().selection.size > 1) set({ dialog: { kind: 'sync', data: 'selected' } }); }), C('Editing', 'autosync', 'Auto Sync', 'Mod+Alt+A', () => { a.commit(); set({ autoSync: !get().autoSync }); }), C('Editing', 'reset', 'Reset selected', 'Mod+Shift+R', () => a.reset('selected')),
  C('Editing', 'finish', 'Finish crop, mask or tool', 'Enter', a.finishTool), C('Editing', 'undo', 'Undo', 'Mod+Z', a.undo), C('Editing', 'redo', 'Redo', 'Mod+Shift+Z Mod+Y', a.redo), C('Editing', 'crop', 'Crop tool', 'R', () => tool('crop')), C('Editing', 'wb', 'Neutral picker', 'W', () => tool('wb')), C('Editing', 'overlay', 'Next guide overlay / show mask selection', 'O', () => { if (a.openMask()) return a.showMask(!get().maskShow); const l = ['none', 'thirds', 'ratio', 'spiral', 'cross', 'diagonal', 'symmetry'] as const; set({ overlay: l[(l.indexOf(get().overlay) + 1) % l.length] }); }),
  ...([['color', 'Color'], ['luma', 'Luminance'], ['pen', 'Pen']] as const).map(([k, l]) => C('Editing', `mask-${k}`, `New ${l.toLowerCase()} mask`, k === 'pen' ? 'K' : k === 'color' ? 'Shift+K' : 'Shift+L', () => a.addMask(k))), C('Editing', 'brushSmaller', 'Smaller mask pen', '[', () => set({ brush: { ...get().brush, size: Math.max(0.002, get().brush.size / 1.2) } })), C('Editing', 'brushLarger', 'Larger mask pen', ']', () => set({ brush: { ...get().brush, size: Math.min(0.3, get().brush.size * 1.2) } })),
  C('Editing', 'before', 'Before / After', '\\ B', () => set({ before: get().before === 'full' ? 'off' : 'full', tool: null })), C('Editing', 'split', 'Split before / after', 'Y', () => set({ before: get().before === 'split' ? 'off' : 'split', tool: null })), C('Editing', 'clip', 'Clipping warnings', 'J', () => { const on = get().clipLow || get().clipHigh; set({ clipLow: !on, clipHigh: !on }); }), C('Editing', 'favorite', 'Favorite preset', 'S', a.favoritePreset), C('Editing', 'savePreset', 'Create preset from photograph', 'Mod+Shift+N', () => set({ dialog: { kind: 'savePreset' } })),
];
export const keysFor = (id: string): string[] => get().shortcuts[id] ?? COMMANDS.find((c) => c.id === id)!.keys;
export const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const pretty = (k: string): string => k.replace('Mod', mac ? '⌘' : 'Ctrl').replace('Alt', mac ? '⌥' : 'Alt').replace(/Arrow(\w+)$/, (_, d) => ({ Left: '←', Right: '→', Up: '↑', Down: '↓' } as Record<string, string>)[d]);
export const keyOf = (e: KeyboardEvent): string | null => {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead'].includes(e.key)) return null;
  const mod = mac ? e.metaKey : e.ctrlKey, letter = /^Key([A-Z])$/.exec(e.code)?.[1], key = e.key === ' ' ? 'Space' : e.key.length === 1 ? (/[a-z]/i.test(e.key) ? e.key.toUpperCase() : (mod || e.altKey) && letter ? letter : e.key) : e.key;
  // Shift is part of a symbol ("+"), but a modifier for letters and named keys.
  return `${mod ? 'Mod+' : ''}${e.altKey && !e.getModifierState('AltGraph') ? 'Alt+' : ''}${e.shiftKey && (key.length > 1 || /[A-Z]/.test(key)) ? 'Shift+' : ''}${key}`;
};
export const conflict = (key: string, except: string): Command | undefined => COMMANDS.find((c) => c.id !== except && keysFor(c.id).includes(key));
/** Assign a key. A key already in use is taken from its previous command. */
export const assign = (id: string, key: string | null): void => {
  const s = { ...get().shortcuts }; if (key) { const c = conflict(key, id); if (c) s[c.id] = keysFor(c.id).filter((k) => k !== key); } s[id] = key ? [key] : [];
  for (const c of COMMANDS) if (s[c.id] && s[c.id].join() === c.keys.join()) delete s[c.id];
  set({ shortcuts: s }); void platform.api.setPref('shortcuts', s);
};
export const installShortcuts = (): void => {
  addEventListener('pointerup', (e) => { const b = (e.target as Element)?.closest?.('button'); if (b && !b.closest('.dlg')) requestAnimationFrame(() => b.blur()); });
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    const t = e.target as HTMLElement, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && (t as HTMLInputElement).type !== 'checkbox';
    if (e.defaultPrevented) return;
    if (get().dialog) { if (e.key === 'Escape' && !t.closest('[data-capture]')) { e.preventDefault(); escape(); } return; }
    if (typing) { if (e.key === 'Escape') t.blur(); return; }
    if ((e.key === ' ' || e.key === 'Enter') && t.matches('button:focus-visible')) return;
    const k = keyOf(e); if (!k) return; const c = COMMANDS.find((x) => keysFor(x.id).includes(k)); if (!c || (c.id === 'finish' && !get().tool && !a.openMask()) || (c.id.startsWith('brush') && get().tool !== 'brush') || (c.id === 'quickCopy' && getSelection()?.toString())) return;
    e.preventDefault(); c.run();
  });
};
