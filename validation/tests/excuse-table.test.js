'use strict';
// v6.16.1 (owner table, 1 Dec 2026). The SAME rules file runs on the pages and on the server: both copies are tested.
//  row 2  checked in, no check-out: "no check-out" excuse. Approved -> attended with an excuse + hours; rejected -> absent, deducted.
//  row 3  no check-in and no check-out (same day): approved -> attended with an excuse; rejected -> absent, deducted.
//  live   today, after the check-out time, checked in without check-out -> "لم يسجل انصرافًا" (still present, no deduction).
const test = require('node:test'), assert = require('node:assert/strict');
const COPIES = { pages: require('../public/assets/report-model'), server: require('../functions/report-model') };
const employee = { name: 'أحمد', empId: '7', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', createdAt: Date.parse('2026-11-01') };
const settings = { weekendDays: [5], checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '09:00', to: '17:00' } }, warehouses = { w1: { name: 'فرع', active: true } };
const DAY = '2026-12-02', T = h => `${DAY}T${h}:00.000Z`;
const rec = (id, type, extra = {}) => ({ [id]: { empId: 'e1', type, timestamp: T('08:30'), dateKey: DAY, warehouseId: 'w1', warehouseName: 'فرع', ...extra } });
const excuse = (type, status) => ({ x1: { empId: 'e1', type, date: DAY, status, createdAt: Date.parse(T('17:30')) } });
const day = (rm, records, { excuses = {}, today = '2026-12-31', now } = {}) => rm.build({ employees: { e1: employee }, records, leaves: {}, excuses, settings, warehouses, today, from: DAY, to: DAY, warehouseId: 'all', timeZone: 'UTC', now })[0];
const pay = (rm, records, excuses = {}) => { const rows = rm.build({ employees: { e1: employee }, records, leaves: {}, excuses, settings, warehouses, today: '2026-12-31', from: DAY, to: DAY, warehouseId: 'all', timeZone: 'UTC' }); return rm.payrollV2(rows, { e1: employee }, { e1: { salary: 2600, deductionPercent: 100 } }, { month: '2026-12', settings, warehouses, timeZone: 'UTC' }).rows[0]; };

for (const [name, rm] of Object.entries(COPIES)) {
  test(`${name}: row 2 approved "no check-out" + check-out after approval -> attended with excuse, hours check-in -> check-out`, () => {
    const r = day(rm, { ...rec('i', 'in', { timestamp: T('08:30') }), ...rec('x', 'excused', { excuseType: 'no_checkout', timestamp: T('17:40'), submittedAt: Date.parse(T('17:30')) }), ...rec('o', 'out', { timestamp: T('18:00') }) });
    assert.equal(r.classification, 'excused'); assert.equal(r.statusLabel, 'انصرف (بعذر)'); assert.equal(r.excuseMinutes, 570);
    assert.equal(r.excuseNote, 'حضر بعذر — 9.5 ساعة (من الحضور حتى الانصراف)');
  });
  test(`${name}: row 2 approved, no check-out recorded -> attended with excuse, hours unknown, no deduction`, () => {
    const records = { ...rec('i', 'in'), ...rec('x', 'excused', { excuseType: 'no_checkout', timestamp: T('17:40'), submittedAt: Date.parse(T('17:30')) }) };
    const r = day(rm, records); assert.equal(r.classification, 'excused'); assert.match(r.excuseNote, /الساعات غير معروفة/);
    assert.equal(pay(rm, records).deduction, 0);
  });
  test(`${name}: row 2 rejected -> absent and deducted (a forgotten check-out WITHOUT any excuse stays present, no deduction)`, () => {
    const records = rec('i', 'in');
    const r = day(rm, records, { excuses: excuse('no_checkout', 'rejected') });
    assert.equal(r.classification, 'absent'); assert.match(r.statusLabel, /غائب/); assert.ok(pay(rm, records, excuse('no_checkout', 'rejected')).deduction > 0);
    const none = day(rm, records); assert.equal(none.classification, 'present'); assert.equal(none.statusLabel, 'لم يسجل انصرافًا'); assert.equal(pay(rm, records).deduction, 0);
  });
  test(`${name}: row 3 approved "no check-in and no check-out" -> attended with excuse, no deduction; rejected (no record) -> absent, deducted`, () => {
    const records = rec('x', 'excused', { excuseType: 'no_both', timestamp: T('17:40'), submittedAt: Date.parse(T('17:30')) });
    const r = day(rm, records); assert.equal(r.classification, 'excused'); assert.equal(r.statusLabel, 'حاضر (بعذر)'); assert.match(r.excuseNote, /^حضر بعذر/);
    assert.equal(pay(rm, records).deduction, 0); assert.ok(pay(rm, {}).deduction > 0);
  });
  test(`${name}: live board today: checked in, no check-out -> "حاضر" before the check-out time ends, "لم يسجل انصرافًا" after it (no deduction)`, () => {
    const records = rec('i', 'in');
    assert.equal(day(rm, records, { today: DAY, now: Date.parse(T('16:30')) }).statusLabel, 'حاضر');
    const after = day(rm, records, { today: DAY, now: Date.parse(T('17:30')) });
    assert.equal(after.statusLabel, 'لم يسجل انصرافًا'); assert.equal(after.noCheckout, true); assert.equal(after.classification, 'present');
  });
}
