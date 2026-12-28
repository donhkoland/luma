// Minimal driver for the real application window over the DevTools protocol. No extra dependencies.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A port nobody uses: two test runs at once must never drive each other's window. */
const freePort = () => new Promise((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
export const launch = async ({ data, folder, args = [], port, exe, size = [1600, 980], env = {}, plain = false }) => {
  port ??= await freePort(); mkdirSync(data, { recursive: true });
  const bin = exe ?? createRequire(import.meta.url)('electron'), child = spawn(bin, [...(exe ? [] : [root]), ...(folder ? [folder] : []), `--remote-debugging-port=${port}`, ...args], { env: { ...process.env, LUMA_DATA_DIR: data, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
  let target; for (let i = 0; i < 100 && !target; i++) { await sleep(150); target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.startsWith('luma:'))).catch(() => null); }
  if (!target) { child.kill(); throw new Error(`LUMA did not open\n${log}`); }
  const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0; const wait = new Map(), errors = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { const w = wait.get(d.id); wait.delete(d.id); d.error ? w[1](new Error(d.error.message)) : w[0](d.result); } else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); else if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) errors.push(d.params.args.map((a) => a.value ?? a.description).join(' ')); };
  let closed = false; ws.onclose = () => { closed = true; wait.forEach((w) => w[1](new Error('LUMA closed'))); wait.clear(); };
  const send = (method, params = {}) => new Promise((ok, no) => { if (closed) return no(new Error('LUMA closed')); const id = ++n; wait.set(id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable'); await send('Page.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true }); /* keys arrive even when another test window takes the focus */ await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: false });
  const run = async (f, ...a) => { const r = await send('Runtime.evaluate', { expression: typeof f === 'string' ? f : `(${f})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const until = async (f, ms = 15000, what = String(f)) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await run(f).catch(() => false); if (v) return v; await sleep(60); } throw new Error(`Timed out: ${what}`); };
  const mod = { Ctrl: 2, Shift: 8, Alt: 1 }, codes = { Escape: 27, Space: 32, Enter: 13, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, '\\': 220, '-': 189, '=': 187 };
  const key = async (k) => { const p = k.split('+'), name = p.pop(), m = p.reduce((a, x) => a | mod[x], 0), letter = /^[A-Z]$/.test(name), text = name === 'Space' ? ' ' : letter ? (m & 8 ? name : name.toLowerCase()) : name, e = { modifiers: m, key: text, code: letter ? `Key${name}` : /^\d$/.test(name) ? `Digit${name}` : name, windowsVirtualKeyCode: codes[name] ?? name.charCodeAt(0) }; await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...e }); await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }); await sleep(40); };
  const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !o.held ? 'none' : 'left', buttons: type === 'mouseReleased' || (type === 'mouseMoved' && !o.held) ? 0 : 1, clickCount: 1, ...o, held: undefined });
  const click = async (x, y, o) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, o); await mouse('mouseReleased', x, y, o); await sleep(40); };
  const drag = async (x, y, X, Y, steps = 8) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); for (let i = 1; i <= steps; i++) await mouse('mouseMoved', x + ((X - x) * i) / steps, y + ((Y - y) * i) / steps, { held: true }); await mouse('mouseReleased', X, Y); await sleep(40); };
  /** Centre of the first element matching a selector, optionally by exact text or label. */
  const at = async (sel, text) => { const r = await run((s, t) => { const e = [...document.querySelectorAll(s)].find((x) => !t || x.textContent.trim() === t || x.getAttribute('aria-label') === t); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, l: b.x, t: b.y, w: b.width, h: b.height }; }, sel, text); if (!r) throw new Error(`Not found: ${sel} ${text ?? ''}`); return r; };
  const press = async (sel, text, o) => { const p = await at(sel, text); await click(p.x, p.y, o); };
  const shot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); mkdirSync(resolve(file, '..'), { recursive: true }); writeFileSync(file, Buffer.from(r.data, 'base64')); return file; };
  const state = (f, ...a) => run(`((f,...a)=>f(window.__luma.get(),...a))(${f},...${JSON.stringify(a)})`);
  const close = async () => { if (child.exitCode !== null) return; const done = new Promise((r) => child.once('exit', r)); await send('Page.close').catch(() => {}); await Promise.race([done, sleep(8000)]); if (child.exitCode === null) child.kill(); ws.close(); };
  if (!plain) { await until(`!!window.__luma&&!!document.querySelector('.app')&&!!window.__luma.get().info`); await run(`(()=>{const s=window.__luma.get();window.__luma.set({mode:'grid',leftTab:'library',panels:{...s.panels,swap:false}})})()`); }
  return { child, send, run, until, key, mouse, click, drag, at, press, shot, state, close, errors, log: () => log, join };
};
