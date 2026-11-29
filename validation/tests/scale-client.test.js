'use strict';
// v6.12 (launch audit): the manager page asks for large months page by page (report) and part by part (payroll),
// and still works with a server that answers in one piece. Runs the REAL manager-views.js in node:vm.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
const { createDom } = require('./fake-dom');
const SOURCE = fs.readFileSync(require.resolve('../public/assets/manager-views.js'), 'utf8');
function manager() {
  const dom = createDom();
  const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(id.endsWith('-sel') ? 'select' : 'div'); n.id = id; dom.byId.set(id, n); } return n; };
  // A <select>: value only takes an existing option's value (like a browser).
  const sel = get('sched-emp-sel'); let selected = '';
  Object.defineProperty(sel, 'value', { get: () => selected, set: v => { selected = sel.children.some(o => o.value === v) ? v : ''; } });
  Object.defineProperty(sel, 'options', { get: () => sel.children });
  const document = { ...dom.document, getElementById: get, addEventListener() {}, visibilityState: 'visible', createElement: tag => new dom.Node(tag) };
  const context = { document, window: { addEventListener() {} }, BasmaReports: require('../public/assets/report-model'), BasmaManagerData: require('../public/assets/manager-data'),
    Basma: { clock: () => 0, trace() {}, call: async () => ({}) }, DB: null, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'Asia/Baghdad' }, ALL_EMPLOYEES: {}, ALL_WAREHOUSES: {},
    dashWHFilter: 'all', attStatusFilter: 'all', reportData: [], payrollData: [], setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
    showToast() {}, showLoading() {}, hideLoading() {}, closeEmpModal() {}, Date, Intl, JSON, Math, Object, Array, String, Number, Promise, Error };
  for (const name of ['loadDashboard', 'loadAttendance', 'generateReport', 'calculatePayroll', 'showEmpModal', 'saveEmpSalary', 'loadAdminNotifBadge', 'loadLocReview', 'approveLocation', 'rejectLocation', 'answerBypass', 'loadEmpSchedule', 'saveEmpSchedule', 'clearEmpSchedule'])context[name] = async () => {};
  context.populateWHSelects = () => { while (sel.children.length > 1) sel.children.pop(); }; // the legacy filler (approved only) runs first
  vm.runInNewContext(SOURCE, context);
  const listed = () => sel.children.slice(1).map(o => o.textContent);
  return { context, sel, listed };
}

test('report: three pages joined, every record once, leaves from page 1; the cursor is sent back', async () => {
  const m = manager(), sent = [];
  m.context.Basma.timeout = p => p;
  m.context.Basma.call = async (name, data) => { sent.push(data); const k = data.after ? Number(data.after.key) : 0;
    const records = Object.fromEntries(Array.from({ length: k < 20000 ? 10000 : 4000 }, (_, i) => [String(k + i + 1).padStart(6, '0'), { empId: 'e1', dateKey: '2026-11-02' }]));
    return { from: data.from, to: data.to, records, leaves: data.after ? {} : { l1: {} }, excuses: {}, next: k < 20000 ? { date: '2026-11-02', key: String(k + 10000) } : null }; };
  const r = await m.context.managerRecordsPaged('2026-11-01', '2026-11-30');
  assert.equal(Object.keys(r.records).length, 24000); assert.equal(sent.length, 3);
  assert.equal(sent[0].page, true); assert.deepEqual(sent[1].after, { date: '2026-11-02', key: '10000' });
  assert.deepEqual([...Object.keys(r.leaves)], ['l1']); assert.equal('next' in r, false);
});
test('report: a server without pages (no "next") -> its one answer is used as it is', async () => {
  const m = manager(); let calls = 0; m.context.Basma.timeout = p => p;
  m.context.Basma.call = async () => { calls++; return { from: 'a', to: 'b', records: { r1: {} }, leaves: {}, excuses: {} }; };
  const r = await m.context.managerRecordsPaged('2026-11-01', '2026-11-30');
  assert.equal(calls, 1); assert.deepEqual(Object.keys(r.records), ['r1']);
});
test('payroll: parts 0..2 asked in order and joined (rows and missing names)', async () => {
  const m = manager(), asked = []; m.context.Basma.timeout = p => p; m.context.showLoading = () => {};
  m.context.Basma.call = async (name, data) => { asked.push(data.part); return { month: data.month, rows: Array.from({ length: data.part < 2 ? 500 : 120 }, (_, i) => ({ employeeId: `e${data.part}_${i}` })), missing: data.part === 1 ? ['بلا راتب'] : [], part: data.part, parts: 3, frozen: false }; };
  const r = await m.context.payrollMonthParts('2026-12');
  assert.deepEqual(asked, [0, 1, 2]); assert.equal(r.rows.length, 1120); assert.equal(new Set(r.rows.map(x => x.employeeId)).size, 1120); assert.deepEqual([...r.missing], ['بلا راتب']);
});
test('payroll: a server without parts answers the whole month at once -> used as it is (one call)', async () => {
  const m = manager(); let calls = 0; m.context.Basma.timeout = p => p;
  m.context.Basma.call = async () => { calls++; return { month: '2026-12', rows: [{ employeeId: 'e1' }], missing: [], frozen: true }; };
  const r = await m.context.payrollMonthParts('2026-12');
  assert.equal(calls, 1); assert.equal(r.rows.length, 1); assert.equal(r.frozen, true);
});
