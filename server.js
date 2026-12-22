'use strict';
/* خادم المجابيد — يعمل بدون أي مكتبات خارجية (Node.js فقط)
   التشغيل:  node server.js
   ثم افتح:  http://<IP-الجهاز>:8080/
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const zlib = require('zlib');

const PORT = +(process.env.PORT || 8080);
const rooms = new Map();

function gamePath() {
  if (process.env.GAME) {
    const p = path.resolve(process.env.GAME);
    if (fs.existsSync(p)) return p;
  }
  const names = ['المجابيد.html', 'مجابيد.html', 'index.html'];
  for (const f of names) {
    const p = path.join(__dirname, f);
    if (fs.existsSync(p)) return p;
  }
  return null;
}


/* ملفات الـ PWA الثابتة (manifest + service worker + الأيقونات) */
const STATIC = {
  '/manifest.json': ['manifest.json', 'application/manifest+json; charset=utf-8'],
  '/sw.js':         ['sw.js',         'application/javascript; charset=utf-8'],
  '/icon-192.png':  ['icon-192.png',  'image/png'],
  '/icon-512.png':  ['icon-512.png',  'image/png'],
  '/loading.html':  ['loading.html',  'text/html; charset=utf-8'],
  '/.well-known/assetlinks.json': ['assetlinks.json', 'application/json; charset=utf-8']
};


/* صفحة تنزيل اللعبة (للأقارب) */
const DOWNLOAD_PAGE = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b0b0b">
<title>تحميل لعبة المجابيد</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;
background:radial-gradient(ellipse at center,#16130e,#030303 80%);color:#e8c55a;font-family:Tahoma,"Segoe UI",sans-serif;text-align:center}
.box{width:100%;max-width:420px}
img{width:140px;height:140px;border-radius:28px;box-shadow:0 0 30px #d4af3744}
h1{margin:16px 0 6px;font-size:28px}
p.sub{margin:0 0 22px;opacity:.8}
a.btn{display:block;padding:18px;border-radius:16px;background:linear-gradient(135deg,#f6e27a,#c9a227 45%,#8c6d12 72%,#f3d96b);
color:#1a1405;font-size:22px;font-weight:700;text-decoration:none}
.st{margin-top:26px;text-align:right;background:#14110a;border:1px solid #d4af3755;border-radius:16px;padding:16px 18px;line-height:2}
.st b{display:block;margin-bottom:4px;font-size:17px}
.st span{display:block;color:#f1dc94}
small{display:block;margin-top:14px;opacity:.6}
</style></head><body><div class="box">
<img src="/icon-512.png" alt="المجابيد">
<h1>المجابيد</h1>
<p class="sub">لعبة ورق جماعية أونلاين</p>
<a class="btn" href="/majabeed.apk" download>⬇ تحميل اللعبة (أندرويد)</a>
<div class="st"><b>طريقة التثبيت:</b>
<span>1) اضغط زر التحميل، ولو طلع تنبيه اختر «تنزيل» أو «الاحتفاظ».</span>
<span>2) افتح الملف بعد ما ينزل.</span>
<span>3) لو سألك عن السماح بالتثبيت اضغط «إعدادات» ثم فعّل «السماح من هذا المصدر».</span>
<span>4) اضغط «تثبيت»، ولو طلع تحذير اختر «تثبيت على أي حال».</span></div>
<div class="st"><b>للآيفون 🍎</b>
<span>1) افتح هذا الرابط في <b style="display:inline">Safari</b> (مو كروم).</span>
<span>2) اضغط زر المشاركة ⬆️ ثم «إضافة إلى الشاشة الرئيسية».</span></div>
<small>اللعبة تحتاج إنترنت. أول فتح قد يتأخر قليلًا.</small>
</div></body></html>`;

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*' };
let gz = null;
function sendGame(req, res, g) {
  const h = Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'X-Majabeed': '1', 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' }, CORS);
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const st = fs.statSync(g);
    if (!gz || gz.p !== g || gz.m !== st.mtimeMs) gz = { p: g, m: st.mtimeMs, buf: zlib.gzipSync(fs.readFileSync(g), { level: 6 }) };
    h['Content-Encoding'] = 'gzip'; h['Content-Length'] = gz.buf.length;
    res.writeHead(200, h); return res.end(gz.buf);
  }
  res.writeHead(200, h);
  return fs.createReadStream(g).pipe(res);
}

/* ===== نظام البلاغات والاقتراحات (يرسل لتيليجرام) =====
   متغيرات البيئة في رندر: BOT_TOKEN (توكن البوت) و CHAT_ID (رقم المحادثة). لا تكتبهم في الكود أبدًا. */
const REPORT_HITS = new Map();   /* حماية من الإزعاج: 5 بلاغات لكل جهاز كل 10 دقائق */
function reportAllowed(ip) {
  const now = Date.now(), arr = (REPORT_HITS.get(ip) || []).filter(t => now - t < 600000);
  if (arr.length >= 5) { REPORT_HITS.set(ip, arr); return false; }
  arr.push(now); REPORT_HITS.set(ip, arr); return true;
}
setInterval(() => { const now = Date.now(); REPORT_HITS.forEach((v, k) => { if (!v.some(t => now - t < 600000)) REPORT_HITS.delete(k); }); }, 600000).unref();
function tgSend(text, cb) {
  const token = process.env.BOT_TOKEN, chat = process.env.CHAT_ID;
  if (!token || !chat) return cb(new Error('not_configured'));
  let done = false; const fin = (e) => { if (!done) { done = true; cb(e); } };
  try {
    const u = new URL((process.env.TELEGRAM_API || 'https://api.telegram.org') + '/bot' + token + '/sendMessage');
    const body = JSON.stringify({ chat_id: chat, text: text, disable_web_page_preview: true });
    const lib = u.protocol === 'http:' ? http : require('https');
    const r = lib.request({ method: 'POST', hostname: u.hostname, port: u.port || undefined, path: u.pathname,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 10000 }, (resp) => {
      resp.on('data', () => {}); resp.on('end', () => fin(resp.statusCode === 200 ? null : new Error('telegram_status_' + resp.statusCode)));
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e) => fin(new Error('telegram_send_failed')));
    r.write(body); r.end();
  } catch (e) { fin(new Error('telegram_send_failed')); }
}
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, n);


/* ===== v28: الحضور (heartbeat) + الحظر + لوحة الأدمن =====
   متغيرات البيئة في رندر (لا تكتبها في الكود أبدًا):
   ADMIN_USERNAME / ADMIN_PASSWORD  → دخول لوحة /admin
   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN → قاعدة البيانات الخارجية (الحظر) */
const crypto = require('crypto');
const STARTED_AT = Date.now();
const GONE_MS = 3500;                         /* ما وصل نبض 3.5 ثانية = انقطع النت */
const players = new Map();                    /* pid → بيانات الجلسة */
const bans = new Map();                       /* pid → {reason, until, at, name} */
const DB = { url: (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, ''), token: process.env.UPSTASH_REDIS_REST_TOKEN || '', ok: false, err: '', at: 0 };
DB.on = !!(DB.url && DB.token);
function dbCmd(args, cb) {
  if (!DB.on) return cb(new Error('db_not_configured'));
  let done = false; const fin = (e, v) => { if (!done) { done = true; cb(e, v); } };
  try {
    const u = new URL(DB.url);
    const body = JSON.stringify(args);
    const lib = u.protocol === 'http:' ? http : require('https');
    const r = lib.request({ method: 'POST', hostname: u.hostname, port: u.port || undefined, path: u.pathname || '/',
      headers: { 'Authorization': 'Bearer ' + DB.token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 8000 }, (resp) => {
      let d = ''; resp.on('data', c => d += c);
      resp.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (e) {} if (resp.statusCode !== 200 || !j || j.error) return fin(new Error((j && j.error) || ('db_status_' + resp.statusCode))); fin(null, j.result); });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', () => fin(new Error('db_unreachable')));
    r.write(body); r.end();
  } catch (e) { fin(new Error('db_unreachable')); }
}
function dbLoad() {
  if (!DB.on) return;
  dbCmd(['HGETALL', 'mj:bans'], (e, arr) => {
    DB.at = Date.now();
    if (e) { DB.ok = false; DB.err = e.message; return; }
    DB.ok = true; DB.err = '';
    const fresh = new Map();
    for (let i = 0; i + 1 < (arr || []).length; i += 2) { try { fresh.set(arr[i], JSON.parse(arr[i + 1])); } catch (x) {} }
    bans.clear(); fresh.forEach((v, k) => bans.set(k, v));
  });
}
dbLoad(); setInterval(dbLoad, 30000).unref();
function banOf(pid) {
  const b = pid && bans.get(pid);
  if (!b) return null;
  if (b.until && b.until <= Date.now()) { bans.delete(pid); dbCmd(['HDEL', 'mj:bans', pid], () => {}); return null; }
  return b;
}
const banInfo = (b) => ({ reason: b.reason || '', until: b.until || 0 });
const cleanPid = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
/* ---- سجل اللاعبين الأونلاين (دائم في Upstash): الرقم، الاسم، المنصة، أول وآخر ظهور. بدون IP ---- */
const users = new Map();                      /* pid → {n, pf, f, l} */
const usersDirty = new Set();
let usersLoaded = false;
function usersLoad() {
  if (!DB.on) { usersLoaded = true; return; }
  dbCmd(['HGETALL', 'mj:users'], (e, arr) => {
    if (e) { setTimeout(usersLoad, 20000).unref(); return; }
    for (let i = 0; i + 1 < (arr || []).length; i += 2) {
      let v = null; try { v = JSON.parse(arr[i + 1]); } catch (x) {}
      if (!v) continue;
      const cur = users.get(arr[i]);
      if (!cur) users.set(arr[i], v);
      else { cur.f = Math.min(cur.f || Date.now(), v.f || Date.now()); if (!cur.n && v.n) cur.n = v.n; }
    }
    usersLoaded = true;
  });
}
usersLoad();
function usersFlush() {
  if (!DB.on || !usersLoaded || !usersDirty.size) return;
  const args = ['HSET', 'mj:users']; const sent = [];
  usersDirty.forEach((pid) => { const u = users.get(pid); if (u && sent.length < 50) { args.push(pid, JSON.stringify(u)); sent.push(pid); } });
  if (!sent.length) return;
  dbCmd(args, (e) => { if (!e) sent.forEach((pid) => usersDirty.delete(pid)); });
}
setInterval(usersFlush, 20000).unref();
function recordUser(p) {
  if (!p || !p.pid) return;
  const now = Date.now();
  let u = users.get(p.pid);
  if (!u) { u = { n: '', pf: p.pf || 'web', f: now, l: now }; users.set(p.pid, u); usersDirty.add(p.pid); }
  if (p.name && p.name !== u.n) { u.n = p.name; usersDirty.add(p.pid); }
  if (p.pf && p.pf !== u.pf) { u.pf = p.pf; usersDirty.add(p.pid); }
  if (now - u.l > 600000) { u.l = now; usersDirty.add(p.pid); } else if (now > u.l) u.l = now;
}
function touch(pid, patch) {
  if (!pid) return null;
  let p = players.get(pid);
  if (!p) { p = { pid, name: '', pf: 'web', ip: '', room: '', id: '', host: false, lastHb: 0, seen: Date.now(), first: Date.now() }; players.set(pid, p); }
  Object.assign(p, patch); p.seen = Date.now();
  recordUser(p);
  return p;
}
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'x').split(',')[0].trim();
function roomPresenceSweep() {
  const now = Date.now();
  rooms.forEach((r) => {
    if (!r.hb) return;
    r.hb.forEach((h, id) => {
      if (!r.clients.has(id)) { r.hb.delete(id); return; }
      if (h.hbs && !h.gone && now - h.t > GONE_MS) {
        h.gone = true; r.gs.add(id);
        const msg = { m: 'ev', ev: 'gone', id: id, pz: (r.host === id && r.hpz) ? 1 : 0 };
        r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, msg); });
        vmEv(r, msg);
      }
    });
  });
  players.forEach((p, k) => { if (now - p.seen > 600000) players.delete(k); });
}
setInterval(roomPresenceSweep, 500).unref();
function kickPid(pid, why) {
  let n = 0;
  rooms.forEach((r) => {
    const p = players.get(pid);
    if (!p || !p.id || !r.clients.has(p.id)) return;
    const res = r.clients.get(p.id);
    sendSSE(res, why);
    setTimeout(() => { try { res.end(); } catch (e) {} }, 250);
    n++;
  });
  return n;
}

/* ---- لوحة الأدمن ---- */
const ADM = { u: process.env.ADMIN_USERNAME || '', p: process.env.ADMIN_PASSWORD || '' };
ADM.on = !!(ADM.u && ADM.p);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const ADM_KEY = ADM.on ? sha('mj-admin|' + ADM.u + '|' + ADM.p) : null;
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const ADM_TTL = 8 * 3600 * 1000;
function admToken() { const exp = String(Date.now() + ADM_TTL); return exp + '.' + crypto.createHmac('sha256', ADM_KEY).update('s|' + exp).digest('hex'); }
function admValid(req) {
  if (!ADM.on) return false;
  const m = /(?:^|;\s*)mjadm=([0-9]+\.[0-9a-f]{64})/.exec(req.headers.cookie || '');
  if (!m) return false;
  const [exp, sig] = m[1].split('.');
  if (+exp < Date.now()) return false;
  const want = crypto.createHmac('sha256', ADM_KEY).update('s|' + exp).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
const LOGIN_FAILS = new Map();
function loginBlocked(ip) { const now = Date.now(), a = (LOGIN_FAILS.get(ip) || []).filter(t => now - t < 600000); LOGIN_FAILS.set(ip, a); return a.length >= 5; }
function loginFail(ip) { const a = LOGIN_FAILS.get(ip) || []; a.push(Date.now()); LOGIN_FAILS.set(ip, a); }
const SEC = { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
function jsonOut(res, code, obj, extra) { res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, SEC, extra || {})); res.end(JSON.stringify(obj)); }
/* b47: تنظيف النصوص: نشيل الرموز اللي ممكن تصير كود، والصور لازم تكون صور صحيحة */
const DATA_OK = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);(base64,[A-Za-z0-9+\/=]+|utf8,[A-Za-z0-9%._~!*()\-]*)$/;
function cleanDeep(o, d) {
  if (d > 12 || o == null) return o;
  const t = typeof o;
  if (t === 'string') { if (o.startsWith('data:')) return DATA_OK.test(o) ? o : ''; return o.replace(/[<>&"'`\\]/g, '').replace(/[\u0000-\u001f\u007f]/g, ''); }
  if (t !== 'object') return o;
  if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) o[i] = cleanDeep(o[i], d + 1); return o; }
  for (const k of Object.keys(o)) o[k] = cleanDeep(o[k], d + 1);
  return o;
}
function readJson(req, cb, max, strip) {
  let b = '', big = false;
  req.on('data', d => { b += d; if (b.length > (max || 8000)) { big = true; req.destroy(); } });
  req.on('end', () => { if (big) return cb(null); try { cb(strip ? cleanDeep(JSON.parse(b || '{}'), 0) : JSON.parse(b || '{}')); } catch (e) { cb(null); } });
}
function adminState() {
  const now = Date.now();
  let live = 0, rms = 0;
  rooms.forEach((r) => { if (r.clients.size) rms++; });
  const list = [];
  players.forEach((p) => {
    const age = p.lastHb ? now - p.lastHb : 0;
    const online = !!p.room && p.lastHb && age <= GONE_MS;
    if (online) live++;
    list.push({ pid: p.pid, name: p.name || '—', pf: p.pf, room: p.room || '', role: p.room ? (p.host ? 'host' : 'player') : '', status: !p.room ? 'idle' : (online ? 'online' : 'offline'), hbAge: p.lastHb ? age : null, seen: now - p.seen, ip: p.ip, banned: !!banOf(p.pid) });
  });
  list.sort((a, b) => (a.status === 'online' ? 0 : 1) - (b.status === 'online' ? 0 : 1) || a.seen - b.seen);
  const bl = [];
  bans.forEach((b, pid) => { if (banOf(pid)) bl.push({ pid, name: b.name || '', reason: b.reason, until: b.until, at: b.at }); });
  const day = 86400000, ul = []; let ua = 0, uw = 0, un = 0, u24 = 0, u7 = 0;
  users.forEach((u, pid) => {
    if (u.pf === 'apk') ua++; else uw++;
    if (now - (u.f || 0) < day) un++;
    if (now - (u.l || 0) < day) u24++;
    if (now - (u.l || 0) < 7 * day) u7++;
    ul.push({ pid, name: u.n || '—', pf: u.pf, f: u.f || 0, l: u.l || 0 });
  });
  ul.sort((a, b) => b.l - a.l);
  return { users: { total: users.size, apk: ua, web: uw, new24: un, act24: u24, act7: u7, list: ul.slice(0, 200) }, stats: { players: live, rooms: rms, uptime: Math.floor((now - STARTED_AT) / 1000), server: 'ok', db: { configured: DB.on, ok: DB.ok, err: DB.err } }, players: list, bans: bl };
}
function adminRoute(req, res, u) {
  const p = u.pathname;
  const ip = ipOf(req);
  if (!ADM.on) { res.writeHead(503, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SEC)); return res.end('لوحة الأدمن غير مفعلة: أضف ADMIN_USERNAME و ADMIN_PASSWORD في إعدادات Render'); }
  if (req.method === 'GET' && (p === '/admin' || p === '/admin/')) {
    const f = path.join(__dirname, 'admin.html');
    if (!fs.existsSync(f)) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('admin.html غير موجود بجانب server.js'); }
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" }, SEC));
    return fs.createReadStream(f).pipe(res);
  }
  if (p === '/admin/api/ping') return jsonOut(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
  if (p === '/admin/api/login' && req.method === 'POST') {
    if (loginBlocked(ip)) return jsonOut(res, 429, { ok: false, error: 'too_many' });
    return readJson(req, (m) => {
      if (!m || typeof m.u !== 'string' || typeof m.p !== 'string') return jsonOut(res, 400, { ok: false });
      const ok = safeEq(m.u, ADM.u) & safeEq(m.p, ADM.p);
      if (!ok) { loginFail(ip); return jsonOut(res, 401, { ok: false }); }
      const secure = /https/.test(String(req.headers['x-forwarded-proto'] || '')) ? '; Secure' : '';
      jsonOut(res, 200, { ok: true }, { 'Set-Cookie': 'mjadm=' + admToken() + '; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=' + (ADM_TTL / 1000) + secure });
    });
  }
  if (!admValid(req)) return jsonOut(res, 401, { ok: false, error: 'auth' });
  if (p === '/admin/api/logout' && req.method === 'POST') return jsonOut(res, 200, { ok: true }, { 'Set-Cookie': 'mjadm=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0' });
  if (p === '/admin/api/state' && req.method === 'GET') return jsonOut(res, 200, Object.assign({ ok: true }, adminState()));
  if (req.method === 'POST' && req.headers['x-admin'] !== '1') return jsonOut(res, 403, { ok: false, error: 'csrf' });
  if (p === '/admin/api/kick' && req.method === 'POST') {
    return readJson(req, (m) => { const pid = cleanPid(m && m.pid); if (!pid) return jsonOut(res, 400, { ok: false });
      const n = kickPid(pid, { m: 'ev', ev: 'kicked' }); jsonOut(res, 200, { ok: true, kicked: n }); });
  }
  if (p === '/admin/api/ban' && req.method === 'POST') {
    return readJson(req, (m) => {
      const pid = cleanPid(m && m.pid); if (!pid) return jsonOut(res, 400, { ok: false });
      const days = Math.max(0, Math.min(3650, +m.days || 0));
      const pl = players.get(pid);
      const b = { reason: clip(m.reason, 200) || 'مخالفة قوانين اللعبة', until: days ? Date.now() + days * 86400000 : 0, at: Date.now(), name: pl ? pl.name : clip(m.name, 40) };
      if (!DB.on) { bans.set(pid, b); kickPid(pid, { m: 'ev', ev: 'banned', reason: b.reason, until: b.until }); return jsonOut(res, 200, { ok: true, warn: 'db_not_configured' }); }
      dbCmd(['HSET', 'mj:bans', pid, JSON.stringify(b)], (e) => {
        if (e) { DB.ok = false; DB.err = e.message; return jsonOut(res, 502, { ok: false, error: 'db_failed' }); }
        bans.set(pid, b); kickPid(pid, { m: 'ev', ev: 'banned', reason: b.reason, until: b.until }); jsonOut(res, 200, { ok: true });
      });
    });
  }
  if (p === '/admin/api/unban' && req.method === 'POST') {
    return readJson(req, (m) => {
      const pid = cleanPid(m && m.pid); if (!pid) return jsonOut(res, 400, { ok: false });
      if (!DB.on) { bans.delete(pid); return jsonOut(res, 200, { ok: true }); }
      dbCmd(['HDEL', 'mj:bans', pid], (e) => {
        if (e) { DB.ok = false; DB.err = e.message; return jsonOut(res, 502, { ok: false, error: 'db_failed' }); }
        bans.delete(pid); jsonOut(res, 200, { ok: true });
      });
    });
  }
  return jsonOut(res, 404, { ok: false });
}

function getRoom(code) {
  let r = rooms.get(code);
  if (!r) { r = { clients: new Map(), hb: new Map(), gs: new Set(), host: '', hpz: 0, keep: null, kep: -1, kclaim: null, delT: null, tok: new Map() }; rooms.set(code, r); }
  return r;
}
function sendSSE(res, obj) { try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch (e) {} }

/* ===== مضيف السيرفر: اللعبة نفسها تشتغل هنا بدل جوال صاحب الغرفة ===== */
let SRVHOST = null;
try { SRVHOST = require('./srvhost'); SRVHOST.loadGame(); } catch (e) { SRVHOST = null; console.log('srvhost off: ' + (e && e.message)); }
const MAX_VM = +(process.env.MAX_VM || 300);
let vmCount = 0;
function vmOut(r, m, to) {
  if (to === '*') r.clients.forEach((cr) => sendSSE(cr, m));
  else { const cr = r.clients.get(to); if (cr) sendSSE(cr, m); }
}
function vmKill(r) { if (r && r.vm) { try { r.vm.destroy(); } catch (e) {} r.vm = null; vmCount = Math.max(0, vmCount - 1); } }
function vmEv(r, m) { if (r && r.vm) r.vm.recv(m); }
const cleanId = (x) => String(x || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
/* الرقم السري: لو اللاعب (نسخة جديدة) سجل رقمه، أي طلب باسمه لازم يجي بنفس الرقم. النسخ القديمة ما عندها رقم فتكمل عادي */
const cleanTk = (x) => { const t = String(x || ''); return /^[a-z0-9]{16,40}$/.test(t) ? t : ''; };
function tkOk(r, id, tk) { if (!r || !r.tok) return true; const b = r.tok.get(id); return !b || b === cleanTk(tk); }
function cleanCfg(r, code, id, b) {
  const ids = new Set();
  const four = (a) => { const o = [null, null, null, null]; if (Array.isArray(a)) for (let i = 0; i < 4; i++) { const v = cleanId(a[i]); if (v) { o[i] = v; ids.add(v); } } return o; };
  const slots = four(b.slots), specs = four(b.specs);
  if (slots[0] !== id) return null;
  const mem = {};
  ids.forEach((k) => { const m = b.mem && b.mem[k]; if (!m) return; const av = (typeof m.av === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(m.av) && m.av.length < 60000) ? m.av : Math.max(0, Math.min(99, +m.av || 0));
    mem[k] = { id: k, name: clip(m.name, 12) || 'لاعب', av: av, rank: +m.rank || 0 }; });
  if (!mem[id]) return null;
  for (let i = 0; i < 4; i++) { if (slots[i] && !mem[slots[i]]) slots[i] = null; if (specs[i] && !mem[specs[i]]) specs[i] = null; }
  const rr = b.rules || {};
  const rules = { vs: rr.vs == 1 ? 1 : 2, tw: [3, 5, 7].indexOf(+rr.tw) >= 0 ? +rr.tw : 5, H: Math.max(4, Math.min(9, +rr.H || 7)), J: Math.max(0, Math.min(24, +rr.J || 12)), mode: rr.mode ? 1 : 0, tn: [clip((rr.tn || [])[0], 20) || 'فريقنا', clip((rr.tn || [])[1], 20) || 'الخصوم'] };
  const tn = Array.isArray(b.tn) ? [clip(b.tn[0], 20) || rules.tn[0], clip(b.tn[1], 20) || rules.tn[1]] : rules.tn;
  return { vid: 'srv-' + code, room: code, admin: id, lv: [1, 2, 3].indexOf(+b.lv) >= 0 ? +b.lv : 1, mem, slots, specs, rules, tn, ep: 1000 };
}

/* السيرفر القديم: نقفله ونعرض رسالة انتقال (يشتغل لو الدومين من القائمة، ويمكن تغييرها من متغير OLD_HOSTS في رندر) */
const OLD_HOSTS = (process.env.OLD_HOSTS || 'mjabed.onrender.com').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const NEW_SITE = process.env.NEW_SITE || 'https://mjabed-1.onrender.com';
const NEW_APK_URL = process.env.NEW_APK_URL || '';
const MOVED_PAGE = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0b0b0b"><title>المجابيد</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:radial-gradient(ellipse at center,#16130e,#030303 80%);color:#e8c55a;font-family:Tahoma,sans-serif;text-align:center}
.b{max-width:420px}h1{margin:0 0 10px;font-size:26px}p{line-height:1.9;font-size:17px;margin:8px 0}
a.btn{display:block;margin:12px 0;padding:15px;border-radius:14px;background:linear-gradient(135deg,#f6e27a,#c9a227 45%,#8c6d12 72%,#f3d96b);color:#1a1405;font-size:19px;font-weight:700;text-decoration:none}</style></head>
<body><div class="b"><h1>🃏 المجابيد</h1><p>انتقلت اللعبة لسيرفر جديد أسرع، وهذا الرابط القديم تم إيقافه.</p>
${NEW_APK_URL ? '<a class="btn" href="' + NEW_APK_URL + '">⬇ تحميل التطبيق الجديد (أندرويد)</a>' : ''}
<a class="btn" href="${NEW_SITE}">🌐 فتح اللعبة من الرابط الجديد</a>
<p style="font-size:14px;opacity:.8">للآيفون: افتح الرابط الجديد في Safari ثم «إضافة إلى الشاشة الرئيسية».</p></div></body></html>`;

const server = http.createServer((req, res) => {
  const u = url.parse(req.url, true);
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

  /* السيرفر القديم: ما فيه لعب. نرد بصفحة الانتقال فقط */
  const hostName = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase().split(':')[0];
  if (OLD_HOSTS.indexOf(hostName) !== -1) {
    const keep = u.pathname === '/loading.html' || u.pathname === '/sw.js' || u.pathname === '/manifest.json' || u.pathname === '/icon-192.png' || u.pathname === '/icon-512.png' || u.pathname === '/.well-known/assetlinks.json';
    if (!keep) {
      if (u.pathname === '/chk') { res.writeHead(200, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, CORS)); return res.end('no'); }
      if (u.pathname === '/ev' || u.pathname === '/send') { res.writeHead(410, CORS); return res.end('moved'); }
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, CORS));
      return res.end(MOVED_PAGE);
    }
  }

  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html' || u.pathname === '/game')) {
    const g = gamePath();
    if (!g) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('game html file not found next to server.js');
    }
    return sendGame(req, res, g);
  }

  if (req.method === 'GET' && u.pathname === '/download') {
    const f = path.join(__dirname, 'download.html');
    const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
    const site = proto + '://' + String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (fs.existsSync(f)) {
      let apk = process.env.APK_URL || '';
      if (!apk && fs.existsSync(path.join(__dirname, 'majabeed.apk'))) apk = '/majabeed.apk';
      const html = fs.readFileSync(f, 'utf8')
        .split('{{SITE}}').join(site)
        .split('{{APK}}').join(apk || '#')
        .split('{{VERSION}}').join(process.env.APP_VERSION || '1.1');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(html);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(DOWNLOAD_PAGE);
  }

  /* صور صفحة التنزيل (ملفات dl-*.webp / jpg / png في المجلد الرئيسي) */
  if (req.method === 'GET' && (/^\/dl-[a-z0-9-]+\.(webp|jpg|png)$/.test(u.pathname) || u.pathname === '/favicon.ico')) {
    const name = u.pathname === '/favicon.ico' ? 'icon-192.png' : u.pathname.slice(1);
    const f = path.join(__dirname, name);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
    const ext = name.split('.').pop();
    res.writeHead(200, { 'Content-Type': ext === 'webp' ? 'image/webp' : ext === 'jpg' ? 'image/jpeg' : 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return fs.createReadStream(f).pipe(res);
  }

  /* معلومات آخر إصدار (يفحصها التطبيق ليعرض رسالة تحديث). عدّل ملف version.json عند كل إصدار جديد */
  if (req.method === 'GET' && u.pathname === '/version.json') {
    let info = { build: 0 };
    try { info = JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8')); } catch (e) {}
    if (!info.apk) {
      const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const site = proto + '://' + String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      info.apk = process.env.APK_URL || (site + '/majabeed.apk');
    }
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS));
    return res.end(JSON.stringify(info));
  }

  if (req.method === 'GET' && u.pathname === '/majabeed.apk') {
    const f = path.join(__dirname, 'majabeed.apk');
    if (!fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('apk not found'); }
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="majabeed.apk"',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      'Content-Length': fs.statSync(f).size,
      'Cache-Control': 'no-cache'
    });
    return fs.createReadStream(f).pipe(res);
  }

  if (req.method === 'GET' && STATIC[u.pathname]) {
    const f = path.join(__dirname, STATIC[u.pathname][0]);
    if (!fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    const h = { 'Content-Type': STATIC[u.pathname][1] };
    if (u.pathname === '/sw.js') { h['Cache-Control'] = 'no-cache'; h['Service-Worker-Allowed'] = '/'; }
    else h['Cache-Control'] = 'public, max-age=3600';
    res.writeHead(200, h);
    return fs.createReadStream(f).pipe(res);
  }

  if (req.method === 'GET' && u.pathname === '/dev') {
    const p = path.join(__dirname, 'المجابيد - نسخة المطور.html');
    if (!fs.existsSync(p)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('dev build not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(p).pipe(res);
  }

  if (u.pathname === '/admin' || u.pathname.indexOf('/admin/') === 0) return adminRoute(req, res, u);

  /* فحص الحظر قبل دخول اللعب أونلاين */
  if (req.method === 'GET' && u.pathname === '/api/pcheck') {
    const b = banOf(cleanPid(u.query.pid));
    return jsonOut(res, 200, b ? { ok: true, banned: true, reason: b.reason, until: b.until || 0 } : { ok: true, banned: false }, CORS);
  }

  /* نبضة الحضور: اللعبة ترسلها كل ثانيتين وهي داخل غرفة. انقطاعها = انقطاع النت */
  if (req.method === 'GET' && u.pathname === '/hb') {
    const code = String(u.query.room || '').trim(), id = String(u.query.id || '').trim(), pid = cleanPid(u.query.pid);
    const r = rooms.get(code);
    const b = banOf(pid);
    if (b) return jsonOut(res, 200, { ok: true, v: 2, ban: banInfo(b) }, CORS);
    if (!r || !r.clients.has(id)) return jsonOut(res, 200, { ok: true, v: 2, room: 0 }, CORS);
    if (!tkOk(r, id, u.query.tk)) return jsonOut(res, 200, { ok: true, v: 2 }, CORS);
    const now = Date.now();
    if (u.query.bye === '1') { r.hb.delete(id); r.gs.delete(id); return jsonOut(res, 200, { ok: true, v: 2 }, CORS); }
    r.hb.set(id, { t: now, gone: false, hbs: true });
    const isHost = u.query.h === '1';
    if (isHost && !r.vm) {
      r.hpz = u.query.pz === '1' ? 1 : 0;
      if (r.host !== id) { const prev = r.host; r.host = id; if (prev) r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, { m: 'ev', ev: 'nh', id: id }); }); }
    }
    if (r.gs.delete(id)) { r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, { m: 'ev', ev: 'back', id: id }); }); vmEv(r, { m: 'ev', ev: 'back', id: id }); }
    if (pid) touch(pid, { room: code, id: id, host: r.host === id, lastHb: now, name: clip(u.query.nm, 30) || undefined, pf: u.query.pf === 'apk' ? 'apk' : 'web', ip: ipOf(req) });
    return jsonOut(res, 200, { ok: true, v: 2 }, CORS);
  }

  /* اللعبة المحفوظة للغرفة: أول لاعب يرجع يحجزها ويصير المضيف */
  if (req.method === 'GET' && u.pathname === '/keep') {
    const kr = rooms.get(String(u.query.room || '').trim()), kid = String(u.query.id || '').trim();
    if (kr && kr.vm) { const inf = kr.vm.info() || {}; return jsonOut(res, 200, { ok: true, has: inf.on ? 1 : 0, n: Math.max(1, kr.clients.size), srv: 1 }, CORS); }
    if (!kr || !kr.keep) return jsonOut(res, 200, { ok: true, has: 0 }, CORS);
    const now = Date.now(), n = Array.from(kr.clients.keys()).filter(x => x !== kid).length;
    const held = kr.kclaim && kr.kclaim.id !== kid && now - kr.kclaim.t < 20000;
    if (u.query.claim === '1' && kid && !n && !held && tkOk(kr, kid, u.query.tk)) {
      kr.kclaim = { id: kid, t: now };
      return jsonOut(res, 200, { ok: true, has: 1, n: 0, grant: 1, d: kr.keep }, CORS);
    }
    return jsonOut(res, 200, { ok: true, has: 1, n: n, held: held ? 1 : 0, slots: kr.keep.slots || [] }, CORS);
  }

  /* هل السيرفر يقدر يكون المضيف؟ */
  if (req.method === 'GET' && u.pathname === '/srvok') return jsonOut(res, 200, { ok: SRVHOST ? 1 : 0, build: SRVHOST ? SRVHOST.loadGame().build : 0 }, CORS);
  /* صاحب الغرفة يبدأ اللعبة: السيرفر يصير المضيف */
  if (req.method === 'POST' && u.pathname === '/srvgo') {
    const code = String(u.query.room || '').trim(), id = cleanId(u.query.id);
    return readJson(req, (b) => {
      const r = rooms.get(code);
      if (!SRVHOST || !r || !id || !r.clients.has(id)) return jsonOut(res, 200, { ok: 0, why: 'room' }, CORS);
      if (!tkOk(r, id, u.query.tk)) return jsonOut(res, 200, { ok: 0, why: 'token' }, CORS);
      /* بس صاحب الغرفة (أو مشرف لعبة السيرفر السابقة) يبدأ اللعبة */
      if (r.host && r.host !== id && !(r.vm && (r.vm.info() || {}).admin === id)) return jsonOut(res, 200, { ok: 0, why: 'host' }, CORS);
      if (r.vm) { const inf = r.vm.info() || {}; if (inf.on) return jsonOut(res, 200, { ok: 0, why: 'busy' }, CORS); vmKill(r); }
      if (vmCount >= MAX_VM) return jsonOut(res, 200, { ok: 0, why: 'full' }, CORS);
      const cfg = b && cleanCfg(r, code, id, b);
      if (!cfg) return jsonOut(res, 200, { ok: 0, why: 'cfg' }, CORS);
      try {
        r.keep = null; r.kclaim = null;
        r.host = cfg.vid; r.hpz = 0;
        r.vm = SRVHOST.createHost(code, cfg, (m, to) => vmOut(r, m, to), (e) => console.log('[vm ' + code + '] ' + e));
        vmCount++;
      } catch (e) { console.log('srvgo error ' + (e && e.stack)); vmKill(r); return jsonOut(res, 200, { ok: 0, why: 'err' }, CORS); }
      return jsonOut(res, 200, { ok: 1, vid: cfg.vid }, CORS);
    }, 600000, 1);
  }

  /* من المتصل بالغرفة الحين؟ (تستخدمه اللعبة لتعرف إن المضيف فصل فعلًا) */
  if (req.method === 'GET' && u.pathname === '/who') {
    const wr = rooms.get(String(u.query.room || '').trim());
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS));
    return res.end(JSON.stringify({ ok: true, ids: wr ? Array.from(wr.clients.keys()) : [] }));
  }

  if (req.method === 'GET' && u.pathname === '/chk') {
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, CORS));
    return res.end(rooms.has(u.query.room) ? 'ok' : 'no');
  }

  if (req.method === 'GET' && u.pathname === '/ev') {
    const code = String(u.query.room || '').trim();
    const id = String(u.query.id || 'x').trim();
    if (!code) { res.writeHead(400); return res.end(); }
    const epid = cleanPid(u.query.pid), eb = banOf(epid);
    if (eb) {
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' }, CORS));
      sendSSE(res, { m: 'ev', ev: 'banned', reason: eb.reason, until: eb.until || 0 });
      return setTimeout(() => { try { res.end(); } catch (e) {} }, 300);
    }
    { const r0 = rooms.get(code), tk = cleanTk(u.query.tk), bound = r0 && r0.tok ? r0.tok.get(id) : '';
      if (bound && bound !== tk) { res.writeHead(403, CORS); return res.end('bad token'); }
      if (!bound && tk) getRoom(code).tok.set(id, tk); }
    try { req.socket.setNoDelay(true); req.socket.setKeepAlive(true, 10000); req.socket.setTimeout(0); } catch (e) {}
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    }, CORS));
    res.write('retry: 1500\n\n');
    const r = getRoom(code);
    if (r.delT) { clearTimeout(r.delT); r.delT = null; }
    if (r.vm) r.vm.setEmpty(false);
    const old = r.clients.get(id);
    r.clients.set(id, res);
    r.hb.set(id, { t: Date.now(), gone: false, hbs: false });
    if (r.gs.delete(id)) { r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, { m: 'ev', ev: 'back', id: id }); }); vmEv(r, { m: 'ev', ev: 'back', id: id }); }
    if (epid) touch(epid, { room: code, id: id, host: r.host === id, lastHb: Date.now(), name: clip(u.query.nm, 30) || undefined, pf: u.query.pf === 'apk' ? 'apk' : 'web', ip: ipOf(req) });
    if (old && old !== res) { try { old.write('retry: 600000\n\n'); old.end(); } catch (e) {} }   /* نفس اللاعب رجع: نقفل الاتصال القديم بدون ما نعتبره طلع */
    const ping = setInterval(() => { try { res.write(':ping\n\n'); } catch (e) {} }, 10000);
    res.on('close', () => {
      clearInterval(ping);
      if (r.clients.get(id) !== res) return;                      /* اتصال قديم انستبدل: لا تبلّغ أحد إنه طلع */
      const hh = r.hb.get(id);
      r.clients.delete(id); r.hb.delete(id);
      if (hh && hh.hbs && !hh.gone) { r.gs.add(id); const gm = { m: 'ev', ev: 'gone', id: id, pz: (r.host === id && r.hpz) ? 1 : 0 }; r.clients.forEach(cr => sendSSE(cr, gm)); vmEv(r, gm); }
      if (epid) { const pp = players.get(epid); if (pp && pp.id === id && pp.room === code) { pp.room = ''; pp.host = false; } }
      const left = { m: 'ev', ev: 'left', id: id };
      r.clients.forEach(cr => sendSSE(cr, left));
      vmEv(r, { m: 'ev', ev: 'left', id: id });
      if (!r.clients.size) {
        if (r.vm) r.vm.setEmpty(true);
        if (r.delT) clearTimeout(r.delT);
        /* فيه لعبة محفوظة: الغرفة تبقى 5 دقايق، وإلا دقيقة */
        r.delT = setTimeout(() => {
          if (rooms.get(code) === r && !r.clients.size) { vmKill(r); rooms.delete(code); }
        }, (r.keep || r.vm) ? 300000 : 60000);
      }
    });
    return;
  }

  /* استقبال البلاغات والاقتراحات من اللعبة */
  if (u.pathname === '/api/report' && req.method === 'POST') {
    const send = (code, obj) => { try { res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS)); res.end(JSON.stringify(obj)); } catch (e) {} };
    let body = '', big = false;
    req.on('data', d => { body += d; if (body.length > 8000) { big = true; req.destroy(); } });
    req.on('end', () => {
      try {
        if (big) return send(413, { ok: false, error: 'too_big' });
        let m; try { m = JSON.parse(body || '{}'); } catch (e) { return send(400, { ok: false, error: 'bad_json' }); }
        const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'x').split(',')[0].trim();
        if (!reportAllowed(ip)) return send(429, { ok: false, error: 'rate_limited' });
        const type = m.type === 'suggestion' ? 'suggestion' : (m.type === 'problem' ? 'problem' : '');
        const message = clip(m.message, 1000);
        if (!type) return send(400, { ok: false, error: 'bad_type' });
        if (message.length < 3) return send(400, { ok: false, error: 'empty_message' });
        const name = clip(m.playerName, 40) || 'غير معروف';
        const lines = [
          '📩 بلاغ جديد من لعبة المجابيد',
          '',
          '👤 اللاعب: ' + name,
          (cleanPid(m.pid) ? '🆔 رقم اللاعب: ' + cleanPid(m.pid) : ''),
          '📌 النوع: ' + (type === 'problem' ? 'مشكلة 🐞' : 'اقتراح 💡'),
          '📱 الإصدار: ' + (clip(m.ver, 20) || '-') + ' | ' + (clip(m.platform, 20) || '-'),
          (clip(m.room, 10) ? '🔑 الغرفة: ' + clip(m.room, 10) : ''),
          '',
          '💬 الرسالة:',
          message
        ].filter((x, i, a) => !(x === '' && a[i - 1] === ''));
        tgSend(lines.join('\n'), (err) => {
          if (err) { console.error('report failed:', err.message); return send(err.message === 'not_configured' ? 503 : 502, { ok: false, error: err.message === 'not_configured' ? 'not_configured' : 'send_failed' }); }
          send(200, { ok: true });
        });
      } catch (e) { console.error('report error:', e.message); send(500, { ok: false, error: 'server_error' }); }
    });
    return;
  }

  if (u.pathname === '/send' && req.method === 'POST') {
    let body = '';
    let big = false;
    req.on('data', d => { body += d; if (body.length > 300000) { big = true; req.destroy(); } });
    req.on('end', () => {
      if (big) { try { res.writeHead(413); } catch (e) {} return; }
      let m;
      try { m = JSON.parse(body || '{}'); } catch (e) { res.writeHead(400); return res.end('bad json'); }
      /* b47: ننظف الرسالة عشان ما أحد يحط كود في اسمه أو صورته */
      m = cleanDeep(m, 0);
      const code = String(u.query.room || '').trim();
      const to = String(u.query.to || '*');
      const from = String(u.query.id || 'x');
      m.from = from;
      const r = rooms.get(code);
      if (!r) { res.writeHead(404); return res.end('no room'); }
      if (!tkOk(r, from, u.query.tk)) { res.writeHead(403, CORS); return res.end('bad token'); }
      if (to === '@') {
        if (m.m === 'keep' && r.clients.has(from)) {
          const ep = +m.ep || 0;
          if (ep >= r.kep) { r.kep = ep; r.keep = m.d || null; if (r.kclaim && r.kclaim.id === from) r.kclaim = null; }
        }
        res.writeHead(200, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, CORS));
        return res.end('ok');
      }
      if (r.vm && (to === '*' || to === r.vm.vid)) r.vm.recv(m);
      r.clients.forEach((cr, cid) => {
        if (to === '*' ? cid !== from : cid === to) sendSSE(cr, m);
      });
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, CORS));
      return res.end('ok');
    });
    return;
  }

  res.writeHead(404);
  res.end('not found');
});

/* مهم لـ Render: الوسيط عندهم يعيد استخدام الاتصالات، والقيمة الافتراضية (5 ثواني) تسبب قطع وأخطاء عشوائية */
process.on('uncaughtException', (e) => console.log('uncaught: ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => console.log('unhandled: ' + (e && e.stack || e)));
server.keepAliveTimeout = 120000;
server.headersTimeout = 125000;
server.requestTimeout = 0;

server.listen(PORT, '0.0.0.0', () => {
  if (!fs.existsSync(path.join(__dirname, 'majabeed.apk'))) console.log('تنبيه: majabeed.apk غير موجود، رابط /majabeed.apk ما راح يشتغل');
  console.log('Majabeed server running on http://0.0.0.0:' + PORT);
  console.log('Open http://<this-pc-ip>:' + PORT + '/ on the same Wi-Fi');
});
