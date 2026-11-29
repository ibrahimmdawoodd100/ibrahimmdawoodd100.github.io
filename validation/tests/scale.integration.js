'use strict';
// v6.12 (launch audit, 29 Nov 2026): large companies on the REAL server code + LOCAL emulators (database).
// Each scenario PASSES on the current functions/index.js. With BASMA_BEFORE_FILE=<the previous index.js> every
// scenario must FAIL there (proof that the test checks the fix): node --test tests/scale.integration.js
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const NS = 'demo-basma-scale-default-rtdb', DB_URL = `https://${NS}.firebaseio.com`;
const CURRENT = process.env.BASMA_CURRENT_FILE || path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
let serial = 0;
// Largest single database answer (bytes) the server received: the backup must never read a whole company at once.
const READS = { max: 0, count: 0 };
(function patch() {
  const probe = getDatabase(initializeApp({ projectId: 'demo-basma', databaseURL: DB_URL }, 'scale-probe')).ref('x');
  for (let P = probe; P; P = Object.getPrototypeOf(P)) if (Object.prototype.hasOwnProperty.call(P, 'get')) { const orig = P.get; P.get = async function (...a) { const s = await orig.apply(this, a); const v = s.val(); const n = v == null ? 0 : Buffer.byteLength(JSON.stringify(v)); READS.max = Math.max(READS.max, n); READS.count++; return s; }; break; }
})();
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
function loadServer(file, { now, bucket } = {}) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: DB_URL }, `scale-${++serial}`);
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({ bucket: () => bucket }) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError },
    'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'BACKUP_BUCKET' ? 'scale-test-bucket' : n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': {}, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: process.env.SCALE_DEBUG ? console : { error() {}, log() {}, info() {}, warn() {} }, Date: now ? fakeDate(now) : Date, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
async function rest(method, p, body) { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); }
// A company with `n` employees and `days` work days of check-in + check-out (2 records per employee per day).
async function company(cid, n, days, { month = '2026-11', zone = 'UTC', directory = true, vary = false } = {}) {
  const employees = {}, payroll = {};
  for (let i = 0; i < n; i++) { employees[`e${String(i).padStart(5, '0')}`] = { name: `موظف ${i}`, empId: String(i), status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', createdAt: Date.parse('2026-01-01') }; payroll[`e${String(i).padStart(5, '0')}`] = { salary: 1000, deductionPercent: 100 }; }
  const info = { nameAr: cid, status: 'active', expiresAt: Date.parse('2027-12-31'), timeZone: zone, maxEmployees: n + 5 };
  await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '00:00', to: '23:59' }, checkOut: { from: '00:00', to: '23:59' }, weekendDays: [5] }, warehouses: { w1: { name: 'فرع', active: true } }, employees, leaves: { l1: { empId: 'e00000', date: `${month}-03`, status: 'approved', leaveType: 'paid' } } });
  await rest('PATCH', '', { [`privatePayroll/${cid}`]: payroll, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 }, ...(directory ? { [`companyDirectory/${cid}`]: info } : {}) });
  let total = 0;
  for (let d = 1; d <= days; d++) {
    const day = `${month}-${String(d).padStart(2, '0')}`, recs = {};
    Object.keys(employees).forEach((eid, i) => {
      if (vary && (i + d) % 7 === 0) return; // absent
      const late = vary && (i + d) % 5 === 0 ? 25 : 0, rejected = vary && (i + d) % 11 === 0;
      for (const [type, h] of [['in', '05'], ['out', '13']]) recs[`${day}_${eid}_${type}`] = { empId: eid, empName: employees[eid].name, type, timestamp: `${day}T${h}:${type === 'in' ? String(late).padStart(2, '0') : '00'}:00.000Z`, dateKey: day, warehouseId: 'w1', warehouseName: 'فرع', locStatus: rejected && type === 'in' ? 'rejected' : 'approved', delayMins: type === 'in' ? late : 0 };
    });
    total += Object.keys(recs).length; await rest('PATCH', `companies/${cid}/records`, recs);
  }
  return { employees: Object.keys(employees), records: total };
}
const scenarios = {
  // Fix 3: a month of a 1,000-employee company (44,000 records) comes page by page, every record exactly once.
  'monthly report: 44,000 records come page by page (was refused above 20,000)': async (file, tag) => {
    const cid = `rep${tag}`, seeded = await company(cid, 1000, 22, { directory: false }), srv = loadServer(file), uid = `mgr_${cid}`;
    const seen = new Map(); let next = null, pages = 0, leaves = null;
    do {
      const r = await srv.call('managerRecords', uid, next ? { from: '2026-11-01', to: '2026-11-30', page: true, after: next } : { from: '2026-11-01', to: '2026-11-30', page: true });
      assert.ok(Object.prototype.hasOwnProperty.call(r, 'next'), 'page mode answers with a cursor');
      if (pages === 0) leaves = r.leaves;
      for (const [id, rec] of Object.entries(r.records)) { assert.equal(seen.has(id), false, `record ${id} only once`); seen.set(id, rec.dateKey); }
      next = r.next; pages++;
    } while (next && pages < 50);
    assert.equal(seen.size, seeded.records, 'every record of the month');
    assert.equal(pages, Math.ceil(seeded.records / 10000), 'pages of 10,000');
    assert.equal(Object.keys(leaves).length, 1, 'leaves with the first page');
    await assert.rejects(srv.call('managerRecords', uid, { from: '2026-11-01', to: '2026-11-30' }), e => e.code === 'invalid-argument', 'the old whole-range answer is unchanged (still refused above 20,000)');
  }
};
// Fix 2: payroll + month close for a 1,000-employee company (44,000 records in December 2026, v2 rules).
// 650 employees x 31 days x 2 = 40,300 records: just above the old 40,000 limit (the emulator scans on every indexed
// read, so the test stays as small as the proof allows; the real database answers them from the index).
scenarios['payroll + month close: 650 employees (40,300 records) in parts of 500, closed month saved by the daily job (was refused above 40,000)'] = async (file, tag) => {
  const cid = `pay${tag}`, seeded = await company(cid, 650, 31, { month: '2026-12' }), uid = `mgr_${cid}`;
  const live = loadServer(file, { now: Date.parse('2026-12-29T09:00:00Z') });
  const first = await live.call('managerList', uid, { kind: 'payrollMonth', month: '2026-12', part: 0 });
  assert.equal(seeded.records, 40300); assert.equal(first.parts, 2, 'two parts of 500'); assert.equal(first.rows.length, 500);
  assert.equal(new Set(first.rows.map(r => r.employeeId)).size, 500, 'part 0 = 500 different employees');
  assert.ok(first.rows.every(r => r.salary === 1000 && r.workingDays > 0), 'salary and working days');
  assert.equal(first.rows.find(r => r.employeeId === 'e00001').absentDays, 0, 'present every day = 0 absent days');
  await assert.rejects(live.call('managerList', uid, { kind: 'payrollMonth', month: '2026-12', part: 2 }), e => e.code === 'invalid-argument');
  // Month close: after the 5-day grace the daily job saves the WHOLE month (all parts), then it is served part by part.
  const job = loadServer(file, { now: Date.parse('2027-01-06T03:00:00Z') });
  await job.exports.cleanupSecurityState({});
  const saved = await rest('GET', `payrollSnapshots/${cid}/2026-12`);
  assert.ok(saved && Array.isArray(saved.rows), 'the closed month is saved'); assert.equal(new Set(saved.rows.map(r => r.employeeId)).size, 650, 'with every employee exactly once');
  const closed0 = await job.call('managerList', uid, { kind: 'payrollMonth', month: '2026-12', part: 0 });
  assert.equal(closed0.frozen, true); assert.equal(closed0.parts, 2); assert.equal(closed0.rows.length, 500);
  const closed1 = await job.call('managerList', uid, { kind: 'payrollMonth', month: '2026-12', part: 1 });
  assert.equal(closed1.rows.length, 150); assert.deepEqual([...closed0.rows, ...closed1.rows].map(r => r.employeeId), saved.rows.map(r => r.employeeId), 'the parts = the saved month');
};
// Fix 1: the daily backup never reads a whole company (or all companies) in one answer; every record is saved.
scenarios['daily backup: no single read above 3 MB, every record of a 44,000-record company saved (was ALL companies in one read)'] = async (file, tag) => {
  const cid = `bk${tag}`, seeded = await company(cid, 1000, 22, { directory: false });
  const store = {}, bucket = { getMetadata: async () => [{ iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } } }], file: name => ({ save: async bytes => { store[name] = String(bytes); } }) };
  const srv = loadServer(file, { bucket });
  READS.max = 0; await srv.exports.dailyBackup({});
  const names = Object.keys(store), manifest = JSON.parse(store[names.find(n => n.endsWith('/manifest.json'))]);
  assert.ok(READS.max > 0 && READS.max <= 3e6, `largest single read ${(READS.max / 1e6).toFixed(1)} MB (limit 3 MB; the database refuses answers above 256 MB)`);
  assert.equal(manifest.format, 'basma-backup-v2');
  const saved = new Set(); for (const f of manifest.files.filter(f => f.path === `companies/${cid}/records`)) for (const k of Object.keys(JSON.parse(store[f.fileName]))) saved.add(k);
  assert.equal(saved.size, seeded.records, 'every record of the company is in the backup');
  assert.ok(manifest.files.some(f => f.path === `companies/${cid}/employees`), 'employees saved');
};
// Money check (only with BASMA_BEFORE_FILE): below the old limit, the parts give EXACTLY the old one-piece payroll.
if (BEFORE) scenarios['payroll parts = the previous one-piece payroll, row by row (600 employees, absences, lateness, rejected location, leave)'] = async (file, tag) => {
  if (file === BEFORE) throw Error('comparison runs once, on the current code');
  const cid = `eq${tag}`; await company(cid, 600, 12, { month: '2026-12', directory: false, vary: true });
  const now = Date.parse('2026-12-29T09:00:00Z'), uid = `mgr_${cid}`;
  const old = await loadServer(BEFORE, { now }).call('managerList', uid, { kind: 'payrollMonth', month: '2026-12' });
  const neu = await loadServer(file, { now }).call('managerList', uid, { kind: 'payrollMonth', month: '2026-12' });
  const byId = rows => [...rows].sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  assert.equal(neu.parts, 2); assert.ok(old.rows.some(r => r.absentDays > 0), 'the data has absences');
  // Compared as JSON: that is exactly what the phone receives (empty undefined fields never leave the server).
  const A = byId(neu.rows), B = byId(old.rows);
  assert.equal(A.length, B.length, 'same number of rows');
  for (let i = 0; i < A.length; i++) { const a = JSON.stringify(A[i]), b = JSON.stringify(B[i]); if (a !== b) { const k = Object.keys(B[i]).find(f => JSON.stringify(A[i][f]) !== JSON.stringify(B[i][f])); const da = A[i].days || [], db = B[i].days || [], j = db.findIndex((d, x) => JSON.stringify(d) !== JSON.stringify(da[x])); assert.fail(`employee ${B[i].employeeId}: field ${k} new=${JSON.stringify(A[i][k]).slice(0, 80)} old=${JSON.stringify(B[i][k]).slice(0, 80)}${j >= 0 ? ` | day ${db[j]?.date}: new ${JSON.stringify(da[j])} old ${JSON.stringify(db[j])}` : ''}`); } } assert.deepEqual([...neu.missing].sort(), [...old.missing].sort());
};
const MUST = Object.keys(scenarios);
// The project's real rules and indexes (read only), as in production.
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
for (const name of MUST) {
  test(`scale (current code): ${name}`, async () => { await scenarios[name](CURRENT, `c${serial++}`); });
  if (BEFORE) test(`scale (BEFORE the fix, must FAIL): ${name}`, async () => { await assert.rejects(scenarios[name](BEFORE, `b${serial++}`), 'the previous server code must fail this check'); });
}

