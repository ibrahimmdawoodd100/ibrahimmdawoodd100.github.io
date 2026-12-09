'use strict';
// v6.17.4 (owner, 6 Dec 2026): the manager page updates when something happens, not on a timer. The server moves
// companies/{cid}/settings/liveAt (a time only); the page listens to that ONE value and asks for the delta refresh:
// first change after a quiet time within 3 s, then at most one refresh per 60 s; changes the last refresh already covered
// ask nothing; the 20-minute timer runs only while the listener is not connected; hidden page = listener off.
// Runs the REAL manager-views.js in vm with fake timers, a fake clock and a fake realtime database.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const reports=require('../public/assets/report-model');
const MARK='companies/c1/settings/liveAt';
function page(){
  let offset=0;const real=Date;class FakeDate extends real{constructor(...a){super(...(a.length?a:[real.now()+offset]));}static now(){return real.now()+offset;}}
  const sent=[],winListeners={},docListeners={},timers=[],listeners=[],offs=[];let serial=0,homeAnswer=()=>({});
  const nodes=new Map();
  class Node{constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.listeners={};this.value='';}
    set innerHTML(v){throw Error('Unexpected raw HTML');}
    appendChild(c){this.children.push(c);c.parentElement=this;if(c.id)nodes.set(c.id,c);return c;}
    append(...c){c.forEach(x=>this.appendChild(x));} replaceChildren(...c){this.children=[];this.append(...c);}
    addEventListener(t,fn){this.listeners[t]=fn;} remove(){if(this.id)nodes.delete(this.id);} get options(){return this.children;}}
  for(const id of ['ds-total','ds-present','ds-absent','ds-leave','dash-tbody','pr-wh','pr-emp','pr-month','pr-tbody','pr-stats','payroll-output','rep-from','rep-to','rep-wh','rep-emp','rep-tbody','rep-stats','report-output','daily-details-title','daily-details-body','daily-details-modal','daily-details-close']){const n=new Node();n.id=id;nodes.set(id,n);}
  const today=reports.dateAt(real.now()),employee={name:'موظف',empId:'001',status:'approved',warehouseId:'w1',warehouseName:'الفرع'};
  const document={visibilityState:'visible',getElementById:id=>nodes.get(id)||null,createElement:t=>new Node(t),addEventListener(t,fn){(docListeners[t]=docListeners[t]||[]).push(fn);}};
  const ref=location=>({orderByChild(){return this;},equalTo(){return this;},startAt(){return this;},limitToFirst(){return this;},
    once:async()=>({val:()=>null,forEach(){},numChildren:()=>0}),
    on(type,fn,cancel){listeners.push({path:location,fn,cancel});return fn;},
    off(type,fn){offs.push(location);const i=listeners.findIndex(l=>l.path===location&&l.fn===fn);if(i>=0)listeners.splice(i,1);}});
  const timer=(kind)=>(fn,ms)=>{const t={id:++serial,kind,fn,ms,cleared:false};timers.push(t);return t.id;};
  const clear=id=>{const t=timers.find(x=>x.id===id);if(t)t.cleared=true;};
  const context={document,BasmaReports:reports,DB:{ref},
    Basma:{records:async()=>({val:()=>({})}),call:async(name,args)=>name==='managerHome'?(sent.push(args||{}),homeAnswer(args||{})):{ok:true},clock:()=>real.now(),trace(){},timeout:p=>p},
    BasmaManagerData:require('../public/assets/manager-data'),window:{addEventListener(t,fn){(winListeners[t]=winListeners[t]||[]).push(fn);},dispatchEvent(){}},
    setTimeout:timer('timeout'),clearTimeout:clear,setInterval:timer('interval'),clearInterval:clear,
    COMPANY_ID:'c1',COMPANY_INFO:{timeZone:'UTC'},ALL_EMPLOYEES:{e1:employee},ALL_WAREHOUSES:{w1:{name:'الفرع',active:true}},dashWHFilter:'all',attStatusFilter:'all',reportData:[],payrollData:{},adminNotifBadgeListener:null,pageLoaders:{},currentPage:'dash',
    showToast(){},showLoading(){},hideLoading(){},loadAllData:async()=>{},closeEmpModal(){},Date:FakeDate,Intl};
  for(const name of ['loadAttendance','generateReport','calculatePayroll','showEmpModal','saveEmpSalary','loadAdminNotifBadge','loadLocReview','approveLocation','rejectLocation','answerBypass'])context[name]=async()=>{};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/assets/manager-views.js'),'utf8'),context);
  const full=()=>({date:today,serverTime:FakeDate.now(),info:{timeZone:'UTC'},employees:{e1:employee},records:{},leaves:{},excuses:{},settings:{},warehouses:{w1:{name:'الفرع',active:true}},badges:{leaves:[],excuses:[],assigned:[],started:[],unread:[],devices:[]},dashToken:'T'+sent.length,since:FakeDate.now(),dashHour:Math.floor(FakeDate.now()/3600000),dashVersion:'v1'});
  homeAnswer=full;
  const live=()=>timers.filter(t=>!t.cleared);
  const tick=()=>new Promise(r=>setImmediate(r));
  return {context,sent,timers,listeners,offs,document,docListeners,
    later:ms=>{offset+=ms;},now:()=>FakeDate.now(),
    activeIntervals:()=>live().filter(t=>t.kind==='interval'),pending:()=>live().filter(t=>t.kind==='timeout'),
    run:async t=>{t.cleared=true;t.fn();await tick();await tick();},
    emit:async(path,value)=>{for(const l of listeners.filter(l=>l.path===path))l.fn({val:()=>value});await tick();},
    refuse:async path=>{for(const l of listeners.filter(l=>l.path===path))l.cancel?.({code:'PERMISSION_DENIED'});await tick();},
    visibility:async state=>{document.visibilityState=state;for(const fn of docListeners.visibilitychange||[])fn();await tick();await tick();},
    arm:async function(){const a=this.pending().find(t=>t.ms===3000);assert.ok(a,'listener start is scheduled 3 s after opening');await this.run(a);}};
}
const paths=p=>p.listeners.map(l=>l.path).sort();

test('no listener during opening; it starts 3 s later on exactly ONE marker value; connected = no 20-minute timer',async()=>{
  const p=page();await p.context.loadDashboard();
  assert.deepEqual(p.listeners,[],'opening: no realtime listener (v5.11 rule kept)');
  assert.deepEqual(p.activeIntervals().map(t=>t.ms),[1200000],'until the listener is connected the 20-minute fallback is on');
  await p.arm();
  assert.deepEqual(paths(p),['.info/connected',MARK],'only the marker value and the connection state are watched');
  await p.emit('.info/connected',true);
  assert.deepEqual(p.activeIntervals(),[],'listener healthy: the 20-minute timer is removed');
  await p.emit(MARK,p.now()-60000);
  assert.deepEqual(p.pending(),[],'a marker the opening already covered asks for nothing');assert.equal(p.sent.length,1);
});
test('first change after a quiet time refreshes within 3 s (delta); a burst gives ONE refresh; then at most one per 60 s',async()=>{
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);await p.emit(MARK,p.now()-60000);
  p.later(5*60000); // quiet for 5 minutes
  await p.emit(MARK,p.now());await p.emit(MARK,p.now()+1);await p.emit(MARK,p.now()+2);
  assert.deepEqual(p.pending().map(t=>t.ms),[3000],'one refresh, within 3 s, for the whole burst');
  p.later(3000);await p.run(p.pending()[0]);
  assert.equal(p.sent.length,2,'one request');assert.ok(p.sent[1].dash?.token&&Number.isFinite(p.sent[1].dash.since),'it is the existing delta refresh (fingerprint + cursor sent)');
  p.later(1000);await p.emit(MARK,p.now());await p.emit(MARK,p.now()+5);
  const wait=p.pending().map(t=>t.ms);assert.equal(wait.length,1,'still one waiting refresh');
  assert.ok(wait[0]>=58000&&wait[0]<=60000,`next refresh waits for the 60 s gap (got ${wait[0]})`);
  p.later(wait[0]);await p.run(p.pending()[0]);assert.equal(p.sent.length,3);
});
test('quiet time: no request at all, however long (no periodic refresh while connected)',async()=>{
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);
  p.later(3*3600000);await p.emit(MARK,p.now()-4*3600000);
  assert.deepEqual(p.pending(),[]);assert.deepEqual(p.activeIntervals(),[]);assert.equal(p.sent.length,1);
});
test('connection lost: the 20-minute fallback comes back; connection back: it is removed again',async()=>{
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);
  await p.emit('.info/connected',false);
  assert.deepEqual(p.activeIntervals().map(t=>t.ms),[1200000],'fallback on while disconnected');
  p.later(1200000);await p.run(p.activeIntervals()[0]);assert.equal(p.sent.length,2,'the fallback refreshes');
  await p.emit('.info/connected',true);assert.deepEqual(p.activeIntervals(),[],'fallback off when connected');
});
test('listener refused (e.g. permission): the 20-minute fallback stays on',async()=>{
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);
  await p.refuse(MARK);assert.deepEqual(p.activeIntervals().map(t=>t.ms),[1200000]);
});
test('hidden page: listener off, nothing waits, no timer; back: listener again and a missed change is caught up',async()=>{
  // v7.0a: made deterministic. Before, the marker sent on return sat exactly on the "already covered" boundary of the
  // return refresh (same millisecond -> covered), so the result depended on whether 1 ms of real time passed (failed once
  // in CI, and always with a frozen clock, on the old code too). Now: a live refresh runs, a NEWER change arrives, the
  // page is hidden and back within 15 s (the return refresh is skipped), so ONLY the listener can catch the change up.
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);
  p.later(5*60000);await p.emit(MARK,p.now());assert.equal(p.pending().length,1);
  p.later(3000);await p.run(p.pending()[0]);assert.equal(p.sent.length,2,'the live refresh ran');
  p.later(2000);const missed=p.now();await p.emit(MARK,missed);assert.equal(p.pending().length,1,'a newer change waits for the 60 s gap');
  await p.visibility('hidden');
  assert.deepEqual(paths(p),[],'listener removed while hidden');assert.ok(p.offs.includes(MARK));
  assert.deepEqual(p.pending(),[],'the waiting refresh is cancelled');assert.deepEqual(p.activeIntervals(),[],'no fallback while hidden');
  p.later(10*1000); // back after 10 s: the usual return refresh is skipped (15 s guard since the live refresh), so the listener must catch up
  await p.visibility('visible');
  assert.equal(p.sent.length,2,'no return refresh within 15 s of the last one');
  assert.deepEqual(paths(p),['.info/connected',MARK],'listener back');
  await p.emit('.info/connected',true);await p.emit(MARK,missed);
  assert.equal(p.pending().length,1,'the change made while hidden is fetched');
  p.later(p.pending()[0].ms);await p.run(p.pending()[0]);assert.equal(p.sent.length,3,'and it is loaded');
});
test('the manual ↻ button still loads everything at once',async()=>{
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);
  await p.context.refreshCurrentPage();assert.equal(p.sent.length,2);assert.equal(p.sent[1].dash,undefined);
});
test('reports and payroll pages are not reloaded by live changes (they are rebuilt only on request)',async()=>{
  const p=page();await p.context.loadDashboard();await p.arm();await p.emit('.info/connected',true);
  p.context.currentPage='reports';p.later(5*60000);await p.emit(MARK,p.now());
  p.later(3000);await p.run(p.pending()[0]);assert.equal(p.sent.length,1);
});
