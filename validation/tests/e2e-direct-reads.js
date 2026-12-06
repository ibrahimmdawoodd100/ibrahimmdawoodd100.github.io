'use strict';
// v6.17.4 (owner, 6 Dec 2026, decision A2): the pages still make NO direct database access, with exactly TWO exceptions on
// the manager page: listening to companies/{own company}/settings/liveAt (a bare time) and to .info/connected. Everything
// else stays a finding. Two independent checks, both strict:
//  1) the "unrouted" trace core.js writes (same text, same masking, same 60-character cut as core.js);
//  2) the realtime frames the browser really sends (full path, not cut): only listen/unlisten of the marker itself.
const PREFIX = 'قراءة/كتابة مباشرة غير محوّلة: ';
const mask = p => String(p).replace(/\/[A-Za-z0-9_-]{12,}/g, '/…'); // as core.js serverDb realRef()
const traceStep = p => (PREFIX + mask(p)).slice(0, 60);             // as core.js trace()
const markerPath = cid => `companies/${cid}/settings/liveAt`;
const ALLOWED = cid => [markerPath(cid), '.info/connected'];
function traceIssues(steps, cid) {
  const ok = new Set(ALLOWED(cid).map(traceStep));
  return steps.filter(s => !ok.has(s)).map(s => `direct database access: ${s}`);
}
// Realtime protocol data messages sent by the browser: {t:'d', d:{a:<action>, b:{p:<path>}}}. Auth/stats are not data.
const DATA_ACTIONS = new Set(['q', 'n', 'g', 'p', 'm', 'o', 'om', 'oc', 'on']);
function parseFrame(payload) {
  try { const m = JSON.parse(String(payload)); if (m?.t !== 'd' || !DATA_ACTIONS.has(m.d?.a)) return null; return { a: m.d.a, p: String(m.d.b?.p ?? '').replace(/^\/+/, '') }; }
  catch { return null; } // not JSON = not a data message (e.g. keep-alive "0"): nothing to check
}
function frameIssues(frames, cid) {
  return frames.filter(f => !((f.a === 'q' || f.a === 'n') && f.p === markerPath(cid))).map(f => `realtime ${f.a} ${f.p}`);
}
module.exports = { traceIssues, frameIssues, parseFrame, traceStep, markerPath };
