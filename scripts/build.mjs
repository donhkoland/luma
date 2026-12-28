// Bundles the desktop app (dist/) or the installable web version (dist/web) with --web.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const web = process.argv.includes('--web'), pkg = JSON.parse(readFileSync('package.json', 'utf8')), out = web ? 'dist/web' : 'dist/app';
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const common = { bundle: true, minify: true, sourcemap: false, target: 'es2024', logLevel: 'warning', legalComments: 'none' };
const jobs = [
  build({ ...common, entryPoints: { app: 'src/app/index.tsx' }, outdir: out, format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.woff2': 'file' }, assetNames: '[name]', define: { __WEB__: String(web), __PAD__: 'false', __VERSION__: JSON.stringify(pkg.version), 'process.env.NODE_ENV': '"production"' } }),
  build({ ...common, entryPoints: { worker: 'src/app/worker.ts' }, outdir: out, format: 'iife', platform: 'browser' }),
];
if (!web) {
  rmSync('dist/pad', { recursive: true, force: true }); mkdirSync('dist/pad', { recursive: true });
  jobs.push(
    build({ ...common, target: ['es2022', 'safari16'], entryPoints: { app: 'src/app/pad-app.tsx' }, outdir: 'dist/pad', format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.woff2': 'file' }, assetNames: '[name]', define: { __WEB__: 'true', __PAD__: 'true', __VERSION__: JSON.stringify(pkg.version), 'process.env.NODE_ENV': '"production"' } }),
    build({ ...common, target: ['es2022', 'safari16'], entryPoints: { worker: 'src/app/worker.ts' }, outdir: 'dist/pad', format: 'iife', platform: 'browser' }));
  jobs.push(build({ ...common, entryPoints: { 'gpu-export': 'src/app/gpu-export.ts' }, outdir: out, format: 'iife', platform: 'browser' }));
  const node = { ...common, platform: 'node', external: ['electron', 'sharp'], minify: false };
  const presets = resolve('presets');
  jobs.push(
    build({ ...node, entryPoints: { main: 'src/main/main.ts', 'export-worker': 'src/main/export-worker.ts', 'library-worker': 'src/main/library-worker.ts' }, outdir: 'dist/main', format: 'esm', outExtension: { '.js': '.mjs' }, define: { __PROJECT_PRESETS__: JSON.stringify(existsSync(presets) ? presets : '') }, banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } }),
    build({ ...node, entryPoints: { preload: 'src/main/preload.ts', 'preload-export': 'src/main/preload-export.ts' }, outdir: 'dist/main', format: 'cjs', outExtension: { '.js': '.cjs' } }),
  );
}
await Promise.all(jobs);
cpSync('src/app/static', out, { recursive: true });
if (web) {
  const files = ['./', 'app.js', 'app.css', 'worker.js', 'icon.png', 'icon-192.png', 'manifest.webmanifest'], h = createHash('sha1'); for (const f of files.slice(1)) h.update(readFileSync(join(out, f)));
  writeFileSync(join(out, 'sw.js'), readFileSync('src/app/static/sw.js', 'utf8').replace('__CACHE__', `luma-${h.digest('hex').slice(0, 10)}`).replace('__FILES__', JSON.stringify(files)));
} else rmSync(join(out, 'sw.js'), { force: true });
if (web) rmSync(join(out, 'export.html'), { force: true });
if (!web) { // the companion the iPad opens
  for (const f of ['icon.png', 'icon-192.png']) cpSync(join('src/app/static', f), join('dist/pad', f));
  writeFileSync('dist/pad/index.html', readFileSync('src/app/static/index.html', 'utf8').replace('<link rel="manifest" href="manifest.webmanifest">', '').replace('initial-scale=1,', 'initial-scale=1,maximum-scale=1,'));
}
if (!web) { // the page the Apps Script serves, inside the script itself
  const enc = (s) => gzipSync(Buffer.from(s), { level: 9 }).toString('base64'), read = (f) => readFileSync(join('dist/pad', f), 'utf8'), css = read('app.css').replace(/@font-face\{[^}]*\}/g, '');
  const html = `<style>html,body{margin:0;height:100%;background:#101010;color:#aaa;font:15px sans-serif}</style><div id="root"></div><script>(async()=>{try{const x=async(s)=>new Response(new Blob([Uint8Array.from(atob(s),(c)=>c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip'))).text(),[c,w,a]=await Promise.all(['${enc(css)}','${enc(read('worker.js'))}','${enc(read('app.js'))}'].map(x)),e=(t,s)=>{const n=document.createElement(t);n.textContent=s;return n};document.head.append(e('style',c));window.LUMA_AWAY={worker:URL.createObjectURL(new Blob([w],{type:'text/javascript'})),test:!!window.LUMA_TEST};const m=e('script',a);m.type='module';document.body.append(m)}catch(e){document.getElementById('root').textContent='LUMA needs Safari 16.4 or later. '+e.message}})()</script>`;
  const lines = []; for (let i = 0; i < html.length; i += 1000) lines.push(JSON.stringify(html.slice(i, i + 1000)).replace(/<\//g, '<\\/'));
  writeFileSync('dist/pad/away.gs', `${readFileSync('src/away/script.gs', 'utf8')}\n// The LUMA page, compressed.\nvar PAGE = [\n${lines.join(',\n')}\n];\n`);
}
console.log(`Built ${web ? 'web' : 'desktop'} ${pkg.version}`);
