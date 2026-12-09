'use strict';
// v7.0c (owner, 9 Dec 2026): the nicer chime. Runs the REAL public/assets/notify-sound.js in vm with a recording fake
// Web Audio, fake clock/timers and fake DOM. On the 7.0a/7.0b sound (two beeps, one melody, no test panel) these fail.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const FILE = path.join(__dirname, '../public/assets/notify-sound.js');

class El {
  constructor(tag) { this.tag = tag; this.className = ''; this.style = {}; this.attrs = {}; this.listeners = {}; this.children = []; this.textContent = ''; this.dataset = {}; this.parentNode = null; this.title = ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  fire(t, event = {}) { for (const fn of this.listeners[t] || []) fn(event); }
  click() { this.fire('click'); }
  get nextSibling() { const list = this.parentNode?.children || []; return list[list.indexOf(this) + 1] || null; }
  querySelector(sel) { const find = node => { for (const c of node.children) { if ('.' + c.className === sel) return c; const deep = find(c); if (deep) return deep; } return null; }; return find(this); }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  insertBefore(c, before) { this.children.splice(this.children.indexOf(before), 0, c); c.parentNode = this; return c; }
}
function load({ path: pagePath = '/employee/', echo = true, wave = true } = {}) {
  let now = 1_000_000, timers = [];
  const stored = new Map(), docListeners = {}, winListeners = {}, vibrations = [], oscs = [], gains = [], delays = [], waves = [];
  class Param { constructor(v) { this.value = v; this.events = []; } setValueAtTime(v, t) { this.events.push(['set', v, t]); } exponentialRampToValueAtTime(v, t) { this.events.push(['exp', v, t]); } }
  class Ctx {
    constructor() { this.state = 'suspended'; this.currentTime = 0; this.destination = { name: 'out' }; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createGain() { const g = { gain: new Param(1), connect() {} }; gains.push(g); return g; }
    createOscillator() { const o = { type: '', frequency: new Param(0), wave: null, connect() {}, setPeriodicWave(w) { o.wave = w; }, start(t) { o.startAt = t; oscs.push(o); }, stop(t) { o.stopAt = t; } }; return o; }
  }
  if (echo) { Ctx.prototype.createDelay = function () { const d = { delayTime: new Param(0), connect() {} }; delays.push(d); return d; }; Ctx.prototype.createBiquadFilter = function () { return { type: '', frequency: new Param(0), connect() {} }; }; }
  if (wave) Ctx.prototype.createPeriodicWave = function (real, imag) { const w = { real: [...real], imag: [...imag] }; waves.push(w); return w; };
  const localStorage = { getItem: k => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)) };
  const document = { createElement: tag => new El(tag), addEventListener(t, fn) { (docListeners[t] ||= []).push(fn); } };
  const window = { localStorage, AudioContext: Ctx, addEventListener(t, fn) { (winListeners[t] ||= []).push(fn); } };
  const context = { window, document, location: { pathname: pagePath }, navigator: { vibrate: ms => { vibrations.push(ms); return true; } }, Date: { now: () => now }, Promise, Set, Map, Array, String, Object, JSON, Float32Array, Infinity,
    setTimeout: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; }, clearTimeout: t => { timers = timers.filter(x => x !== t); } };
  vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), context, { filename: FILE });
  const api = window.BasmaNotifySound;
  const real = () => oscs.filter(o => o.frequency.value > 0); // the unlock blip has frequency 0 (default) and gain 0
  return { api, stored, vibrations, oscs, gains, delays, waves, real,
    tick(ms) { now += ms; const due = timers.filter(t => t.at <= now); timers = timers.filter(t => t.at > now); for (const t of due) t.fn(); },
    tap() { for (const fn of docListeners.pointerdown || []) fn(); },
    snap: obj => ({ forEach: fn => Object.entries(obj).forEach(([key, value]) => fn({ key, val: () => value })) }) };
}
// Load the list, wait past the quiet start, then one new notification of the given type -> the notes it played.
function chime(p, scope, type) {
  p.tap(); p.api.track(scope, p.api.keysOf(p.snap({ old: { read: false, type: 'broadcast' } }), true)); p.tick(6000);
  const before = p.real().length;
  assert.equal(p.api.track(scope, p.api.keysOf(p.snap({ old: { read: false, type: 'broadcast' }, n1: { read: false, type } }), true)), true);
  return p.real().slice(before);
}
const freqs = notes => notes.map(o => o.frequency.value);

test('manager and employee each have their own 3-note melody; important events play a brighter variant', () => {
  const m = freqs(chime(load({ path: '/manager/' }), 'manager:c1', 'device_new'));
  const mi = freqs(chime(load({ path: '/manager/' }), 'manager:c1', 'leave_new'));
  const mx = freqs(chime(load({ path: '/manager/' }), 'manager:c1', 'excuse_new'));
  const e = freqs(chime(load(), 'employee:c1/e1', 'private_msg'));
  const ei = freqs(chime(load(), 'employee:c1/e1', 'leaves_res'));
  const ex = freqs(chime(load(), 'employee:c1/e1', 'excuses_res'));
  for (const notes of [m, mi, e, ei]) assert.equal(notes.length, 3, 'three notes');
  assert.equal(JSON.stringify(m), JSON.stringify([784, 1047, 1319])); assert.equal(JSON.stringify(mi), JSON.stringify([784, 1047, 1568]));
  assert.equal(JSON.stringify(e), JSON.stringify([880, 1319, 1109])); assert.equal(JSON.stringify(ei), JSON.stringify([880, 1109, 1760]));
  assert.equal(JSON.stringify(mx), JSON.stringify(mi), 'new excuse request = important'); assert.equal(JSON.stringify(ex), JSON.stringify(ei), 'excuse decided = important');
  assert.equal(new Set([m, mi, e, ei].map(String)).size, 4, 'four recognisably different chimes');
});

test('the chime lasts about 1 second, notes fade gently, the volume is moderate and an echo tail is added', () => {
  const p = load({ path: '/manager/' }); const notes = chime(p, 'manager:c1', 'leave_new');
  const start = Math.min(...notes.map(o => o.startAt)), end = Math.max(...notes.map(o => o.stopAt));
  assert.ok(end - start >= 0.8 && end - start <= 1.2, `length ${end - start}s`);
  assert.ok(notes.every(o => o.wave && o.wave.real.length >= 3), 'bell-like colour (harmonics)');
  const master = p.gains.find(g => g.gain.value > 0 && g.gain.value < 1 && g.gain.events.length === 0 && p.gains.indexOf(g) > 0);
  assert.ok(master && master.gain.value <= 0.2, 'master volume moderate (<= 0.2)');
  const envelopes = p.gains.filter(g => g.gain.events.some(e => e[0] === 'exp'));
  assert.ok(envelopes.length >= 3);
  for (const g of envelopes) {
    const [attack, decay] = g.gain.events.filter(e => e[0] === 'exp');
    assert.ok(attack[1] <= 1 && decay[1] <= 0.001, 'soft peak then fades to silence');
    assert.ok(decay[2] - attack[2] >= 0.4, 'gentle decay, not a beep');
  }
  assert.equal(p.delays.length, 1, 'one echo line, built once'); assert.ok(p.delays[0].delayTime.value > 0.05 && p.delays[0].delayTime.value < 0.2);
  const fb = p.gains.find(g => g.gain.value === 0.32); assert.ok(fb, 'echo feedback below 0.5 (dies out)');
  chime(p, 'manager:c2', 'device_new'); assert.equal(p.delays.length, 1, 'echo reused, not rebuilt per sound');
});

test('older phones without echo or custom waves still play the 3-note chime', () => {
  const notes = chime(load({ echo: false, wave: false }), 'employee:c1/e1', 'mission');
  assert.equal(JSON.stringify(freqs(notes)), JSON.stringify([880, 1319, 1109]));
  assert.ok(notes.every(o => o.type === 'sine'));
});

test('7.0a rules still hold with the new chime: silent first load, once per notification, max one per 2 s, mute silences everything', () => {
  const p = load(); p.tap();
  const s = (o) => p.api.track('employee:c/e', p.api.keysOf(p.snap(o), true));
  assert.equal(s({ a: { read: false, type: 'leaves_res' } }), false, 'first load: silent');
  p.tick(6000); assert.equal(s({ a: { read: false, type: 'leaves_res' } }), false, 'old one: silent');
  assert.equal(s({ a: { read: false }, b: { read: false, type: 'leaves_res' } }), true);
  assert.equal(s({ a: { read: false }, b: { read: false }, c: { read: false, type: 'leaves_res' } }), false, 'within 2 s: silent');
  p.tick(2100); assert.equal(s({ a: { read: false }, b: { read: false }, c: { read: false } }), false, 'c already seen: never twice');
  p.api.setMuted(true); const before = p.real().length;
  assert.equal(s({ d: { read: false, type: 'leaves_res' } }), false); assert.equal(p.real().length, before, 'muted: no sound even for important');
  assert.equal(JSON.stringify(p.api.keysOf(p.snap({ x: { read: false, type: 'leave_new' } }), true)), JSON.stringify(['x']), 'the key list itself is unchanged');
});

test('hidden test: a long press on the sound button shows 4 play buttons (each melody, even when muted) without toggling mute', () => {
  const p = load({ path: '/manager/' }); const box = new El('div'); const button = p.api.mountToggle(box);
  assert.equal(box.querySelector('.basma-sound-test'), null, 'hidden by default');
  button.fire('pointerdown'); p.tick(300); button.fire('pointerup'); button.click();
  assert.equal(box.querySelector('.basma-sound-test'), null, 'a short tap does not open it'); assert.equal(p.api.isMuted(), true, 'short tap still mutes');
  button.click(); assert.equal(p.api.isMuted(), false);
  button.fire('pointerdown'); p.tick(800); button.fire('pointerup'); button.click();
  const panel = box.querySelector('.basma-sound-test'); assert.ok(panel, 'long press opens it');
  assert.equal(p.api.isMuted(), false, 'the click after a long press does not mute');
  assert.equal(panel.children.length, 4); assert.equal(panel.parentNode, box);
  p.api.setMuted(true);
  const melodies = p.api.melodies();
  for (const play of panel.children) {
    const before = p.real().length; play.click();
    assert.equal(JSON.stringify(freqs(p.real().slice(before))), JSON.stringify(melodies[play.dataset.variant]), `${play.textContent} plays its melody even when muted`);
  }
  assert.equal(JSON.stringify(panel.children.map(b => b.dataset.variant)), JSON.stringify(['manager.normal', 'manager.important', 'employee.normal', 'employee.important']));
  button.fire('pointerdown'); p.tick(800); assert.equal(box.children.filter(c => c.className === 'basma-sound-test').length, 1, 'opened once only');
  const q = load(); const box2 = new El('div'); const b2 = q.api.mountToggle(box2); b2.fire('contextmenu', { preventDefault() {} });
  assert.ok(box2.querySelector('.basma-sound-test'), 'Android long press (contextmenu) also opens it');
  assert.equal(q.api.preview('nope'), false, 'unknown variant: nothing');
});
