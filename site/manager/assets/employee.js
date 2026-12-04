'use strict';
// v5.11: every employee page read/write goes through the employeeList server call (no realtime connection needed).
function employeeRoute(path, op, { query, value }) {
  const base = `companies/${COMPANY_ID}`, eid = ACTIVATION_UID, call = data => ({ name: 'employeeList', data });
  if (op === 'read') {
    if (path === `${base}/info/status`) return call({ kind: 'status' });
    if (path === `${base}/employees/${eid}/status`) return call({ kind: 'selfStatus' });
    if (path === `${base}/today/${eid}`) return call({ kind: 'today' });
    if (path === `${base}/todayPartialLeave/${eid}`) return call({ kind: 'partialLeave' });
    const day = path.match(new RegExp(`^${base}/partialLeaveRecords/${eid}/(\\d{4}-\\d{2}-\\d{2})$`)); if (day) return call({ kind: 'partialRecords', date: day[1] });
    const own = path.match(new RegExp(`^${base}/(missions|leaves|excuses|records)$`));
    if (own && query.orderByChild === 'empId' && query.equalTo === eid) return call({ kind: own[1] === 'records' ? 'history' : own[1] });
    if (path === `${base}/notifications/${eid}`) return call({ kind: 'notifications' });
  }
  if (op === 'update' && path === `${base}/notifications/${eid}`) return call({ kind: 'notificationsUpdate', updates: value });
  return null;
}
async function secureEmployeeOpen(profile) {
  COMPANY_ID = profile.companyId; ACTIVATION_UID = profile.employeeId; DB = Basma.serverDb(() => Basma.db(), employeeRoute, { pollMs: 0 }); // v5.16: no 2-min listener polling (found by the CI cost budget: 41 idle calls / 30 min); focus, wake, writes and the 3-min version check refresh
  // The session already fetched employeeHome while opening (one call); reuse it instead of a second call.
  const home=Basma.takeHome?.('employeeHome')||await Basma.call('employeeHome');
  // Start the check-in functions' instances now, while the employee reads the screen (saves ~2 s per cold start).
  // v6.17.1 (owner, 4 Dec 2026, cost): ONLY when the server says it was cold (quiet time); busy hours = no extra calls.
  if(home.serverCold===true)Basma.warm?.(home.employee?.status==='approved'&&home.employee?.credId?['beginWebAuthn','finishWebAuthn','recordAttendance']:['beginWebAuthn','finishWebAuthn']);
  const employee=home.employee;
  try{localStorage.setItem('basma_emp_view',JSON.stringify({company:home.info?.nameAr||'',logo:home.info?.logo||'',name:employee?.name||'',branch:home.warehouse?.name||employee?.warehouseName||''}));}catch{} // v6.4: shown at once on the next open (removed on logout)
  if(!employee||!['approved','pending_activation'].includes(employee.status))throw new Error('حساب الموظف غير مفعّل');
  secureAttendanceWindows.seed(home);
  DB.prime('employeeList', { kind: 'today' }, { value: home.today || null });
  DB.prime('employeeList', { kind: 'status' }, { value: home.info?.status ?? null }); // the today listener starts from the home payload (no extra call)
  CRED_ID=employee.credId||null;
  Basma.controls();
  if (employee.status === 'approved' && employee.credId) { const t = Basma.clock?.(); await setupMainScreen(); if (t !== undefined) Basma.trace?.('عرض شاشة الموظف', t, true); }
  else {
    for (const [id, value] of [['act-emp-name', employee.name], ['act-emp-id', employee.empId], ['act-emp-role', employee.role], ['act-emp-wh', employee.warehouseName]]) document.getElementById(id).textContent = value || '';
    showScreen('s-activate');
  }
  // Exactly one company-status listener, even when this function runs again after activation.
  if (employeeStatusListener) { try { employeeStatusListener.ref.off('value', employeeStatusListener.handler); } catch {} }
  const statusRef = DB.ref(`companies/${COMPANY_ID}/info/status`);
  const statusHandler = statusRef.on('value', snap => { if (snap.val() !== 'active') Basma.logout(); }, () => Basma.logout());
  employeeStatusListener = { ref: statusRef, handler: statusHandler };
}
let employeeStatusListener = null;
initFirebase = async function() {
  // v6.4 (owner, 26 Nov 2026): draw at once what this phone already knows (company, name, branch) instead of a blank
  // "connecting" screen; the server answer replaces it. The buttons stay off until the server confirms.
  try { const v = JSON.parse(localStorage.getItem('basma_emp_view') || 'null'); if (v) {
    const set = (id, text) => { const el = document.getElementById(id); if (el && text) el.textContent = text; };
    set('splash-company-name', v.company); set('splash-logo', v.logo); set('splash-status', `${v.name ? 'مرحبًا ' + v.name + ' — ' : ''}${v.branch ? v.branch + ' — ' : ''}جاري التحقق…`);
  } } catch {}
  try { const profile = await Basma.session('employee'); if (profile) await secureEmployeeOpen(profile); else showScreen('s-dirlogin'); }
  catch (error) { if (Basma.signedIn) { Basma.reopenError(error); return; } showScreen('s-dirlogin'); Basma.banner(window.BasmaErrors?.message(error) ?? error.message); }
};
directoryEmployeeLogin = async function() {
  const button = document.getElementById('dl-emp-submit'); button.disabled = true;
  try { await secureEmployeeOpen(await Basma.login(document.getElementById('dl-emp-username').value, document.getElementById('dl-emp-password').value, 'employee')); document.getElementById('dl-emp-password').value = ''; }
  catch (error) { const node = document.getElementById('dl-emp-error'); node.textContent = error?.code === 'basma/timeout' ? error.message : 'تعذر الدخول. تحقق من بيانات الحساب وحالة الشركة.'; node.style.display = 'block'; }
  finally { button.disabled = false; }
};
// Fingerprint activation: one request at a time, button locked while it runs, plain-Arabic result.
// Basma.biometric itself retries begin/finish on 'aborted' (server lock) up to 3 times, 2 s apart.
let activationRunning = false;
function setActivationBusy(busy) {
  const button = document.getElementById('act-bio-btn'); if (!button) return;
  button.style.pointerEvents = busy ? 'none' : '';
  button.style.opacity = busy ? '0.6' : '';
  button.setAttribute?.('aria-disabled', busy ? 'true' : 'false');
}
activateBio = async function() {
  if (activationRunning) return;
  activationRunning = true; setActivationBusy(true);
  const node = document.getElementById('act-bio-status'); node.textContent = 'جارٍ التحقق...';
  try {
    const result = await Basma.biometric('register');
    CRED_ID = result.credentialId; node.textContent = 'تم تسجيل البصمة ✅';
    await secureEmployeeOpen(Basma.profile);
  } catch (error) {
    if (window.BasmaErrors) window.BasmaErrors.render(node, error, 'تعذر تسجيل البصمة. حاول مرة أخرى.');
    else node.textContent = 'تعذر تسجيل البصمة. حاول مرة أخرى.';
  } finally { activationRunning = false; setActivationBusy(false); }
};
verifyBio = async () => Basma.biometric('authenticate', 'login');
async function secureRecord(type, missionKey) {
  showLoading('جاري التحقق والتسجيل...');
  // v6.15: data older than 10 minutes -> one safe refresh first (the server still decides; this keeps the screen right).
  try { if ((secureAttendanceWindows.ageMs?.() ?? 0) > 600000) await secureAttendanceWindows.refresh(); } catch {}
  // The answer carries the new day summary: show it at once (the projection trigger writes the same values shortly after).
  try { const result = await Basma.attendance(type, GPS_DATA, missionKey); if ((type === 'in' || type === 'out') && result?.date) setTimeout(() => window.basmaCheckinAddress?.(type, result.date, { ...GPS_DATA }), 0); /* v6.8: after the check-in is saved, never blocking it */ if (result?.today) { secureAttendanceWindows.updateToday(Basma.snapshotOf(result.today)); DB?.prime?.('employeeList', { kind: 'today' }, { value: result.today }); } showToast('تم التسجيل بتوقيت الخادم', 'success'); await loadTodayStats(); if (missionKey) { loadMissionsPage(); checkActiveMissions(); } }
  catch (error) { if(error.details?.reason==='attendance-window'){let synced=false;try{await secureAttendanceWindows.sync();synced=true;}catch{}showToast(synced?'التسجيل خارج النافذة حسب وقت الخادم. أُعيدت مزامنة الوقت؛ حاول داخل النافذة المعروضة.':'التسجيل خارج النافذة حسب الخادم؛ تعذرت إعادة المزامنة. تحقق من الاتصال وحاول مجددًا.','error');}else showToast((typeof refusedText === 'function' && refusedText(error)) || (window.BasmaErrors?.message(error, 'تعذر التحقق') ?? error.message), 'error'); if (error?.code && !/unavailable|deadline|network|timeout/i.test(String(error.code))) secureAttendanceWindows.refresh?.(); /* v6.15: refused -> show the current state (disabled, transferred, holiday...) */ }
  finally { secureAttendanceWindows.evaluate();hideLoading(); }
}
recBio = type => secureRecord(type);
startMission = id => secureRecord('mission_start', id);
endMission = id => secureRecord('mission_end', id);
recPartialLeave = type => secureRecord(type);
doLogout = () => Basma.logout();
const accountRegistrationDisabled = () => showToast('إنشاء الحساب واستبدال البصمة يتمان بواسطة مدير الشركة.', 'error');
registerBio = submitRegistration = recoverBio = doReBioReg = searchByEmpId = handleActivation = accountRegistrationDisabled;
restoreSession = () => secureEmployeeOpen(Basma.profile);
loadWarehouses = () => showScreen('s-dirlogin');
submitLeave = async function() {
  const get = id => document.getElementById(id)?.value;
  try { await Basma.call('submitRequest', { kind: 'leave', date: get('leave-date'), reason: get('leave-reason'), leaveType: get('leave-type'), fromTime: get('leave-from-time'), toTime: get('leave-to-time') }); showToast('تم إرسال الطلب', 'success'); loadLeavePage(); }
  catch (error) { showToast(window.BasmaErrors?.message(error) ?? error.message, 'error'); }
};
submitExcuse = async function() {
  try { await Basma.call('submitRequest', { kind: 'excuse', reason: document.getElementById('excuse-reason').value, type: document.querySelector('input[name="excuse-type"]:checked')?.value }); showToast('تم إرسال الطلب', 'success'); loadExcusePage(); }
  catch (error) { showToast(window.BasmaErrors?.message(error) ?? error.message, 'error'); }
};
window.onload = () => initFirebase();
