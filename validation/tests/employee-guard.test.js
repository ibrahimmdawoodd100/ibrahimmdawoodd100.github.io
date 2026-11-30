'use strict';
// v6.15 (owner, 30 Nov 2026), from the employee app audit. Runs the REAL page code in node:vm.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { createDom, settle } = require('./fake-dom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// ---- core.js: the check-in sends the position's age; a slow fingerprint step makes it read the position again ----
async function checkinWith({ fingerprintMs = 0, positionAgeMs = 1000 }) {
  let now = 1_000_000; const sent = [], gpsReads = [];
  const handlers = { beginWebAuthn: async () => ({ challengeId: 'ch1', options: { challenge: 'AQID', allowCredentials: [] } }), finishWebAuthn: async () => { now += fingerprintMs; return { proof: 'p1' }; }, recordAttendance: async data => { sent.push(data); return { ok: true, date: '2026-12-01' }; } };
  const auth = { currentUser: { uid: 'u1', getIdToken: async () => {} }, setPersistence: async () => {}, onAuthStateChanged: fn => { queueMicrotask(fn); return () => {}; }, signOut: async () => {} };
  const app = { auth: () => auth, appCheck: () => ({ activate() {} }), functions: () => ({ httpsCallable: name => async data => ({ data: await handlers[name](data) }) }) };
  const firebase = { apps: [], initializeApp: () => app, appCheck: { ReCaptchaEnterpriseProvider: class {} }, auth: { Auth: { Persistence: { LOCAL: 'local', SESSION: 'session' } } } };
  const buf = () => new Uint8Array([1, 2, 3]).buffer, credential = { id: 'cred', rawId: buf(), type: 'public-key', getClientExtensionResults: () => ({}), response: { clientDataJSON: buf(), authenticatorData: buf(), signature: buf(), userHandle: null } };
  const dom = createDom(); const document = Object.assign(dom.document, { visibilityState: 'visible', activeElement: null });
  const window = { BASMA_CONFIG: { firebase: {}, appCheckSiteKey: 'k', region: 'r' }, BASMA_RETRY_DELAY_MS: 5, dispatchEvent() {} };
  const navigator = { credentials: { get: async () => credential, create: async () => credential },
    geolocation: { getCurrentPosition: ok => { gpsReads.push(now); ok({ timestamp: now - positionAgeMs, coords: { latitude: 33.3, longitude: 44.4, accuracy: 12 } }); } } };
  class ClockDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  vm.runInNewContext(read('public/assets/core.js'), { window, firebase, navigator, document, URL, console, atob, btoa, Date: ClockDate, location: { reload() {} }, setTimeout: (fn, ms) => setTimeout(fn, 0), setInterval: () => 0, clearTimeout() {}, CustomEvent: class { constructor(t) { this.type = t; } }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
  await window.Basma.init('employee');
  await window.Basma.attendance('in', { name: 'موقع' }, null);
  return { sent: sent[0], gpsReads };
}
test('check-in sends the position age measured on the phone (fresh position = small age)', async () => {
  const r = await checkinWith({ positionAgeMs: 800 });
  assert.equal(r.sent.location.ageMs, 800); assert.equal(r.sent.location.accuracy, 12); assert.equal(r.gpsReads.length, 1);
});
test('a slow fingerprint step (50 s): the position is read again so the server never gets one older than 60 s', async () => {
  const r = await checkinWith({ fingerprintMs: 50000, positionAgeMs: 500 });
  assert.equal(r.gpsReads.length, 2, 'read again after the fingerprint'); assert.ok(r.sent.location.ageMs <= 1000, `age sent ${r.sent.location.ageMs} ms`);
});

// ---- attendance-clock.js: refreshMs 0 = no timed reload (v6.15 employee page) ----
test('no timed data reload when refreshMs is 0; open + foreground still reload', async () => {
  const intervals = []; let loads = 0;
  const clock = require('../public/assets/attendance-clock');
  const c = clock.controller({ now: () => Date.now(), load: async () => { loads++; return {}; }, render: () => 60000, refreshMs: 0, timers: { setInterval: (fn, ms) => { intervals.push(ms); return 1; }, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} } });
  await c.start(); assert.deepEqual(intervals, [1000], 'only the 1-second local tick, no reload timer'); assert.equal(loads, 1, 'reload on open');
  await c.foreground(); assert.equal(loads, 2, 'reload on return to the foreground');
});

// ---- employee-views.js: 10-minute schedule check; a refused (disabled) account reloads and shows why ----
function employeeView({ versionAnswer }) {
  const dom = createDom(); dom.Node.prototype.querySelector = function () { return this.__q || (this.__q = new dom.Node()); };
  const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
  const timeouts = [], calls = [];
  const day = '2026-12-01', home = { serverTime: Date.parse(`${day}T09:00:00Z`), date: day, employee: { name: 'م', status: 'approved', credId: 'c', warehouseId: 'w1' }, info: { timeZone: 'UTC', status: 'active' }, settings: { weekendDays: [], checkIn: { from: '00:00', to: '23:59' }, checkOut: { from: '00:00', to: '23:59' } }, warehouse: { name: 'ف' }, today: {}, onLeave: false, device: { status: 'approved' }, workDays: [0, 1, 2, 3, 4, 5, 6] };
  let refused = false;
  const context = { performance: { now: () => 0 }, BasmaReports: require('../public/assets/report-model'), BasmaClock: { ...require('../public/assets/attendance-clock'), controller: o => require('../public/assets/attendance-clock').controller({ ...o, timers: { setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {} } }) },
    document: { ...dom.document, getElementById: get, createTextNode: t => ({ textContent: t }), addEventListener() {}, visibilityState: 'visible' },
    Basma: { call: async (name, data) => { calls.push(data?.kind || name); if (name === 'employeeHome') { if (refused) throw Object.assign(new Error('غير مصرح'), { code: 'functions/permission-denied' }); return home; } if (data?.kind === 'version') return versionAnswer(() => { refused = true; }); return {}; }, timeout: p => p, trace() {}, clock: () => 0, appVersion: async () => '6.15' },
    DB: { ref: () => ({ orderByChild() { return this; }, equalTo() { return this; }, limitToLast() { return this; }, once: async () => ({ val: () => null }) }) },
    SERVER_TIME_OFFSET: 0, ACTIVATION_UID: 'e1', EMP: { id: 'e1' }, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'UTC' }, SETTINGS: {}, WAREHOUSE_GEO_ZONE: null, WAREHOUSE_SCHEDULE: null, GEO_ZONE_OK: null, GPS_DATA: { lat: null, lng: null },
    getDistanceMeters: () => 0, setProfileStatus() {}, loadNotifPage() {}, loadNotifBadge() {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Date, Intl, JSON, Math, Number, Object, Promise, String, Array, Error };
  context.window = context; context.addEventListener = () => {}; context.dispatchEvent = () => {};
  for (const name of ['checkGeoZone', 'getGPS', 'checkHoliday', 'loadWinStatus', 'loadTodayStats', 'submitExcuse', 'loadHistory']) context[name] = () => {};
  vm.runInNewContext(read('public/assets/employee-views.js'), context);
  return { context, get, timeouts, calls };
}
test('the schedule check runs every ~10 minutes (was 3)', () => {
  const v = employeeView({ versionAnswer: () => ({ value: 1 }) });
  const poll = v.timeouts.find(t => t.ms >= 60000);
  assert.ok(poll && poll.ms >= 570000 && poll.ms <= 630000, `next check in ${poll?.ms} ms`);
});
test('disabled while the app is open: the schedule check is refused -> the app reloads and shows why (buttons off)', async () => {
  let markRefused;
  const v = employeeView({ versionAnswer: mark => { markRefused = mark; mark(); throw Object.assign(new Error('غير مصرح'), { code: 'functions/permission-denied' }); } });
  await v.context.loadWinStatus(); await settle(10);
  v.calls.length = 0;
  await v.timeouts.find(t => t.ms >= 60000).fn(); await settle(20);
  assert.ok(v.calls.includes('employeeHome'), `reloaded after the refusal (calls: ${v.calls.join(',')})`);
  assert.match(v.get('win-msg').textContent, /لم يعد حسابك مسموحًا/); assert.equal(v.get('btn-checkin').disabled, true);
});

// ---- manager-views.js: the review marker ----
test('manager tables: a flagged check-in shows the review marker; a normal one does not', () => {
  const dom = createDom(); const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
  const context = { document: { ...dom.document, getElementById: get, addEventListener() {}, visibilityState: 'visible' }, window: { addEventListener() {} }, BasmaReports: require('../public/assets/report-model'), BasmaManagerData: require('../public/assets/manager-data'),
    Basma: { clock: () => 0, trace() {}, call: async () => ({}) }, DB: null, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'UTC' }, ALL_EMPLOYEES: {}, ALL_WAREHOUSES: {}, setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, showToast() {}, showLoading() {}, hideLoading() {}, Date, Intl };
  for (const name of ['loadDashboard', 'loadAttendance', 'generateReport', 'calculatePayroll', 'showEmpModal', 'saveEmpSalary', 'loadAdminNotifBadge', 'loadLocReview', 'approveLocation', 'rejectLocation', 'answerBypass'])context[name] = async () => {};
  vm.runInNewContext(read('public/assets/manager-views.js'), context);
  const view = vm.runInContext('secureManagerView', context);
  const flagged = view.checkCell({ checkIn: '2026-12-01T05:00:00Z', inRecord: { gpsFlag: 'weak-gps' } }, 'in'), normal = view.checkCell({ checkIn: '2026-12-01T05:00:00Z', inRecord: {} }, 'in');
  assert.match(flagged.flag, /⚠️ للمراجعة: دقة GPS ضعيفة/); assert.equal(normal.flag, '');
});
