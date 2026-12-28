import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as PE, type ReactNode } from 'react';
import { change, commit } from './actions.ts';
import { get, set, useStore } from './store.ts';
import { platform } from './platform.ts';

const PATHS: Record<string, string> = {
  pad: 'M3.5 1.500h9v13h-9zM7 12.500h2',
  grid: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z', list: 'M2.5 4h11M2.5 8h11M2.5 12h11', loupe: 'M2.5 3.5h11v9h-11z', compare: 'M2.5 3.5h4.5v9H2.5zM9 3.5h4.5v9H9z',
  luma: 'M8 2.500a5.500 5.500 0 1 0 0 11zM8 2.500a5.500 5.500 0 0 1 0 11', pen: 'M3 13l.700-2.800L11 2.900l2.100 2.100-7.300 7.300zM9.500 4.400l2.100 2.100', eye: 'M1.500 8S4 3.800 8 3.800 14.500 8 14.500 8 12 12.200 8 12.200 1.500 8 1.500 8zM8 6.200a1.800 1.800 0 1 0 0 3.600 1.800 1.800 0 0 0 0-3.600z', eyeOff: 'M1.500 8S4 3.800 8 3.800 14.500 8 14.500 8 12 12.200 8 12.200 1.500 8 1.500 8zM3 13 13 3',
  chevron: 'M5.5 3.5 10 8l-4.5 4.5', left: 'M2.5 3h11v10h-11zM6 3v10', right: 'M2.5 3h11v10h-11zM10 3v10', film: 'M2.5 3h11v10h-11zM2.5 10h11', star: 'M8 2.2l1.75 3.7 4.05.5-3 2.8.8 4L8 11.2l-3.6 2 .8-4-3-2.8 4.05-.5z', flag: 'M4 14V2.5h8L10 5.5l2 3H4', reject: 'M4 4l8 8M12 4l-8 8',
  crop: 'M4.5 1.5v10h10M1.5 4.5h10v10', rotL: 'M3 6.5a5.2 5.2 0 1 1-.2 3M3 3v3.5h3.5', rotR: 'M13 6.5a5.2 5.2 0 1 0 .2 3M13 3v3.5H9.500', flipH: 'M8 2v12M6 4.500 2.500 11.500H6zM10 4.500l3.500 7H10z', flipV: 'M2 8h12M4.500 6 11.500 2.500V6zM4.500 10l7 3.500V10z', level: 'M2 11 14 5M2 13.500h12', picker: 'M13.500 2.500a1.700 1.700 0 0 0-2.400 0L9.500 4.100l2.400 2.400 1.600-1.600a1.700 1.700 0 0 0 0-2.400zM8.700 5 3 10.700V13h2.300L11 7.300', split: 'M2.500 3.500h11v9h-11zM8 2v12', close: 'M4 4l8 8M12 4l-8 8', more: 'M3.500 8h.01M8 8h.01M12.500 8h.01', plus: 'M8 3v10M3 8h10', search: 'M7 11.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9zM10.500 10.500l3 3', undo: 'M5.500 3 2.500 6l3 3M2.500 6h7a4 4 0 0 1 0 8H7', redo: 'M10.500 3l3 3-3 3M13.500 6h-7a4 4 0 0 0 0 8H9', filter: 'M2.500 4h11M4.500 8h7M6.500 12h3', check: 'M3 8.500 6.500 12 13 4.500', folder: 'M2 4.500h4l1.500 1.500H14v7H2z', gear: 'M3 5h6M12 5h1M3 11h1M7 11h6M10.500 3.500v3M5.500 9.500v3', full: 'M2.500 6V2.500H6M10 2.500h3.500V6M13.500 10v3.500H10M6 13.500H2.500V10',
};
export const Icon = ({ n, size = 16, fill }: { n: string; size?: number; fill?: boolean }) => <svg width={size} height={size} viewBox="0 0 16 16" fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={n === 'more' ? 2 : 1.1} strokeLinejoin="round" strokeLinecap="round" aria-hidden><path d={PATHS[n]} /></svg>;
export const IconButton = ({ n, label, on, disabled, onClick, fill }: { n: string; label: string; on?: boolean; disabled?: boolean; fill?: boolean; onClick: (e: React.MouseEvent) => void }) => <button className={`ib${on ? ' on' : ''}`} title={label} aria-label={label} aria-pressed={on} disabled={disabled} onClick={onClick}><Icon n={n} fill={fill} /></button>;

export const Section = ({ id, title, right, dirty, onReset, children }: { id: string; title: string; right?: ReactNode; dirty?: boolean; onReset?: () => void; children: ReactNode }) => {
  const closed = useStore((s) => !!s.closed[id]);
  const toggle = () => { const c = { ...get().closed, [id]: !closed }; set({ closed: c }); void platform.api.setPref('closed', c); };
  return <section className={`sec${closed ? ' closed' : ''}`}>
    <header><button className="sech" aria-expanded={!closed} onClick={toggle}><i className="chev"><Icon n="chevron" size={10} /></i>{title}</button>{dirty && onReset ? <button className="dot" title={`Reset ${title}`} aria-label={`Reset ${title}`} onClick={onReset} /> : null}{!closed && right}</header>
    {!closed && <div className="secb">{children}</div>}
  </section>;
};

/** Precision slider: drag anywhere, Shift for fine steps, double-click to reset, type a value, arrows when focused. */
export const RawSlider = ({ label, value, min, max, step = 1, def = 0, digits = 0, track, onLive, onCommit, disabled }: { label: string; value: number; min: number; max: number; step?: number; def?: number; digits?: number; track?: string; disabled?: boolean; onLive: (v: number) => void; onCommit: () => void }) => {
  const [text, setText] = useState<string | null>(null), drag = useRef<{ x: number; v: number; w: number } | null>(null), el = useRef<HTMLDivElement>(null);
  const q = (v: number) => +Math.min(max, Math.max(min, Math.round(v / step) * step)).toFixed(4), pct = (v: number) => ((v - min) / (max - min)) * 100, zero = pct(Math.min(max, Math.max(min, def)));
  const down = (e: PE) => { if (e.button || disabled) return; const r = el.current!.getBoundingClientRect(); el.current!.setPointerCapture(e.pointerId); const near = Math.abs(e.clientX - r.left - (pct(value) / 100) * r.width) < 9 || e.pointerType !== 'mouse'; const v = near ? value : min + ((e.clientX - r.left) / r.width) * (max - min); drag.current = { x: e.clientX, v, w: r.width }; if (!near) onLive(q(v)); };
  const move = (e: PE) => { const d = drag.current; if (!d) return; d.v += ((e.clientX - d.x) / d.w) * (max - min) * (e.shiftKey ? 0.15 : 1); d.x = e.clientX; onLive(q(d.v)); };
  const up = () => { if (drag.current) { drag.current = null; onCommit(); } };
  const nudge = (d: number) => { onLive(q(value + d * step)); onCommit(); };
  const shown = `${value > 0 && min < 0 ? '+' : ''}${value.toFixed(digits)}`;
  return <div className={`sl${value !== def ? ' set' : ''}${disabled ? ' off' : ''}`}>
    <label onDoubleClick={() => { onLive(def); onCommit(); }} title="Double-click to reset">{label}</label>
    <input className="val" inputMode={min < 0 ? 'text' : 'decimal'} aria-label={`${label} value`} disabled={disabled} value={text ?? shown} onFocus={(e) => { setText(String(+value.toFixed(digits))); requestAnimationFrame(() => e.target.select?.()); }} onChange={(e) => setText(e.target.value)}
      onBlur={() => { const n = Number((text ?? '').replace(',', '.')); if (text !== null && text.trim() && Number.isFinite(n) && q(n) !== value) { onLive(q(n)); onCommit(); } setText(null); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { setText(null); e.currentTarget.value = shown; requestAnimationFrame(() => (document.activeElement as HTMLElement)?.blur()); e.stopPropagation(); } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const v = q((Number(text) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)); setText(String(+v.toFixed(digits))); onLive(v); onCommit(); } }} />
    <div ref={el} className="track" role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={() => { onLive(def); onCommit(); }}
      onKeyDown={(e) => { const k = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[e.key]; if (k) { e.preventDefault(); e.stopPropagation(); nudge(k * (e.shiftKey ? 10 : 1)); } }}>
      <i className="rail" style={track ? { background: track, height: 2 } : undefined} />{!track && <i className="fill" style={{ left: `${Math.min(zero, pct(value))}%`, width: `${Math.abs(pct(value) - zero)}%` }} />}<i className="tick" style={{ left: `${pct(value)}%` }} />
    </div>
  </div>;
};
export const Slider = (p: { label: string; value: number; min: number; max: number; step?: number; def?: number; digits?: number; track?: string; name?: string; to: (v: number) => Parameters<typeof change>[1] }) => <RawSlider {...p} onLive={(v) => change(p.name ?? p.label, p.to(v))} onCommit={commit} />;

export const Select = ({ value, options, onChange, label }: { value: string; options: readonly (readonly [string, string])[]; onChange: (v: string) => void; label: string }) => <span className="sel"><select aria-label={label} value={value} onChange={(e) => { onChange(e.target.value); e.target.blur(); }}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><Icon n="chevron" size={9} /></span>;
export const Seg = <T extends string>({ value, options, onChange, label }: { value: T; options: (readonly [T, string])[]; onChange: (v: T) => void; label: string }) => <div className="seg" role="group" aria-label={label}>{options.map(([v, l]) => <button key={v} className={v === value ? 'on' : ''} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}</div>;
export const Check = ({ on, label, onChange, note }: { on: boolean; label: string; note?: string; onChange: (v: boolean) => void }) => <label className="chk"><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /><i>{on && <Icon n="check" size={10} />}</i><span>{label}{note && <em>{note}</em>}</span></label>;

export interface MenuItem { label: string; run?: () => void; key?: string; disabled?: boolean; sep?: boolean; danger?: boolean }
let openMenu: ((m: { x: number; y: number; items: MenuItem[] } | null) => void) | null = null;
export const menu = (e: { clientX: number; clientY: number; preventDefault(): void }, items: MenuItem[]) => { e.preventDefault(); openMenu?.({ x: e.clientX, y: e.clientY, items }); };
export const closeMenu = (): boolean => { const had = !!document.querySelector('.menu'); openMenu?.(null); return had; };
export const MenuHost = () => {
  const [m, setM] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null), ref = useRef<HTMLDivElement>(null), [pos, setPos] = useState<CSSProperties>({});
  openMenu = setM;
  useLayoutEffect(() => { if (m && ref.current) { const r = ref.current.getBoundingClientRect(); setPos({ left: Math.max(4, Math.min(m.x, innerWidth - r.width - 6)), top: Math.max(4, Math.min(m.y, innerHeight - r.height - 6)) }); } }, [m]);
  useEffect(() => { if (!m) return; const off = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setM(null); }; addEventListener('pointerdown', off, true); addEventListener('blur', off); return () => { removeEventListener('pointerdown', off, true); removeEventListener('blur', off); }; }, [m]);
  return m && <div ref={ref} className="menu" role="menu" style={pos}>{m.items.map((i, k) => i.sep ? <hr key={k} /> : <button key={k} role="menuitem" disabled={i.disabled} className={i.danger ? 'danger' : ''} onClick={() => { setM(null); i.run?.(); }}><span>{i.label}</span>{i.key && <kbd>{i.key}</kbd>}</button>)}</div>;
};

/** Size of an element, live. */
export const useSize = <T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] => {
  const ref = useRef<T>(null), [s, setS] = useState({ w: 0, h: 0 }), seen = useRef<{ el: T; o: ResizeObserver } | null>(null);
  // Runs after every render: the element may appear later than the component (an empty folder being filled).
  useLayoutEffect(() => { const el = ref.current; if (seen.current?.el === el) return; seen.current?.o.disconnect(); seen.current = null; if (!el) return; const f = () => setS((o) => (o.w === el.clientWidth && o.h === el.clientHeight ? o : { w: el.clientWidth, h: el.clientHeight })), o = new ResizeObserver(f); f(); o.observe(el); seen.current = { el, o }; });
  useLayoutEffect(() => () => { seen.current?.o.disconnect(); seen.current = null; }, []);
  return [ref, s];
};
export const Resizer = ({ side, get: read, set: write, min, max }: { side: 'left' | 'right' | 'bottom'; get: () => number; set: (v: number, done: boolean) => void; min: number; max: number }) => {
  const d = useRef<{ p: number; v: number } | null>(null), at = (e: PE) => side === 'bottom' ? -e.clientY : side === 'left' ? e.clientX : -e.clientX;
  const v = (e: PE) => Math.min(max, Math.max(min, d.current!.v + at(e) - d.current!.p));
  return <div className={`rz ${side}`} role="separator" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); d.current = { p: at(e), v: read() }; }} onPointerMove={(e) => { if (d.current) write(v(e), false); }} onPointerUp={(e) => { if (d.current) { write(v(e), true); d.current = null; } }} />;
};
export const bytes = (n: number) => n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
export const LABELS = ['', '#b8443c', '#c9a13b', '#5d8f4e', '#4675a8', '#7d5fa3'], LABEL_NAMES = ['None', 'Red', 'Yellow', 'Green', 'Blue', 'Purple'];
