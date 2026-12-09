'use strict';
// v7.0b (owner, 9 Dec 2026): phone notifications (page side + service worker).
// Runs the REAL public/assets/push.js and the REAL generated sw.js in vm with fake browser parts (permission, service
// worker, Firebase messaging, server calls, storage). On the code before 7.0b these files/hooks do not exist: all fail.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const FILE = path.join(__dirname, '../public/assets/push.js');
const TOKEN = 'fcm_token_' + 'Z'.repeat(60);

class El {
  constructor(tag) { this.tag = tag; this.className = ''; this.style = {}; this.attrs = {}; this.listeners = {}; this.children = []; this.text = ''; this.disabled = false; this.isConnected = true; this.nextSibling = null; this.parentNode = null;
    this.classList = { contains: c => this.className.split(' ').includes(c) }; }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.text = String(v); this.children = []; }
  setAttribute(k, v) { this.attrs[k] = String(v); } addEventListener(t, fn) { this.listeners[t] = fn; } click() { return this.listeners.click?.(); }
  append(...nodes) { this.children.push(...nodes); }
  querySelector(sel) { return this.children.find(c => sel === '.' + c.className) || null; }
  appendChild(c) { const last = this.children[this.children.length - 1]; if (last) last.nextSibling = c; this.children.push(c); c.parentNode = this; return c; }
  insertBefore(c, before) { const i = this.children.indexOf(before); const prev = this.children[i - 1]; if (prev) prev.nextSibling = c; c.nextSibling = before; this.children.splice(i, 0, c); c.parentNode = this; return c; }
}
function load({ permission = 'default', answer = 'granted', supported = true, serverFails = null, tokenValue = TOKEN } = {}) {
  const stored = new Map(), calls = [], logs = [], inits = [], winListeners = {};
  let deleted = 0, asked = 0, releaseAnswer = null, holdAnswer = false;
  const Notification = function () {}; Notification.permission = permission;
  Notification.requestPermission = () => { asked++; const finish = () => { Notification.permission = answer; return answer; }; return holdAnswer ? new Promise(r => { releaseAnswer = () => r(finish()); }) : Promise.resolve(finish()); };
  const registration = { scope: '/employee/' };
  const firebase = { apps: [], messaging() {}, initializeApp(options, name) {
    const app = { name, options, messaging: () => ({ async getToken(o) { inits.push({ vapidKey: o.vapidKey, reg: o.serviceWorkerRegistration }); return tokenValue; }, async deleteToken() { deleted++; return true; } }) };
    firebase.apps.push(app); return app; } };
  const window = { firebase, BASMA_CONFIG: { firebase: { projectId: 'p', apiKey: 'k', appId: '1:25739438341:web:abc' } },
    Basma: { async call(name, data) { calls.push({ name, data }); if (serverFails) throw Object.assign(new Error('x'), { code: serverFails }); return { ok: true, enabled: true }; } },
    addEventListener(t, fn) { (winListeners[t] ||= []).push(fn); } };
  if (supported) { window.Notification = Notification; window.PushManager = function () {}; }
  const localStorage = { getItem: k => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)), removeItem: k => stored.delete(k) };
  const document = { createElement: tag => new El(tag), createTextNode: t => ({ textContent: t }), head: { appendChild() { throw Error('SDK must not be fetched when already loaded'); } } };
  const navigator = supported ? { serviceWorker: { ready: Promise.resolve(registration) } } : {};
  const context = { window, document, navigator, localStorage, crypto: globalThis.crypto, TextEncoder, Uint8Array, Promise, Set, Map, Array, String, Number, Object, Error, Date, setTimeout, clearTimeout,
    console: { warn: (...a) => logs.push(a), log: (...a) => logs.push(a), error: (...a) => logs.push(a) } };
  vm.runInNewContext(read('public/assets/push.js'), context, { filename: FILE });
  return { api: window.BasmaPush, stored, calls, logs, inits, registration, firebase, Notification,
    get deleted() { return deleted; }, get asked() { return asked; }, hold() { holdAnswer = true; }, release: () => releaseAnswer(),
    emit: t => (winListeners[t] || []).forEach(fn => fn()), container: () => new El('div') };
}
const settle = () => new Promise(r => setTimeout(r, 20));

test('tap to turn on: asks permission, gets the address with the Basma web-push key, stores it on the SERVER only; button locked while pending', async () => {
  const t = load(); t.hold();
  const box = t.container(), button = t.api.mount(box), status = box.children[1];
  assert.equal(button.textContent, '📲 تفعيل إشعارات الهاتف');
  button.click(); await settle();
  assert.equal(button.disabled, true, 'locked while waiting'); assert.match(button.textContent, /لحظة/);
  button.click(); await settle(); assert.equal(t.asked, 1, 'a second tap while pending does nothing');
  t.release(); await settle();
  assert.equal(t.inits.length, 1); assert.equal(t.inits[0].vapidKey, 'BLVX1P0SzyMlq9ObZGMcZQyjh5hbzgnI6VZHcBk9CxObauJd-E8HCdajPL8P5Mouv8UmQugQeSXo1CdKs4ZVnl4'); assert.equal(t.inits[0].reg, t.registration);
  assert.equal(t.firebase.apps[0].options.messagingSenderId, '25739438341', 'sender id from appId');
  assert.equal(JSON.stringify(t.calls), JSON.stringify([{ name: 'registerPush', data: { token: TOKEN } }]));
  assert.equal(t.stored.get('basma_push_on'), '1');
  assert.ok(![...t.stored.values()].some(v => v.includes(TOKEN.slice(0, 20))), 'the address itself is never kept on the phone');
  assert.ok(!JSON.stringify(t.logs).includes(TOKEN.slice(0, 20)), 'never in the console');
  assert.equal(button.disabled, false); assert.match(button.textContent, /مفعّلة/); assert.match(status.textContent, /حتى والتطبيق مغلق/);
});

test('blocked or dismissed permission: clear Arabic help with the code in small text, nothing sent', async () => {
  for (const [answer, code, words] of [['denied', 'push/denied', /إعدادات الهاتف/], ['default', 'push/dismissed', /السماح/]]) {
    const t = load({ answer }); const box = t.container(), button = t.api.mount(box);
    await button.click(); await settle();
    assert.equal(t.calls.length, 0); assert.equal(t.stored.get('basma_push_on'), undefined);
    const status = box.children[1]; assert.match(status.textContent, words); assert.equal(status.children.at(-1).tag, 'small'); assert.equal(status.children.at(-1).textContent, `(${code})`);
  }
  const blocked = load({ permission: 'denied' }); const box = blocked.container(), button = blocked.api.mount(box);
  assert.match(button.textContent, /محظورة/); button.click(); await settle();
  assert.equal(blocked.asked, 0, 'already blocked: explains instead of asking'); assert.match(box.children[1].textContent, /push\/denied/);
});

test('unsupported browser: the button says so and is disabled; a server error is shown, never silent', async () => {
  const t = load({ supported: false }); const button = t.api.mount(t.container());
  assert.equal(button.disabled, true); assert.match(button.textContent, /غير مدعومة/);
  const f = load({ serverFails: 'functions/resource-exhausted' }); const box = f.container(), b2 = f.api.mount(box);
  await b2.click(); await settle();
  assert.match(box.children[1].textContent, /تعذر تغيير إشعارات الهاتف/); assert.match(box.children[1].textContent, /functions\/resource-exhausted/);
  assert.equal(f.stored.get('basma_push_on'), undefined, 'not marked on when the server refused');
});

test('page open: refreshes the server copy at most every 12 h, at once after a new sign-in, and never asks for permission', async () => {
  const t = load({ permission: 'granted' });
  await t.api.enable(); assert.equal(t.calls.length, 1);
  await t.api.refresh(); assert.equal(t.calls.length, 1, 'fresh: no call');
  t.emit('basma-signed-in'); await t.api.refresh();
  assert.equal(t.calls.length, 2, 're-registered after a new sign-in'); assert.equal(t.calls[1].name, 'registerPush');
  t.stored.set('basma_push_at', String(Date.now() - 13 * 3600000)); t.emit('basma-signed-in'); t.stored.set('basma_push_at', String(Date.now() - 13 * 3600000));
  await t.api.refresh(); assert.equal(t.calls.length, 3, 'older than 12 h: refreshed');
  assert.equal(t.asked, 0, 'refresh never asks');
  const off = load({ permission: 'granted' }); await off.api.refresh(); assert.equal(off.calls.length, 0, 'never turned on: nothing');
});

test('turn off and logout remove this phone from the server and from Firebase', async () => {
  const t = load({ permission: 'granted' });
  const box = t.container(), button = t.api.mount(box);
  await t.api.enable(); await button.click(); await settle();
  assert.equal(JSON.stringify(t.calls.at(-1)), JSON.stringify({ name: 'unregisterPush', data: { token: TOKEN } })); assert.equal(t.deleted, 1);
  assert.equal(t.stored.get('basma_push_on'), undefined); assert.match(button.textContent, /تفعيل/);
  const l = load({ permission: 'granted' }); await l.api.enable();
  await l.api.beforeLogout();
  assert.equal(JSON.stringify(l.calls.at(-1)), JSON.stringify({ name: 'unregisterPush', data: { token: TOKEN } })); assert.equal(l.deleted, 1);
  const n = load({ permission: 'granted' }); await n.api.beforeLogout(); assert.equal(n.calls.length, 0, 'off: logout sends nothing');
});

test('page hooks: logout waits for the push cleanup before signing out; sign-in re-registers; both apps load push.js and show the button', () => {
  const core = read('public/assets/core.js');
  const logout = core.slice(core.indexOf('async function logout()'), core.indexOf('function clearLocalState'));
  assert.ok(logout.indexOf('BasmaPush?.beforeLogout') > 0 && logout.indexOf('BasmaPush?.beforeLogout') < logout.indexOf('signOut()'), 'cleanup before sign-out');
  assert.match(logout, /setTimeout\(resolve, 3000\)/, 'never blocks logout more than 3 s');
  const login = core.slice(core.indexOf('async function login('), core.indexOf('async function logout()'));
  assert.match(login, /basma-signed-in/);
  for (const page of ['manager', 'employee']) {
    const html = read(`public/${page}/index.html`);
    const sound = html.indexOf('/manager/assets/notify-sound.js'), push = html.indexOf('/manager/assets/push.js'), views = html.indexOf(`/manager/assets/${page}-views.js`);
    assert.ok(sound > 0 && push > sound && views > push, `${page}: push.js after notify-sound.js, before the views`);
    const views2 = read(`public/assets/${page}-views.js`);
    assert.match(views2, /BasmaPush\?\.mount\(/); assert.match(views2, /BasmaPush\?\.refresh\(\)/);
  }
});

function loadSw(page) {
  const listeners = {}, shown = [], focused = [], opened = [];
  let windows = [];
  const self = { addEventListener: (t, fn) => { listeners[t] = fn; }, location: { origin: 'https://x' },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => windows, openWindow: async url => { opened.push(url); }, claim: async () => {} }, skipWaiting: async () => {} };
  vm.runInNewContext(read(`public/${page}/sw.js`), { self, caches: {}, fetch() {}, Request: class {}, Response: class {}, Headers: class {}, URL }, { filename: `${page}/sw.js` });
  const fire = async (type, event) => { let done; event.waitUntil = p => { done = p; }; listeners[type](event); await done; };
  return { listeners, shown, focused, opened, fire, setWindows: w => { windows = w; } };
}

test('service worker: shows the server push as a system notification (generic fallback, safe tag); tapping opens or focuses the app', async () => {
  for (const page of ['manager', 'employee']) {
    const sw = loadSw(page);
    await sw.fire('push', { data: { json: () => ({ data: { title: 'بصمة', body: 'طلب إجازة جديد', kind: 'leave_new', tag: 'basma-leave_new' }, from: '1' }) } });
    assert.equal(sw.shown[0].title, 'بصمة'); assert.equal(sw.shown[0].options.body, 'طلب إجازة جديد'); assert.equal(sw.shown[0].options.tag, 'basma-leave_new');
    assert.equal(sw.shown[0].options.icon, `/${page}/icon-${page}-192.png`); assert.equal(sw.shown[0].options.renotify, true);
    await sw.fire('push', { data: { json: () => ({ data: { tag: '"><img>' } }) } });
    assert.equal(sw.shown[1].options.tag, 'basma'); assert.equal(sw.shown[1].options.body, 'لديك إشعار جديد');
    await sw.fire('push', { data: { json: () => { throw Error('not json'); } } });
    assert.equal(sw.shown.length, 3, 'a broken message still shows a notification (never silent)');
    const close = { closed: 0 }; const notification = { close: () => close.closed++ };
    await sw.fire('notificationclick', { notification }); assert.deepEqual(sw.opened, [`/${page}/`]); assert.equal(close.closed, 1);
    let focusedCount = 0; sw.setWindows([{ url: `https://x/${page}/`, focus: async () => { focusedCount++; } }]);
    await sw.fire('notificationclick', { notification }); assert.equal(focusedCount, 1); assert.equal(sw.opened.length, 1, 'open app is focused, not reopened');
  }
});
