'use strict';
// v6.16 (owner decision, 1 Dec 2026): the "missing check-in" excuse is RESTORED (reverses the 22 Nov decision for this
// case only). Approved -> present (excused), no deduction, payroll notice "attended with an excuse" + hours from the
// excuse time to the check-out. Rejected (no ledger event) -> absent and deducted. Other 22 Nov rules unchanged.
// The SAME rules file runs on the pages (public/assets) and on the server (functions/): both copies are tested.
const test = require('node:test'), assert = require('node:assert/strict');
const COPIES = { pages: require('../public/assets/report-model'), server: require('../functions/report-model') };
const employee = { name: 'أحمد', empId: '7', status: 'approved', warehouseId: 'w1', warehouseName: 'فرع', createdAt: Date.parse('2026-11-01') };
const settings = { weekendDays: [5], checkIn: { from: '08:00', to: '09:00' }, checkOut: { from: '09:00', to: '23:59' } }, warehouses = { w1: { name: 'فرع', active: true } };
const DAY = '2026-12-02'; // a work day under the v2 rules (from 2026-12-01)
const excused = (type, submittedAt, extra = {}) => ({ x: { empId: 'e1', type: 'excused', excuseType: type, timestamp: `${DAY}T10:00:00.000Z`, submittedAt, dateKey: DAY, warehouseId: 'w1', warehouseName: 'فرع', ...extra } });
const out = at => ({ o: { empId: 'e1', type: 'out', timestamp: at, dateKey: DAY, warehouseId: 'w1', warehouseName: 'فرع' } });
const day = (rm, records, date = DAY) => rm.build({ employees: { e1: employee }, records, leaves: {}, excuses: {}, settings, warehouses, today: '2026-12-31', from: date, to: date, warehouseId: 'all', timeZone: 'UTC' })[0];

for (const [name, rm] of Object.entries(COPIES)) {
  test(`${name}: approved missing-check-in excuse + check-out -> present (excused), hours from the excuse time`, () => {
    const r = day(rm, { ...excused('no_checkin', Date.parse(`${DAY}T09:30:00Z`)), ...out(`${DAY}T14:00:00.000Z`) });
    assert.equal(r.classification, 'excused'); assert.equal(r.statusLabel, 'انصرف (بعذر)'); assert.equal(r.checkInExcused, true);
    assert.equal(r.excuseMinutes, 270); assert.equal(r.excuseNote, 'حضر بعذر — 4.5 ساعة (من وقت العذر)');
  });
  test(`${name}: approved excuse, no check-out yet -> present (excused), hours unknown`, () => {
    const r = day(rm, excused('no_checkin', Date.parse(`${DAY}T09:30:00Z`)));
    assert.equal(r.classification, 'excused'); assert.equal(r.statusLabel, 'حاضر (بعذر)'); assert.equal(r.excuseMinutes, null);
    assert.equal(r.excuseNote, 'حضر بعذر — بلا انصراف (الساعات غير معروفة)');
  });
  test(`${name}: rejected excuse (no record) -> absent; v6.16.1 owner table row 3: approved no_both = excused; late check-in stays present`, () => {
    assert.equal(day(rm, {}).classification, 'absent');
    assert.equal(day(rm, excused('no_both', Date.parse(`${DAY}T09:30:00Z`))).classification, 'excused', 'v6.16.1 (owner, 1 Dec): approved no check-in AND no check-out (same day) = attended with an excuse');
    // v6.16.2: the late day also has a check-out (a forgotten check-out alone is now absent from 2 Dec; lateness still is not).
    const late = day(rm, { i: { empId: 'e1', type: 'in', timestamp: `${DAY}T08:40:00.000Z`, dateKey: DAY, warehouseId: 'w1', delayMins: 40 }, o: { empId: 'e1', type: 'out', timestamp: `${DAY}T16:00:00.000Z`, dateKey: DAY, warehouseId: 'w1' } });
    assert.equal(late.classification, 'present');
  });
  test(`${name}: old months keep the old rules (2026-11 no_both approved = excused, unchanged)`, () => {
    const nov = '2026-11-24', r = rm.build({ employees: { e1: employee }, records: { x: { empId: 'e1', type: 'excused', excuseType: 'no_both', timestamp: `${nov}T10:00:00Z`, dateKey: nov, warehouseId: 'w1' } }, leaves: {}, excuses: {}, settings, warehouses, today: '2026-12-31', from: nov, to: nov, warehouseId: 'all', timeZone: 'UTC' })[0];
    assert.equal(r.classification, 'excused');
  });
  test(`${name}: payroll v2: approved excuse = no deduction + notice and hours on the day; rejected = absent and deducted`, () => {
    const month = '2026-12', from = '2026-12-01', to = '2026-12-02', staff = { e1: employee }, salaries = { e1: { salary: 2600, deductionPercent: 100 } };
    const pay = records => { const rows = rm.build({ employees: staff, records, leaves: {}, excuses: {}, settings, warehouses, today: '2026-12-31', from, to, warehouseId: 'all', timeZone: 'UTC' }); return rm.payrollV2(rows, staff, salaries, { month, settings, warehouses, timeZone: 'UTC' }).rows[0]; };
    const presentDec1 = { p1: { empId: 'e1', type: 'in', timestamp: '2026-12-01T08:00:00Z', dateKey: '2026-12-01', warehouseId: 'w1' }, p2: { empId: 'e1', type: 'out', timestamp: '2026-12-01T16:00:00Z', dateKey: '2026-12-01', warehouseId: 'w1' } };
    const approved = pay({ ...presentDec1, ...excused('no_checkin', Date.parse(`${DAY}T09:30:00Z`)), ...out(`${DAY}T14:00:00.000Z`) });
    assert.equal(approved.absentDays, 0); assert.equal(approved.deduction, 0);
    const d2 = approved.days.find(d => d.date === DAY); assert.equal(d2.excuseNote, 'حضر بعذر — 4.5 ساعة (من وقت العذر)'); assert.equal(d2.excuseMinutes, 270);
    const rejected = pay(presentDec1);
    assert.equal(rejected.absentDays, 1); assert.ok(rejected.deduction > 0, 'deducted');
  });
}
