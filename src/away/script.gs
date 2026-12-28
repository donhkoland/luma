/**
 * LUMA away from home.
 * It opens the LUMA page on the iPad and keeps adjustments until the computer collects them.
 * It never receives photographs, thumbnails or file names, and it has no access to your Drive or mail.
 */
var KEY = '__KEY__';
var LIMIT = 460000, PART = 8000, ITEM = 60000;

function doGet() {
  return HtmlService.createHtmlOutput(PAGE.join('')).setTitle('LUMA').addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1').addMetaTag('apple-mobile-web-app-capable', 'yes');
}
function doPost(e) { return ContentService.createTextOutput(luma(e && e.postData ? e.postData.contents : '')).setMimeType(ContentService.MimeType.JSON); }

function luma(text) {
  try {
    var q = JSON.parse(text);
    if (typeof q.key !== 'string' || hash_(q.key) !== KEY) return '{"error":"key"}';
    if (q.op === 'ping') return '{"luma":1}';
    var lock = LockService.getScriptLock(); lock.waitLock(20000);
    try { return JSON.stringify(q.op === 'push' ? push_(q) : q.op === 'state' ? state_(q) : q.op === 'pull' ? pull_(q) : { error: 'op' }); } finally { lock.releaseLock(); }
  } catch (err) { return JSON.stringify({ error: 'failed', text: String(err) }); }
}
function hash_(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function store_() { return PropertiesService.getScriptProperties(); }
// One change is one entry "i|trip|kind|id", with more entries "...~1", "...~2" when it is long.
function heads_(all) { return Object.keys(all).filter(function (k) { return k.indexOf('i|') === 0 && k.indexOf('~') < 0; }).map(function (k) { var h = JSON.parse(all[k]), a = k.split('|'); h.key = k; h.trip = a[1]; h.k = a[2]; h.id = a[3]; return h; }); }
function item_(all, h) { var d = h.d; for (var i = 1; i < h.n; i++) d += all[h.key + '~' + i]; return { k: h.k, id: h.id, trip: h.trip, s: h.s, d: d }; }
function drop_(st, all, h) { for (var i = 0; i < h.n; i++) { var k = i ? h.key + '~' + i : h.key; st.deleteProperty(k); delete all[k]; } }
function push_(q) {
  if (!/^[a-f0-9]{12}$/.test(q.trip) || !Array.isArray(q.items) || q.items.length > 60) return { error: 'request' };
  var st = store_(), all = st.getProperties(), seq = Number(all.seq || 0), ack = Number(all.ack || 0), add = {}, size = 0;
  for (var j = 0; j < q.items.length; j++) {
    var it = q.items[j]; if (!/^[pmfx]$/.test(it.k) || !/^[\w-]{1,64}$/.test(it.id) || typeof it.d !== 'string' || it.d.length > ITEM || !/^[A-Za-z0-9+\/=]*$/.test(it.d)) return { error: 'request' };
    var key = 'i|' + q.trip + '|' + it.k + '|' + it.id, n = Math.max(1, Math.ceil(it.d.length / PART)); seq++;
    add[key] = JSON.stringify({ s: seq, n: n, d: it.d.slice(0, PART) }); for (var i = 1; i < n; i++) add[key + '~' + i] = it.d.slice(i * PART, (i + 1) * PART);
  }
  heads_(all).forEach(function (h) { if (add[h.key]) for (var i = 1; i < h.n; i++) if (!add[h.key + '~' + i]) { st.deleteProperty(h.key + '~' + i); delete all[h.key + '~' + i]; } });
  var total = function () { var m = {}, t = 0, k; for (k in all) m[k] = all[k]; for (k in add) m[k] = add[k]; for (k in m) t += k.length + m[k].length; return t; };
  size = total();
  if (size > LIMIT) heads_(all).filter(function (h) { return h.s <= ack && !add[h.key]; }).sort(function (a, b) { return a.s - b.s; }).forEach(function (h) { if (size > LIMIT) { drop_(st, all, h); size = total(); } });
  if (size > LIMIT) return { error: 'full' };
  add.seq = String(seq); st.setProperties(add); return { seq: seq };
}
function state_(q) { var all = store_().getProperties(); return { items: heads_(all).filter(function (h) { return h.trip === q.trip && (h.k === 'p' || h.k === 'm'); }).map(function (h) { return item_(all, h); }) }; }
function pull_(q) {
  var st = store_(), all = st.getProperties(), since = Number(q.since) || 0, seq = Number(all.seq || 0), out = [], size = 0; if (since > seq) since = 0;
  if (since > Number(all.ack || 0)) st.setProperty('ack', String(since));
  var list = heads_(all).sort(function (a, b) { return a.s - b.s; }), upto = since;
  for (var i = 0; i < list.length; i++) { var h = list[i]; if (h.s <= since) { if (h.k === 'x' || h.k === 'f' || (q.trips || []).indexOf(h.trip) < 0) drop_(st, all, h); continue; } if (size > 4000000) break; var it = item_(all, h); out.push(it); size += it.d.length; upto = h.s; }
  return { items: out, seq: upto, more: i < list.length };
}
