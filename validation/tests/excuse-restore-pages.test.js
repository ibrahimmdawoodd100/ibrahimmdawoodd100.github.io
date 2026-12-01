'use strict';
// v6.16 (owner decision, 1 Dec 2026): pages for the restored "missing check-in" excuse. REAL page code in node:vm.
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const { createDom, settle } = require('./fake-dom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const reports = require('../public/assets/report-model');
function employeeView({ versionAnswer, checkIn = null, windowIn = { from: '00:00', to: '00:01' } }) {
  const dom = createDom(); dom.Node.prototype.querySelector = function () { return this.__q || (this.__q = new dom.Node()); };
  const get = id => { let n = dom.byId.get(id); if (!n) { n = new dom.Node(); n.id = id; dom.byId.set(id, n); } return n; };
  const timeouts = [], calls = [];
  const day = '2026-12-01', home = { serverTime: Date.parse(`${day}T09:00:00Z`), date: day, employee: { name: 'م', status: 'approved', credId: 'c', warehouseId: 'w1' }, info: { timeZone: 'UTC', status: 'active' }, settings: { weekendDays: [], checkIn: windowIn, checkOut: { from: windowIn.to, to: '23:59' } }, warehouse: { name: 'ف' }, today: checkIn ? { dateKey: day, checkIn } : {}, onLeave: false, device: { status: 'approved' }, workDays: [0, 1, 2, 3, 4, 5, 6] };
  let refused = false;
  const context = { performance: { now: () => 0 }, BasmaReports: require('../public/assets/report-model'), BasmaClock: { ...require('../public/assets/attendance-clock'), controller: o => require('../public/assets/attendance-clock').controller({ ...o, timers: { setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {} } }) },
    document: { ...dom.document, getElementById: get, createTextNode: t => ({ textContent: t }), addEventListener() {}, visibilityState: 'visible' },
    Basma: { call: async (name, data) => { calls.push(data?.kind || name); if (name === 'employeeHome') { if (refused) throw Object.assign(new Error('غير مصرح'), { code: 'functions/permission-denied' }); return home; } if (data?.kind === 'version') return versionAnswer(() => { refused = true; }); return {}; }, timeout: p => p, trace() {}, clock: () => 0, appVersion: async () => '6.15' },
    DB: { ref: () => ({ orderByChild() { return this; }, equalTo() { return this; }, limitToLast() { return this; }, once: async () => ({ val: () => null }) }) },
    SERVER_TIME_OFFSET: 0, ACTIVATION_UID: 'e1', EMP: { id: 'e1' }, COMPANY_ID: 'c1', COMPANY_INFO: { timeZone: 'UTC' }, SETTINGS: {}, WAREHOUSE_GEO_ZONE: null, WAREHOUSE_SCHEDULE: null, GEO_ZONE_OK: null, GPS_DATA: { lat: null, lng: null },
    getDistanceMeters: () => 0, setProfileStatus() {}, loadNotifPage() {}, loadNotifBadge() {}, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, Date, Intl, JSON, Math, Number, Object, Promise, String, Array, Error };
  context.window = context; context.addEventListener = () => {}; context.dispatchEvent = () => {};
  for (const name of ['checkGeoZone', 'getGPS', 'checkHoliday', 'loadWinStatus', 'loadTodayStats', 'submitExcuse', 'loadHistory']) context[name] = () => {};
  dom.Node.prototype.closest = function (sel) { const cls = sel.replace('.', ''); for (let n = this; n; n = n.parent) if (n.className === cls) return n; return null; };
  dom.Node.prototype.insertBefore = function (child, ref) { child.parent = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? 0 : i, 0, child); if (child.id) dom.byId.set(child.id, child); for (const c of child.children || []) if (c.id) dom.byId.set(c.id, c); return child; };
  context.document.getElementById = id => (/^et0/.test(id) ? dom.byId.get(id) || null : get(id)); // like a browser: no element until it is added
  context.loadExcusePage = async () => { const group = new dom.Node(); group.className = 'radio-group'; const opt = new dom.Node(); const late = new dom.Node('input'); late.id = 'et1'; late.value = 'late'; opt.appendChild(late); group.appendChild(opt); dom.byId.set('et1', late); get('excuse-page').appendChild(group); context.__group = group; };
  vm.runInNewContext(read('public/assets/employee-views.js'), context);
  return { context, get, timeouts, calls };
}

test('employee excuse page: the check-in window has CLOSED and no check-in today -> the "missing check-in" option is offered (selected)', async () => {
  const v = employeeView({ versionAnswer: () => ({ value: 1 }), windowIn: { from: '07:00', to: '08:00' } }); // the test page time is 09:00
  await v.context.loadWinStatus(); await settle(10); await v.context.loadExcusePage();
  const opt = v.get('et0'); assert.equal(opt.value, 'no_checkin'); assert.equal(opt.checked, true);
  assert.match(v.get('et0-hint').textContent, /إذا وافق المدير تُفتح بصمة الانصراف/);
});
test('employee excuse page: window still OPEN, or already checked in -> no "missing check-in" option', async () => {
  for (const opts of [{ windowIn: { from: '08:00', to: '10:00' } }, { windowIn: { from: '07:00', to: '08:00' }, checkIn: '2026-12-01T07:30:00Z' }]) {
    const v = employeeView({ versionAnswer: () => ({ value: 1 }), ...opts });
    await v.context.loadWinStatus(); await settle(10); await v.context.loadExcusePage();
    assert.equal(v.context.document.getElementById('et0')?.value, undefined, JSON.stringify(opts));
  }
});
test('manager payroll (v2 month): an excused day shows the notice in the row and the note + hours in the day details', async () => {
  const nodes=new Map();
  class Node{
    constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.listeners={};this.value='';}
    set innerHTML(value){throw Error('Unexpected raw HTML');}
    appendChild(child){this.children.push(child);child.parentElement=this;if(child.id)nodes.set(child.id,child);return child;}
    append(...children){children.forEach(x=>this.appendChild(x));}
    replaceChildren(...children){this.children=[];this.append(...children);}
    addEventListener(type,fn){this.listeners[type]=fn;}
    remove(){if(this.id)nodes.delete(this.id);}
    get options(){return this.children;}
  }
  const ids=['ds-total','ds-present','ds-absent','ds-leave','dash-tbody','pr-wh','pr-emp','pr-month','pr-tbody','pr-stats','payroll-output','rep-from','rep-to','rep-wh','rep-emp','rep-tbody','rep-stats','report-output','daily-details-title','daily-details-body','daily-details-modal','daily-details-close'];
  for(const id of ids){const node=new Node();node.id=id;nodes.set(id,node);}
  const today=reports.dateAt(Date.now()),employee={name:'موظف <img src=x>',empId:'001',status:'approved',warehouseId:'w1',warehouseName:'الفرع'};
  for(const id of ['pr-wh','pr-emp','rep-wh','rep-emp'])nodes.get(id).value='all';
  for(const id of ['rep-from','rep-to'])nodes.get(id).value=today;nodes.get('pr-month').value=today.slice(0,7);
  const data={employees:{e1:employee},leaves:{},excuses:{},settings:{},privatePayroll:{e1:{salary:500,deductionPercent:100}}};
  // v6.16: the restored "missing check-in" excuse (approved) + a check-out = "انصرف (بعذر)" under the old AND the new rules (date-independent).
  const records={r1:{empId:'e1',type:'excused',excuseType:'no_checkin',timestamp:new Date().toISOString(),submittedAt:Date.now()-3600e3,dateKey:today,warehouseId:'w1',warehouseName:'الفرع'},r2:{empId:'e1',type:'out',timestamp:new Date().toISOString(),dateKey:today,warehouseId:'w1',warehouseName:'الفرع'}};
  const errors=[];
  const context={document:{getElementById:id=>nodes.get(id)||null,createElement:tag=>new Node(tag)},BasmaReports:reports,
    DB:{ref:location=>({orderByChild(){return this;},startAt(){return this;},startAfter(){return this;},endAt(){return this;},limitToFirst(){return this;},once:async()=>({val:()=>location==='.info/serverTimeOffset'?0:location.startsWith('privatePayroll/')?data.privatePayroll.e1:data[location.split('/').at(-1)]||null,forEach(){},numChildren:()=>0})})},
    Basma:{records:async()=>({val:()=>records}),call:async (name,args)=>name==='managerList'&&args?.kind==='payrollMonth'?{month:args.month,frozen:false,parts:1,missing:[],rows:[{employeeId:'e1',name:'موظف',empId:'001',salary:500,due:500,deductPct:100,absentDays:0,workingDays:1,employedDays:1,deduction:0,net:500,days:[{date:today,statusLabel:'انصرف (بعذر)',delayMins:0,excuseNote:'حضر بعذر — 4.5 ساعة (من وقت العذر)',excuseMinutes:270}]}]}:name==='managerList'&&args?.kind==='payrollAll'?{items:data.privatePayroll}:name==='managerList'&&args?.kind==='payrollMonth'?(()=>{/* months from RULES_FROM: the server computes with the SAME rules file */const [y,m]=args.month.split('-').map(Number),last=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10),to=last<today?last:today,rows=reports.build({records,employees:data.employees,leaves:{},excuses:{},settings:{},warehouses:{w1:{name:'الفرع',active:true}},from:`${args.month}-01`,to,timeZone:'UTC',today});const r=reports.payrollV2(rows,data.employees,data.privatePayroll,{month:args.month,settings:{},warehouses:{w1:{name:'الفرع',active:true}},timeZone:'UTC'});return {month:args.month,rows:r.rows,missing:[],frozen:false,parts:1};})():name==='managerRecords'?{records,leaves:data.leaves,excuses:data.excuses}:name==='managerHome'?{date:today,serverTime:Date.now(),info:{timeZone:'UTC'},employees:data.employees,records,leaves:data.leaves,excuses:data.excuses,settings:data.settings,warehouses:{w1:{name:'الفرع',active:true}}}:{ok:true},clock:()=>Date.now(),trace(){},timeout:promise=>promise},
    BasmaManagerData:require('../public/assets/manager-data'),window:{addEventListener(){}},setInterval(){},COMPANY_ID:'c1',COMPANY_INFO:{timeZone:'UTC'},ALL_EMPLOYEES:{e1:employee},ALL_WAREHOUSES:{w1:{name:'الفرع',active:true}},dashWHFilter:'all',attStatusFilter:'all',reportData:[],payrollData:{},adminNotifBadgeListener:null,pageLoaders:{dash:()=>{throw Error('stale navigation');}},
    showToast:message=>errors.push(message),showLoading(){},hideLoading(){},loadAllData:async()=>{},closeEmpModal(){},Date,Intl};
  for(const name of ['loadDashboard','loadAttendance','generateReport','showEmpModal','saveEmpSalary','loadAdminNotifBadge','loadLocReview','approveLocation','rejectLocation','answerBypass'])context[name]=async()=>{};
  vm.runInNewContext(read('public/assets/manager-views.js'),context);
  context.BasmaReports={...reports,RULES_FROM:'2000-01-01'}; // the month is treated as a v2 month (server payroll)
  nodes.get('pr-month').value='2026-12';
  await context.calculatePayroll();
  const row=nodes.get('pr-tbody').children[0];
  assert.match(row.children[7].textContent,/⚠️ حضور بعذر: 1/);
  row.listeners.click();
  const cells=JSON.stringify(nodes.get('daily-details-body').children.map(r=>r.children.map(c=>c.textContent)));
  assert.match(cells,/انصرف \(بعذر\) — حضر بعذر — 4.5 ساعة \(من وقت العذر\)/); assert.match(cells,/4\.50/);
});
