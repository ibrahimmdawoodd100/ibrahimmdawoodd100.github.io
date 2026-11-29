'use strict';
// v6.11 (owner bug, 29 Nov 2026): the dashboard counted the one employee (ابراهيم داود, 641991), but the list in
// «جدول مواعيد خاص بموظف» was empty: since v6.6 the line that stores the staff from managerHome was INSIDE a comment.
// Runs the REAL manager-views.js in node:vm.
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
const OWNER = { e1: { name: 'ابراهيم داود', empId: '641991', role: 'موظف حاسبة', warehouseId: 'w1', warehouseName: 'مخزن العبيدي', status: 'approved' } }; // no schedule yet

test('the owner\'s company: managerHome with ONE employee -> the schedule list shows him (with his number)', () => {
  const m = manager();
  m.context.applyManagerHome({ info: { nameAr: 'شركة' }, employees: OWNER, warehouses: { w1: { name: 'مخزن العبيدي' } } }, { offline: true });
  assert.deepEqual(m.listed(), ['ابراهيم داود (641991)']);
  assert.equal(m.context.ALL_EMPLOYEES.e1.name, 'ابراهيم داود', 'the staff list is stored');
  m.sel.value = 'e1'; assert.equal(m.sel.value, 'e1', 'he can be chosen (no schedule yet)');
});

test('the legacy filler running afterwards (loadAllData) does not empty the list again', () => {
  const m = manager();
  m.context.applyManagerHome({ employees: OWNER }, { offline: true });
  m.context.populateWHSelects();
  assert.deepEqual(m.listed(), ['ابراهيم داود (641991)']);
});

for (const n of [10, 100, 1000]) {
  test(`${n} employees: every active one is listed exactly once, sorted, disabled ones are not`, () => {
    const m = manager(), staff = {};
    for (let i = 0; i < n; i++) staff[`e${i}`] = { name: `موظف ${String(n - i).padStart(4, '0')}`, empId: `E${i}`, status: i % 10 === 3 ? 'pending_activation' : 'approved', ...(i % 2 ? { schedule: { checkIn: { from: '08:00', to: '09:00' } } } : {}) };
    staff.off = { name: 'معطل', empId: 'X', status: 'rejected', disabledAt: 1 };
    m.context.applyManagerHome({ employees: staff }, { offline: true });
    const names = m.listed();
    assert.equal(names.length, n, 'all active employees');
    assert.equal(new Set(m.sel.children.slice(1).map(o => o.value)).size, n, 'each once');
    assert.ok(!names.some(t => t.startsWith('معطل')), 'disabled not listed');
    assert.deepEqual(names.map(t => t.split(' (')[0]), [...names.map(t => t.split(' (')[0])].sort((a, b) => a.localeCompare(b, 'ar')), 'sorted by name');
    assert.ok(names.some(t => t.endsWith('— لم يفعّل بعد')), 'not-yet-activated employees are listed and marked');
  });
}

test('the list keeps the chosen employee when it is refilled, and says so when there is nobody', () => {
  const m = manager();
  m.context.applyManagerHome({ employees: { ...OWNER, e2: { name: 'علي', empId: '7', status: 'approved' } } }, { offline: true });
  m.sel.value = 'e1'; m.context.fillScheduleEmployees(); assert.equal(m.sel.value, 'e1');
  m.context.applyManagerHome({ employees: {} }, { offline: true });
  assert.equal(m.sel.children.length, 1); assert.equal(m.sel.children[0].textContent, 'لا يوجد موظفون بعد');
});

test('dashboard pager: one wrapping row with gaps, count isolated, placed UNDER the table (not inside its scroll area)', () => {
  const m = manager(), get = m.context.document.getElementById;
  const section = new (createDom().Node)(); const wrap = get('dash-wrap'), table = get('dash-table'), body = get('dash-tbody');
  wrap.className = 'table-wrap'; section.appendChild(wrap); wrap.appendChild(table); table.appendChild(body);
  wrap.after = node => { const at = section.children.indexOf(wrap); node.parent = section; section.children.splice(at + 1, 0, node); };
  wrap.parentElement = section; table.parentElement = wrap; body.parentElement = table;
  vm.runInContext('secureManagerView', m.context).table('dash-tbody', [{ n: 'ابراهيم داود' }], r => [r.n]);
  const pager = section.children.find(c => c.id === 'dash-tbody-pager');
  assert.ok(pager, 'the pager is a sibling AFTER the table area'); assert.equal(wrap.children.includes(pager), false, 'not inside the scrolling area');
  assert.match(pager.style.cssText, /display:flex/); assert.match(pager.style.cssText, /flex-wrap:wrap/); assert.match(pager.style.cssText, /gap:10px/);
  const [prev, label, next] = pager.children;
  assert.deepEqual([prev.textContent, label.textContent, next.textContent], ['السابق', '1–1 من 1', 'التالي']);
  assert.match(label.style.cssText, /white-space:nowrap/); assert.match(label.style.cssText, /unicode-bidi:isolate/);
  for (const b of [prev, next]) { assert.match(b.style.cssText, /min-width:72px/); assert.match(b.style.cssText, /white-space:nowrap/); assert.equal(b.disabled, true); }
});

// v6.11: two real bugs were statements glued to the end of a // comment (ALL_EMPLOYEES since v6.6, WAREHOUSE_SCHEDULE
// since v5.18). This scan fails if a line comment again ends with an assignment statement.
test('no statement hidden at the end of a // comment in the page and server code', () => {
  const path = require('node:path'), dir = path.join(__dirname, '../public/assets');
  const files = [...fs.readdirSync(dir).filter(f => f.endsWith('.js')).map(f => path.join(dir, f)), path.join(__dirname, '../functions/index.js')];
  const glued = /\/\/[^'"`\n]*[a-z)\.]([A-Za-z_][A-Za-z0-9_.]*(\[[^\]\n]*\])?=[^=>][^;\n]*;)/;
  const hits = [];
  for (const file of files) fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (!/https?:\/\//.test(line) && glued.test(line)) hits.push(`${path.basename(file)}:${i + 1}`); });
  assert.deepEqual(hits, []);
});
