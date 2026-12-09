'use strict';
// v6.17.5 (owner, 8 Dec 2026; security audit finding 2): the server reads ONLY the settings fields it uses, never the
// whole companies/{cid}/settings node, and a too-big value is dropped (holidays: only the too-big entries) and logged.
// REAL server code + LOCAL emulators (database, auth). Every database read the server makes is recorded (path + size).
// With BASMA_CURRENT_FILE=<previous index.js> the "never the whole node" and "too big" tests must FAIL.
// With BASMA_BEFORE_FILE=<previous index.js> the normal-settings answers are also compared with the previous code.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST, NS = 'demo-basma-settings-default-rtdb';
const CURRENT = process.env.BASMA_CURRENT_FILE || path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
let serial = 0; const apps = [];
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
const bytesOf = value => Buffer.byteLength(JSON.stringify(value ?? null));
// Records every get() the server makes: { path, bytes }. Queries keep the path of the reference they came from.
function tracked(database, reads) {
  const wrap = (target, at) => new Proxy(target, { get(t, k) {
    const v = t[k];
    if (typeof v !== 'function') return v;
    if (k === 'get' || k === 'once') return async (...a) => { const snap = await v.apply(t, a); reads.push({ path: at, bytes: bytesOf(snap.val()) }); return snap; };
    return (...a) => { const r = v.apply(t, a); return r && typeof r === 'object' && typeof r.get === 'function' && typeof r.then !== 'function' ? wrap(r, k === 'child' ? `${at}/${a[0]}` : at) : r; };
  } });
  return new Proxy(database, { get(t, k) { const v = t[k]; if (k === 'ref') return p => wrap(v.call(t, p), String(p || '').replace(/^\/+|\/+$/g, '')); return typeof v === 'function' ? v.bind(t) : v; } });
}
function server(file, { now } = {}) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `settings-${++serial}`); apps.push(app);
  const reads = [], warnings = [], errors = [];
  const webauthn = { async generateRegistrationOptions() { return { challenge: `c-${++serial}`, user: { id: 'dQ' } }; }, async generateAuthenticationOptions() { return { challenge: `c-${++serial}` }; },
    async verifyRegistrationResponse() { return { verified: false }; }, async verifyAuthenticationResponse() { return { verified: false }; } };
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => tracked(getDatabase(app), reads) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': webauthn, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error: (...a) => errors.push(a), log() {}, info() {}, warn: (...a) => warnings.push(a) }, Date: now ? fakeDate(now) : Date, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { reads, warnings, errors, exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
// The real rules (read-only: they carry the indexes the server queries use).
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
const NORMAL = { checkIn: { from: '00:00', to: '23:58' }, checkOut: { from: '23:58', to: '23:59' }, weekendDays: [9], startTime: '08:00',
  holidays: { h1: { date: '2020-01-01', name: 'عطلة', active: true }, h2: { date: '2020-01-02', name: 'عيد', active: false } }, geoZone: { enabled: false, zones: [{ lat: 33.3, lng: 44.4, radius: 100 }] } };
async function company(cid, settings) {
  const info = { nameAr: cid, status: 'active', expiresAt: Date.now() + 90 * 864e5, timeZone: 'UTC', maxEmployees: 20 };
  await rest('PUT', `companies/${cid}`, { info, settings,
    warehouses: { w1: { name: 'فرع 1', active: true, geoZone: { lat: 33.3, lng: 44.4, radius: 300, enabled: true } } },
    employees: { e1: { name: 'أحمد', empId: '1', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع 1', credId: 'cred-e1', createdAt: 1 } } });
  await rest('PATCH', '', { [`companyDirectory/${cid}`]: info, [`employeeIndex/${cid}/count`]: 1, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 },
    [`access/emp1_${cid}`]: { role: 'employee', companyId: cid, employeeId: 'e1', enabled: true, version: 1 }, [`credentials/emp1_${cid}`]: { id: 'cred-e1', publicKey: 'a2V5', counter: 0, transports: [] },
    [`accountLinks/${cid}/manager`]: `mgr_${cid}`, [`proofs/emp1_${cid}/in1`]: { intent: 'in', version: 1, expiresAt: Date.now() + 3600e3 } });
}
// A manager wrote junk directly (allowed by the rules): a 3 MB extra key, one 50 KB holiday, a 40 KB location setting.
const BIG = { ...NORMAL, padding: 'y'.repeat(3_000_000), holidays: { ...NORMAL.holidays, h3: { date: '2020-01-03', name: 'x'.repeat(50_000), active: true } },
  geoZone: { enabled: false, zones: [{ lat: 33.3, lng: 44.4, radius: 100, junk: 'z'.repeat(40_000) }] } };
const CALLS = {
  'employee open (employeeHome)': (s, cid) => s.call('employeeHome', `emp1_${cid}`),
  'check-in (recordAttendance)': (s, cid) => s.call('recordAttendance', `emp1_${cid}`, { type: 'in', proof: 'in1', location: { lat: 33.3, lng: 44.4, accuracy: 20 } }),
  'request (submitRequest excuse)': (s, cid) => s.call('submitRequest', `emp1_${cid}`, { kind: 'excuse', type: 'no_both', reason: 'سبب الطلب' }),
  'manager open (managerHome)': (s, cid) => s.call('managerHome', `mgr_${cid}`, {}),
  'manager settings page (managerList settings)': (s, cid) => s.call('managerList', `mgr_${cid}`, { kind: 'settings' })
};

test('no server call reads the whole settings node; a 3 MB junk key is never downloaded', async () => {
  const cid = 'set-big-1'; await company(cid, BIG);
  const s = server(CURRENT), whole = `companies/${cid}/settings`;
  for (const [label, call] of Object.entries(CALLS)) {
    s.reads.length = 0;
    await call(s, cid).catch(() => {}); // the outcome (e.g. a refused request) is not the point here; the reads are
    const settingsReads = s.reads.filter(r => r.path === whole || r.path.startsWith(whole + '/'));
    assert.ok(settingsReads.length > 0, `${label}: reads its settings fields`);
    assert.ok(!settingsReads.some(r => r.path === whole), `${label}: must NOT read the whole settings node`);
    assert.ok(!settingsReads.some(r => r.path === `${whole}/padding` || r.path === `${whole}/liveAt`), `${label}: never reads keys it does not use`);
    const total = settingsReads.reduce((sum, r) => sum + r.bytes, 0);
    assert.ok(total < 200_000, `${label}: settings download ${total} bytes (junk is 3 MB)`);
  }
});

test('too-big values are dropped (holidays: only the too-big entry) and logged without their content', async () => {
  const cid = 'set-big-2'; await company(cid, BIG);
  const s = server(CURRENT);
  const home = await s.call('employeeHome', `emp1_${cid}`);
  assert.equal(Object.keys(home.settings.holidays).sort().join(), 'h1,h2', 'normal holidays kept, the 50 KB one dropped');
  assert.equal(home.settings.geoZone, undefined, 'the 40 KB location setting is skipped');
  assert.equal(JSON.stringify(home.settings.checkIn), JSON.stringify(NORMAL.checkIn), 'normal fields unchanged');
  assert.ok(bytesOf(home) < 20_000, `employee answer stays small (${bytesOf(home)} bytes)`);
  const fields = s.warnings.filter(w => w[0] === 'settings_oversized').map(w => `${w[1].field}:${w[1].action}`).sort();
  assert.equal(fields.join(), 'geoZone:skipped,holidays:truncated', 'each too-big field is logged once');
  for (const w of s.warnings) assert.ok(bytesOf(w) < 400, 'the log line carries no content');
  const mgr = await s.call('managerHome', `mgr_${cid}`, {}).catch(e => { throw Error(e.message + ' :: ' + JSON.stringify(s.errors).slice(0, 600)); });
  assert.equal(mgr.settings.padding, undefined, 'the junk key never reaches the manager page');
  assert.equal(mgr.settings.liveAt, undefined, 'the live marker is not dashboard data');
  assert.ok(bytesOf(mgr.settings) < 5_000, 'manager settings stay small');
  // Kept 10 minutes per instance: the next call does not download the too-big holidays again, and logs nothing new.
  s.reads.length = 0; s.warnings.length = 0;
  await s.call('employeeHome', `emp1_${cid}`);
  assert.ok(!s.reads.some(r => r.path === `companies/${cid}/settings/holidays` || r.path === `companies/${cid}/settings/geoZone`), 'too-big fields are not downloaded again');
  assert.equal(s.warnings.length, 0);
});

test('normal settings: the same answers as before (employee open, manager open, manager settings page)', async () => {
  const cid = 'set-normal'; await company(cid, NORMAL);
  await rest('PUT', `companies/${cid}/settings/liveAt`, Date.now());
  const raw = await rest('GET', `companies/${cid}/settings`), { liveAt, ...withoutMark } = raw; void liveAt;
  const now = Date.now(), s = server(CURRENT, { now });
  const home = await s.call('employeeHome', `emp1_${cid}`);
  const pick = (v, keys) => Object.fromEntries(keys.filter(k => v?.[k] !== undefined).map(k => [k, v[k]]));
  assert.equal(JSON.stringify(home.settings), JSON.stringify(pick(raw, ['checkIn', 'checkOut', 'weekendDays', 'holidays', 'geoZone'])), 'employee settings identical (same keys, same order)');
  assert.equal(JSON.stringify(home.workDays), JSON.stringify([0, 1, 2, 3, 4, 5, 6])); assert.equal(home.startTime, '08:00');
  const mgr = await s.call('managerHome', `mgr_${cid}`, {}).catch(e => { throw Error(e.message + ' :: ' + JSON.stringify(s.errors).slice(0, 600)); });
  assert.equal(JSON.stringify(mgr.settings), JSON.stringify(withoutMark), 'manager settings identical (same keys, same order: the dashboard fingerprint does not change)');
  const page = await s.call('managerList', `mgr_${cid}`, { kind: 'settings' });
  assert.equal(JSON.stringify(page.settings), JSON.stringify(withoutMark), 'manager settings page: every field the page uses');
  assert.equal(s.warnings.length, 0, 'nothing logged for normal values');
  if (BEFORE) {
    const b = server(BEFORE, { now }), strip = v => { const { serverTime, serverCold, ...rest } = v; void serverTime; void serverCold; return rest; }; // per-instance state, not behaviour
    assert.equal(JSON.stringify(strip(await s.call('employeeHome', `emp1_${cid}`))), JSON.stringify(strip(await b.call('employeeHome', `emp1_${cid}`))), 'employee open: same answer as the previous code');
    const [m1, m0] = [await s.call('managerHome', `mgr_${cid}`, {}), await b.call('managerHome', `mgr_${cid}`, {})];
    assert.equal(m1.dash?.token ?? m1.dashToken ?? null, m0.dash?.token ?? m0.dashToken ?? null, 'manager open: same dashboard fingerprint');
    assert.equal(JSON.stringify(m1.settings), JSON.stringify(m0.settings));
  }
});

test('normal settings: check-in still follows the windows, weekend and holidays exactly as before', async () => {
  const cid = 'set-rules'; const today = new Date().toISOString().slice(0, 10);
  await company(cid, { ...NORMAL, holidays: { h1: { date: today, name: 'عطلة اليوم', active: true } } });
  const s = server(CURRENT);
  await assert.rejects(s.call('recordAttendance', `emp1_${cid}`, { type: 'in', proof: 'in1', location: { lat: 33.3, lng: 44.4, accuracy: 20 } }), /ليس يوم عمل/, 'a holiday today is still not a work day');
  await rest('PUT', `companies/${cid}/settings/holidays/h1/active`, false);
  const r = await s.call('recordAttendance', `emp1_${cid}`, { type: 'in', proof: 'in1', location: { lat: 33.3, lng: 44.4, accuracy: 20 } });
  assert.equal(r.date, today, 'an inactive holiday does not block the check-in');
});
