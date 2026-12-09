'use strict';
// v7.0b (owner, 9 Dec 2026): phone (system) notifications WITH the phone's sound, also when the app is closed.
// The user taps "تفعيل إشعارات الهاتف" -> the phone asks for permission -> Firebase Cloud Messaging gives this phone an
// address (token) -> the Basma server stores it (registerPush). Server events (new request, decision, message...) then
// push a generic notification; the service worker (sw.js) shows it. Pages can never send a push.
// Kept on this phone: only "on" + when it was last refreshed + a short fingerprint of the address (never the address
// itself, never in the console or the URL). Logout removes this phone from the server first (beforeLogout, called by
// Basma.logout), and every basma_* value is cleared by the logout as before.
(function () {
  const VAPID_KEY = 'BLVX1P0SzyMlq9ObZGMcZQyjh5hbzgnI6VZHcBk9CxObauJd-E8HCdajPL8P5Mouv8UmQugQeSXo1CdKs4ZVnl4'; // public web-push key (not a secret)
  const SDK_URL = 'https://www.gstatic.com/firebasejs/12.4.0/firebase-messaging-compat.js';
  const ON_KEY = 'basma_push_on', AT_KEY = 'basma_push_at', ID_KEY = 'basma_push_id', REFRESH_MS = 12 * 3600000;
  const MESSAGES = {
    'push/unsupported': 'هذا المتصفح لا يدعم إشعارات الهاتف. حدّث Chrome أو افتح التطبيق من Chrome.',
    'push/denied': 'الإشعارات محظورة لهذا التطبيق. افتح إعدادات الهاتف ← التطبيقات ← التطبيق (أو Chrome) ← الإشعارات، وفعّلها ثم اضغط الزر مرة أخرى.',
    'push/dismissed': 'لم تسمح بالإشعارات بعد. اضغط الزر مرة أخرى واختر «السماح».',
    'push/sdk-load': 'تعذر تحميل خدمة الإشعارات. تأكد من الإنترنت ثم أعد المحاولة.',
    'push/no-worker': 'التطبيق ما زال يجهّز نفسه. أعد تحميل الصفحة ثم أعد المحاولة.',
    'push/no-token': 'لم يعطِ الهاتف عنوانًا للإشعارات. أعد المحاولة بعد قليل.'
  };
  let token = null, busy = false, started = false, sdkPromise = null, lastError = null;
  const buttons = new Set();
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode: works for this visit only */ } },
    del(key) { try { localStorage.removeItem(key); } catch { /* nothing kept */ } }
  };
  const fail = code => Object.assign(new Error(MESSAGES[code] || code), { code });
  const isOn = () => store.get(ON_KEY) === '1';
  function supported() {
    try { return typeof window.Notification === 'function' && typeof navigator === 'object' && !!navigator.serviceWorker && 'PushManager' in window; } catch { return false; }
  }
  const permission = () => { try { return window.Notification.permission; } catch { return 'default'; } };
  function withTimeout(promise, ms, code) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail(code)), ms); })]).finally(() => clearTimeout(timer));
  }
  function loadSdk() {
    if (window.firebase?.messaging) return Promise.resolve();
    return (sdkPromise ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SDK_URL; script.async = true;
      script.onload = () => resolve();
      script.onerror = () => { sdkPromise = null; reject(fail('push/sdk-load')); };
      document.head.appendChild(script);
    }));
  }
  async function messaging() {
    await withTimeout(loadSdk(), 15000, 'push/sdk-load');
    const fb = window.firebase, base = window.BASMA_CONFIG.firebase, name = 'basma-push';
    // The page's own Firebase app has no messagingSenderId; it is the project number inside appId ("1:<number>:web:...").
    const app = fb.apps.find(a => a.name === name) || fb.initializeApp({ ...base, messagingSenderId: base.messagingSenderId || String(base.appId).split(':')[1] }, name);
    return app.messaging();
  }
  async function fingerprint(value) {
    try { const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)); return [...new Uint8Array(digest)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join(''); } catch { return 'x'; }
  }
  async function currentToken() {
    const m = await messaging();
    const registration = await withTimeout(navigator.serviceWorker.ready, 10000, 'push/no-worker');
    const value = await m.getToken({ vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
    if (!value) throw fail('push/no-token');
    token = value;
    return value;
  }
  async function register(value) {
    await window.Basma.call('registerPush', { token: value });
    store.set(ON_KEY, '1'); store.set(AT_KEY, String(Date.now())); store.set(ID_KEY, await fingerprint(value));
  }
  function render() {
    const on = isOn() && permission() === 'granted';
    for (const button of buttons) {
      if (!button.isConnected) { buttons.delete(button); continue; }
      const status = button.nextSibling?.classList?.contains('basma-push-status') ? button.nextSibling : null;
      button.disabled = busy || !supported();
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.textContent = !supported() ? '📵 إشعارات الهاتف غير مدعومة هنا'
        : busy ? '⏳ لحظة…'
          : on ? '📲 إشعارات الهاتف: مفعّلة (اضغط للإيقاف)'
            : permission() === 'denied' ? '🚫 إشعارات الهاتف محظورة — اضغط للشرح' : '📲 تفعيل إشعارات الهاتف';
      if (status) {
        status.textContent = '';
        if (lastError) {
          status.style.color = 'var(--danger,#c0392b)';
          status.append(document.createTextNode(lastError.message + ' '));
          const code = document.createElement('small'); code.style.opacity = '0.7'; code.textContent = `(${lastError.code || 'error'})`; status.append(code);
        } else if (on) { status.style.color = 'var(--text2,#666)'; status.textContent = 'ستصلك الإشعارات بصوت الهاتف حتى والتطبيق مغلق.'; }
      }
    }
  }
  async function guarded(task) {
    if (busy) return false;
    busy = true; lastError = null; render();
    try { await task(); return true; } catch (error) {
      lastError = error?.code && MESSAGES[error.code] ? error : { code: error?.code || 'error', message: 'تعذر تغيير إشعارات الهاتف: ' + (window.BasmaErrors?.message?.(error) || error?.message || 'خطأ غير معروف') };
      return false;
    } finally { busy = false; render(); }
  }
  // Called only from the button (the browser asks for permission only after a tap).
  function enable() {
    return guarded(async () => {
      if (!supported()) throw fail('push/unsupported');
      const answer = permission() === 'granted' ? 'granted' : await window.Notification.requestPermission();
      if (answer !== 'granted') throw fail(answer === 'denied' ? 'push/denied' : 'push/dismissed');
      await register(await currentToken());
    });
  }
  function disable() {
    return guarded(async () => {
      const value = token || await currentToken().catch(() => null);
      store.del(ON_KEY); store.del(AT_KEY); store.del(ID_KEY);
      try { if (value) await window.Basma.call('unregisterPush', { token: value }); } finally {
        try { await (await messaging()).deleteToken(); } catch (error) { console.warn('push_delete_token_failed', error?.code || 'error'); }
        token = null;
      }
    });
  }
  // Once per page open, after the session is known: keeps the server's copy fresh (at most every 12 hours, or at once
  // when the phone's address changed or the user just signed in). Never asks for permission.
  async function refresh() {
    if (started) return; started = true;
    try {
      if (!isOn() || !supported()) return;
      if (permission() !== 'granted') { if (permission() === 'denied') store.del(ON_KEY); return; }
      const value = await currentToken(), id = await fingerprint(value), at = Number(store.get(AT_KEY)) || 0;
      if (Date.now() - at >= REFRESH_MS || id !== store.get(ID_KEY)) await register(value);
    } catch (error) { console.warn('push_refresh_failed', error?.code || 'error'); } finally { render(); }
  }
  // Basma.logout waits for this (at most 3 s) BEFORE signing out, so the next person on this phone gets no pushes.
  async function beforeLogout() {
    if (!isOn()) return;
    try {
      const value = token || (permission() === 'granted' ? await withTimeout(currentToken(), 2500, 'push/no-token') : null);
      if (value) await window.Basma.call('unregisterPush', { token: value });
      try { await (await messaging()).deleteToken(); } catch (error) { console.warn('push_delete_token_failed', error?.code || 'error'); }
    } catch (error) { console.warn('push_logout_cleanup_failed', error?.code || 'error'); } finally { token = null; }
  }
  function mount(container, before = null) {
    try {
      if (!container || container.querySelector?.('.basma-push-toggle')) return null;
      const button = document.createElement('button'), status = document.createElement('div');
      button.type = 'button'; button.className = 'basma-push-toggle';
      button.style.cssText = 'border:1px solid var(--border,#ddd);background:var(--surface,#fff);color:var(--text,#222);border-radius:999px;padding:6px 12px;font-size:12px;font-family:inherit;cursor:pointer;margin:6px 6px 6px 0';
      status.className = 'basma-push-status'; status.style.cssText = 'font-size:12px;margin:2px 0 6px';
      button.addEventListener('click', () => {
        if (isOn() && permission() === 'granted') disable();
        else if (permission() === 'denied') { lastError = fail('push/denied'); render(); } else enable();
      });
      if (before && before.parentNode === container) { container.insertBefore(button, before); container.insertBefore(status, before); } else { container.appendChild(button); container.appendChild(status); }
      buttons.add(button); render();
      return button;
    } catch (error) { console.warn('push_button_failed', error?.code || 'error'); return null; }
  }
  try { window.addEventListener('basma-signed-in', () => { store.del(AT_KEY); started = false; }); } catch { /* old browser: 12-hour refresh only */ }
  window.BasmaPush = { mount, enable, disable, refresh, beforeLogout, isOn, supported, _state: () => ({ busy, started, hasToken: !!token, error: lastError?.code || null }) };
})();
