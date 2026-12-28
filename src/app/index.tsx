import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';
import { Component, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Group } from '../engine/params.ts';
import type { ExportSettings, Session } from '../shared/types.ts';
import { DEFAULT_EXPORT } from '../shared/types.ts';
import { lookVars } from '../presets/hue.ts';
import { activePhoto, commit, fullscreen, markOrigins, mergeEdits, stripHeight, swapped, toggleSwap, openFolder, redo, refreshPhotos, select, selected, setFilters, setMode, setPanels, setSort, undo } from './actions.ts';
import { Filmstrip, Grid, List } from './Browser.tsx';
import { DevelopPanel, Histogram, LibraryPanel } from './Develop.tsx';
import { Dialogs } from './Dialogs.tsx';
import { ExportPanel, ExportView } from './Export.tsx';
import { LeftPanel, PresetStrip } from './Left.tsx';
import { initPlatform, platform } from './platform.ts';
import { initEngines } from './render.ts';
import { installShortcuts, keysFor, pretty } from './shortcuts.ts';
import { attempt, get, set, subscribe, toast, useStore, type Mode, type SortKey, type State } from './store.ts';
import { Icon, IconButton, LABELS, LABEL_NAMES, MenuHost, Resizer, Seg, Select } from './ui.tsx';
import { Compare, MainView } from './Viewer.tsx';

const tip = (label: string, id: string) => { const k = keysFor(id)[0]; return k ? `${label} (${pretty(k)})` : label; };
const TopBar = () => {
  const s = useStore((x) => x), lib = ['grid', 'list', 'loupe'].includes(s.mode), modes: [string, boolean, () => void, string][] = [['Library', lib, () => setMode('grid'), 'grid'], ['Develop', s.mode === 'develop', () => setMode('develop'), 'develop'], ['Compare', s.mode === 'compare', () => setMode('compare'), 'compare'], ['Export', s.mode === 'export', () => setMode('export'), 'export']];
  return <header className="top"><b className="mark">LUMA</b><nav>{modes.map(([l, on, f, id]) => <button key={l} className={on ? 'on' : ''} aria-current={on} title={tip(l, id)} onClick={f}>{l}</button>)}</nav><span className="grow" />
    <span className="tools"><IconButton n="undo" label={tip('Undo', 'undo')} disabled={!s.undo.length} onClick={undo} /><IconButton n="redo" label={tip('Redo', 'redo')} disabled={!s.redo.length} onClick={redo} /></span>
    <span className="tools"><IconButton n="left" label="Left panel" on={s.panels.left} onClick={() => setPanels({ left: !s.panels.left })} /><IconButton n="film" label={tip('Filmstrip', 'film')} on={s.panels.film} onClick={() => setPanels({ film: !s.panels.film })} /><IconButton n="right" label="Right panel" on={s.panels.right} onClick={() => setPanels({ right: !s.panels.right })} /></span>
    <span className="tools"><IconButton n="full" label={tip('Fullscreen', 'fullscreen')} onClick={() => fullscreen()} />{!__WEB__ && <IconButton n="pad" label="LUMA Remote" on={!!s.pad?.on} onClick={() => set({ dialog: { kind: 'pad' } })} />}<IconButton n="gear" label="Settings" onClick={() => set({ dialog: { kind: 'settings' } })} /></span></header>;
};
const SORTS: [SortKey, string][] = [['name', 'Name'], ['taken', 'Capture time'], ['mtime', 'Modified'], ['size', 'File size'], ['res', 'Resolution'], ['rating', 'Rating'], ['ext', 'Format']];
const LibraryBar = () => {
  const s = useStore((x) => x), f = s.filters, active = !!(f.text || f.minRating || f.flags.length || f.labels.length || f.edited || f.ext), exts = [...new Set([...s.photos.values()].map((p) => p.ext))].sort(), flip = (l: number[], v: number) => (l.includes(v) ? l.filter((x) => x !== v) : [...l, v]);
  return <><div className="bar2"><Seg label="View" value={s.mode as 'grid'} options={[['grid', 'Grid'], ['list', 'List'], ['loupe', 'Loupe']] as const} onChange={(m) => setMode(m as Mode)} /><div className="search"><Icon n="search" size={12} /><input placeholder="Search photographs" aria-label="Search photographs" value={f.text} onChange={(e) => setFilters({ text: e.target.value })} /></div><IconButton n="filter" label="Filters" on={s.showFilters || active} onClick={() => set({ showFilters: !s.showFilters })} /><button className={`txt touch${s.multi ? ' on' : ''}`} aria-pressed={s.multi} onClick={() => set({ multi: !s.multi })}>{s.multi ? 'Done' : 'Select'}</button><span className="grow" /><Select label="Sort by" value={s.sort} options={SORTS} onChange={(v) => setSort(v as SortKey)} /><button className="txt" title="Reverse order" aria-label={s.desc ? 'Descending' : 'Ascending'} onClick={() => setSort(s.sort, !s.desc)}>{s.desc ? '↓' : '↑'}</button>{s.mode === 'grid' && <input className="zoomer" type="range" aria-label="Thumbnail size" min={90} max={480} value={s.thumb} onChange={(e) => set({ thumb: +e.target.value })} />}</div>
    {s.showFilters && <div className="bar2 filters"><span className="tools" aria-label="Minimum rating">{[1, 2, 3, 4, 5].map((r) => <button key={r} className={`ib star${f.minRating >= r ? ' on' : ''}`} aria-label={`At least ${r} stars`} onClick={() => setFilters({ minRating: f.minRating === r ? 0 : r })}><Icon n="star" size={13} fill={f.minRating >= r} /></button>)}</span><span className="tools"><IconButton n="flag" label="Picked" on={f.flags.includes(1)} onClick={() => setFilters({ flags: flip(f.flags, 1) })} /><IconButton n="reject" label="Rejected" on={f.flags.includes(-1)} onClick={() => setFilters({ flags: flip(f.flags, -1) })} /></span><span className="labels">{LABELS.slice(1).map((c, i) => <button key={c} title={LABEL_NAMES[i + 1]} aria-label={`${LABEL_NAMES[i + 1]} label`} aria-pressed={f.labels.includes(i + 1)} className={f.labels.includes(i + 1) ? 'on' : ''} style={{ background: c }} onClick={() => setFilters({ labels: flip(f.labels, i + 1) })} />)}</span><Select label="Edited" value={f.edited} options={[['', 'Edited or not'], ['yes', 'Edited'], ['no', 'Not edited']]} onChange={(v) => setFilters({ edited: v as '' })} /><Select label="Format" value={f.ext} options={[['', 'All formats'], ...exts.map((x) => [x, x.toUpperCase()] as const)]} onChange={(ext) => setFilters({ ext })} />{active && <button className="txt" onClick={() => setFilters({ text: '', minRating: 0, flags: [], labels: [], edited: '', ext: '' })}>Clear</button>}</div>}</>;
};
const DevelopBar = () => {
  const s = useStore((x) => x), p = activePhoto(s), from = s.active !== null ? s.edits.get(s.active)?.from : null;
  return <div className="bar2"><Seg label="Before and after" value={s.before} options={[['off', 'After'], ['split', 'Split'], ['side', 'Side by side'], ['full', 'Before']]} onChange={(before) => set({ before, tool: null })} /><span className="grow name">{p?.name}{from && <span className="nm" style={lookVars(from.name, from.family)}>{from.name}</span>}</span><button className={`txt${s.panels.swap ? ' on' : ''}`} aria-pressed={s.panels.swap} title={tip('Photographs at the left, presets along the bottom', 'swap')} onClick={toggleSwap}>Presets below</button><button className={`txt${s.view.fit ? ' on' : ''}`} onClick={() => set({ view: { ...s.view, fit: true } })}>Fit</button>{[1, 2].map((z) => <button key={z} className={`txt${!s.view.fit && s.view.scale === z ? ' on' : ''}`} onClick={() => set({ view: { ...s.view, fit: false, scale: z } })}>{z * 100}%</button>)}</div>;
};
const StatusBar = () => {
  const s = useStore((x) => x), p = activePhoto(s), job = s.jobs.find((j) => !j.done), n = selected(s).length;
  return <footer className="status mono">{s.scan ? <span>Reading {s.scan.done} / {s.scan.total}</span> : s.report && s.collection === null ? <button onClick={() => set({ dialog: { kind: 'report', data: s.report } })}>{s.order.length === s.photos.size ? `${s.photos.size} photographs` : `${s.order.length} of ${s.photos.size}`}</button> : <span>{s.photos.size ? `${s.order.length} photographs` : ''}</span>}{n > 0 && s.photos.size > 0 && <span>{n} selected</span>}{s.autoSync && <span className="live">Auto Sync</span>}<span className="grow" />
    {job && <button onClick={() => setMode('export')}>Exporting {job.items.filter((i) => i.status === 'done').length} / {job.items.length}</button>}{s.presetScan && <span>Presets {s.presetScan.done} / {s.presetScan.total}</span>}
    {p && <><span>{p.w ? `${p.w} × ${p.h}` : ''}</span>{(s.mode === 'develop' || s.mode === 'loupe') && <span>{Math.round((s.view.fit ? s.renderScale : s.view.scale) * 100)}%</span>}<span>{p.ext.toUpperCase()}{p.bits ? ` ${p.bits}-bit` : ''}</span><span>{p.profile}</span></>}</footer>;
};
/** An iPad asked for an export. Nothing is written until it is confirmed here. */
const PadAsk = () => {
  const q = useStore((s) => s.pad?.queue) ?? [], st = useStore((s) => s.exportSettings), [busy, setBusy] = useState(false), r = q[0]; if (!r) return null; const n = r.photos.length;
  const answer = (yes: boolean) => { commit(); setBusy(true); void attempt(platform.api.padAnswer(r.id, yes ? get().exportSettings : null).then(() => { if (yes) toast(`Exporting ${n} photograph${n > 1 ? 's' : ''}`); })).finally(() => setBusy(false)); };
  return <div className="padask" role="alertdialog" aria-label="Export asked from a paired device"><p><b>{r.device}</b> asks to export {n} photograph{n > 1 ? 's' : ''}{q.length > 1 && <em> · {q.length - 1} more request{q.length > 2 ? 's' : ''}</em>}</p><p className="note">{r.photos.slice(0, 4).map((p) => p.name).join(', ')}{n > 4 && ` and ${n - 4} more`}</p><p className="note mono">{st.format.toUpperCase()}{st.format === 'jpeg' ? ` ${st.quality}` : ''} · {st.dest ?? `${r.root}\\LUMA_EXPORT`}</p><div className="row left"><button className="btn pri" disabled={busy} onClick={() => answer(true)}>Export</button><button className="btn" disabled={busy} onClick={() => answer(false)}>Discard</button></div></div>;
};
const Bars = () => { const p = useStore((s) => activePhoto(s)); return p && <div className="fsinfo mono"><span>{p.name}</span>{p.rating > 0 && <span>{'★'.repeat(p.rating)}</span>}</div>; };
const App = () => {
  const s = useStore((x) => x), P = s.panels, bare = s.fullscreen || s.distraction, lib = ['grid', 'list', 'loupe'].includes(s.mode), main = s.mode === 'grid' ? <Grid /> : s.mode === 'list' ? <List /> : s.mode === 'compare' ? <Compare /> : s.mode === 'export' ? <ExportView /> : <MainView />;
  return <div className={`app${bare ? ' bare' : ''}${s.info?.platform === 'darwin' ? ' mac' : s.info?.web ? ' web' : ''}`} onContextMenu={(e) => e.preventDefault()}>{!bare && <TopBar />}
    <div className="mid">{!bare && P.left && <aside className="left" style={{ width: P.leftW }}><LeftPanel /><Resizer side="left" min={210} max={520} get={() => get().panels.leftW} set={(leftW, done) => setPanels({ leftW }, done)} /></aside>}
      <main>{!bare && lib && <LibraryBar />}{!bare && s.mode === 'develop' && <DevelopBar />}<div className="stage">{main}{bare && <Bars />}</div></main>
      {!bare && P.right && <aside className="right" style={{ width: P.rightW }}>{s.mode === 'export' ? <ExportPanel /> : <>{activePhoto(s) && <Histogram />}{s.mode === 'develop' ? <DevelopPanel /> : <LibraryPanel />}</>}<Resizer side="right" min={250} max={520} get={() => get().panels.rightW} set={(rightW, done) => setPanels({ rightW }, done)} /></aside>}</div>
    {!bare && swapped(s) ? P.film && s.order.length > 0 && <div className="filmbox"><Resizer side="bottom" min={170} max={Math.round(innerHeight * 0.68)} get={() => stripHeight(get())} set={(stripH, done) => setPanels({ stripH }, done)} /><PresetStrip /></div> : !bare && P.film && s.mode !== 'grid' && s.mode !== 'list' && s.order.length > 0 && <div className="filmbox"><Resizer side="bottom" min={64} max={200} get={() => get().panels.filmH} set={(filmH, done) => setPanels({ filmH }, done)} /><Filmstrip /></div>}{!bare && <StatusBar />}
    {!bare && !s.dialog && <PadAsk />}<Dialogs /><MenuHost />{s.toast && <div className={`toast${s.toast.error ? ' error' : ''}`} role="status">{s.toast.text}</div>}</div>;
};
class Guard extends Component<{ children: ReactNode }, { error: Error | null }> { override state = { error: null as Error | null }; static getDerivedStateFromError(error: Error) { return { error }; } override render() { return this.state.error ? <div className="empty"><p>The interface stopped: {this.state.error.message}. Your adjustments are saved.</p><button className="btn pri" onClick={() => location.reload()}>Reload</button></div> : this.props.children; } }

const start = async () => {
  await initPlatform(); initEngines(); const { api, on } = platform;
  const pr = (await api.getPrefs()) as Partial<{ panels: State['panels']; closed: Record<string, boolean>; recent: string[]; shortcuts: Record<string, string[]>; exportSettings: ExportSettings; copyGroups: Group[]; sort: { sort: SortKey; desc: boolean }; overlay: Partial<State>; session: Partial<Session> & { active?: string }; view: { thumb: number }; presetView: { smart: boolean; half: '' | 'full' | 'half' } }>, narrow = innerWidth < 900;
  set({ info: await api.info(), collections: await api.collections(), presets: await api.presets(), ...(pr.panels && !narrow ? { panels: { ...get().panels, ...pr.panels, swap: true, left: true, film: true, stripH: pr.panels.stripH === 168 ? 0 : pr.panels.stripH } } : {}), ...(pr.closed ? { closed: pr.closed } : {}), recent: pr.recent ?? [], shortcuts: pr.shortcuts ?? {}, exportSettings: { ...DEFAULT_EXPORT, ...pr.exportSettings, format: DEFAULT_EXPORT.format, quality: DEFAULT_EXPORT.quality }, ...(pr.copyGroups ? { copyGroups: pr.copyGroups.filter((g) => g !== 'crop' && g !== 'masks') } : {}), ...(pr.sort ?? {}), ...(pr.overlay ?? {}), ...(pr.view ?? {}), ...(pr.presetView ? { presetFilter: { ...get().presetFilter, ...pr.presetView } } : {}) });
  let wanted: { path: string; mode: Mode } | null = null, fresh = true;
  const restore = () => { if (!wanted) return; const p = [...get().photos.values()].find((x) => x.path === wanted!.path); if (p) { const m = wanted.mode; wanted = null; select(p.id); if (m !== get().mode && m !== 'export') setMode(m); } };
  on('scan:photos', (e) => { const s = get(); if (e.root !== s.root || s.collection !== null) return; const photos = new Map(s.photos), edits = new Map(s.edits); e.photos.forEach((p) => photos.set(p.id, p)); for (const [k, v] of Object.entries(e.edits)) if (!edits.has(+k)) edits.set(+k, v); refreshPhotos({ photos, edits, scan: { done: e.done, total: e.total } }); restore(); });
  on('scan:done', (e) => { const s = get(); if (e.root !== s.root || s.collection !== null) return; const photos = new Map(s.photos); e.removed.forEach((i) => photos.delete(i)); refreshPhotos({ photos, scan: null, report: e.report }); markOrigins(); restore(); wanted = null; if (!fresh) toast(`${e.report.total} photographs in ${e.report.folders} folder${e.report.folders === 1 ? '' : 's'}`); fresh = false; });
  on('presets:progress', (presetScan) => set({ presetScan }));
  on('presets:changed', () => { void api.presets().then((presets) => { set({ presets, presetScan: null }); markOrigins(); }); });
  on('export:update', (j) => { const old = get().jobs.find((x) => x.id === j.id); set({ jobs: [...get().jobs.filter((x) => x.id !== j.id), j] }); if (j.done && !old?.done) { const ok = j.items.filter((i) => i.status === 'done').length, bad = j.items.filter((i) => i.status === 'error').length; toast(bad ? `${ok} exported, ${bad} failed` : ok < j.items.length ? `Export cancelled, ${ok} written` : `${ok} photograph${ok === 1 ? '' : 's'} exported`, bad > 0); } });
  on('pad:state', (pad) => set({ pad })); on('pad:edits', (e) => mergeEdits(e.edits, e.label)); on('pad:meta', ({ ids, m }) => { const photos = new Map(get().photos); for (const i of ids) { const p = photos.get(i); if (p) photos.set(i, { ...p, ...m }); } refreshPhotos({ photos }); });
  if (!__WEB__) void api.padState().then((pad) => set({ pad }));
  on('open:folder', ({ path }) => { wanted = null; void openFolder(path); });
  installShortcuts(); addEventListener('beforeunload', commit); addEventListener('blur', commit);
  document.addEventListener('fullscreenchange', () => { if (__WEB__ && !document.fullscreenElement && get().fullscreen) set({ fullscreen: false }); });
  let t = 0, last = ''; subscribe(() => { const s = get(), v = { overlay: { overlay: s.overlay, overlayAlpha: s.overlayAlpha, overlayAlways: s.overlayAlways }, view: { thumb: s.thumb } }, j = JSON.stringify(v); if (j === last) return; const first = !last; last = j; if (first) return; clearTimeout(t); t = window.setTimeout(() => { void api.setPref('overlay', v.overlay); void api.setPref('view', v.view); }, 400); });
  addEventListener('resize', () => { if (swapped(get())) set({}); });
  createRoot(document.getElementById('root')!).render(<Guard><App /></Guard>);
  const first = get().info?.open;
  if (first) { fresh = false; await openFolder(first); }
  else if (pr.session?.folder && !get().root) { if (pr.session.active) wanted = { path: pr.session.active, mode: narrow ? (pr.session.mode as Mode) ?? 'grid' : 'develop' }; try { const r = await api.openFolder(pr.session.folder); if (!get().root) { refreshPhotos({ root: r.root, photos: new Map(r.photos.map((p) => [p.id, p])), edits: new Map(Object.entries(r.edits).map(([k, v]) => [+k, v])), scan: { done: 0, total: 0 } }); markOrigins(); restore(); } } catch { /* the folder is not available today: start empty, it stays in the recent list */ } } else fresh = false;
};
if (__WEB__ && 'serviceWorker' in navigator && location.protocol === 'https:') void navigator.serviceWorker.register('sw.js');
start().catch((e) => { document.getElementById('root')!.textContent = `LUMA could not start: ${e.message}`; });
if (new URLSearchParams(location.search).has('test') || !__WEB__) window.__luma = { get, set };
