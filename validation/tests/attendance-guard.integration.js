'use strict';
// v6.15 (owner, 30 Nov 2026), from the employee app audit. REAL server code + LOCAL emulators (database, auth).
//  1. A position older than 60 s is refused (before the fingerprint proof is used).
//  2. Weak / missing GPS signals are FLAGGED for the manager's review ONLY: who is accepted or refused does not change.
//  4. Disabling an employee changes the schedule version (an open employee app notices at its next check).
// With BASMA_BEFORE_FILE=<previous index.js> the new checks must FAIL there.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST, NS = 'demo-basma-guard-default-rtdb';
const CURRENT = path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
let serial = 0; const apps = [];
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function server(file) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `guard-${++serial}`); apps.push(app);
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': {}, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error() {}, log() {}, info() {}, warn() {} }, Date, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
const BRANCH = { lat: 33.3, lng: 44.4 }, near = m => ({ lat: BRANCH.lat + m / 111195, lng: BRANCH.lng }); // m metres north of the branch centre
async function company(cid) {
  const info = { nameAr: cid, status: 'active', expiresAt: Date.now() + 90 * 864e5, timeZone: 'UTC', maxEmployees: 20 };
  await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '00:00', to: '23:58' }, checkOut: { from: '23:58', to: '23:59' }, weekendDays: [9] },
    warehouses: { w1: { name: 'فرع', active: true, geoZone: { ...BRANCH, radius: 100, enabled: true } } },
    employees: { e1: { name: 'أحمد', empId: '1', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', credId: 'cred-e1', createdAt: 1 } } });
  await rest('PATCH', '', { [`companyDirectory/${cid}`]: info, [`access/emp_${cid}`]: { role: 'employee', companyId: cid, employeeId: 'e1', enabled: true, version: 1 }, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 },
    [`credentials/emp_${cid}`]: { id: 'cred-e1', publicKey: 'a2V5', counter: 0, transports: [] }, [`proofs/emp_${cid}/in1`]: { intent: 'in', version: 1, expiresAt: Date.now() + 3600e3 } });
}
async function checkIn(file, location) {
  const cid = `g${serial++}`; await company(cid); const s = server(file);
  let result = null, error = null;
  try { result = await s.call('recordAttendance', `emp_${cid}`, { type: 'in', proof: 'in1', location }); } catch (e) { error = e; }
  const day = result?.date, event = day ? await rest('GET', `attendanceLedger/${cid}/e1/${day}/events/in`) : null;
  if (day) await s.exports.projectAttendance({ params: { cid, eid: 'e1', date: day } });
  const record = day ? await rest('GET', `companies/${cid}/records/${day}_e1_in`) : null;
  return { cid, s, result, error, event, record, proofUsed: !!(await rest('GET', `proofs/emp_${cid}/in1`))?.used };
}
const scenarios = {
  // ---- item 1 ----
  'a position 61 s old is refused, before the fingerprint proof is used': async file => {
    const r = await checkIn(file, { ...near(10), accuracy: 20, ageMs: 61000 });
    assert.ok(r.error, 'refused'); assert.equal(r.error.code, 'failed-precondition'); assert.match(r.error.message, /الموقع قديم/);
    assert.equal(r.proofUsed, false, 'the fingerprint proof is still unused (the employee can retry at once)');
  },
  'a position with a negative or impossible age is refused': async file => {
    const r = await checkIn(file, { ...near(10), accuracy: 20, ageMs: -5000 });
    assert.ok(r.error); assert.equal(r.error.code, 'failed-precondition');
  },
  // ---- item 2: flag only ----
  'weak GPS (accuracy 140 m) inside the allowance: ACCEPTED exactly as before, accuracy kept, flagged "weak-gps"': async file => {
    const r = await checkIn(file, { ...near(180), accuracy: 140, ageMs: 2000 }); // 80 m outside the 100 m radius, within 140 m tolerance
    assert.equal(r.error, null, 'accepted'); assert.equal(r.result.ok, true);
    assert.equal(r.event.accuracy, 140); assert.match(String(r.event.gpsFlag), /weak-gps/);
    assert.match(String(r.record.gpsFlag), /weak-gps/, 'the flag reaches the record the manager sees');
  },
  'good GPS: accepted and NOT flagged': async file => {
    const r = await checkIn(file, { ...near(10), accuracy: 15, ageMs: 1500 });
    assert.equal(r.error, null); assert.equal(r.event.gpsFlag, undefined);
  },
  'no accuracy and no age (an old page): accepted as before, flagged "no-accuracy" + "no-age"': async file => {
    const r = await checkIn(file, { ...near(10) });
    assert.equal(r.error, null); assert.match(String(r.event.gpsFlag), /no-accuracy/); assert.match(String(r.event.gpsFlag), /no-age/);
  },
  // ---- item 4 ----
  'disabling an employee changes the schedule version (an open app notices)': async file => {
    const cid = `d${serial++}`; await company(cid); await rest('PUT', `scheduleVersions/${cid}`, 1);
    await server(file).call('disableEmployee', `mgr_${cid}`, { employeeId: 'e1' });
    assert.notEqual(await rest('GET', `scheduleVersions/${cid}`), 1);
  }
};
// Who is accepted or refused must be EXACTLY the same as before for the same positions (flag only).
const SAME = [['inside, good GPS', { ...near(10), accuracy: 15 }], ['inside the tolerance, weak GPS', { ...near(180), accuracy: 140 }], ['outside even with tolerance', { ...near(400), accuracy: 140 }], ['outside, good GPS', { ...near(150), accuracy: 10 }]];
if (BEFORE) scenarios['flag only: accepted/refused is identical to the previous code for the same positions'] = async file => {
  if (file === BEFORE) throw Error('comparison runs once, on the current code');
  for (const [label, loc] of SAME) {
    const now = await checkIn(file, { ...loc, ageMs: 1000 }), old = await checkIn(BEFORE, loc);
    assert.equal(!!now.error, !!old.error, `${label}: same decision`); if (now.error) assert.equal(now.error.message, old.error.message, `${label}: same message`);
  }
};
for (const [name, run] of Object.entries(scenarios)) {
  test(`attendance guard (current code): ${name}`, async () => { await run(CURRENT); });
  if (BEFORE && !name.startsWith('good GPS') && !name.startsWith('flag only')) test(`attendance guard (BEFORE the change, must FAIL): ${name}`, async () => { await assert.rejects(run(BEFORE), 'the previous code must fail this check'); });
}
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
