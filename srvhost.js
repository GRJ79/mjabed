/* مضيف السيرفر: يشغّل كود المضيف حق اللعبة نفسه داخل بيئة معزولة لكل غرفة
   - كل اللاعبين (حتى صاحب الغرفة) يصيرون ضيوف يرسلون حركاتهم للسيرفر
   - القوانين والبوتات والعبقري هي نفسها اللي في ملف اللعبة بالضبط */
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

let GAME = null;
function loadGame() {
  if (GAME) return GAME;
  const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'srvgame.json'), 'utf8'));
  GAME = { build: j.build, scripts: j.scripts.map((s, i) => new vm.Script(s, { filename: 'game' + i + '.js' })) };
  return GAME;
}

/* عنصر وهمي يبلع أي استخدام للشاشة (getElementById, style, innerHTML ...) */
function dummy() {
  let p;
  const f = function () {};
  p = new Proxy(f, {
    get(t, k) {
      if (k === 'then') return undefined;
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'length' || k === 'offsetWidth' || k === 'offsetHeight' || k === 'clientWidth' || k === 'clientHeight' || k === 'scrollTop' || k === 'scrollHeight') return 0;
      if (k === 'value' || k === 'textContent' || k === 'innerHTML' || k === 'innerText' || k === 'className' || k === 'id') return '';
      if (k === 'hidden') return false;
      if (k === 'children' || k === 'childNodes') return [];
      return p;
    },
    set() { return true; },
    apply() { return p; },
    construct() { return p; },
    has() { return true; },
    deleteProperty() { return true; },
  });
  return p;
}

/* المضيف الجديد: room = كود الغرفة، cfg = إعدادات اللوبي، out(m,to) = يرسل للاعبين */
function createHost(code, cfg, out, log) {
  const G = loadGame();
  const timers = new Set();
  let dead = false;
  const L = log || (() => {});
  const guard = (fn) => function () { if (dead) return; try { return fn.apply(this, arguments); } catch (e) { L('timer error: ' + (e && e.stack || e)); } };
  const wrapTimer = (setF, clearF, repeat) => [
    (fn, ms) => {
      if (typeof fn !== 'function') return 0;
      const a = Array.prototype.slice.call(arguments, 2);
      const h = setF(guard(() => { if (!repeat) timers.delete(h); fn.apply(null, a); }), ms);
      timers.add(h);
      return h;
    },
    (h) => { if (h) { clearF(h); timers.delete(h); } },
  ];
  const [sT, cT] = wrapTimer(setTimeout, clearTimeout, false);
  const [sI, cI] = wrapTimer(setInterval, clearInterval, true);
  const store = new Map();
  const doc = dummy();
  const ctx = {
    console: { log() {}, warn() {}, error(e) { L('game console: ' + e); }, info() {} },
    setTimeout: sT, clearTimeout: cT, setInterval: sI, clearInterval: cI,
    requestAnimationFrame: (f) => sT(() => f(performance.now()), 50), cancelAnimationFrame: cT,
    requestIdleCallback: (f) => sT(f, 1),
    queueMicrotask: (f) => queueMicrotask(guard(f)),
    performance: { now: () => performance.now() },
    Date, Math, JSON, Promise, Array, Object, String, Number, Boolean, Set, Map, WeakMap, WeakSet, Symbol, RegExp, Error, TypeError, Proxy, Reflect, Intl, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI, escape, unescape, URL, URLSearchParams,
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    TextEncoder, TextDecoder, AbortController,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: doc,
    navigator: { onLine: true, userAgent: 'majabeed-server', language: 'ar', vibrate() {}, clipboard: dummy(), serviceWorker: undefined, share: undefined },
    location: { href: 'https://server/', search: '', hash: '', hostname: 'server', origin: 'https://server', pathname: '/', protocol: 'https:', reload() {}, replace() {} },
    history: { pushState() {}, replaceState() {}, back() {}, state: null },
    screen: { width: 400, height: 860, orientation: dummy() },
    innerWidth: 400, innerHeight: 860, devicePixelRatio: 1,
    visualViewport: dummy(),
    getComputedStyle: () => ({ display: 'none', getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}), text: () => Promise.resolve('') }),
    EventSource: function () { return dummy(); },
    Audio: function () { return dummy(); }, AudioContext: undefined, webkitAudioContext: undefined,
    Image: function () { return dummy(); },
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    ResizeObserver: function () { return { observe() {}, disconnect() {} }; },
    IntersectionObserver: function () { return { observe() {}, disconnect() {} }; },
    CustomEvent: function () { return dummy(); }, Event: function () { return dummy(); },
    alert() {}, confirm: () => false, prompt: () => null, open() {}, close() {}, focus() {}, scrollTo() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, postMessage() {},
    Capacitor: undefined,
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx; ctx.top = ctx; ctx.parent = ctx;
  vm.createContext(ctx);

  /* نشغل سكربتات اللعبة بالترتيب، وأي خطأ في سكربت ما يوقف الباقي (زي المتصفح) */
  G.scripts.forEach((s, i) => { try { s.runInContext(ctx, { timeout: 5000 }); } catch (e) { L('script ' + i + ': ' + (e && e.message)); } });

  ctx.__out = (m, to) => { if (!dead) out(m, to); };
  ctx.__log = L;
  ctx.__cfg = cfg;
  const boot = new vm.Script(BOOT, { filename: 'srvboot.js' });
  boot.runInContext(ctx, { timeout: 5000 });

  return {
    vid: cfg.vid,
    build: G.build,
    recv(m) { if (dead) return; try { ctx.__recv(m); } catch (e) { L('recv error: ' + (e && e.stack || e)); } },
    setEmpty(b) { if (dead) return; try { ctx.__empty(!!b); } catch (e) { L('empty error: ' + e); } },
    info() { if (dead) return null; try { return ctx.__info(); } catch (e) { return null; } },
    _ctx: ctx,
    destroy() { dead = true; timers.forEach((h) => { clearTimeout(h); clearInterval(h); }); timers.clear(); },
  };
}

/* يشتغل داخل بيئة اللعبة: يحولها لمضيف سيرفر */
const BOOT = `(function(){
var C=__cfg;var me=(C.mem||{})[(C.slots||[])[0]]||{name:'لاعب',av:0};NM=me.name;AV=me.av||0;
/* الإرسال: كل رسالة تطلع للاعبين عن طريق السيرفر */
window.NOSRV=1;snd=function(m,to,ka){m.from=NET.id;__out(m,to||'*')};
/* الرسم: ما فيه شاشة، نرسل الحالة بس */
render=function(){if(!S)return;S.an=0;bc();if(S.over){try{pickRes()}catch(e){}}};
bkTick=function(){};window.keepSend=function(){};
conn=function(){};reconn=function(){};hbPing=function(){};resyncNow=function(){};
try{netWatch=function(){}}catch(e){}
load=function(sec,cb){setTimeout(function(){cb&&cb()},30)};
go=function(){NET.hm[0]=NET.slots[0];NS[0]=N[0]=me.name;AVO[0]=avs(me.av||0);sendStart(NET.slots[0],0);init()};
showToast=function(){};say=function(t){try{snd({m:'ev',k:'say',a:t},'*')}catch(e){}};
startResults=function(){};recGame=function(){};saveGame=function(){};clearSave=function(){};
/* مقعد 0 صار لاعب عن بعد مثل الباقين */
isHumanSeat=function(t){return !!(NET.hm&&NET.hm[t]!=null)};
NET.id=C.vid;NET.room=C.room;NET.role='h';NET.ep=(C.ep||1);NET.sq=0;NET.seen={};NET.admin=C.admin;NET.srvh=1;
NET.mem=C.mem||{};NET.slots=C.slots||[null,null,null,null];NET.specs=C.specs||[null,null,null,null];NET.pnd=[];
NET.lv=C.lv==null?1:C.lv;NET.rules=C.rules||null;if(C.tn)RULES.tn=C.tn.slice();

/* المضيف: يبقى مضيف لو طلع من التطبيق أو طفى الشاشة وهو بالغرفة. تنتقل بس لو:
   ضغط خروج من الغرفة (على طول)، أو انقطع نته (15 ثانية)، أو قفل اللعبة، أو الغرفة فضت ورجع غيره (على طول) */
var ADMK='',DN=0,DA='',NOGR=0;
function con(id){return C.alive?!!C.alive(id):true}
function inR(id){return !!id&&!!NET.mem[id]&&!NET.mem[id].bye&&(slotOf(id)!=null||NET.specs.indexOf(id)>=0)}
function admPick(){var a=NET.admin,i,id;if(DA!==a){DA=a;DN=0}
 if(inR(a)){if(con(a)){DN=0;NOGR=0;return a}
  if(!DN)DN=Date.now();
  var g=NOGR?0:(C.bg&&C.bg(a))?(C.open(a)?300000:45000):(S&&S.over?60000:15000);
  if(Date.now()-DN<g)return a}
 for(i=0;i<4;i++){id=NET.slots[i];if(id!==a&&inR(id)&&con(id)){NOGR=0;return id}}
 for(i=0;i<4;i++){id=NET.specs[i];if(id!==a&&inR(id)&&con(id)){NOGR=0;return id}}
 return a}
/* نبلغ الكل مين المضيف وهل اللعبة موقفة، عشان أزرار الاستئناف تطلع عند الصح */
function hst(to){var a=NET.admin;snd({m:'hst',a:a||'',nm:a&&NET.mem[a]?NET.mem[a].name:'',pz:(PZ&&!EPZ)?1:0,lv:NET.lv},to||'*')}
function admPush(force){var a=admPick();if(a!==NET.admin){if(NET.admin)snd({m:'admi',admin:0},NET.admin);NET.admin=a;force=1;snd({m:'admi',admin:1},a);hst();setTimeout(function(){try{offPush();bc()}catch(e){}},100)}
 if(!a)return;
 var d={m:'admi',admin:1,pnd:(NET.pnd||[]).map(function(id){return {id:id,name:NET.mem[id]?NET.mem[id].name:''}}),
  specs:NET.specs.filter(Boolean).map(function(id){return {id:id,name:NET.mem[id]?NET.mem[id].name:''}}),
  seats:[0,1,2,3].map(function(l){return {l:l,name:NS[l],human:NET.hm[l]!=null,adm:NET.slots[l]===a?1:0,off:!!(S&&S.off&&S.off[l])}})};
 var k=JSON.stringify(d);if(!force&&k===ADMK)return;ADMK=k;snd(d,a)}
window.admPush=admPush;
setInterval(function(){try{if(admPick()!==NET.admin)admPush(1)}catch(e){}},2000);
var _am9=addMem;addMem=function(id){var r=_am9.apply(this,arguments);[60,700,2200].forEach(function(d,k){setTimeout(function(){try{if(k<2)admPush(1);if(k)hst(id)}catch(e){}},d)});return r};
var _bc0=bc0;bc0=function(){_bc0.apply(this,arguments);try{admPush()}catch(e){}};
/* الخروج: نعطي المشرفية لغيره */
var _mg=memGone;memGone=function(id){var r=_mg.apply(this,arguments);if(id===NET.admin)setTimeout(function(){admPush(1)},50);return r};
/* الأوامر الخاصة بالسيرفر */
var EPZ=0;
window.__recv=function(m){
 if(m&&m.m=='adm'){
  var isA=m.from===NET.admin;
  if(m.a=='resume'){if(PZ&&(isA||EPZ)){EPZ=0;PZ=0;try{pzv(0)}catch(e){}snd({m:'pzs',v:0},'*')}return}
  if(!isA)return;
  if(m.a=='pause'){if(!PZ){PZ=1;snd({m:'pzs',v:1},'*');if(NET.pzAsk){snd({m:'pza',v:1},NET.pzAsk);NET.pzAsk=null}}return}
  if(m.a=='deny'){var who=m.id||NET.pzAsk;if(who)snd({m:'pza',v:0},who);NET.pzAsk=null;return}
  if(m.a=='promote'&&typeof placeIn=='function'){if(placeIn(m.id,+m.l)===0){admPush(1);return}setTimeout(function(){admPush(1)},300);return}
  if(m.a=='toSpec'&&typeof toSpec=='function'){toSpec(m.id);setTimeout(function(){admPush(1)},300);return}
  if(m.a=='rematch'&&S&&S.over){rematch();setTimeout(function(){admPush(1)},500);return}
  if(m.a=='info'){admPush(1);return}
  return}
 /* طلب إيقاف: يوصل المشرف كإشعار، واللعب يكمل */
 if(m&&m.m=='pzq'){if(PZ)return;if(m.from===NET.admin){PZ=1;snd({m:'pzs',v:1},'*');return}
  NET.pzAsk=m.from;var nm=NET.mem[m.from]?NET.mem[m.from].name:(m.nm||'لاعب');if(NET.admin)snd({m:'pzask',id:m.from,nm:nm},NET.admin);return}
 /* طلع من الغرفة بنفسه (ضغط القائمة) */
 if(m&&m.ev=='bye'){var bm=NET.mem[m.id];if(bm){bm.bye=1;if(S&&S.over)delMem(m.id);setTimeout(function(){admPush(1)},80)}return}
 onm(m)};
/* لو طلع الكل: اللعبة توقف، ولما يرجع أحد تكمل */
window.__empty=function(e){if(e){NOGR=1;if(!PZ){EPZ=1;PZ=1}}else if(EPZ){EPZ=0;PZ=0;snd({m:'pzs',v:0},'*')}};
window.__info=function(){return {on:!!S&&!S.over,over:!!(S&&S.over),di:S?S.di:0,admin:NET.admin,humans:Object.keys(NET.hm).length}};
/* بداية اللعبة: نفس rst حق المضيف + مقعد 0 لصاحب الغرفة */
rst();
setTimeout(function(){admPush(1)},600);
})();`;

module.exports = { createHost, loadGame };
