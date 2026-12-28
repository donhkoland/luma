import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { Params } from '../engine/params.ts';
import { FAMILIES, familyName, type PresetInfo } from '../presets/types.ts';
import { isHalf, lookColor, lookVars, series } from '../presets/hue.ts';
import type { Photo } from '../shared/types.ts';
import { Roll, useScroll } from './Browser.tsx';
import { cropSize } from '../engine/geom.ts';
import { swapped, activePhoto, adjust, applyPreset, commit, editOf, finishTool, loadHistory, openCollection, openFolder, presetParams, setFilters, setPresetAmount, stripHeight, toggleFavorite } from './actions.ts';
import { platform } from './platform.ts';
import { drawSmall } from './render.ts';
import { attempt, get, set, toast, useStore } from './store.ts';
import { Icon, IconButton, RawSlider, Section, Seg, Select, menu, useSize, type MenuItem } from './ui.tsx';

const reload = async () => set({ collections: await platform.api.collections() });
const Folders = () => {
  const photos = useStore((s) => s.photos), root = useStore((s) => s.root), cur = useStore((s) => s.filters.folder), col = useStore((s) => s.collection);
  const tree = useMemo(() => { const m = new Map<string, number>(); for (const p of photos.values()) { const parts = p.folder ? p.folder.split(/[\\/]/) : []; for (let i = 0; i <= parts.length; i++) { const k = p.folder.split(/([\\/])/).slice(0, Math.max(0, i * 2 - 1)).join(''); m.set(k, (m.get(k) ?? 0) + 1); } } return [...m].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })); }, [photos]);
  if (!root || col !== null) return <button className="btn wide" onClick={() => void openFolder()}>Open folder…</button>;
  return <ul className="tree">{tree.map(([k, n]) => { const d = k ? k.split(/[\\/]/).length : 0; return <li key={k}><button className={(cur ?? '') === k ? 'on' : ''} style={{ paddingLeft: 8 + d * 12 }} title={k || root} onClick={() => setFilters({ folder: k || null })}><Icon n="folder" size={12} /><span>{k ? k.split(/[\\/]/).pop() : root.replace(/[\\/]$/, '').split(/[\\/]/).pop()}</span><em>{n}</em></button></li>; })}</ul>;
};
const ask = (title: string, value: string, action: string, run: (v: string) => unknown) => set({ dialog: { kind: 'prompt', data: { title, label: 'Name', value, action, run } } });
const Collections = ({ kind }: { kind: 'photo' | 'preset' }) => {
  const all = useStore((s) => s.collections), list = all.filter((c) => c.kind === kind), cur = useStore((s) => (kind === 'photo' ? s.collection : s.presetFilter.collection));
  if (!list.length) return <p className="note">{kind === 'photo' ? 'Select photographs and right-click to create a collection.' : 'Right-click a preset to create a collection.'}</p>;
  return <ul className="tree">{list.map((c) => <li key={c.id}><button className={cur === c.id ? 'on' : ''} onClick={() => { if (kind === 'photo') void openCollection(c.id); else set((s) => ({ presetFilter: { ...s.presetFilter, collection: cur === c.id ? null : c.id } })); }} onContextMenu={(e) => menu(e, [{ label: 'Rename…', run: () => ask('Rename collection', c.name, 'Rename', async (v) => { await platform.api.renameCollection(c.id, v); await reload(); }) }, { label: 'Delete collection', danger: true, run: () => void attempt(platform.api.deleteCollection(c.id).then(reload)) }])}><span>{c.name}</span><em>{c.count}</em></button></li>)}</ul>;
};

const FID = { faithful: 'Faithful', partial: 'Partial', unsupported: 'Not compatible' } as const;
/** Off the list. The files stay, and photographs keep their look. */
const removePack = (name: string, then?: () => void) => void attempt(platform.api.hidePack(name, true).then(() => { then?.(); toast(`${name} is off the list. Bring it back from Preset packs.`); }));
export const presetMenu = (e: React.MouseEvent, p: PresetInfo) => {
  const s = get(), cols = s.collections.filter((c) => c.kind === 'preset'), key = p.id.replace(/~\d+$/, ''), done = (t: string) => () => { void reload(); toast(t); };
  const items: MenuItem[] = [{ label: 'Compatibility details…', run: () => set({ dialog: { kind: 'preset', data: p.id } }) }, { label: p.favorite ? 'Remove from favorites' : 'Add to favorites', run: () => toggleFavorite(p) }, { label: 'Rename…', run: () => ask('Rename preset', p.name, 'Rename', (v) => platform.api.updatePreset(p.id, { name: v })) }, { label: '', sep: true },
    ...FAMILIES.filter((f) => f !== p.family).map((f) => ({ label: `Move to ${familyName(f)}`, run: () => void attempt(platform.api.updatePreset(p.id, { family: f })) })), { label: '', sep: true },
    ...cols.map((c) => ({ label: `Add to “${c.name}”`, run: () => void attempt(platform.api.changeCollection(c.id, [key], []).then(done(`Added to ${c.name}`))) })), ...(s.presetFilter.collection !== null ? [{ label: 'Remove from this collection', run: () => void attempt(platform.api.changeCollection(s.presetFilter.collection!, [], [key]).then(() => { set({ presetFilter: { ...get().presetFilter } }); void reload(); })) }] : []),
    { label: 'New collection…', run: () => ask('New preset collection', '', 'Create', async (v) => { const c = await platform.api.createCollection(v, 'preset'); await platform.api.changeCollection(c, [key], []); await reload(); }) }, { label: '', sep: true }, ...(p.own || __WEB__ ? [] : [{ label: `Remove the pack “${p.pack}”`, run: () => removePack(p.pack) }]), { label: 'Export as LUMA preset…', disabled: !p.usable, run: () => void attempt(platform.api.exportPreset([p.id]).then((n) => n && toast('Preset exported'))) }, { label: 'Show in folder', disabled: __WEB__, run: () => void platform.api.reveal(p.path) }, ...(p.own ? [{ label: 'Delete preset', danger: true, run: () => void attempt(platform.api.deletePreset(p.id)) }] : [])];
  menu(e, items);
};
const Card = memo(({ p, photo, base, on, short, edge = 260 }: { p: PresetInfo; photo: Photo | null; base: Params; on: boolean; short?: boolean; edge?: number }) => {
  const ref = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null), [seen, setSeen] = useState(false), hover = useRef(0);
  useEffect(() => { const o = new IntersectionObserver((e) => setSeen(e[0].isIntersecting), { rootMargin: '160px' }); o.observe(ref.current!); return () => o.disconnect(); }, []);
  useEffect(() => { if (!seen || !photo || !p.usable || photo.status !== 'ok') return; let live = true; drawSmall(cv.current!, photo, presetParams(p, base), edge, () => live); return () => { live = false; }; }, [seen, photo?.id, photo?.mtime, base, p, edge]);
  const tint = lookColor(p.name, p.family), star = (e: { stopPropagation(): void }) => { e.stopPropagation(); toggleFavorite(p); };
  return <div ref={ref} style={lookVars(p.name, p.family)} className={`card${on ? ' on' : ''}${p.usable ? '' : ' na'}${p.favorite ? ' fav' : ''}${tint.soft ? ' soft' : ''}`} role="button" tabIndex={0} title={`${p.name}\n${p.pack} · ${p.format}\n${FID[p.fidelity]}`} aria-label={`Preset ${p.name}`} onClick={() => applyPreset(p)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) applyPreset(p); }} onContextMenu={(e) => presetMenu(e, p)} onPointerEnter={(e) => { if (e.pointerType === 'mouse' && p.usable && get().mode === 'develop') hover.current = window.setTimeout(() => set({ hoverPreset: p.id }), 120); }} onPointerLeave={() => { clearTimeout(hover.current); if (get().hoverPreset === p.id) set({ hoverPreset: null }); }}>
    <div className="pic"><canvas ref={cv} /></div><span className="nm">{short ? p.name.replace(/\s*-\s*(JPEG|RAW)\b/i, '').replace(/\s*-\s*1\/2$/, ' 1/2') : p.name}</span><button className="fv" aria-label={p.favorite ? `Remove ${p.name} from favorites` : `Add ${p.name} to favorites`} aria-pressed={p.favorite} title={p.favorite ? 'Remove from favorites' : 'Add to favorites'} onClick={star}><Icon n="star" size={13} fill={p.favorite} /></button><i className={`fid ${p.fidelity}`} /></div>;
});
const useSettled = <T,>(v: T, ms: number) => { const [s, setS] = useState(v); useEffect(() => { const t = setTimeout(() => setS(v), ms); return () => clearTimeout(t); }, [v, ms]); return s; };
/** What both preset layouts show: the filtered list, and the edit each preview starts from. */
const usePresetList = () => {
  const presets = useStore((s) => s.presets), f = useStore((s) => s.presetFilter), scan = useStore((s) => s.presetScan), photo = useStore((s) => activePhoto(s)), edits = useStore((s) => editOf(s.active, s)), applied = useStore((s) => (s.active !== null ? s.applied.get(s.active) : undefined)), cols = useStore((s) => s.collections), closed = useStore((s) => s.closed), [items, setItems] = useState<Set<string> | null>(null);
  const settled = useSettled(applied ? applied.base : edits, 350), base = useMemo(() => ({ ...settled, vignette: settled.vignette }), [settled]);
  useEffect(() => { if (f.collection === null) return setItems(null); void platform.api.collectionItems(f.collection).then((i) => setItems(new Set(i))); }, [f.collection, f, cols]);
  const shown = useMemo(() => (f.variants ? presets : presets.filter((p) => p.usable && !p.variantOf && !p.duplicateOf)), [presets, f.variants]);
  const packs = useMemo(() => { const m = new Map<string, number>(); for (const p of shown) m.set(p.pack, (m.get(p.pack) ?? 0) + 1); return [...m].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })); }, [shown]);
  const fams = useMemo(() => { const m = new Map<string, number>(); for (const p of shown) if (!f.pack || p.pack === f.pack) m.set(p.family, (m.get(p.family) ?? 0) + 1); return FAMILIES.flatMap((x) => (m.has(x) ? [[x, m.get(x)!] as const] : [])); }, [shown, f.pack]);
  const list = useMemo(() => { const t = f.text.trim().toLowerCase(); return shown.filter((p) => (!f.fav || p.favorite) && (!f.family || p.family === f.family) && (!f.pack || p.pack === f.pack) && (!f.smart || ((!f.half || (f.half === 'half') === isHalf(p.name)) && (!f.series || series(p.name) === f.series))) && (!items || items.has(p.id)) && (!t || `${p.name} ${p.pack} ${p.format} ${p.family}`.toLowerCase().includes(t))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })); }, [shown, f, items]);
  const names = useMemo(() => (f.smart ? [...new Set(shown.filter((p) => (!f.family || p.family === f.family) && (!f.pack || p.pack === f.pack)).map((p) => series(p.name)))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : []), [shown, f.smart, f.family, f.pack]);
  const groups = FAMILIES.map((x) => [x, list.filter((p) => p.family === x)] as const).filter((g) => g[1].length), 
    /** The last choice wins: an older filter that would leave nothing to see is let go. */
    up = (x: Partial<typeof f>) => {
      const n = { ...f, ...x }, some = (q: typeof n) => shown.some((p) => (!q.pack || p.pack === q.pack) && (!q.family || p.family === q.family) && (!q.fav || p.favorite) && (!q.smart || ((!q.half || (q.half === 'half') === isHalf(p.name)) && (!q.series || series(p.name) === q.series))));
      if ((x.pack || x.family) && !some(n)) for (const y of [{ series: '' }, { half: '' as const }, { fav: false }, x.pack ? { family: '' } : { pack: '' }]) { if (some(n)) break; Object.assign(n, y); }
      set({ presetFilter: n });
    }, cur = applied && presets.find((p) => p.id === applied.id);
  return { presets, f, scan, photo, applied, cols, closed, base, packs, fams, names, list, groups, up, cur };
};
const packOptions = (packs: [string, number][]) => [['', `All packs · ${packs.length}`], ...packs.map(([x, n]) => [x, `${x} · ${n}`] as const)] as const;
/** Families with something in them, in a fixed order. */
const Families = ({ f, fams, favs, up }: { f: Filter; fams: (readonly [string, number])[]; favs: number; up: (x: Partial<Filter>) => void }) => <div className="chips fams" role="group" aria-label="Family"><button className={!f.fav && !f.family ? 'on' : ''} aria-pressed={!f.fav && !f.family} onClick={() => up({ fav: false, family: '', series: '' })}>All<em>{fams.reduce((n, x) => n + x[1], 0)}</em></button><button className={f.fav ? 'on' : ''} aria-pressed={f.fav} onClick={() => up({ fav: !f.fav, family: '', series: '' })}>Favorites<em>{favs}</em></button>{fams.map(([x, n]) => <button key={x} className={!f.fav && f.family === x ? 'on' : ''} aria-pressed={!f.fav && f.family === x} onClick={() => up({ fav: false, family: f.family === x ? '' : x, series: '' })}>{familyName(x)}<em>{n}</em></button>)}</div>;
/** One pack after another, to decide which ones stay. */
const PackPick = ({ f, packs, up }: { f: Filter; packs: [string, number][]; up: (x: Partial<Filter>) => void }) => {
  const i = packs.findIndex((x) => x[0] === f.pack), go = (d: number) => up({ pack: packs[(Math.max(i, d < 0 ? 0 : -1) + d + packs.length) % packs.length]?.[0] ?? '', family: '', series: '', fav: false });
  return <div className="ppack"><IconButton n="chevron" label="Previous pack" onClick={() => go(-1)} /><Select label="Pack" value={i < 0 ? '' : f.pack} options={packOptions(packs)} onChange={(pack) => up({ pack, series: '' })} /><IconButton n="chevron" label="Next pack" onClick={() => go(1)} />{f.pack && f.pack !== 'My presets' && !__WEB__ && <button className="txt" title="Take this pack off the list. Nothing is deleted." onClick={() => { const next = packs[i + 1]?.[0] ?? ''; removePack(f.pack, () => set((s) => ({ presetFilter: { ...s.presetFilter, pack: next, family: '', series: '' } }))); }}>Remove pack</button>}</div>;
};
const Nothing = ({ f, any }: { f: Filter; any: boolean }) => <div className="none2"><p>{!any ? 'No presets yet.' : f.fav && !f.text ? 'No favorites here yet. Point at a preset and press S, or click its star.' : 'No preset matches these filters.'}</p>{any ? <button className="btn" onClick={() => set({ presetFilter: { ...f, text: '', family: '', pack: '', fav: false, half: '', series: '', collection: null } })}>Show all</button> : !__WEB__ && <button className="btn pri" onClick={openPacks}>Bring your presets…</button>}</div>;
/** Long lists are drawn as they are scrolled to. */
const Cards = ({ list, ...o }: { list: PresetInfo[]; photo: Photo | null; base: Params; id?: string; edge?: number }) => {
  const [n, setN] = useState(60), end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (n >= list.length || !end.current) return; const w = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setN((v) => v + 60); }, { rootMargin: '600px' }); w.observe(end.current); return () => w.disconnect(); }, [n, list.length]);
  return <><div className="cards">{list.slice(0, n).map((p) => <Card key={p.id} p={p} photo={o.photo} base={o.base} on={o.id === p.id} edge={o.edge} />)}</div>{n < list.length && <div ref={end} style={{ height: 1 }} />}</>;
};
const openPacks = () => set({ dialog: { kind: 'packs' } });
/** Series and strength, told from the names: "K1 - JPEG - 1/2" is the half of K1. */
const Smart = ({ f, names, up }: { f: Filter; names: string[]; up: (x: Partial<Filter>) => void }) => <div className="smart"><button className={`txt${f.smart ? ' on' : ''}`} aria-pressed={f.smart} title="Split presets into series, and full from half strength" onClick={() => { const v = { smart: !f.smart, half: f.half }; up({ ...v, series: '' }); void platform.api.setPref('presetView', v); }}><Icon n="folder" size={12} />Smart Subfolders</button>{f.smart && <><Seg label="Strength" value={f.half || 'all'} options={[['all', 'All'], ['full', 'Full'], ['half', '1/2']]} onChange={(v) => { const half = v === 'all' ? '' : v as 'full'; up({ half }); void platform.api.setPref('presetView', { smart: true, half }); }} /><Select label="Series" value={names.includes(f.series) ? f.series : ''} options={[['', 'All series'], ...names.map((x) => [x, x] as const)]} onChange={(v) => up({ series: v })} /></>}</div>;
type Filter = ReturnType<typeof get>['presetFilter'];
const PresetOptions = ({ f, up }: { f: Filter; up: (x: Partial<Filter>) => void }) => <IconButton n="more" label="Preset options" onClick={(e) => menu(e, [{ label: 'Preset packs…', disabled: __WEB__, run: openPacks }, { label: 'Import presets…', run: () => void attempt(platform.api.importPresets('files').then((n) => n && toast(`${n} file${n > 1 ? 's' : ''} imported`))) }, { label: 'Add preset folder…', disabled: __WEB__, run: () => void attempt(platform.api.importPresets('folder').then((n) => n && toast(`${n} presets added`))) }, { label: 'Save current edit as preset…', run: () => set({ dialog: { kind: 'savePreset' } }) }, { label: '', sep: true }, { label: 'Compatibility inventory…', run: () => set({ dialog: { kind: 'inventory' } }) }, { label: f.variants ? 'Hide duplicates and incompatible files' : 'Show duplicates and incompatible files', run: () => up({ variants: !f.variants }) }, { label: 'Rescan folders', disabled: __WEB__, run: () => void attempt(platform.api.rescanPresets()) }])} />;
const bySeries = (l: PresetInfo[]): [string, PresetInfo[]][] => { const m = new Map<string, PresetInfo[]>(); for (const p of l) { const k = series(p.name); const a = m.get(k); if (a) a.push(p); else m.set(k, [p]); } return [...m]; };
const Series = ({ id, name, first, count, children }: { id: string; name: string; first: PresetInfo; count: number; children: React.ReactNode }) => { const closed = useStore((s) => !!s.closed[id]); return <div className={`ser${closed ? ' closed' : ''}`} style={lookVars(first.name.replace(/\s*-?\s*1\/2$/, ''), first.family)}><button aria-expanded={!closed} onClick={() => { const c = { ...get().closed, [id]: !closed }; set({ closed: c }); void platform.api.setPref('closed', c); }}><i className="chev"><Icon n="chevron" size={9} /></i><b>{name}</b><em className="cnt">{count}</em></button>{!closed && children}</div>; };
const Presets = () => {
  const { presets, f, scan, photo, applied, cols, closed, base, packs, fams, names, list, groups, up, cur } = usePresetList(), favs = presets.filter((p) => p.favorite && !p.duplicateOf).length;
  return <><div className="pf"><div className="search"><Icon n="search" size={12} /><input placeholder={`Search ${list.length} presets`} aria-label="Search presets" value={f.text} onChange={(e) => up({ text: e.target.value })} /><PresetOptions f={f} up={up} /></div>
    <PackPick f={f} packs={packs} up={up} /><Families f={f} fams={fams} favs={favs} up={up} />
    <Smart f={f} names={names} up={up} />
    {cur && <div className="amt"><RawSlider label={cur.name} value={Math.round(applied!.amount)} min={0} max={150} def={100} onLive={setPresetAmount} onCommit={commit} /></div>}</div>
    <div className="scroll pl">{cols.some((c) => c.kind === 'preset') && <Section id="pcol" title="Collections"><Collections kind="preset" /></Section>}
      {scan && <p className="note mono">Reading presets {scan.done} / {scan.total}</p>}{!list.length && !scan && <Nothing f={f} any={presets.length > 0} />}
      {groups.map(([g, ps]) => <Section key={g} id={`fam-${g}`} title={familyName(g)} right={<em className="cnt mono">{ps.length}</em>}>{!closed[`fam-${g}`] && (f.smart ? bySeries(ps).map(([n, l]) => <Series key={n} id={`fam-${g}-${n}`} name={n} first={l[0]} count={l.length}><Cards list={l} photo={photo} base={base} id={applied?.id} /></Series>) : <Cards key={`${f.pack}${f.text}`} list={ps} photo={photo} base={base} id={applied?.id} />)}</Section>)}</div></>;
};
/** Presets along the bottom, every one drawn on the active photograph. */
export const PresetStrip = () => {
  const { presets, f, photo, applied, base, packs, fams, names, groups, list, up, cur } = usePresetList(), [ref, size] = useSize<HTMLDivElement>(), H = useStore(stripHeight), h = H - 100, favs = presets.filter((p) => p.favorite && !p.duplicateOf).length;
  const [cw, ch] = photo ? cropSize(photo.w || 3, photo.h || 2, base.crop) : [3, 2], w = Math.round(h * Math.min(1.8, Math.max(0.6, cw / ch))), step = w + 12, all = useMemo(() => groups.flatMap((g) => g[1]), [list]), v = useScroll(step, all.length, size.w, true), id = applied?.id, edge = Math.min(512, Math.ceil((Math.max(w, h) * Math.min(2, devicePixelRatio)) / 64) * 64);
  useEffect(() => { const el = ref.current, i = id ? all.findIndex((p) => p.id === id) : -1; if (el && i >= 0 && (i * step < el.scrollLeft || (i + 1) * step > el.scrollLeft + size.w)) el.scrollLeft = i * step - size.w / 2 + step / 2; }, [id, size.w, step]);
  useEffect(() => { if (ref.current) ref.current.scrollLeft = 0; }, [f.pack, f.family, f.fav, f.text]);
  return <div className="strip" style={{ height: H }}><div className="stripbar"><div className="search"><Icon n="search" size={12} /><input placeholder={`Search ${list.length} presets`} aria-label="Search presets" value={f.text} onChange={(e) => up({ text: e.target.value })} /></div><PackPick f={f} packs={packs} up={up} />{cur && <div className="amt"><RawSlider label={cur.name} value={Math.round(applied!.amount)} min={0} max={150} def={100} onLive={setPresetAmount} onCommit={commit} /></div>}<span className="grow" /><Smart f={f} names={names} up={up} /><PresetOptions f={f} up={up} /></div><Families f={f} fams={fams} favs={favs} up={up} />
    <div className="film scroll" ref={ref} onScroll={v.onScroll} onWheel={(e) => { if (!e.shiftKey) e.currentTarget.scrollLeft += e.deltaY; }}>{!list.length && <Nothing f={f} any={presets.length > 0} />}<div style={{ width: all.length * step + 12, height: '100%', position: 'relative' }}>{all.slice(v.first, v.last).map((p, k) => <div key={p.id} className="slot" style={{ transform: `translateX(${12 + (v.first + k) * step}px)`, width: w, height: h + 7 }}><Card p={p} photo={photo} base={base} on={id === p.id} short={w < 130} edge={edge} /></div>)}</div></div></div>;
};
/** iPad: one family on screen at a time, so only its previews and tables travel. */
export const PadPresets = () => {
  const { presets, f, photo, applied, packs, fams, base, list, cur } = usePresetList(), go = (x: Partial<Filter>) => { const n = { ...f, ...x }; set({ presetFilter: n }); void platform.api.setPref('padPresets', { family: n.family, pack: n.pack, fav: n.fav, smart: n.smart, half: n.half }); };
  const favs = presets.filter((p) => p.favorite).length;
  useEffect(() => { if (fams.length && !f.fav && !fams.some((x) => x[0] === f.family)) set({ presetFilter: { ...f, family: fams[0][0] } }); if (f.pack && presets.length && !packs.some((x) => x[0] === f.pack)) set({ presetFilter: { ...f, pack: '' } }); }, [fams, f]);
  return <><div className="ppick"><Select label="Pack" value={f.pack} options={packOptions(packs)} onChange={(pack) => go({ pack })} /><Select label="Strength" value={f.smart ? f.half : ''} options={[['', 'Full and half'], ['full', 'Full strength'], ['half', 'Half strength']]} onChange={(v) => go({ half: v as 'full', smart: !!v, series: '' })} /></div>
    <div className="chips" role="group" aria-label="Family">{favs > 0 && <button className={f.fav ? 'on' : ''} aria-pressed={f.fav} onClick={() => go({ fav: true, family: '' })}>Favorites<em>{favs}</em></button>}{fams.map(([x, n]) => <button key={x} className={!f.fav && f.family === x ? 'on' : ''} aria-pressed={!f.fav && f.family === x} onClick={() => go({ fav: false, family: x })}>{familyName(x)}<em>{n}</em></button>)}</div>
    <div className="pscroll" key={`${f.family}${f.pack}${f.fav}`}>{(f.family || f.fav) && <Cards list={list} photo={photo} base={base} id={applied?.id} edge={384} />}{!list.length && <p className="note" style={{ padding: 14 }}>{presets.length ? 'Nothing here with these filters.' : 'Load presets in LUMA on the computer.'}</p>}</div>
    {cur && <div className="pamt"><RawSlider label={cur.name} value={Math.round(applied!.amount)} min={0} max={150} def={100} onLive={setPresetAmount} onCommit={commit} /></div>}</>;
};
const History = () => {
  const s = useStore((x) => x); useEffect(() => { if (s.active !== null) void loadHistory(s.active); }, [s.active]);
  if (s.active === null) return null; const list = s.historyFor === s.active ? s.history : [];
  return <div className="scroll panel hist">{!list.length && <p className="note">Adjustments to this photograph are listed here.</p>}<ul className="tree">{list.map((h, i) => <li key={h.seq}><button className={i === 0 ? 'on' : ''} onClick={() => { finishTool(); adjust(`Restore: ${h.label.replace(/^Restore: /, '')}`, () => ({ ...editOf(null), ...h.params }), [s.active!]); }}><span>{h.label}</span><em>{new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</em></button></li>)}</ul></div>;
};
export const LeftPanel = () => {
  const tab = useStore((s) => s.leftTab), swap = useStore(swapped);
  return <><Seg label="Left panel" value={tab} options={[['library', 'Library'], ['presets', swap ? 'Photographs' : 'Presets'], ['history', 'History']]} onChange={(leftTab) => set({ leftTab })} />{tab === 'library' ? <div className="scroll panel"><Section id="folders" title="Folders" right={<button className="txt" onClick={() => void openFolder()}>Open…</button>}><Folders /></Section><Section id="cols" title="Collections"><Collections kind="photo" /></Section></div> : tab === 'presets' ? swap ? <Roll /> : <Presets /> : <History />}</>;
};
