'use strict';
// v6.16 (owner decision, 1 Dec 2026): the "missing check-in" excuse flow, REAL server code + LOCAL emulators, fixed server
// clock. With BASMA_BEFORE_FILE=<previous index.js> the restored-flow checks must FAIL there.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST, NS = 'demo-basma-excuse-default-rtdb';
const CURRENT = path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
const DAY = '2026-12-02', at = hhmm => Date.parse(`${DAY}T${hhmm}:00Z`);
let serial = 0; const apps = [];
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
function server(file, now) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `exc-${++serial}`); apps.push(app);
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': {}, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error() {}, log() {}, info() {}, warn() {} }, Date: fakeDate(now), URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: now / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
const BRANCH = { lat: 33.3, lng: 44.4 };
async function company(cid) {
  const info = { nameAr: cid, status: 'active', expiresAt: Date.parse('2027-12-31'), timeZone: 'UTC', maxEmployees: 20 };
  const emp = (name, id) => ({ name, empId: id, status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', credId: `cred-${id}`, createdAt: Date.parse('2026-11-01') });
  await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '09:00', to: '23:59' }, weekendDays: [5] }, warehouses: { w1: { name: 'فرع', active: true, geoZone: { ...BRANCH, radius: 200, enabled: true } } }, employees: { e1: emp('أحمد', '1'), e2: emp('علي', '2') } });
  const access = {}; for (const e of ['e1', 'e2']) { access[`access/${e}_${cid}`] = { role: 'employee', companyId: cid, employeeId: e, enabled: true, version: 1 }; access[`credentials/${e}_${cid}`] = { id: `cred-${e.slice(1)}`, publicKey: 'a2V5', counter: 0, transports: [] }; access[`proofs/${e}_${cid}/out1`] = { intent: 'out', version: 1, expiresAt: Date.parse('2027-01-01') }; access[`proofs/${e}_${cid}/out2`] = { intent: 'out', version: 1, expiresAt: Date.parse('2027-01-01') }; access[`proofs/${e}_${cid}/in1`] = { intent: 'in', version: 1, expiresAt: Date.parse('2027-01-01') }; }
  await rest('PATCH', '', { ...access, [`companyDirectory/${cid}`]: info, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 }, [`privatePayroll/${cid}`]: { e1: { salary: 2600, deductionPercent: 100 }, e2: { salary: 2600, deductionPercent: 100 } }, [`scheduleVersions/${cid}`]: 1 });
}
const excuse = (s, e, cid, type = 'no_checkin') => s.call('submitRequest', `${e}_${cid}`, { kind: 'excuse', type, reason: 'تأخرت بسبب الزحام' });
const checkOut = (s, e, cid, proof = 'out1') => s.call('recordAttendance', `${e}_${cid}`, { type: 'out', proof, location: { ...BRANCH, accuracy: 15, ageMs: 1000 } });
const scenarios = {
  'approved: excuse after the check-in window -> manager approves -> check-out opens -> present (excused), notice + hours, no deduction; dashboard token changes': async file => {
    const cid = `ea${serial++}`; await company(cid);
    await excuse(server(file, at('09:30')), 'e1', cid);
    const req = await rest('GET', `companies/${cid}/excuses/excuse_e1_${DAY}`);
    assert.equal(req.type, 'no_checkin'); assert.equal(req.status, 'pending'); assert.equal(req.createdAt, at('09:30'));
    await assert.rejects(checkOut(server(file, at('09:35')), 'e1', cid), /سجّل الحضور أو احصل على موافقة العذر أولًا/, 'closed before the approval');
    const mgr = server(file, at('09:40')), before = (await mgr.call('managerHome', `mgr_${cid}`)).dashToken;
    await mgr.call('reviewRequest', `mgr_${cid}`, { id: `excuse_e1_${DAY}`, collection: 'excuses', status: 'approved' });
    const ev = await rest('GET', `attendanceLedger/${cid}/e1/${DAY}/events/excused`);
    assert.equal(ev.excuseType, 'no_checkin'); assert.equal(ev.submittedAt, at('09:30'), 'the excuse time is kept for the hours');
    assert.notEqual(await rest('GET', `scheduleVersions/${cid}`), 1, 'the open employee app notices the decision');
    await mgr.exports.projectAttendance({ params: { cid, eid: 'e1', date: DAY } });
    const after = await server(file, at('09:41')).call('managerHome', `mgr_${cid}`, { dash: { token: before } });
    assert.notEqual(after.unchanged, true, 'dashboard token changed on approval');
    const r = await checkOut(server(file, at('14:00')), 'e1', cid, 'out2');
    assert.equal(r.ok, true, 'check-out opened by the approved excuse');
    await server(file, at('14:00')).exports.projectAttendance({ params: { cid, eid: 'e1', date: DAY } });
    const pay = await server(file, at('15:00')).call('managerList', `mgr_${cid}`, { kind: 'payrollMonth', month: '2026-12' });
    const row = pay.rows.find(x => x.employeeId === 'e1'), d = row.days.find(x => x.date === DAY);
    const otherAbsent = row.days.filter(x => x.date !== DAY && x.statusLabel === 'غائب').length; // 1 Dec has no attendance in this test
    assert.equal(row.absentDays, otherAbsent, 'the excused day is NOT counted absent'); assert.equal(row.deduction, Math.round(2600 / row.workingDays * otherAbsent), 'approved excuse: no deduction for that day');
    assert.equal(d.statusLabel, 'انصرف (بعذر)'); assert.equal(d.excuseNote, 'حضر بعذر — 4.5 ساعة (من وقت العذر)'); assert.equal(d.excuseMinutes, 270);
  },
  'rejected: check-out stays closed -> absent and deducted; dashboard token changes': async file => {
    const cid = `er${serial++}`; await company(cid);
    await excuse(server(file, at('09:30')), 'e2', cid);
    const mgr = server(file, at('09:40')), before = (await mgr.call('managerHome', `mgr_${cid}`)).dashToken;
    await mgr.call('reviewRequest', `mgr_${cid}`, { id: `excuse_e2_${DAY}`, collection: 'excuses', status: 'rejected' });
    const after = await server(file, at('09:41')).call('managerHome', `mgr_${cid}`, { dash: { token: before } });
    assert.notEqual(after.unchanged, true, 'dashboard token changed on rejection');
    await assert.rejects(checkOut(server(file, at('14:00')), 'e2', cid), /سجّل الحضور أو احصل على موافقة العذر أولًا/, 'check-out stays closed');
    const pay = await server(file, at('15:00')).call('managerList', `mgr_${cid}`, { kind: 'payrollMonth', month: '2026-12' });
    const row = pay.rows.find(x => x.employeeId === 'e2');
    assert.equal(row.days.find(x => x.date === DAY).statusLabel, 'غائب'); assert.ok(row.absentDays >= 1 && row.deduction > 0, 'absent and deducted');
  },
  'refused: while the check-in window is open (check in instead), after a check-in, the other old types, a second excuse the same day': async file => {
    const cid = `ef${serial++}`; await company(cid);
    await assert.rejects(excuse(server(file, at('08:30')), 'e1', cid), /نافذة الحضور مفتوحة/);
    // v6.16.1 (owner table): at 09:30 (check-out time running, no check-in) 'no check-out' and 'neither' do not apply yet.
    await assert.rejects(excuse(server(file, at('09:30')), 'e1', cid, 'no_checkout'), /لم تسجّل الحضور اليوم/);
    await assert.rejects(excuse(server(file, at('09:30')), 'e1', cid, 'no_both'), /لم ينتهِ وقت الانصراف/);
    await server(file, at('08:40')).call('recordAttendance', `e2_${cid}`, { type: 'in', proof: 'in1', location: { ...BRANCH, accuracy: 15, ageMs: 1000 } });
    await assert.rejects(excuse(server(file, at('09:30')), 'e2', cid), /سجّلت الحضور اليوم/);
    await excuse(server(file, at('09:30')), 'e1', cid);
    await assert.rejects(excuse(server(file, at('09:45')), 'e1', cid), /لديك طلب عذر لهذا اليوم/);
  }
};
for (const [name, run] of Object.entries(scenarios)) {
  test(`missing check-in excuse (current code): ${name}`, async () => { await run(CURRENT); });
  if (BEFORE) test(`missing check-in excuse (BEFORE the change, must FAIL): ${name}`, async () => { await assert.rejects(run(BEFORE), 'the previous code must fail this check'); });
}
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
