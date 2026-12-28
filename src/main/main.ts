import { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, powerSaveBlocker, protocol, session, shell } from 'electron';
import { existsSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeImage } from './decode.ts';
import { GpuExport } from './gpu-export.ts';
import { PadServer, padUi } from './pad.ts';
import { Service } from './service.ts';
import { API_METHODS, type Api, type Events } from '../shared/types.ts';

declare const __PROJECT_PRESETS__: string;
const here = dirname(fileURLToPath(import.meta.url)), ui = join(here, '..', 'app');
if (process.env.LUMA_DATA_DIR) app.setPath('userData', resolve(process.env.LUMA_DATA_DIR));
else app.setPath('userData', join(app.getPath('appData'), 'LUMA'));
app.commandLine.appendSwitch('force_high_performance_gpu');
protocol.registerSchemesAsPrivileged([{ scheme: 'luma', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const folderArg = (argv: string[]) => { const p = argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-') && a !== '.' && existsSync(a)); return p ? resolve(statSync(p).isDirectory() ? p : dirname(p)) : null; };
let win: BrowserWindow | null = null, service: Service, pad: PadServer | null = null, awake: number | null = null;
const gpu = new GpuExport(join(here, 'preload-export.cjs'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); const f = folderArg(argv); if (f) send('open:folder', { path: f }); } });
  void app.whenReady().then(start).catch((e) => { dialog.showErrorBox('LUMA could not start', String(e?.message ?? e)); app.exit(1); });
}
const send = <K extends keyof Events>(k: K, v: Events[K]) => { if (!k.startsWith('pad:')) pad?.event(k, v); if (win && !win.isDestroyed()) win.webContents.send(k, v); };

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' blob:; worker-src 'self' blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'";
/** [u32 length][json header][pad][samples] */
const pack = (head: object, data: Uint8Array | Uint16Array | Float32Array): Response => {
  let j = JSON.stringify({ ...head, type: data.constructor.name }); while ((4 + Buffer.byteLength(j)) % 8) j += ' ';
  const h = Buffer.from(j), n = Buffer.alloc(4); n.writeUInt32LE(h.length);
  const chunks = [n, h, new Uint8Array(data.buffer, data.byteOffset, data.byteLength)];
  return new Response(new ReadableStream({ pull(c) { const x = chunks.shift(); if (x) c.enqueue(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)); else c.close(); } }), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
};
const handle = async (req: Request): Promise<Response> => {
  const url = new URL(req.url), [, kind, id] = url.pathname.split('/').map(decodeURIComponent);
  try {
    if (kind === 'thumb' || kind === 'image') {
      const r = service.store.photo(Number(id));
      if (!r) return new Response(null, { status: 404 });
      if (kind === 'thumb') return new Response(new Uint8Array(await service.thumbs.get(r, false, req.signal)), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=31536000, immutable' } });
      const d = await decodeImage(r.path, Math.max(0, Math.min(16384, Number(url.searchParams.get('edge')) || 0)));
      return pack({ w: d.w, h: d.h, fullW: d.fullW, fullH: d.fullH, space: d.space }, d.data);
    }
    if (kind === 'lut') { const l = await service.library.lut(id); return l ? pack({ size: l.size, space: l.space }, l.data) : new Response(null, { status: 404 }); }
    const file = resolve(ui, `.${url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(ui + sep)) return new Response(null, { status: 403 });
    return new Response(new Uint8Array(await readFile(file)), { headers: { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP } });
  } catch (e) { return new Response((e as Error).message, { status: 500 }); }
};

async function start() {
  const presetDirs = [process.env.LUMA_ROOT && join(process.env.LUMA_ROOT, 'presets'), join(dirname(app.getPath('exe')), 'presets'), 'C:\\Luma\\presets', __PROJECT_PRESETS__].filter((p): p is string => !!p && existsSync(p)).slice(0, 1);
  service = new Service({ dataDir: app.getPath('userData'), presetDirs, exportWorker: new URL('./export-worker.mjs', import.meta.url), libraryWorker: new URL('./library-worker.mjs', import.meta.url), gpu: process.env.LUMA_EXPORT_CPU ? undefined : gpu.develop, emit: send });
  pad = new PadServer({ service, ui: padUi(here), emit: send, host: process.env.LUMA_PAD_HOST, anyScript: !!process.env.LUMA_DATA_DIR && !!process.env.LUMA_AWAY_TEST, awake: (on) => { if (on && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension'); else if (!on && awake !== null) { powerSaveBlocker.stop(awake); awake = null; } } });
  protocol.handle('luma', handle);
  // The interface reaches nothing outside: every request that is not served by the app itself is refused. The only way out is away.ts, once the person sets it up.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(luma|blob|data|devtools|chrome-extension):/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, p, cb) => cb(p === 'fullscreen' || p === 'clipboard-sanitized-write'));
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }] }, { role: 'windowMenu' }]) : null);

  const state = service.store.pref<{ x?: number; y?: number; width: number; height: number; max: boolean }>('window', { width: 1600, height: 980, max: true });
  win = new BrowserWindow({
    width: state.width, height: state.height, x: state.x, y: state.y, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#101010', title: 'LUMA', icon: join(ui, 'icon.png'),
    titleBarStyle: 'hidden', ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 14 } } : { titleBarOverlay: { color: '#101010', symbolColor: '#888888', height: 40 } }),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  if (state.max && !process.env.LUMA_DATA_DIR) win.maximize();
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && (i.key === 'F12' || (i.control && i.shift && i.key.toLowerCase() === 'i'))) { win?.webContents.toggleDevTools(); e.preventDefault(); } });
  win.on('close', (e) => {
    if (service.exporter.busy && !process.env.LUMA_DATA_DIR) {
      const r = dialog.showMessageBoxSync(win!, { type: 'question', message: 'An export is still running', detail: 'Photographs not exported yet will be skipped.', buttons: ['Keep exporting', 'Quit'], defaultId: 0, cancelId: 0 });
      if (r === 0) return e.preventDefault();
    }
    service.store.setPref('window', { ...win!.getNormalBounds(), max: win!.isMaximized() });
  });
  win.on('closed', () => { win = null; gpu.close(); });

  const pick = async (o: Electron.OpenDialogOptions) => { const r = await dialog.showOpenDialog(win!, o); return r.canceled ? [] : r.filePaths; }, db = service.store, ipad = pad;
  const api: Api = {
    info: async () => ({ version: app.getVersion(), platform: process.platform, dataDir: app.getPath('userData'), presetDirs: service.presetDirs(), web: false, ...(startFolder ? { open: startFolder } : {}) }),
    pickFolder: async () => (await pick({ title: 'Open a folder of photographs', properties: ['openDirectory'] }))[0] ?? null,
    openFolder: async (p) => { const r = service.open(String(p)); ipad.opened(); return r; }, cancelScan: async () => service.cancelScan(),
    setMeta: async (ids, m) => { db.setMeta(ids, m); ipad.meta(ids, m); }, saveEdits: async (items, label) => { await service.saveEdits(items, String(label)); ipad.edits(items); }, history: async (id) => db.history(id),
    presets: async () => service.library.all(),
    importPresets: async (kind) => {
      if (kind === 'folder') { const [d] = await pick({ title: 'Add a preset folder', properties: ['openDirectory'] }); if (!d) return 0; const n = service.library.all().length; service.addPresetDir(d); await service.library.scan(); return Math.max(0, service.library.all().length - n); }
      return service.library.import(await pick({ title: 'Import presets', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Presets and LUTs', extensions: ['xmp', 'lrtemplate', 'dcp', 'cube', '3dl', 'look', 'mga', 'acv', 'icc', 'icm', 'luma', 'dng', 'png'] }] }));
    },
    rescanPresets: () => service.library.scan(true), bringPacks: (on) => service.bringPacks(!!on), presetPacks: async () => ({ packs: service.library.packList(), brought: service.cleanDirs().length > 0 }), hidePack: async (n, on) => service.library.hide([String(n)], !!on), packs: (d) => service.packs(d === null ? null : String(d)), countPack: (p) => service.countPack(String(p)), loadPack: (p, on) => service.loadPack(String(p), !!on),
    choosePacks: async () => { const [d] = await pick({ title: 'Folder with your preset packs', properties: ['openDirectory'] }); if (d) service.setPackBase(d); return service.packs(null); }, updatePreset: async (id, m) => service.library.update(id, m), savePreset: (n, f, p) => service.library.save(String(n), String(f), p), deletePreset: (id) => service.library.remove(id),
    exportPreset: async (ids) => { const [d] = await pick({ title: 'Export LUMA presets to', properties: ['openDirectory', 'createDirectory'] }); return d ? service.library.exportTo(ids, d) : 0; },
    exportInventory: async () => { const r = await dialog.showSaveDialog(win!, { defaultPath: 'LUMA preset inventory.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] }); if (r.canceled || !r.filePath) return null; await writeFile(r.filePath, service.library.inventoryCsv()); return r.filePath; },
    collections: async () => db.collections(), createCollection: async (n, k) => Number(db.q('INSERT INTO collections(name,kind) VALUES(?,?)').run(String(n).trim() || 'Untitled', k === 'preset' ? 'preset' : 'photo').lastInsertRowid),
    renameCollection: async (id, n) => { if (n.trim()) db.q('UPDATE collections SET name=? WHERE id=?').run(n.trim(), id); }, deleteCollection: async (id) => { db.q('DELETE FROM collections WHERE id=?').run(id); },
    collectionItems: async (id) => db.items(id), changeCollection: async (id, a, r) => db.changeCollection(id, a, r), openCollection: async (id) => { const r = service.openCollection(id); ipad.opened(); return r; },
    getPrefs: async () => { const { pads: _p, padQueue: _q, padAway: _a, padTrips: _t, ...r } = db.prefs(); return r; }, setPref: async (k, v) => { if (/^[\w.]{1,40}$/.test(k) && !['presetDirs', 'packDirs', 'packBase', 'cleanDirs', 'hiddenPacks', 'window'].includes(k) && !k.startsWith('pad')) db.setPref(k, v); },
    startExport: async (ids, st, root) => service.startExport(ids, st, root), cancelExport: async (id) => service.exporter.cancel(id),
    reveal: async (p) => { const s = String(p); if (existsSync(s)) statSync(s).isDirectory() ? await shell.openPath(s) : shell.showItemInFolder(s); }, setFullscreen: async (on) => { win?.setFullScreen(!!on); },
    padState: async () => ipad.state(), padSet: (on) => ipad.set(!!on), padPairing: async (on) => ipad.pairing(!!on), padForget: async (id) => ipad.forget(String(id)),
    awayScript: async (open) => { if (open) await shell.openExternal('https://script.google.com/home/projects/create'); else clipboard.writeText(await ipad.away.script()); }, awaySet: async (u) => { if (u === null) ipad.away.stop(); else await ipad.away.connect(String(u)); return ipad.state(); }, awayCheck: async () => { await ipad.away.check(); return ipad.state(); },
    padAnswer: async (id, st) => { ipad.take(String(id), st ? (r) => { service.startExport(r.photos.map((p) => p.id), st, r.root); } : undefined); },
  };
  ipcMain.handle('api:pickDest', async () => (await pick({ title: 'Export to', properties: ['openDirectory', 'createDirectory'] }))[0] ?? null);
  for (const m of API_METHODS) ipcMain.handle(`api:${m}`, (e, ...a) => { if (!e.senderFrame?.url.startsWith('luma://app/')) throw new Error('Refused'); return (api[m] as (...x: unknown[]) => unknown)(...a); });
  const startFolder = folderArg(process.argv);
  await win.loadURL('luma://app/');
  setTimeout(() => { void service.library.scan().catch((e) => console.error('presets', e)); void service.thumbs.prune(); if (db.pref('padOn', false)) void ipad.set(true, false); ipad.away.start(); }, 400);
  win.on('focus', () => ipad.away.wake());
}
app.on('window-all-closed', () => app.quit());
app.on('will-quit', (e) => { if (service) { e.preventDefault(); const s = service; service = null as any; const p = pad; pad = null; p?.away.close(); void (p?.close() ?? Promise.resolve()).then(() => s.close()).catch(() => {}).finally(() => app.exit(0)); } });
