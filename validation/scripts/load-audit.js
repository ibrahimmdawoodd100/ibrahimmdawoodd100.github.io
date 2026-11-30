'use strict';
// Launch-readiness load simulation (29 Nov 2026). LOCAL emulators only, zero cost, no deploy.
// Run: firebase emulators:exec --only database,auth --project demo-basma 'node scripts/load-audit.js'
// Real: functions/index.js (all server logic), policy.js, report-model.js, the project's real database rules + indexes,
// the RTDB emulator. Wrapped only: onCall/trigger plumbing (handlers called directly) and the WebAuthn signature check.
// Counts every database operation the server makes (reads, bytes read, writes, transactions) per call.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const fromFunctions = require('node:module').createRequire(require.resolve('../functions/package.json'));
const { initializeApp } = fromFunctions('firebase-admin/app');
const { getDatabase } = fromFunctions('firebase-admin/database');
const { getAuth } = fromFunctions('firebase-admin/auth');
const reports = require('../public/assets/report-model');
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!HOST) throw Error('run inside firebase emulators:exec (local emulators only)');
const NS = 'demo-basma-load-default-rtdb', DB_URL = `https://${NS}.firebaseio.com`, OUT = path.join(__dirname, '../measurements/launch-audit');
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------- operation counter (all admin apps share these prototypes) ----------------
const C = { reads: 0, readBytes: 0, writes: 0, writeBytes: 0, tx: 0, maxRead: 0 };
const snapBytes = s => { try { const v = s?.val?.(); return v == null ? 0 : Buffer.byteLength(JSON.stringify(v)); } catch { return 0; } };
(function patch() {
  const probe = getDatabase(initializeApp({ projectId: 'demo-basma', databaseURL: DB_URL }, 'probe')).ref('x');
  const owner = name => { for (let p = probe; p; p = Object.getPrototypeOf(p)) if (Object.prototype.hasOwnProperty.call(p, name)) return p; };
  for (const name of ['get', 'once']) { const P = owner(name), orig = P[name]; P[name] = async function (...a) { const s = await orig.apply(this, a); const n = snapBytes(s); C.reads++; C.readBytes += n; if (n > C.maxRead) C.maxRead = n; return s; }; }
  for (const name of ['set', 'update']) { const P = owner(name), orig = P[name]; P[name] = function (v, ...a) { C.writes++; try { C.writeBytes += Buffer.byteLength(JSON.stringify(v ?? null)); } catch {} return orig.call(this, v, ...a); }; }
  { const P = owner('remove'), orig = P.remove; P.remove = function (...a) { C.writes++; return orig.apply(this, a); }; }
  { const P = owner('transaction'), orig = P.transaction; P.transaction = async function (...a) { C.tx++; const r = await orig.apply(this, a); C.readBytes += snapBytes(r?.snapshot); return r; }; }
})();
const snapshot = () => ({ ...C });
const diff = a => Object.fromEntries(Object.keys(C).map(k => [k, k === 'maxRead' ? C.maxRead : C[k] - a[k]]));

// ---------------- the real server, like a Cloud Functions instance ----------------
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
let serial = 0;
const SOURCE = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
function fakeDate(nowMs) { return class extends Date { constructor(...a) { if (a.length) super(...a); else super(nowMs); } static now() { return nowMs; } }; }
let BUCKET = null;
function instance({ now } = {}) {
  const app = initializeApp({ projectId: 'demo-basma', databaseURL: DB_URL }, `inst-${++serial}`);
  const webauthn = {
    async generateRegistrationOptions() { return { challenge: `c-${++serial}`, user: { id: 'dQ' } }; },
    async generateAuthenticationOptions() { return { challenge: `c-${++serial}` }; },
    async verifyRegistrationResponse(o) { return { verified: true, registrationInfo: { credential: { id: o?.response?.id || 'cred', publicKey: Buffer.from('key'), counter: 0, transports: [] }, credentialDeviceType: 'singleDevice', credentialBackedUp: false } }; },
    async verifyAuthenticationResponse(o) { return { verified: true, authenticationInfo: { newCounter: o.credential.counter + 1 } }; }
  };
  const modules = { 'node:crypto': require('node:crypto'), 'firebase-admin/app': { initializeApp() {} }, 'firebase-admin/database': { getDatabase: () => getDatabase(app) }, 'firebase-admin/auth': { getAuth: () => getAuth(app) },
    'firebase-admin/storage': { getStorage: () => ({ bucket: () => BUCKET }) }, 'firebase-functions/v2/https': { onCall: (o, fn) => { fn.options = o; return fn; }, HttpsError },
    'firebase-functions/v2/database': { onValueWritten: (o, fn) => { fn.options = o; return fn; } }, 'firebase-functions/v2/scheduler': { onSchedule: (o, fn) => { fn.options = o; return fn; } },
    'firebase-functions/params': { defineString: n => ({ value: () => (n === 'WEBAUTHN_RP_ID' ? 'basma.example.org' : n === 'BACKUP_BUCKET' ? 'audit-bucket' : 'https://basma.example.org') }) },
    '@simplewebauthn/server': webauthn, './policy': fromFunctions('./policy.js'), './report-model': fromFunctions('./report-model.js') };
  const context = { exports: {}, require: n => { if (!modules[n]) throw Error('unexpected module ' + n); return modules[n]; }, Buffer, console: { error() {}, log() {}, warn() {}, info() {} }, Date: now ? fakeDate(now) : Date, URL, TextEncoder, TextDecoder, setTimeout, clearTimeout, structuredClone, fetch, process: { env: { FIREBASE_DATABASE_EMULATOR_HOST: HOST } } };
  vm.runInNewContext(SOURCE, context, { filename: 'functions/index.js' });
  return { exports: context.exports, call: (name, uid, data = {}) => context.exports[name]({ auth: { uid, token: { version: 1, auth_time: Date.now() / 1000 } }, app: { alreadyConsumed: false }, data }) };
}

// ---------------- realistic data set ----------------
let rnd = 7; const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
const ZONE = 'Asia/Baghdad', TODAY = reports.dateAt(Date.now(), ZONE), MONTH = TODAY.slice(0, 7);
const BRANCH = { lat: 33.3128, lng: 44.4155 };
const days = []; for (let d = 1; ; d++) { const day = `${MONTH}-${String(d).padStart(2, '0')}`; if (day > TODAY) break; days.push(day); }
const HOLIDAYS = { h1: { date: `${MONTH}-10`, name: 'عطلة رسمية', active: true }, h2: { date: `${MONTH}-20`, name: 'عطلة', active: true } };
const DEC_DAYS = Array.from({ length: 29 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
const isWork = day => new Date(`${day}T12:00:00Z`).getUTCDay() !== 5 && !Object.values(HOLIDAYS).some(h => h.date === day);
async function rest(method, p, body) {
  const r = await fetch(`http://${HOST}/${p}.json?ns=${NS}`, { method, headers: { Authorization: 'Bearer owner' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r;
}
// a month of attendance (5% absent, 10% late) for one company, written one request per day
async function seedMonth(cid, n, employees, monthDays, skip) {
  let count = 0;
  for (const day of monthDays) {
    if (day === skip || !isWork(day)) continue; // today: the check-in peak writes it through the real server
    const recs = {};
    for (let i = 0; i < n; i++) {
      const r = rand(); if (r < 0.05) continue;
      const eid = `e${i}`, e = employees[eid], late = r < 0.15 ? Math.floor(rand() * 40) + 1 : 0, base = Date.parse(`${day}T05:${String(Math.min(59, late)).padStart(2, '0')}:00Z`);
      for (const [type, at] of [['in', base], ['out', base + 8 * 36e5]]) recs[`${day}_${eid}_${type}`] = { empId: eid, empName: e.name, type, timestamp: new Date(at).toISOString(), dateKey: day, warehouseId: e.warehouseId, warehouseName: e.warehouseName, locStatus: 'approved', delayMins: type === 'in' ? late : 0, lat: BRANCH.lat, lng: BRANCH.lng, accuracy: 20, address: { text: 'قرب 901-27، محلة 901، قضاء الرصافة، بغداد', lang: 'ar' } };
    }
    count += Object.keys(recs).length;
    await rest('PATCH', `companies/${cid}/records`, recs);
  }
  return count;
}
const EMP_CACHE = {};
async function seed(companies) {
  await rest('PUT', '.settings/rules', JSON.parse(fs.readFileSync(path.join(__dirname, '../database.rules.json'), 'utf8'))); // the project's real indexes (read only)
  let total = 0, recordsTotal = 0;
  for (const co of companies) {
    const cid = co.id, n = co.size, branches = Math.max(1, Math.ceil(n / 250)), now = Date.now();
    const info = { nameAr: `شركة ${cid}`, status: 'active', expiresAt: now + 60 * 864e5, timeZone: ZONE, maxEmployees: n + 10, plan: 'pro' };
    const warehouses = {}; for (let b = 0; b < branches; b++) warehouses[`w${b}`] = { name: `فرع ${b}`, active: true, geoZone: { ...BRANCH, radius: 300, enabled: true }, ...(b % 3 === 1 ? { schedule: { checkIn: { from: '07:00', to: '08:30' }, checkOut: { from: '15:00', to: '17:00' } } } : {}) };
    const employees = {}, payroll = {};
    for (let i = 0; i < n; i++) {
      const eid = `e${i}`, wh = `w${i % branches}`;
      employees[eid] = { name: `موظف ${cid} ${i}`, empId: String(100000 + i), role: 'موظف', warehouseId: wh, warehouseName: warehouses[wh].name, status: 'approved', credId: `cred-${cid}-${i}`, createdAt: now - 90 * 864e5,
        ...(i % 10 === 0 ? { schedule: { checkIn: { from: '09:00', to: '10:00' }, checkOut: { from: '17:00', to: '18:00' } }, workDays: { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4 } } : {}) };
      payroll[eid] = { salary: 500000 + i, deductionPercent: 100 };
    }
    await rest('PUT', `companies/${cid}`, { info, settings: { checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '16:00', to: '17:00' }, weekendDays: [5], holidays: HOLIDAYS }, warehouses, employees });
    await rest('PUT', `privatePayroll/${cid}`, payroll);
    await rest('PATCH', '', { [`companyDirectory/${cid}`]: info, [`employeeIndex/${cid}/count`]: n, [`accountLinks/${cid}/manager`]: `mgr_${cid}`, [`access/mgr_${cid}`]: { role: 'manager', companyId: cid, enabled: true, version: 1 } });
    recordsTotal += await seedMonth(cid, n, employees, days, TODAY);
    const leaves = {}, excuses = {};
    for (let i = 0; i < Math.ceil(n * 0.02); i++) leaves[`l${i}`] = { empId: `e${i * 7 % n}`, empName: employees[`e${i * 7 % n}`].name, warehouseName: 'فرع', date: days[Math.floor(rand() * days.length)], status: i % 4 ? 'approved' : 'pending', leaveType: 'paid', reason: 'إجازة', createdAt: Date.now() };
    for (let i = 0; i < Math.ceil(n * 0.01); i++) excuses[`x${i}`] = { empId: `e${i * 11 % n}`, empName: employees[`e${i * 11 % n}`].name, warehouseName: 'فرع', date: days[Math.floor(rand() * days.length)], status: 'pending', type: 'late', delayMins: 15, reason: 'زحام', createdAt: Date.now() };
    if (Object.keys(leaves).length) await rest('PUT', `companies/${cid}/leaves`, leaves);
    if (Object.keys(excuses).length) await rest('PUT', `companies/${cid}/excuses`, excuses);
    EMP_CACHE[cid] = employees; total += n;
  }
  return { employees: total, records: recordsTotal };
}

// ---------------- measurements ----------------
async function measure(label, fn, { repeat = 2 } = {}) {
  const runs = [];
  for (let k = 0; k < repeat; k++) {
    C.maxRead = 0; if (global.gc) global.gc(); const rss0 = process.memoryUsage().rss, before = snapshot(), t = performance.now(); let result, error = null;
    try { result = await fn(k); } catch (e) { error = `${e.code || 'error'}: ${String(e.message).slice(0, 90)}`; }
    const ms = Math.round(performance.now() - t), ops = diff(before), bytes = result === undefined ? 0 : Buffer.byteLength(JSON.stringify(result)), memMB = Math.round((process.memoryUsage().rss - rss0) / 1e6);
    runs.push({ ms, ...ops, responseBytes: bytes, error, result, memMB });
  }
  const first = runs[0], warm = runs[runs.length - 1];
  return { label, coldMs: first.ms, warmMs: warm.ms, reads: warm.reads, readMB: +(warm.readBytes / 1e6).toFixed(2), writes: warm.writes, tx: warm.tx, responseKB: Math.round(warm.responseBytes / 1024), maxReadMB: +(warm.maxRead / 1e6).toFixed(2), memMB: Math.max(...runs.map(r => r.memMB)), error: warm.error, result: warm.result };
}
function clientBuild(home, from, to) { // the phone's own work for the dashboard/report table (node here; a mid-range phone is ~4-6x slower)
  const t = performance.now();
  const rows = reports.build({ employees: home.employees || {}, records: home.records || {}, leaves: home.leaves || {}, excuses: home.excuses || {}, settings: home.settings || {}, warehouses: home.warehouses || {}, today: TODAY, from, to, warehouseId: 'all', timeZone: ZONE });
  return { ms: Math.round(performance.now() - t), rows: rows.length };
}
async function managerPages(cid) {
  const uid = `mgr_${cid}`, out = [];
  let srv = instance();
  const home = await measure('dashboard (managerHome)', k => (k === 0 ? srv : srv).call('managerHome', uid));
  out.push({ ...home, client: home.result ? clientBuild(home.result, TODAY, TODAY) : null });
  out.push(await measure('employees list (ALL pages of managerList)', async () => { let cursor = null, pages = 0, items = 0; do { const r = await srv.call('managerList', uid, cursor ? { kind: 'employees', cursor } : { kind: 'employees' }); pages++; items += Object.keys(r.items || {}).length; cursor = r.next; } while (cursor && pages < 200); return { pages, items }; }));
  const reset = () => rest('DELETE', `rateLimits/${uid}`); // harness only: measure each page with a fresh per-minute counter
  await reset();
  out.push(await measure('employees list, fresh limit counter', async () => { let cursor = null, pages = 0, items = 0; do { const r = await srv.call('managerList', uid, cursor ? { kind: 'employees', cursor } : { kind: 'employees' }); pages++; items += Object.keys(r.items || {}).length; cursor = r.next; } while (cursor && pages < 200); return { pages, items }; }, { repeat: 1 }));
  await reset();
  const day = await measure('live attendance (managerRecords today)', () => srv.call('managerRecords', uid, { from: TODAY, to: TODAY }));
  out.push(day); await reset();
  const month = await measure('monthly report (managerRecords month)', () => srv.call('managerRecords', uid, { from: `${MONTH}-01`, to: TODAY }));
  out.push({ ...month, client: month.result && home.result ? clientBuild({ ...home.result, ...month.result }, `${MONTH}-01`, TODAY) : null });
  await reset();
  out.push(await measure('payroll salaries (managerList payrollAll)', () => srv.call('managerList', uid, { kind: 'payrollAll' })));
  // payroll v2 (server rules from 2026-12-01): a December month seeded for this company, real server with a December clock,
  // then month close = the same month after the 5-day grace (early January clock): compute + one snapshot write.
  await seedMonth(cid, Object.keys(EMP_CACHE[cid]).length, EMP_CACHE[cid], DEC_DAYS, null); await reset();
  out.push(await measure('payroll month (payrollMonth, Dec, live)', () => instance({ now: Date.parse('2026-12-29T09:00:00Z') }).call('managerList', uid, { kind: 'payrollMonth', month: '2026-12' }), { repeat: 1 }));
  await reset();
  out.push(await measure('MONTH CLOSE (payrollMonth Dec on 6 Jan: compute + save)', () => instance({ now: Date.parse('2027-01-06T09:00:00Z') }).call('managerList', uid, { kind: 'payrollMonth', month: '2026-12' }), { repeat: 1 }));
  await reset();
  for (const r of out) delete r.result;
  return out;
}
async function checkinPeak(cid, count, instances = 10) {
  const n = Object.keys(EMP_CACHE[cid]).length, branches = Math.max(1, Math.ceil(n / 250)), pick = [];
  for (let i = 0; i < n && pick.length < count; i++) if ((i % branches) % 3 !== 1 && i % 10 !== 0) pick.push(i); // company window (always open here), not a branch/own schedule
  const seedAll = {};
  for (const i of pick) {
    const uid = `emp_${cid}_${i}`;
    seedAll[`access/${uid}`] = { role: 'employee', companyId: cid, employeeId: `e${i}`, enabled: true, version: 1 };
    seedAll[`credentials/${uid}`] = { id: `cred-${cid}-${i}`, publicKey: 'a2V5', counter: 0, transports: [] };
  }
  seedAll[`companies/${cid}/settings/checkIn`] = { from: '00:00', to: '23:58' }; // the peak runs at any hour of the audit (window always open)
  seedAll[`companies/${cid}/settings/checkOut`] = { from: '23:58', to: '23:59' };
  await rest('PATCH', '', seedAll);
  const pool = Array.from({ length: instances }, instance), before = snapshot(), lat = [], errors = {};
  const t0 = performance.now(); let next = 0;
  const one = async k => {
    const i = pick[k], srv = pool[k % instances], uid = `emp_${cid}_${i}`, t = performance.now();
    try {
      await srv.call('employeeHome', uid);
      const start = await srv.call('beginWebAuthn', uid, { mode: 'authenticate', intent: 'in' });
      const fin = await srv.call('finishWebAuthn', uid, { challengeId: start.challengeId, response: { id: `cred-${cid}-${i}`, rawId: `cred-${cid}-${i}` } });
      const rec = await srv.call('recordAttendance', uid, { type: 'in', proof: fin.proof, location: { lat: BRANCH.lat + 0.0005, lng: BRANCH.lng, accuracy: 20 } });
      await srv.exports.projectAttendance({ params: { cid, eid: `e${i}`, date: rec.date || TODAY } }); // the database trigger
      lat.push(performance.now() - t);
    } catch (e) { const k = `${e.code || 'error'}: ${String(e.message).slice(0, 70)}`; errors[k] = (errors[k] || 0) + 1; }
  };
  count = pick.length;
  const workers = Array.from({ length: Math.min(80, count) }, async () => { while (next < count) await one(next++); }); // up to 80 at once (Cloud Run concurrency 80)
  await Promise.all(workers);
  const wall = performance.now() - t0, ops = diff(before); lat.sort((a, b) => a - b);
  const q = p => Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] || 0);
  return { checkins: count, ok: lat.length, errors, wallSeconds: +(wall / 1000).toFixed(1), perSecond: +(lat.length / (wall / 1000)).toFixed(1), needPerSecond: +(count / 300).toFixed(1),
    latencyMs: { p50: q(0.5), p95: q(0.95), max: Math.round(lat.at(-1) || 0) }, perCheckin: { calls: 4, triggers: 1, reads: +(ops.reads / count).toFixed(1), readKB: +(ops.readBytes / count / 1024).toFixed(1), writes: +(ops.writes / count).toFixed(1), tx: +(ops.tx / count).toFixed(1) } };
}
async function sizes(cids) {
  const out = {};
  for (const cid of cids) { const r = await fetch(`http://${HOST}/companies/${cid}.json?ns=${NS}`, { headers: { Authorization: 'Bearer owner' } }); out[cid] = +(Number((await r.arrayBuffer()).byteLength) / 1e6).toFixed(1); }
  return out;
}
async function jobs() {
  const srv = instance(), out = {};
  out.cleanupSecurityState = await measure('cleanupSecurityState (daily)', () => srv.exports.cleanupSecurityState({}), { repeat: 1 });
  // dailyBackup reads 'companies' 100 top-level keys per page = ALL 100 companies in ONE read: measure that read.
  out.backupFirstPage = await measure('dailyBackup first page read (companies, 100 keys)', async () => { const s = await getDatabase(initializeApp({ projectId: 'demo-basma', databaseURL: DB_URL }, `bk-${++serial}`)).ref('companies').orderByKey().limitToFirst(100).get(); return { keys: s.numChildren() }; }, { repeat: 1 });
  for (const k of Object.keys(out)) delete out[k].result;
  return out;
}

async function after612(cids) {
  const out = {};
  for (const cid of cids) {
    const uid = `mgr_${cid}`, srv = instance(); await rest('DELETE', `rateLimits/${uid}`);
    const r = await measure('monthly report, page mode (all pages)', async () => { let next = null, pages = 0, n = 0; do { const x = await srv.call('managerRecords', uid, next ? { from: `${MONTH}-01`, to: TODAY, page: true, after: next } : { from: `${MONTH}-01`, to: TODAY, page: true }); pages++; n += Object.keys(x.records).length; next = x.next; } while (next); return { pages, records: n }; }, { repeat: 1 });
    out[cid] = { report: { ...r, pages: r.result?.pages, records: r.result?.records } }; delete out[cid].report.result;
    log('after', cid, JSON.stringify(out[cid]));
  }
  const files = {}; BUCKET = { getMetadata: async () => [{ iamConfiguration: { publicAccessPrevention: 'enforced', uniformBucketLevelAccess: { enabled: true } } }], file: name => ({ save: async bytes => { files[name] = bytes.length; } }) };
  const b = await measure('daily backup v2 (all 100 companies)', () => instance().exports.dailyBackup({}), { repeat: 1 }); delete b.result;
  out.backup = { ...b, files: Object.keys(files).length, savedMB: +(Object.values(files).reduce((x, y) => x + y, 0) / 1e6).toFixed(1) };
  log('after backup', JSON.stringify(out.backup));
  return out;
}
async function payrollPart(cid) { // one part (500 employees) of December, real server with a December clock
  await seedMonth(cid, Object.keys(EMP_CACHE[cid]).length, EMP_CACHE[cid], DEC_DAYS, null); await rest('DELETE', `rateLimits/mgr_${cid}`);
  const r = await measure('payroll part 0 (500 employees)', () => instance({ now: Date.parse('2026-12-29T09:00:00Z') }).call('managerList', `mgr_${cid}`, { kind: 'payrollMonth', month: '2026-12', part: 0 }), { repeat: 1 });
  const out = { ...r, parts: r.result?.parts, rows: r.result?.rows?.length }; delete out.result; return out;
}
(async () => {
  if (process.env.AUDIT_MODE) { // v6.12 after-numbers only
    const companies = process.env.AUDIT_MODE === 'payroll' ? [{ id: 'L1000', size: 1000 }] : [{ id: 'L10000', size: 10000 }, { id: 'L1000', size: 1000 }, { id: 'L50', size: 50 }, ...Array.from({ length: 97 }, (_, c) => ({ id: `S${String(c).padStart(2, '0')}`, size: 20 + Math.floor(rand() * 31) }))];
    const seeded = await seed(companies); log('seeded', JSON.stringify(seeded));
    const result = process.env.AUDIT_MODE === 'payroll' ? { payrollL1000: await payrollPart('L1000') } : await after612(process.env.AUDIT_MODE === 'backup' ? [] : (process.env.AUDIT_CIDS || 'L1000,L10000').split(','));
    fs.writeFileSync(path.join(OUT, `after-v6.12-${process.env.AUDIT_MODE}.json`), JSON.stringify({ at: new Date().toISOString(), seeded, ...result }, null, 2));
    log('done', JSON.stringify(result)); process.exit(0);
  }
  const t = Date.now();
  const companies = [{ id: 'L10000', size: 10000 }, { id: 'L1000', size: 1000 }, { id: 'L50', size: 50 }];
  for (let c = 0; c < 97; c++) companies.push({ id: `S${String(c).padStart(2, '0')}`, size: 20 + Math.floor(rand() * 31) });
  log(`seeding ${companies.length} companies (${days.length} days of ${MONTH}, today ${TODAY})`);
  const seeded = await seed(companies);
  log(`seeded ${seeded.employees} employees, ${seeded.records} attendance records in ${Math.round((Date.now() - t) / 1000)} s`);
  const result = { at: new Date().toISOString(), month: MONTH, today: TODAY, seeded, companySizesMB: {}, pages: {}, peak: {}, jobs: {} };
  result.peak.L1000 = await checkinPeak('L1000', 1000); log('peak L1000', JSON.stringify(result.peak.L1000));
  result.peak.L10000 = await checkinPeak('L10000', 1000); log('peak L10000 (1000 of 10000)', JSON.stringify(result.peak.L10000));
  for (const cid of ['L50', 'L1000', 'L10000']) { result.pages[cid] = await managerPages(cid); log(cid, JSON.stringify(result.pages[cid])); }
  result.companySizesMB = await sizes(['L50', 'L1000', 'L10000', 'S00']);
  result.jobs = await jobs(); log('jobs', JSON.stringify(result.jobs));
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(result, null, 2));
  log(`done in ${Math.round((Date.now() - t) / 1000)} s -> measurements/launch-audit/results.json`);
  process.exit(0);
})().catch(e => { console.error('LOAD AUDIT ERROR', e); process.exit(1); });
