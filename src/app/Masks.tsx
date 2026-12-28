/** Local adjustments: the list of masks and the controls of the one that is open. */
import type { MouseEvent as ME } from 'react';
import { MAX_MASKS, type Mask } from '../engine/mask.ts';
import type { Params } from '../engine/params.ts';
import { addMask, commit, dropMask, duplicateMask, editMask, finishTool, openMask, showMask } from './actions.ts';

import { set, type State } from './store.ts';
import { Check, Icon, IconButton, RawSlider, Section, Seg, menu } from './ui.tsx';

const KINDS: [Mask['kind'], string, string, string][] = [['color', 'Color', 'picker', 'Click a color in the photograph, such as the sky'], ['luma', 'Luminance', 'luma', 'Select by brightness, such as blown highlights'], ['pen', 'Pen', 'pen', 'Paint or outline an area by hand']];
const more = (e: ME, m: Mask) => menu(e, [
  { label: 'Rename…', run: () => set({ dialog: { kind: 'prompt', data: { title: 'Rename mask', label: 'Name', value: m.name, action: 'Rename', run: (t: string) => { if (t.trim()) editMask('Rename Mask', { name: t.trim() }, m.id); } } } }) },
  { label: 'Duplicate', run: () => duplicateMask(m.id) }, { label: 'Duplicate and invert', run: () => duplicateMask(m.id, true) },
  { label: 'Clear adjustments', run: () => editMask('Clear Mask Adjustments', { adj: {} }, m.id) }, { sep: true, label: '' }, { label: 'Delete', danger: true, run: () => dropMask(m.id) },
]);
const Live = ({ label, k, m, min = 0, max = 100, def, name }: { label: string; k: 'range' | 'soft' | 'amount' | 'lo' | 'hi'; m: Mask; min?: number; max?: number; def: number; name?: string }) => <RawSlider label={label} value={m[k]} min={min} max={max} def={def} onLive={(v) => editMask(`Mask ${name ?? label}`, k === 'lo' ? { lo: v, hi: Math.max(v, m.hi) } : k === 'hi' ? { hi: v, lo: Math.min(v, m.lo) } : { [k]: v }, m.id, true)} onCommit={commit} />;

export const MaskPanel = ({ p, s }: { p: Params; s: State }) => {
  const open = openMask(s), full = p.masks.length >= MAX_MASKS, tool = (t: State['tool']) => set({ tool: s.tool === t ? null : t, before: 'off' }), brushing = s.tool === 'brush', b = s.brush;
  const pen = (mode: State['brush']['mode'], label: string) => <button className={`btn${brushing && b.mode === mode ? ' live' : ''}`} aria-pressed={brushing && b.mode === mode} onClick={() => { showMask(true); if (brushing && b.mode === mode) set({ tool: null }); else set({ tool: 'brush', before: 'off', brush: { ...b, mode } }); }}>{label}</button>;
  return <Section id="masks" title="Masks" right={open ? <button className={`txt${s.maskShow ? ' on' : ''}`} aria-pressed={s.maskShow} title="Show the selection in red (O)" onClick={() => showMask(!s.maskShow)}>Selection</button> : undefined}>
    <div className="mkadd">{KINDS.map(([k, l, i, t]) => <button key={k} className="btn" title={t} disabled={full} onClick={() => addMask(k)}><Icon n={i} size={13} />{l}</button>)}</div>
    {p.masks.length > 0 && <ul className="mks">{p.masks.map((m) => <li key={m.id} className={`${m.id === open?.id ? 'on' : ''}${m.on ? '' : ' off'}`} onContextMenu={(e) => more(e, m)}>
      <button className="mkn" aria-pressed={m.id === open?.id} onClick={() => { if (m.id === open?.id) finishTool(); else { commit(); set({ mask: m.id, tool: null, maskShow: true }); } }}><Icon n={KINDS.find((x) => x[0] === m.kind)![2]} size={12} />{m.kind === 'color' && m.refs.length > 0 && <i className="mkc" style={{ background: `oklab(${m.refs[0].join(' ')})` }} />}<span>{m.name}</span></button>
      <IconButton n={m.on ? 'eye' : 'eyeOff'} label={m.on ? `Hide ${m.name}` : `Show ${m.name}`} onClick={() => editMask(m.on ? 'Hide Mask' : 'Show Mask', { on: !m.on }, m.id)} /><IconButton n="more" label={`${m.name} options`} onClick={(e) => more(e, m)} /></li>)}</ul>}
    {open && <div className="mkedit">
      {open.kind === 'color' && <><button className={`btn wide${s.tool === 'maskColor' ? ' live' : ''}`} onClick={() => { showMask(true); tool('maskColor'); }}><Icon n="picker" size={13} />{open.refs.length ? 'Pick another color' : 'Pick a color'}</button>{s.tool === 'maskColor' && <p className="note">Click the color in the photograph. Shift + click adds more colors.</p>}<Live label="Range" k="range" m={open} def={35} /><Live label="Smoothness" k="soft" m={open} def={50} /></>}
      {open.kind === 'luma' && <><Live label="From" k="lo" m={open} def={75} name="Lower Limit" /><Live label="To" k="hi" m={open} def={100} name="Upper Limit" /><Live label="Smoothness" k="soft" m={open} def={25} /></>}
      <h4>{open.kind === 'pen' ? 'Pen' : 'Refine by hand'}</h4><div className="mkadd">{pen('add', 'Paint')}{pen('outline', 'Outline')}{pen('sub', 'Erase')}</div>
      {brushing && <>{b.mode !== 'outline' && <RawSlider label="Size" value={Math.round(b.size * 1000) / 10} min={0.2} max={30} step={0.1} digits={1} def={6} onLive={(v) => set({ brush: { ...b, size: v / 100 } })} onCommit={() => {}} />}<RawSlider label="Edge" value={Math.round(b.soft * 100)} min={0} max={100} def={60} onLive={(v) => set({ brush: { ...b, soft: v / 100 } })} onCommit={() => {}} /><p className="note">{b.mode === 'outline' ? 'Draw around the area and release to fill it. Alt removes.' : 'Alt switches between painting and erasing. [ and ] change the size.'}</p></>}
      <Live label="Strength" k="amount" m={open} def={100} /><Check label="Invert selection" on={open.invert} onChange={(v) => editMask('Invert Mask', { invert: v }, open.id)} />
      <div className="row"><button className="btn pri" onClick={finishTool}>Done</button><span className="hint">Enter</span></div></div>}
  </Section>;
};
