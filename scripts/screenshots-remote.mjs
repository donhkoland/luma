// Pairs a tablet and a phone with the real application at the same time, chooses a look on the tablet, and
// photographs the three screens together for the README. The device frames are drawn; the screens are real.
// The folder is copied first. Anything visible in it ends up in a public image.
//   npm run build && LUMA_PLAYWRIGHT=path/to/playwright-core node scripts/screenshots-remote.mjs <folder>
import sharp from 'sharp';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launch, sleep } from '../tests/e2e/cdp.mjs';
import { writeLooks } from './looks.mjs';

if (!process.argv[2]) throw new Error('Pass a folder of photographs');
const pw = createRequire(import.meta.url)(process.env.LUMA_PLAYWRIGHT), T = mkdtempSync(join(tmpdir(), 'luma-remote-')), dir = join(T, 'Lake series'), root = join(T, 'root'), out = resolve('docs/images'), at = (n) => join(T, `${n}.png`), LOOK = 'Warm film';
cpSync(resolve(process.argv[2]), dir, { recursive: true }); writeLooks(join(root, 'presets', 'Field Notes'));
/** One screen inside a drawn body. */
const framed = async (file, w, edge, radius, room = 0) => {
  const pic = sharp(await sharp(file).resize({ width: w }).extend({ top: room, bottom: Math.round(room * 0.7), background: '#101010' }).png().toBuffer()), { data, info } = await pic.png().toBuffer({ resolveWithObject: true }), h = info.height, inner = Math.max(0, radius - edge), W = w + edge * 2, H = h + edge * 2;
  const cut = await sharp(data).composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${inner}"/></svg>`), blend: 'dest-in' }]).png().toBuffer();
  return { W, H, input: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="${radius}" fill="#050505" stroke="#5a5a5a" stroke-width="2"/></svg>`)).composite([{ input: cut, left: edge, top: edge }]).png().toBuffer() };
};
const small = (img) => img.png({ palette: true, quality: 95, effort: 10 }), browsers = [];
const l = await launch({ data: join(T, 'data'), folder: dir, env: { LUMA_PAD_HOST: '127.0.0.1', LUMA_ROOT: root }, size: [1600, 1000] });
try {
  await l.until(`!window.__luma.get().scan&&window.__luma.get().report&&window.__luma.get().presets.length>=6`, 30000);
  await l.press('button[aria-label="LUMA Remote"]'); await l.press('.chk', 'Let paired devices connect');
  const pair = async (w, h, userAgent) => {
    const last = globalThis.used; await l.until(`!!window.__luma.get().pad?.code&&window.__luma.get().pad.code!==${JSON.stringify(last ?? '')}`); const { urls: [url], code } = await l.state((s) => s.pad); globalThis.used = code;
    const b = await pw.webkit.launch(); browsers.push(b); const g = await (await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, ...(userAgent ? { userAgent } : {}) })).newPage(); await g.goto(`${url}/?test#${code}`); await g.waitForSelector('.cell'); await g.goto(`${url}/?test`); await g.waitForSelector('.cell img'); return g;
  };
  const tablet = await pair(1180, 820), phone = await pair(393, 852, pw.devices['iPhone 15'].userAgent); await sleep(1500); await phone.screenshot({ path: at('phone-grid') });
  for (const g of [tablet, phone]) await g.tap('.cell >> nth=0'); await tablet.waitForSelector('.card canvas[data-ready]');
  await tablet.tap('.chips button:has-text("Analog")').catch(() => {}); await tablet.waitForSelector('.card canvas[data-ready]'); const id = await tablet.evaluate((n) => { const s = window.__luma.get(); return s.presets.find((p) => p.name === n)?.family; }, LOOK); await tablet.tap(`.chips button:has-text("${id}")`); await sleep(1200); await tablet.tap(`.card:has-text("${LOOK}")`).catch(async () => { await tablet.tap('.card >> nth=0'); });
  await l.until(`!!window.__luma.get().edits.get(window.__luma.get().active??1)?.from||[...window.__luma.get().edits.values()].some((e)=>e.from)`); await l.key('Escape'); await l.press('.cell[aria-label="LAKE_0001.jpg"]'); await l.run(`(()=>{const s=window.__luma.get();window.__luma.set({mode:'develop',panels:{...s.panels,swap:true}})})()`); await phone.tap('button:has-text("Adjust")'); await sleep(3500);
  await l.shot(at('desktop')); await tablet.screenshot({ path: at('tablet') }); await phone.screenshot({ path: at('phone') });
  const W = 1800, H = 1120, d = await framed(at('desktop'), 1330, 12, 16), t = await framed(at('tablet'), 820, 20, 34), p = await framed(at('phone'), 236, 9, 40, 26);
  await small(sharp({ create: { width: W, height: H, channels: 3, background: '#d9dcd8' } }).composite([{ input: d.input, left: 60, top: 60 }, { input: t.input, left: 560, top: H - t.H - 50 }, { input: p.input, left: W - p.W - 50, top: H - p.H - 50 }])).toFile(join(out, 'remote.png'));
  const g = await framed(at('phone-grid'), 330, 11, 50, 36), q = await framed(at('phone'), 330, 11, 50, 36); await small(sharp({ create: { width: g.W * 2 + 180, height: g.H + 120, channels: 3, background: '#d9dcd8' } }).composite([{ input: g.input, left: 60, top: 60 }, { input: q.input, left: g.W + 120, top: 60 }])).toFile(join(out, 'phone.png'));
  await small(sharp(at('tablet')).resize({ width: 1600 })).toFile(join(out, 'tablet.png'));
  console.log(await l.state((s) => s.pad.devices.map((x) => [x.name, x.online])));
} finally { for (const b of browsers) await b.close(); await l.close(); rmSync(T, { recursive: true, force: true, maxRetries: 5 }); }
