'use strict';
// v6.17.4 (owner, 6 Dec 2026, A2): the browser test allows EXACTLY two direct reads (own marker + .info/connected).
// These must-fail cases prove that any third read, a read of any other path, another company's marker, a one-off get or
// any write is still reported.
const test = require('node:test'), assert = require('node:assert/strict');
const { traceIssues, frameIssues, parseFrame, traceStep, markerPath } = require('./e2e-direct-reads');
const CID = 'e2e-co';
test('the two allowed direct reads produce no finding (also when re-attached after the page was hidden)', () => {
  assert.deepEqual(traceIssues([traceStep(markerPath(CID)), traceStep('.info/connected'), traceStep(markerPath(CID))], CID), []);
  assert.deepEqual(frameIssues([{ a: 'q', p: markerPath(CID) }, { a: 'n', p: markerPath(CID) }, { a: 'q', p: markerPath(CID) }], CID), []);
});
test('MUST FAIL: a third direct read is reported, next to the two allowed ones', () => {
  const steps = [traceStep(markerPath(CID)), traceStep('.info/connected'), traceStep(`companies/${CID}/employees`)];
  assert.equal(traceIssues(steps, CID).length, 1);
  assert.equal(frameIssues([{ a: 'q', p: markerPath(CID) }, { a: 'q', p: `companies/${CID}/employees` }], CID).length, 1);
});
test('MUST FAIL: any other path is reported (settings, info, records, another company, root, payroll)', () => {
  for (const p of [`companies/${CID}/settings`, `companies/${CID}/info`, `companies/${CID}/records`, markerPath('other-co'), '', 'privatePayroll/e2e-co', '.info/serverTimeOffset']) {
    assert.equal(traceIssues([traceStep(p)], CID).length, 1, `trace: ${p}`);
    assert.equal(frameIssues([{ a: 'q', p }], CID).length, 1, `frame: ${p}`);
  }
});
test('MUST FAIL: a path that only STARTS like the marker (the trace is cut at 60 characters) is caught by the frame check', () => {
  const look = `companies/${CID}/settings/liveAtX`;
  assert.equal(frameIssues([{ a: 'q', p: look }], CID).length, 1);
  assert.equal(frameIssues([{ a: 'q', p: `${markerPath(CID)}/child` }], CID).length, 1);
});
test('MUST FAIL: a one-off read (get) or any write of the marker is reported; only listening is allowed', () => {
  for (const a of ['g', 'p', 'm', 'o', 'om', 'oc', 'on']) assert.equal(frameIssues([{ a, p: markerPath(CID) }], CID).length, 1, a);
});
test('frame parser: data messages are checked (leading slash removed); auth, stats and keep-alive are not data', () => {
  assert.deepEqual(parseFrame(JSON.stringify({ t: 'd', d: { r: 3, a: 'q', b: { p: '/companies/e2e-co/settings/liveAt', h: '' } } })), { a: 'q', p: markerPath(CID) });
  assert.deepEqual(parseFrame(JSON.stringify({ t: 'd', d: { r: 4, a: 'p', b: { p: '/x', d: 1 } } })), { a: 'p', p: 'x' });
  assert.equal(parseFrame(JSON.stringify({ t: 'd', d: { r: 1, a: 'auth', b: { cred: 'x' } } })), null);
  assert.equal(parseFrame(JSON.stringify({ t: 'd', d: { r: 2, a: 's', b: {} } })), null);
  assert.equal(parseFrame('0'), null);
});
