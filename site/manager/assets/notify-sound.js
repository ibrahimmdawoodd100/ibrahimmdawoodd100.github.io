'use strict';
// v7.0a (owner, 9 Dec 2026): a short sound and a short vibration when a NEW in-app notification arrives while the
// page is open (manager and employee apps). Sound made with the Web Audio API: no audio files, no libraries.
// Rules: never on the first load of the list, never for old or already-seen notifications, never twice for the same
// notification, at most one alert per 2 seconds. Browsers block sound until the user touches the page, so audio is
// unlocked on the first tap/touch/key. Mute toggle (default ON = sound plays), remembered in localStorage.
// Every part is inside try/catch: a sound failure can never break the app. Nothing is sent anywhere.
(() => {
  const KEY = 'basma_notify_sound', GAP_MS = 2000, QUIET_MS = 5000, VIBRATE_MS = 120;
  const scopes = new Map(), toggles = new Set();
  let ctx = null, unlocked = false, lastAlertAt = -Infinity, memoryMute = null; // memoryMute: the choice when storage is blocked
  const clock = () => Date.now();

  function muted() {
    try { const stored = window.localStorage.getItem(KEY); if (stored === 'off' || stored === 'on') return stored === 'off'; } catch { /* storage blocked */ }
    return memoryMute === true; // default: sound ON
  }
  function audioContext() {
    try {
      if (!ctx) { const Ctor = window.AudioContext || window.webkitAudioContext; if (!Ctor) return null; ctx = new Ctor(); }
      return ctx;
    } catch { return null; }
  }
  function unlock() {
    try {
      const c = audioContext(); if (!c) return;
      if (c.state === 'suspended' && typeof c.resume === 'function') Promise.resolve(c.resume()).catch(() => {});
      if (unlocked) return;
      // A silent blip inside the user's tap: some phones only allow later sounds after one played in a gesture.
      const o = c.createOscillator(), g = c.createGain(); g.gain.value = 0; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.01);
      unlocked = true;
    } catch { /* no audio on this device: the app works without sound */ }
  }
  function tone() {
    try {
      const c = audioContext(); if (!c || !unlocked) return false;
      if (c.state === 'suspended' && typeof c.resume === 'function') Promise.resolve(c.resume()).catch(() => {});
      const t = c.currentTime;
      for (const [freq, at] of [[880, 0], [1175, 0.14]]) { // two short soft notes, about 0.35 s in all
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, t + at); g.gain.exponentialRampToValueAtTime(0.25, t + at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.18);
        o.connect(g); g.connect(c.destination); o.start(t + at); o.stop(t + at + 0.2);
      }
      return true;
    } catch { return false; }
  }
  function vibrate() { try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(VIBRATE_MS); } catch { /* not supported */ } }
  // One signal: sound + vibration, unless muted or another alert played less than 2 s ago.
  function alertNow() {
    try {
      if (muted()) return false;
      const now = clock(); if (now - lastAlertAt < GAP_MS) return false;
      lastAlertAt = now; tone(); vibrate(); return true;
    } catch { return false; }
  }
  // keys = the ids of the UNREAD notifications the page now knows about, for one list (scope). The first call of a
  // scope only remembers them (first load: no sound), as does every call in the next 5 s (a fresh server answer
  // right after a cached one is not "new"). Later, an id never seen before -> one alert; seen ids never alert again.
  function track(scope, keys) {
    try {
      const list = [...new Set(Array.from(keys || [], String))], now = clock(), known = scopes.get(scope);
      if (!known) { scopes.set(scope, { seen: new Set(list), since: now }); return false; }
      const fresh = list.filter(key => !known.seen.has(key));
      for (const key of fresh) known.seen.add(key);
      if (!fresh.length || now - known.since < QUIET_MS) return false;
      return alertNow();
    } catch { return false; }
  }
  function keysOf(snapshot, unreadOnly) {
    const keys = [];
    try { snapshot?.forEach?.(child => { const value = child.val?.(); if (!unreadOnly || (value && typeof value === 'object' ? !value.read : value === true)) keys.push(child.key); }); } catch { /* keep what was read */ }
    return keys;
  }
  function label(button) { const off = muted(); button.textContent = off ? '🔕 صوت الإشعارات: مكتوم' : '🔔 صوت الإشعارات: يعمل'; button.setAttribute('aria-pressed', off ? 'false' : 'true'); button.title = off ? 'اضغط لتشغيل صوت الإشعارات' : 'اضغط لكتم صوت الإشعارات'; }
  function setMuted(off) {
    try { window.localStorage.setItem(KEY, off ? 'off' : 'on'); } catch { /* private mode: the choice lasts until the page closes */ }
    memoryMute = off; for (const button of toggles) { try { label(button); } catch {} }
  }
  function mountToggle(container, before = null) {
    try {
      if (!container || container.querySelector?.('.basma-sound-toggle')) return null;
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'basma-sound-toggle';
      button.style.cssText = 'border:1px solid var(--border,#ddd);background:var(--surface,#fff);color:var(--text,#222);border-radius:999px;padding:6px 12px;font-size:12px;font-family:inherit;cursor:pointer;margin:6px 0';
      label(button);
      button.addEventListener('click', () => { try { unlock(); const turnOn = muted(); setMuted(!turnOn); if (turnOn) { tone(); vibrate(); } } catch {} });
      if (before && before.parentNode === container) container.insertBefore(button, before); else container.appendChild(button);
      toggles.add(button); return button;
    } catch { return null; }
  }
  for (const type of ['pointerdown', 'touchstart', 'keydown', 'click']) { try { document.addEventListener(type, unlock, { capture: true, passive: true }); } catch {} }
  try { window.addEventListener('basma-session-ended', () => scopes.clear()); } catch {}
  window.BasmaNotifySound = { track, keysOf, mountToggle, isMuted: muted, setMuted, _state: () => ({ unlocked, lastAlertAt, scopes: scopes.size }) };
})();
