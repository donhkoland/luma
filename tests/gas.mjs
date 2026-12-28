/** Apps Script as far as script.gs uses it, with Google's limits: 9 KB for a value, 500 KB in all. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import vm from 'node:vm';
export const gas = (source) => {
  const props = new Map(), check = () => { let t = 0; for (const [k, v] of props) { if (Buffer.byteLength(v) > 9216) throw new Error('Argument too large: value'); t += k.length + v.length; } if (t > 500_000) throw new Error('You have exceeded the property storage quota'); };
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => Object.fromEntries(props), setProperties: (o) => { for (const k of Object.keys(o)) { if (typeof o[k] !== 'string') throw new Error('string expected'); props.set(k, o[k]); } check(); }, setProperty: (k, v) => { props.set(k, v); check(); }, deleteProperty: (k) => props.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, computeDigest: (_a, s) => [...createHash('sha256').update(s).digest()].map((b) => (b > 127 ? b - 256 : b)) },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) },
    HtmlService: { createHtmlOutput: (h) => ({ h, setTitle() { return this; }, addMetaTag() { return this; } }) },
  });
  vm.runInContext(source, ctx); return { props, luma: (t) => ctx.luma(t), post: (t) => ctx.doPost({ postData: { contents: t } }).t, page: () => ctx.doGet().h, load: (s) => vm.runInContext(s, ctx) };
};
/** The script online: the page with google.script.run, and the address the computer calls. */
export const gasServer = async (get) => {
  const seen = []; let down = false; const s = createServer(async (q, r) => {
    let b = ''; for await (const c of q) b += c; if (q.method === 'POST') { seen.push(b); if (down) { r.writeHead(500); return r.end('<html>'); } r.writeHead(200, { 'content-type': 'application/json' }); return r.end(q.url === '/run' ? get().luma(b) : get().post(b)); }
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"></head><body><script>window.LUMA_TEST=1;window.google={script:{url:{getLocation:(f)=>setTimeout(()=>f({hash:location.hash.slice(1)}))},run:{withSuccessHandler(ok){return{withFailureHandler(no){return{luma(t){fetch('/run',{method:'POST',body:t}).then(async(r)=>{if(!r.ok)throw new Error('down');ok(await r.text())}).catch(no)}}}}}}}}</script>${get().page()}</body></html>`);
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); return { url: `http://127.0.0.1:${s.address().port}/exec`, seen, down: (v) => { down = v; }, close: () => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); } };
};
