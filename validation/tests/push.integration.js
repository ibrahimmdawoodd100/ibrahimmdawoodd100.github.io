'use strict';
// v7.0b (owner, 9 Dec 2026): phone (system) notifications through Firebase Cloud Messaging.
// REAL server code + LOCAL emulators (database, auth). Only Google's sender is replaced by a recorder (FCM has no
// emulator); it can also answer "this phone address is dead". With BASMA_CURRENT_FILE=<previous index.js> these FAIL.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST, NS = 'demo-basma-push-default-rtdb';
const CURRENT = process.env.BASMA_CURRENT_FILE || path.join(__dirname, '../functions/index.js');
let serial = 0; const apps = [];
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
const T0 = Date.UTC(2026, 11, 9, 10, 0, 0); // 9 Dec 2026 10:00 UTC
const sends = [], deadTokens = new Set();
const messagingMock = { getMessaging: () => ({ async sendEachForMulticast(message) {
  sends.push(JSON.parse(JSON.stringify(message)));
  return { responses: message.tokens.map(t => (deadTokens.has(t) ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true })) };
} }) };
let adminApp;
function admin() { return adminApp ||= (() => { const a = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `push-admin-${++serial}`); apps.push(a); return a; })(); }
function server(now = T0) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${NS}.firebaseio.com` }, `push-${++serial}`); apps.push(app);
  const errors = [];
  const webauthn = { async generateRegistrationOptions() { return { challenge: `c-${++serial}`, user: { id: 'dQ' } }; }, async generateAuthenticationOptions() { return { challenge: `c-${++serial}` }; },
    async verifyRegistrationResponse() { return { verified: false }; }, async verifyAuthenticationResponse() { return { verified: false }; } };
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({}) }, 'firebase-admin/messaging': messagingMock, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError }, 'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn },
    'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? '' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': webauthn, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error: (...a) => errors.push(a), log() {}, info() {}, warn() {} },
    Date: fakeDate(now), URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(CURRENT, 'utf8'), context, { filename: CURRENT });
  return { errors, exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}
const rest = async (method, p, body, auth = 'Bearer owner') => {
  const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: auth ? { Authorization: auth } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
  return auth ? r.json() : r;
};
test.before(async () => { await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); });
const tok = name => `fcm_${name}_${'A'.repeat(40)}`;
const SETTINGS = { checkIn: { from: '00:00', to: '23:58' }, checkOut: { from: '23:58', to: '23:59' }, weekendDays: [9], startTime: '08:00', geoZone: { enabled: false } };
async function company(cid) {
  const info = { nameAr: cid, status: 'active', expiresAt: T0 + 90 * 864e5, timeZone: 'UTC', maxEmployees: 20 };
  const emp = (name, empId) => ({ name, empId, status: 'approved', warehouseId: 'w1', warehouseName: 'فرع 1', credId: `cred-${empId}`, createdAt: 1 });
  await rest('PUT', `companies/${cid}`, { info, settings: SETTINGS, warehouses: { w1: { name: 'فرع 1', active: true, geoZone: { lat: 33.3, lng: 44.4, radius: 300, enabled: false } } },
    employees: { e1: emp('أحمد السري', '1'), e2: emp('سارة', '2'), e3: emp('علي', '3') } });
  const patch = { [`companyDirectory/${cid}`]: info, [`employeeIndex/${cid}/count`]: 3, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 }, [`accountLinks/${cid}/manager`]: `mgr_${cid}` };
  for (const [eid, n] of [['e1', 1], ['e2', 2], ['e3', 3]]) {
    patch[`access/emp${n}_${cid}`] = { role: 'employee', companyId: cid, employeeId: eid, enabled: true, version: 1 };
    patch[`accountLinks/${cid}/employees/${eid}`] = `emp${n}_${cid}`;
    patch[`credentials/emp${n}_${cid}`] = { id: `cred-${n}`, publicKey: 'a2V5', counter: 0, transports: ['internal'] };
  }
  await rest('PATCH', '', patch);
}
const tokensOf = async uid => (await rest('GET', `pushTokens/${uid}`)) || {};
const sentTo = (since, token) => sends.slice(since).filter(m => m.tokens.includes(token));

test('registerPush stores the phone server-side (app from the login), refuses bad input, keeps 5 phones, and a shared phone follows its new owner', async () => {
  const cid = 'push-reg'; await company(cid); const s = server();
  await s.call('registerPush', `mgr_${cid}`, { token: tok('m1') });
  let saved = Object.values(await tokensOf(`mgr_${cid}`));
  assert.equal(saved.length, 1); assert.equal(saved[0].token, tok('m1')); assert.equal(saved[0].app, 'manager');
  await s.call('registerPush', `emp1_${cid}`, { token: tok('e1'), app: 'manager' });
  assert.equal(Object.values(await tokensOf(`emp1_${cid}`))[0].app, 'employee', 'the page cannot choose the app');
  for (const bad of ['', 'short', '<script>alert(1)</script>xxxxxxxxxxxxxxxx', 42, null, 'x'.repeat(5000)]) {
    await assert.rejects(s.call('registerPush', `mgr_${cid}`, { token: bad }), e => e.code === 'invalid-argument', `refuses ${String(bad).slice(0, 20)}`);
  }
  await assert.rejects(s.call('registerPush', 'nobody', { token: tok('x') }), 'an unknown login cannot register');
  for (let i = 2; i <= 7; i++) await server(T0 + i * 1000).call('registerPush', `mgr_${cid}`, { token: tok(`m${i}`) });
  saved = Object.values(await tokensOf(`mgr_${cid}`)).map(t => t.token).sort();
  assert.deepEqual(saved, ['m3', 'm4', 'm5', 'm6', 'm7'].map(tok).sort(), 'at most 5 phones, the newest kept');
  // Employee 2 signs in on employee 1's phone: the phone leaves employee 1.
  await s.call('registerPush', `emp2_${cid}`, { token: tok('e1') });
  assert.equal(Object.keys(await tokensOf(`emp1_${cid}`)).length, 0);
  assert.equal(Object.values(await tokensOf(`emp2_${cid}`))[0].token, tok('e1'));
  await s.call('unregisterPush', `emp2_${cid}`, { token: tok('e1') });
  assert.equal(Object.keys(await tokensOf(`emp2_${cid}`)).length, 0, 'logout removes this phone');
});

test('pages can never read or write the phone list or the switch (rules unchanged: catch-all deny)', async () => {
  for (const p of ['pushTokens/x', 'pushTokenOwners/x', 'pushThrottle/x', 'pushBroadcasts/x', 'serverConfig/pushEnabled']) {
    assert.equal((await rest('GET', p, undefined, null)).status, 401, `read ${p}`);
    assert.equal((await rest('PUT', p, { token: tok('evil') }, null)).status, 401, `write ${p}`);
  }
});

test('a new request pushes the manager with generic text only (no name, no reason); a check-in pushes nobody', async () => {
  const cid = 'push-req'; await company(cid); const s = server();
  await s.call('registerPush', `mgr_${cid}`, { token: tok('mgr') });
  const before = sends.length;
  await s.call('submitRequest', `emp1_${cid}`, { kind: 'leave', leaveType: 'paid', date: '2026-12-15', reason: 'سبب سري جدا' });
  const pushes = sentTo(before, tok('mgr'));
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0].data, { title: 'بصمة', body: 'طلب إجازة جديد', kind: 'leave_new', tag: 'basma-leave_new' });
  assert.equal(pushes[0].webpush.headers.Urgency, 'high');
  const text = JSON.stringify(pushes[0]);
  assert.ok(!text.includes('أحمد') && !text.includes('سري') && !text.includes('2026-12-15'), 'no name, reason or date on the lock screen');
  // In-app notification is still written exactly as before.
  const admin = Object.values((await rest('GET', `companies/${cid}/notifications/admin`)) || {});
  assert.equal(admin.length, 1); assert.equal(admin[0].type, 'leave_new');
  // A check-in (any outcome) never pushes anyone.
  await server(T0 + 60000).call('registerPush', `emp1_${cid}`, { token: tok('emp1') });
  const mark = sends.length;
  await server(T0 + 60000).call('recordAttendance', `emp1_${cid}`, { type: 'in', proof: 'none', location: { lat: 33.3, lng: 44.4, accuracy: 20 } }).catch(() => {});
  assert.equal(sends.length, mark, 'check-in: no push');
});

test('a decision, a device result and a private message push the right employee only; dead phones are removed', async () => {
  const cid = 'push-emp'; await company(cid); const s = server();
  await s.call('registerPush', `emp1_${cid}`, { token: tok('alive') });
  await server(T0 + 1).call('registerPush', `emp1_${cid}`, { token: tok('dead') });
  await s.call('registerPush', `emp2_${cid}`, { token: tok('other') });
  deadTokens.add(tok('dead'));
  await rest('PUT', `companies/${cid}/leaves/L1`, { empId: 'e1', empName: 'أحمد السري', status: 'pending', date: '2026-12-20', leaveType: 'paid', reason: 'r', createdAt: T0 - 864e5 });
  let mark = sends.length;
  await s.call('reviewRequest', `mgr_${cid}`, { collection: 'leaves', id: 'L1', status: 'approved' });
  let pushes = sends.slice(mark);
  assert.equal(pushes.length, 1); assert.equal(pushes[0].data.kind, 'leaves_res'); assert.equal(pushes[0].data.body, 'تم الرد على طلب الإجازة');
  assert.deepEqual(pushes[0].tokens.sort(), [tok('alive'), tok('dead')].sort(), 'employee 1 phones only, never employee 2');
  assert.deepEqual(Object.values(await tokensOf(`emp1_${cid}`)).map(t => t.token), [tok('alive')], 'the dead phone is removed');
  // Device approved (31 s later: past the per-person gap).
  await rest('PUT', `deviceApprovals/${cid}/e1`, { status: 'pending', credId: 'cred-1', uid: `emp1_${cid}`, label: 'هاتف' });
  mark = sends.length;
  await server(T0 + 31000).call('managerDevice', `mgr_${cid}`, { employeeId: 'e1', action: 'approve' });
  pushes = sends.slice(mark); assert.equal(pushes.length, 1); assert.equal(pushes[0].data.kind, 'device_ok'); assert.deepEqual(pushes[0].tokens, [tok('alive')]);
  // Private message: generic text, never the message itself.
  mark = sends.length;
  await server(T0 + 62000).call('sendNotification', `mgr_${cid}`, { kind: 'private_msg', employeeId: 'e2', message: 'راتبك متأخر' });
  pushes = sends.slice(mark); assert.equal(pushes.length, 1); assert.deepEqual(pushes[0].tokens, [tok('other')]);
  assert.equal(pushes[0].data.body, 'رسالة جديدة من الإدارة'); assert.ok(!JSON.stringify(pushes[0]).includes('راتبك'));
});

test('anti-spam: 1 push per 30 s per person; a broadcast reaches everyone in one send, at most 10 an hour per company', async () => {
  const cid = 'push-spam'; await company(cid); const s = server();
  for (const n of [1, 2, 3]) await s.call('registerPush', `emp${n}_${cid}`, { token: tok(`b${n}`) });
  let mark = sends.length;
  await s.call('sendNotification', `mgr_${cid}`, { kind: 'mission', employeeId: 'e1', message: 'مهمة 1' });
  await server(T0 + 10000).call('sendNotification', `mgr_${cid}`, { kind: 'mission', employeeId: 'e1', message: 'مهمة 2' });
  assert.equal(sentTo(mark, tok('b1')).length, 1, 'second push within 30 s is not sent');
  await server(T0 + 41000).call('sendNotification', `mgr_${cid}`, { kind: 'mission', employeeId: 'e1', message: 'مهمة 3' });
  assert.equal(sentTo(mark, tok('b1')).length, 2, 'after 30 s it is sent again');
  const inApp = Object.values((await rest('GET', `companies/${cid}/notifications/e1`)) || {});
  assert.equal(inApp.length, 3, 'every in-app notification is still written');
  mark = sends.length;
  for (let i = 0; i < 12; i++) await server(T0 + 100000 + i * 1000).call('sendNotification', `mgr_${cid}`, { kind: 'broadcast', message: `إعلان ${i}` });
  const broadcasts = sends.slice(mark);
  assert.equal(broadcasts.length, 10, 'at most 10 broadcast pushes an hour');
  assert.deepEqual(broadcasts[0].tokens.sort(), [tok('b1'), tok('b2'), tok('b3')].sort(), 'one send reaches every employee phone');
  await server(T0 + 3600000 + 1000).call('sendNotification', `mgr_${cid}`, { kind: 'broadcast', message: 'ساعة جديدة' });
  assert.equal(sends.length - mark, 11, 'the next hour pushes again');
});

test('one switch: serverConfig/pushEnabled = false stops every push (in-app notifications continue)', async () => {
  const cid = 'push-off'; await company(cid);
  await server().call('registerPush', `emp1_${cid}`, { token: tok('off') });
  await rest('PUT', 'serverConfig/pushEnabled', false);
  try {
    const mark = sends.length;
    const result = await server(T0 + 5000).call('registerPush', `emp1_${cid}`, { token: tok('off') });
    assert.equal(result.enabled, false, 'the page is told pushes are off');
    await server(T0 + 5000).call('sendNotification', `mgr_${cid}`, { kind: 'private_msg', employeeId: 'e1', message: 'رسالة' });
    assert.equal(sends.length, mark, 'no push while switched off');
    assert.equal(Object.keys((await rest('GET', `companies/${cid}/notifications/e1`)) || {}).length, 1, 'in-app notification still written');
  } finally { await rest('DELETE', 'serverConfig'); }
  const mark = sends.length;
  await server(T0 + 99000).call('sendNotification', `mgr_${cid}`, { kind: 'private_msg', employeeId: 'e1', message: 'رسالة 2' });
  assert.equal(sends.length, mark + 1, 'back on when the switch is removed');
});

test('a reset, a disabled employee or a password change removes that login\'s phones', async () => {
  const cid = 'push-clear'; await company(cid); const auth = getAuth(admin());
  for (const uid of [`mgr_${cid}`, `emp1_${cid}`, `emp2_${cid}`, `emp3_${cid}`]) await auth.createUser({ uid, email: `${uid}@basma.app`, password: 'x'.repeat(20) }).catch(() => {});
  const s = server(Date.now());
  for (const uid of [`emp1_${cid}`, `emp2_${cid}`, `emp3_${cid}`, `mgr_${cid}`]) await s.call('registerPush', uid, { token: tok(uid) });
  await s.call('employeeAccount', `mgr_${cid}`, { employeeId: 'e1' });
  assert.equal(Object.keys(await tokensOf(`emp1_${cid}`)).length, 0, 'employee reset');
  await s.call('disableEmployee', `mgr_${cid}`, { employeeId: 'e2' });
  assert.equal(Object.keys(await tokensOf(`emp2_${cid}`)).length, 0, 'disabled employee');
  await s.call('changePassword', `emp3_${cid}`, { password: 'n'.repeat(20) });
  assert.equal(Object.keys(await tokensOf(`emp3_${cid}`)).length, 0, 'password change');
  assert.equal(Object.keys(await tokensOf(`mgr_${cid}`)).length, 1, 'other logins keep theirs');
});

test('the daily cleanup removes phone addresses not refreshed for 60 days and keeps fresh ones', async () => {
  const now = Date.now(), old = now - 62 * 864e5;
  await rest('PATCH', '', { 'pushTokens/u-old/k1': { token: tok('o'), app: 'employee', at: old - 60 * 864e5, expiresAt: old }, 'pushTokens/u-new/k2': { token: tok('n'), app: 'employee', at: now, expiresAt: now + 60 * 864e5 },
    'pushTokenOwners/k1': { uid: 'u-old', expiresAt: old }, 'pushTokenOwners/k2': { uid: 'u-new', expiresAt: now + 60 * 864e5 } });
  await server(now).exports.cleanupSecurityState();
  assert.equal(await rest('GET', 'pushTokens/u-old'), null);
  assert.ok(await rest('GET', 'pushTokens/u-new/k2'));
  assert.equal(await rest('GET', 'pushTokenOwners/k1'), null);
  assert.ok(await rest('GET', 'pushTokenOwners/k2'));
});
