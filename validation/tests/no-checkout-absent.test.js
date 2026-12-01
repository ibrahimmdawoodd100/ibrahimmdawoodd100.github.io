'use strict';
// v6.16.2 (owner, 1 Dec 2026): from 2026-12-02, a CLOSED day (after midnight, company time) with a check-in, no check-out and
// no check-out excuse = ABSENT and deducted. Approved excuse = attended with excuse; rejected = absent; PENDING = not deducted
// until the manager decides. Earlier days (before 2 Dec) and closed months are untouched. Both rule copies are tested.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { createDom, settle } = require('./fake-dom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const COPIES = { pages: require('../public/assets/report-model'), server: require('../functions/report-model') };
const employee = { name: 'أحمد', empId: '7', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', createdAt: Date.parse('2026-10-01') };
const settings = { weekendDays: [5], checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '16:00', to: '17:00' } }, warehouses = { w1: { name: 'فرع', active: true } };
const inRec = (date, extra = {}) => ({ [`i${date}`]: { empId: 'e1', type: 'in', timestamp: `${date}T08:30:00.000Z`, dateKey: date, warehouseId: 'w1', warehouseName: 'فرع', ...extra } });
const exc = (date, status) => ({ [`x${date}`]: { empId: 'e1', type: 'no_checkout', date, status, createdAt: Date.parse(`${date}T17:30:00Z`) } });
const rows = (rm, records, excuses, from, to, today = '2026-12-31') => rm.build({ employees: { e1: employee }, records, leaves: {}, excuses, settings, warehouses, today, from, to, warehouseId: 'all', timeZone: 'UTC' });
const pay = (rm, records, excuses, month, from, to) => rm.payrollV2(rows(rm, records, excuses, from, to), { e1: employee }, { e1: { salary: 2600, deductionPercent: 100 } }, { month, settings, warehouses, timeZone: 'UTC' }).rows[0];
const D = '2026-12-02';
for (const [name, rm] of Object.entries(COPIES)) {
  test(`${name}: no excuse, day closed -> "غائب — لم يسجل انصرافًا ولا عذر", deducted`, () => {
    const r = rows(rm, inRec(D), {}, D, D)[0];
    assert.equal(r.classification, 'absent'); assert.equal(r.statusLabel, 'غائب — لم يسجل انصرافًا ولا عذر');
    const p = pay(rm, inRec(D), {}, '2026-12', D, D); assert.equal(p.absentDays, 1); assert.ok(p.deduction > 0);
  });
  test(`${name}: same day, before midnight -> still "لم يسجل انصرافًا" (not absent yet)`, () => {
    const r = rows(rm, inRec(D), {}, D, D, D)[0]; assert.equal(r.classification, 'present');
  });
  test(`${name}: approved check-out excuse -> attended with excuse, no deduction`, () => {
    const records = { ...inRec(D), x: { empId: 'e1', type: 'excused', excuseType: 'no_checkout', timestamp: `${D}T17:40:00Z`, submittedAt: Date.parse(`${D}T17:30:00Z`), dateKey: D, warehouseId: 'w1' } };
    const r = rows(rm, records, exc(D, 'approved'), D, D)[0]; assert.equal(r.classification, 'excused'); assert.match(r.excuseNote, /^حضر بعذر/);
    assert.equal(pay(rm, records, exc(D, 'approved'), '2026-12', D, D).deduction, 0);
  });
  test(`${name}: rejected check-out excuse -> absent, deducted`, () => {
    const r = rows(rm, inRec(D), exc(D, 'rejected'), D, D)[0]; assert.equal(r.classification, 'absent');
    assert.ok(pay(rm, inRec(D), exc(D, 'rejected'), '2026-12', D, D).deduction > 0);
  });
  test(`${name}: PENDING check-out excuse when the day closes -> NOT deducted, labelled "قيد المراجعة"`, () => {
    const r = rows(rm, inRec(D), exc(D, 'pending'), D, D)[0]; assert.equal(r.classification, 'present'); assert.match(r.statusLabel, /العذر قيد المراجعة/);
    const p = pay(rm, inRec(D), exc(D, 'pending'), '2026-12', D, D); assert.equal(p.absentDays, 0); assert.equal(p.deduction, 0);
  });
  test(`${name}: a day before 2 Dec (1 Dec) is untouched: present, no deduction`, () => {
    const r = rows(rm, inRec('2026-12-01'), {}, '2026-12-01', '2026-12-01')[0]; assert.equal(r.classification, 'present'); assert.equal(r.statusLabel, 'لم يسجل انصرافًا');
    assert.equal(pay(rm, inRec('2026-12-01'), {}, '2026-12', '2026-12-01', '2026-12-01').deduction, 0);
  });
  test(`${name}: a closed month (November 2026, old rules) is untouched`, () => {
    const r = rows(rm, inRec('2026-11-24'), {}, '2026-11-24', '2026-11-24')[0]; assert.notEqual(r.classification, 'absent'); assert.equal(r.rules, undefined, 'v1 rules');
  });
}
function employeeView({ versionAnswer, checkIn = null, windowIn = { from: '00:00', to: '00:01' }, windowOut = null, pageDay = '2026-12-01' }) {
  const dom = createDom(); dom.Node.prototype.querySelector = function () { return this.__q || (this.__q = new dom.Node()); };
  const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
  const timeouts = [], calls = [];
  const day = pageDay, home = { serverTime: Date.parse(`${day}T09:00:00Z`), date: day, employee: { name: 'م', status: 'approved', credId: 'c', warehouseId: 'w1' }, info: { timeZone: 'UTC', status: 'active' }, settings: { weekendDays: [], checkIn: windowIn, checkOut: windowOut || { from: windowIn.to, to: '23:59' } }, warehouse: { name: 'ف' }, today: checkIn ? { dateKey: day, checkIn } : {}, onLeave: false, device: { status: 'approved' }, workDays: [0, 1, 2, 3, 4, 5, 6] };
  let refused = false;
  const context = { performance: { now: () => 0 }, BasmaReports: require('../public/assets/report-model'), BasmaClock: { ...require('../public/assets/attendance-clock'), controller: o => require('../public/assets/attendance-clock').controller({ ...o, timers: { setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {} } }) },
    document: { ...dom.document, getElementById: get, createTextNode: t => ({ textContent: t }), addEventListener() {}, visibilityState: 'visible' },
    Basma: { call: async (name, data) => { calls.push(data?.kind || name); if (name === 'employeeHome') { if (refused) throw Object.assign(new Error('غير مصرح'), { code: 'functions/permission-denied' }); return home; } if (data?.kind === 'version') return versionAnswer(() => { refused = true; }); return {}; }, timeout: p => p, trace() {}, clock: () => 0, appVersion: async () => '6.15' },
    DB: { ref: () => ({ orderByChild() { return this; }, equalTo() { return this; }, limitToLast() { return this; }, once: async () => ({ val: () => null }) }) },
    SERVER_TIME_OFFSET: 0, ACTIVATION_UID: 'e1', EMP: { id: 'e1' }, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'UTC' }, SETTINGS: {}, WAREHOUSE_GEO_ZONE: null, WAREHOUSE_SCHEDULE: null, GEO_ZONE_OK: null, GPS_DATA: { lat: null, lng: null },
    getDistanceMeters: () => 0, setProfileStatus(text, cls) { context.__status = [text, cls]; }, loadNotifPage() {}, loadNotifBadge() {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Date, Intl, JSON, Math, Number, Object, Promise, String, Array, Error };
  context.window = context; context.addEventListener = () => {}; context.dispatchEvent = () => {};
  for (const name of ['checkGeoZone', 'getGPS', 'checkHoliday', 'loadWinStatus', 'loadTodayStats', 'submitExcuse', 'loadHistory']) context[name] = () => {};
  dom.Node.prototype.closest = function (sel) { const cls = sel.replace('.', ''); for (let n = this; n; n = n.parent) if (n.className === cls) return n; return null; };
  dom.Node.prototype.insertBefore = function (child, ref) { child.parent = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? 0 : i, 0, child); if (child.id) dom.byId.set(child.id, child); for (const c of child.children || []) if (c.id) dom.byId.set(c.id, c); return child; };
  context.document.getElementById = id => (/^et0/.test(id) ? dom.byId.get(id) || null : get(id)); // like a browser: no element until it is added
  context.loadExcusePage = async () => { const group = new dom.Node(); group.className = 'radio-group'; const opt = new dom.Node(); const late = new dom.Node('input'); late.id = 'et1'; late.value = 'late'; opt.appendChild(late); group.appendChild(opt); dom.byId.set('et1', late); get('excuse-page').appendChild(group); context.__group = group; };
  vm.runInNewContext(read('public/assets/employee-views.js'), context);
  return { context, get, timeouts, calls };
}

test('employee history: a closed day from 2 Dec with a check-in only shows "غائب: لم يسجل انصرافًا ولا عذر"; 1 Dec and a day with an excuse do not', async () => {
  const v = employeeView({ versionAnswer: () => ({ value: 1 }), pageDay: '2026-12-05' });
  await v.context.loadWinStatus(); await settle(10);
  const recs = { a: { empId: 'e1', type: 'in', dateKey: '2026-12-03', timestamp: '2026-12-03T08:30:00Z' }, b: { empId: 'e1', type: 'in', dateKey: '2026-12-01', timestamp: '2026-12-01T08:30:00Z' },
    c: { empId: 'e1', type: 'in', dateKey: '2026-12-04', timestamp: '2026-12-04T08:30:00Z' }, d: { empId: 'e1', type: 'excused', excuseType: 'no_checkout', dateKey: '2026-12-04', timestamp: '2026-12-04T18:00:00Z' } };
  v.context.DB = { ref: () => ({ orderByChild() { return this; }, equalTo() { return this; }, limitToLast() { return this; }, once: async () => ({ val: () => recs }) }) };
  await v.context.loadHistory();
  const text = JSON.stringify(v.get('main-tab-hist').children.map(c => c.textContent));
  assert.match(text, /2026-12-03 — غائب: لم يسجل انصرافًا ولا عذر/); assert.doesNotMatch(text, /2026-12-01 — غائب/); assert.doesNotMatch(text, /2026-12-04 — غائب/);
});
