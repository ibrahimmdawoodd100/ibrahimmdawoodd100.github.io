'use strict';
// v6.17.0 (owner, 3 Dec 2026): per-company employee limit. REAL server code + LOCAL emulators (database + auth), real
// project rules for the direct-database checks. Every server() = a new firebase-admin app (empty cache = cold instance).
// With BASMA_BEFORE_FILE=<previous index.js> the new-behaviour cases must FAIL there (unchanged cases pass on both).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { ref, set, update, get } = require('firebase/database');
const PROJECT = 'demo-basma-limit', NS = `${PROJECT}-default-rtdb`, HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const FILE = process.env.BASMA_BEFORE_FILE || path.join(__dirname, '../functions/index.js');
let serial = 0, env; const apps = [];
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function server() {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `lim-${++serial}`); apps.push(app);
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': {}, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: process.env.BASMA_DEBUG_LIMIT ? console : { error() {}, log() {}, info() {}, warn() {} }, Date, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), context, { filename: FILE });
  return { call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
const count = async cid => (await rest('GET', `employeeIndex/${cid}/count`)) || 0;
const LIMIT_TEXT = max => new RegExp(`وصلت إلى الحد الأقصى لعدد الموظفين \\(${max}\\)`);
const isLimit = max => e => e.code === 'resource-exhausted' && LIMIT_TEXT(max).test(e.message);
// A company with a manager and two branches. max = undefined -> an old company with no limit set.
async function company(max) {
  const cid = `L${++serial}`, info = { nameAr: cid, status: 'active', expiresAt: Date.now() + 30 * 86400000, timeZone: 'UTC', ...(max === undefined ? {} : { maxEmployees: max }) };
  await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '16:00', to: '17:00' } }, warehouses: { w1: { name: 'فرع 1', active: true }, w2: { name: 'فرع 2', active: true } } });
  await rest('PATCH', '', { [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1, retentionConsent: 1 }, [`companyDirectory/${cid}`]: info });
  return { cid, mgr: `mgr_${cid}` };
}
const add = (mgr, empId, s = server()) => s.call('addEmployee', mgr, { name: `موظف ${empId}`, empId: String(empId), role: 'عامل', warehouseId: 'w1', salary: 1000, deductionPercent: 100 });
const setLimit = (cid, maxEmployees) => server().call('updatePlan', 'seller', { companyId: cid, maxEmployees, limitOnly: true });

test.before(async () => {
  for (const v of ['FIREBASE_DATABASE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) if (!process.env[v]) throw Error(`${v} missing: run under firebase emulators:exec --only database,auth`);
  const [host, port] = HOST.split(':');
  env = await initializeTestEnvironment({ projectId: PROJECT, database: { host, port: Number(port), rules: fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8') } });
  await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); // same namespace as the server app
  await rest('PATCH', '', { 'access/seller': { role: 'seller', enabled: true, version: 1 } });
});
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); await env?.cleanup(); });

test('1. adding up to the limit works and the counter follows', async () => {
  const { cid, mgr } = await company(3);
  for (const n of [1, 2, 3]) assert.ok((await add(mgr, n)).employeeId);
  assert.equal(await count(cid), 3);
  const home = await server().call('managerHome', mgr);
  assert.deepEqual(JSON.parse(JSON.stringify(home.seats)), { used: 3, max: 3 }, 'manager sees 3/3');
});
test('2. one above the limit is refused with the Arabic message and nothing is created', async () => {
  const { cid, mgr } = await company(2);
  await add(mgr, 1); await add(mgr, 2);
  await assert.rejects(add(mgr, 3), isLimit(2));
  assert.equal(await count(cid), 2);
  assert.equal(Object.keys(await rest('GET', `companies/${cid}/employees`)).length, 2, 'no third employee record');
});
test('3. re-enabling a disabled employee above the limit is refused; with room it works', async () => {
  const { cid, mgr } = await company(2);
  const a = await add(mgr, 1); await add(mgr, 2);
  await server().call('disableEmployee', mgr, { employeeId: a.employeeId });
  assert.equal(await count(cid), 1, 'disabled = seat freed');
  await add(mgr, 3);
  await assert.rejects(server().call('employeeAccount', mgr, { employeeId: a.employeeId }), isLimit(2));
  const uid = await rest('GET', `accountLinks/${cid}/employees/${a.employeeId}`);
  assert.equal((await rest('GET', `access/${uid}`)).enabled, false, 'login stays off');
  assert.equal(await count(cid), 2);
  await setLimit(cid, 3);
  await server().call('employeeAccount', mgr, { employeeId: a.employeeId });
  assert.equal((await rest('GET', `access/${uid}`)).enabled, true);
  assert.equal(await count(cid), 3, 're-enabled employee takes a seat');
  await server().call('disableEmployee', mgr, { employeeId: a.employeeId });
  assert.equal(await count(cid), 2, 'disabling again frees the seat again');
});
test('4. two concurrent adds at limit-1 (two cold servers): exactly one succeeds', async () => {
  const { cid, mgr } = await company(3);
  await add(mgr, 1); await add(mgr, 2);
  const results = await Promise.allSettled([add(mgr, 'x', server()), add(mgr, 'y', server())]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'only one wins');
  assert.ok(isLimit(3)(results.find(r => r.status === 'rejected').reason));
  assert.equal(await count(cid), 3);
  assert.equal(Object.keys(await rest('GET', `companies/${cid}/employees`)).length, 3);
});
test('5. lowering the limit below the current number blocks additions only and removes nobody', async () => {
  const { cid, mgr } = await company(5);
  const ids = []; for (const n of [1, 2, 3, 4]) ids.push((await add(mgr, n)).employeeId);
  const before = await rest('GET', `companies/${cid}/employees`);
  const saved = await setLimit(cid, 2);
  assert.equal(saved.overLimit, true); assert.equal(saved.used, 4); assert.equal(saved.maxEmployees, 2);
  assert.equal((await rest('GET', `companies/${cid}/info`)).maxEmployees, 2);
  assert.deepEqual(await rest('GET', `companies/${cid}/employees`), before, 'no employee changed');
  for (const eid of ids) assert.equal((await rest('GET', `access/${await rest('GET', `accountLinks/${cid}/employees/${eid}`)}`)).enabled, true, 'every login still on');
  assert.equal(await count(cid), 4);
  await assert.rejects(add(mgr, 5), isLimit(2));
});
test('6. a company without a limit (old company) is unchanged: unlimited adds, seller sees no limit', async () => {
  const { cid, mgr } = await company(undefined);
  for (let n = 1; n <= 12; n++) await add(mgr, n);
  assert.equal(await count(cid), 12);
  const home = await server().call('managerHome', mgr);
  assert.deepEqual(JSON.parse(JSON.stringify(home.seats)), { used: 12, max: null });
  assert.equal((await rest('GET', `companies/${cid}/info`)).maxEmployees, undefined, 'still not set');
});
test('7. a manager cannot bypass by calling functions directly (extra fields, reset, transfer)', async () => {
  const { cid, mgr } = await company(1);
  const a = await add(mgr, 1);
  const s = server();
  await assert.rejects(s.call('addEmployee', mgr, { name: 'x', empId: '9', role: 'r', warehouseId: 'w1', salary: 1, deductionPercent: 100, maxEmployees: 999 }), isLimit(1));
  await assert.rejects(s.call('employeeAccount', mgr, { employeeId: a.employeeId }).then(() => add(mgr, 2, s)), isLimit(1), 'a reset of an active employee does not open a seat');
  await s.call('transferEmployee', mgr, { employeeId: a.employeeId, warehouseId: 'w2' });
  assert.equal(await count(cid), 1, 'branch transfer does not change the count');
  await assert.rejects(add(mgr, 3, s), isLimit(1));
});
test('8. a manager cannot change maxEmployees by any path (functions or direct database writes)', async () => {
  const { cid, mgr } = await company(2);
  const s = server();
  for (const [name, data] of [['updatePlan', { companyId: cid, maxEmployees: 999, limitOnly: true }], ['updatePlan', { companyId: cid, maxEmployees: 999, expiresAt: Date.now() + 86400000, plan: 'x' }], ['renewSubscription', { companyId: cid, days: 1, requestId: 'r1' }], ['companyStatus', { companyId: cid, status: 'active' }]])
    await assert.rejects(s.call(name, mgr, data), e => e.code === 'permission-denied', name);
  await s.call('managerSettings', mgr, { kind: 'settings', settings: { maxEmployees: 999 } }).catch(() => {}); // whatever it answers, the limit must not move
  const db = env.authenticatedContext(mgr, { version: 1 }).database(`http://${HOST}?ns=${NS}`); // the namespace that holds this company
  await assertSucceeds(get(ref(db, `companies/${cid}/employees`))); // control: the manager IS signed in for this company
  await assertFails(set(ref(db, `companies/${cid}/info/maxEmployees`), 999));
  await assertFails(update(ref(db, `companies/${cid}/info`), { maxEmployees: 999 }));
  await assertFails(update(ref(db, `companies/${cid}`), { 'info/maxEmployees': 999 }));
  await assertFails(set(ref(db, `employeeIndex/${cid}/count`), 0));
  await assertFails(set(ref(db, `employeeIndex/${cid}`), null));
  await assertFails(set(ref(db, `companyDirectory/${cid}/maxEmployees`), 999));
  assert.equal((await rest('GET', `companies/${cid}/info`)).maxEmployees, 2, 'limit unchanged');
});
test('9. raising the limit lets the manager add immediately (same server, no other action)', async () => {
  const { cid, mgr } = await company(1);
  const s = server();
  await add(mgr, 1, s);
  await assert.rejects(add(mgr, 2, s), isLimit(1));
  const saved = await setLimit(cid, 2);
  assert.equal(saved.overLimit, false);
  assert.ok((await add(mgr, 2, s)).employeeId);
  assert.equal(await count(cid), 2);
});
test('createCompany still requires a limit (new companies)', async () => {
  const base = { nameAr: 'ش', nameEn: 'C', expiresAt: Date.now() + 86400000, timeZone: 'UTC', settings: { checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '16:00', to: '17:00' } } };
  await assert.rejects(server().call('createCompany', 'seller', base), e => e.code === 'invalid-argument');
});
