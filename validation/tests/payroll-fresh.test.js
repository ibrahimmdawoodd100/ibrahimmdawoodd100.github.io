'use strict';
// v6.16 (owner, 1 Dec 2026): opening the payroll screen for a month that is NOT closed syncs the phone's copy first (one small
// call), even right after another sync; recalculating on the same screen and closed months add no extra call. Real page code.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const reports=require('../public/assets/report-model');
async function page(){
  const syncs=[];
  const store={persist:async()=>true,unlockOffline:async()=>true,meta:async()=>({lastOpenAt:0}),sync:async(o)=>{syncs.push(o);},range:async()=>({}),saveSnapshot:async()=>{}};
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
    Basma:{records:async()=>({val:()=>records}),call:async (name,args)=>name==='managerList'&&args?.kind==='payrollAll'?{items:data.privatePayroll}:name==='managerList'&&args?.kind==='payrollMonth'?(()=>{/* months from RULES_FROM: the server computes with the SAME rules file */const [y,m]=args.month.split('-').map(Number),last=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10),to=last<today?last:today,rows=reports.build({records,employees:data.employees,leaves:{},excuses:{},settings:{},warehouses:{w1:{name:'الفرع',active:true}},from:`${args.month}-01`,to,timeZone:'UTC',today});const r=reports.payrollV2(rows,data.employees,data.privatePayroll,{month:args.month,settings:{},warehouses:{w1:{name:'الفرع',active:true}},timeZone:'UTC'});return {month:args.month,rows:r.rows,missing:[],frozen:false,parts:1};})():name==='managerRecords'?{records,leaves:data.leaves,excuses:data.excuses}:name==='managerHome'?{date:today,serverTime:Date.now(),info:{timeZone:'UTC'},employees:data.employees,records,leaves:data.leaves,excuses:data.excuses,settings:data.settings,warehouses:{w1:{name:'الفرع',active:true}}}:{ok:true},clock:()=>Date.now(),trace(){},timeout:promise=>promise},
    BasmaManagerData:require('../public/assets/manager-data'),window:{addEventListener(){},indexedDB:{},crypto:{subtle:{}},BasmaLocal:{create:()=>store}},setInterval(){},COMPANY_ID:'c1',COMPANY_INFO:{timeZone:'UTC'},ALL_EMPLOYEES:{e1:employee},ALL_WAREHOUSES:{w1:{name:'الفرع',active:true}},dashWHFilter:'all',attStatusFilter:'all',reportData:[],payrollData:{},adminNotifBadgeListener:null,pageLoaders:{dash:()=>{throw Error('stale navigation');}},
    showToast:message=>errors.push(message),showLoading(){},hideLoading(){},loadAllData:async()=>{},closeEmpModal(){},Date,Intl};
  for(const name of ['loadDashboard','loadAttendance','generateReport','calculatePayroll','showEmpModal','saveEmpSalary','loadAdminNotifBadge','loadLocReview','approveLocation','rejectLocation','answerBypass'])context[name]=async()=>{};
  context.indexedDB=context.window.indexedDB;context.crypto=context.window.crypto;context.BasmaLocal=context.window.BasmaLocal;
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/assets/manager-views.js'),'utf8'),context);
  const local=vm.runInContext('localData',context);
  return {context,syncs,local,today};
}
test('payroll screen opens (month not closed): one forced sync even within 2 minutes; same-screen recalculation: none',async()=>{
  const p=await page();
  await p.local.open(); assert.equal(p.syncs.length,1,'the page opened earlier (one sync)');
  p.context.pageLoaders.payroll();
  const month=p.today.slice(0,7);
  await p.context.devicePayroll(month,`${month}-01`,p.today);
  assert.equal(p.syncs.length,2,'opening the payroll screen pulled the new changes first');
  await p.context.devicePayroll(month,`${month}-01`,p.today);
  assert.equal(p.syncs.length,2,'recalculating on the same screen: no extra call');
});
test('a closed month: no forced sync when the payroll screen opens',async()=>{
  const p=await page();
  await p.local.open(); p.context.pageLoaders.payroll();
  await p.context.devicePayroll('2026-10','2026-10-01','2026-10-31');
  assert.equal(p.syncs.length,1,'closed month: no extra call');
});
