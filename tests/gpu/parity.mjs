// Compares the GPU preview with the CPU exporter, pixel by pixel, inside real Electron.
import { app, BrowserWindow } from 'electron';
import { build } from 'esbuild';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'luma-gpu-'));
app.setPath('userData', join(dir, 'profile'));
if (process.argv.includes('--software')) app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.whenReady().then(async () => {
  let code = 1;
  try {
    await build({ entryPoints: [join(here, 'page.ts')], bundle: true, format: 'iife', outfile: join(dir, 'page.js'), logLevel: 'error' });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><script src="page.js"></script>');
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
    win.webContents.on('console-message', (e) => console.log('[page]', e.message));
    await win.loadFile(join(dir, 'index.html'));
    const r = await win.webContents.executeJavaScript('window.run()');
    console.log(r.renderer, 'glError', r.error); console.table(r.results); console.log('Export, levels of 65535'); console.table(r.files);
    console.log(`24 MP: upload + first frame ${r.first24MP} ms, slider frame ${r.slider24MP} ms; three masks: first ${r.firstMask} ms, slider frame ${r.masked} ms`);
    const bad = [...r.results.filter((x) => x.mean > 0.35 || x.over > 0.5), ...r.files.filter((x) => x.mean > 12 || x.over > 0.1)];
    console.log(bad.length ? `FAIL ${bad.map((b) => b.name).join(', ')}` : 'PASS preview == export'); code = bad.length || r.error ? 1 : 0;
  } catch (e) { console.error(e); }
  app.exit(code);
});
