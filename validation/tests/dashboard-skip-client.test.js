'use strict';
// v6.14 (owner, 30 Nov 2026): the dashboard refresh sends its fingerprint and keeps its copy on "unchanged"; the
// manual ↻ button and any change made from this phone always load everything. Runs the REAL manager-views.js in vm.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const reports=require('../public/assets/report-model');
async function page(){
  const sent=[],winListeners={},intervals=[];let homeAnswer=()=>({});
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
    Basma:{records:async()=>({val:()=>records}),call:async (name,args)=>name==='managerList'&&args?.kind==='payrollAll'?{items:data.privatePayroll}:name==='managerRecords'?{records,leaves:data.leaves,excuses:data.excuses}:name==='managerHome'?(sent.push(args||{}),homeAnswer(args||{})):{ok:true},clock:()=>Date.now(),trace(){},timeout:promise=>promise},
    BasmaManagerData:require('../public/assets/manager-data'),window:{addEventListener(type,fn){(winListeners[type]=winListeners[type]||[]).push(fn);},dispatchEvent(){}},setInterval(fn,ms){intervals.push({fn,ms});},COMPANY_ID:'c1',COMPANY_INFO:{timeZone:'UTC'},ALL_EMPLOYEES:{e1:employee},ALL_WAREHOUSES:{w1:{name:'الفرع',active:true}},dashWHFilter:'all',attStatusFilter:'all',reportData:[],payrollData:{},adminNotifBadgeListener:null,pageLoaders:{},currentPage:'dash',
    showToast:message=>errors.push(message),showLoading(){},hideLoading(){},loadAllData:async()=>{},closeEmpModal(){},Date,Intl};
  for(const name of ['loadAttendance','generateReport','calculatePayroll','showEmpModal','saveEmpSalary','loadAdminNotifBadge','loadLocReview','approveLocation','rejectLocation','answerBypass'])context[name]=async()=>{};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/assets/manager-views.js'),'utf8'),context);
  const full=token=>({date:today,serverTime:Date.now(),info:{timeZone:'UTC'},employees:data.employees,records,leaves:data.leaves,excuses:data.excuses,settings:data.settings,warehouses:{w1:{name:'الفرع',active:true}},badges:{leaves:[],excuses:[],assigned:[],started:[],unread:[],devices:[]},dashToken:token});
  return {context,nodes,sent,winListeners,intervals,errors,full,setAnswer:fn=>{homeAnswer=fn;}};
}
test('refresh sends the fingerprint; "unchanged" keeps the shown table and asks for nothing more',async()=>{
  const p=await page();p.setAnswer(()=>p.full('T1'));
  await p.context.loadDashboard();
  assert.deepEqual({...p.sent[0]},{},'first open: no fingerprint');assert.equal(p.nodes.get('ds-present').textContent,1);
  p.setAnswer(args=>args.dash?.token==='T1'?{unchanged:true,dashToken:'T1',serverTime:Date.now(),date:p.full().date,info:{timeZone:'UTC'},badges:p.full().badges}:p.full('T2'));
  await p.context.loadDashboard();
  assert.equal(p.sent[1].dash.token,'T1','refresh sends the fingerprint');assert.equal(p.sent.length,2,'one call only');
  assert.equal(p.nodes.get('ds-present').textContent,1,'the table is kept');assert.equal(p.nodes.get('dash-tbody').children[0].children[3].textContent,'انصرف (بعذر)');
  assert.deepEqual(p.errors,[]);
});
test('the manual ↻ button loads everything (no fingerprint), even within 15 s',async()=>{
  const p=await page();p.setAnswer(()=>p.full('T1'));
  await p.context.loadDashboard();await p.context.refreshCurrentPage();
  assert.equal(p.sent.length,2);assert.equal(p.sent[1].dash,undefined,'no fingerprint = full data');
});
test('a change made from this phone: the next refresh loads everything',async()=>{
  const p=await page();p.setAnswer(()=>p.full('T1'));
  await p.context.loadDashboard();
  for(const fn of p.winListeners['basma-manager-mutated']||[])fn();
  await p.context.loadDashboard();
  assert.equal(p.sent[1].dash,undefined);
});
test('"unchanged" without a copy on this page (should not happen): loads everything at once',async()=>{
  const p=await page();let n=0;p.setAnswer(()=>(++n===1?{unchanged:true,dashToken:'T9',badges:p.full().badges}:p.full('T1')));
  await p.context.loadDashboard();
  assert.equal(p.sent.length,2,'asked again for everything');assert.equal(p.nodes.get('ds-present').textContent,1);
});
// v6.17.1 (owner, 4 Dec 2026): a refresh asks for only the changes and merges them into the copy on this phone.
test('delta: the refresh sends its cursor; only the changes come and are merged (staff list kept)',async()=>{
  const p=await page();p.setAnswer(()=>({...p.full('T1'),since:1000,dashHour:7,dashVersion:'v1'}));
  await p.context.loadDashboard();
  const base=p.full('T2');
  p.setAnswer(()=>({delta:true,date:base.date,serverTime:Date.now(),info:base.info,settings:base.settings,warehouses:base.warehouses,leaves:{},excuses:{},badges:base.badges,records:{r9:{empId:'e1',type:'in',timestamp:new Date().toISOString(),dateKey:base.date,warehouseId:'w1',warehouseName:'الفرع'}},dashToken:'T2',since:2000,dashHour:7,dashVersion:'v1'}));
  await p.context.loadDashboard();
  assert.deepEqual({...p.sent[1].dash},{token:'T1',since:1000,date:base.date,hour:7,dashVersion:'v1'},'cursor sent');
  assert.equal(p.nodes.get('ds-total').textContent,1,'staff list kept (not in the delta)');
  assert.equal(p.nodes.get('dash-tbody').children.length,1,'the employee row is still drawn');
  p.setAnswer(()=>({unchanged:true,dashToken:'T2',serverTime:Date.now(),date:base.date,info:base.info,badges:base.badges,since:3000,dashHour:7,dashVersion:'v1'}));
  await p.context.loadDashboard();
  assert.equal(p.sent[2].dash.since,2000,'next refresh uses the cursor of the merged answer');assert.equal(p.sent[2].dash.token,'T2');
  assert.deepEqual(p.errors,[]);
});
test('delta for another date (should not happen): loads everything at once',async()=>{
  const p=await page();p.setAnswer(()=>({...p.full('T1'),since:1000,dashHour:7,dashVersion:null}));
  await p.context.loadDashboard();let n=0;
  p.setAnswer(()=>(++n===1?{delta:true,date:'1999-01-01',records:{},dashToken:'T5',badges:p.full().badges}:p.full('T6')));
  await p.context.loadDashboard();
  assert.equal(p.sent.length,3);assert.equal(p.sent[2].dash,undefined,'full reload');assert.equal(p.nodes.get('ds-present').textContent,1);
});
// v6.17.2b (owner, 5 Dec 2026): automatic dashboard refresh every 20 minutes (was 10); paused while the page is hidden;
// opening the page and the manual ↻ button still load at once.
test('automatic refresh: every 20 minutes, nothing while hidden, one dashboard request when visible',async()=>{
  const p=await page();p.setAnswer(()=>p.full('T1'));
  const auto=p.intervals.filter(i=>i.ms>=60000);
  assert.deepEqual(auto.map(i=>i.ms),[1200000],'exactly one automatic refresh timer, 20 minutes');
  await p.context.loadDashboard();assert.equal(p.sent.length,1,'opening the page loads at once');
  p.context.currentPage='dash';p.context.document.visibilityState='hidden';
  auto[0].fn();await new Promise(r=>setTimeout(r,0));
  assert.equal(p.sent.length,1,'hidden page: no request');
  const real=Date;p.context.Date=class extends real{static now(){return real.now()+1200000;}}; // 20 minutes later
  p.context.document.visibilityState='visible';
  auto[0].fn();await new Promise(r=>setTimeout(r,0));await new Promise(r=>setTimeout(r,0));
  assert.equal(p.sent.length,2,'visible page: one refresh request');
  await p.context.refreshCurrentPage();assert.equal(p.sent.length,3,'the manual ↻ button still loads');assert.equal(p.sent[2].dash,undefined,'↻ = everything');
});
