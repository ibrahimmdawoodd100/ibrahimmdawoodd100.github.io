'use strict';
// Browser E2E smoke test (Playwright + Chromium, GitHub Actions only).
//   E2E_MODE=emulator  full logged-in flow against LOCAL Firebase emulators (real server code, real rules, App Check
//                      enforced with a local test token) — no production accounts, data or secrets.
//   E2E_MODE=static    read-only checks of a local copy of a built site (E2E_BASE = local server).
//   E2E_MODE=live      read-only checks of the live site (no login, nothing written).
// Fails on: console errors, CSP violations, failed requests to required hosts, a spinner visible > 15 s, an empty list
// when data exists, a page over its time budget, a broken map tile or marker image.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path');
const directReads = require('./e2e-direct-reads'); // v6.17.4: the only 2 allowed direct reads (marker + .info/connected)
const MODE = process.env.E2E_MODE || 'live';
const BASE = (process.env.E2E_BASE || 'https://ibrahimmdawoodd100.github.io').replace(/\/$/, '');
const OUT = process.env.E2E_OUT || 'e2e-results';
const FIX = JSON.parse(process.env.E2E_FIXTURE || 'null');
// Budgets (ms). Cold = new browser profile; warm = reload / reopen with the session. Measured baseline: see report.
const BUDGET = { cold: Number(process.env.E2E_COLD_MS) || 6000, warm: Number(process.env.E2E_WARM_MS) || 3000, spinner: 15000 };
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
// Hosts the pages need: a failed request or HTTP error to them fails the run.
const REQUIRED = new RegExp(`^(${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|http://127\\.0\\.0\\.1:(9099|9000|5001)|https://www\\.gstatic\\.com|https://server\\.arcgisonline\\.com)`);
// Console messages that are NOT faults of our pages. Each entry: exact text, exact SOURCE (URL prefix), mode, reason.
// Anything from our own origin still fails. Every ignored message is counted in the timing report (never hidden).
const ALLOWED_CONSOLE = [
  { text: /^requestStorageAccess: Permission denied\.$/, from: /^https:\/\/www\.google\.com\/recaptcha\/enterprise\/anchor\?/, modes: ['live'],
    reason: "logged inside Google's reCAPTCHA iframe (third-party storage access is denied in headless Chrome); not our code" },
  { text: /^Failed to load resource: the server responded with a status of 403 \(\)$/, from: /^https:\/\/content-firebaseappcheck\.googleapis\.com\/v1\/projects\/signature-7706e\/apps\/[^/]+:exchangeRecaptchaEnterpriseToken/, modes: ['live'],
    reason: 'reCAPTCHA Enterprise refuses an automated headless browser on a GitHub data-centre IP, so App Check gives it no token; real phones get tokens (production calls pass App Check). Logged-in flows are covered by the emulator run' }
];
ALLOWED_CONSOLE.push({ text: /^\[Report Only\] Refused to frame 'https:\/\/www\.google\.com\/' because an ancestor violates the following Content Security Policy directive: "frame-ancestors 'self'"\.\s*$/, from: /^$|^\?$/, modes: ['live', 'emulator'],
  reason: "Chrome reporting Google's OWN report-only header for a www.google.com frame (reCAPTCHA); report-only never blocks, and our pages have no report-only policy" });
const ignored = [];
const allowedConsole = m => { const hit = ALLOWED_CONSOLE.find(a => a.modes.includes(MODE) && a.text.test(m.text()) && a.from.test(m.location()?.url || '')); if (hit) ignored.push(hit.reason); return !!hit; };
const timings = [], shots = [];
fs.mkdirSync(path.join(OUT, 'screens'), { recursive: true });

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const testAppCheckToken = () => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ app_id: '1:0:web:e2e', sub: '1:0:web:e2e', exp: Math.floor(Date.now() / 1000) + 3600 })}.e2e`;

// v6.8: the browser test never calls the real Nominatim (its rules forbid automated traffic): the REAL answer recorded for
// Baghdad-Karrada on 27 Nov 2026 is served. v6.10: the address now shows as soon as a location is found (every state), so
// EVERY test phone gets this answer (0.8 s late, like a real service), and every request is counted (g.geoCalls).
const RECORDED_KARRADA = { address: { road: '901-27', neighbourhood: 'محلة 901', city_district: 'قضاء الرصافة', city: 'بغداد', state: 'محافظة بغداد' } };
async function guarded(browser, options = {}, { realPoll = false } = {}) {
  const context = await browser.newContext(options), issues = [], open = new Map(), consoleTail = [], calls = [], geoCalls = [], frames = [];
  await context.route(/^https:\/\/nominatim\.openstreetmap\.org\//, async route => { geoCalls.push(route.request().url()); await new Promise(r => setTimeout(r, 800)); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(RECORDED_KARRADA) }).catch(() => {}); });
  await context.addInitScript(spinnerMs => {
    window.__e2e = { csp: [], spinners: [] };
    document.addEventListener('securitypolicyviolation', e => window.__e2e.csp.push(`${e.effectiveDirective || e.violatedDirective} ${e.blockedURI}`));
    const seen = new Map();
    setInterval(() => {
      const now = performance.now();
      for (const n of document.querySelectorAll('.spinner-sm,.spinner,.spinner-lg,.lo-spinner')) {
        const overlay = n.closest('.loading-overlay');
        const visible = n.style.display !== 'none' && (overlay ? overlay.classList.contains('active') : n.offsetParent !== null);
        if (!visible) { seen.delete(n); continue; }
        if (!seen.has(n)) seen.set(n, now);
        else if (now - seen.get(n) > spinnerMs && !n.__e2eReported) { n.__e2eReported = true; window.__e2e.spinners.push(n.parentElement?.id || n.closest('[id]')?.id || 'spinner'); }
      }
    }, 500);
  }, BUDGET.spinner);
  if (MODE === 'emulator') {
    await context.addInitScript(fast => { self.FIREBASE_APPCHECK_DEBUG_TOKEN = 'e2e-local-debug-token'; if (fast) window.BASMA_VERSION_POLL_MS = 2000; }, !realPoll); // production: 3 min; realPoll = budget tests
    await context.route(/firebaseappcheck\.googleapis\.com/, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: testAppCheckToken(), ttl: '3600s' }) }));
  }
  context.on('page', page => {
    // v6.17.4: every realtime data message the page sends (full path) is checked in verify().
    page.on('websocket', ws => ws.on('framesent', f => { const d = directReads.parseFrame(f.payload); if (d) frames.push(d); }));
    // Every server (callable) answer: function name + response bytes, for the cost budgets.
    page.on('response', r => { const m = r.url().match(/:5001\/demo-basma\/us-central1\/([A-Za-z]+)/); if (m && r.request().method() === 'POST') r.body().then(b => calls.push({ name: m[1], bytes: b.length })).catch(() => calls.push({ name: m[1], bytes: 0 })); });
    page.on('request', r => open.set(r, Date.now())); page.on('requestfinished', r => open.delete(r)); page.on('requestfailed', r => open.delete(r));
    page.on('console', m => { consoleTail.push(`${m.type()}: ${m.text().slice(0, 200)}`); if (consoleTail.length > 8) consoleTail.shift(); });
    // The source URL is part of the message: it tells our page apart from Google's frames and names a failed resource.
    page.on('console', m => { if (m.type() === 'error' && !allowedConsole(m)) issues.push(`console error: ${m.text().slice(0, 240)} [from ${(m.location()?.url || '?').slice(0, 140)}]`); });
    page.on('pageerror', e => issues.push(`page error: ${String(e.message).slice(0, 300)}`));
    page.on('requestfailed', r => { const why = r.failure()?.errorText || ''; if (!/ERR_ABORTED/.test(why) && REQUIRED.test(r.url())) issues.push(`request failed: ${r.url().slice(0, 160)} (${why})`); });
    page.on('response', r => { if (r.status() >= 400 && REQUIRED.test(r.url())) issues.push(`HTTP ${r.status()}: ${r.url().slice(0, 160)}`); });
  });
  // Requests still open after `ms` (a resource that never finishes is a finding, not something to wait on forever).
  const stuck = (ms = 15000) => [...open].filter(([, at]) => Date.now() - at > ms).map(([r]) => r.url().slice(0, 160));
  return {
    context, issues, stuck, consoleTail, calls, geoCalls, resetCalls() { calls.length = 0; },
    // A refusal the test provoked ON PURPOSE and asserted itself: remove exactly those entries (and require they exist).
    expectRefusal(url, status) {
      const mine = issues.filter(i => i.includes(url) && (i.startsWith(`HTTP ${status}:`) || i.includes(`status of ${status}`)));
      expect(mine.length, `the provoked refusal (HTTP ${status} from ${url}) reached the page`).toBeGreaterThan(0);
      for (const i of mine) issues.splice(issues.indexOf(i), 1);
    },
    // Open a page and wait for its ready control; on failure say exactly what was still loading.
    async open(page, url, ready, label) {
      try {
        await page.goto(BASE + url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.locator(ready).waitFor({ state: 'visible', timeout: 60000 });
      } catch (error) {
        throw new Error(`${label}: ${url} — "${ready}" not visible within 60 s (${String(error.message).split('\n')[0]}). Requests still open: ${JSON.stringify(stuck(0))}. Last console: ${JSON.stringify(consoleTail)}`);
      }
    },
    async verify(page, label) {
      const state = await page.evaluate(() => window.__e2e).catch(() => null);
      for (const v of state?.csp || []) issues.push(`CSP violation: ${v}`);
      for (const s of state?.spinners || []) issues.push(`spinner visible > ${BUDGET.spinner / 1000} s in #${s}`);
      // Paths the pages still send to the realtime database directly (traced by core.js as "unrouted").
      const unrouted = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('basma_diag_trace') || '[]').filter(t => t.code === 'unrouted').map(t => t.step); } catch { return []; } }).catch(() => []);
      const cid = process.env.E2E_COMPANY || FIX?.companyId || 'e2e-co';
      issues.push(...directReads.traceIssues(unrouted, cid), ...directReads.frameIssues(frames.splice(0), cid));
      for (const u of stuck(15000)) issues.push(`request still open after 15 s: ${u}`);
      if (state) await page.evaluate(() => { window.__e2e.csp = []; window.__e2e.spinners = []; });
      expect.soft(issues, `${label}: page problems`).toEqual([]);
      issues.length = 0;
    }
  };
}
async function shot(page, name) { const file = path.join(OUT, 'screens', `${MODE}-${name}.png`); await page.screenshot({ path: file, fullPage: false, timeout: 15000 }).catch(() => {}); shots.push(file); }
function timing(name, ms, budget) { timings.push({ mode: MODE, name, ms, budget }); if (budget) expect.soft(ms, `${name} took ${ms} ms (budget ${budget} ms)`).toBeLessThanOrEqual(budget); }
const show = (page, fn, arg) => page.evaluate(([f, a]) => window[f](a), [fn, arg]);

test.afterAll(() => {
  fs.writeFileSync(path.join(OUT, `timings-${MODE}.json`), JSON.stringify(timings, null, 2));
  const lines = [`# E2E timings (${MODE}, ${BASE})`, '', '| step | ms | budget | ok |', '|---|---:|---:|---|', ...timings.map(t => `| ${t.name} | ${t.ms} | ${t.budget || '—'} | ${!t.budget || t.ms <= t.budget ? '✅' : '❌'} |`)];
  const counts = ignored.reduce((c, r) => ({ ...c, [r]: (c[r] || 0) + 1 }), {});
  if (Object.keys(counts).length) lines.push('', '**Ignored third-party console messages (counted, not hidden):**', '', ...Object.entries(counts).map(([r, n]) => `- ${n} × ${r}`));
  fs.writeFileSync(path.join(OUT, `timings-${MODE}.md`), lines.join('\n') + '\n');
});

// ---------------- read-only page checks (live, static, emulator) ----------------
const PAGES = [['seller', '/seller.html', '#seller-email'], ['manager', '/manager/', '#dl-username'], ['employee', '/employee/', '#dl-emp-username'], ['diagnostics', '/manager/diagnostics.html', '#diag-run']];
for (const [name, url, ready] of PAGES) {
  test(`${MODE}: ${name} page opens cleanly within budget`, async ({ browser }) => {
    const g = await guarded(browser), page = await g.context.newPage();
    test.setTimeout(150000);
    let t = Date.now(); await g.open(page, url, ready, `${name} cold open`); timing(`${name}: cold open`, Date.now() - t, BUDGET.cold);
    t = Date.now(); await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await page.locator(ready).waitFor({ state: 'visible', timeout: 60000 }); timing(`${name}: warm reload`, Date.now() - t, BUDGET.warm);
    await page.waitForTimeout(2000); await shot(page, name); await g.verify(page, name); await g.context.close();
  });
}

test(`${MODE}: branch map — satellite tiles and the marker image load, no broken images`, async ({ browser }) => {
  const g = await guarded(browser), page = await g.context.newPage();
  test.setTimeout(150000);
  await g.open(page, '/manager/', '#dl-username', 'map check');
  await page.evaluate(() => window.basmaLoadLeaflet()); // v6.4: Leaflet loads when a map is needed (same file, same CSP)
  // Same tile URL and default marker as the branch location modal; the page's own CSP and Leaflet copy apply.
  const result = await page.evaluate(url => new Promise(resolve => {
    if (!window.L) { resolve({ leaflet: false }); return; }
    const div = document.createElement('div'); div.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:320px;z-index:99999'; document.body.appendChild(div);
    const map = L.map(div).setView([24.7136, 46.6753], 15), layer = L.tileLayer(url, { maxZoom: 19 }).addTo(map); let ok = 0, bad = 0;
    layer.on('tileload', () => ok++); layer.on('tileerror', () => bad++);
    const marker = L.marker([24.7136, 46.6753]).addTo(map);
    setTimeout(() => { const img = marker.getElement(); resolve({ leaflet: true, ok, bad, marker: !!img && img.complete && img.naturalWidth > 0, markerSrc: img?.src || '' }); }, 8000);
  }), ESRI);
  await shot(page, 'map-check');
  expect.soft(result.leaflet, 'Leaflet loaded').toBe(true);
  expect.soft(result.bad, `map tiles that failed (${JSON.stringify(result)})`).toBe(0);
  expect.soft(result.ok, 'map tiles loaded').toBeGreaterThan(0);
  expect.soft(result.marker, `marker image loaded (${result.markerSrc})`).toBe(true);
  await g.verify(page, 'map'); await g.context.close();
});

// ---------------- helpers for the logged-in tests ----------------
// An employee's phone: one browser profile with a virtual platform authenticator and GPS at the branch.
async function employeePhone(browser, flags = {}) {
  const { branch } = FIX;
  const g = await guarded(browser, { permissions: ['geolocation'], geolocation: { latitude: branch.lat, longitude: branch.lng, accuracy: 15 }, ...(flags.context || {}) }, flags), page = await g.context.newPage();
  const cdp = await g.context.newCDPSession(page); await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { g, page, cdp, authenticatorId };
}
async function employeeLogin({ g, page }, account, ready = '#act-bio-btn') {
  await g.open(page, '/employee/', '#dl-emp-username', `employee login ${account}`);
  await page.fill('#dl-emp-username', account); await page.fill('#dl-emp-password', FIX.password); await page.click('#dl-emp-submit');
  await expect(page.locator(ready)).toBeVisible({ timeout: 20000 });
}
// v6.2 (owner, 25 Nov 2026): no consent screen and no retention notice; the dashboard simply opens.
async function managerSignedIn(page) {
  await page.locator('#dash-tbody').filter({ hasText: 'e2e' }).waitFor({ timeout: 25000 });
  await expect(page.getByRole('button', { name: 'أوافق', exact: true })).toHaveCount(0);
}
async function managerSession(browser) {
  const g = await guarded(browser), page = await g.context.newPage();
  await g.open(page, '/manager/', '#dl-username', 'manager login'); await page.fill('#dl-username', FIX.accounts.manager); await page.fill('#dl-password', FIX.password); await page.click('#dl-submit-btn');
  await managerSignedIn(page);
  await expect(page.locator('#dash-tbody')).toContainText('e2e موظف السجلات', { timeout: 20000 });
  return { g, page };
}
// The manager approves a pending device from the employees page (the real button, the real server call).
async function approveDevice({ page }, employeeName) {
  await show(page, 'showPage', 'emps');
  const row = page.locator('#pending-devices-section .approval-card', { hasText: employeeName });
  await expect(row).toBeVisible({ timeout: 15000 });
  await row.getByRole('button', { name: 'اعتماد الجهاز' }).click();
  await expect(page.locator('#pending-devices-section')).not.toContainText(employeeName, { timeout: 15000 });
}
const hhmm = minutes => `${String(Math.floor(((minutes % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String((((minutes % 1440) + 1440) % 1440) % 60).padStart(2, '0')}`;

// ---------------- full logged-in flow (emulator only) ----------------
test.describe('full flow on local emulators', () => {
  test.skip(MODE !== 'emulator', 'logged-in flow runs only against the local emulators (no production accounts)');
  test('seller, manager and employee end to end', async ({ browser }) => {
    const { password, accounts, branch, companyName } = FIX;

    await test.step('seller: login and company list', async () => {
      const g = await guarded(browser), page = await g.context.newPage();
      await g.open(page, '/seller.html', '#seller-email', 'seller login'); await page.fill('#seller-email', accounts.seller); await page.fill('#seller-password', password);
      const t = Date.now(); await page.click('#seller-login');
      // The dashboard counts the companies; the list itself is drawn when the companies page opens (as a user does).
      await expect(page.locator('#ds-active')).toHaveText('333', { timeout: 20000 }); // the e2e company + 332 synthetic cost-budget companies timing('seller: login → dashboard (cold)', Date.now() - t, BUDGET.cold);
      await show(page, 'showPage', 'companies'); await expect(page.locator('#companies-list')).toContainText(companyName, { timeout: 15000 }); await shot(page, 'seller-companies'); await g.verify(page, 'seller'); await g.context.close();
    }, { timeout: 60000 });

    const gm = await guarded(browser), manager = await gm.context.newPage();
    await test.step('manager: login and dashboard', async () => {
      await gm.open(manager, '/manager/', '#dl-username', 'manager login'); await manager.fill('#dl-username', accounts.manager); await manager.fill('#dl-password', password);
      const t = Date.now(); await manager.click('#dl-submit-btn');
      await managerSignedIn(manager); // v6.2: no consent screen
      await expect(manager.locator('#dash-tbody')).toContainText('e2e موظف السجلات', { timeout: 20000 }); timing('manager: login → dashboard (cold)', Date.now() - t, BUDGET.cold);
      await shot(manager, 'manager-dashboard'); await gm.verify(manager, 'manager dashboard');
    }, { timeout: 60000 });
    await test.step('manager: employees, branches, attendance, leaves, excuses, payroll lists are filled', async () => {
      const lists = [['emps', '#emp-grid .emp-card', 'employees'], ['warehouses', '#warehouses-list .wh-card-admin', 'branches']];
      for (const [pageName, selector, label] of lists) { const t = Date.now(); await show(manager, 'showPage', pageName); await expect(manager.locator(selector).first(), `${label} list not empty`).toBeVisible({ timeout: 15000 }); timing(`manager: ${label} list (warm)`, Date.now() - t, BUDGET.warm); await shot(manager, `manager-${label}`); }
      await show(manager, 'showPage', 'attend'); await expect(manager.locator('#att-tbody')).toContainText('e2e موظف السجلات'); await shot(manager, 'manager-attendance');
      await show(manager, 'showPage', 'leaves'); await expect(manager.locator('#leaves-list')).toContainText('e2e إجازة'); await shot(manager, 'manager-leaves');
      await show(manager, 'showPage', 'excuses'); await expect(manager.locator('#excuses-list')).toContainText('e2e عذر');
      await expect(manager.locator('#excuses-list')).toContainText('عذر تأخير'); // v5.17: excuses are for lateness only
      // v5.17 (owner decision 1): the employee window has NO manual attendance editing.
      await show(manager, 'showPage', 'emps'); await show(manager, 'showEmpModal', 'e2e-emp2');
      await expect(manager.locator('#emp-modal')).toHaveClass(/active/, { timeout: 15000 });
      await expect(manager.locator('#emp-modal [data-basma-click^="overrideAttendance"]')).toHaveCount(0);
      await expect(manager.locator('#emp-modal')).not.toContainText('تعديل → حاضر'); await manager.evaluate(() => closeEmpModal());
      await show(manager, 'showPage', 'payroll'); await manager.evaluate(() => calculatePayroll()); await expect(manager.locator('#pr-tbody')).toContainText('e2e موظف السجلات'); await expect(manager.locator('#pr-stats')).toContainText('لا توجد بيانات راتب لـ: e2e موظف الجدول'); await shot(manager, 'manager-payroll');
      await gm.verify(manager, 'manager lists');
    }, { timeout: 60000 });
    await test.step('manager: work location in the special schedule, permanent transfer with its log (v5.18)', async () => {
      await show(manager, 'showPage', 'settings');
      await manager.selectOption('#sched-emp-sel', 'e2e-emp2'); await expect(manager.locator('#sched-form')).toBeVisible();
      await expect(manager.locator('#sched-loc-mode')).toHaveValue('branch'); await expect(manager.locator('#sched-loc-box')).toBeHidden();
      await manager.selectOption('#sched-loc-mode', 'other'); await expect(manager.locator('#sched-loc-box')).toBeVisible();
      await manager.click('#sched-loc-box button'); await expect(manager.locator('#wh-gz-save-btn')).toContainText('اعتماد هذه النقطة');
      await manager.evaluate(() => whGzClose()); await manager.selectOption('#sched-loc-mode', 'branch');
      await show(manager, 'showPage', 'emps'); await show(manager, 'showEmpModal', 'e2e-emp2');
      const modal = manager.locator('#emp-modal'); await expect(modal).toContainText('الفرع الحالي: e2e الفرع الرئيسي', { timeout: 15000 });
      await expect(modal).toContainText('لا توجد تغييرات بعد', { timeout: 15000 });
      await modal.locator('select.form-input').last().selectOption('e2e-w2'); await modal.getByRole('button', { name: 'حفظ النقل' }).click();
      await manager.getByRole('button', { name: 'نقل', exact: true }).click();
      await expect(manager.locator('#emp-modal')).not.toHaveClass(/active/, { timeout: 20000 });
      await show(manager, 'showEmpModal', 'e2e-emp2');
      await expect(modal).toContainText('الفرع الحالي: e2e الفرع الثاني', { timeout: 15000 });
      await expect(modal).toContainText('نقل من «e2e الفرع الرئيسي» إلى «e2e الفرع الثاني»', { timeout: 15000 });
      await manager.evaluate(() => closeEmpModal());
      await show(manager, 'showPage', 'attend'); await expect(manager.locator('#att-tbody')).toContainText('e2e الفرع الرئيسي'); // today's record keeps the old branch
      await gm.verify(manager, 'manager transfer');
    }, { timeout: 90000 });
    await test.step('manager: company records on this device; encrypted backup export (v6.0)', async () => {
      await show(manager, 'showPage', 'settings');
      await expect(manager.locator('#local-data-status')).toContainText('السجلات على هذا الجهاز', { timeout: 20000 });
      // v6.1: no sync button (the phone syncs by itself), only Export and Import.
      await expect(manager.locator('#local-data-card button')).toHaveCount(2);
      await expect(manager.locator('#local-data-card')).not.toContainText('مزامنة الآن');
      await expect(manager.locator('#local-data-card')).not.toContainText('تُحذف من السيرفر'); // v6.2: no retention warning
      await expect(manager.locator('#local-data-warn')).toContainText('لم تُصدِّر أي نسخة احتياطية بعد'); // red until the first export
      await expect(manager.locator('#local-data-status')).not.toContainText('آخر مزامنة: —');
      await expect(manager.locator('#local-data-status')).not.toContainText('حضور 0 ');
      // v6.3: export WITHOUT password: one short note, then the file is saved.
      await manager.click('#local-data-card [data-basma-click="localExport()"]');
      await expect(manager.getByText('هذا الملف يحوي بيانات موظفيك، احفظه في مكان آمن')).toBeVisible();
      // The export dialog's own box (the page has other «حفظ» buttons): the innermost element that holds the note.
      const exportDialog = manager.locator('div', { has: manager.getByText('هذا الملف يحوي بيانات موظفيك، احفظه في مكان آمن') }).last();
      await expect(exportDialog.getByRole('button', { name: 'حفظ', exact: true })).toHaveCount(1);
      await expect(manager.locator('input[type="password"]:visible')).toHaveCount(0);
      const [download] = await Promise.all([manager.waitForEvent('download', { timeout: 30000 }), exportDialog.getByRole('button', { name: 'حفظ', exact: true }).click()]);
      const file = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      expect(file.format).toBe('basma-backup-v2'); expect(file.companyId).toBe('e2e-co'); expect(file.count).toBe(file.items.length); expect(file.integrity.value).toMatch(/^[0-9a-f]{64}$/);
      await expect(manager.locator('#local-data-status')).not.toContainText('آخر نسخة احتياطية: —', { timeout: 15000 });
      const counts = async () => (await manager.locator('#local-data-status').innerText()).split('\n')[0]; // "السجلات على هذا الجهاز: ..."
      const countsBefore = await counts();
      const toast = manager.locator('#toast-container');
      const importFile = async (name, value) => manager.setInputFiles('#local-import-file', { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
      // A file of ANOTHER company is rejected completely, with a clear Arabic message.
      await importFile('other.json', { ...file, companyId: 'another-company' });
      await expect(toast).toContainText('هذه النسخة لشركة أخرى؛ لم يُستورد أي شيء', { timeout: 15000 });
      // A damaged/edited file is rejected completely (integrity check, no password).
      const edited = JSON.parse(JSON.stringify(file)); edited.items[0].d = { ...edited.items[0].d, edited: true };
      await importFile('edited.json', edited);
      await expect(toast).toContainText('الملف تالف أو معدَّل؛ لم يُستورد أي شيء', { timeout: 15000 });
      expect(await counts(), 'nothing added by a rejected file').toBe(countsBefore);
      // The phone's own file: no password asked; it only adds (everything is already here, so nothing new).
      const verifiable = await manager.evaluate(async () => { try { await crypto.subtle.importKey('raw', new Uint8Array(32), { name: 'Ed25519' }, false, ['verify']); return true; } catch { return false; } });
      await importFile('own.json', file);
      await expect(manager.locator('input[type="password"]:visible')).toHaveCount(0);
      await expect(toast).toContainText(verifiable ? 'موجودة أصلًا على هذا الجهاز' : 'هذا المتصفح لا يستطيع التحقق من التواقيع', { timeout: 20000 });
      await manager.waitForTimeout(1000); expect(await counts(), 'own file: nothing duplicated or removed').toBe(countsBefore);
      await expect(manager.locator('#local-data-status')).not.toContainText('آخر نسخة احتياطية: —', { timeout: 15000 });
      await expect(manager.locator('#local-data-warn')).not.toContainText('لم تُصدِّر أي نسخة احتياطية بعد'); // gone after the first export
      await expect(manager.locator('#local-data-warn')).toBeHidden(); // v6.2: the red box disappears after the first export
      await gm.verify(manager, 'manager device backup');
    }, { timeout: 90000 });
    await test.step('manager: add, rename and delete a branch', async () => {
      await show(manager, 'showPage', 'warehouses'); await expect(manager.locator('#warehouses-list .wh-card-admin').first()).toBeVisible();
      await manager.fill('#new-wh-name', 'e2e فرع مؤقت'); await manager.click('[data-basma-click="addWarehouse()"]');
      const card = manager.locator('#warehouses-list .wh-card-admin', { hasText: 'e2e فرع مؤقت' }); await expect(card).toBeVisible();
      await card.getByRole('button', { name: '✏️' }).click();
      const form = manager.locator('div', { has: manager.locator('h3', { hasText: 'تعديل اسم الفرع' }) }).last();
      await form.locator('input.form-input').fill('e2e فرع معدّل'); await form.getByRole('button', { name: 'موافق' }).click();
      const renamed = manager.locator('#warehouses-list .wh-card-admin', { hasText: 'e2e فرع معدّل' }); await expect(renamed).toBeVisible();
      await renamed.getByRole('button', { name: '🗑' }).click(); await manager.getByRole('button', { name: 'حذف', exact: true }).click();
      await expect(manager.locator('#warehouses-list')).not.toContainText('e2e فرع معدّل'); await gm.verify(manager, 'branch changes');
    }, { timeout: 60000 });
    await test.step('manager: branch location modal shows satellite tiles and the marker', async () => {
      const main = manager.locator('#warehouses-list .wh-card-admin', { hasText: 'e2e الفرع الرئيسي' }); await main.getByRole('button', { name: '📍' }).click();
      await expect(manager.locator('#wh-gz-modal')).toBeVisible(); await manager.waitForTimeout(6000);
      const map = await manager.evaluate(() => { const tiles = [...document.querySelectorAll('#wh-gz-map img.leaflet-tile')]; const marker = document.querySelector('#wh-gz-map img.leaflet-marker-icon');
        return { tiles: tiles.length, loaded: tiles.filter(i => i.complete && i.naturalWidth > 0).length, broken: tiles.filter(i => i.complete && i.naturalWidth === 0).length, marker: !!marker && marker.complete && marker.naturalWidth > 0 }; });
      await shot(manager, 'manager-branch-map');
      expect.soft(map.loaded, `tiles loaded in the modal (${JSON.stringify(map)})`).toBeGreaterThan(0); expect.soft(map.broken, 'broken tiles').toBe(0); expect.soft(map.marker, 'marker image in the modal').toBe(true);
      await manager.evaluate(() => whGzClose()); await gm.verify(manager, 'branch map');
    }, { timeout: 60000 });
    await test.step('manager: add an employee, then delete (disable) it', async () => {
      await show(manager, 'showPage', 'emps'); await manager.evaluate(() => toggleAddEmpPanel());
      await manager.fill('#ae-name', 'e2e موظف مؤقت'); await manager.fill('#ae-empid', 'E2E-9'); await manager.fill('#ae-role', 'مؤقت'); await manager.fill('#ae-salary', '500');
      await manager.selectOption('#ae-wh', 'e2e-w1'); await manager.click('[data-basma-click="addEmployee()"]');
      await manager.getByRole('button', { name: 'تم، حفظتها' }).click({ timeout: 20000 });
      await expect(manager.locator('#page-emps')).toContainText('e2e موظف مؤقت');
      const eid = await manager.evaluate(() => Object.entries(ALL_EMPLOYEES).find(([, e]) => e.name === 'e2e موظف مؤقت')?.[0]); expect(eid).toBeTruthy();
      await manager.evaluate(id => confirmDeleteEmp(id), eid); await manager.click('#confirm-ok');
      await expect(manager.locator('#page-emps')).not.toContainText('e2e موظف مؤقت', { timeout: 20000 }); await gm.verify(manager, 'employee add/delete');
    }, { timeout: 60000 });
    await test.step('manager: session survives closing and reopening the browser', async () => {
      const state = await gm.context.storageState({ indexedDB: true }); await gm.context.close();
      const g2 = await guarded(browser, { storageState: state }), again = await g2.context.newPage();
      const t = Date.now(); await again.goto(BASE + '/manager/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await expect(again.locator('#dash-tbody')).toContainText('e2e موظف السجلات', { timeout: 20000 }); timing('manager: reopen with saved session (warm)', Date.now() - t, BUDGET.warm);
      await expect(again.locator('#dl-username')).toBeHidden(); await shot(again, 'manager-reopened'); await g2.verify(again, 'manager reopen'); await g2.context.close();
    }, { timeout: 60000 });

    // Employee: one browser, five steps of at most 60 s each.
    const ge = await guarded(browser, { permissions: ['geolocation'], geolocation: { latitude: branch.lat, longitude: branch.lng, accuracy: 15 } }), page = await ge.context.newPage();
    const cdp = await ge.context.newCDPSession(page); await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await test.step('employee: login and fingerprint registration (virtual authenticator)', async () => {
      await ge.open(page, '/employee/', '#dl-emp-username', 'employee login'); await page.fill('#dl-emp-username', accounts.employee); await page.fill('#dl-emp-password', password);
      const t = Date.now(); await page.click('#dl-emp-submit'); await expect(page.locator('#act-bio-btn')).toBeVisible({ timeout: 20000 }); timing('employee: login → activation screen (cold)', Date.now() - t, BUDGET.cold);
      await page.click('#act-bio-btn');
      try { await expect(page.locator('#btn-checkin')).toBeVisible({ timeout: 30000 }); await expect(page.locator('#win-msg')).toContainText('بانتظار اعتماد المدير', { timeout: 15000 }); await expect(page.locator('#btn-checkin')).toBeDisabled(); }
      catch (error) {
        const status = await page.locator('#act-bio-status').innerText({ timeout: 2000 }).catch(() => '?');
        const creds = await cdp.send('WebAuthn.getCredentials', { authenticatorId }).then(r => r.credentials.length).catch(e => `error ${e.message}`);
        throw new Error(`fingerprint registration did not reach the home screen in 30 s. Page status: "${status}". Credentials on the virtual authenticator: ${creds}. Last console: ${JSON.stringify(ge.consoleTail)}`);
      }
      await shot(page, 'employee-home');
    }, { timeout: 60000 });
    await test.step('manager: sees the new-device notice and approves; the OPEN employee page enables check-in by itself', async () => {
      const m = await managerSession(browser);
      await show(m.page, 'showPage', 'admin-notifs'); await expect(m.page.locator('#admin-notif-list')).toContainText('بانتظار اعتمادك', { timeout: 15000 });
      // v7.0a: notification sound toggle (default ON, remembered in localStorage), module loaded, no page error.
      const mToggle = m.page.locator('#page-admin-notifs .basma-sound-toggle, .basma-sound-toggle').first(); await expect(mToggle).toContainText('صوت الإشعارات: يعمل');
      await mToggle.click(); await expect(mToggle).toContainText('مكتوم'); expect(await m.page.evaluate(() => localStorage.getItem('basma_notify_sound'))).toBe('off');
      await mToggle.click(); await expect(mToggle).toContainText('يعمل'); expect(await m.page.evaluate(() => typeof window.BasmaNotifySound?.track)).toBe('function');
      // v7.0c: hidden test panel (long press = contextmenu) shows the 4 chime buttons; playing one never breaks the page.
      await mToggle.dispatchEvent('contextmenu'); await expect(m.page.locator('.basma-sound-test-play')).toHaveCount(4); await m.page.locator('.basma-sound-test-play').first().click(); expect(await m.page.evaluate(() => Object.keys(window.BasmaNotifySound.melodies()).length)).toBe(4);
      // v7.0b: phone-notification button shown next to the sound toggle (clicking would open the browser's permission prompt).
      await expect(m.page.locator('.basma-push-toggle').first()).toBeVisible(); expect(await m.page.evaluate(() => typeof window.BasmaPush?.enable)).toBe('function');
      await approveDevice(m, 'e2e موظف البصمة'); await shot(m.page, 'manager-device-approved'); await m.g.verify(m.page, 'manager device approval'); await m.g.context.close();
      const t = Date.now(); await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 20000 }); timing('employee page updated after manager approval (no reload)', Date.now() - t);
    }, { timeout: 60000 });
    await test.step('employee: notifications, leave and excuse pages', async () => {
      await show(page, 'showTab', 'notifs'); await expect(page.locator('#main-tab-notifs')).toContainText('e2e إشعار للموظف'); await expect(page.locator('#main-tab-notifs .basma-sound-toggle')).toContainText('صوت الإشعارات: يعمل'); // v7.0a
      await expect(page.locator('#main-tab-notifs .basma-push-toggle')).toBeVisible(); // v7.0b
      await shot(page, 'employee-notifications');
      await show(page, 'showTab', 'leave'); await page.waitForTimeout(1500); await shot(page, 'employee-leave');
      await show(page, 'showTab', 'excuse'); await page.waitForTimeout(1500); await shot(page, 'employee-excuse');
      // v5.17: one excuse type only (lateness); timed leave is also from tomorrow at the earliest.
      await expect(page.locator('input[name="excuse-type"]')).toHaveCount(1); await expect(page.locator('input[name="excuse-type"]')).toHaveValue('late');
      await show(page, 'showTab', 'leave'); await page.waitForTimeout(800);
      const minDates = await page.evaluate(() => { const type = document.getElementById('leave-type'), date = document.getElementById('leave-date'); if (!type || !date) return null; type.value = 'partial'; togglePartialFields(); const partial = date.min; type.value = 'paid'; togglePartialFields(); return [partial, date.min]; });
      if (minDates) { expect(minDates[0]).toBe(minDates[1]); expect(minDates[0] > await page.evaluate(() => secureEmployeeDate())).toBe(true); }
      await ge.verify(page, 'employee pages');
    }, { timeout: 60000 });
    await test.step('employee: fingerprint check-in inside the branch radius', async () => {
      // v6.10: the address of the current place is ALREADY under the location status before any check-in.
      page.__geoCalls = ge.geoCalls;
      await show(page, 'showTab', 'home'); await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 25000 });
      await expect(page.locator('#gps-address')).toContainText('محلة 901', { timeout: 20000 });
      expect(page.__geoCalls.length, 'one request for this place since the app opened').toBe(1);
      const t = Date.now(); await page.click('#btn-checkin'); await expect(page.locator('#stat-in')).not.toHaveText('—', { timeout: 30000 }); timing('employee: fingerprint check-in', Date.now() - t, BUDGET.cold);
      // v6.8: AFTER the check-in is saved, the readable address is under the location status, with the OSM credit
      // (v6.10: the same place was looked up when the location was found: the phone cache answers, NO new request).
      await expect(page.locator('#gps-address')).toContainText('محلة 901', { timeout: 20000 });
      await expect(page.locator('#gps-address')).toContainText('© OpenStreetMap'); await expect(page.locator('#gps-address a').first()).toHaveAttribute('href', /openstreetmap\.org\/\?mlat=/);
      expect(page.__geoCalls.length, 'the check-in at the same place: phone cache, no second request').toBe(1);
      expect(page.__geoCalls[0]).toMatch(/lat=-?\d+\.\d{4}&lon=-?\d+\.\d{4}&accept-language=ar$/);
    }, { timeout: 60000 });
    await test.step('employee: check-out waits 10 minutes after check-in (v5.19)', async () => {
      await expect(page.locator('#win-msg')).toContainText('يمكنك الانصراف بعد', { timeout: 15000 });
      await expect(page.locator('#btn-checkout')).toBeDisabled();
      // Test clock: move THIS check-in 11 minutes back in the LOCAL emulator database (same admin access as the seed).
      const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000';
      let moved = false;
      for (const ns of ['demo-basma-default-rtdb', 'demo-basma']) {
        const days = await (await fetch(`http://${host}/attendanceLedger/e2e-co/e2e-emp1.json?ns=${ns}`, { headers: { Authorization: 'Bearer owner' } })).json();
        for (const [date, day] of Object.entries(days || {})) if (day?.events?.in?.timestamp) {
          const earlier = new Date(Date.parse(day.events.in.timestamp) - 11 * 60000).toISOString();
          const r = await fetch(`http://${host}/attendanceLedger/e2e-co/e2e-emp1/${date}/events/in.json?ns=${ns}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner' }, body: JSON.stringify({ timestamp: earlier }) });
          expect(r.ok).toBe(true); moved = true;
        }
      }
      expect(moved, 'the check-in was found in the local emulator').toBe(true);
      await page.waitForTimeout(2500); await page.reload(); await show(page, 'showTab', 'home');
    }, { timeout: 60000 });
    await test.step('employee: fingerprint check-out', async () => {
      await expect(page.locator('#btn-checkout')).toBeEnabled({ timeout: 25000 });
      const t = Date.now(); await page.click('#btn-checkout'); await expect(page.locator('#stat-out')).not.toHaveText('—', { timeout: 30000 }); timing('employee: fingerprint check-out', Date.now() - t, BUDGET.cold);
      await expect(page.locator('#gps-address')).toContainText('محلة 901', { timeout: 20000 });
      expect(page.__geoCalls.length, 'same place (within 100 m): the phone cache answers, NO second request').toBe(1);
      await shot(page, 'employee-checked-out');
    }, { timeout: 60000 });
    await test.step('employee: records show check-in and check-out', async () => {
      await show(page, 'showTab', 'hist'); await expect(page.locator('#main-tab-hist')).toContainText('حضور'); await expect(page.locator('#main-tab-hist')).toContainText('انصراف'); await shot(page, 'employee-records');
      await ge.verify(page, 'employee'); await ge.context.close();
      // v6.8: a manager (a new phone: full sync) sees the readable place next to the check-in and check-out, with a map link.
      const m = await managerSession(browser);
      await m.page.evaluate(() => localData.open(true));
      await show(m.page, 'showPage', 'attend');
      const row = m.page.locator('#att-tbody tr', { hasText: 'e2e موظف البصمة' });
      await expect(row).toContainText('محلة 901', { timeout: 20000 }); await expect(row.locator('a', { hasText: 'الخريطة' }).first()).toHaveAttribute('href', /openstreetmap\.org\/\?mlat=/);
      await m.g.verify(m.page, 'manager sees the check-in address'); await m.g.context.close();
    }, { timeout: 60000 });
  });
});

test.describe('account switch and open-app updates (local emulators)', () => {
  test.skip(MODE !== 'emulator', 'logged-in tests run only against the local emulators');

  test('account switch on one phone: B cannot use A\'s fingerprint, and B\'s new device is refused until the manager approves', async ({ browser }) => {
    const phone = await employeePhone(browser), { page, cdp, authenticatorId, g } = phone, { accounts } = FIX;
    const m = await managerSession(browser);
    await test.step('A registers on this phone, the manager approves, A checks in', async () => {
      await employeeLogin(phone, accounts.employeeA); await expect(page.locator('#act-emp-name')).toHaveText('e2e موظف أ');
      await page.click('#act-bio-btn'); await expect(page.locator('#win-msg')).toContainText('بانتظار اعتماد المدير', { timeout: 30000 }); await expect(page.locator('#btn-checkin')).toBeDisabled();
      await approveDevice(m, 'e2e موظف أ');
      await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 20000 });
      await page.click('#btn-checkin'); await expect(page.locator('#stat-in')).not.toHaveText('—', { timeout: 30000 }); await shot(page, 'switch-A-checked-in');
    }, { timeout: 60000 });
    await test.step('A logs out: no session and none of A\'s data stays in the browser', async () => {
      await page.evaluate(() => Basma.logout()); await page.locator('#dl-emp-username').waitFor({ state: 'visible', timeout: 30000 });
      const left = await page.evaluate(async () => {
        const storage = [localStorage, sessionStorage].flatMap(s => Object.keys(s).map(k => [k, s.getItem(k)])).filter(([k, v]) => /^basma_/.test(k) && /e2e-employee3|e2e-emp3|e2e موظف أ/.test(v || ''));
        const users = await new Promise(resolve => { const r = indexedDB.open('firebaseLocalStorageDb'); r.onerror = () => resolve(-1); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('firebaseLocalStorage')) { resolve(0); return; } const q = db.transaction('firebaseLocalStorage').objectStore('firebaseLocalStorage').getAll(); q.onsuccess = () => resolve(q.result.filter(x => /authUser/.test(x.fbase_key || '')).length); q.onerror = () => resolve(-1); }; });
        return { storage, users, signedIn: Basma.signedIn };
      });
      expect(left).toEqual({ storage: [], users: 0, signedIn: false });
    }, { timeout: 60000 });
    await test.step('B logs in on the same phone: B\'s own activation; B\'s new device is pending; the SERVER refuses B\'s check-in', async () => {
      await employeeLogin(phone, accounts.employeeB); await expect(page.locator('#act-emp-name')).toHaveText('e2e موظف ب');
      await page.click('#act-bio-btn'); await expect(page.locator('#win-msg')).toContainText('بانتظار اعتماد المدير', { timeout: 30000 }); await expect(page.locator('#btn-checkin')).toBeDisabled();
      // The UI blocks it; call the real check-in path anyway (fingerprint + server) to prove the server refuses.
      const answer = await page.evaluate(async () => { try { await Basma.attendance('in', GPS_DATA); return 'ACCEPTED'; } catch (e) { return `${e.code} ${e.message}`; } });
      expect(answer).toMatch(/failed-precondition.*بانتظار اعتماد المدير/);
      g.expectRefusal('/finishWebAuthn', 400); // the refusal we just asserted; any OTHER problem still fails
      const creds = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
      expect(creds.credentials.length, 'A\'s and B\'s fingerprints are both on this phone; only B\'s own is accepted for B').toBe(2);
      await shot(page, 'switch-B-pending');
    }, { timeout: 60000 });
    await test.step('manager: A\'s check-in is recorded, nothing for B', async () => {
      await show(m.page, 'showPage', 'attend'); await expect(m.page.locator('#att-tbody')).toContainText('e2e موظف أ', { timeout: 15000 });
      const rows = await m.page.locator('#att-tbody tr', { hasText: 'e2e موظف ب' }).allInnerTexts();
      expect(rows.join(' '), 'B has no check-in time').not.toMatch(/\d{1,2}:\d{2}/);
    }, { timeout: 60000 });
    await g.verify(page, 'account switch'); await m.g.verify(m.page, 'account switch manager'); await g.context.close(); await m.g.context.close();
  });

  test('open employee app updates by itself: a manager schedule change arrives, and the window boundary flips the button (mocked clock, no reload)', async ({ browser }) => {
    const phone = await employeePhone(browser), { page, g } = phone, { accounts } = FIX;
    await page.clock.install(); // fake timers; time keeps flowing until fastForward
    await employeeLogin(phone, accounts.employeeC, '#btn-checkin');
    await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 25000 });
    const m = await managerSession(browser);
    const now = Math.floor(Date.now() / 60000), from = hhmm(now - 20), to = hhmm(now + 3);
    await test.step('the manager changes C\'s schedule; the open page shows it within seconds', async () => {
      await m.page.evaluate(({ from, to }) => DB.ref(`companies/${COMPANY_ID}/employees/e2e-emp5/schedule`).set({ checkIn: { from, to }, checkOut: { from: to, to: '23:59' } }), { from, to }); // v5.19: check-out starts when check-in ends
      const t = Date.now(); await expect(page.locator('#tw-in-range')).toHaveText(`${from} — ${to}`, { timeout: 20000 }); timing('open employee page shows a manager schedule change', Date.now() - t);
      await expect(page.locator('#tw-in-status')).toContainText('مفتوح'); await expect(page.locator('#btn-checkin')).toBeEnabled();
    }, { timeout: 60000 });
    await test.step('time passes the end of the check-in window: the button disables by itself', async () => {
      await page.clock.fastForward('05:00');
      await expect(page.locator('#tw-in-status')).toContainText('يبدأ بعد', { timeout: 10000 }); await expect(page.locator('#btn-checkin')).toBeDisabled();
      await shot(page, 'window-closed-by-itself');
    }, { timeout: 60000 });
    await g.verify(page, 'open-app updates'); await m.g.verify(m.page, 'open-app manager'); await g.context.close(); await m.g.context.close();
  });
});

// ---------------- cost budgets (CI guard, v5.16) ----------------
// Calls and response bytes per page open and while idle, on 10,000-employee data (333 companies x 30). The server's own
// database reads are not visible to the browser; response bytes are the measured stand-in.
const BUDGET_COST = {
  // v6.0 (owner decision 24 Nov 2026): the manager's phone keeps the records and pulls new ones on every open. The FIRST
  // open on a phone pulls the whole 45-day mailbox once (here ~2,250 signed records: was 2 calls / 120 KB); every later
  // open is checked separately and must stay at 1 call / 60 KB. Reports and closed months then read the phone copy.
  employeeOpen: { calls: 4, kb: 8 }, employeeIdle30min: { calls: 15 }, managerOpen: { calls: 4, kb: 1000 }, managerLaterOpenSync: { calls: 1, kb: 60 }, managerIdle30min: { calls: 15 },
  dayView: { calls: 1, kb: 60 }, monthPayroll: { calls: 2, kb: 900 }, closedMonthFirst: { calls: 3, kb: 1200 }, closedMonthRepeat: { calls: 2, kb: 12 }
};
function costCheck(label, calls, budget) {
  const n = calls.length, kb = Math.round(calls.reduce((t, c) => t + c.bytes, 0) / 102.4) / 10;
  timings.push({ mode: MODE, name: `COST ${label}: ${n} calls, ${kb} KB [${[...new Set(calls.map(c => c.name))].join(', ')}]`, ms: n, budget: budget.calls });
  expect.soft(n, `${label}: ${n} calls (budget ${budget.calls}): ${calls.map(c => c.name).join(', ')}`).toBeLessThanOrEqual(budget.calls);
  if (budget.kb) expect.soft(kb, `${label}: ${kb} KB (budget ${budget.kb} KB)`).toBeLessThanOrEqual(budget.kb);
}
const settleCalls = page => page.waitForTimeout(2500);
test.describe('cost budgets (local emulators, 10,000 employees)', () => {
  test.skip(MODE !== 'emulator', 'cost budgets run against the local emulators');
  test('employee and manager: calls and bytes per open, idle pages, day/month/payroll, closed-month cache', async ({ browser }) => {
    const { accounts } = FIX;
    await test.step('employee: open, then 30 idle minutes (mocked clock)', async () => {
      const phone = await employeePhone(browser, { realPoll: true }); await phone.page.clock.install();
      await employeeLogin(phone, accounts.employeeC, '#btn-checkin'); await settleCalls(phone.page);
      costCheck('employee open', phone.g.calls, BUDGET_COST.employeeOpen);
      phone.g.resetCalls(); await phone.page.clock.runFor(30 * 60000); await settleCalls(phone.page);
      costCheck('employee idle 30 min', phone.g.calls, BUDGET_COST.employeeIdle30min);
      await phone.g.context.close();
    }, { timeout: 60000 });
    const g = await guarded(browser, {}, { realPoll: true }), page = await g.context.newPage();
    await test.step('manager: open the dashboard, then 30 idle minutes (mocked clock)', async () => {
      await page.clock.install();
      await g.open(page, '/manager/', '#dl-username', 'manager login'); await page.fill('#dl-username', accounts.manager); await page.fill('#dl-password', FIX.password);
      g.resetCalls(); await page.click('#dl-submit-btn'); await managerSignedIn(page); await expect(page.locator('#dash-tbody')).toContainText('e2e حجم 3', { timeout: 20000 }); await settleCalls(page);
      costCheck('manager open', g.calls, BUDGET_COST.managerOpen);
      g.resetCalls(); await page.clock.runFor(30 * 60000); await settleCalls(page);
      costCheck('manager idle 30 min', g.calls, BUDGET_COST.managerIdle30min);
      g.resetCalls(); await page.evaluate(() => localData.open(true)); await settleCalls(page);
      costCheck('manager later open: device sync', g.calls, BUDGET_COST.managerLaterOpenSync);
    }, { timeout: 60000 });
    await test.step('manager: day view, this month\'s payroll, a closed month twice (second time from the phone cache)', async () => {
      g.resetCalls(); await show(page, 'showPage', 'attend'); await expect(page.locator('#att-tbody')).toContainText('e2e حجم 3', { timeout: 15000 }); await settleCalls(page);
      costCheck('day view', g.calls, BUDGET_COST.dayView);
      await show(page, 'showPage', 'payroll');
      g.resetCalls(); await page.evaluate(() => calculatePayroll()); await expect(page.locator('#pr-tbody')).toContainText('e2e حجم 3', { timeout: 20000 }); await settleCalls(page);
      costCheck('payroll this month', g.calls, BUDGET_COST.monthPayroll);
      const previous = await page.evaluate(() => { const d = new Date(Date.now() - 28 * 864e5); return d.toISOString().slice(0, 7) === new Date().toISOString().slice(0, 7) ? new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 7) : d.toISOString().slice(0, 7); });
      await page.fill('#pr-month', previous);
      g.resetCalls(); await page.evaluate(() => calculatePayroll()); await expect(page.locator('#pr-tbody')).toContainText('e2e حجم 3', { timeout: 20000 }); await settleCalls(page);
      costCheck('closed month, first time', g.calls, BUDGET_COST.closedMonthFirst);
      g.resetCalls(); await page.evaluate(() => calculatePayroll()); await expect(page.locator('#pr-tbody')).toContainText('e2e حجم 3', { timeout: 20000 }); await settleCalls(page);
      costCheck('closed month, again (phone cache)', g.calls, BUDGET_COST.closedMonthRepeat);
      expect(g.calls.some(c => c.name === 'managerRecords'), 'a closed month is not downloaded again').toBe(false);
    }, { timeout: 60000 });
    await g.verify(page, 'cost budgets'); await g.context.close();
  });
});

// ---------------- speed measurement (owner, 26 Nov 2026): information only ----------------
// A mid-range Android phone: mobile network (150 ms round trip, 1.6 Mbit/s down, 0.75 up) and a 4x slower CPU.
// Test-side probes only (no app change): page timings, every IndexedDB open and every network call, in seconds.
test.describe('speed measurement on a throttled phone (local emulators, information only)', () => {
  test.skip(MODE !== 'emulator', 'runs against the local emulators');
  const probe = () => {
    window.__perf = { idb: [], calls: [], marks: [] };
    const mark = name => window.__perf.marks.push([name, performance.now()]);
    document.addEventListener('DOMContentLoaded', () => mark('domcontentloaded')); addEventListener('load', () => mark('load'));
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = function (name, v) { const s = performance.now(), r = v === undefined ? open(name) : open(name, v); r.addEventListener('success', () => window.__perf.idb.push([name, s, performance.now()])); return r; };
    const f = window.fetch;
    window.fetch = async function (u, o) { const s = performance.now(), url = String(u?.url || u); try { return await f.apply(this, arguments); } finally { window.__perf.calls.push([url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '').slice(0, 70), s, performance.now()]); } };
  };
  async function slowPhone(page) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  const s = ms => Math.round(ms / 100) / 10;
  async function timeline(page, label, startMs, shownMs, usableMs, extra = {}) {
    const data = await page.evaluate(() => ({
      perf: window.__perf, sw: !!navigator.serviceWorker?.controller,
      nav: (() => { const n = performance.getEntriesByType('navigation')[0]; return n ? { html: n.responseEnd, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd } : null; })(),
      scripts: performance.getEntriesByType('resource').filter(r => r.initiatorType === 'script').map(r => [r.name.replace(/^https?:\/\/[^/]+/, ''), r.startTime, r.responseEnd, r.transferSize]),
      trace: (() => { try { return JSON.parse(localStorage.getItem('basma_diag_trace') || '[]').slice(-12); } catch { return []; } })()
    }));
    const rel = t => s(t - startMs);
    const lines = [`PERF ${label}: service worker in control=${data.sw}`];
    if (data.nav) lines.push(`  html downloaded ${s(data.nav.html)}s, all scripts parsed (DOMContentLoaded) ${s(data.nav.dcl)}s, load ${s(data.nav.load)}s`);
    if (data.scripts.length) { const last = Math.max(...data.scripts.map(x => x[2])); lines.push(`  ${data.scripts.length} scripts, last one downloaded at ${s(last)}s, ${Math.round(data.scripts.reduce((a, x) => a + (x[3] || 0), 0) / 1024)} KB over the network`); }
    for (const [name, a, b] of data.perf.idb) lines.push(`  IndexedDB open ${name}: ${rel(a)}s -> ${rel(b)}s`);
    for (const [url, a, b] of data.perf.calls.filter(c => c[2] >= startMs)) lines.push(`  call ${url}: ${rel(a)}s -> ${rel(b)}s (${s(b - a)}s)`);
    for (const t of data.trace) lines.push(`  app step: ${t.step || t.label || JSON.stringify(t).slice(0, 60)} ${t.ms ?? t.duration ?? ''}`);
    lines.push(`  FIRST SCREEN DRAWN ${s(shownMs - startMs)}s; SCREEN USABLE ${s(usableMs - startMs)}s`, ...Object.entries(extra).map(([k, v]) => `  ${k}: ${v}`));
    console.log(lines.join('\n')); timings.push({ mode: MODE, name: `PERF ${label}: drawn ${s(shownMs - startMs)} s, usable ${s(usableMs - startMs)} s`, ms: usableMs - startMs });
  }
  test('manager and employee open: timeline on a mid-range phone (first open and normal open)', async ({ browser }) => {
    const { accounts } = FIX;
    test.setTimeout(420000);
    // MANAGER, first open (nothing cached): start = pressing «login».
    const g = await guarded(browser), page = await g.context.newPage(); await g.context.addInitScript(probe); await slowPhone(page);
    await g.open(page, '/manager/', '#dl-username', 'speed: manager login');
    await page.fill('#dl-username', accounts.manager); await page.fill('#dl-password', FIX.password);
    let t0 = await page.evaluate(() => performance.now()); await page.click('#dl-submit-btn');
    await page.locator('#dash-tbody').filter({ hasText: 'e2e' }).waitFor({ timeout: 90000 }); let shown = await page.evaluate(() => performance.now());
    await page.waitForTimeout(300); let usable = await page.evaluate(() => performance.now());
    let synced = null; for (let i = 0; i < 120 && synced === null; i++) { synced = await page.evaluate(async () => { const st = typeof localData !== 'undefined' ? localData.get() : null; if (!st?.companyId) return null; const m = await st.meta(); return m.lastPullAt ? performance.now() : null; }); if (synced === null) await page.waitForTimeout(500); }
    await timeline(page, 'MANAGER first open (from «login»)', t0, shown, usable, { 'automatic sync finished': synced ? `${s(synced - t0)}s` : 'not within 60 s' });
    // MANAGER, normal open: the saved session, the app shell from the service worker. Start = navigation.
    await page.reload({ waitUntil: 'commit' }); t0 = 0;
    await page.locator('#dash-tbody').filter({ hasText: 'e2e' }).waitFor({ timeout: 90000 }); shown = await page.evaluate(() => performance.now()); usable = shown;
    synced = null; for (let i = 0; i < 120 && synced === null; i++) { synced = await page.evaluate(async () => { const st = typeof localData !== 'undefined' ? localData.get() : null; if (!st?.companyId) return null; return (await st.meta()).lastPullAt > Date.now() - 60000 ? performance.now() : null; }); if (synced === null) await page.waitForTimeout(500); }
    const fromPhone = await page.evaluate(() => window.__basmaDrawnFromPhone || null); // v6.6: drawn from this phone before the server answered
    await timeline(page, 'MANAGER normal open (saved session)', t0, fromPhone || shown, usable, { 'automatic sync finished': synced ? `${s(synced)}s` : 'not within 60 s', 'drawn from the phone copy': fromPhone ? `${s(fromPhone)}s` : 'no', 'server data shown': `${s(shown)}s` });
    await g.context.close();
    // EMPLOYEE, first open: start = pressing «login»; usable = the check-in button enabled.
    const phone = await employeePhone(browser); await phone.g.context.addInitScript(probe); await slowPhone(phone.page);
    const ep = phone.page; await phone.g.open(ep, '/employee/', '#dl-emp-username', 'speed: employee login');
    await ep.fill('#dl-emp-username', accounts.employeeC); await ep.fill('#dl-emp-password', FIX.password);
    t0 = await ep.evaluate(() => performance.now()); await ep.click('#dl-emp-submit');
    await ep.locator('#btn-checkin').waitFor({ timeout: 90000 }); shown = await ep.evaluate(() => performance.now());
    await expect(ep.locator('#btn-checkin')).toBeEnabled({ timeout: 90000 }); usable = await ep.evaluate(() => performance.now());
    await timeline(ep, 'EMPLOYEE first open (from «login»)', t0, shown, usable);
    await ep.reload({ waitUntil: 'commit' });
    await ep.locator('#btn-checkin').waitFor({ timeout: 90000 }); shown = await ep.evaluate(() => performance.now());
    await expect(ep.locator('#btn-checkin')).toBeEnabled({ timeout: 90000 }); usable = await ep.evaluate(() => performance.now());
    await timeline(ep, 'EMPLOYEE normal open (saved session)', 0, shown, usable);
    await phone.g.context.close();
    // v6.7 (owner, 27 Nov 2026): the same opens with the database WebSocket BLOCKED (every attempt is closed at once).
    const blockWs = async (context, attempts) => context.routeWebSocket(/.*/, ws => { attempts.push(ws.url().replace(/\?.*$/, '')); ws.close({ code: 1006, reason: 'blocked by the test' }); });
    const wsM = [], gb = await guarded(browser), pb = await gb.context.newPage(); await gb.context.addInitScript(probe); await blockWs(gb.context, wsM); await slowPhone(pb);
    await gb.open(pb, '/manager/', '#dl-username', 'speed: manager login (WebSocket blocked)');
    await pb.fill('#dl-username', accounts.manager); await pb.fill('#dl-password', FIX.password);
    t0 = await pb.evaluate(() => performance.now()); await pb.click('#dl-submit-btn');
    await pb.locator('#dash-tbody').filter({ hasText: 'e2e' }).waitFor({ timeout: 90000 }); shown = await pb.evaluate(() => performance.now()); usable = shown;
    await timeline(pb, 'MANAGER first open, WebSocket BLOCKED', t0, shown, usable, { 'WebSocket attempts (all blocked)': wsM.length });
    await pb.reload({ waitUntil: 'commit' });
    await pb.locator('#dash-tbody').filter({ hasText: 'e2e' }).waitFor({ timeout: 90000 }); shown = await pb.evaluate(() => performance.now());
    const fromPhoneB = await pb.evaluate(() => window.__basmaDrawnFromPhone || null);
    await timeline(pb, 'MANAGER normal open, WebSocket BLOCKED', 0, fromPhoneB || shown, shown, { 'WebSocket attempts (all blocked)': wsM.length, 'server data shown': `${s(shown)}s` });
    expect(shown, 'the manager page never waits for the blocked WebSocket (10 s timeouts)').toBeLessThan(15000);
    await gb.context.close();
    const wsE = [], phoneB = await employeePhone(browser); await phoneB.g.context.addInitScript(probe); await blockWs(phoneB.g.context, wsE); await slowPhone(phoneB.page);
    const eb = phoneB.page; await phoneB.g.open(eb, '/employee/', '#dl-emp-username', 'speed: employee login (WebSocket blocked)');
    await eb.fill('#dl-emp-username', accounts.employeeC); await eb.fill('#dl-emp-password', FIX.password);
    t0 = await eb.evaluate(() => performance.now()); await eb.click('#dl-emp-submit');
    await expect(eb.locator('#btn-checkin')).toBeEnabled({ timeout: 90000 }); usable = await eb.evaluate(() => performance.now());
    await timeline(eb, 'EMPLOYEE first open, WebSocket BLOCKED', t0, usable, usable, { 'WebSocket attempts (all blocked)': wsE.length });
    await eb.reload({ waitUntil: 'commit' });
    await expect(eb.locator('#btn-checkin')).toBeEnabled({ timeout: 90000 }); usable = await eb.evaluate(() => performance.now());
    await timeline(eb, 'EMPLOYEE normal open, WebSocket BLOCKED', 0, usable, usable, { 'WebSocket attempts (all blocked)': wsE.length });
    expect(usable, 'the employee page never waits for the blocked WebSocket').toBeLessThan(15000);
    // The step log survives the account switch (manager -> employee on one phone): diagnostics can show it.
    const steps = await eb.evaluate(() => { try { return JSON.parse(localStorage.getItem('basma_diag_trace') || '[]').map(t => `${t.page}: ${t.step}`); } catch { return []; } });
    console.log('PERF recorded open steps on this phone: ' + steps.slice(-8).join(' | '));
    expect(steps.some(x => /^employee: /.test(x)), 'employee open steps recorded').toBe(true);
    await phoneB.g.context.close();
  });
});

// ---------------- v6.9 (owner, 27 Nov 2026): update flow + address box ----------------
test.describe('a phone with the OLD version updates itself; the address box (local emulators)', () => {
  test.skip(MODE !== 'emulator', 'runs against the local emulators');
  const siteRoot = process.env.E2E_SITE ? path.resolve(process.env.E2E_SITE) : path.join(__dirname, '../../site');
  const KARRADA = { address: { road: '901-27', neighbourhood: 'محلة 901', city_district: 'قضاء الرصافة', city: 'بغداد', state: 'محافظة بغداد' } };
  test('old cache -> a new release is served -> the open page switches to it by itself; then the address box', async ({ browser }) => {
    test.setTimeout(240000);
    // This ONE test allows the service worker (the suite blocks it everywhere else, e2e.config.js): it tests the update flow.
    const { accounts } = FIX, phone = await employeePhone(browser, { context: { serviceWorkers: 'allow' } }), { page } = phone;
    // The employee registers a fingerprint on THIS phone first (the main flow's steps: activation button -> the new device
    // waits -> the manager approves -> check-in is enabled), so the check-in below has a real fingerprint to use.
    // (v6.9 retry: C was used here, but C's fingerprint is seeded and was never on this phone: the check-in could not finish.)
    await employeeLogin(phone, accounts.employeeD); await expect(page.locator('#act-emp-name')).toHaveText('e2e موظف التحديث');
    await page.click('#act-bio-btn'); await expect(page.locator('#win-msg')).toContainText('بانتظار اعتماد المدير', { timeout: 30000 }); await expect(page.locator('#btn-checkin')).toBeDisabled();
    const m = await managerSession(browser); await approveDevice(m, 'e2e موظف التحديث'); await m.g.verify(m.page, 'update test: device approval'); await m.g.context.close();
    await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 20000 });
    expect((await phone.cdp.send('WebAuthn.getCredentials', { authenticatorId: phone.authenticatorId })).credentials.length, 'the fingerprint is on this phone').toBe(1);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker?.controller), { timeout: 20000 }).toBe(true); // the old version is cached and in control
    await page.reload(); await expect(page.locator('#btn-checkin')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('#app-version')).toContainText('الإصدار 7.0c', { timeout: 15000 });
    const before = await page.locator('#app-version').innerText();
    // A NEW release appears on the server (only the service worker's version code changes, as in a real release).
    // The new release stays on the server until the END of this test (like a real release); it is restored only then.
    const swFile = path.join(siteRoot, 'employee/sw.js'), original = fs.readFileSync(swFile, 'utf8');
    try {
      fs.writeFileSync(swFile, original.replace(/const VERSION = '[0-9a-f]+';/, "const VERSION = 'e2e0new0release0';"));
      await page.evaluate(() => { window.__oldPage = true; });
      await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())); // = returning to the app
      await expect.poll(() => page.evaluate(() => window.__oldPage === undefined).catch(() => false), { timeout: 60000, message: 'the page reloaded by itself' }).toBe(true);
      await expect(page.locator('#app-version')).toContainText('e2e0new', { timeout: 30000 });
      console.log(`PERF update: version before "${before}" -> after "${await page.locator('#app-version').innerText()}"`);
    // The address box after a check-in: at once the loading text with the distance and a map link, then the address.
    await page.route(/^https:\/\/nominatim\.openstreetmap\.org\/reverse/, async route => { await new Promise(r => setTimeout(r, 1500)); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(KARRADA) }); });
    await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 30000 });
    // v6.10: the address of this place is already shown (looked up when the location was found), before the check-in.
    await expect(page.locator('#gps-address')).toContainText('محلة 901', { timeout: 20000 });
    await page.click('#btn-checkin'); await expect(page.locator('#stat-in')).not.toHaveText('—', { timeout: 30000 });
    await expect(page.locator('#gps-address a', { hasText: 'الخريطة' })).toHaveAttribute('href', /openstreetmap\.org\/\?mlat=/);
    await expect(page.locator('#gps-address')).toContainText('محلة 901', { timeout: 10000 });
    // The service SLOW (no answer for 4 s) and then BLOCKED (refuses: HTTP 503), each at another place (not in the
    // phone cache): the box shows the distance + map link at once, and its final fallback within 3 seconds.
    const fallbackTime = async (lat, lng) => {
      const t = Date.now();
      await page.evaluate(([la, lo]) => { window.basmaCheckinAddress('out', new Date().toISOString().slice(0, 10), { lat: la, lng: lo, accuracy: 100 }); }, [lat, lng]); // not awaited (the retry waits 20 s)
      await expect(page.locator('#gps-address a', { hasText: 'الخريطة' })).toHaveAttribute('href', new RegExp(`mlat=${lat}`), { timeout: 1000 });
      await expect(page.locator('#gps-address')).not.toContainText('جارٍ تحديد العنوان', { timeout: 3000 });
      await expect(page.locator('#gps-address')).toContainText(' م)');
      return Date.now() - t;
    };
    await page.unroute(/nominatim/);
    await page.route(/^https:\/\/nominatim\.openstreetmap\.org\//, async route => { await new Promise(r => setTimeout(r, 4000)); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(KARRADA) }).catch(() => {}); });
    const slowMs = await fallbackTime(33.4, 44.5);
    await page.unroute(/nominatim/);
    await page.route(/^https:\/\/nominatim\.openstreetmap\.org\//, route => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'blocked' }));
    const blockedMs = await fallbackTime(33.5, 44.6);
    phone.g.expectRefusal('nominatim.openstreetmap.org', 503); // the refusal we provoked; any OTHER problem still fails
    console.log(`PERF address fallback: slow service ${(slowMs / 1000).toFixed(1)} s, blocked service ${(blockedMs / 1000).toFixed(1)} s`);
    expect(slowMs, 'fallback within 3 s when the service is slow').toBeLessThan(3000);
    expect(blockedMs, 'fallback within 3 s when the service is blocked').toBeLessThan(3000);
    // v6.10: when the app reopens, the box shows the address of the CURRENT place again (phone cache: no new request).
    const geoBefore = phone.g.geoCalls.length;
    await page.reload(); await expect(page.locator('#gps-address')).toContainText('محلة 901', { timeout: 20000 });
    expect(phone.g.geoCalls.length, 'reopen at the same place: phone cache, no new request').toBe(geoBefore);
    await phone.g.verify(page, 'update + address');
    } finally { fs.writeFileSync(swFile, original); }
    await phone.g.context.close();
  });
});

// ---------------- v6.10 (owner bug, 27 Nov 2026): the address box in EVERY state ----------------
test.describe('the address box on a holiday, out of range (local emulators)', () => {
  test.skip(MODE !== 'emulator', 'runs against the local emulators');
  test('weekly holiday + 4488 m out of range: the location box shows the address at once, the fallback when the service is blocked, and diagnostics show the last result', async ({ browser }) => {
    const { branch, accounts } = FIX, far = m => ({ latitude: branch.lat + m / 111195, longitude: branch.lng, accuracy: 14 });
    const phone = await employeePhone(browser, { context: { geolocation: far(4488 + 300) } }), { page, g } = phone;
    // The recorded answer, 2 s late here, so the loading text can be seen (the real service is never called).
    await page.route(/^https:\/\/nominatim\.openstreetmap\.org\//, async route => { g.geoCalls.push(route.request().url()); await new Promise(r => setTimeout(r, 2000)); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(RECORDED_KARRADA) }).catch(() => {}); });
    await employeeLogin(phone, accounts.employeeE, '#holiday-banner'); // a holiday: the home screen shows the holiday banner (no check-in button)
    await test.step('the state is: not a work day, 4488 m outside the branch, check-in not allowed', async () => {
      await expect(page.locator('#holiday-text')).toContainText('ليس يوم عمل', { timeout: 20000 }); await expect(page.locator('#holiday-banner')).toBeVisible();
      await expect(page.locator('#geo-zone-alert')).toBeVisible({ timeout: 20000 }); await expect(page.locator('#geo-zone-alert')).toContainText(/خارج النطاق بمقدار 44\d\d متر/);
      await expect(page.locator('#gps-text')).toContainText('الموقع محدد؛ دقة GPS نحو 14 متر'); await expect(page.locator('#btn-checkin')).toBeDisabled();
    }, { timeout: 60000 });
    await test.step('the location box: at once the loading text with the distance and a map link, then the address', async () => {
      await expect(page.locator('#gps-address')).toContainText('جارٍ تحديد العنوان…', { timeout: 5000 });
      await expect(page.locator('#gps-address')).toContainText(/\(قرب e2e الفرع الرئيسي، 47\d\d م\)/);
      await expect(page.locator('#gps-address a', { hasText: 'الخريطة' })).toHaveAttribute('href', /openstreetmap\.org\/\?mlat=/);
      await expect(page.locator('#gps-address')).toContainText('قرب 901-27، محلة 901', { timeout: 10000 }); await expect(page.locator('#gps-address')).toContainText('© OpenStreetMap');
      expect(g.geoCalls.length, 'one request for this place').toBe(1); await shot(page, 'holiday-out-of-range-address');
    }, { timeout: 60000 });
    await test.step('the service BLOCKED at another place (the ↻ button): the distance fallback within 3 s', async () => {
      await page.unroute(/nominatim/); await page.route(/^https:\/\/nominatim\.openstreetmap\.org\//, route => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'blocked' }));
      await g.context.setGeolocation(far(6000));
      const t = Date.now(); await page.click('.gps-retry');
      await expect(page.locator('#gps-address')).toContainText(/\(قرب e2e الفرع الرئيسي، 60\d\d م\)/, { timeout: 3000 });
      await expect(page.locator('#gps-address')).not.toContainText('جارٍ تحديد', { timeout: 3000 }); await expect(page.locator('#gps-address')).not.toContainText('محلة 901');
      const ms = Date.now() - t; console.log(`PERF holiday+out-of-range fallback (blocked service): ${(ms / 1000).toFixed(1)} s`); expect(ms).toBeLessThan(3500);
      g.expectRefusal('nominatim.openstreetmap.org', 503); // the refusal we provoked; any OTHER problem still fails
      await g.verify(page, 'holiday + out of range address');
    }, { timeout: 60000 });
    await test.step('diagnostics on this phone: the last address result = fallback, the reason and the time', async () => {
      const d = await g.context.newPage(); await g.open(d, '/manager/diagnostics.html', '#diag-run', 'diagnostics'); await d.click('#diag-run');
      await expect(d.locator('#diag-lines')).toContainText(/آخر نتيجة عنوان على هذا الهاتف — WARN — احتياطي \(البعد عن الفرع\) — ردّ الخدمة 503 — \d{4}-\d{2}-\d{2} \d{2}:\d{2}/, { timeout: 30000 });
      await shot(d, 'diagnostics-last-address');
    }, { timeout: 90000 });
    await g.context.close();
  });
});

// ---------------- v6.11 (owner bugs, 29 Nov 2026): schedule list + dashboard pager on a narrow phone ----------------
test.describe('manager on a phone: schedule list and pager layout (local emulators)', () => {
  test.skip(MODE !== 'emulator', 'runs against the local emulators');
  test('«جدول مواعيد خاص بموظف» lists every active employee; the dashboard pager never overlaps at 360, 390 and 412 px', async ({ browser }) => {
    const m = await managerSession(browser), { page, g } = m;
    await test.step('schedule list = every active employee from the server, sorted, with the employee number; one with no schedule opens', async () => {
      await show(page, 'showPage', 'settings');
      const expected = await page.evaluate(() => Object.values(ALL_EMPLOYEES).filter(e => e.status === 'approved' || e.status === 'pending_activation').length);
      expect(expected, 'the company has employees').toBeGreaterThan(25);
      await expect(page.locator('#sched-emp-sel option')).toHaveCount(expected + 1, { timeout: 15000 });
      await expect(page.locator('#sched-emp-sel')).toContainText('e2e موظف السجلات (E2E-2)');
      const names = await page.locator('#sched-emp-sel option').evaluateAll(o => o.slice(1).map(x => x.textContent.split(' (')[0]));
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'ar')));
      expect(await page.evaluate(() => !ALL_EMPLOYEES['e2e-emp2'].schedule), 'E2E-2 has no own schedule yet').toBe(true);
      await page.selectOption('#sched-emp-sel', 'e2e-emp2'); await expect(page.locator('#sched-form')).toBeVisible();
      await shot(page, 'schedule-list');
    }, { timeout: 60000 });
    await test.step('dashboard pager «السابق 1–N من N التالي» at 360, 390 and 412 px: no overlap, inside the screen, under the table', async () => {
      await show(page, 'showPage', 'dash'); await expect(page.locator('#dash-tbody-pager')).toBeAttached({ timeout: 15000 });
      for (const width of [360, 390, 412]) {
        await page.setViewportSize({ width, height: 800 }); await page.locator('#dash-tbody-pager').scrollIntoViewIfNeeded();
        const box = await page.evaluate(() => {
          const p = document.getElementById('dash-tbody-pager'), r = n => n.getBoundingClientRect();
          return { inScroll: !!p.closest('.table-wrap'), vw: document.documentElement.clientWidth,
            parts: [...p.children].map(c => ({ t: c.textContent, l: r(c).left, ri: r(c).right, top: r(c).top, b: r(c).bottom, clipped: c.scrollWidth > c.clientWidth + 1 })) };
        });
        expect(box.inScroll, `${width}px: pager is not inside the sideways-scrolling table`).toBe(false);
        expect(box.parts.map(x => x.t)[0]).toBe('السابق'); expect(box.parts[1].t).toMatch(/^\d+–\d+ من \d+$/); expect(box.parts[2].t).toBe('التالي');
        for (const x of box.parts) { expect(x.l, `${width}px: "${x.t}" starts inside the screen`).toBeGreaterThanOrEqual(0); expect(x.ri, `${width}px: "${x.t}" ends inside the screen`).toBeLessThanOrEqual(box.vw); expect(x.clipped, `${width}px: "${x.t}" text not cut`).toBe(false); }
        for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
          const a = box.parts[i], b = box.parts[j], overlapX = Math.min(a.ri, b.ri) - Math.max(a.l, b.l), overlapY = Math.min(a.b, b.b) - Math.max(a.top, b.top);
          expect(overlapX > -6 && overlapY > 0, `${width}px: "${a.t}" and "${b.t}" do not overlap (at least 6 px apart)`).toBe(false);
        }
        await shot(page, `dash-pager-${width}`);
      }
    }, { timeout: 60000 });
    await g.verify(page, 'manager phone layout'); await g.context.close();
  });
});

// ---------------- v6.15 (owner, 30 Nov 2026): employee app audit cases, REAL time (the page uses the server clock) ----------------
test.describe('employee app: time boundary, return from background, walking out of the zone (local emulators)', () => {
  test.skip(MODE !== 'emulator', 'runs against the local emulators');
  // The next full minute at least 25 s away (windows are set in HH:MM).
  const nextBoundary = () => { const now = Date.now(); let b = Math.ceil(now / 60000); if (b * 60000 - now < 25000) b++; return b; };
  const waitUntil = async (page, ms) => { const left = ms - Date.now(); if (left > 0) await page.waitForTimeout(left); };
  async function scheduleC(browser, checkIn, checkOut) {
    const m = await managerSession(browser);
    await m.page.evaluate(({ checkIn, checkOut }) => DB.ref(`companies/${COMPANY_ID}/employees/e2e-emp5/schedule`).set({ checkIn, checkOut }), { checkIn, checkOut });
    await m.g.verify(m.page, 'schedule for C'); await m.g.context.close();
  }
  test('check-out opens at its minute by itself: no reload, no server call at the boundary', async ({ browser }) => {
    test.setTimeout(180000);
    const b = nextBoundary(); test.skip(((b % 1440) + 1440) % 1440 > 1430, 'too close to midnight UTC');
    await scheduleC(browser, { from: hhmm(b - 30), to: hhmm(b) }, { from: hhmm(b), to: '23:59' });
    const phone = await employeePhone(browser, { realPoll: true }), { page, g } = phone; // real timing (the suite speeds the schedule check up)
    await employeeLogin(phone, FIX.accounts.employeeC, '#btn-checkin');
    await expect(page.locator('#tw-out-status')).toContainText('يبدأ بعد', { timeout: 20000 });
    await page.evaluate(() => { window.__noReload = true; }); await page.waitForTimeout(2500); g.resetCalls();
    await waitUntil(page, b * 60000 + 1500);
    await expect(page.locator('#tw-out-status')).toContainText('مفتوح', { timeout: 5000 });
    expect(await page.evaluate(() => window.__noReload === true), 'no reload').toBe(true);
    expect(g.calls.map(c => c.name), 'no server call at the boundary').toEqual([]);
    await g.verify(page, 'boundary'); await g.context.close();
  });
  test('return from background after the time: the correct state at once, no reload', async ({ browser }) => {
    test.setTimeout(180000);
    const b = nextBoundary(); test.skip(((b % 1440) + 1440) % 1440 > 1430, 'too close to midnight UTC');
    await scheduleC(browser, { from: hhmm(b - 30), to: hhmm(b) }, { from: hhmm(b), to: '23:59' });
    const phone = await employeePhone(browser, { realPoll: true }), { page, g } = phone; // real timing (the suite speeds the schedule check up)
    await employeeLogin(phone, FIX.accounts.employeeC, '#btn-checkin');
    await expect(page.locator('#tw-in-status')).toContainText('مفتوح', { timeout: 20000 });
    await page.evaluate(() => { window.__noReload = true; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await waitUntil(page, b * 60000 + 2000);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    await expect(page.locator('#tw-in-status')).toContainText('يبدأ بعد', { timeout: 3000 });
    await expect(page.locator('#btn-checkin')).toBeDisabled();
    expect(await page.evaluate(() => window.__noReload === true), 'no reload').toBe(true);
    await g.verify(page, 'background'); await g.context.close();
  });
  test('opened inside the zone, walks 600 m out, presses the fingerprint: the server refuses, nothing is recorded', async ({ browser }) => {
    test.setTimeout(180000);
    const { branch } = FIX, phone = await employeePhone(browser), { page, g } = phone;
    await employeeLogin(phone, FIX.accounts.employeeF); await expect(page.locator('#act-emp-name')).toHaveText('e2e موظف الخروج');
    await page.click('#act-bio-btn'); await expect(page.locator('#win-msg')).toContainText('بانتظار اعتماد المدير', { timeout: 30000 });
    const m = await managerSession(browser); await approveDevice(m, 'e2e موظف الخروج'); await m.g.verify(m.page, 'approve F'); await m.g.context.close();
    await expect(page.locator('#btn-checkin')).toBeEnabled({ timeout: 20000 });
    await g.context.setGeolocation({ latitude: branch.lat + (300 + 600) / 111195, longitude: branch.lng, accuracy: 15 }); // the screen still shows the old position
    await page.click('#btn-checkin');
    await expect(page.locator('#toast-container')).toContainText('خارج نطاق الموقع', { timeout: 30000 });
    await page.waitForTimeout(2000); await expect(page.locator('#stat-in')).toHaveText('—');
    g.expectRefusal('recordAttendance', 400); // the refusal we provoked; any OTHER problem still fails
    await g.verify(page, 'walked out'); await g.context.close();
  });
});

// ---------------- v6.16 (owner decision, 1 Dec 2026): the restored "missing check-in" excuse, REAL time ----------------
test.describe('restored missing check-in excuse (local emulators)', () => {
  test.skip(MODE !== 'emulator', 'runs against the local emulators');
  test('check-in closed: excuse -> approved = check-out opens, present with notice + hours; rejected = stays closed, absent and deducted', async ({ browser }) => {
    test.setTimeout(300000);
    const now = Math.floor(Date.now() / 60000), dayMin = ((now % 1440) + 1440) % 1440;
    test.skip(dayMin < 70 || dayMin > 1430, 'too close to midnight UTC');
    const ci = { from: hhmm(now - 60), to: hhmm(now - 1) }, co = { from: hhmm(now - 1), to: '23:59' }; // check-in closed 1 min ago, check-out open
    const m = await managerSession(browser);
    await m.page.evaluate(({ ci, co }) => Promise.all(['e2e-emp9', 'e2e-emp10'].map(e => DB.ref(`companies/${COMPANY_ID}/employees/${e}/schedule`).set({ checkIn: ci, checkOut: co }))), { ci, co });
    // G: registers his fingerprint (main flow), the manager approves the device; H already has one.
    const g = await employeePhone(browser), h = await employeePhone(browser);
    await employeeLogin(g, FIX.accounts.employeeG); await g.page.click('#act-bio-btn'); await expect(g.page.locator('#win-msg')).toContainText('بانتظار اعتماد المدير', { timeout: 30000 });
    await approveDevice(m, 'e2e موظف العذر المقبول');
    await employeeLogin(h, FIX.accounts.employeeH, '#btn-checkin');
    for (const [p, label] of [[g, 'G'], [h, 'H']]) {
      await expect(p.page.locator('#btn-checkin')).toBeDisabled({ timeout: 20000 }); await expect(p.page.locator('#btn-checkout')).toBeDisabled(); // fingerprint closed, no check-in
      await show(p.page, 'showTab', 'excuse');
      await expect(p.page.locator('#et0')).toBeChecked({ timeout: 15000 });
      await p.page.fill('#excuse-reason', `e2e تأخير ${label}`); await p.page.getByRole('button', { name: /إرسال العذر للمدير/ }).click();
      await expect(p.page.locator('#toast-container')).toContainText(/أُرسل|تم/, { timeout: 15000 });
    }
    // The manager approves G and rejects H (the real buttons).
    await show(m.page, 'showPage', 'excuses');
    for (const [name, button] of [['e2e موظف العذر المقبول', 'قبول'], ['e2e موظف العذر المرفوض', 'رفض']]) {
      const card = m.page.locator('#excuses-list > *', { hasText: name }).filter({ hasText: 'لم يسجل حضورًا' }).first();
      await expect(card).toBeVisible({ timeout: 15000 }); await card.getByRole('button', { name: button, exact: true }).click();
      await expect(m.page.locator('#excuses-list > *', { hasText: name }).first()).toContainText(button === 'قبول' ? 'مقبول' : 'مرفوض', { timeout: 15000 });
    }
    // G: the open app notices on return to the foreground -> check-out opens -> recorded. H: stays closed.
    for (const p of [g, h]) await p.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await show(g.page, 'showTab', 'home'); await expect(g.page.locator('#btn-checkout')).toBeEnabled({ timeout: 30000 });
    await g.page.click('#btn-checkout'); await expect(g.page.locator('#stat-out')).not.toHaveText('—', { timeout: 30000 });
    await show(h.page, 'showTab', 'home'); await h.page.waitForTimeout(3000); await expect(h.page.locator('#btn-checkout')).toBeDisabled();
    // Payroll this month: G = notice + hours, no deduction for that day; H = absent and deducted.
    await show(m.page, 'showPage', 'payroll');
    await m.page.evaluate(() => calculatePayroll()); await expect(m.page.locator('#pr-tbody')).toContainText('e2e موظف العذر المقبول', { timeout: 30000 });
    const gRow = m.page.locator('#pr-tbody tr', { hasText: 'e2e موظف العذر المقبول' }), hRow = m.page.locator('#pr-tbody tr', { hasText: 'e2e موظف العذر المرفوض' });
    await expect(gRow).toContainText('⚠️ حضور بعذر: 1');
    const hCells = await hRow.locator('td').allInnerTexts(); expect(Number(hCells[3]), 'H absent days').toBeGreaterThanOrEqual(1); expect(Number(String(hCells[5]).replace(/[^0-9]/g, '')), 'H deducted').toBeGreaterThan(0);
    await gRow.click(); await expect(m.page.locator('#daily-details-body')).toContainText(/حضر بعذر — [0-9.]+ ساعة \(من وقت العذر\)/, { timeout: 10000 });
    await shot(m.page, 'excuse-restored-payroll');
    await g.g.verify(g.page, 'excuse G'); await h.g.verify(h.page, 'excuse H'); await m.g.verify(m.page, 'excuse manager');
    await g.g.context.close(); await h.g.context.close(); await m.g.context.close();
  });
});

