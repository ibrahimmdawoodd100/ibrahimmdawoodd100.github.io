'use strict';
// v6.16.3 (owner, 2 Dec 2026): DISPLAY ONLY. Before today's check-in window opens, "غائب" reads "لم يبدأ دوامك بعد" (employee)
// and "لم يبدأ الدوام بعد" (manager). Counts, classification and payroll are unchanged. REAL page code in node:vm.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { createDom, settle } = require('./fake-dom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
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

const open = async opts => { const v = employeeView({ versionAnswer: () => ({ value: 1 }), ...opts }); await v.context.loadWinStatus(); await settle(10); await v.context.loadExcusePage(); return v; };
test('employee, 09:00, check-in window 10:00-11:00 not opened yet: status line and excuse page say "لم يبدأ دوامك بعد"', async () => {
  const v = await open({ windowIn: { from: '10:00', to: '11:00' }, windowOut: { from: '15:00', to: '16:00' } });
  assert.equal(v.context.__status[0], 'لم يبدأ دوامك بعد'); assert.equal(v.get('excuse-ts-val').textContent, 'لم يبدأ دوامك بعد');
  assert.equal(v.context.document.getElementById('et0')?.value, undefined, 'no excuse option before the shift (unchanged rule)');
});
test('employee, 09:00, check-in window already opened (08:00-10:00) or closed (07:00-08:00): no "not started" label', async () => {
  for (const windowIn of [{ from: '08:00', to: '10:00' }, { from: '07:00', to: '08:00' }]) {
    const v = await open({ windowIn });
    assert.notEqual(v.context.__status?.[0], 'لم يبدأ دوامك بعد', JSON.stringify(windowIn)); assert.notEqual(v.get('excuse-ts-val').textContent, 'لم يبدأ دوامك بعد');
  }
});
function board(from, date) {
  const dom = createDom(); const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
  const context = { document: { ...dom.document, getElementById: get, addEventListener() {}, visibilityState: 'visible' }, window: { addEventListener() {} }, BasmaReports: require('../public/assets/report-model'), BasmaManagerData: require('../public/assets/manager-data'),
    Basma: { clock: () => 0, trace() {}, call: async () => ({}), profile: { clockOffset: 0 } }, DB: null, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'UTC' }, ALL_EMPLOYEES: {}, ALL_WAREHOUSES: { w1: { name: 'ف', active: true } }, dashWHFilter: 'all', setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, showToast() {}, showLoading() {}, hideLoading() {}, Date, Intl };
  for (const name of ['loadDashboard', 'loadAttendance', 'generateReport', 'calculatePayroll', 'showEmpModal', 'saveEmpSalary', 'loadAdminNotifBadge', 'loadLocReview', 'approveLocation', 'rejectLocation', 'answerBypass']) context[name] = () => {};
  vm.runInNewContext(read('public/assets/manager-views.js'), context);
  const today = require('../public/assets/report-model').dateAt(Date.now());
  const home = { date: date || today, employees: { e1: { name: 'أحمد', status: 'approved', warehouseId: 'w1', warehouseName: 'ف', createdAt: 1 } }, records: {}, leaves: {}, excuses: {}, settings: { weekendDays: [], checkIn: { from, to: '23:59' }, checkOut: { from: '23:59', to: '23:59' } } };
  vm.runInContext("applyManagerHome=()=>{};secureManagerView.filters=()=>{};dashboardError=e=>{globalThis.__err=e;};secureManagerView.table=(id,rows,cells)=>{if(id==='dash-tbody')globalThis.__cells=rows.map(cells);}", context); vm.runInContext('renderDashboard', context)(home);
  if (context.__err) throw context.__err;
  return { cells: JSON.stringify(context.__cells), absent: get('ds-absent').textContent, notStarted: vm.runInContext('notStartedLabels', context), today };
}
test('manager live board: before the check-in window opens -> "لم يبدأ الدوام بعد"; the absent COUNT is unchanged', () => {
  const b = board('23:59'); assert.match(b.cells, /لم يبدأ الدوام بعد/); assert.doesNotMatch(b.cells, /"غائب"/); assert.equal(String(b.absent), '1', 'counting unchanged');
});
test('manager live board: after the check-in window opened -> still "غائب"', () => {
  const b = board('00:00'); assert.match(b.cells, /"غائب"/); assert.doesNotMatch(b.cells, /لم يبدأ الدوام بعد/);
});
test('manager label helper: only today, only absent rows; other days, leave and present rows are untouched; classification never changes', () => {
  const { notStarted, today } = board('23:59');
  const rows = [{ employeeId: 'e1', date: today, classification: 'absent', statusLabel: 'غائب' }, { employeeId: 'e1', date: new Date(Date.parse(`${today}T12:00:00Z`) - 864e5).toISOString().slice(0, 10), classification: 'absent', statusLabel: 'غائب' }, { employeeId: 'e1', date: today, classification: 'leave', statusLabel: 'إجازة معتمدة' }];
  const out = notStarted(rows, { employees: { e1: { warehouseId: 'w1' } }, settings: { checkIn: { from: '23:59', to: '23:59' } }, today, now: Date.parse(`${today}T00:00:30Z`), timeZone: 'UTC' });
  assert.equal(out[0].statusLabel, 'لم يبدأ الدوام بعد'); assert.equal(out[0].classification, 'absent');
  assert.equal(out[1].statusLabel, 'غائب'); assert.equal(out[2].statusLabel, 'إجازة معتمدة');
});
