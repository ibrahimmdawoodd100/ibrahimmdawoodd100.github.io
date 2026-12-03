'use strict';
async function secureSellerOpen(profile) {
  DB = guardDb(Basma.serverDb(() => Basma.db(), sellerRoute));
  for (const id of ['setup-screen', 'pin-screen']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
  Basma.controls(); initEmojiGrid();
  document.getElementById('trans-date').value = new Date().toISOString().slice(0, 10);
  await loadDashboard();
}
async function secureSellerLogin() {
  try { await secureSellerOpen(await Basma.login(document.getElementById('seller-email').value, document.getElementById('seller-password').value, 'seller')); document.getElementById('seller-password').value = ''; }
  catch (error) { document.getElementById('seller-error').textContent = 'تعذر الدخول. تحقق من الحساب وصلاحيات المورّد.'; }
}
window.onload = async () => {
  document.getElementById('pin-screen').style.display = 'none';
  const panel = document.getElementById('setup-screen');
  panel.innerHTML = '<div style="max-width:420px;padding:30px;direction:rtl"><h2>دخول المورّد</h2><input id="seller-email" type="email" placeholder="البريد الإلكتروني" autocomplete="username"><input id="seller-password" type="password" placeholder="كلمة المرور" autocomplete="current-password"><button id="seller-login">دخول</button><p id="seller-error"></p></div>';
  document.getElementById('seller-login').addEventListener('click', secureSellerLogin);
  try { const profile = await Basma.session('seller'); if (profile) await secureSellerOpen(profile); else panel.style.display = 'flex'; }
  catch (error) { if (Basma.signedIn) { Basma.reopenError(error); return; } panel.style.display = 'flex'; Basma.banner(window.BasmaErrors?.message(error) ?? error.message); }
};
lockSeller = resetSellerFirebase = () => Basma.logout();
changeSellerPin = () => Basma.changePassword ? Basma.changePassword() : showToast('استخدم زر تغيير كلمة المرور أسفل الصفحة', 'info');
createCompany = async function() {
  const get = id => document.getElementById(id)?.value;
  showLoading('جاري إنشاء الشركة...');
  let result;
  try {
    result = await callWithTimeout('createCompany', { nameAr: get('nc-name-ar'), nameEn: get('nc-name-en'), logo: get('nc-logo') || selectedEmoji, industry: get('nc-industry'), timeZone: get('nc-timezone'), plan: get('nc-plan'), maxEmployees: Number(get('nc-max-employees')), expiresAt: new Date(get('nc-expiry')).getTime(), warehouses: defaultWHs, settings: { checkIn: { from: get('nc-ci-from'), to: get('nc-ci-to') }, checkOut: { from: get('nc-co-from'), to: get('nc-co-to') } } }, 60000);
    lastCreatedCID = result.companyId; lastCreatedData = { nameAr: get('nc-name-ar') };
  } catch (error) { diagNote('createCompany', error); showToast(friendlyError(error), 'error'); return; }
  finally { hideLoading(); }
  showCardLogin(result.username, result.password);
  const card = document.getElementById('nc-success'); if (card) card.style.display = 'block';
  showToast('تم إنشاء الشركة. بيانات الدخول تظهر مرة واحدة فقط.', 'success');
  await sellerShowCredentials('بيانات دخول مدير الشركة الجديدة', result.username, result.password);
  clearCardLogin();
};
async function secureCompanyStatus(cid, status) {
  showLoading(status === 'suspended' ? 'جاري تعليق الشركة...' : 'جاري تفعيل الشركة...');
  try {
    await callWithTimeout('companyStatus', { companyId: cid, status });
    showToast(status === 'suspended' ? 'عُلّقت الشركة' : 'فُعّلت الشركة', 'success');
    await loadAllCompanies(); filterCompanies();
  } catch (error) { diagNote('companyStatus', error); showToast(friendlyError(error), 'error'); }
  finally { hideLoading(); }
}
suspendCompany = cid => secureCompanyStatus(cid, 'suspended');
activateCompany = cid => secureCompanyStatus(cid, 'active');
// Reset manager: plain-Arabic confirm, one request at a time (buttons locked), new login shown once in the box.
const resetInFlight = new Set();
function setResetButtonsDisabled(disabled) {
  const buttons = document.querySelectorAll?.('[data-basma-click^="resetManagerCredentials"],[data-basma-click^="doResetManagerCredentials"]') || [];
  for (const b of buttons) b.disabled = disabled;
}
resetManagerCredentials = doResetManagerCredentials = async function(cid) {
  if (resetInFlight.has(cid)) return;
  const ok = await sellerConfirm('إعادة تعيين كلمة مرور المدير', 'سيتم إنشاء كلمة مرور جديدة للمدير وتسجيل خروجه من أجهزته القديمة. لن تُحذف أي بيانات.', 'إعادة التعيين');
  if (!ok || resetInFlight.has(cid)) return;
  resetInFlight.add(cid); setResetButtonsDisabled(true);
  showLoading('جاري إعادة التعيين...');
  let result;
  try { result = await callWithTimeout('resetManager', { companyId: cid }); }
  catch (error) { diagNote('resetManager', error); showToast(friendlyError(error), 'error'); return; }
  finally { hideLoading(); resetInFlight.delete(cid); setResetButtonsDisabled(false); }
  await sellerShowCredentials('بيانات دخول المدير الجديدة', result.username, result.password);
};
confirmDeleteCompany = async cid => { if (await sellerConfirm('تعليق الشركة', 'ستُعلَّق الشركة مع الاحتفاظ بجميع سجلاتها. هل تريد المتابعة؟', 'تعليق')) return suspendCompany(cid); };
resetAdminPin = changeSellerPin;
window.countCompanyEmployees = async function() { for (const company of Object.values(allCompanies)) company.empCount = Object.keys(company.employees || {}).length; };
refreshLiveEmployeeCounts = async () => {};
loadAllCompanies = async function() {
  const next = {}; let cursor;
  do { const page = await callWithTimeout('listCompanies', cursor ? { cursor } : {}); Object.assign(next, page.companies); cursor = page.cursor; } while (cursor);
  allCompanies = next;
};
async function secureEditPlan(cid) {
  const info = allCompanies[cid]?.info || {};
  const answer = await sellerForm('تعديل الخطة والصلاحية', [
    { id: 'maxEmployees', label: 'الحد الأقصى للموظفين', value: String(info.maxEmployees ?? ''), numeric: true },
    { id: 'expiry', label: 'تاريخ الصلاحية', type: 'date', value: Number.isFinite(info.expiresAt) ? new Date(info.expiresAt).toISOString().slice(0, 10) : '' },
    { id: 'plan', label: 'اسم الخطة', value: info.plan || 'manual' }
  ]);
  if (!answer) return;
  const maxEmployees = Number(answer.maxEmployees), expiresAt = new Date(answer.expiry).getTime();
  if (!Number.isInteger(maxEmployees) || maxEmployees < 1) { showToast('اكتب حدًا صحيحًا للموظفين', 'error'); return; }
  if (!Number.isFinite(expiresAt)) { showToast('اختر تاريخ صلاحية صحيحًا', 'error'); return; }
  showLoading('جاري حفظ الخطة...');
  try { const saved = await callWithTimeout('updatePlan', { companyId: cid, maxEmployees, expiresAt, plan: answer.plan || 'manual' }); showToast(saved?.overLimit ? limitWarning(saved.used, saved.maxEmployees) : 'حُفظت الخطة', saved?.overLimit ? 'info' : 'success'); await loadAllCompanies(); hideLoading(); await openPanel(cid); }
  catch (error) { diagNote('updatePlan', error); showToast(friendlyError(error), 'error'); }
  finally { hideLoading(); }
}
const secureSellerPanel=openPanel;
openPanel=async function(cid){
  await secureSellerPanel(cid);
  fillManagerUsername(cid);
  fillEmployeeLimit(cid);
  const button=document.createElement('button');button.className='action-btn-full';button.textContent='تجديد الاشتراك';
  button.addEventListener('click',async()=>{
    const answer=await sellerForm('تجديد الاشتراك',[{id:'days',label:'عدد أيام التجديد (1 إلى 3660)',value:'30',numeric:true}]);if(!answer)return;
    const days=Number(answer.days),operationKey=`basma_shared_renew_${cid}`;
    if(!Number.isInteger(days)||days<1||days>3660){showToast('اكتب عدد أيام صحيحًا بين 1 و3660','error');return;}
    let prior;try{prior=JSON.parse(sessionStorage.getItem(operationKey)||'null');}catch{}
    const requestId=prior?.days===days&&prior.requestId?prior.requestId:newRequestId();
    try{sessionStorage.setItem(operationKey,JSON.stringify({days,requestId}));}catch{}
    button.disabled=true;showLoading('جاري تجديد الاشتراك...');
    const renew=async()=>callWithTimeout('renewSubscription',{companyId:cid,days,requestId});
    try{let result;try{result=await renew();}catch(error){if(!['functions/unavailable','functions/deadline-exceeded'].includes(error.code))throw error;result=await renew();}
      try{sessionStorage.removeItem(operationKey);}catch{}
      const company=allCompanies[cid];
      if(company){company.expiresAt=result.expiresAt;if(company.info)company.info.expiresAt=result.expiresAt;if(company.info?.status!=='suspended')company.status='active';}
      hideLoading();
      showToast(`جُدد الاشتراك إلى ${new Date(result.expiresAt).toLocaleDateString('ar')}`,'success');await openPanel(cid);
    }catch(error){diagNote('renewSubscription',error);showToast(friendlyError(error),'error');}finally{hideLoading();button.disabled=false;}
  });document.getElementById('panel-content').appendChild(button);
};
// ==================== v5.2.1 seller reliability helpers ====================
// Every server call and every direct read has a time limit, so a blocked network,
// App Check or browser can never leave the page waiting silently.
window.BASMA_SELLER_BUILD = 'v5.2.1-seller-r3';
function sellerTimeoutMs() { return Number(window.BASMA_SELLER_TIMEOUT_MS) || 25000; }
function sellerDbTimeoutMs() { return Number(window.BASMA_SELLER_DB_TIMEOUT_MS) || 20000; }
// v5.11: revenue and notifications through the sellerData server call (no realtime connection needed).
function sellerRoute(path, op, { value }) {
  const call = data => ({ name: 'sellerData', data });
  if (op === 'read' && (path === 'seller/transactions' || path === 'seller/notifications')) return call({ kind: path.split('/')[1] });
  if (op === 'push' && path === 'seller/transactions') return call({ kind: 'addTransaction', transaction: value });
  if (op === 'update' && path === 'seller/notifications') return call({ kind: 'notificationsUpdate', updates: value });
  return null;
}
function withTimeout(promise, ms, label) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'basma/timeout', label, seconds: Math.round(ms / 1000) })), ms); });
  return Promise.race([Promise.resolve(promise), limit]).finally(() => clearTimeout(timer));
}
function callWithTimeout(name, data = {}, ms = sellerTimeoutMs()) { return withTimeout(Basma.call(name, data), ms, name); }
function guardDb(db) {
  return { ref: location => {
    const ref = db.ref(location);
    return {
      once: (...args) => withTimeout(ref.once(...args), sellerDbTimeoutMs(), 'db:' + location),
      push: value => withTimeout(ref.push(value), sellerDbTimeoutMs(), 'db:' + location),
      update: value => withTimeout(ref.update(value), sellerDbTimeoutMs(), 'db:' + location)
    };
  } };
}
function newRequestId() {
  try { if (crypto?.randomUUID) return crypto.randomUUID(); } catch {}
  return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}
function friendlyError(error) {
  if (error?.code === 'basma/timeout') return `لم يرد الخادم خلال ${error.seconds} ثانية. تحقق من الاتصال، أو افتح صفحة التشخيص: /manager/diagnostics.html`;
  return window.BasmaErrors?.message(error, 'تعذر تنفيذ العملية') ?? (error?.message || 'تعذر تنفيذ العملية');
}
// A small local log for /manager/diagnostics.html: operation name, error code and time only. Never data or credentials.
function diagNote(operation, error) {
  try {
    const key = 'basma_diag_events', list = JSON.parse(localStorage.getItem(key) || '[]');
    list.push({ at: new Date().toISOString(), page: 'seller', operation, code: String(error?.code || 'error'), message: String(error?.code === 'basma/timeout' ? 'timeout' : (error?.message || '')).slice(0, 160) });
    localStorage.setItem(key, JSON.stringify(list.slice(-30)));
  } catch {}
}
function setText(id, value) { const el = document.getElementById(id); if (el) el.textContent = String(value); }

// ==================== DASHBOARD (server list first, slow extras later) ====================
loadDashboard = async function() {
  showLoading('جاري التحميل...');
  try { await loadAllCompanies(); }
  catch (error) { hideLoading(); diagNote('dashboard', error); showToast(friendlyError(error), 'error'); return; }
  const companies = Object.values(allCompanies);
  setText('ds-active', companies.filter(c => c.status === 'active').length);
  setText('ds-expired', companies.filter(c => c.status === 'expired').length);
  setText('ds-emps', companies.reduce((sum, c) => sum + (Number(c.empCount) || 0), 0));
  renderDashAlerts(companies);
  renderDashMini(companies);
  hideLoading();
  setText('ds-mrr', '…');
  try {
    const snap = await DB.ref('seller/transactions').once('value');
    const now = new Date(), startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let mrr = 0;
    snap.forEach(c => { const t = c.val() || {}; if ((t.date || 0) >= startOfMonth || new Date(t.dateStr || '').getTime() >= startOfMonth) mrr += Number(t.amount) || 0; });
    setText('ds-mrr', '$' + mrr);
  } catch (error) { setText('ds-mrr', '—'); diagNote('revenue', error); }
};
if (typeof pageLoaders === 'object' && pageLoaders) pageLoaders.dash = () => loadDashboard();
function sellerCompanyName(c) { return c?.info?.nameAr || 'شركة'; }
function renderDashAlerts(companies) {
  const box = document.getElementById('dash-alerts'); if (!box) return;
  box.replaceChildren();
  const add = (kind, icon, title, sub) => {
    const card = document.createElement('div'); card.className = 'alert-card ' + kind;
    const i = document.createElement('div'); i.className = 'alert-icon'; i.textContent = icon;
    const body = document.createElement('div'); body.className = 'alert-body';
    const t = document.createElement('div'); t.className = 'alert-title'; t.textContent = title;
    const s = document.createElement('div'); s.className = 'alert-sub'; s.textContent = sub;
    body.append(t, s); card.append(i, body); box.appendChild(card);
  };
  const soon = Date.now() + 7 * 86400000;
  for (const c of companies) {
    const expiry = Number(c.expiresAt) || 0;
    if (c.status === 'active' && expiry && expiry < soon) add('expiry', '⏰', `${sellerCompanyName(c)} — اشتراك ينتهي خلال ${Math.ceil((expiry - Date.now()) / 86400000)} يوم`, new Date(expiry).toLocaleDateString('ar-SA'));
    if (c.status === 'expired') add('expiry', '⌛', `${sellerCompanyName(c)} — انتهى الاشتراك`, 'افتح الشركة واضغط «تجديد الاشتراك» أسفل اللوحة');
    if (c.status === 'suspended') add('suspended', '⛔', `${sellerCompanyName(c)} — معلّقة`, 'بحاجة لمراجعة');
  }
  if (!box.children.length) { const ok = document.createElement('div'); ok.style.cssText = 'color:var(--green);font-size:14px;padding:10px'; ok.textContent = '✅ لا توجد تنبيهات'; box.appendChild(ok); }
}
function renderDashMini(companies) {
  const mini = document.getElementById('dash-companies-mini'); if (!mini) return;
  mini.replaceChildren();
  for (const c of companies.slice(0, 8)) {
    const row = document.createElement('div');
    row.style.cssText = 'background:var(--surface);border-radius:12px;padding:12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;border:1px solid var(--border)';
    const left = document.createElement('div'); left.style.cssText = 'display:flex;align-items:center;gap:10px';
    const logo = document.createElement('span'); logo.style.fontSize = '24px'; logo.textContent = c.info?.logo || '🏢';
    const text = document.createElement('div');
    const name = document.createElement('div'); name.style.cssText = 'font-size:14px;font-weight:700'; name.textContent = sellerCompanyName(c);
    const plan = document.createElement('div'); plan.style.cssText = 'font-size:11px;color:var(--text2)'; plan.textContent = `${c.info?.plan || 'manual'} | ${Number.isInteger(c.info?.maxEmployees) ? `حد ${c.info.maxEmployees} موظف` : 'حد الموظفين: غير محدد'}`;
    text.append(name, plan); left.append(logo, text);
    const right = document.createElement('div'); right.style.cssText = 'display:flex;gap:8px;align-items:center';
    const count = document.createElement('span'); count.style.cssText = 'font-size:12px;color:var(--gold)'; count.textContent = `${Number(c.empCount) || 0} موظف`;
    const badge = document.createElement('span');
    badge.className = 'badge ' + (c.status === 'active' ? 'badge-green' : c.status === 'suspended' ? 'badge-red' : 'badge-gray');
    badge.textContent = c.status === 'active' ? 'نشطة' : c.status === 'suspended' ? 'معلّقة' : 'منتهية';
    right.append(count, badge); row.append(left, right); mini.appendChild(row);
  }
}

// ==================== IN-PAGE BOXES (shared: /manager/assets/dialogs.js) ====================
function sellerForm(title, fields) { return BasmaDialogs.form(title, fields); }
function sellerConfirm(title, message, okLabel = 'متابعة') { return BasmaDialogs.confirm(title, message, okLabel); }
function sellerShowCredentials(title, username, password) { return BasmaDialogs.credentials(title, { username, password }); }

// New-company success card: the manager's login is shown once, only inside the in-page box.
// The card on the page and the WhatsApp message never contain the username or password.
// New-company card: the real username and a masked password stay visible (and copyable) until «تم، حفظتها».
// The values live only in this variable in memory, never in storage, the console or a URL.
let cardLogin = null;
function showCardLogin(username, password) {
  cardLogin = { username: String(username ?? ''), password: String(password ?? '') };
  setText('nc-admin-username', cardLogin.username);
  setText('nc-admin-password', '••••••••');
}
function clearCardLogin() { cardLogin = null; setText('nc-admin-username', '—'); setText('nc-admin-password', '—'); }
const legacyCopyLink = copyLink;
copyLink = function(elementId) {
  if (elementId === 'nc-admin-username' || elementId === 'nc-admin-password') {
    if (!cardLogin) { showToast('أُغلقت بيانات الدخول بعد حفظها. استخدم «إعادة تعيين» من صفحة الشركة للحصول على كلمة مرور جديدة.', 'info'); return; }
    return BasmaDialogs.copy(elementId === 'nc-admin-username' ? cardLogin.username : cardLogin.password);
  }
  return legacyCopyLink(elementId);
};
shareWhatsapp = function() {
  const name = lastCreatedData?.nameAr || 'الشركة';
  const msg = `🎉 مرحباً!\n\nتم تفعيل نظام الحضور الذكي لشركة *${name}*\n\n📲 حمّل تطبيق "المدير" من متجر التطبيقات.\n🔐 سأرسل لك اسم المستخدم والرقم السري بشكل منفصل وآمن.`;
  window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank');
};

// v6.17.0 (owner, 3 Dec 2026): employee limit per company. The SERVER enforces it (add and re-enable); the seller sees
// used/limit, "غير محدد" for old companies without a limit (= unlimited), and one button to raise or lower it.
function limitWarning(used, max) { return `⚠️ عدد الموظفين الحاليين (${used}) أكبر من الحد الجديد (${max}). لن يُحذف أو يُعطَّل أحد، لكن لن يستطيع المدير إضافة موظفين حتى ينزل العدد تحت الحد أو ترفع الحد.`; }
function fillEmployeeLimit(cid) {
  const panel = document.getElementById('panel-content'), company = allCompanies[cid]; if (!panel?.querySelectorAll || !company) return;
  const used = Number(company.empCount) || 0, max = Number.isInteger(company.info?.maxEmployees) ? company.info.maxEmployees : null;
  for (const row of panel.querySelectorAll('.info-row')) {
    const label = row.querySelector?.('.info-label'), value = row.querySelector?.('.info-value');
    if (!label || !value || label.textContent.trim() !== 'الموظفون') continue;
    value.textContent = max === null ? `${used} / غير محدد (بدون حد)` : `${used} / ${max}`;
    const box = document.createElement('div'); box.style.cssText = 'margin:6px 0 10px';
    if (max !== null && used > max) { const warn = document.createElement('div'); warn.style.cssText = 'font-size:12px;color:var(--orange,#f59e0b);margin-bottom:6px'; warn.textContent = limitWarning(used, max); box.appendChild(warn); }
    if (max === null) { const note = document.createElement('div'); note.style.cssText = 'font-size:12px;color:var(--text2);margin-bottom:6px'; note.textContent = 'لم تحدد حدًا لهذه الشركة بعد؛ يمكن للمدير إضافة أي عدد حتى تحدده.'; box.appendChild(note); }
    const button = document.createElement('button'); button.className = 'action-btn-sm btn-gold'; button.textContent = '👥 تغيير حد الموظفين';
    button.addEventListener('click', () => changeEmployeeLimit(cid, button));
    box.appendChild(button); row.after(box);
    return;
  }
}
async function changeEmployeeLimit(cid, button) {
  const company = allCompanies[cid]; if (!company) return;
  const answer = await sellerForm('تغيير حد الموظفين', [{ id: 'max', label: `الحد الأقصى للموظفين (1 إلى 10000). المستخدم الآن: ${Number(company.empCount) || 0}`, value: String(company.info?.maxEmployees ?? ''), numeric: true }]);
  if (!answer) return;
  const maxEmployees = Number(answer.max);
  if (!Number.isInteger(maxEmployees) || maxEmployees < 1 || maxEmployees > 10000) { showToast('اكتب عددًا صحيحًا بين 1 و10000', 'error'); return; }
  if (button) button.disabled = true;
  showLoading('جاري حفظ الحد...');
  try {
    const saved = await callWithTimeout('updatePlan', { companyId: cid, maxEmployees, limitOnly: true });
    if (company.info) company.info.maxEmployees = saved.maxEmployees;
    company.empCount = saved.used;
    hideLoading();
    showToast(saved.overLimit ? limitWarning(saved.used, saved.maxEmployees) : `حُفظ الحد: ${saved.used} / ${saved.maxEmployees}`, saved.overLimit ? 'info' : 'success');
    await openPanel(cid);
  } catch (error) { diagNote('updatePlan', error); showToast(friendlyError(error), 'error'); }
  finally { hideLoading(); if (button) button.disabled = false; }
}

// Seller panel row «اسم المستخدم»: the manager USERNAME from listCompanies (not secret). Never a password.
function fillManagerUsername(cid) {
  const panel = document.getElementById('panel-content'); if (!panel?.querySelectorAll) return;
  const name = typeof allCompanies[cid]?.managerUsername === 'string' ? allCompanies[cid].managerUsername : '';
  for (const row of panel.querySelectorAll('.info-row')) {
    const label = row.querySelector?.('.info-label'), value = row.querySelector?.('.info-value');
    if (label && value && label.textContent.trim() === 'اسم المستخدم') value.textContent = name || '--';
  }
}

// ==================== NOTIFICATIONS (plain DOM, clear error, every item) ====================
// The old loader used snap.forEach(c => items.push(...)); push returns a number, which makes
// Firebase stop after the FIRST child. It also hid errors behind an endless spinner.
function sellerEmptyNote(icon, text) {
  const box = document.createElement('div'); box.className = 'empty-state';
  const i = document.createElement('div'); i.className = 'es-icon'; i.textContent = icon;
  const p = document.createElement('p'); p.textContent = text;
  box.append(i, p); return box;
}
loadNotifs = async function() {
  const list = document.getElementById('seller-notifs-list'); if (!list) return;
  const wrap = document.createElement('div'); wrap.style.textAlign = 'center'; wrap.style.padding = '20px';
  const spin = document.createElement('div'); spin.className = 'spinner-sm'; wrap.appendChild(spin);
  list.replaceChildren(wrap);
  const items = [];
  try {
    const snap = await DB.ref('seller/notifications').once('value');
    snap.forEach(c => { items.push({ key: c.key, ...(c.val() || {}) }); });
  } catch (error) {
    diagNote('notifications', error);
    const retry = document.createElement('button'); retry.className = 'action-btn-full'; retry.textContent = 'إعادة المحاولة';
    retry.addEventListener('click', () => loadNotifs());
    list.replaceChildren(sellerEmptyNote('⚠️', 'تعذر تحميل الإشعارات. ' + friendlyError(error)), retry);
    return;
  }
  items.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
  if (!items.length) { list.replaceChildren(sellerEmptyNote('🔕', 'لا توجد إشعارات')); return; }
  list.replaceChildren(...items.map(n => {
    const el = document.createElement('div'); el.className = 'notif-item' + (!n.read ? ' unread' : '');
    const head = document.createElement('div'); head.className = 'notif-head';
    const icon = document.createElement('span'); icon.textContent = n.type === 'new_company' ? '🏢' : n.type === 'expiry' ? '⏰' : '🔔'; icon.style.fontSize = '20px';
    const time = document.createElement('span'); time.textContent = n.timestamp ? new Date(n.timestamp).toLocaleString('ar-SA') : ''; time.style.fontSize = '11px'; time.style.color = 'var(--text2)';
    const msg = document.createElement('div'); msg.className = 'notif-msg'; msg.textContent = String(n.message || '');
    head.append(icon, time); el.append(head, msg); return el;
  }));
  const updates = {};
  for (const n of items) if (!n.read) updates[`${n.key}/read`] = true;
  if (Object.keys(updates).length) {
    try { await DB.ref('seller/notifications').update(updates); }
    catch (error) { diagNote('notifications-read', error); }
  }
};
if (typeof pageLoaders === 'object' && pageLoaders) pageLoaders.notifs = () => loadNotifs();

// ==================== REVENUE (every transaction, plain DOM, clear errors) ====================
// Same forEach bug as the notifications: the old loader read only the FIRST transaction.
function sellerMonthKey(time) { const d = new Date(time); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
function sellerRevenueRow(cells) {
  const tr = document.createElement('tr');
  for (const [text, color] of cells) { const td = document.createElement('td'); td.textContent = String(text); if (color) { td.style.color = color; td.style.fontWeight = '700'; } tr.appendChild(td); }
  return tr;
}
function sellerRevenueNote(tbody, text, retry) {
  const tr = document.createElement('tr'), td = document.createElement('td');
  td.colSpan = 5; td.style.textAlign = 'center'; td.style.padding = '20px'; td.style.color = 'var(--text2)';
  const p = document.createElement('div'); p.textContent = text; td.appendChild(p);
  if (retry) { const b = document.createElement('button'); b.className = 'action-btn-full'; b.textContent = 'إعادة المحاولة'; b.addEventListener('click', () => loadRevenue()); td.appendChild(b); }
  tr.appendChild(td); tbody.replaceChildren(tr);
}
loadRevenue = async function() {
  showLoading();
  const tbody = document.getElementById('trans-tbody');
  try { await loadAllCompanies(); }
  catch (error) { diagNote('revenue-companies', error); showToast(friendlyError(error), 'error'); }
  const transactions = [];
  try {
    const snap = await DB.ref('seller/transactions').once('value');
    snap.forEach(c => { transactions.push({ key: c.key, ...(c.val() || {}) }); });
  } catch (error) {
    hideLoading(); diagNote('revenue', error);
    for (const id of ['rev-total', 'rev-month', 'rev-avg']) setText(id, '—');
    if (tbody) sellerRevenueNote(tbody, 'تعذر تحميل الإيرادات. ' + friendlyError(error), true);
    return;
  }
  const amount = t => { const n = Number(t.amount); return Number.isFinite(n) ? n : 0; };
  const when = t => Number(t.date) || Number(t.createdAt) || Date.parse(t.dateStr || '') || 0;
  transactions.sort((a, b) => when(b) - when(a));
  const monthly = {}, now = new Date();
  for (let i = 11; i >= 0; i--) monthly[sellerMonthKey(new Date(now.getFullYear(), now.getMonth() - i, 1))] = 0;
  for (const t of transactions) { const k = sellerMonthKey(when(t)); if (k in monthly) monthly[k] += amount(t); }
  const thisMonth = monthly[Object.keys(monthly).pop()] || 0;
  const total = Object.values(monthly).reduce((s, v) => s + v, 0);
  const active = Object.values(allCompanies).filter(c => c.status === 'active').length;
  setText('rev-total', '$' + total);
  setText('rev-month', '$' + thisMonth);
  setText('rev-avg', active ? '$' + Math.round(total / active) : '$0');
  try { if (typeof drawRevenueChart === 'function') drawRevenueChart(monthly); } catch (error) { diagNote('revenue-chart', error); }
  if (tbody) {
    if (!transactions.length) sellerRevenueNote(tbody, 'لا توجد معاملات', false);
    else tbody.replaceChildren(...transactions.slice(0, 20).map(t => sellerRevenueRow([
      [t.companyName || t.companyId || '--'], [t.plan || 'manual'], ['$' + amount(t), 'var(--green)'],
      [t.dateStr || new Date(when(t)).toLocaleDateString('ar-SA')], [t.note || '--']
    ])));
  }
  const select = document.getElementById('trans-company');
  if (select) select.replaceChildren(...Object.values(allCompanies).map(c => { const o = document.createElement('option'); o.value = c.id; o.textContent = c.info?.nameAr || c.id; return o; }));
  hideLoading();
};
addTransaction = async function() {
  const value = id => document.getElementById(id)?.value ?? '';
  const cid = value('trans-company'), amount = parseFloat(value('trans-amount')), date = value('trans-date'), note = String(value('trans-note')).trim();
  if (!cid || !Number.isFinite(amount) || amount <= 0 || !date) { showToast('يرجى ملء الحقول المطلوبة', 'error'); return; }
  try {
    await DB.ref('seller/transactions').push({ companyId: cid, companyName: allCompanies[cid]?.info?.nameAr || '', plan: allCompanies[cid]?.info?.plan || 'starter', amount, dateStr: date, date: new Date(date).getTime(), note, createdAt: Date.now() });
  } catch (error) { diagNote('addTransaction', error); showToast('تعذر تسجيل المعاملة. ' + friendlyError(error), 'error'); return; }
  showToast('تم تسجيل المعاملة', 'success');
  for (const id of ['trans-amount', 'trans-note']) { const el = document.getElementById(id); if (el) el.value = ''; }
  return loadRevenue();
};
if (typeof pageLoaders === 'object' && pageLoaders) pageLoaders.revenue = () => loadRevenue();
