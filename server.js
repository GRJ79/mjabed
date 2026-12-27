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
  '/.well-known/assetlinks.json': ['assetlinks.json', 'application/json; charset=utf-8'],
  '/ads.txt':      ['ads.txt',       'text/plain; charset=utf-8']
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
/* ===== b67: تقارير الأعطال التلقائية =====
   كل عطل جديد يوصل تيليجرام مرة، ولو تكرر يوصل العدد بس (5، 25، 100...). حد أعلى 12 رسالة بالساعة عشان ما يزعج */
const CRASH = new Map(), CRASH_IP = new Map(); let crashHr = 0, crashN = 0;
setInterval(() => { const now = Date.now(); CRASH.forEach((v, k) => { if (now - v.t > 86400000 * 3) CRASH.delete(k); }); CRASH_IP.clear(); }, 3600000).unref();
function crashRoute(req, res) {
  const out = (c) => { try { res.writeHead(c, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS)); res.end('{"ok":' + (c === 200) + '}'); } catch (e) {} };
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'x').split(',')[0].trim(), c = CRASH_IP.get(ip) || 0;
  if (c >= 12) { req.resume(); return out(429); } CRASH_IP.set(ip, c + 1);
  let body = '', big = false; req.on('data', (d) => { if (big) return; body += d; if (body.length > 5000) { big = true; body = ''; } });
  req.on('end', () => {
    if (big) return out(413);
    let m; try { m = JSON.parse(body); } catch (e) { return out(400); }
    if (!m || typeof m !== 'object') return out(400);
    const kind = { js: 'خطأ بالكود', hang: 'اللعبة علقت', kill: 'اللعبة انقفلت فجأة' }[m.k], msg = clip(m.m, 220); if (!kind || !msg) return out(400);
    out(200);
    const key = m.k + '|' + (Math.round(+m.b) || 0) + '|' + msg.replace(/\d+/g, '#').slice(0, 120), now = Date.now();
    if (!CRASH.has(key) && CRASH.size > 400) return;
    const o = CRASH.get(key) || { n: 0, t: 0 }; o.n++; o.t = now; CRASH.set(key, o);
    if ([1, 5, 25, 100, 500].indexOf(o.n) < 0) return;
    if (now - crashHr > 3600000) { crashHr = now; crashN = 0; } if (++crashN > 12) return;
    let w = ''; try { const l = JSON.parse(m.w || '{}'); w = ({ cpu: 'ضد الكمبيوتر', room: 'غرفة أونلاين', lobby: 'انتظار الغرفة', menu: 'القوائم' })[l.w] || clip(l.w, 20); } catch (e) {}
    tgSend(['🚨 تقرير تلقائي: ' + kind + (o.n > 1 ? ' (تكرر ' + o.n + ' مرات)' : ''), '',
      '📱 ' + (clip(m.d, 130) || 'جهاز غير معروف') + (+m.mem ? ' · ذاكرة ' + (+m.mem) : ''),
      '🎮 البناء ' + (Math.round(+m.b) || '-') + ' · ' + ({ play: 'قوقل بلاي', apk: 'هواوي', web: 'المتصفح' }[m.pf] || '-') + (w ? ' · ' + w : ''),
      '👤 ' + (nameOf(m.nm) || '-') + (cleanPid(m.pid) ? ' · ' + cleanPid(m.pid) : '') + (/^\d{4}$/.test(m.rm) ? ' · غرفة ' + m.rm : ''), '',
      '💥 ' + msg, clip(m.s, 700)].filter((x, i) => x !== '' || i === 1 || i === 5).join('\n').slice(0, 3500), () => {});
  });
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
/* الاسم: من حرف إلى 24، أرقام وشرطات مسموحة، بدون رموز تكسر الصفحة ولا حروف مخفية */
const nameOf = (v) => Array.from(String(v == null ? '' : v).normalize('NFC').replace(/[<>&"'`\\]/g, '').replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim()).slice(0, 24).join('').trim();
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
/* نطاق الحظر: 1 أونلاين، 2 بدون نت، 4 مع الكمبيوتر. الحظر القديم = أونلاين بس */
const banW = (b) => (b && +b.w & 7) || 1;
const banOn = (pid) => { const b = banOf(pid); return b && (banW(b) & 1) ? b : null; };
const banInfo = (b) => ({ reason: b.reason || '', until: b.until || 0, w: banW(b) });
const pfOf = (v) => (v === 'apk' || v === 'play') ? v : 'web';   /* apk = ملف APK (هواوي)، play = قوقل بلاي */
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
  usersDirty.forEach((pid) => { const u = users.get(pid); if (u && sent.length < 50) { args.push(pid, JSON.stringify(u, (k, v) => k === '_w' ? undefined : v)); sent.push(pid); } });
  if (!sent.length) return;
  dbCmd(args, (e) => { if (!e) sent.forEach((pid) => usersDirty.delete(pid)); });
}
setInterval(usersFlush, 20000).unref();
/* اللي انحذفت بياناته ما نسجله من جديد (العلامة نفسها ما فيها إلا الرقم) */
const DELD = new Set(), delKey = (pid) => 'mj:x:' + pid;
function isDel(pid, cb) { if (DELD.has(pid)) return cb(true); if (!DB.on) return cb(false); dbCmd(['GET', delKey(pid)], (e, v) => { if (!e && v) DELD.add(pid); cb(!e && !!v); }); }
function recordUser(p) {
  if (!p || !p.pid || DELD.has(p.pid)) return;
  const now = Date.now();
  let u = users.get(p.pid);
  if (!u) { u = { n: '', pf: p.pf || 'web', f: now, l: now }; users.set(p.pid, u); usersDirty.add(p.pid); }
  if (p.name && p.name !== u.n) { u.n = p.name; usersDirty.add(p.pid); }
  if (p.pf && p.pf !== u.pf) { u.pf = p.pf; usersDirty.add(p.pid); }
  if (p.loc) { const w = JSON.stringify(p.loc); if (w !== u._w) { u._w = w; u.w = p.loc; usersDirty.add(p.pid); } }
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
/* رقم اللاعب → آخر غرفة */
const LASTR = new Map();
function lastSet(pid, code, id) { if (!pid || !code) return; LASTR.delete(pid); LASTR.set(pid, { code, id, t: Date.now() }); if (LASTR.size > 20000) LASTR.delete(LASTR.keys().next().value); }

/* ---- بيانات اللاعبين الدائمة: mj:p:<الرقم> = {n, av, st, h, t}. تنحذف لحالها بعد سنة بدون لعب ---- */
const PROF_TTL = 31536000, STK = ['gp', 'w', 'l', 't', 'big', 'best', 'ic', 'rate', 'fav'];
const DEV_TTL = 63072000, devKey = (d) => 'mj:d:' + crypto.createHash('sha256').update('mjd|' + d).digest('hex').slice(0, 40);
const profKey = (pid) => 'mj:p:' + pid, profHash = (tk) => crypto.createHash('sha256').update('mjp|' + tk).digest('hex').slice(0, 40);
const profHit = new Map(), DELREQ = new Map();
setInterval(() => { const n = Date.now(); profHit.forEach((v, k) => { if (n - v.t > 60000) profHit.delete(k); }); }, 60000).unref();
function profGet(pid, cb) { dbCmd(['GET', profKey(pid)], (e, v) => { if (e) return cb(e); let o = null; try { o = v ? JSON.parse(v) : null; } catch (x) {} cb(null, o); }); }
function profDel(pid, cb) {
  profGet(pid, (e0, o) => {
    const ks = ['DEL', profKey(pid)]; if (o && /^mj:d:[0-9a-f]{40}$/.test(o.d || '')) ks.push(o.d);
    dbCmd(ks, (e) => { if (e) return cb(e); users.delete(pid); usersDirty.delete(pid); FORCE.delete(pid); DELD.add(pid); dbCmd(['SET', delKey(pid), '1', 'EX', String(PROF_TTL)], () => {}); dbCmd(['HDEL', 'mj:users', pid], (e2) => cb(e2)); TOP.delete(pid); topC.t = 0; dbCmd(['HDEL', 'mj:top', pid], () => {}); });
  });
}
/* لو الأدمن بدل بيانات لاعب: جواله لازم يسحب الجديدة قبل ما يرفع أي شي */
const FORCE = new Map();
/* سجل مباريات اللاعب (آخر 40): النوع والمستوى والنتيجة ومين لعب معه */
function cleanM(a) {
  const n = (x, m) => Math.max(-99999, Math.min(m || 99999, Math.round(+x || 0))), nm = (x) => nameOf(x);
  return (Array.isArray(a) ? a : []).slice(0, 40).map((h) => h && typeof h === 'object' ? {
    d: Math.max(0, Math.min(Date.now() + 86400000, Math.round(+h.d || 0))), k: h.k === 'r' ? 'r' : h.k === 'c' ? 'c' : '', lv: h.lv == null ? null : n(h.lv, 4), mode: h.mode ? 1 : 0, vs: h.vs == 1 ? 1 : 2,
    a: n(h.a), b: n(h.b), big: n(h.big), dur: n(h.dur), rm: /^\d{4}$/.test(h.rm || '') ? h.rm : '',
    tn: (Array.isArray(h.tn) ? h.tn : []).slice(0, 2).map(nm), nm: (Array.isArray(h.nm) ? h.nm : []).slice(0, 4).map(nm), bt: (Array.isArray(h.bt) ? h.bt : []).slice(0, 4).map((x) => x ? 1 : 0) } : null).filter(Boolean);
}
const cleanX = (x) => typeof x === 'string' && /^[A-Za-z0-9+/=]{0,1600}$/.test(x) ? x : '';
/* اخوياي: ملخص كل خوي لعب معه (بدون صور): [الاسم، الأقيام، فاز، خسر، تعادل، فريق، فازوا سوا، آخر مرة، الصورة] */
function cleanK(o) {
  const r = {}; if (!o || typeof o !== 'object' || Array.isArray(o)) return r;
  Object.keys(o).slice(0, 60).forEach((k) => { const v = o[k], kk = nameOf(k).slice(0, 25); if (!kk || kk === '__proto__' || !Array.isArray(v)) return;
    const n = (x, m) => Math.max(-1, Math.min(m, Math.round(+x || 0))); r[kk] = [nameOf(v[0])].concat(v.slice(1, 7).map((x) => n(x, 99999)), n(v[7], Date.now() + 86400000), n(v[8], 99)); });
  return r;
}
const profOut = (o) => ({ n: o.n, av: o.av, st: o.st, m: o.m || [], x: o.x || '', f: o.f || 0, k: o.k || {} });
/* ---- لوحة الصدارة: كل لاعب حاط اسم ولعب 5 أقيام وفوق. الترتيب بالأكثر فوز ----
   mj:top = الرقم → [الاسم، رقم الصورة، الفوز، الأقيام]. صور المعرض ما تنعرض للناس، يطلع بدالها أول حرف */
const TOP = new Map(); let topOk = false, topC = { t: 0 };
function topRow(o) { const st = (o && o.st) || {}, n = nameOf(o && o.n), gp = Math.round(+st.gp || 0), w = Math.round(+st.w || 0);
  return n && n !== 'لاعب' && n !== 'أنت' && gp >= 5 && w >= 0 && w <= gp ? [n, typeof o.av === 'number' ? o.av : -1, w, gp] : null; }
function topSet(pid, o) {
  if (!topOk) return; const r = topRow(o), a = TOP.get(pid), j = r && JSON.stringify(r);
  if (r) { if (a && JSON.stringify(a) === j) return; TOP.set(pid, r); dbCmd(['HSET', 'mj:top', pid, j], () => {}); }
  else if (a) { TOP.delete(pid); dbCmd(['HDEL', 'mj:top', pid], () => {}); }
}
function topLoad() {
  if (!DB.on) return;
  if (!usersLoaded) return setTimeout(topLoad, 1500).unref();
  dbCmd(['HGETALL', 'mj:top'], (e, arr) => {
    if (e) return setTimeout(topLoad, 20000).unref();
    for (let i = 0; i + 1 < (arr || []).length; i += 2) { try { const v = JSON.parse(arr[i + 1]); if (Array.isArray(v) && v.length === 4) TOP.set(arr[i], v); } catch (x) {} }
    topOk = true; if (TOP.size) return;
    /* أول مرة بس: نجمع اللاعبين القدام من بياناتهم المحفوظة، على دفعات */
    const ids = Array.from(users.keys()).filter((p) => /^MJ-[A-Z0-9]{8}$/.test(p));
    (function go() { const b = ids.splice(0, 20); if (!b.length) return;
      dbCmd(['MGET'].concat(b.map(profKey)), (er, vs) => { if (!er) (vs || []).forEach((v, i) => { try { if (v) topSet(b[i], JSON.parse(v)); } catch (x) {} }); setTimeout(go, 400).unref(); }); })();
  });
}
setTimeout(topLoad, 800).unref();
function topRoute(req, res, u) {
  if (!DB.on || !topOk) return jsonOut(res, 200, { ok: false, why: 'db' }, CORS);
  const now = Date.now(), pid = cleanPid(u.query.pid);
  if (now - topC.t > 20000) { const a = []; TOP.forEach((v, k) => { if (!banOf(k)) a.push([k, v]); }); a.sort((x, y) => y[1][2] - x[1][2] || x[1][3] - y[1][3] || (x[1][0] < y[1][0] ? -1 : 1));
    const pos = new Map(); a.forEach((x, i) => pos.set(x[0], i + 1)); topC = { t: now, l: a.slice(0, 100).map((x) => x[1]), n: a.length, pos }; }
  jsonOut(res, 200, { ok: true, l: topC.l, n: topC.n, me: topC.pos.get(pid) || 0 }, CORS);
}
/* الجوال له رقم ثابت ما يتغير لو حذف اللعبة ورجع نزلها (رقم أندرويد، وينحفظ مشفر). نربطه برقم اللاعب عشان ترجع بياناته */
function devRoute(req, res, u) {
  const pid = cleanPid(u.query.pid), tk = cleanTk(u.query.tk), out = (c, o) => jsonOut(res, c, o, CORS);
  if (req.method !== 'POST' || !/^MJ-[A-Z0-9]{8}$/.test(pid) || !tk) return out(400, { ok: false });
  if (!DB.on) return out(200, { ok: false, why: 'db' });
  if (!profRate(ipOf(req))) return out(429, { ok: false });
  readJson(req, (b) => {
    const d = String((b && b.d) || ''); if (!/^[A-Za-z0-9-]{8,64}$/.test(d) || /^0+$/.test(d)) return out(400, { ok: false });
    const k = devKey(d), bad = () => out(200, { ok: false, why: 'db' });
    /* نربط الجوال بالرقم الحالي، بس لو اللي يطلب هو صاحب الرقم */
    const bind = () => profGet(pid, (e, o) => { if (e) return bad(); if (o && o.h && o.h !== profHash(tk)) return out(403, { ok: false }); dbCmd(['SET', k, pid, 'EX', String(DEV_TTL)], (e2) => out(200, { ok: !e2, pid })); });
    dbCmd(['GET', k], (e, old) => {
      if (e) return bad(); old = cleanPid(old);
      if (!old || old === pid || !b.fresh) return bind();
      profGet(old, (e2, o) => {
        if (e2) return bad(); const us = users.get(old);
        if (!o && !us) return bind();
        o = o || { n: us.n || '', av: 0, st: {} }; o.h = profHash(tk); o.t = Date.now(); o.d = k;
        dbCmd(['SET', profKey(old), JSON.stringify(o), 'EX', String(PROF_TTL)], (e3) => { if (e3) return bad(); users.delete(pid); usersDirty.delete(pid); players.delete(pid); dbCmd(['HDEL', 'mj:users', pid], () => {}); out(200, Object.assign({ ok: true, restore: 1, pid: old }, profOut(o))); });
      });
    });
  }, 2000, 1);
}
function profRate(ip) { const h = profHit.get(ip) || { t: Date.now(), n: 0 }; h.n++; profHit.set(ip, h); return h.n <= 120; }
/* وين اللاعب الحين: أي قائمة، أو يلعب وش ومع مين. توصل من كل لاعب فاتح اللعبة حتى لو ما دخل غرفة */
const LOCW = ['load', 'wel', 'menu', 'lobby', 'solo', 'room', 'tut'];
function presRoute(req, res, u) {
  const pid = cleanPid(u.query.pid), out = (c, o) => jsonOut(res, c, o, CORS);
  if (req.method !== 'POST' || !/^MJ-[A-Z0-9]{8}$/.test(pid)) return out(400, { ok: false });
  const h = presHit.get(pid) || { t: Date.now(), n: 0 }; if (Date.now() - h.t > 60000) { h.t = Date.now(); h.n = 0; } h.n++; presHit.set(pid, h); if (h.n > 60) return out(429, { ok: false });
  readJson(req, (b) => {
    if (!b) return out(400, { ok: false });
    const w = LOCW.indexOf(b.w) >= 0 ? b.w : 'menu', loc = { w };
    if (w === 'menu') loc.p = clip(b.p, 14).replace(/[^A-Za-z]/g, '');
    if (w === 'solo' || w === 'room') { loc.lv = b.lv == null ? null : Math.max(0, Math.min(4, Math.round(+b.lv || 0))); loc.md = b.md ? 1 : 0; loc.vs = b.vs == 1 ? 1 : 2; if (b.sp) loc.sp = 1; if (b.ov) loc.ov = 1; }
    if ((w === 'room' || w === 'lobby') && /^\d{4}$/.test(b.rm || '')) loc.rm = b.rm;
    if (w === 'room' || w === 'lobby') loc.wi = (Array.isArray(b.wi) ? b.wi : []).slice(0, 8).map((x) => nameOf(x)).filter(Boolean);
    const add = () => { touch(pid, { name: nameOf(u.query.nm) || undefined, pf: pfOf(u.query.pf), ip: ipOf(req), loc, locT: Date.now(), away: b.bg ? 1 : 0, ver: clip(b.v, 10) });
    out(200, { ok: true, f: FORCE.get(pid) || 0 }); };
    if (usersLoaded && !users.has(pid)) return isDel(pid, (x) => x ? out(200, { ok: true, gone: 1 }) : add());
    add();
  }, 3000, 1);
}
const presHit = new Map(); setInterval(() => { const n = Date.now(); presHit.forEach((v, k) => { if (n - v.t > 120000) presHit.delete(k); }); }, 120000).unref();
const cleanAv = (a) => (typeof a === 'string' && a.length < 40000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(a)) ? a : Math.max(0, Math.min(99, Math.floor(+a) || 0));
function profRoute(req, res, u) {
  const pid = cleanPid(u.query.pid), tk = cleanTk(u.query.tk), out = (c, o) => jsonOut(res, c, o, CORS);
  if (!/^MJ-[A-Z0-9]{8}$/.test(pid) || !tk) return out(400, { ok: false });
  if (!DB.on && u.query.req !== '1') return out(200, { ok: false, why: 'db' });
  const ip = ipOf(req);
  if (!profRate(ip)) return out(429, { ok: false });
  const own = (cb) => profGet(pid, (e, o) => { if (e) return out(200, { ok: false, why: 'db' }); if (o && o.h && o.h !== profHash(tk)) return out(403, { ok: false }); cb(o); });
  if (req.method === 'GET') return own((o) => out(200, o ? Object.assign({ ok: true, has: 1 }, profOut(o)) : { ok: true, has: 0 }));
  if (req.method !== 'POST') return out(405, { ok: false });
  if (u.query.del === '1') return own(() => profDel(pid, (e) => out(200, { ok: !e })));
  /* طلب حذف البيانات: يوصل لصاحب اللعبة على التلجرام بكل معلومات اللاعب */
  if (u.query.req === '1') return readJson(req, (b) => {
    b = b || {}; const now = Date.now(), last = DELREQ.get(pid) || 0;
    if (now - last < 6 * 3600000 || !reportAllowed(ip)) return out(429, { ok: false });
    profGet(pid, (e, o) => {
      if (!e && o && o.h && o.h !== profHash(tk)) return out(403, { ok: false });
      const us = users.get(pid) || {}, st = (o && o.st) || b.st || {}, n0 = (x) => Math.round(+x || 0), av = o ? o.av : b.av;
      const dt = (t) => { try { return t ? new Date(+t).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh', dateStyle: 'medium', timeStyle: 'short' }) : 'غير معروف'; } catch (x) { return 'غير معروف'; } };
      const lines = ['🗑 طلب حذف بيانات من لعبة المجابيد', '', '🆔 رقم اللاعب: ' + pid, '👤 الاسم: ' + (clip((o && o.n) || us.n || b.n, 20) || 'غير معروف'),
        '🖼 الصورة: ' + (typeof av === 'string' || av === -1 ? 'صورة من معرضه' : 'من صور اللعبة رقم ' + (n0(av) + 1)),
        '🎮 المباريات: ' + n0(st.gp) + ' | الفوز: ' + n0(st.w) + ' | الخسارة: ' + n0(st.l) + ' | التصنيف: ' + n0(st.rate),
        '📱 الجهاز: ' + (us.pf === 'play' ? 'قوقل بلاي' : us.pf === 'apk' ? 'ملف APK' : us.pf ? 'متصفح' : 'غير معروف') + ' | الإصدار: ' + (clip(b.ver, 20) || '-'),
        '📅 أول ظهور: ' + dt(us.f), '📅 آخر ظهور: ' + dt(us.l), '💾 بيانات محفوظة: ' + (e ? 'تعذر الفحص' : o ? 'نعم، آخر حفظ ' + dt(o.t) : 'لا'),
        '', 'للحذف: لوحة التحكم، سجل اللاعبين، زر «عرض» جنب رقمه، ثم «حذف بياناته».'];
      tgSend(lines.join('\n'), (er) => { if (er) return out(er.message === 'not_configured' ? 503 : 502, { ok: false }); if (DELREQ.size > 5000) DELREQ.clear(); DELREQ.set(pid, now); out(200, { ok: true }); });
    });
  }, 4000, 1);
  return readJson(req, (b) => {
    if (!b) return out(400, { ok: false });
    own((o) => {
      if (!o) return isDel(pid, (x) => x ? out(200, { ok: false, gone: 1 }) : save(o));
      save(o);
    });
    function save(o) {
      if (o && o.f && +b.f !== o.f) { FORCE.set(pid, o.f); return out(200, { ok: false, force: o.f }); }
      const st = {}; STK.forEach((k) => { const v = +(b.st || {})[k]; if (isFinite(v)) st[k] = Math.max(-1e7, Math.min(1e7, Math.round(v))); });
      const nw = { n: nameOf(b.n), av: cleanAv(b.av), st }; topSet(pid, nw);
      dbCmd(['SET', profKey(pid), JSON.stringify({ n: nw.n, av: nw.av, st, k: b.k ? cleanK(b.k) : (o && o.k) || {}, m: b.m ? cleanM(b.m) : (o && o.m) || [], x: b.x != null ? cleanX(b.x) : (o && o.x) || '', f: (o && o.f) || 0, d: (b.d && /^[A-Za-z0-9-]{8,64}$/.test(b.d)) ? devKey(b.d) : (o && o.d) || '', h: profHash(tk), t: Date.now() }), 'EX', String(PROF_TTL)], (e) => out(200, { ok: !e }));
    }
  }, 90000, 1);
}
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'x').split(',')[0].trim();
/* الغرفة قبل بداية اللعبة: لو المضيف طلع أو قفل اللعبة، تنتقل لأول لاعب متصل. ما تبقى غرفة بدون مضيف */
function lobbyPass(r) {
  if (r.vm || r.keep || !r.host) return false;
  const old = r.host; let id = '';
  r.clients.forEach((cr, k) => { const h = r.hb.get(k); if (!id && k !== old && r.lb.has(k) && h && !h.gone) id = k; });
  if (!id) return false;
  r.host = id; r.hpz = 0; r.lt = 0; r.lx.add(old); r.lx.delete(id);
  r.clients.forEach((cr, k) => { if (k !== old) sendSSE(cr, { m: 'ev', ev: 'lbh', id: id, old: old }); });
  return true;
}
function lobbySweep(r, now) {
  if (r.vm || r.keep || !r.host || !r.clients.size) { r.lt = 0; return; }
  const h = r.hb.get(r.host), open = r.clients.has(r.host);
  if (open && h && !h.gone) { r.lt = 0; return; }
  if (!r.lt) { r.lt = now; return; }
  if (now - r.lt > (r.bg.has(r.host) ? (open ? 300000 : 45000) : 15000)) lobbyPass(r);
}
function roomPresenceSweep() {
  const now = Date.now();
  rooms.forEach((r) => {
    if (!r.hb) return;
    lobbySweep(r, now);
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
    const pAge = p.locT ? now - p.locT : 1e9, inRoom = !!p.room && p.lastHb && age <= GONE_MS;
    const online = inRoom || (pAge < 75000 && !p.away);          /* النسخ القديمة ترسل نبضة الغرفة بس */
    if (online) live++; else if (pAge < 1e9 && !p.room && now - p.seen > 180000) return;
    list.push({ pid: p.pid, name: p.name || '—', pf: p.pf, room: p.room || '', role: p.room ? (p.host ? 'host' : 'player') : '', status: online ? 'online' : (p.away && pAge < 180000) ? 'away' : p.room ? 'offline' : 'idle', loc: p.loc || null, ver: p.ver || '', hbAge: Math.min(p.lastHb ? age : 1e12, pAge) > 1e8 ? null : Math.min(p.lastHb ? age : 1e12, pAge), seen: now - p.seen, ip: p.ip, banned: !!banOf(p.pid) });
  });
  list.sort((a, b) => (a.status === 'online' ? 0 : 1) - (b.status === 'online' ? 0 : 1) || a.seen - b.seen);
  const bl = [];
  bans.forEach((b, pid) => { if (banOf(pid)) bl.push({ pid, name: b.name || '', reason: b.reason, until: b.until, at: b.at, w: banW(b) }); });
  const day = 86400000, ul = []; let ua = 0, up = 0, uw = 0, un = 0, u24 = 0, u7 = 0;
  users.forEach((u, pid) => {
    if (u.pf === 'apk') ua++; else if (u.pf === 'play') up++; else uw++;
    if (now - (u.f || 0) < day) un++;
    if (now - (u.l || 0) < day) u24++;
    if (now - (u.l || 0) < 7 * day) u7++;
    ul.push({ pid, name: u.n || '—', pf: u.pf, f: u.f || 0, l: u.l || 0, w: u.w || null });
  });
  ul.sort((a, b) => b.l - a.l);
  return { users: { total: users.size, apk: ua, play: up, web: uw, new24: un, act24: u24, act7: u7, list: ul.slice(0, 200) }, stats: { players: live, rooms: rms, uptime: Math.floor((now - STARTED_AT) / 1000), server: 'ok', db: { configured: DB.on, ok: DB.ok, err: DB.err } }, players: list, bans: bl };
}
function adminRoute(req, res, u) {
  const p = u.pathname;
  const ip = ipOf(req);
  if (!ADM.on) { res.writeHead(503, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, SEC)); return res.end('لوحة الأدمن غير مفعلة: أضف ADMIN_USERNAME و ADMIN_PASSWORD في إعدادات Render'); }
  if (req.method === 'GET' && (p === '/admin' || p === '/admin/')) {
    const f = path.join(__dirname, 'admin.html');
    if (!fs.existsSync(f)) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('admin.html غير موجود بجانب server.js'); }
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" }, SEC));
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
  if (p === '/admin/api/prof' && req.method === 'GET') {
    return profGet(cleanPid(u.query.pid), (e, o) => jsonOut(res, 200, e ? { ok: false } : { ok: true, has: o ? 1 : 0, n: o && o.n, av: o ? cleanAv(o.av) : 0, st: o && o.st, t: o && o.t, m: (o && o.m) || [], dv: o && o.d ? 1 : 0, un: (users.get(cleanPid(u.query.pid)) || {}).n || '' }));
  }
  /* تبديل بيانات لاعبين: الاسم والصورة والإحصائيات والتصنيف وسجل المباريات. الأرقام ما تتغير */
  if (p === '/admin/api/swap' && req.method === 'POST') {
    return readJson(req, (b) => {
      const x = cleanPid(b && b.a), y = cleanPid(b && b.b), ok = /^MJ-[A-Z0-9]{8}$/;
      if (!ok.test(x) || !ok.test(y) || x === y) return jsonOut(res, 400, { ok: false, error: 'bad_pid' });
      if (!DB.on) return jsonOut(res, 200, { ok: false, error: 'db_not_configured' });
      const bad = () => jsonOut(res, 502, { ok: false, error: 'db_failed' });
      profGet(x, (e, p1) => { if (e) return bad(); profGet(y, (e2, p2) => {
        if (e2) return bad(); const u1 = users.get(x), u2 = users.get(y);
        if ((!p1 && !u1) || (!p2 && !u2)) return jsonOut(res, 404, { ok: false, error: !p1 && !u1 ? 'no_a' : 'no_b' });
        p1 = p1 || { n: u1.n || '', av: 0, st: {} }; p2 = p2 || { n: u2.n || '', av: 0, st: {} };
        const f = Date.now(), mk = (own, d) => ({ n: d.n || '', av: d.av || 0, st: d.st || {}, m: d.m || [], x: own.x || '', d: own.d || '', h: own.h, f, t: f });
        const a1 = mk(p1, p2), a2 = mk(p2, p1);
        dbCmd(['MSET', profKey(x), JSON.stringify(a1), profKey(y), JSON.stringify(a2)], (e3) => {
          if (e3) return bad();
          [x, y].forEach((k) => dbCmd(['EXPIRE', profKey(k), String(PROF_TTL)], () => {})); topSet(x, a1); topSet(y, a2); topC.t = 0;
          FORCE.set(x, f); FORCE.set(y, f); if (FORCE.size > 5000) FORCE.delete(FORCE.keys().next().value);
          [[x, a1], [y, a2]].forEach((z) => { const uu = users.get(z[0]); if (uu) { uu.n = z[1].n; usersDirty.add(z[0]); } const pp = players.get(z[0]); if (pp) pp.name = z[1].n; });
          jsonOut(res, 200, { ok: true });
        });
      }); });
    });
  }
  if (p === '/admin/api/profdel' && req.method === 'POST') {
    return readJson(req, (b) => { const pid = cleanPid(b && b.pid); if (!pid) return jsonOut(res, 400, { ok: false }); profDel(pid, (e) => jsonOut(res, 200, { ok: !e })); });
  }
  if (p === '/admin/api/kick' && req.method === 'POST') {
    return readJson(req, (m) => { const pid = cleanPid(m && m.pid); if (!pid) return jsonOut(res, 400, { ok: false });
      const n = kickPid(pid, { m: 'ev', ev: 'kicked' }); jsonOut(res, 200, { ok: true, kicked: n }); });
  }
  if (p === '/admin/api/ban' && req.method === 'POST') {
    return readJson(req, (m) => {
      const pid = cleanPid(m && m.pid); if (!pid) return jsonOut(res, 400, { ok: false });
      const days = Math.max(0, Math.min(3650, +m.days || 0));
      const pl = players.get(pid);
      const w = (Math.round(+m.w || 0) & 7) || 1;
      const b = { w, reason: clip(m.reason, 200) || 'مخالفة قوانين اللعبة', until: days ? Date.now() + days * 86400000 : 0, at: Date.now(), name: pl ? pl.name : clip(m.name, 40) };
      if (!DB.on) { bans.set(pid, b); if (w & 1) kickPid(pid, { m: 'ev', ev: 'banned', reason: b.reason, until: b.until }); return jsonOut(res, 200, { ok: true, warn: 'db_not_configured' }); }
      dbCmd(['HSET', 'mj:bans', pid, JSON.stringify(b)], (e) => {
        if (e) { DB.ok = false; DB.err = e.message; return jsonOut(res, 502, { ok: false, error: 'db_failed' }); }
        bans.set(pid, b); if (w & 1) kickPid(pid, { m: 'ev', ev: 'banned', reason: b.reason, until: b.until }); jsonOut(res, 200, { ok: true });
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
  if (!r) { r = { clients: new Map(), hb: new Map(), hv: new Set(), bg: new Set(), gs: new Set(), lb: new Set(), lx: new Set(), lt: 0, host: '', hpz: 0, keep: null, kep: -1, kclaim: null, delT: null, tok: new Map() }; rooms.set(code, r); }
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
    mem[k] = { id: k, name: nameOf(m.name) || 'لاعب', av: av, rank: +m.rank || 0 }; });
  if (!mem[id]) return null;
  for (let i = 0; i < 4; i++) { if (slots[i] && !mem[slots[i]]) slots[i] = null; if (specs[i] && !mem[specs[i]]) specs[i] = null; }
  const rr = b.rules || {};
  const rules = { vs: rr.vs == 1 ? 1 : 2, tw: [3, 5, 7].indexOf(+rr.tw) >= 0 ? +rr.tw : 5, H: Math.max(4, Math.min(11, +rr.H || 7)), J: Math.max(0, Math.min(24, +rr.J || 12)), mode: rr.mode ? 1 : 0, tn: [clip((rr.tn || [])[0], 20) || 'فريقنا', clip((rr.tn || [])[1], 20) || 'الخصوم'] };
  const tn = Array.isArray(b.tn) ? [clip(b.tn[0], 20) || rules.tn[0], clip(b.tn[1], 20) || rules.tn[1]] : rules.tn;
  return { vid: 'srv-' + code, room: code, admin: id, lv: [0, 1, 2, 3, 4].indexOf(+b.lv) >= 0 ? +b.lv : 1, mem, slots, specs, rules, tn, ep: 1000 };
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

/* ===== b67: اللعبة صارت على كلاود فلير. الرابط القديم ينقل اللاعب للجديد ومعه اسمه وإحصائياته ورقم الغرفة =====
   رندر يبقى للأونلاين ولوحة الأدمن. لو احتجت ترجع اللعبة هنا: حط بمتغيرات رندر MOVE_OFF = 1 */
const PLAY_SITE = (process.env.PLAY_SITE || 'https://mjabeed.pages.dev').replace(/\/+$/, '');
const MOVE_OFF = process.env.MOVE_OFF === '1';
const GO_PAGE = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="origin"><meta name="robots" content="noindex"><meta name="theme-color" content="#2b0d09"><title>المجابيد</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#2b0d09;color:#fff3da;font:700 20px/1.8 Tahoma,sans-serif;text-align:center}a{display:inline-block;margin-top:14px;padding:12px 34px;border-radius:14px;background:#f6b23c;color:#3a1206;text-decoration:none}</style></head>
<body><div>ننقلك للعبة...<br><a id="a" href="${PLAY_SITE}/play/">افتح المجابيد</a></div><script>
(function(){var o={},n=0,q=/[?&]room=(\\d{4})(&|$)/.exec(location.search),u='${PLAY_SITE}/play/'+(q?'?room='+q[1]:'');
try{'mjn mja mjid mjtk mjpid mjstat mjt mjbs mjcs mjx mjv mjvb mjtut mjwn mjwel mjfr mjpf mjroom mjdv mjnos mjkh'.split(' ').forEach(function(k){var v=localStorage.getItem(k);if(v!=null&&v.length<120000){o[k]=v;n++}});
if(n&&(o.mjn||o.mjstat))u+='#mv='+btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\\+/g,'-').replace(/\\//g,'_')}catch(e){}
document.getElementById('a').href=u;location.replace(u)})()</script></body></html>`;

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

  if (req.method === 'GET' && !MOVE_OFF && (u.pathname === '/' || u.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Majabeed': '1', 'Referrer-Policy': 'origin' });
    return res.end(GO_PAGE);
  }
  if (req.method === 'POST' && u.pathname === '/crash') return crashRoute(req, res);
  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html' || u.pathname === '/game')) {
    const g = gamePath();
    if (!g) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('game html file not found next to server.js');
    }
    return sendGame(req, res, g);
  }

  if (req.method === 'GET' && u.pathname === '/download') {
    /* زر التحديث في نسخة هواوي: ينزل الملف على طول بدون صفحة */
    if (u.query.apk === '1') {
      const to = process.env.APK_URL || (fs.existsSync(path.join(__dirname, 'majabeed.apk')) ? '/majabeed.apk' : '');
      if (to) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); return res.end(); }
    }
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
    return jsonOut(res, 200, b ? { ok: true, banned: !!(banW(b) & 1), w: banW(b), reason: b.reason, until: b.until || 0 } : { ok: true, banned: false, w: 0 }, CORS);
  }

  /* نبضة الحضور: اللعبة ترسلها كل ثانيتين وهي داخل غرفة. انقطاعها = انقطاع النت */
  if (req.method === 'GET' && u.pathname === '/hb') {
    const code = String(u.query.room || '').trim(), id = String(u.query.id || '').trim(), pid = cleanPid(u.query.pid);
    const r = rooms.get(code);
    const b = banOn(pid);
    if (b) return jsonOut(res, 200, { ok: true, v: 2, ban: banInfo(b) }, CORS);
    /* الخروج من الغرفة ينفهم حتى لو قناته انقفلت قبل ما توصل الرسالة */
    if (r && u.query.bye === '1') { if (tkOk(r, id, u.query.tk)) { r.hb.delete(id); r.gs.delete(id); r.bg.delete(id); r.lb.delete(id); vmEv(r, { m: 'ev', ev: 'bye', id: id }); if (r.host === id) lobbyPass(r); } return jsonOut(res, 200, { ok: true, v: 2 }, CORS); }
    if (!r || !r.clients.has(id)) return jsonOut(res, 200, { ok: true, v: 2, room: 0 }, CORS);
    if (!tkOk(r, id, u.query.tk)) return jsonOut(res, 200, { ok: true, v: 2 }, CORS);
    const now = Date.now();
    r.hb.set(id, { t: now, gone: false, hbs: true }); r.hv.add(id);
    if (u.query.bg === '1') r.bg.add(id); else r.bg.delete(id);
    if (u.query.lb === '1') r.lb.add(id);
    lastSet(pid, code, id);
    const isHost = u.query.h === '1';
    /* رجع وهو يحسب نفسه المضيف، والضيافة انتقلت لغيره */
    if (isHost && r.lx.has(id) && r.host !== id) { if (r.clients.has(id)) sendSSE(r.clients.get(id), { m: 'ev', ev: 'lbx', id: r.vm ? r.vm.vid : r.host }); return jsonOut(res, 200, { ok: true, v: 2 }, CORS); }
    if (isHost && !r.vm) {
      r.hpz = u.query.pz === '1' ? 1 : 0;
      if (r.host !== id) { const prev = r.host; r.host = id; if (prev) r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, { m: 'ev', ev: 'nh', id: id }); }); }
    }
    if (r.gs.delete(id)) { r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, { m: 'ev', ev: 'back', id: id }); }); vmEv(r, { m: 'ev', ev: 'back', id: id }); }
    if (pid) touch(pid, { room: code, id: id, host: r.host === id, lastHb: now, name: clip(u.query.nm, 30) || undefined, pf: pfOf(u.query.pf), ip: ipOf(req) });
    return jsonOut(res, 200, { ok: true, v: 2 }, CORS);
  }

  /* اللعبة المحفوظة للغرفة: أول لاعب يرجع يحجزها ويصير المضيف */
  if (req.method === 'GET' && u.pathname === '/keep') {
    const kr = rooms.get(String(u.query.room || '').trim()), kid = String(u.query.id || '').trim();
    if (kr && kr.vm) { const inf = kr.vm.info() || {}; return jsonOut(res, 200, { ok: true, has: inf.on || (inf.over && kr.clients.size) ? 1 : 0, ov: inf.over ? 1 : 0, n: Math.max(1, kr.clients.size), srv: 1 }, CORS); }
    if (kr && !kr.keep && kr.clients.size && !kr.clients.has(kid)) return jsonOut(res, 200, { ok: true, has: 1, n: kr.clients.size, lob: 1 }, CORS);
    if (!kr || !kr.keep) return jsonOut(res, 200, { ok: true, has: 0 }, CORS);
    const now = Date.now(), n = Array.from(kr.clients.keys()).filter(x => x !== kid).length;
    const held = kr.kclaim && kr.kclaim.id !== kid && now - kr.kclaim.t < 20000;
    if (u.query.claim === '1' && kid && !n && !held && tkOk(kr, kid, u.query.tk)) {
      kr.kclaim = { id: kid, t: now };
      return jsonOut(res, 200, { ok: true, has: 1, n: 0, grant: 1, d: kr.keep }, CORS);
    }
    return jsonOut(res, 200, { ok: true, has: 1, n: n, held: held ? 1 : 0, slots: kr.keep.slots || [] }, CORS);
  }

  /* آخر غرفة كان فيها رقم اللاعب: يطلع له زر الرجوع حتى لو قفل اللعبة وشغلها */
  if (req.method === 'GET' && u.pathname === '/last') {
    const e = LASTR.get(cleanPid(u.query.pid)), lr = e && rooms.get(e.code);
    if (!lr || !tkOk(lr, e.id, u.query.tk)) return jsonOut(res, 200, { ok: true, has: 0 }, CORS);
    const inf = lr.vm ? (lr.vm.info() || {}) : null;
    const has = inf ? (inf.on || (inf.over && lr.clients.size)) : (lr.keep || lr.clients.size);
    return jsonOut(res, 200, has ? { ok: true, has: 1, room: e.code } : { ok: true, has: 0 }, CORS);
  }

  /* بيانات اللاعب (الاسم والصورة والإحصائيات) محفوظة في Upstash برقمه، وما تنفتح إلا برقمه السري */
  if (u.pathname === '/prof') return profRoute(req, res, u);
  if (req.method === 'GET' && u.pathname === '/top') return topRoute(req, res, u);
  if (u.pathname === '/dev') return devRoute(req, res, u);
  if (u.pathname === '/pres') return presRoute(req, res, u);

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
      /* b59: المضيف باقي بالغرفة لو طلع من التطبيق بس (bg)، ويفرق عن انقطاع النت */
      cfg.alive = (x) => { const h = r.hb.get(x); return !!h && !h.gone && (r.clients.has(x) || (h.hbs && Date.now() - h.t < 6000)); };  /* نبضة واصلة = رجع، حتى لو قناته لسا تنفتح */
      cfg.open = (x) => r.clients.has(x);
      cfg.bg = (x) => r.bg.has(x);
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
    const epid = cleanPid(u.query.pid), eb = banOn(epid);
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
    /* b59: لو هاللاعب يرسل نبضات، قناة جديدة بدون نبضة بعدها = منقطع (كان ينحسب متصل للأبد) */
    r.hb.set(id, { t: Date.now() + (r.hv.has(id) ? 2500 : 0), gone: false, hbs: r.hv.has(id) });
    r.bg.delete(id); lastSet(epid, code, id);
    if (r.gs.delete(id)) { r.clients.forEach((cr, cid) => { if (cid !== id) sendSSE(cr, { m: 'ev', ev: 'back', id: id }); }); vmEv(r, { m: 'ev', ev: 'back', id: id }); }
    if (epid) touch(epid, { room: code, id: id, host: r.host === id, lastHb: Date.now(), name: clip(u.query.nm, 30) || undefined, pf: pfOf(u.query.pf), ip: ipOf(req) });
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
