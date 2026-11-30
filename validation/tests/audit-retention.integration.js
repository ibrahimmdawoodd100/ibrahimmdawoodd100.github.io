'use strict';
// v6.13 (owner, 29 Nov 2026): audit entries are kept 45 days, like the attendance records. REAL server code + LOCAL
// database emulator: firebase emulators:exec --only database --project demo-basma 'node --test tests/audit-retention.integration.js'
// With BASMA_BEFORE_FILE=<the previous index.js> the same checks must FAIL there (proof the test checks the change).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp, deleteApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const CURRENT = path.join(__dirname, '../functions/index.js'), BEFORE = process.env.BASMA_BEFORE_FILE || '';
const DAY = 86400000, NOW = Date.parse('2027-02-20T03:00:00Z'); // purge active since 2027-01-10; cutoff = 2027-01-06
let serial = 0;
const apps = []; // closed at the end so the test run ends by itself
test.after(async () => { for (const app of apps) await deleteApp(app).catch(() => {}); });
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
function loadServer(file, ns, { now = NOW, bucket } = {}) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: `https://${ns}.firebaseio.com` }, `audit-${++serial}`); apps.push(app);
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({ bucket: () => bucket }) }, 'firebase-functions/v2/https': { onCall: (o, fn) => fn, HttpsError },
    'firebase-functions/v2/database': { onValueWritten: (o, fn) => fn }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => fn },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'BACKUP_BUCKET' ? 'audit-test-bucket' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': {}, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error() {}, log() {}, info() {}, warn() {} }, Date: fakeDate(now), URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context.exports;
}
const rest = async (ns, method, p, body) => { const r = await fetch(`http://${HOST}/${p}.json?ns=${ns}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Error(`${method} ${p} ${r.status}`); return r.json(); };
const PUSH = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
const pushKey = (ms, n) => { let out = ''; for (let i = 0; i < 8; i++) { out = PUSH.charAt(ms % 64) + out; ms = Math.floor(ms / 64); } return out + String(n).padStart(12, '0').replace(/\d/g, d => PUSH.charAt(Number(d) + 20)); };
const dateOf = ms => new Date(ms).toISOString().slice(0, 10);
const COMPANIES = { A: 'UTC', B: 'UTC', C: 'Asia/Baghdad', A_1: 'UTC', E: 'UTC' }; // E: no audit entries; A_1: a company id that starts like "A_"
// Audit entries aged 1..60 days for A, B, C (check-in form and push form), A_1 (check-in form), plus outside data.
async function seed(ns, { extraOld = 0 } = {}) {
  await rest(ns, 'PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8')));
  const audit = {}, age = {};
  for (const [cid, zone] of Object.entries(COMPANIES)) await rest(ns, 'PUT', `companyDirectory/${cid}`, { nameAr: cid, status: 'active', timeZone: zone, expiresAt: NOW + 365 * DAY });
  let n = 0;
  for (let a = 1; a <= 60; a++) {
    const at = NOW - a * DAY, date = dateOf(at);
    for (const cid of ['A', 'B', 'C', 'A_1']) { const key = `attendance_${cid}_${date}_e1_in`; audit[key] = { actor: 'u1', action: 'attendance.record', target: `${cid}/e1`, at, type: 'in' }; age[key] = a; }
    for (const cid of ['A', 'B']) { const key = pushKey(at, ++n); audit[key] = { actor: `mgr_${cid}`, action: 'branch.rename', target: cid, details: {}, at }; age[key] = a; }
  }
  for (let i = 0; i < extraOld; i++) { const at = NOW - (46 + (i % 14)) * DAY - i, key = pushKey(at, 100000 + i); audit[key] = { actor: 'seller', action: 'company.update', target: 'B', details: {}, at }; age[key] = 46 + (i % 14); } // first-run backlog
  await rest(ns, 'PUT', 'audit', audit);
  await rest(ns, 'PUT', 'auditArchive', { old: { at: NOW - 90 * DAY } }); // outside audit/: must never be touched
  await rest(ns, 'PUT', 'companies/A/notes', { old: { at: NOW - 90 * DAY } });
  return age;
}
const keysNow = async ns => Object.keys((await rest(ns, 'GET', 'audit')) || {});
const scenarios = {
  'audit older than 45 days deleted, the rest kept; second run = no change; a missed day is caught up; outside data untouched': async (file, tag, t) => {
    const ns = `demo-audit-${tag}-default-rtdb`, age = await seed(ns);
    const before = Object.keys(age).length, old = Object.keys(age).filter(k => age[k] > 45);
    await loadServer(file, ns).cleanupSecurityState({});
    const after1 = new Set(await keysNow(ns));
    t?.diagnostic?.(`first run: ${before} audit entries, deleted ${before - after1.size} (expected ${old.length}), kept ${after1.size}`);
    for (const k of Object.keys(age)) assert.equal(after1.has(k), age[k] <= 45, `${k} (age ${age[k]} days) ${age[k] <= 45 ? 'kept' : 'deleted'}`);
    await loadServer(file, ns).cleanupSecurityState({});
    assert.deepEqual([...new Set(await keysNow(ns))].sort(), [...after1].sort(), 'second run the same day changes nothing');
    await loadServer(file, ns, { now: NOW + 2 * DAY }).cleanupSecurityState({}); // the next day's run was missed
    const after3 = new Set(await keysNow(ns));
    for (const k of Object.keys(age)) assert.equal(after3.has(k), age[k] + 2 <= 45, `missed day caught up: ${k} (age ${age[k] + 2})`);
    assert.ok(await rest(ns, 'GET', 'auditArchive/old'), 'outside audit/ untouched'); assert.ok(await rest(ns, 'GET', 'companies/A/notes/old'), 'company data untouched');
  },
  'first-run backlog of 4,500 old entries is deleted in pages of 2,000; the company id "A_1" is never deleted by company "A"': async (file, tag) => {
    const ns = `demo-auditb-${tag}-default-rtdb`, age = await seed(ns, { extraOld: 4500 });
    await loadServer(file, ns).cleanupSecurityState({});
    const left = await keysNow(ns);
    assert.equal(left.filter(k => age[k] > 45).length, 0, 'every old entry gone (3 pages)');
    assert.equal(left.filter(k => k.startsWith('attendance_A_1_')).length, 45, 'A_1 keeps its 45 young entries');
  },
  'the daily backup still includes every audit entry of the last 45 days (and none older)': async (file, tag) => {
    const ns = `demo-auditk-${tag}-default-rtdb`, age = await seed(ns);
    await loadServer(file, ns).cleanupSecurityState({});
    const store = {}, bucket = { getMetadata: async () => [{ iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } } }], file: name => ({ save: async bytes => { store[name] = String(bytes); } }) };
    await loadServer(file, ns, { bucket }).dailyBackup({});
    const manifest = JSON.parse(store[Object.keys(store).find(n => n.endsWith('/manifest.json'))]), saved = new Set();
    for (const f of manifest.files.filter(f => f.collection === 'audit')) for (const k of Object.keys(JSON.parse(store[f.fileName]))) saved.add(k);
    const young = Object.keys(age).filter(k => age[k] <= 45);
    assert.equal(young.filter(k => !saved.has(k)).length, 0, 'every audit entry of the last 45 days is in the backup');
    assert.equal([...saved].filter(k => age[k] > 45).length, 0, 'no deleted entry in the backup');
  },
  'a company with no audit entries (and an empty audit) works': async (file, tag) => {
    const ns = `demo-audite-${tag}-default-rtdb`;
    await rest(ns, 'PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8')));
    await rest(ns, 'PUT', 'companyDirectory/E', { nameAr: 'E', status: 'active', timeZone: 'UTC', expiresAt: NOW + 365 * DAY });
    await rest(ns, 'PUT', 'audit/x', { at: NOW - 60 * DAY, actor: 'seller', action: 'old', target: 'E' }); // one old push-less key: not a push id
    await loadServer(file, ns).cleanupSecurityState({});
    assert.ok(await rest(ns, 'GET', 'audit/x'), 'a key that is neither a push id nor a check-in key is never deleted');
    await rest(ns, 'DELETE', 'audit');
    await loadServer(file, ns).cleanupSecurityState({}); // empty audit: no error
    const ns2 = `demo-auditf-${tag}-default-rtdb`, age = await seed(ns2);
    await loadServer(file, ns2).cleanupSecurityState({});
    assert.equal((await keysNow(ns2)).filter(k => age[k] > 45).length, 0, 'with company E (no entries) present, the others are cleaned');
  }
};
for (const [name, run] of Object.entries(scenarios)) {
  test(`audit retention (current code): ${name}`, async t => { await run(CURRENT, `c${serial++}`, t); });
  if (BEFORE && !name.startsWith('a company with no audit')) test(`audit retention (BEFORE the change, must FAIL): ${name}`, async () => { await assert.rejects(run(BEFORE, `b${serial++}`), 'the previous server code must fail this check'); });
}
