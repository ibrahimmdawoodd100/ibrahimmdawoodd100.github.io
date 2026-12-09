'use strict';
// v7.0a (owner, 9 Dec 2026): a short sound and a short vibration when a NEW in-app notification arrives while the
// page is open (manager and employee apps). Sound made with the Web Audio API: no audio files, no libraries.
// Rules: never on the first load of the list, never for old or already-seen notifications, never twice for the same
// notification, at most one alert per 2 seconds. Browsers block sound until the user touches the page, so audio is
// unlocked on the first tap/touch/key. Mute toggle (default ON = sound plays), remembered in localStorage.
// Every part is inside try/catch: a sound failure can never break the app. Nothing is sent anywhere.
// v7.0c (owner, 9 Dec 2026): a nicer chime instead of the two plain beeps: 3 soft bell-like notes (about 1 s) with a
// gentle decay and a short echo tail, moderate volume. The manager and employee apps have their own melody, and an
// important event (new request for the manager, request decided for the employee) plays a brighter variant.
// Hidden test: a long press on the sound button shows 4 "play" buttons (each melody can be heard, even when muted).
(() => {
  const KEY = 'basma_notify_sound', GAP_MS = 2000, QUIET_MS = 5000, VIBRATE_MS = 120, LONG_PRESS_MS = 700;
  const scopes = new Map(), toggles = new Set();
  // Frequencies (Hz) of the 3 notes. Manager: G-C-E rising; employee: A-E-C#. Important: the last note goes higher.
  const MELODIES = {
    'manager.normal': [784, 1047, 1319], 'manager.important': [784, 1047, 1568],
    'employee.normal': [880, 1319, 1109], 'employee.important': [880, 1109, 1760]
  };
  const IMPORTANT = new Set(['leave_new', 'excuse_new', 'leaves_res', 'excuses_res', 'leave_res', 'excuse_res']);
  const VOLUME = 0.16, NOTE_GAP = 0.13, NOTE_LEN = 0.62; // last note starts at 0.26 s and fades by about 0.9 s; echo tail to about 1.1 s
  let ctx = null, bus = null, bell = null, unlocked = false, lastAlertAt = -Infinity, memoryMute = null; // memoryMute: the choice when storage is blocked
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
  const appOf = scope => (/^manager[:.]/.test(String(scope || '')) ? 'manager' : /^employee[:.]/.test(String(scope || '')) ? 'employee' : null);
  function pageApp() { try { return /^\/manager\//.test(location.pathname) ? 'manager' : 'employee'; } catch { return 'employee'; } }
  // Shared output: master volume + a soft echo (delay with filtered feedback) = the "reverb-like" tail. Built once.
  function output(c) {
    if (bus) return bus;
    const master = c.createGain(); master.gain.value = VOLUME; master.connect(c.destination); bus = master;
    try {
      const delay = c.createDelay(1), feedback = c.createGain(), tone = c.createBiquadFilter(), wet = c.createGain();
      delay.delayTime.value = 0.11; feedback.gain.value = 0.32; tone.type = 'lowpass'; tone.frequency.value = 2600; wet.gain.value = 0.35;
      delay.connect(tone); tone.connect(feedback); feedback.connect(delay); tone.connect(wet); wet.connect(master);
      bus = { connectFrom: node => { node.connect(master); node.connect(delay); } };
    } catch { bus = { connectFrom: node => node.connect(master) }; } // no echo on this device: plain chime
    return bus;
  }
  // Bell-like colour in ONE oscillator per note: fundamental + soft 2nd and 3rd harmonics (sine fallback).
  function bellWave(c) {
    if (bell !== null) return bell;
    try { bell = c.createPeriodicWave(new Float32Array([0, 1, 0.28, 0.08]), new Float32Array([0, 0, 0, 0])); } catch { bell = false; }
    return bell;
  }
  function tone(variant) {
    try {
      const c = audioContext(); if (!c || !unlocked) return false;
      if (c.state === 'suspended' && typeof c.resume === 'function') Promise.resolve(c.resume()).catch(() => {});
      const notes = MELODIES[variant] || MELODIES[`${pageApp()}.normal`], out = output(c), wave = bellWave(c), t = c.currentTime + 0.02;
      notes.forEach((freq, i) => {
        const at = t + i * NOTE_GAP, last = i === notes.length - 1, peak = last ? 0.9 : 0.7, len = last ? NOTE_LEN + 0.15 : NOTE_LEN;
        const o = c.createOscillator(), g = c.createGain();
        if (wave) o.setPeriodicWave(wave); else o.type = 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(peak, at + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, at + len);
        o.connect(g);
        if (out.connectFrom) out.connectFrom(g); else g.connect(out);
        o.start(at); o.stop(at + len + 0.05);
      });
      return true;
    } catch { return false; }
  }
  function vibrate() { try { if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(VIBRATE_MS); } catch { /* not supported */ } }
  // One signal: sound + vibration, unless muted or another alert played less than 2 s ago.
  function alertNow(variant) {
    try {
      if (muted()) return false;
      const now = clock(); if (now - lastAlertAt < GAP_MS) return false;
      lastAlertAt = now; tone(variant); vibrate(); return true;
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
      const types = keys?.types || {}, app = appOf(scope) || pageApp();
      return alertNow(`${app}.${fresh.some(key => IMPORTANT.has(types[key])) ? 'important' : 'normal'}`);
    } catch { return false; }
  }
  function keysOf(snapshot, unreadOnly) {
    const keys = [];
    const types = {};
    try { snapshot?.forEach?.(child => { const value = child.val?.(); if (!unreadOnly || (value && typeof value === 'object' ? !value.read : value === true)) { keys.push(child.key); if (typeof value?.type === 'string') types[child.key] = value.type; } }); } catch { /* keep what was read */ }
    try { Object.defineProperty(keys, 'types', { value: types }); } catch { /* plain list: normal chime */ } // v7.0c: hidden, the list itself is unchanged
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
      let pressTimer = null, longPressed = false;
      const reveal = () => { try { longPressed = true; showTestPanel(container, button); } catch {} };
      button.addEventListener('pointerdown', () => { try { longPressed = false; clearTimeout(pressTimer); pressTimer = setTimeout(reveal, LONG_PRESS_MS); } catch {} });
      for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, () => { try { clearTimeout(pressTimer); } catch {} });
      button.addEventListener('contextmenu', event => { try { event.preventDefault?.(); clearTimeout(pressTimer); reveal(); } catch {} }); // Android long press
      button.addEventListener('click', () => {
        try {
          if (longPressed) { longPressed = false; return; } // the long press opened the test panel: do not also mute/unmute
          unlock(); const turnOn = muted(); setMuted(!turnOn); if (turnOn) { tone(`${pageApp()}.normal`); vibrate(); }
        } catch {}
      });
      if (before && before.parentNode === container) container.insertBefore(button, before); else container.appendChild(button);
      toggles.add(button); return button;
    } catch { return null; }
  }
  // v7.0c hidden test: plays one melody now (ignores mute and the 2 s gap: the user asked for it).
  function preview(variant) { try { if (!MELODIES[variant]) return false; unlock(); return tone(variant); } catch { return false; } }
  const TEST_LABELS = [['manager.normal', '▶ المدير'], ['manager.important', '▶ المدير (مهم)'], ['employee.normal', '▶ الموظف'], ['employee.important', '▶ الموظف (مهم)']];
  function showTestPanel(container, button) {
    if (container.querySelector?.('.basma-sound-test')) return;
    const panel = document.createElement('div'); panel.className = 'basma-sound-test'; panel.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px';
    for (const [variant, text] of TEST_LABELS) {
      const play = document.createElement('button'); play.type = 'button'; play.className = 'basma-sound-test-play'; play.textContent = text; play.dataset.variant = variant;
      play.style.cssText = 'border:1px dashed var(--border,#ccc);background:transparent;color:var(--text2,#555);border-radius:999px;padding:4px 10px;font-size:11px;font-family:inherit;cursor:pointer';
      play.addEventListener('click', () => preview(variant));
      panel.appendChild(play);
    }
    if (button.nextSibling) container.insertBefore(panel, button.nextSibling); else container.appendChild(panel);
  }
  for (const type of ['pointerdown', 'touchstart', 'keydown', 'click']) { try { document.addEventListener(type, unlock, { capture: true, passive: true }); } catch {} }
  try { window.addEventListener('basma-session-ended', () => scopes.clear()); } catch {}
  window.BasmaNotifySound = { track, keysOf, mountToggle, preview, melodies: () => JSON.parse(JSON.stringify(MELODIES)), isMuted: muted, setMuted, _state: () => ({ unlocked, lastAlertAt, scopes: scopes.size }) };
})();
