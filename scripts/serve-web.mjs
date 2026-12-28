// Local server for dist/web, only for trying the web version on this computer.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
const root = resolve(import.meta.dirname, '../dist/web'), port = Number(process.argv[2] ?? 5178), T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
createServer(async (q, r) => { const p = join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html')); if (!p.startsWith(root + sep)) return r.writeHead(403).end(); try { const b = await readFile(p); r.writeHead(200, { 'content-type': T[extname(p)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; worker-src 'self'" }).end(b); } catch { r.writeHead(404).end(); } }).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
