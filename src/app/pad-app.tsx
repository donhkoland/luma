/** LUMA Remote, on a tablet or phone: photographs, crop, basic adjustments and presets, one family at a time. */
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';
import './pad.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { lookVars } from '../presets/hue.ts';
import type { OpenResult } from '../shared/types.ts';
import { activePhoto, commit, deselect, finishTool, markOrigins, mergeEdits, paste, quickCopy, redo, refreshPhotos, reset, select, selectAll, selected, setMeta, setMode, step, undo } from './actions.ts';
import { Filmstrip, Grid } from './Browser.tsx';
import { PadAdjust, PadCrop } from './Develop.tsx';
import { Dialogs, Frame } from './Dialogs.tsx';
import { PadPresets } from './Left.tsx';
import { openTake } from './platform-away.ts';
import { AWAY, awayLink, listen, pair, unsent, useLink } from './platform-pad.ts';
import { initPlatform, platform } from './platform.ts';
import { initEngines } from './render.ts';
import { attempt, get, set, toast, useStore } from './store.ts';
import { Icon, IconButton, Seg } from './ui.tsx';
import { MainView } from './Viewer.tsx';

type Tab = 'presets' | 'adjust' | 'crop';
const Pairing = () => {
  const [code, setCode] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false), once = useRef(false);
  const go = async (c: string) => { setBusy(true); setErr(''); try { await pair(c); location.replace('/'); } catch (e) { setErr((e as Error).message); setCode(''); setBusy(false); } };
  useEffect(() => { const c = /^#(\d{6})$/.exec(location.hash)?.[1]; if (once.current || !c) return; once.current = true; history.replaceState(null, '', '/'); setCode(c); void go(c); }, []);
  return <form className="empty pairing" onSubmit={(e: FormEvent) => { e.preventDefault(); if (code.length === 6) void go(code); }}><h1>LUMA</h1><p>On the computer, press the LUMA Remote button and type the code it shows.</p><input aria-label="Pairing code" inputMode="numeric" autoComplete="off" maxLength={6} placeholder="000000" value={code} disabled={busy} onChange={(e) => { const c = e.target.value.replace(/\D/g, ''); setCode(c); if (c.length === 6) void go(c); }} />{err && <p className="err" role="alert">{err}</p>}<button className="btn pri" disabled={busy || code.length < 6}>{busy ? 'Connecting…' : 'Connect'}</button></form>;
};
const askExport = () => { commit(); const n = selected().filter((i) => get().photos.get(i)?.status === 'ok').length; if (!n) return toast('Select at least one photograph', true); set({ dialog: { kind: 'padExport', data: n } }); };
const ExportDialog = ({ n }: { n: number }) => <Frame title="Export" action={`Send ${n} to the computer`} onSubmit={() => { set({ dialog: null }); void attempt(platform.api.startExport(selected().filter((i) => get().photos.get(i)?.status === 'ok'), get().exportSettings, '').then(() => toast(AWAY ? 'It will wait on the computer' : 'Waiting to be confirmed on the computer'))); }}><p>{n === 1 ? 'This photograph joins' : `These ${n} photographs join`} the export list on the computer. {n === 1 ? 'It is' : 'They are'} exported at full quality once someone confirms it there.</p></Frame>;
/** Photographs to work with away from home: one file from the computer, then the page that opens it. */
const Take = () => {
  const s = useStore((x) => x), some = s.multi && s.selection.size > 0 && s.selection.size < s.photos.size, [only, setOnly] = useState(some), [link, setLink] = useState<string | null | undefined>(undefined), n = only ? s.selection.size : s.photos.size;
  useEffect(() => { void awayLink().then(setLink, () => setLink(null)); }, []);
  return <Frame title="Take away"><p>Work on these photographs anywhere, even with the computer off.</p>{some && <Seg label="Photographs" value={only ? 'some' : 'all'} options={[['some', `${s.selection.size} selected`], ['all', `All ${s.photos.size}`]]} onChange={(v) => setOnly(v === 'some')} />}
    <h4>1. Download the photographs</h4><p>Reduced copies with your presets, about {Math.max(1, Math.round(n * 1.3))} MB plus the looks. On an iPad or iPhone, open Settings › Apps › Safari › Downloads and choose <b>On My iPad</b> or <b>On My iPhone</b>, so the file is not uploaded to iCloud.</p><a className="btn pri" href={`/take${only ? `?ids=${[...s.selection].slice(0, 1500).join(',')}` : ''}`} download>Download {n} photograph{n === 1 ? '' : 's'}</a>
    <h4>2. Keep the page that opens them</h4>{link ? <><p>Open it once and add it to your bookmarks. Outside, open it and choose the file.</p><a className="btn" href={link} target="_blank" rel="noreferrer">Open the page</a></> : <p>{link === undefined ? 'Checking…' : 'It is not set up yet. In LUMA on the computer press the LUMA Remote button and follow Away from home.'}</p>}</Frame>;
};
const PickFile = () => {
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), go = async (f?: File) => { if (!f) return; setBusy(true); setErr(''); try { await openTake(f); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return <div className="empty pairing"><h1>LUMA</h1><p>Choose the file you downloaded at home. It stays on this device.</p>{err && <p className="err" role="alert">{err}</p>}<label className="btn pri pick">{busy ? 'Opening…' : 'Choose file'}<input type="file" disabled={busy} onChange={(e) => { void go(e.target.files?.[0]); e.target.value = ''; }} /></label></div>;
};
const Status = () => { const l = useLink(); if (l.state === 'away') return <span className={`link ${l.unsent || l.note ? 'off' : 'on'}`} title={l.note}>{l.unsent ? `${l.unsent} to send` : 'Away · all sent'}{l.note ? ` · ${l.note}` : ''}</span>; return <span className={`link ${l.state}`}>{l.state === 'on' ? (l.waiting ? `${l.waiting} waiting on the computer` : 'Connected') : l.state === 'connecting' ? 'Connecting…' : l.unsent ? `Computer not reachable · ${l.unsent} kept here` : 'Computer not reachable'}</span>; };
const Top = () => {
  const s = useStore((x) => x), dev = s.mode === 'develop', p = activePhoto(s), from = s.active !== null ? s.edits.get(s.active)?.from : null;
  return <header className="ptop">{dev ? <button className="btn" onClick={() => { finishTool(); setMode('grid'); }}><Icon n="grid" size={14} />Photos</button> : <b className="mark">LUMA</b>}<span className="pname">{dev ? <>{p?.name}{from && <span className="nm" style={lookVars(from.name, from.family)}>{from.name}</span>}</> : s.root}</span><Status /><span className="grow" />
    {dev && p && <span className="tools stars">{[1, 2, 3, 4, 5].map((r) => <button key={r} className={`ib star${p.rating >= r ? ' on' : ''}`} aria-label={`${r} stars`} onClick={() => setMeta({ rating: p.rating === r ? 0 : r }, p.rating === r ? 'Rating removed' : `Rating ${r}`, [p.id])}><Icon n="star" fill={p.rating >= r} /></button>)}</span>}
    <IconButton n="undo" label="Undo" disabled={!s.undo.length} onClick={undo} /><IconButton n="redo" label="Redo" disabled={!s.redo.length} onClick={redo} />
    {dev ? <button className="btn pri" onClick={askExport}>Export…</button> : <>{!AWAY && <button className="btn" disabled={!s.order.length} onClick={() => set({ dialog: { kind: 'padTake' } })}>Take away…</button>}<button className={`btn${s.multi ? ' live' : ''}`} aria-pressed={s.multi} disabled={!s.order.length} onClick={() => { if (s.multi) deselect(); set({ multi: !s.multi }); }}>{s.multi ? 'Done' : 'Select'}</button></>}</header>;
};
const Batch = () => { const s = useStore((x) => x), n = s.selection.size; return <div className="pbatch"><b>{n} selected</b><button className="btn" onClick={selectAll}>Select all</button><span className="grow" /><button className="btn" disabled={n !== 1} onClick={() => quickCopy()}>Copy</button><button className="btn" disabled={!s.clipboard} onClick={paste}>Paste{n > 1 ? ` · ${n}` : ''}</button><button className="btn" onClick={() => reset('selected')}>Reset</button><button className="btn pri" disabled={!n} onClick={askExport}>Export…</button></div>; };
const Develop = () => {
  const s = useStore((x) => x), [tab, setTab] = useState<Tab>('presets'), go = (t: Tab) => { finishTool(); set({ before: 'off', tool: t === 'crop' ? 'crop' : null }); setTab(t); };
  useEffect(() => { if (tab === 'crop' && !get().tool) set({ tool: 'crop' }); }, [s.active]);
  return <div className="pdev"><main><div className="stage"><MainView />{s.tool !== 'crop' && <button className={`btn hold${s.before === 'full' ? ' live' : ''}`} aria-label="Hold to see before" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); set({ before: 'full' }); }} onPointerUp={() => set({ before: 'off' })} onPointerCancel={() => set({ before: 'off' })}>Before</button>}</div><Filmstrip /></main>
    <aside><Seg label="Tools" value={tab} options={[['presets', 'Presets'], ['adjust', 'Adjust'], ['crop', 'Crop']]} onChange={go} />{tab === 'presets' ? <PadPresets /> : tab === 'adjust' ? <PadAdjust /> : <PadCrop done={() => go('adjust')} />}</aside></div>;
};
const App = () => {
  const s = useStore((x) => x), l = useLink(), dev = s.mode === 'develop' && s.active !== null;
  if (l.state === 'pair') return <Pairing />; if (l.state === 'file') return <PickFile />;
  return <div className="app pad" onContextMenuCapture={(e) => { e.preventDefault(); e.stopPropagation(); }}><Top />{dev ? <Develop /> : <><div className="stage">{s.photos.size ? <Grid /> : <div className="empty"><p>{l.state === 'on' ? 'Open a folder in LUMA on the computer. Its photographs appear here.' : l.state === 'connecting' ? 'Connecting…' : 'The computer is not reachable. LUMA must be open there, and both must be on the same Wi-Fi.'}</p></div>}</div>{s.multi && <Batch />}</>}
    {s.dialog?.kind === 'padExport' ? <ExportDialog n={s.dialog.data} /> : s.dialog?.kind === 'padTake' ? <Take /> : <Dialogs />}{s.toast && <div className={`toast${s.toast.error ? ' error' : ''}`} role="status">{s.toast.text}</div>}</div>;
};

let home = '';
const opened = (r: OpenResult) => {
  const s = get(), photos = new Map(r.photos.map((p) => [p.id, p])), edits = new Map(Object.entries(r.edits).map(([k, v]) => [+k, v])), kept = s.active !== null && photos.has(s.active), other = !!home && home !== r.root; home = r.root;
  if (kept || !s.photos.size) { commit(); for (const [id, p] of get().edits) if (unsent(id) && photos.has(id)) edits.set(id, p); refreshPhotos({ root: r.root, photos, edits, ...(s.photos.size ? {} : { mode: 'grid' }) }); }
  else refreshPhotos({ root: r.root, photos, edits, mode: 'grid', multi: false, tool: null, before: 'off', active: null, selection: new Set(), undo: [], redo: [], applied: new Map(), view: { fit: true, scale: 1, cx: 0.5, cy: 0.5 } });
  if (other) toast(`${r.root} is open on the computer`); markOrigins();
};
const start = async () => {
  await initPlatform(); initEngines(); const pr = await platform.api.getPrefs() as any;
  set({ mode: 'grid', thumb: Math.min(innerWidth, innerHeight) < 600 ? 150 : 190, panels: { ...get().panels, left: false, right: false, filmH: 78 }, closed: pr.closed ?? { effects: true }, ...(pr.copyGroups ? { copyGroups: pr.copyGroups } : {}), presetFilter: { ...get().presetFilter, family: 'Film', ...pr.padPresets } });
  addEventListener('blur', commit); addEventListener('pagehide', commit); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') commit(); }); document.addEventListener('gesturestart', (e) => e.preventDefault());
  window.addEventListener('keydown', (e: KeyboardEvent) => { if (/^(INPUT|SELECT)$/.test((e.target as Element).tagName)) return; if (e.key === 'Escape') { if (get().dialog) set({ dialog: null }); } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') step(e.key === 'ArrowRight' ? 1 : -1); else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); } });
  createRoot(document.getElementById('root')!).render(<App />);
  listen({
    open: opened, edits: (e) => mergeEdits(e, 'Change on the computer', unsent), presets: () => void platform.api.presets().then((presets) => { set({ presets }); markOrigins(); }, () => {}),
    meta: (ids, m) => { const photos = new Map(get().photos); for (const i of ids) { const p = photos.get(i); if (p) photos.set(i, { ...p, ...m }); } set({ photos }); },
    job: (j) => { if (j.done) toast(j.bad ? `${j.ok} exported on the computer, ${j.bad} failed` : `${j.ok} photograph${j.ok === 1 ? '' : 's'} exported on the computer`, j.bad > 0); },
  });
};
start().catch((e) => { document.getElementById('root')!.textContent = `LUMA could not start: ${e.message}`; });
if (new URLSearchParams(location.search).has('test') || window.LUMA_AWAY?.test) window.__luma = { get, set, select };
