'use strict';
// v6.16.1 (owner table, 1 Dec 2026): one scenario per row, REAL server code + LOCAL emulators, fixed server clock.
// Schedule: check-in 08:00-09:00, check-out 16:00-17:00, start 08:00. Day 2026-12-02 (a Wednesday, work day).
// With BASMA_BEFORE_FILE=<previous index.js> rows 1-3 must FAIL there (row 4 = unchanged, current code only).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST, NS = 'demo-basma-table-default-rtdb';
const CURRENT = path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
const DAY = '2026-12-02', at = hhmm => Date.parse(`${DAY}T${hhmm}:00Z`);
let serial = 0; const apps = [];
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
function server(file, now) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `tbl-${++serial}`); apps.push(app);
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': {}, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error() {}, log() {}, info() {}, warn() {} }, Date: fakeDate(now), URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: now / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
const BRANCH = { lat: 33.3, lng: 44.4 }, LOC = { ...BRANCH, accuracy: 15, ageMs: 1000 }, IDS = ['e1', 'e2', 'e3'];
async function company() {
  const cid = `t${serial++}`, info = { nameAr: cid, status: 'active', expiresAt: Date.parse('2027-12-31'), timeZone: 'UTC', maxEmployees: 20 };
  const employees = {}, access = {}, salaries = {};
  for (const e of IDS) {
    employees[e] = { name: `موظف ${e}`, empId: e, status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', credId: `cred-${e}`, createdAt: Date.parse('2026-11-01') };
    access[`access/${e}_${cid}`] = { role: 'employee', companyId: cid, employeeId: e, enabled: true, version: 1 };
    access[`credentials/${e}_${cid}`] = { id: `cred-${e}`, publicKey: 'a2V5', counter: 0, transports: [] };
    for (const [k, intent] of [['in1', 'in'], ['out1', 'out']]) access[`proofs/${e}_${cid}/${k}`] = { intent, version: 1, expiresAt: Date.parse('2027-01-01') };
    salaries[e] = { salary: 2600, deductionPercent: 100 };
  }
  await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '16:00', to: '17:00' }, startTime: '08:00', weekendDays: [5] }, warehouses: { w1: { name: 'فرع', active: true, geoZone: { ...BRANCH, radius: 200, enabled: true } } }, employees });
  await rest('PATCH', '', { ...access, [`companyDirectory/${cid}`]: info, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 }, [`privatePayroll/${cid}`]: salaries, [`scheduleVersions/${cid}`]: 1 });
  return cid;
}
const excuse = (file, hhmm, e, cid, type, extra = {}) => server(file, at(hhmm)).call('submitRequest', `${e}_${cid}`, { kind: 'excuse', type, reason: 'سبب', ...extra });
const review = async (file, cid, e, status) => { const s = server(file, at('17:45')); await s.call('reviewRequest', `mgr_${cid}`, { id: `excuse_${e}_${DAY}`, collection: 'excuses', status }); await s.exports.projectAttendance({ params: { cid, eid: e, date: DAY } }); };
const punch = async (file, hhmm, e, cid, type) => { const s = server(file, at(hhmm)); const r = await s.call('recordAttendance', `${e}_${cid}`, { type, proof: `${type}1`, location: LOC }); await s.exports.projectAttendance({ params: { cid, eid: e, date: DAY } }); return r; };
async function payDay(file, cid, e) {
  const pay = await server(file, at('18:00')).call('managerList', `mgr_${cid}`, { kind: 'payrollMonth', month: '2026-12' });
  const row = pay.rows.find(x => x.employeeId === e), d = row.days.find(x => x.date === DAY), others = row.days.filter(x => x.date !== DAY && x.statusLabel === 'غائب').length;
  return { row, d, extraAbsent: row.absentDays - others, extraDeduction: row.deduction - Math.round(2600 / row.workingDays * others) };
}
const scenarios = {
  'row 1 (no check-in): accepted the same day before the check-out time ends; approved -> check-out fingerprint opens, attended with excuse + hours; after the check-out end or for another day -> refused': async file => {
    const cid = await company();
    await assert.rejects(excuse(file, '17:30', 'e2', cid, 'no_checkin'), /انتهى وقت الانصراف/, 'after the check-out time ended');
    await assert.rejects(excuse(file, '10:00', 'e3', cid, 'no_checkin', { date: '2026-12-01' }), /اليوم نفسه فقط/, 'another day');
    await excuse(file, '10:00', 'e1', cid, 'no_checkin');
    await review(file, cid, 'e1', 'approved');
    assert.equal((await punch(file, '16:30', 'e1', cid, 'out')).ok, true, 'the check-out fingerprint opened');
    const p = await payDay(file, cid, 'e1');
    assert.equal(p.d.statusLabel, 'انصرف (بعذر)'); assert.equal(p.d.excuseNote, 'حضر بعذر — 6.5 ساعة (من وقت العذر)'); assert.equal(p.extraAbsent, 0); assert.equal(p.extraDeduction, 0);
  },
  'row 1 rejected: check-out stays closed, absent and deducted': async file => {
    const cid = await company();
    await excuse(file, '10:00', 'e1', cid, 'no_checkin'); await review(file, cid, 'e1', 'rejected');
    await assert.rejects(punch(file, '16:30', 'e1', cid, 'out'), /سجّل الحضور أو احصل على موافقة العذر أولًا/);
    const p = await payDay(file, cid, 'e1'); assert.equal(p.d.statusLabel, 'غائب'); assert.equal(p.extraAbsent, 1); assert.ok(p.extraDeduction > 0);
  },
  'row 2 (checked in, no check-out): refused while the check-out window is open; accepted after it; approved -> attended with excuse, no deduction; rejected -> absent and deducted': async file => {
    const cid = await company();
    for (const e of ['e1', 'e2']) await punch(file, '08:30', e, cid, 'in');
    await assert.rejects(excuse(file, '16:30', 'e1', cid, 'no_checkout'), /نافذة الانصراف مفتوحة/);
    await assert.rejects(excuse(file, '17:30', 'e3', cid, 'no_checkout'), /لم تسجّل الحضور اليوم/, 'no check-in');
    await excuse(file, '17:30', 'e1', cid, 'no_checkout'); await excuse(file, '17:31', 'e2', cid, 'no_checkout');
    await review(file, cid, 'e1', 'approved'); await review(file, cid, 'e2', 'rejected');
    const ok = await payDay(file, cid, 'e1'); assert.equal(ok.d.statusLabel, 'انصرف (بعذر)'); assert.match(ok.d.excuseNote, /^حضر بعذر/); assert.equal(ok.extraAbsent, 0); assert.equal(ok.extraDeduction, 0);
    const no = await payDay(file, cid, 'e2'); assert.match(no.d.statusLabel, /^غائب/); assert.equal(no.extraAbsent, 1); assert.ok(no.extraDeduction > 0);
  },
  'row 3 (no check-in, no check-out): only the same day after the check-out time; approved -> attended with excuse, no deduction; rejected -> absent and deducted; another day refused': async file => {
    const cid = await company();
    await assert.rejects(excuse(file, '12:00', 'e1', cid, 'no_both'), /لم ينتهِ وقت الانصراف/);
    await assert.rejects(excuse(file, '17:30', 'e3', cid, 'no_both', { date: '2026-12-01' }), /اليوم نفسه فقط/, 'another day');
    await excuse(file, '17:30', 'e1', cid, 'no_both'); await excuse(file, '17:31', 'e2', cid, 'no_both');
    await review(file, cid, 'e1', 'approved'); await review(file, cid, 'e2', 'rejected');
    const ok = await payDay(file, cid, 'e1'); assert.equal(ok.d.statusLabel, 'حاضر (بعذر)'); assert.equal(ok.extraAbsent, 0); assert.equal(ok.extraDeduction, 0);
    const no = await payDay(file, cid, 'e2'); assert.equal(no.d.statusLabel, 'غائب'); assert.equal(no.extraAbsent, 1); assert.ok(no.extraDeduction > 0);
  },
  'v6.16.2: checked in, no check-out, NO excuse -> after midnight the server payroll counts the day absent and deducts': async file => {
    const cid = await company();
    await punch(file, '08:30', 'e1', cid, 'in');
    const pay = await server(file, Date.parse('2026-12-03T10:00:00Z')).call('managerList', `mgr_${cid}`, { kind: 'payrollMonth', month: '2026-12' });
    const row = pay.rows.find(x => x.employeeId === 'e1'), d = row.days.find(x => x.date === DAY);
    assert.equal(d.statusLabel, 'غائب — لم يسجل انصرافًا ولا عذر'); assert.ok(row.absentDays >= 1 && row.deduction > 0);
  },
  'row 4 (lateness, unchanged): after a late check-in; approval is a label only': async file => {
    const cid = await company();
    await punch(file, '08:30', 'e1', cid, 'in');
    await excuse(file, '08:40', 'e1', cid, 'late');
    const before = JSON.stringify(await rest('GET', `attendanceLedger/${cid}/e1/${DAY}`));
    await server(file, at('08:50')).call('reviewRequest', `mgr_${cid}`, { id: `excuse_e1_${DAY}`, collection: 'excuses', status: 'approved' });
    assert.equal(JSON.stringify(await rest('GET', `attendanceLedger/${cid}/e1/${DAY}`)), before);
  }
};
for (const [name, run] of Object.entries(scenarios)) {
  test(`excuse table (current code): ${name}`, async () => { await run(CURRENT); });
  if (BEFORE && !name.startsWith('row 4') && !name.startsWith('row 1 rejected') && !name.startsWith('v6.16.2')) test(`excuse table (BEFORE the change, must FAIL): ${name}`, async () => { await assert.rejects(run(BEFORE), 'the previous code must fail this check'); });
}
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
