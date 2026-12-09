'use strict';
// v7.0a (owner, 9 Dec 2026): short sound + short vibration for a NEW in-app notification (manager and employee).
// Runs the REAL public/assets/notify-sound.js in vm with a fake clock, fake Web Audio, fake vibration and fake storage.
// On the code before 7.0a the module and the page hooks do not exist, so every test here fails.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const FILE = path.join(__dirname, '../public/assets/notify-sound.js');
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function load({ storage = 'ok', audio = 'ok', vibrate = true } = {}) {
  let now = 1_000_000;
  const stored = new Map(), docListeners = {}, winListeners = {}, vibrations = [], notes = [];
  const localStorage = storage === 'throws'
    ? { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } }
    : { getItem: k => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)) };
  class FakeAudioContext {
    constructor() { if (audio === 'throws') throw Error('no audio'); this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { const o = { type: '', frequency: { value: 0 }, connect() {}, start() { notes.push(o.frequency.value); }, stop() {} }; return o; }
  }
  class Button {
    constructor() { this.attrs = {}; this.listeners = {}; this.style = {}; this.textContent = ''; this.parentNode = null; }
    setAttribute(k, v) { this.attrs[k] = String(v); } addEventListener(t, fn) { this.listeners[t] = fn; } click() { this.listeners.click?.(); }
  }
  class Container {
    constructor() { this.children = []; }
    querySelector(sel) { return sel === '.basma-sound-toggle' ? this.children.find(c => c.className === 'basma-sound-toggle') || null : null; }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    insertBefore(c, before) { this.children.splice(this.children.indexOf(before), 0, c); c.parentNode = this; return c; }
  }
  const document = { createElement: () => new Button(), addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); } };
  const window = { localStorage, addEventListener(t, fn) { (winListeners[t] = winListeners[t] || []).push(fn); } };
  if (audio !== 'missing') window.AudioContext = FakeAudioContext;
  const navigator = vibrate ? { vibrate: ms => { vibrations.push(ms); return true; } } : {};
  const context = { window, document, navigator, Date: { now: () => now }, Promise, Set, Map, Array, String, Infinity };
  vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), context, { filename: FILE });
  const api = window.BasmaNotifySound;
  return { api, stored, vibrations, notes, Container,
    tick: ms => { now += ms; },
    tap: () => { for (const fn of docListeners.pointerdown || []) fn(); },
    endSession: () => { for (const fn of winListeners['basma-session-ended'] || []) fn(); } };
}
const snap = items => ({ forEach(fn) { for (const [key, value] of Object.entries(items)) fn({ key, val: () => value }); } });

test('first load of the list: no sound, no vibration (even with unread notifications)', () => {
  const p = load(); p.tap(); const blip = p.notes.length; // the tap plays one silent unlock blip
  assert.equal(p.api.track('employee:c1/e1', ['n1', 'n2']), false);
  assert.equal(p.notes.length, blip, 'no sound'); assert.equal(p.vibrations.length, 0);
});

test('a NEW notification after load: one short chime (three soft notes, v7.0c) and one short vibration', () => {
  const p = load(); p.tap(); const before = p.notes.length; // the tap plays a silent unlock blip
  p.api.track('manager:c1', ['old']); p.tick(6000);
  assert.equal(p.api.track('manager:c1', ['old', 'new1']), true);
  assert.equal(p.notes.length - before, 3, 'three soft notes (v7.0c chime)');
  assert.deepEqual(p.vibrations, [120], 'one short vibration');
});

test('never twice for the same notification, never for old ones', () => {
  const p = load(); p.tap();
  p.api.track('s', ['a']); p.tick(6000);
  assert.equal(p.api.track('s', ['a', 'b']), true);
  p.tick(5000);
  assert.equal(p.api.track('s', ['a', 'b']), false, 'same list again: nothing');
  assert.equal(p.api.track('s', ['b']), false, 'one was read: nothing');
  assert.equal(p.api.track('s', ['a', 'b']), false, 'an id seen before comes back: nothing');
  assert.deepEqual(p.vibrations, [120]);
});

test('at most one alert per 2 seconds', () => {
  const p = load(); p.tap();
  p.api.track('s', []); p.tick(6000);
  assert.equal(p.api.track('s', ['a']), true);
  p.tick(1500); assert.equal(p.api.track('s', ['a', 'b']), false, '1.5 s later: quiet');
  p.tick(600); assert.equal(p.api.track('s', ['a', 'b', 'c']), true, '2.1 s later: allowed again');
  assert.deepEqual(p.vibrations, [120, 120]);
});

test('a fresh answer right after the first (cached) one is not "new": 5 s quiet start', () => {
  const p = load(); p.tap();
  p.api.track('s', ['a']); p.tick(1000);
  assert.equal(p.api.track('s', ['a', 'b']), false);
  p.tick(6000); assert.equal(p.api.track('s', ['a', 'b']), false, 'b was remembered silently');
  assert.equal(p.vibrations.length, 0);
});

test('audio unlocks on the first tap: before it no sound is attempted, after it the sound plays', () => {
  const p = load();
  p.api.track('s', []); p.tick(6000);
  p.api.track('s', ['a']);
  assert.equal(p.notes.length, 0, 'no sound before the user touched the page');
  p.tap(); const afterTap = p.notes.length; p.tick(3000);
  p.api.track('s', ['a', 'b']);
  assert.equal(p.notes.length - afterTap, 3);
});

test('mute toggle: default ON; OFF is remembered in localStorage and silences sound and vibration', () => {
  const p = load(); p.tap();
  assert.equal(p.api.isMuted(), false, 'default: sound on');
  const box = new p.Container(), button = p.api.mountToggle(box);
  assert.ok(button.textContent.includes('يعمل')); assert.equal(button.attrs['aria-pressed'], 'true');
  assert.equal(p.api.mountToggle(box), null, 'only one toggle per place');
  button.click();
  assert.equal(p.stored.get('basma_notify_sound'), 'off'); assert.ok(button.textContent.includes('مكتوم'));
  p.api.track('s', []); p.tick(6000);
  assert.equal(p.api.track('s', ['a']), false); assert.equal(p.vibrations.length, 0);
  const notesBefore = p.notes.length; button.click();
  assert.equal(p.stored.get('basma_notify_sound'), 'on'); assert.ok(button.textContent.includes('يعمل'));
  assert.equal(p.notes.length - notesBefore, 3, 'turning it on plays a short sample');
});

test('toggle can be placed before the list (manager page)', () => {
  const p = load(), box = new p.Container(), list = box.appendChild({ id: 'admin-notif-list' });
  const button = p.api.mountToggle(box, list);
  assert.equal(box.children[0], button); assert.equal(box.children[1], list);
});

test('blocked storage, missing or broken Web Audio, no vibration: never throws, the app keeps working', () => {
  for (const options of [{ storage: 'throws' }, { audio: 'throws' }, { audio: 'missing' }, { vibrate: false }]) {
    const p = load(options);
    assert.doesNotThrow(() => { p.tap(); p.api.track('s', ['a']); p.tick(6000); p.api.track('s', ['a', 'b']); p.api.mountToggle(new p.Container())?.click(); });
    assert.equal(typeof p.api.isMuted(), 'boolean');
  }
  const blocked = load({ storage: 'throws' }); blocked.tap();
  assert.equal(blocked.api.isMuted(), false, 'blocked storage: default ON');
  blocked.api.setMuted(true); assert.equal(blocked.api.isMuted(), true, 'the choice still works for this page');
  const noAudio = load({ audio: 'throws' }); noAudio.tap(); noAudio.api.track('s', []); noAudio.tick(6000);
  noAudio.api.track('s', ['a']); assert.deepEqual(noAudio.vibrations, [120], 'vibration still works without audio');
  assert.doesNotThrow(() => load().api.track('s', null));
});

test('unread only (employee list): read notifications never count; badge keys (manager) count as given', () => {
  const p = load();
  assert.equal(JSON.stringify(p.api.keysOf(snap({ n1: { read: false }, n2: { read: true }, n3: { message: 'x' } }), true)), JSON.stringify(['n1', 'n3']));
  assert.equal(JSON.stringify(p.api.keysOf(snap({ k1: true, k2: true }), false)), JSON.stringify(['k1', 'k2']));
  assert.equal(JSON.stringify(p.api.keysOf(null, true)), JSON.stringify([]));
  assert.equal(p.api.keysOf({ forEach() { throw Error('bad'); } }, true).length, 0);
});

test('signing out / switching account: the next list is a first load again (no sound)', () => {
  const p = load(); p.tap();
  p.api.track('s', ['a']); p.tick(6000); p.endSession();
  assert.equal(p.api.track('s', ['a', 'b']), false);
});

test('pages: both apps load the module before their views, call it from the unread badge, show the toggle', () => {
  const module = read('public/assets/notify-sound.js');
  assert.ok(!/new Audio\(|\.mp3|\.wav|\.ogg|https?:\/\//.test(module), 'Web Audio only: no audio files, no external URLs');
  assert.ok(!/console\./.test(module), 'nothing logged');
  for (const [html, views] of [['public/employee/index.html', 'employee-views.js'], ['public/manager/index.html', 'manager-views.js']]) {
    const s = read(html), a = s.indexOf('/manager/assets/notify-sound.js'), b = s.indexOf(`/manager/assets/${views}`);
    assert.ok(a > 0 && a < b, `${html}: notify-sound.js loads before ${views}`);
  }
  const employee = read('public/assets/employee-views.js'), manager = read('public/assets/manager-views.js');
  assert.match(employee, /loadNotifBadge=function\(\)\{[\s\S]{0,900}try\{const sound=window\.BasmaNotifySound;if\(sound\)sound\.track\(`employee:\$\{COMPANY_ID\}\/\$\{EMP\.id\}`,sound\.keysOf\(snap,true\)\);\}catch/);
  assert.match(employee, /document\.getElementById\('notif-badge'\),navBadge=document\.getElementById\('nav-notif-badge'\)/, 'badge ids unchanged');
  assert.match(manager, /adminNotifCount=count; try\{const sound=window\.BasmaNotifySound;if\(sound\)sound\.track\(`manager:\$\{COMPANY_ID\}`,sound\.keysOf\(snapshot,false\)\);\}catch/);
  assert.match(employee, /mountToggle\(header\)/); assert.match(manager, /mountToggle\(list\.parentNode,list\)/);
  for (const sw of ['public/employee/sw.js', 'public/manager/sw.js']) assert.ok(read(sw).includes('"/manager/assets/notify-sound.js"'), `${sw} caches the module`);
});
