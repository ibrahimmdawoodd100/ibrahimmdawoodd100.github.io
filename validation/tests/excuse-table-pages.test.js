'use strict';
// v6.16.1 (owner, 1 Dec 2026): after the check-out time ends, the employee app shows a clear "no check-out" state and offers the
// matching excuse; the manager live board shows "لم يسجل انصرافًا" + "⚠️ لا انصراف". REAL page code in node:vm (page time 09:00).
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { createDom, settle } = require('./fake-dom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
function employeeView({ versionAnswer, checkIn = null, windowIn = { from: '00:00', to: '00:01' }, windowOut = null }) {
  const dom = createDom(); dom.Node.prototype.querySelector = function () { return this.__q || (this.__q = new dom.Node()); };
  const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
  const timeouts = [], calls = [];
  const day = '2026-12-01', home = { serverTime: Date.parse(`${day}T09:00:00Z`), date: day, employee: { name: 'م', status: 'approved', credId: 'c', warehouseId: 'w1' }, info: { timeZone: 'UTC', status: 'active' }, settings: { weekendDays: [], checkIn: windowIn, checkOut: windowOut || { from: windowIn.to, to: '23:59' } }, warehouse: { name: 'ف' }, today: checkIn ? { dateKey: day, checkIn } : {}, onLeave: false, device: { status: 'approved' }, workDays: [0, 1, 2, 3, 4, 5, 6] };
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

const open = async opts => { const v = employeeView({ versionAnswer: () => ({ value: 1 }), windowIn: { from: '07:00', to: '07:30' }, ...opts }); await v.context.loadWinStatus(); await settle(10); await v.context.loadExcusePage(); return v; };
test('employee: checked in, check-out time ENDED (08:00-08:30, now 09:00) -> "لم يسجل انصرافًا" + message; excuse page offers "no check-out"', async () => {
  const v = await open({ checkIn: '2026-12-01T07:10:00Z', windowOut: { from: '08:00', to: '08:30' } });
  assert.deepEqual(v.context.__status, ['لم يسجل انصرافًا', 'badge-red']);
  assert.match(v.get('win-msg').textContent, /انتهى وقت الانصراف ولم تسجّل انصرافك/);
  assert.equal(v.get('et0').value, 'no_checkout'); assert.equal(v.get('et0').checked, true);
  assert.match(v.get('excuse-ts-val').textContent, /لم يسجل انصرافًا \(انتهى وقت الانصراف\)/);
});
test('employee: no check-in and the check-out time ENDED -> excuse page offers "no check-in and no check-out"', async () => {
  const v = await open({ windowOut: { from: '08:00', to: '08:30' } });
  assert.equal(v.get('et0').value, 'no_both'); assert.match(v.get('et0-hint').textContent, /اليوم نفسه فقط/);
});
test('employee: checked in, check-out window still OPEN -> no "no check-out" state, no extra excuse option', async () => {
  const v = await open({ checkIn: '2026-12-01T07:10:00Z', windowOut: { from: '08:00', to: '23:00' } });
  assert.notEqual(v.context.__status?.[0], 'لم يسجل انصرافًا'); assert.doesNotMatch(v.get('win-msg').textContent, /انتهى وقت الانصراف/);
  assert.equal(v.context.document.getElementById('et0')?.value, undefined);
});
test('manager live board: checked in, no check-out, after the check-out time -> "لم يسجل انصرافًا" and "⚠️ لا انصراف"; before it -> "حاضر"', () => {
  const run = (checkOut) => {
    const dom = createDom(); const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
    const context = { document: { ...dom.document, getElementById: get, addEventListener() {}, visibilityState: 'visible' }, window: { addEventListener() {} }, BasmaReports: require('../public/assets/report-model'), BasmaManagerData: require('../public/assets/manager-data'),
      Basma: { clock: () => 0, trace() {}, call: async () => ({}), profile: { clockOffset: 0 } }, DB: null, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'UTC' }, ALL_EMPLOYEES: {}, ALL_WAREHOUSES: { w1: { name: 'ف', active: true } }, dashWHFilter: 'all', setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, showToast() {}, showLoading() {}, hideLoading() {}, Date, Intl };
    for (const name of ['loadDashboard', 'loadAttendance', 'generateReport', 'calculatePayroll', 'showEmpModal', 'saveEmpSalary', 'loadAdminNotifBadge', 'loadLocReview', 'approveLocation', 'rejectLocation', 'answerBypass', 'applyManagerHome']) context[name] = () => {};
    vm.runInNewContext(read('public/assets/manager-views.js'), context);
    const today = require('../public/assets/report-model').dateAt(Date.now());
    const home = { date: today, employees: { e1: { name: 'أحمد', status: 'approved', warehouseId: 'w1', warehouseName: 'ف', createdAt: 1 } }, records: { i: { empId: 'e1', type: 'in', timestamp: new Date(Date.now() - 3600e3).toISOString(), dateKey: today, warehouseId: 'w1' } }, leaves: {}, excuses: {}, settings: { weekendDays: [], checkIn: { from: '00:00', to: '23:59' }, checkOut } };
    vm.runInContext("applyManagerHome=()=>{};secureManagerView.table=(id,rows,cells)=>{if(id==='dash-tbody')globalThis.__cells=rows.map(cells);}", context); vm.runInContext('renderDashboard', context)(home);
    return JSON.stringify(context.__cells);
  };
  const after = run({ from: '00:00', to: '00:01' }); // ended at 00:01 (the test runs later in the day)
  assert.match(after, /لم يسجل انصرافًا/); assert.match(after, /⚠️ لا انصراف/);
  const before = run({ from: '00:00', to: '23:59' });
  assert.match(before, /"حاضر"/); assert.doesNotMatch(before, /لا انصراف/);
});
