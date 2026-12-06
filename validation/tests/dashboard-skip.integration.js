'use strict';
// v6.14 (owner, 30 Nov 2026): the manager dashboard answers "unchanged" only when NOTHING it shows has changed.
// REAL server code + LOCAL emulators (database, auth). With BASMA_BEFORE_FILE=<previous index.js> the "unchanged"
// check must FAIL there (the previous code always sends everything).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST, NS = 'demo-basma-dash-default-rtdb';
const CURRENT = process.env.BASMA_CURRENT_FILE || path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
let serial = 0; const apps = [];
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
function server(file, { now } = {}) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `dash-${++serial}`); apps.push(app);
  const webauthn = { async generateRegistrationOptions() { return { challenge: `c-${++serial}`, user: { id: 'dQ' } }; }, async generateAuthenticationOptions() { return { challenge: `c-${++serial}` }; },
    async verifyRegistrationResponse(o) { return { verified: true, registrationInfo: { credential: { id: o?.response?.id || 'cred-new', publicKey: Buffer.from('key'), counter: 0, transports: [] }, credentialDeviceType: 'singleDevice', credentialBackedUp: false } }; },
    async verifyAuthenticationResponse(o) { return { verified: true, authenticationInfo: { newCounter: o.credential.counter + 1 } }; } };
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': webauthn, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error() {}, log() {}, info() {}, warn() {} }, Date: now ? fakeDate(now) : Date, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return { exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
const TODAY = new Date().toISOString().slice(0, 10), TOMORROW = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
async function company(cid) {
  const info = { nameAr: cid, status: 'active', expiresAt: Date.now() + 90 * 864e5, timeZone: 'UTC', maxEmployees: 20 };
  await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '00:00', to: '23:58' }, checkOut: { from: '23:58', to: '23:59' }, weekendDays: [9] },
    warehouses: { w1: { name: 'فرع 1', active: true, geoZone: { lat: 33.3, lng: 44.4, radius: 300, enabled: true } }, w2: { name: 'فرع 2', active: true } },
    employees: { e1: { name: 'أحمد', empId: '1', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع 1', credId: 'cred-e1', createdAt: 1 }, e2: { name: 'علي', empId: '2', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع 1', createdAt: 1 }, e3: { name: 'سارة', empId: '3', status: 'pending_activation', warehouseId: 'w1', warehouseName: 'فرع 1', createdAt: 1 } },
    notifications: { admin: { n1: { type: 'checkin', message: 'نشاط', timestamp: new Date().toISOString(), read: false } } } });
  await rest('PATCH', '', { [`companyDirectory/${cid}`]: info, [`employeeIndex/${cid}/count`]: 3, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 },
    [`access/emp1_${cid}`]: { role: 'employee', companyId: cid, employeeId: 'e1', enabled: true, version: 1 }, [`credentials/emp1_${cid}`]: { id: 'cred-e1', publicKey: 'a2V5', counter: 0, transports: [] },
    [`access/emp3_${cid}`]: { role: 'employee', companyId: cid, employeeId: 'e3', enabled: true, version: 1 }, [`accountLinks/${cid}/manager`]: `mgr_${cid}` });
}
// One write = one scenario on a fresh company: token before, the write, then the dashboard with the OLD token.
const WRITES = {
  'a check-in (records, through the projection)': async (s, cid) => {
    await rest('PUT', `proofs/emp1_${cid}/in1`, { intent: 'in', version: 1, expiresAt: Date.now() + 3600e3 });
    const r = await s.call('recordAttendance', `emp1_${cid}`, { type: 'in', proof: 'in1', location: { lat: 33.3, lng: 44.4, accuracy: 20 } });
    await s.exports.projectAttendance({ params: { cid, eid: 'e1', date: r.date } });
    return home => Object.values(home.records).some(x => x.empId === 'e1' && x.type === 'in');
  },
  'a leave request (badges)': async (s, cid) => { await rest('PUT', `access/emp2_${cid}`, { role: 'employee', companyId: cid, employeeId: 'e2', enabled: true, version: 1 }); await s.call('submitRequest', `emp2_${cid}`, { kind: 'leave', leaveType: 'paid', date: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), reason: 'سفر' }); return home => home.badges.leaves.length === 1; },
  'a leave approved (review)': async (s, cid) => { await rest('PUT', `companies/${cid}/leaves/l1`, { empId: 'e2', date: TODAY, status: 'pending', leaveType: 'paid', createdAt: Date.now() - 864e5 }); const t = await s.call('managerHome', `mgr_${cid}`); await s.call('reviewRequest', `mgr_${cid}`, { id: 'l1', collection: 'leaves', status: 'approved' }); return { token: t.dashToken, check: home => home.leaves.l1?.status === 'approved' }; },
  'settings (managerSettings timeWindows)': async (s, cid) => { await s.call('managerSettings', `mgr_${cid}`, { action: 'timeWindows', checkIn: { from: '07:00', to: '09:00' }, checkOut: { from: '15:00', to: '18:00' } }); return home => home.settings.checkIn.from === '07:00'; },
  'settings written directly by a page': async (s, cid) => { await rest('PATCH', `companies/${cid}/settings`, { weekendDays: [5] }); return home => JSON.stringify(home.settings.weekendDays) === '[5]'; },
  'a branch added (managerBranch)': async (s, cid) => { await s.call('managerBranch', `mgr_${cid}`, { action: 'add', name: 'فرع 3' }); return home => Object.values(home.warehouses).some(w => w.name === 'فرع 3'); },
  'a branch renamed directly by a page': async (s, cid) => { await rest('PATCH', `companies/${cid}/warehouses/w2`, { name: 'فرع جديد' }); return home => home.warehouses.w2.name === 'فرع جديد'; },
  'an employee schedule (managerSettings employeeSchedule)': async (s, cid) => { await s.call('managerSettings', `mgr_${cid}`, { action: 'employeeSchedule', employeeId: 'e2', schedule: { checkIn: { from: '09:00', to: '10:00' }, checkOut: { from: '17:00', to: '18:00' } } }); return home => home.employees.e2.schedule?.checkIn?.from === '09:00'; },
  'an employee disabled': async (s, cid) => { await s.call('disableEmployee', `mgr_${cid}`, { employeeId: 'e2' }); return home => home.employees.e2.status === 'rejected'; },
  'an employee transferred to another branch': async (s, cid) => { await s.call('transferEmployee', `mgr_${cid}`, { employeeId: 'e2', warehouseId: 'w2' }); return home => home.employees.e2.warehouseId === 'w2'; },
  'an employee activates the fingerprint (finishWebAuthn)': async (s, cid) => { const start = await s.call('beginWebAuthn', `emp3_${cid}`, { mode: 'register' }); await s.call('finishWebAuthn', `emp3_${cid}`, { challengeId: start.challengeId, response: { id: 'cred-e3', rawId: 'cred-e3' } }); return home => home.employees.e3.status === 'approved'; },
  'a device approved (managerDevice)': async (s, cid) => { await rest('PUT', `deviceApprovals/${cid}/e1`, { status: 'pending', credId: 'cred-e1', uid: `emp1_${cid}`, registeredAt: Date.now() }); const t = await s.call('managerHome', `mgr_${cid}`); await s.call('managerDevice', `mgr_${cid}`, { action: 'approve', employeeId: 'e1' }); return { token: t.dashToken, check: home => !home.badges.devices.includes('e1') }; },
  'admin notifications read directly by a page (badges)': async (s, cid) => { await rest('PATCH', `companies/${cid}/notifications/admin/n1`, { read: true }); return home => home.badges.unread.length === 0; },
  'company suspended by the seller (info)': async (s, cid) => { await rest('PATCH', `companies/${cid}/info`, { status: 'expired' }); return null; } // the call itself is refused for a suspended company = not stale
};
const scenarios = {
  'nothing changed -> "unchanged" (tiny answer, no employees, no records); the first open sends everything': async file => {
    const cid = `dnone${serial++}`; await company(cid); const s = server(file), uid = `mgr_${cid}`;
    const first = await s.call('managerHome', uid);
    assert.ok(first.employees?.e1 && first.dashToken, 'first open: full data + token');
    const again = await s.call('managerHome', uid, { dash: { token: first.dashToken } });
    assert.equal(again.unchanged, true, 'nothing changed -> unchanged'); assert.equal(again.employees, undefined); assert.equal(again.records, undefined);
    assert.ok(Array.isArray(again.badges?.leaves), 'badges still come');
    assert.ok(JSON.stringify(again).length < JSON.stringify(first).length / 2, 'much smaller answer');
  },
  'a raw direct employee write (not made by the app) is shown at the latest at the next hour': async file => {
    const cid = `draw${serial++}`; await company(cid); const now = Date.parse(`${TODAY}T10:10:00Z`), uid = `mgr_${cid}`;
    const t = (await server(file, { now }).call('managerHome', uid)).dashToken;
    await rest('PATCH', `companies/${cid}/employees/e2`, { name: 'علي محمد' });
    const sameHour = await server(file, { now: now + 30 * 60000 }).call('managerHome', uid, { dash: { token: t } });
    assert.equal(sameHour.unchanged, true, 'documented limit: same hour may still say unchanged (the app itself never writes employees directly)');
    const nextHour = await server(file, { now: now + 60 * 60000 }).call('managerHome', uid, { dash: { token: t } });
    assert.equal(nextHour.unchanged, undefined); assert.equal(nextHour.employees.e2.name, 'علي محمد', 'shown at the next hour');
  }
};
for (const [label, write] of Object.entries(WRITES)) scenarios[`stale never shown after: ${label}`] = async file => {
  const cid = `dw${serial++}`; await company(cid); const s = server(file), uid = `mgr_${cid}`;
  let token = (await s.call('managerHome', uid)).dashToken, check = await write(s, cid);
  if (check && typeof check === 'object') { token = check.token; check = check.check; }
  if (!check) { await assert.rejects(s.call('managerHome', uid, { dash: { token } }), 'suspended company: refused'); return; }
  const home = await s.call('managerHome', uid, { dash: { token } });
  assert.notEqual(home.unchanged, true, 'the old token must not match after this write'); assert.ok(check(home), 'the new data is in the answer');
};
for (const [name, run] of Object.entries(scenarios)) {
  test(`dashboard skip (current code): ${name}`, async () => { await run(CURRENT); });
  if (BEFORE && name.startsWith('nothing changed')) test(`dashboard skip (BEFORE the change, must FAIL): ${name}`, async () => { await assert.rejects(run(BEFORE), 'the previous server code never answers unchanged'); });
}
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
// ---- v6.17.1 (owner, 4 Dec 2026): refresh sends ONLY what changed (delta), merged by the phone into its copy ----
const askOf = h => ({ dash: { token: h.dashToken, since: h.since, date: h.date, hour: h.dashHour, dashVersion: h.dashVersion ?? null } });
const merge = (old, d) => { const { delta, records, employees, ...rest } = d; return { ...old, ...rest, records: { ...old.records, ...(records || {}) }, employees: employees || old.employees }; };
for (const [label, write] of Object.entries(WRITES)) test(`dashboard delta (current code): never stale after: ${label}`, async () => {
  const cid = `dd${serial++}`; await company(cid); const s = server(CURRENT), uid = `mgr_${cid}`;
  let first = await s.call('managerHome', uid), check = await write(s, cid);
  if (check && typeof check === 'object') { first = { ...first, dashToken: check.token }; check = check.check; }
  if (!check) { await assert.rejects(s.call('managerHome', uid, askOf(first))); return; }
  const answer = await s.call('managerHome', uid, askOf(first));
  assert.notEqual(answer.unchanged, true, 'the old token must not match after this write');
  const home = answer.delta ? merge(first, answer) : answer;
  assert.ok(check(home), 'the new data is in the merged copy');
});
const deltaSmall = async file => {
  const cid = `ddsmall${serial++}`; await company(cid); const s = server(file), uid = `mgr_${cid}`;
  const first = await s.call('managerHome', uid);
  await rest('PUT', `proofs/emp1_${cid}/in1`, { intent: 'in', version: 1, expiresAt: Date.now() + 3600e3 });
  const r = await s.call('recordAttendance', `emp1_${cid}`, { type: 'in', proof: 'in1', location: { lat: 33.3, lng: 44.4, accuracy: 20 } });
  await s.exports.projectAttendance({ params: { cid, eid: 'e1', date: r.date } });
  const d = await s.call('managerHome', uid, askOf(first));
  assert.equal(d.delta, true); assert.equal(d.employees, undefined, 'staff unchanged -> not sent');
  assert.deepEqual(Object.values(d.records).map(x => `${x.empId}/${x.type}`), ['e1/in'], 'only the new record');
  const full = await s.call('managerHome', uid);
  assert.ok(JSON.stringify(d).length < JSON.stringify(full).length, 'smaller than the full answer');
  const again = await s.call('managerHome', uid, askOf(merge(first, d)));
  assert.equal(again.unchanged, true, 'after merging, the next refresh is unchanged');
};
test('dashboard delta (current code): a check-in sends only that record, no staff list; much smaller than everything', () => deltaSmall(CURRENT));
if (BEFORE) test('dashboard delta (BEFORE the change, must FAIL): a check-in sends only that record', async () => { await assert.rejects(deltaSmall(BEFORE)); });
test('dashboard delta (current code): a staff change made through the server sends the staff list again', async () => {
  const cid = `ddstaff${serial++}`; await company(cid); const s = server(CURRENT), uid = `mgr_${cid}`;
  const first = await s.call('managerHome', uid);
  await s.call('transferEmployee', uid, { employeeId: 'e2', warehouseId: 'w2' });
  const d = await s.call('managerHome', uid, askOf(first));
  assert.equal(d.delta, true); assert.equal(d.employees.e2.warehouseId, 'w2');
});
test('dashboard delta (current code): a new hour, another date, a missing cursor or too many changes -> everything', async () => {
  const cid = `ddfull${serial++}`; await company(cid); const now = Date.parse(`${TODAY}T10:10:00Z`), uid = `mgr_${cid}`;
  const first = await server(CURRENT, { now }).call('managerHome', uid);
  await rest('PATCH', `companies/${cid}/notifications/admin/n1`, { read: true }); // any change -> the token differs
  const nextHour = await server(CURRENT, { now: now + 60 * 60000 }).call('managerHome', uid, askOf(first));
  assert.equal(nextHour.delta, undefined); assert.ok(nextHour.employees?.e1, 'new hour: everything');
  const otherDate = await server(CURRENT, { now }).call('managerHome', uid, { dash: { ...askOf(first).dash, date: TOMORROW } });
  assert.equal(otherDate.delta, undefined); assert.ok(otherDate.employees?.e1);
  const noCursor = await server(CURRENT, { now }).call('managerHome', uid, { dash: { token: first.dashToken } });
  assert.equal(noCursor.delta, undefined); assert.ok(noCursor.employees?.e1, 'old phones (token only) keep the full answer');
  const many = {}; for (let i = 0; i < 501; i++) many[`changeLog/${cid}/${pushKey(now - 1000 + i, i)}`] = { col: 'records', id: `x${i}`, at: now };
  await rest('PATCH', '', many);
  const tooMany = await server(CURRENT, { now: now + 2000 }).call('managerHome', uid, askOf(first));
  assert.equal(tooMany.delta, undefined); assert.ok(tooMany.employees?.e1, 'more than 500 changes: everything');
});
function pushKey(ms, i) { const C = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'; let out = ''; for (let k = 0; k < 8; k++) { out = C.charAt(ms % 64) + out; ms = Math.floor(ms / 64); } return out + String(i).padStart(12, '0'); }
// v6.17.1 (owner, 4 Dec 2026): the page warms the check-in functions ONLY when employeeHome ran on a just-started instance.
const coldFlag = async file => {
  const cid = `dcold${serial++}`; await company(cid); const s = server(file);
  assert.equal((await s.call('employeeHome', `emp1_${cid}`)).serverCold, true, 'first call of a new instance: cold');
  assert.equal((await s.call('employeeHome', `emp1_${cid}`)).serverCold, false, 'same instance again: warm -> no warm-up calls');
};
test('warm-up only when cold (current code): employeeHome says whether its instance was cold', () => coldFlag(CURRENT));
if (BEFORE) test('warm-up only when cold (BEFORE the change, must FAIL)', async () => { await assert.rejects(coldFlag(BEFORE)); });
// v6.17.4 (owner, 6 Dec 2026): live updates. Every change the manager sees moves companies/{cid}/settings/liveAt (a time
// ONLY, no personal data); the manager page listens to that one value. managerHome never sends it as dashboard data.
const LIVE_EVENTS = ['a check-in (records, through the projection)', 'a leave request (badges)', 'a leave approved (review)', 'an employee activates the fingerprint (finishWebAuthn)', 'an employee disabled'];
async function liveMarker(file, label) {
  const cid = `live${++serial}`; await company(cid); const s = server(file);
  const before = await rest('GET', `companies/${cid}/settings/liveAt`);
  await new Promise(r => setTimeout(r, 5));
  if (label === 'an excuse request') { await rest('PATCH', `companies/${cid}/settings`, { checkIn: { from: '00:00', to: '00:01' } }); await rest('PUT', `access/emp2_${cid}`, { role: 'employee', companyId: cid, employeeId: 'e2', enabled: true, version: 1 }); await s.call('submitRequest', `emp2_${cid}`, { kind: 'excuse', type: 'no_checkin', reason: 'تأخرت بسبب الزحام' }); }
  else await WRITES[label](s, cid);
  const after = await rest('GET', `companies/${cid}/settings/liveAt`);
  assert.equal(typeof after, 'number', `${label}: the marker is a plain time (number), nothing else`);
  assert.ok(after > (before || 0) && after <= Date.now() + 1000, `${label}: the marker moved`);
  const home = await s.call('managerHome', `mgr_${cid}`, {});
  assert.equal(Object.prototype.hasOwnProperty.call(home.settings || {}, 'liveAt'), false, 'the marker is not sent as dashboard data');
}
for (const label of [...LIVE_EVENTS, 'an excuse request']) test(`live marker (current code): moves after ${label}`, () => liveMarker(CURRENT, label));
if (BEFORE) test('live marker (BEFORE the change, must FAIL): a check-in moves it', async () => { await assert.rejects(liveMarker(BEFORE, LIVE_EVENTS[0])); });
test('live marker (current code): nothing changed -> the marker does not move (a dashboard read writes nothing)', async () => {
  const cid = `live${++serial}`; await company(cid); const s = server(CURRENT);
  await s.call('managerHome', `mgr_${cid}`, {}); await s.call('employeeHome', `emp1_${cid}`, {});
  assert.equal(await rest('GET', `companies/${cid}/settings/liveAt`), null);
});
