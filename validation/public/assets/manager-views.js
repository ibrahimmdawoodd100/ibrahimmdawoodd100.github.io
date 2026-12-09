'use strict';
// Final adapters for the three HTML files explicitly supplied on 15 October.
// Base data (staff, settings, branches) comes from the managerHome server call, never from direct database reads.
const managerData=BasmaManagerData.create(()=>({db:DB,cid:COMPANY_ID,session:Basma.profile||DB}),{loadBase:()=>managerHomeForBase()});
// v5.16 cost: CLOSED months cached on this phone (IndexedDB, read-only). Before using a cached month, one tiny call asks
// for the month's version (changed by any record/leave/excuse/approval in that month); only a changed month is
// downloaded again. Firebase stays the source of truth; logout deletes this cache. No IndexedDB = no cache.
const monthCache=(()=>{
  let dbp=null;
  const open=()=>dbp||(dbp=new Promise(resolve=>{try{const r=indexedDB.open('basma-month-cache',1);r.onupgradeneeded=()=>r.result.createObjectStore('months');r.onsuccess=()=>resolve(r.result);r.onerror=()=>resolve(null);}catch{resolve(null);}}));
  const run=async(mode,fn)=>{const db=await open();if(!db)return null;return new Promise(resolve=>{try{const t=db.transaction('months',mode),req=fn(t.objectStore('months'));t.oncomplete=()=>resolve(req?.result??null);t.onerror=()=>resolve(null);}catch{resolve(null);}});};
  return {get:key=>run('readonly',st=>st.get(key)),put:(key,value)=>run('readwrite',st=>st.put(value,key))};
})();
const lastDay=month=>{const [y,m]=month.split('-').map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);};
async function closedMonth(a,b,fetchPart){
  const month=a.slice(0,7);
  if(a!==`${month}-01`||b!==lastDay(month)||month>=secureManagerView.today().slice(0,7))return fetchPart();
  const key=`${COMPANY_ID}:${month}`;
  let version=null;try{version=(await Basma.timeout(Basma.call('managerList',{kind:'monthVersions',months:[month]}),Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000,'managerList')).versions?.[month]??null;}catch{return fetchPart();}
  const cached=await monthCache.get(key);
  if(cached&&version!==null&&cached.version===version)return cached.data;
  const data=await fetchPart();if(version!==null)monthCache.put(key,{version,data});return data;
}
// v6.0 (owner, 24 Nov 2026): the company's records live on THIS device (encrypted IndexedDB, signed by the server).
// Firebase keeps 45 days. Each open pulls only what is new; reports and payroll read the device copy, also offline.
const SYNC_FAILED='تعذّرت المزامنة؛ ستُعاد تلقائيًا عند الفتح القادم. تُعرض البيانات المحفوظة على الجهاز.';
// v6.16.3 (owner, 2 Dec 2026): DISPLAY ONLY. Today, before the employee's check-in window opens, "غائب" reads
// "لم يبدأ الدوام بعد". The classification, counts and payroll stay exactly as they are.
function notStartedLabels(rows,{employees={},settings={},warehouses={},today,now,timeZone='UTC'}={}){
  if(!today||!Number.isFinite(now))return rows;
  let at;try{const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now)).map(x=>[x.type,x.value]));at=Number(p.hour)*60+Number(p.minute);}catch{return rows;}
  return rows.map(r=>{
    if(r.date!==today||r.classification!=='absent'||r.statusLabel!=='غائب')return r;
    const e=employees[r.employeeId]||{},from=(e.schedule||warehouses[e.warehouseId]?.schedule||settings||{}).checkIn?.from;
    return from&&/^\d{2}:\d{2}/.test(from)&&at<Number(from.slice(0,2))*60+Number(from.slice(3,5))?{...r,statusLabel:'لم يبدأ الدوام بعد'}:r;
  });
}
const localData=(()=>{
  let store=null,ready=null,lastSync=0,persisted=null,lastOpenBefore=null,lastError=null,prefetched=null;
  const call=(name,data)=>Basma.timeout(Basma.call(name,data),Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000,name);
  const get=()=>{if(store)return store;if(!window.BasmaLocal||!window.indexedDB||!window.crypto?.subtle)return null;try{store=BasmaLocal.create({call,companyId:()=>typeof COMPANY_ID==='undefined'?null:COMPANY_ID});}catch{store=null;}return store;};
  async function open(force=false){
    const s=get();if(!s)return null;
    if(!force&&ready&&Date.now()-lastSync<120000)return ready;
    ready=(async()=>{
      if(persisted===null)persisted=await s.persist();
      try{
        if(lastOpenBefore===null){try{await s.unlockOffline(COMPANY_ID);lastOpenBefore=(await s.meta()).lastOpenAt||0;}catch{lastOpenBefore=0;}}
        const given=prefetched;prefetched=null;await s.sync(given?{prefetched:given}:{});lastSync=Date.now();lastError=null;
        if(lastManagerHome)s.saveSnapshot('managerHome',(({sync,...rest})=>rest)(lastManagerHome)).catch(()=>{});
      }catch(error){lastError=error;if(!(await s.unlockOffline(COMPANY_ID)))throw error;} // offline: read the device copy
      return s;
    })();
    try{return await ready;}catch(error){ready=null;throw error;}
  }
  // v6.2 (owner): the red box shows ONLY the backup reminder (none yet, or older than 30 days) and a failed sync.
  async function warnings(){
    const s=await open().catch(()=>null),out=[];if(!s)return out;
    const m=await s.meta(),day=86400000,now=Date.now();
    if(!m.lastBackupAt)out.push('لم تُصدِّر أي نسخة احتياطية بعد. إن ضاع هذا الهاتف ضاعت السجلات القديمة.');
    else if(now-m.lastBackupAt>30*day)out.push(`آخر نسخة احتياطية قبل ${Math.floor((now-m.lastBackupAt)/day)} يومًا. صدّر نسخة جديدة.`);
    if(lastError)out.push(SYNC_FAILED);
    return out;
  }
  return {get,open,warnings,prefetch(value){prefetched=value;},get persisted(){return persisted;},get failed(){return !!lastError;}};
})();
async function deviceRange(from,to){
  const s=await localData.open().catch(()=>null);if(!s)return null;
  const [records,leaves,excuses]=await Promise.all(['records','leaves','excuses'].map(col=>s.range(col,from,to)));
  return {records,leaves,excuses};
}
// v6.12 (launch audit): records page by page (10,000 per call) so a month of a large company is no longer refused.
// A server without pages answers the whole range at once (no "next" field): that answer is used as it is.
async function managerRecordsPaged(a,b){
  const call=after=>Basma.timeout(Basma.call('managerRecords',after?{from:a,to:b,page:true,after}:{from:a,to:b,page:true}),Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000,'managerRecords');
  const first=await call(null);
  if(!first||!Object.prototype.hasOwnProperty.call(first,'next'))return first;
  const out={from:first.from,to:first.to,records:{...(first.records||{})},leaves:first.leaves||{},excuses:first.excuses||{}};
  let next=first.next,pages=1;
  while(next&&pages<200){const part=await call(next);Object.assign(out.records,part.records||{});next=part.next;pages++;}
  if(next)throw Object.assign(new Error('عدد السجلات كبير جدًا لهذه الفترة'),{code:'too-many-pages'});
  return out;
}
// v6.12 (launch audit): payroll part by part (500 employees each) for large companies, then joined. A server without
// parts answers the whole month at once (no "parts" field): that answer is used as it is.
async function payrollMonthParts(month,ticket){
  const call=part=>Basma.timeout(Basma.call('managerList',{kind:'payrollMonth',month,part}),Number(window.BASMA_LIST_TIMEOUT_MS)||30000,'managerList');
  const first=await call(0),parts=Number.isInteger(first?.parts)?first.parts:1;
  if(parts<=1)return first;
  const rows=[...(first.rows||[])],missing=[...(first.missing||[])];
  for(let k=1;k<parts;k++){
    if(ticket!==undefined&&typeof payrollTicket!=='undefined'&&ticket!==payrollTicket)break; // the manager asked for another month
    showLoading(`جاري احتساب الرواتب... ${k+1} من ${parts}`);
    const part=await call(k);rows.push(...(part.rows||[]));missing.push(...(part.missing||[]));
  }
  return {...first,rows,missing,part:undefined};
}
// Records, leaves and excuses for any range: the device copy (v6.0); without it, managerRecords (last 45 days only).
async function managerRange(from,to){
  const device=await deviceRange(from,to);if(device)return device;
  const merged={records:{},leaves:{},excuses:{}};let start=Date.parse(`${from}T00:00:00Z`);const end=Date.parse(`${to}T00:00:00Z`);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>end)throw Error('نطاق التاريخ غير صالح');
  while(start<=end){
    const stop=Math.min(end,start+30*86400000),a=new Date(start).toISOString().slice(0,10),b=new Date(stop).toISOString().slice(0,10),t0=Basma.clock();
    try{const part=await closedMonth(a,b,()=>managerRecordsPaged(a,b));Basma.trace(`الدالة managerRecords ${a}…${b}`,t0,true);for(const key of ['records','leaves','excuses'])Object.assign(merged[key],part[key]||{});}
    catch(error){Basma.trace(`الدالة managerRecords ${a}…${b}`,t0,false,error?.code||'error');throw error;}
    start=stop+86400000;
  }
  return merged;
}
// Table states: loading rows while data is fetched; a clear Arabic error with a retry button instead of an empty table.
function tableLoading(id,columns){const body=document.getElementById(id);if(!body)return;const rows=[];for(let i=0;i<3;i++){const tr=document.createElement('tr');for(let c=0;c<columns;c++){const td=document.createElement('td');td.textContent='…';td.style.opacity='.45';tr.appendChild(td);}rows.push(tr);}body.replaceChildren(...rows);}
function tableError(id,columns,error,retry){const body=document.getElementById(id);if(!body)return;const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=columns;td.style.textAlign='center';td.style.padding='24px';
  td.appendChild(secureManagerView.text('div','تعذر تحميل البيانات. '+(window.BasmaErrors?.message(error,'')??error?.message??'')));
  const button=secureManagerView.text('button','إعادة المحاولة');button.className='modal-btn';button.style.marginTop='10px';button.addEventListener('click',()=>{button.disabled=true;retry();});td.appendChild(button);tr.appendChild(td);body.replaceChildren(tr);}
const secureManagerView = (()=>{
  let offset=0;
  const today=()=>BasmaReports.dateAt(Date.now()+(offset||Basma.profile?.clockOffset||0),COMPANY_INFO.timeZone||'UTC');
  const el=id=>document.getElementById(id);
  const text=(tag,value)=>{const node=document.createElement(tag);node.textContent=String(value??'');return node;};
  const time=value=>value?new Date(value).toLocaleTimeString('ar',{timeZone:COMPANY_INFO.timeZone||'UTC',hour:'2-digit',minute:'2-digit'}):'—';
  // v6.8: a cell may be {text, sub, href, credit}: the time, the readable place under it, and a map link to the exact point.
  function cell(value){
    if(!value||typeof value!=='object')return text('td',value);
    const td=text('td',value.text||'—');
    if(value.sub){const sub=text('div',value.sub);sub.style.cssText='font-size:11px;opacity:.8';td.appendChild(sub);}
    if(value.href){const a=document.createElement('a');a.href=value.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent='📍 الخريطة';a.style.fontSize='11px';a.addEventListener?.('click',e=>e.stopPropagation?.());td.appendChild(a);}
    if(value.credit){const c=text('div',value.credit);c.style.cssText='font-size:9px;opacity:.6';td.appendChild(c);}
    if(value.flag){const f=text('div',value.flag);f.className='gps-flag';f.style.cssText='font-size:10px;color:#f59e0b;font-weight:700';td.appendChild(f);} // v6.15: review aid only
    return td;
  }
  // v6.11 (owner bug): «السابق 1–1 من 1 التالي» overlapped on 360-412 px phones (three unstyled items with no gap, mixed
  // directions, inside the sideways-scrolling table). Now: one row (wraps if needed), real gaps, the count isolated so
  // its digits never mix with the buttons, placed UNDER the table (not inside the scroll area).
  function pagerLayout(pager,previous,label,next){
    pager.className='basma-pager';pager.setAttribute?.('dir','rtl');
    pager.style.cssText='display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px;margin:10px 0 4px;width:100%;box-sizing:border-box';
    for(const b of [previous,next]){b.type='button';b.style.cssText='flex:0 0 auto;min-width:72px;min-height:36px;padding:6px 14px;border-radius:10px;border:1px solid var(--border,#2a3050);background:var(--surface,#1e2438);color:var(--text,#e8eaf0);font:inherit;font-size:13px;line-height:1.2;white-space:nowrap;cursor:pointer';}
    label.setAttribute?.('dir','auto');label.style.cssText='flex:0 0 auto;white-space:nowrap;unicode-bidi:isolate;font-size:13px;color:var(--text2,#9aa3b8);padding:0 4px';
    pager.append(previous,label,next);return pager;
  }
  function placeAfter(anchor,node){if(!anchor)return;if(typeof anchor.after==='function'&&anchor.parentElement)anchor.after(node);else anchor.appendChild(node);}
  function table(id,rows,cells,click) {
    const body=el(id);let page=0;const size=200;
    el(`${id}-pager`)?.remove();
    const pager=document.createElement('div');pager.id=`${id}-pager`;const label=text('span',''),previous=text('button','السابق'),next=text('button','التالي');
    const draw=()=>{
      body.replaceChildren();
      for(const row of rows.slice(page*size,(page+1)*size)){const tr=document.createElement('tr');for(const value of cells(row))tr.appendChild(cell(value));if(click){tr.style.cursor='pointer';tr.addEventListener('click',()=>click(row));}body.appendChild(tr);}
      if(!rows.length){const td=text('td','لا توجد بيانات مطابقة');td.colSpan=12;const tr=document.createElement('tr');tr.appendChild(td);body.appendChild(tr);}
      label.textContent=rows.length?`${page*size+1}–${Math.min((page+1)*size,rows.length)} من ${rows.length}`:'0';previous.disabled=page===0;next.disabled=(page+1)*size>=rows.length;
    };
    previous.addEventListener('click',()=>{page--;draw();});next.addEventListener('click',()=>{page++;draw();});pagerLayout(pager,previous,label,next);placeAfter(body.parentElement?.parentElement,pager);draw();
  }
  // v6.8: each day row keeps its check-in and check-out records (address + exact point) for the place shown next to the time.
  function withPlaces(rows,records){
    const by={};for(const r of Object.values(records||{}))if(r&&(r.type==='in'||r.type==='out')){const k=`${r.empId}|${r.dateKey}|${r.type}`,old=by[k];if(!old||(r.type==='in'?r.timestamp<old.timestamp:r.timestamp>old.timestamp))by[k]=r;}
    for(const row of rows){row.inRecord=by[`${row.employeeId}|${row.date}|in`]||null;row.outRecord=by[`${row.employeeId}|${row.date}|out`]||null;}
    return rows;
  }
  function checkCell(row,type){
    const stamp=type==='in'?row.checkIn:row.checkOut,rec=type==='in'?row.inRecord:row.outRecord;if(!stamp)return '—';
    const branch=ALL_WAREHOUSES?.[rec?.warehouseId||row.warehouseId],p=window.BasmaAddress?.place(rec,branch);
    return {text:time(stamp),sub:p?.text||'',href:p?.href||null,credit:p?.credit||'',flag:gpsFlagText(rec?.gpsFlag)};
  }
  // v6.15 (owner, 30 Nov 2026): REVIEW AID ONLY. The check-in was accepted; the manager may want to look at its location.
  function gpsFlagText(flag){
    if(!flag)return '';
    const why={'weak-gps':'دقة GPS ضعيفة (أكثر من 100 م)','no-accuracy':'بلا دقة GPS','no-age':'من نسخة قديمة للتطبيق'};
    return `⚠️ للمراجعة: ${String(flag).split(',').map(x=>why[x]||x).join('، ')}`;
  }
  async function dataset(from,to,{employeeId='all',warehouseId='all'}={}) {
    const token=managerData.capture();
    // Two server calls at most (base is cached from managerHome); no direct database read, no clock read.
    const [base,range]=await Promise.all([managerData.base(),managerRange(from,to)]);
    token.check();ALL_EMPLOYEES=base.employees;ALL_WAREHOUSES=base.warehouses;
    const nowMs=Date.now()+(Basma.profile?.clockOffset||0),whs=typeof ALL_WAREHOUSES==='object'?ALL_WAREHOUSES:{};
    return withPlaces(notStartedLabels(BasmaReports.build({employees:base.employees,records:range.records,leaves:range.leaves,excuses:range.excuses,settings:base.settings,warehouses:whs,today:today(),from,to,employeeId,warehouseId,timeZone:COMPANY_INFO.timeZone||'UTC',now:nowMs}),{employees:base.employees,settings:base.settings,warehouses:whs,today:today(),now:nowMs,timeZone:COMPANY_INFO.timeZone||'UTC'}),range.records);
  }
  function options(select,values,first) {
    const selected=select.value;select.replaceChildren();const all=text('option',first);all.value='all';select.appendChild(all);
    for(const [id,label]of values){const option=text('option',label);option.value=id;select.appendChild(option);}select.value=[...select.options].some(x=>x.value===selected)?selected:'all';
  }
  function filters() {
    options(el('pr-wh'),Object.entries(ALL_WAREHOUSES).map(([id,w])=>[id,w.name]),'كل الفروع الحالية');
    options(el('pr-emp'),Object.entries(ALL_EMPLOYEES).filter(([,e])=>e.status==='approved').map(([id,e])=>[id,e.name]),'كل الموظفين');
  }
  async function financial(eid,{optional=false}={}) {
    const token=managerData.capture(false);
    const value=(await token.db.ref(`privatePayroll/${token.cid}/${eid}`).once('value')).val();token.check();
    if(!value){if(optional)return null;throw Error('أدخل بيانات الراتب من ملف الموظف أولًا');}return value;
  }
  function details(rows,title) {
    el('daily-details-title').textContent=title;
    table('daily-details-body',rows,r=>[r.date,r.name,r.warehouseName,r.statusLabel,checkCell(r,'in'),checkCell(r,'out'),r.actualWorkMinutes==null?'—':(r.actualWorkMinutes/60).toFixed(2),r.delayMins]);
    el('daily-details-modal').style.display='flex';
  }
  return {today,el,text,time,table,dataset,filters,financial,details,checkCell,pagerLayout};
})();

let dashboardTicket=0,attendanceTicket=0,reportTicket=0,payrollTicket=0;
// ---- Dashboard from ONE server call (managerHome), with a visible limit and a retry button ----
// Before: info + employees + settings + warehouses + leave/excuse pages + records + clock, all direct database reads
// with no limit; on a stalled database connection the cards stayed "-" and the table spun forever.
const managerHomeTimeoutMs=()=>Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000;
function applyManagerHome(home,{offline=false}={}){
  COMPANY_INFO={...(COMPANY_INFO||{}),...(home.info||{})};
  if(!offline)managerData.prime(home); // v6.6: the instant draw from the phone runs before sign-in (no session to prime)
  // v6.11 (owner bug): this line was INSIDE the comment above since v6.6, so the staff list stayed empty after managerHome
  // (the "جدول مواعيد خاص بموظف" list showed nobody while the dashboard counted the employee).
  ALL_EMPLOYEES=home.employees||{};ALL_WAREHOUSES=home.warehouses||{};fillScheduleEmployees();
  // Badges and company status arrive inside managerHome: the badge listeners start from them (no extra call).
  if(!offline&&home.badges&&typeof DB?.prime==='function'){DB.prime('managerList',{kind:'badges'},home.badges);DB.poll?.();} // badge listeners update from this answer (no extra call)
  const name=document.getElementById('sb-company'),logo=document.getElementById('sb-logo');
  if(name&&COMPANY_INFO.nameAr)name.textContent=COMPANY_INFO.nameAr;if(logo)logo.textContent=COMPANY_INFO.logo||'🏭';
}
function dashboardError(error){
  for(const id of ['ds-total','ds-present','ds-absent','ds-leave']){const node=document.getElementById(id);if(node)node.textContent='—';}
  const body=document.getElementById('dash-tbody');if(!body)return;
  const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=7;td.style.textAlign='center';td.style.padding='24px';
  td.appendChild(secureManagerView.text('div','تعذر تحميل لوحة التحكم. '+(window.BasmaErrors?.message(error,'')??error?.message??'')));
  const retry=secureManagerView.text('button','إعادة المحاولة');retry.className='modal-btn';retry.style.marginTop='10px';
  retry.addEventListener('click',()=>{retry.disabled=true;loadDashboard();});td.appendChild(retry);tr.appendChild(td);body.replaceChildren(tr);
}
// v6.14 (owner, 30 Nov 2026): the dashboard refresh sends the fingerprint of the copy it shows; the server answers
// "unchanged" (tiny) when nothing the dashboard shows has changed. The phone then keeps its copy (redrawn with the new
// server time and badges). Any change made from this phone and the manual refresh button always load everything.
let dashToken=null;
window.addEventListener?.('basma-manager-mutated',()=>{dashToken=null;});
loadDashboard=async function(force){
  const ticket=++dashboardTicket,token=managerData.capture(false),t0=Basma.clock();dashRefreshAt=Date.now();
  const ask=force!==true&&dashToken&&lastManagerHome&&window.__basmaLiveHome?dashAsk():{};
  let home;
  try{home=Basma.takeHome?.('managerHome')||await Basma.timeout(Basma.call('managerHome',ask),managerHomeTimeoutMs(),'managerHome');token.check();Basma.trace('الدالة managerHome',t0,true);}
  catch(error){if(error?.code==='stale-manager-scope'||ticket!==dashboardTicket)return;Basma.trace('الدالة managerHome',t0,false,error?.code||'error');dashboardError(error);return;}
  if(ticket!==dashboardTicket)return;
  if(home.sync)localData.prefetch(home.sync); // v6.4: the sync came with the opening call
  if(home.unchanged){
    if(!lastManagerHome||!ask.dash){dashToken=null;return loadDashboard(true);} // nothing to keep: load everything
    showEmployeeSeats(home.seats);
    lastManagerHome={...lastManagerHome,seats:home.seats||lastManagerHome.seats,since:home.since,dashHour:home.dashHour,dashVersion:home.dashVersion,serverTime:home.serverTime,date:home.date,info:{...(lastManagerHome.info||{}),...(home.info||{})},badges:home.badges,profile:home.profile||lastManagerHome.profile};
    dashToken=home.dashToken||null;window.__basmaLiveHome=true;setDashState('');
    renderDashboard(lastManagerHome);
    return;
  }
  if(home.delta){home=mergeDelta(home);if(!home){dashToken=null;return loadDashboard(true);}} // v6.17.1: only the changes came
  showEmployeeSeats(home.seats);
  dashToken=home.dashToken||null;
  window.__basmaLiveHome=true;lastManagerHome=home;setDashState('');
  renderDashboard(home);
};
// v6.17.0 (owner, 3 Dec 2026): used/limit next to "إضافة موظف" (e.g. 48/50). The SERVER enforces the limit; this is
// only what the manager sees. seats = {used, max}; max null = no limit set by the seller.
let employeeSeats=null;
function showEmployeeSeats(seats,delta=0){
  if(seats&&Number.isFinite(Number(seats.used)))employeeSeats={used:Number(seats.used),max:Number.isInteger(seats.max)?seats.max:null};
  if(!employeeSeats)return;
  if(delta)employeeSeats={...employeeSeats,used:Math.max(0,employeeSeats.used+delta)};
  const {used,max}=employeeSeats,label=document.getElementById('emp-seats'),full=document.getElementById('emp-seats-full');
  const reached=max!==null&&used>=max;
  if(label){label.textContent=max===null?`الموظفون: ${used}`:`الموظفون: ${used}/${max}`;label.style.color=reached?'var(--red)':'var(--text2)';}
  if(full){full.textContent=reached?`وصلت إلى الحد الأقصى لعدد الموظفين (${max}). تواصل مع البائع للترقية.`:'';full.style.display=reached?'block':'none';}
}
window.showEmployeeSeats=showEmployeeSeats;
// v6.17.1 (owner, 4 Dec 2026): a refresh asks for ONLY what changed since this copy (server: today's changed records,
// and the staff list only if it changed). The answer is merged into the copy; a new hour/date gets everything again.
function dashAsk(){const h=lastManagerHome||{};return {dash:{token:dashToken,since:h.since,date:h.date,hour:h.dashHour,dashVersion:h.dashVersion??null}};}
function mergeDelta(home){
  if(!lastManagerHome||!window.__basmaLiveHome||home.date!==lastManagerHome.date)return null;
  const {delta,records,employees,...rest}=home;
  return {...lastManagerHome,...rest,records:{...(lastManagerHome.records||{}),...(records||{})},employees:employees||lastManagerHome.employees||{}};
}
// Other pages' base data (staff, settings, branches): the same small refresh when this phone holds a live copy.
async function managerHomeForBase(){
  const ask=dashToken&&lastManagerHome&&window.__basmaLiveHome?dashAsk():{};
  const home=await Basma.timeout(Basma.call('managerHome',ask),Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000,'managerHome');
  if(!ask.dash)return home;
  if(home.unchanged){lastManagerHome={...lastManagerHome,since:home.since,dashHour:home.dashHour,dashVersion:home.dashVersion,badges:home.badges||lastManagerHome.badges,info:{...(lastManagerHome.info||{}),...(home.info||{})}};dashToken=home.dashToken||dashToken;return lastManagerHome;}
  const merged=home.delta?mergeDelta(home):home;
  if(!merged){dashToken=null;return Basma.timeout(Basma.call('managerHome',{}),Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000,'managerHome');}
  lastManagerHome=merged;dashToken=merged.dashToken||null;return merged;
}
// v6.4: draw the dashboard from a home value (fresh from the server, or the last copy saved on this phone).
let lastManagerHome=null;
function setDashState(text){let chip=document.getElementById('dash-state');if(!chip){const dash=document.getElementById('page-dash');if(!dash)return;chip=document.createElement('div');chip.id='dash-state';chip.style.cssText='margin:8px 16px 0;font-size:12px;color:var(--text2)';dash.prepend(chip);}chip.textContent=text||'';chip.style.display=text?'block':'none';}
function renderDashboard(home,{offline=false}={}){
  const t1=Basma.clock();
  try{
    applyManagerHome(home,{offline});
    const rows=BasmaReports.build({employees:home.employees||{},records:home.records||{},leaves:home.leaves||{},excuses:home.excuses||{},settings:home.settings||{},warehouses:typeof ALL_WAREHOUSES==='object'?ALL_WAREHOUSES:{},today:home.date,from:home.date,to:home.date,warehouseId:dashWHFilter,timeZone:COMPANY_INFO.timeZone||'UTC',now:Date.now()+(Basma.profile?.clockOffset||0)}); // v6.16.1: 'لم يسجل انصرافًا' after the check-out time
    const shown=notStartedLabels(rows,{employees:home.employees||{},settings:home.settings||{},warehouses:typeof ALL_WAREHOUSES==='object'?ALL_WAREHOUSES:{},today:home.date,now:Date.now()+(Basma.profile?.clockOffset||0),timeZone:COMPANY_INFO.timeZone||'UTC'}); // v6.16.3 label only
    const count=kind=>rows.filter(r=>r.classification===kind).length;
    document.getElementById('ds-total').textContent=rows.length;
    document.getElementById('ds-present').textContent=count('present')+count('excused');
    document.getElementById('ds-absent').textContent=count('absent');document.getElementById('ds-leave').textContent=count('leave');
    secureManagerView.table('dash-tbody',shown,r=>[r.name,r.role,r.warehouseName,r.statusLabel,secureManagerView.time(r.checkIn),r.noCheckout&&!r.checkOut?'⚠️ لا انصراف':secureManagerView.time(r.checkOut),r.locationName||'—'],r=>showEmpModal(r.employeeId));
    secureManagerView.filters();Basma.trace('عرض لوحة التحكم',t1,true);
  }catch(error){Basma.trace('عرض لوحة التحكم',t1,false,error?.code||'error');dashboardError(error);}
}
// v6.4: before the server answers, draw at once: the last screen saved (encrypted) on this phone, else a skeleton.
// Only possible while this phone keeps the key (signed in); after logout nothing can be read.
window.basmaDrawFromPhone=async function(){
  const cid=typeof basmaPref==='function'?basmaPref('lastCompany'):null;if(!cid)return false;
  tableLoading('dash-tbody',7);for(const id of ['ds-total','ds-present','ds-absent','ds-leave']){const el=document.getElementById(id);if(el)el.textContent='…';}
  try{
    const s=localData.get();if(!s||!(await s.unlockOffline(cid)))return false;
    const home=await s.loadSnapshot('managerHome');if(!home||window.__basmaLiveHome)return false;
    COMPANY_ID=cid;COMPANY_INFO={...(home.info||{}),timeZone:home.info?.timeZone||'UTC'};
    const name=document.getElementById('sb-company');if(name)name.textContent=home.info?.nameAr||'';
    renderDashboard(home,{offline:true});setDashState(`آخر بيانات محفوظة (${home.date||''}) — يتم التحديث…`);window.__basmaDrawnFromPhone=performance.now();return true;
  }catch{return false;}
};
// v6.4: the opening call carries this phone's sync cursor, so the incremental sync rides along (one call, one wake-up).
window.basmaHomeParams=async function(){
  const cid=typeof basmaPref==='function'?basmaPref('lastCompany'):null,s=cid?localData.get():null;if(!s)return null;
  const c=await s.cursorOf(cid);return c.cursor?{sync:c}:null;
};
loadAttendance=async function(){
  const ticket=++attendanceTicket;
  const date=document.getElementById('att-date').value;if(!date)return;
  tableLoading('att-tbody',7);
  try{
    let rows=await secureManagerView.dataset(date,date,{warehouseId:document.getElementById('att-wh').value});
    if(ticket!==attendanceTicket||date!==document.getElementById('att-date').value)return;
    if(attStatusFilter!=='all')rows=rows.filter(r=>attStatusFilter==='present'?['present','excused'].includes(r.classification):attStatusFilter==='excused_out'?r.attendanceStatus==='excused_out':r.classification===attStatusFilter);
    secureManagerView.table('att-tbody',rows,r=>[r.name,r.role,r.warehouseName,r.statusLabel,secureManagerView.checkCell(r,'in'),secureManagerView.checkCell(r,'out'),r.delayMins],r=>secureManagerView.details([r],`${r.name} — ${date}`));
  }catch(error){if(error?.code==='stale-manager-scope'||ticket!==attendanceTicket)return;tableError('att-tbody',7,error,()=>loadAttendance());}
};
generateReport=async function(){
  const ticket=++reportTicket;
  reportData=[];document.getElementById('report-output').style.display='none';
  const get=id=>document.getElementById(id).value,from=get('rep-from'),to=get('rep-to');showLoading('جاري إعداد التقرير...');
  try{
    const rows=await secureManagerView.dataset(from,to,{warehouseId:get('rep-wh'),employeeId:get('rep-emp')});
    if(ticket!==reportTicket)return;
    reportData=rows.map(r=>({...r,emp:r.name,in:secureManagerView.time(r.checkIn),out:secureManagerView.time(r.checkOut),hrs:r.actualWorkMinutes==null?'—':(r.actualWorkMinutes/60).toFixed(2),delay:r.delayMins,note:r.statusLabel,noteType:r.classification}));
    secureManagerView.table('rep-tbody',reportData,r=>[r.name,r.date,r.in,r.out,r.hrs,r.delay,r.statusLabel],r=>secureManagerView.details([r],`${r.name} — ${r.date}`));
    const stats=document.getElementById('rep-stats');stats.replaceChildren();
    for(const [label,value]of [['السجلات',rows.length],['حضور',rows.filter(r=>r.classification==='present').length],['بعذر',rows.filter(r=>r.classification==='excused').length],['غياب',rows.filter(r=>r.classification==='absent').length]])stats.appendChild(secureManagerView.text('div',`${label}: ${value}`));
    document.getElementById('report-output').style.display='block';
  }catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}finally{hideLoading();}
};
// v6.0: payroll from the device copy (same rules file). A closed month uses the server's signed snapshot pulled earlier.
// v6.16 (owner, 1 Dec 2026): when the payroll screen OPENS, a month that is not closed is computed from a FRESH device copy:
// one forced sync (one small call), even within the 2-minute reuse window. Later recalculations on the same screen are unchanged.
let payrollSyncOnOpen=false;
async function devicePayroll(month,from,to){
  const notClosed=month>=secureManagerView.today().slice(0,7),force=notClosed&&payrollSyncOnOpen;if(notClosed)payrollSyncOnOpen=false;
  const s=await localData.open(force).catch(()=>null);if(!s)return null;
  const saved=(await s.range('payroll',`${month}-01`,`${month}-01`))[month];
  if(saved)return {...saved,frozen:true};
  const base=await managerData.base(),zone=COMPANY_INFO.timeZone||'UTC',today=secureManagerView.today();
  const days=await secureManagerView.dataset(from,to);
  const all=(await Basma.timeout(Basma.call('managerList',{kind:'payrollAll'}),Number(window.BASMA_LIST_TIMEOUT_MS)||20000,'managerList')).items||{};
  const result=BasmaReports.payrollV2(days,base.employees,all,{month,settings:base.settings||{},warehouses:base.warehouses||{},timeZone:zone});
  const closed=month<today.slice(0,7);
  return {month,rows:result.rows,missing:result.missing.map(id=>base.employees[id]?.name||id),frozen:false,closed,graceUntil:closed?`${today.slice(0,7)}-05`:null,device:true};
}
calculatePayroll=async function(){
  const ticket=++payrollTicket;
  payrollData={};document.getElementById('payroll-output').style.display='none';
  const month=document.getElementById('pr-month').value;
  if(!/^\d{4}-\d{2}$/.test(month)){showToast('اختر الشهر','error');return;}
  const from=`${month}-01`,[y,m]=month.split('-').map(Number);
  const end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10),to=end<secureManagerView.today()?end:secureManagerView.today();
  if(from>to){showToast('لا يمكن احتساب شهر مستقبلي','error');return;}
  showLoading('جاري احتساب الرواتب...');
  // v5.17: months from December 2026 use the new rules, computed on the server (same rules file). A closed month is
  // saved after its 5-day grace and never recalculated. Earlier months keep the old calculation below, unchanged.
  if(from>=BasmaReports.RULES_FROM){
    try{
      const result=await devicePayroll(month,from,to)||await payrollMonthParts(month,ticket);
      if(ticket!==payrollTicket)return;
      const wh=document.getElementById('pr-wh').value,eid=document.getElementById('pr-emp').value;
      const rows=(result.rows||[]).filter(r=>(eid==='all'||r.employeeId===eid)&&(wh==='all'||ALL_EMPLOYEES[r.employeeId]?.warehouseId===wh));
      payrollData={rows,monthVal:month,workingDays:rows[0]?.workingDays||0};
      // v6.16: days attended with an approved "missing check-in" excuse carry a visible notice and the hours (from the excuse time).
      secureManagerView.table('pr-tbody',rows,r=>[r.name,r.empId,r.salary.toLocaleString(),r.absentDays,`${r.deductPct}%`,r.deduction.toLocaleString(),r.net.toLocaleString(),(()=>{const n=(r.days||[]).filter(d=>d.excuseNote).length;return n?`عرض الأيام · ⚠️ حضور بعذر: ${n}`:'عرض الأيام';})()],
        r=>secureManagerView.details(r.days.map(d=>({...d,statusLabel:d.excuseNote?`${d.statusLabel} — ${d.excuseNote}`:d.statusLabel,name:r.name,warehouseName:'',checkIn:null,checkOut:null,actualWorkMinutes:Number.isFinite(d.excuseMinutes)?d.excuseMinutes:null})),`${r.name} — ${month}`));
      const stats=document.getElementById('pr-stats');stats.replaceChildren();
      for(const [label,key]of [['الرواتب المستحقة','due'],['الاستقطاع','deduction'],['الصافي','net']])stats.appendChild(secureManagerView.text('div',`${label}: ${rows.reduce((sum,r)=>sum+r[key],0).toLocaleString()}`));
      stats.appendChild(secureManagerView.text('div',result.frozen?'🔒 شهر مغلق ومحفوظ؛ لا يُعاد احتسابه.':result.saving?'⏳ الشهر مغلق؛ يُحفظ نهائيًا تلقائيًا خلال الليلة.':result.closed?`⏳ الشهر مغلق؛ تُحفظ الرواتب نهائيًا بعد ${result.graceUntil} (مهلة قرارات الإجازات).`:'📅 الشهر الحالي: الخصم على أيام عمل الشهر كله، والتأخير للعرض فقط.'));
      if(result.missing?.length)stats.appendChild(secureManagerView.text('div',`⚠️ لا توجد بيانات راتب لـ: ${result.missing.join('، ')}. أدخلها من ملف الموظف ليظهر في الرواتب.`));
      document.getElementById('payroll-output').style.display='block';
    }catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}finally{hideLoading();}
    return;
  }
  try{
    let days=await secureManagerView.dataset(from,to);
    const wh=document.getElementById('pr-wh').value,eid=document.getElementById('pr-emp').value;
    days=days.filter(r=>(eid==='all'||r.employeeId===eid)&&(wh==='all'||ALL_EMPLOYEES[r.employeeId].warehouseId===wh));
    // One employee without salary data no longer cancels everyone's payroll (found by E2E v5.15): the others are
    // calculated and the missing ones are named. Lookups run in parallel (independent calls).
    // v5.16: all salaries in ONE call (was one call per employee).
    const all=(await Basma.timeout(Basma.call('managerList',{kind:'payrollAll'}),Number(window.BASMA_LIST_TIMEOUT_MS)||20000,'managerList')).items||{};
    const financial={},missing=[];
    for(const id of new Set(days.map(r=>r.employeeId))){const value=all[id];if(value&&value.salary!=null)financial[id]=value;else missing.push(id);}
    days=days.filter(r=>!missing.includes(r.employeeId));
    if(ticket!==payrollTicket)return;
    const rows=BasmaReports.payroll(days,ALL_EMPLOYEES,financial);payrollData={rows,monthVal:month,workingDays:rows[0]?.workingDays||0};
    secureManagerView.table('pr-tbody',rows,r=>[r.name,r.empId,r.salary.toLocaleString(),r.absentDays,`${r.deductPct}%`,r.deduction.toLocaleString(),r.net.toLocaleString(),'عرض الأيام'],r=>secureManagerView.details(r.days,`${r.name} — ${month}`));
    const stats=document.getElementById('pr-stats');stats.replaceChildren();
    for(const [label,key]of [['إجمالي الرواتب','salary'],['الاستقطاع','deduction'],['الصافي','net']])stats.appendChild(secureManagerView.text('div',`${label}: ${rows.reduce((sum,r)=>sum+r[key],0).toLocaleString()}`));
    if(missing.length)stats.appendChild(secureManagerView.text('div',`⚠️ لا توجد بيانات راتب لـ: ${missing.map(id=>ALL_EMPLOYEES[id]?.name||id).join('، ')}. أدخلها من ملف الموظف ليظهر في الرواتب.`));
    document.getElementById('payroll-output').style.display='block';
  }catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}finally{hideLoading();}
};

const secureOriginalModal=showEmpModal;
showEmpModal=async function(eid){
  await secureOriginalModal(eid);
  const parent=document.getElementById('emp-modal-box'),section=document.createElement('div');section.className='modal-section';
  // v5.18: permanent transfer (until changed again with this same screen) + change log.
  const employee=ALL_EMPLOYEES[eid]||{};
  section.appendChild(secureManagerView.text('h3','🔁 نقل إلى فرع آخر'));
  section.appendChild(secureManagerView.text('div',`الفرع الحالي: ${ALL_WAREHOUSES[employee.warehouseId]?.name||employee.warehouseName||'—'}`));
  const select=document.createElement('select');select.className='form-input';
  for(const [id,wh]of Object.entries(ALL_WAREHOUSES).filter(([,wh])=>wh.active)){const option=secureManagerView.text('option',wh.name);option.value=id;select.appendChild(option);}select.value=employee.warehouseId;
  const button=secureManagerView.text('button','حفظ النقل');button.className='action-btn-full';button.addEventListener('click',async()=>{
    if(select.value===employee.warehouseId){showToast('اختر فرعًا غير فرعه الحالي','error');return;}
    const target=ALL_WAREHOUSES[select.value]?.name||'';
    if(!await BasmaDialogs.confirm('نقل الموظف',`سيُنقل «${employee.name||''}» إلى «${target}» نقلًا دائمًا. يأخذ دوام الفرع الجديد وأيامه وموقعه. أوقاته وأيامه الخاصة تبقى، وموقعه الخاص يعود لموقع الفرع الجديد. السجلات السابقة تبقى باسم الفرع القديم. البصمة والجهاز يبقيان صالحين.`,'نقل'))return;
    button.disabled=true;try{await Basma.call('transferEmployee',{employeeId:eid,warehouseId:select.value});
      // v6.6: update this page's copy at once (a reopened window must not show the old branch while the list reloads).
      if(ALL_EMPLOYEES[eid])ALL_EMPLOYEES[eid]={...ALL_EMPLOYEES[eid],warehouseId:select.value,warehouseName:target,geoZone:null};
      closeEmpModal();await loadAllData();showToast('تم النقل؛ السجلات السابقة لم تتغير','success');}catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}finally{button.disabled=false;}
  });section.append(select,button);
  const logBox=secureManagerView.text('div','جاري تحميل سجل التغييرات...');logBox.style.cssText='font-size:12px;color:var(--text2);margin-top:10px';section.appendChild(logBox);
  parent.appendChild(section);
  Basma.call('managerList',{kind:'employeeLog',employeeId:eid}).then(result=>{
    const items=Object.values(result?.items||{}).sort((a,b)=>b.at-a.at),name=id=>ALL_WAREHOUSES[id]?.name||'';
    logBox.replaceChildren(secureManagerView.text('b','📜 سجل النقل وموقع العمل'));
    if(!items.length){logBox.appendChild(secureManagerView.text('div','لا توجد تغييرات بعد'));return;}
    const where=z=>z==='branch'||!z?'موقع الفرع':`نقطة على الخريطة (نطاق ${Math.round(z.radius)} م)`;
    for(const x of items){const when=new Date(x.at).toLocaleString('ar',{timeZone:COMPANY_INFO.timeZone||'UTC'}),who='المدير';
      logBox.appendChild(secureManagerView.text('div',x.type==='transfer'?`${when} — ${who}: نقل من «${x.fromName||name(x.from)}» إلى «${x.toName||name(x.to)}»${x.locationReset?' (أُعيد موقعه لموقع الفرع)':''}`:`${when} — ${who}: موقع العمل من ${where(x.from)} إلى ${where(x.to)}`));}
  }).catch(error=>{logBox.textContent='تعذر تحميل السجل: '+(window.BasmaErrors?.message(error)??error.message);});
  const salary=document.getElementById('emp-salary-input'),deduction=document.getElementById('emp-deduction-input');salary.value='';deduction.value='';
  salary.disabled=deduction.disabled=true;
  try{const financial=await secureManagerView.financial(eid);salary.value=financial.salary;deduction.value=financial.deductionPercent;}catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'info');}finally{salary.disabled=deduction.disabled=false;}
};
saveEmpSalary=async function(eid){
  if(document.getElementById('emp-salary-input').disabled||document.getElementById('emp-salary-input').value.trim()===''||document.getElementById('emp-deduction-input').value.trim()===''){showToast('أكمل قيم الراتب والاستقطاع أولًا','error');return;}
  try{await Basma.call('setEmployeePayroll',{employeeId:eid,salary:Number(document.getElementById('emp-salary-input').value),deductionPercent:Number(document.getElementById('emp-deduction-input').value)});showToast('حُفظ الراتب في السجل المالي المحمي','success');}catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}
};
loadLocReview=()=>{};
approveLocation=rejectLocation=answerBypass=()=>showToast('اعتماد الموقع يتم على الخادم؛ تغيير الجهاز عبر إعادة التعيين من ملف الموظف','info');
document.getElementById('daily-details-close').addEventListener('click',()=>{document.getElementById('daily-details-modal').style.display='none';});
updateRepDates=function(){
  const today=secureManagerView.today(),type=document.getElementById('rep-type').value;
  let from=type==='daily'?today:`${today.slice(0,7)}-01`;
  if(type==='weekly'){const stamp=Date.parse(`${today}T12:00:00Z`),weekday=new Date(stamp).getUTCDay();from=new Date(stamp-weekday*86400000).toISOString().slice(0,10);}
  for(const [id,value]of [['rep-from',from],['rep-to',today]]){document.getElementById(id).value=value;document.getElementById(id).max=today;}
  const select=document.getElementById('rep-emp'),previous=select.value;select.replaceChildren();
  for(const [id,label]of [['all','كل الموظفين'],...Object.entries(ALL_EMPLOYEES).filter(([,e])=>e.status==='approved').map(([id,e])=>[id,e.name])]){const option=secureManagerView.text('option',label);option.value=id;select.appendChild(option);}select.value=previous||'all';
};
// The supplied inline navigation captured function references before adapters loaded.
// Replace these references as well as the global functions.
if(typeof pageLoaders!=='undefined'){
  pageLoaders.dash=()=>loadDashboard();pageLoaders.reports=()=>updateRepDates();
  pageLoaders.attend=()=>{const input=document.getElementById('att-date');if(!input.value)input.value=secureManagerView.today();return loadAttendance();};
  pageLoaders.payroll=()=>{payrollSyncOnOpen=true;const input=document.getElementById('pr-month');if(!input.value)input.value=secureManagerView.today().slice(0,7);secureManagerView.filters();};
}

// Central lifecycle: the cache and all subscriptions belong to this login only.
let managerSubscriptions=[],managerStatusSubscription=null;
function stopManagerSubscriptions(){for(const [query,handler]of managerSubscriptions)query.off('value',handler);managerSubscriptions=[];if(managerStatusSubscription){managerStatusSubscription[0].off('value',managerStatusSubscription[1]);managerStatusSubscription=null;}}
function clearManagerData(){if(adminNotifPageListener&&DB){DB.ref(`companies/${COMPANY_ID}/notifications/admin`).off('value',adminNotifPageListener);adminNotifPageListener=null;}if(adminNotifBadgeListener?.query){adminNotifBadgeListener.query.off('value',adminNotifBadgeListener.handler);adminNotifBadgeListener=null;}stopManagerSubscriptions();managerData.clear();dashboardTicket++;attendanceTicket++;reportTicket++;payrollTicket++;requestTickets.leaves++;requestTickets.excuses++;ALL_EMPLOYEES={};ALL_WAREHOUSES={};reportData=[];payrollData={};}
// v6.11 (owner): «جدول مواعيد خاص بموظف» lists EVERY active employee (also one not activated yet, marked), sorted by
// name, with the employee number (two people can share a name). Disabled employees are not listed. Keeps the choice.
function fillScheduleEmployees(){
  const sel=document.getElementById('sched-emp-sel');if(!sel)return 0;
  const keep=sel.value,staff=ALL_EMPLOYEES&&typeof ALL_EMPLOYEES==='object'?ALL_EMPLOYEES:{};
  const rows=Object.entries(staff).filter(([,e])=>e&&(e.status==='approved'||e.status==='pending_activation'))
    .sort(([ia,a],[ib,b])=>String(a.name||'').localeCompare(String(b.name||''),'ar')||String(a.empId||'').localeCompare(String(b.empId||''))||ia.localeCompare(ib));
  const first=document.createElement('option');first.value='';first.textContent=rows.length?'اختر...':'لا يوجد موظفون بعد';
  const options=rows.map(([id,e])=>{const o=document.createElement('option');o.value=id;o.textContent=`${e.name||'بدون اسم'}${e.empId?` (${e.empId})`:''}${e.status==='pending_activation'?' — لم يفعّل بعد':''}`;return o;});
  sel.replaceChildren(first,...options);
  if(keep&&rows.some(([id])=>id===keep))sel.value=keep;
  return rows.length;
}
if(typeof populateWHSelects==='function'){const originalPopulate=populateWHSelects;populateWHSelects=function(...args){const result=originalPopulate.apply(this,args);fillScheduleEmployees();return result;};}
loadAllData=async function(){
  showLoading('جاري تحميل البيانات...');
  try{managerData.invalidate();await loadDashboard();populateWHSelects();loadBadges();loadAdminNotifBadge();}
  finally{hideLoading();}
  // v6.0: after the dashboard, pull what is new into this device (one call) and warn once if something needs attention.
  openNotices().catch(()=>{});
};
const requestTickets={leaves:0,excuses:0};
async function loadManagerRequests(collection){
  const ticket=++requestTickets[collection],input=document.getElementById(`${collection}-month`),list=document.getElementById(`${collection}-list`);
  if(!input||!list)return;const month=input.value||secureManagerView.today().slice(0,7);input.value=month;list.replaceChildren(secureManagerView.text('p','جاري تحميل جميع صفحات الفترة...'));
  try{
    const token=managerData.capture(),values=(await Basma.timeout(Basma.call('managerRecords',{kind:'requests',collection,month}),Number(window.BASMA_MANAGER_TIMEOUT_MS)||25000,'managerRecords')).items||{};token.check();if(ticket!==requestTickets[collection]||month!==input.value)return;
    const items=Object.entries(values).map(([key,value])=>({...value,key})).sort((a,b)=>(a.status==='pending'?0:1)-(b.status==='pending'?0:1)||String(b.date).localeCompare(String(a.date))||a.key.localeCompare(b.key));
    let page=0;const size=200;
    const draw=()=>{list.replaceChildren();
      for(const row of items.slice(page*size,(page+1)*size)){
        const card=document.createElement('div');card.className='approval-card';
        const type=collection==='leaves'?({paid:'مدفوعة',unpaid:'غير مدفوعة',sick:'مرضية',emergency:'طارئة',partial:'زمنية'}[row.leaveType]||row.leaveType):(row.type==='late'?`عذر تأخير${row.delayMins?` (${row.delayMins} دقيقة)`:''}`:({no_checkin:'لم يسجل حضورًا (وصل بعد إغلاق بصمة الحضور)',no_checkout:'لم يسجل انصرافًا (انتهى وقت الانصراف)',no_both:'لم يسجل الحضور ولا الانصراف (اليوم نفسه)'}[row.type]||row.type));
        for(const line of [row.empName,row.warehouseName,row.date,type,row.isPartial||row.leaveType==='partial'?`${row.fromTime||''} – ${row.toTime||''}`:'',row.reason,({approved:'مقبول',rejected:'مرفوض',pending:'معلق'}[row.status]||row.status)])if(line)card.appendChild(secureManagerView.text('div',line));
        if(row.status==='pending')for(const [label,status]of [['قبول','approved'],['رفض','rejected']]){
          const button=secureManagerView.text('button',label);button.className='modal-btn';button.addEventListener('click',async()=>{
            button.disabled=true;try{token.check();await Basma.call('reviewRequest',{collection,id:row.key,status});managerData.invalidate();await loadManagerRequests(collection);loadBadges();showToast('تم تحديث الطلب','success');}catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}finally{button.disabled=false;}
          });card.appendChild(button);
        }list.appendChild(card);
      }
      if(!items.length)list.appendChild(secureManagerView.text('p','لا توجد طلبات مطابقة'));
      const pager=document.createElement('div'),back=secureManagerView.text('button','السابق'),next=secureManagerView.text('button','التالي');
      back.disabled=page===0;next.disabled=(page+1)*size>=items.length;back.addEventListener('click',()=>{page--;draw();});next.addEventListener('click',()=>{page++;draw();});
      secureManagerView.pagerLayout(pager,back,secureManagerView.text('span',`${items.length?page*size+1:0}–${Math.min((page+1)*size,items.length)} من ${items.length}`),next);list.appendChild(pager);
    };draw();
  }catch(error){if(ticket!==requestTickets[collection])return;list.replaceChildren(secureManagerView.text('p','تعذر إكمال التحميل؛ لم تُعرض قائمة جزئية. أعد المحاولة.'));showToast(window.BasmaErrors?.message(error)??error.message,'error');}
}
loadLeaves=()=>loadManagerRequests('leaves');loadExcuses=()=>loadManagerRequests('excuses');
function refreshManagerRequests(collection){managerData.invalidate();return loadManagerRequests(collection);}
loadBadges=function(){
  for(const [query,handler]of managerSubscriptions)query.off('value',handler);managerSubscriptions=[];
  const token=managerData.capture(false);
  function watch(query,render){let initial=true;const handler=query.on('value',snapshot=>{try{token.check();render(snapshot);if(!initial){managerData.invalidate();if(currentPage==='leaves')loadLeaves();else if(currentPage==='excuses')loadExcuses();else if(currentPage==='dash')managerLive.soon();}initial=false;}catch(error){if(error.code!=='stale-manager-scope')showToast(window.BasmaErrors?.message(error)??error.message,'error');}});managerSubscriptions.push([query,handler]);}
  for(const [collection,badgeId]of [['leaves','leaves-badge'],['excuses','excuse-badge']])watch(DB.ref(`companies/${COMPANY_ID}/${collection}`).orderByChild('status').equalTo('pending'),snapshot=>{const badge=document.getElementById(badgeId),count=snapshot.numChildren();badge.textContent=count;badge.style.display=count?'inline':'none';});
  const active={assigned:0,started:0};for(const status of ['assigned','started'])watch(DB.ref(`companies/${COMPANY_ID}/missions`).orderByChild('status').equalTo(status),snapshot=>{active[status]=snapshot.numChildren();const badge=document.getElementById('missions-badge');if(!badge)return;badge.textContent=active.assigned+active.started;badge.style.display=active.assigned+active.started?'inline':'none';});
  // Location review UI is retired; do not download its historical record badge.
  const badge=document.getElementById('loc-badge');if(badge)badge.style.display='none';
  managerLive.start(); // v6.17.4: live marker listener (idempotent)
};
// Only unread notifications feed the badge. The history is fetched on its own page.
loadAdminNotifBadge=function(){
  const query=DB.ref(`companies/${COMPANY_ID}/notifications/admin`).orderByChild('read').equalTo(false),token=managerData.capture(false);
  if(adminNotifBadgeListener){adminNotifBadgeListener.query.off('value',adminNotifBadgeListener.handler);}
  const handler=query.on('value',snapshot=>{try{token.check();const count=snapshot.numChildren(),badge=document.getElementById('admin-notif-badge');badge.textContent=count;badge.style.display=count?'inline':'none';adminNotifCount=count; try{const sound=window.BasmaNotifySound;if(sound)sound.track(`manager:${COMPANY_ID}`,sound.keysOf(snapshot,false));}catch{/* v7.0a: sound for a NEW unread notification; a failure never breaks the badge */}}catch{}});
  adminNotifBadgeListener={query,handler};
  try{window.BasmaPush?.refresh();}catch(error){console.warn('push_refresh_failed',error?.code||'error');} // v7.0b: once per open, signed in
};
let dashRefresh=null,dashRefreshAt=0;
async function refreshVisibleManager(){
  if(typeof DB==='undefined'||!DB||document.visibilityState==='hidden')return;managerData.invalidate();
  // focus + pageshow + visibilitychange fire together on return: one dashboard request, and none within 15 s of the last.
  if(currentPage==='dash'){if(dashRefresh)return dashRefresh;if(Date.now()-dashRefreshAt<15000)return;dashRefreshAt=Date.now();dashRefresh=loadDashboard().finally(()=>{dashRefresh=null;});return dashRefresh;}
  managerLive.ran();try{const token=managerData.capture(),base=await managerData.base();token.check();ALL_EMPLOYEES=base.employees;ALL_WAREHOUSES=base.warehouses;secureManagerView.filters();
    if(currentPage==='reports'){if(reportData.length)await generateReport();return;}
    if(currentPage==='payroll'){if(payrollData.rows)await calculatePayroll();return;}
    const run=typeof pageLoaders!=='undefined'?pageLoaders[currentPage]:null;await run?.();
  }catch(error){if(error.code!=='stale-manager-scope')showToast(window.BasmaErrors?.message(error)??error.message,'error');}
}
refreshCurrentPage=()=>{dashToken=null;dashRefreshAt=0;return refreshVisibleManager();}; // v6.14: the ↻ button always loads everything
window.addEventListener?.('focus',refreshVisibleManager);window.addEventListener?.('pageshow',refreshVisibleManager);
document.addEventListener?.('visibilitychange',()=>{if(document.visibilityState==='visible')refreshVisibleManager();});
// v6.17.4 (owner, 6 Dec 2026): live updates instead of a timer. The server moves companies/{cid}/settings/liveAt (a time
// only, no personal data) on every change the manager sees. While this page is visible it listens to that ONE value and asks
// for the existing delta refresh: the first change after a quiet time within LIVE_QUICK_MS, then at most one refresh every
// LIVE_GAP_MS. A change the last refresh already covered (marker older than its server 'since' minus LIVE_COVER_MS) asks for
// nothing. The 20-minute timer runs ONLY while the listener is not connected (fallback). Hidden page: listener off; on return
// the page refreshes as before and the listener catches up. ↻, opening and returning to the page still refresh.
// The listener starts LIVE_START_DELAY_MS after the page opened (v5.11 rule kept: the opening never waits on the realtime
// connection; a network where it stalls just keeps the 20-minute fallback).
const LIVE_START_DELAY_MS=3000,MANAGER_AUTO_REFRESH_MS=1200000,LIVE_GAP_MS=60000,LIVE_QUICK_MS=3000,LIVE_COVER_MS=10000,LIVE_PAGES=['dash','leaves','excuses'];
function liveDelay(now,lastAt){return Math.max(LIVE_QUICK_MS,LIVE_GAP_MS-(now-(Number(lastAt)||0)));}
var managerLive=(()=>{
  const T=globalThis,st={ref:null,handler:null,conn:null,connHandler:null,seen:undefined,timer:null,fallback:null,connected:false,listening:false,pageAt:0,reason:null,armed:false,arming:null};
  const visible=()=>document.visibilityState!=='hidden';
  const covered=v=>{const since=Number(lastManagerHome?.since);return v!=null&&Number.isFinite(Number(v))&&Number.isFinite(since)&&Number(v)<=since-LIVE_COVER_MS;};
  function fallback(){
    const want=visible()&&!(st.connected&&st.listening);
    if(want&&!st.fallback)st.fallback=T.setInterval?.(()=>{if(visible())refreshVisibleManager();},MANAGER_AUTO_REFRESH_MS)||true;
    if(!want&&st.fallback){if(st.fallback!==true)T.clearInterval?.(st.fallback);st.fallback=null;}
  }
  function fire(){st.timer=null;if(!visible()||!LIVE_PAGES.includes(currentPage)||covered(st.seen))return;st.pageAt=Date.now();refreshVisibleManager();}
  function soon(){if(st.timer||!visible())return;const wait=liveDelay(Date.now(),Math.max(Number(dashRefreshAt)||0,st.pageAt));st.timer=T.setTimeout?.(fire,wait)||null;}
  function onValue(snap){const v=snap.val(),prev=st.seen;st.seen=v;if(v==null||v===prev||covered(v))return;soon();}
  function onConn(snap){st.connected=snap.val()===true;fallback();}
  function onCancel(error){st.reason=error?.code||'live-cancelled';st.listening=false;fallback();}
  function detach(){
    if(st.timer){T.clearTimeout?.(st.timer);st.timer=null;st.seen=undefined;} // a waiting change is re-checked on return
    try{st.ref?.off?.('value',st.handler);st.conn?.off?.('value',st.connHandler);}catch(error){st.reason=error?.code||'live-off-failed';}
    st.ref=st.handler=st.conn=st.connHandler=null;st.listening=st.connected=false;
  }
  function start(){
    if(!st.armed){if(!st.arming)st.arming=T.setTimeout?.(()=>{st.arming=null;st.armed=true;start();},LIVE_START_DELAY_MS)||true;fallback();return;}
    if(!st.ref&&visible()&&typeof DB!=='undefined'&&DB&&typeof COMPANY_ID!=='undefined'&&COMPANY_ID){
      try{st.ref=DB.ref(`companies/${COMPANY_ID}/settings/liveAt`);st.handler=st.ref.on('value',onValue,onCancel);st.listening=true;
        st.conn=DB.ref('.info/connected');st.connHandler=st.conn.on('value',onConn);}
      catch(error){st.reason=error?.code||'live-unavailable';detach();} // no listener: the 20-minute fallback below stays on
    }
    fallback();
  }
  function stop(){detach();if(st.arming&&st.arming!==true)T.clearTimeout?.(st.arming);st.arming=null;st.armed=false;if(st.fallback&&st.fallback!==true)T.clearInterval?.(st.fallback);st.fallback=null;}
  document.addEventListener?.('visibilitychange',()=>{if(visible())start();else{detach();fallback();}});
  window.addEventListener?.('basma-session-ended',stop);
  return {start,stop,soon,ran(){st.pageAt=Date.now();},state:()=>({listening:st.listening,connected:st.connected,fallback:!!st.fallback,waiting:!!st.timer,seen:st.seen,reason:st.reason})};
})();
managerLive.start();
window.addEventListener?.('basma-session-ended',clearManagerData);
window.addEventListener?.('basma-manager-mutated',()=>{managerData.invalidate();});
if(typeof pageLoaders!=='undefined'){pageLoaders.leaves=()=>loadLeaves();pageLoaders.excuses=()=>loadExcuses();}

saveTimeWindows=async function(){
  const v=id=>document.getElementById(id).value,checkIn={from:v('ci-from'),to:v('ci-to')},checkOut={from:v('co-from'),to:v('co-to')};
  if(crossesMidnight(checkIn,checkOut)){showToast(MIDNIGHT_MSG,'error');return;}
  if(checkOut.from<checkIn.to){showToast(OVERLAP_MSG,'error');setNote('tw-overlap-note',OVERLAP_MSG);return;}
  try{await Basma.call('managerSettings',{action:'timeWindows',checkIn,checkOut,startTime:v('start-time')||null});setNote('tw-overlap-note','');showToast('تم حفظ نوافذ الوقت','success');}
  catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}
};
if(typeof loadEmpSchedule==='function'){const originalLoad=loadEmpSchedule;loadEmpSchedule=function(...args){const result=originalLoad.apply(this,args);const emp=ALL_EMPLOYEES[document.getElementById('sched-emp-sel')?.value]||{};
  const start=document.getElementById('sched-start');if(start)start.value=emp.schedule?.startTime||'';renderDays('sched-days',emp.workDays);
  empLocDraft=emp.geoZone?.lat!=null?{lat:emp.geoZone.lat,lng:emp.geoZone.lng,radius:emp.geoZone.radius}:null;
  const mode=document.getElementById('sched-loc-mode');if(mode)mode.value=empLocDraft?'other':'branch';showEmpLoc();setNote('sched-overlap-note',overlaps(emp.schedule)?overlapText(emp.schedule):'');return result;};}
saveEmpSchedule=async function(){
  const eid=document.getElementById('sched-emp-sel').value;if(!eid)return;const v=id=>document.getElementById(id).value;
  const schedule={checkIn:{from:v('sched-ci-from'),to:v('sched-ci-to')},checkOut:{from:v('sched-co-from'),to:v('sched-co-to')},startTime:v('sched-start')||null,workDays:readDays('sched-days')};
  if(!schedule.checkIn.from||!schedule.checkIn.to||!schedule.checkOut.from||!schedule.checkOut.to){showToast('أدخل جميع الأوقات','error');return;}
  if(crossesMidnight(schedule.checkIn,schedule.checkOut)){showToast(MIDNIGHT_MSG,'error');return;}
  if(schedule.checkOut.from<schedule.checkIn.to){showToast(OVERLAP_MSG,'error');setNote('sched-overlap-note',OVERLAP_MSG);return;}
  const other=document.getElementById('sched-loc-mode')?.value==='other';
  if(other&&!empLocDraft){showToast('اختر نقطة موقع العمل على الخريطة أولًا','error');return;}
  schedule.location=other?empLocDraft:'branch';
  try{await Basma.call('managerSettings',{action:'employeeSchedule',employeeId:eid,schedule});
    ALL_EMPLOYEES[eid]={...ALL_EMPLOYEES[eid],schedule:{checkIn:schedule.checkIn,checkOut:schedule.checkOut,...(schedule.startTime?{startTime:schedule.startTime}:{})},workDays:schedule.workDays,geoZone:other?{...empLocDraft,enabled:true}:null};setNote('sched-overlap-note','');refreshOverlapWarnings();showToast('تم حفظ جدول الموظف ✅','success');}
  catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}
};

if(typeof clearEmpSchedule==='function'){const originalClear=clearEmpSchedule;clearEmpSchedule=async function(...args){
  const eid=document.getElementById('sched-emp-sel')?.value,result=await originalClear.apply(this,args);
  // The server returns him to his branch location as well (v5.18).
  if(eid&&ALL_EMPLOYEES[eid]&&!ALL_EMPLOYEES[eid].schedule){ALL_EMPLOYEES[eid].geoZone=null;delete ALL_EMPLOYEES[eid].workDays;empLocDraft=null;setNote('sched-overlap-note','');refreshOverlapWarnings();const mode=document.getElementById('sched-loc-mode');if(mode)mode.value='branch';renderDays('sched-days',null);showEmpLoc();}
  return result;};}

async function renderLocalCard(){
  const status=document.getElementById('local-data-status');if(!status)return;
  const s=await localData.open().catch(error=>{status.textContent='تعذّر فتح البيانات المحلية: '+(window.BasmaErrors?.message(error)??error.message);return null;});
  const warn=await localData.warnings();setNote('local-data-warn',warn.join(' • '));
  if(!s)return;const st=await s.stats(),when=t=>t?new Date(t).toLocaleString('ar',{timeZone:COMPANY_INFO.timeZone||'UTC'}):'—',info=s.info||{};
  status.replaceChildren(...[
    `السجلات على هذا الجهاز: حضور ${st.counts.records} • إجازات ${st.counts.leaves} • أعذار ${st.counts.excuses} • رواتب أشهر مغلقة ${st.counts.payroll}`,
    `آخر مزامنة: ${when(st.lastPullAt)} • آخر نسخة احتياطية: ${when(st.lastBackupAt)}`,
    `الحفظ الدائم في المتصفح: ${localData.persisted?'مضمون':'غير مضمون'}`,
    `الخادم يحتفظ بآخر ${info.keepDays||45} يومًا فقط${info.purgeStart?` (يبدأ الحذف ${info.purgeStart})`:''}. الأقدم يبقى على هذا الجهاز وفي النسخ الاحتياطية فقط.`
  ].map(line=>secureManagerView.text('div',line)));
}
// v6.1 (owner, 25 Nov 2026): no sync button. The phone syncs by itself when the app opens and when the manager comes
// back after at least 5 minutes in the background. No polling. A failed sync shows a short message and retries next time.
async function autoSync(reason){
  try{await localData.open(true);}catch{}
  if(localData.failed)showToast('⚠️ '+SYNC_FAILED,'info');
  if(currentPage==='settings')renderLocalCard();
  return reason;
}
let hiddenAt=null;
document.addEventListener?.('visibilitychange',()=>{
  if(document.visibilityState==='hidden'){hiddenAt=Date.now();return;}
  if(hiddenAt&&Date.now()-hiddenAt>=5*60000&&typeof COMPANY_ID!=='undefined'&&COMPANY_ID)autoSync('resume');
  hiddenAt=null;
});
// v6.2 (owner, 25 Nov 2026): on open the phone only syncs by itself; no retention notice, no consent.
async function openNotices(){ await autoSync('open'); }
// v6.3 (owner, 25 Nov 2026): no password. One short note before saving; the file is plain (company ID, integrity check
// and the server's signatures inside).
window.localExport=async function(){
  const s=await localData.open().catch(()=>null);if(!s){showToast('البيانات المحلية غير متاحة','error');return;}
  if(!await BasmaDialogs.confirm('تصدير نسخة احتياطية','هذا الملف يحوي بيانات موظفيك، احفظه في مكان آمن','حفظ','btn-gold'))return;
  showLoading('جاري تجهيز النسخة...');
  try{
    const file=await s.exportBackup(),blob=new Blob([JSON.stringify(file)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download=`basma-backup-${secureManagerView.today()}.json`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    showToast(`تم حفظ نسخة فيها ${file.count} سجلًا`,'success');
  }catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}finally{hideLoading();await renderLocalCard();}
};
window.localImport=function(){const input=document.getElementById('local-import-file');if(input){input.value='';input.click();}};
document.getElementById('local-import-file')?.addEventListener('change',async event=>{
  const file=event.target.files?.[0];if(!file)return;const s=await localData.open().catch(()=>null);if(!s){showToast('البيانات المحلية غير متاحة','error');return;}
  let parsed;try{parsed=JSON.parse(await file.text());}catch{showToast('هذا الملف ليس نسخة احتياطية من بصمة؛ لم يُستورد أي شيء','error');return;}
  // Only an OLD password-protected file (v1) asks for its password.
  let password=null;
  if(s.needsPassword(parsed)){const answer=await BasmaDialogs.form('نسخة قديمة محمية',[{id:'p',label:'كلمة سر هذه النسخة القديمة',type:'password'}]);if(!answer)return;password=answer.p;}
  showLoading('جاري الاستيراد...');
  try{const r=await s.importBackup(parsed,password);showToast(r.imported?`تمت إضافة ${r.imported} سجلًا${r.kept?`، و${r.kept} موجودة أصلًا بقيت كما هي`:''}`:`لا جديد: كل السجلات (${r.kept}) موجودة أصلًا على هذا الجهاز`,'success');}
  catch(error){showToast(error?.code==='basma/import-refused'?String(error.message):(window.BasmaErrors?.message(error)??'تعذّر الاستيراد؛ لم يُستورد أي شيء'),'error');}finally{hideLoading();await renderLocalCard();} // our own Arabic refusal texts
});
// Direct database mutations in the original manager UI must also evict cached metadata.
for(const name of ['saveEmpSchedule','clearEmpSchedule','addWarehouse','editWH','saveWhSchedule','clearWhSchedule','whGzSave','saveTimeWindows','addHoliday','deleteHoliday','saveGeoZone','approveEmp','rejectEmp']){
  const original=window[name];if(typeof original!=='function')continue;
  window[name]=async function(...args){managerData.invalidate();dashToken=null;try{return await original.apply(this,args);}finally{managerData.invalidate();dashToken=null;}};
}

// ---- v5.10: list pages through managerList, branch changes through managerBranch (no direct database reads). ----
// Each page call has a 20 s limit; loading, error (Arabic + code + retry) and empty states are explicit.
const managerListTimeout=()=>Number(window.BASMA_LIST_TIMEOUT_MS)||20000;
async function managerListPage(kind,cursor){
  const t0=Basma.clock();
  try{const value=await Basma.timeout(Basma.call('managerList',cursor?{kind,cursor}:{kind}),managerListTimeout(),'managerList');Basma.trace(`الدالة managerList ${kind}`,t0,true);return value;}
  catch(error){Basma.trace(`الدالة managerList ${kind}`,t0,false,error?.code||'error');throw error;}
}
// Employees and branches: every page (the plan limits staff); returns items in server order plus branch counts.
async function managerListAll(kind){
  const items={},counts={};let cursor=null;
  for(let i=0;i<50;i++){const page=await managerListPage(kind,cursor);for(const id of page.order||Object.keys(page.items||{}))if(page.items?.[id])items[id]=page.items[id];Object.assign(counts,page.counts||{});if(!page.next)return {items,counts};cursor=page.next;}
  throw Object.assign(new Error('القائمة أطول من المتوقع'),{code:'basma/too-many-pages'});
}
const managerListState=(box,kind,options)=>{if(box)box.replaceChildren(Basma.stateBox(kind,options));};
const managerErrorText=error=>window.BasmaErrors?.message(error,'')||error?.message||'';
const listTickets={};
// Runs one list load; a newer load of the same list (or a logout) makes the older answer ignored.
async function managerListLoad(name,box,load,{loading='جاري التحميل...'}={}){
  const ticket=listTickets[name]=(listTickets[name]||0)+1,token=managerData.capture(false);
  managerListState(box,'loading',{text:loading});
  try{const value=await load();token.check();return ticket===listTickets[name]?value:null;}
  catch(error){if(ticket!==listTickets[name]||error?.code==='stale-manager-scope')return null;managerListState(box,'error',{text:'تعذر تحميل القائمة. '+managerErrorText(error),error,retry:()=>pageLoaders[currentPage]?.()});return null;}
}
async function refreshStaff(){const [staff,branches]=await Promise.all([managerListAll('employees'),managerListAll('warehouses')]);ALL_EMPLOYEES=staff.items;ALL_WAREHOUSES=branches.items;fillScheduleEmployees();return {staff,branches};}

loadEmployees=async function(){
  const grid=document.getElementById('emp-grid');
  const value=await managerListLoad('employees',grid,refreshStaff,{loading:'جاري تحميل الموظفين...'});
  if(!value)return;populateWHSelects();filterEmps();loadPendingDevices();
};
// v5.15: fingerprints/devices waiting for the manager's approval (a new device cannot record attendance before).
async function loadPendingDevices(){
  const grid=document.getElementById('emp-grid');if(!grid?.parentElement)return;
  let box=document.getElementById('pending-devices-section');
  if(!box){box=document.createElement('div');box.id='pending-devices-section';grid.parentElement.insertBefore(box,grid);}
  let value;try{value=await managerListPage('devices');}catch(error){box.replaceChildren(Basma.stateBox('error',{text:'تعذر تحميل الأجهزة بانتظار الاعتماد. '+managerErrorText(error),error,retry:()=>loadPendingDevices()}));return;}
  const ids=value.order||[];
  if(!ids.length){box.replaceChildren();return;}
  const title=secureManagerView.text('div',`📱 أجهزة بانتظار الاعتماد (${ids.length})`);title.className='section-title';
  box.replaceChildren(title,...ids.map(eid=>{
    const d=value.items[eid]||{},row=document.createElement('div');row.className='approval-card';row.setAttribute?.('data-employee-id',eid);const buttons=[];
    row.append(secureManagerView.text('div',ALL_EMPLOYEES[eid]?.name||eid),secureManagerView.text('div',`${d.label||'جهاز'} — ${d.registeredAt?new Date(d.registeredAt).toLocaleString('ar'):''}`));
    for(const [label,action,cls] of [['اعتماد الجهاز','approve','btn-green'],['رفض','reject','btn-red']]){
      const button=secureManagerView.text('button',label);button.className=`modal-btn ${cls}`;
      button.addEventListener('click',async()=>{
        if(action==='reject'&&!await BasmaDialogs.confirm('رفض الجهاز','سيُحذف هذا الجهاز وعلى الموظف تسجيل البصمة من جديد (وتحتاج اعتمادك).','رفض'))return;
        for(const b of buttons)b.disabled=true;
        try{await Basma.timeout(Basma.call('managerDevice',{action,employeeId:eid}),managerListTimeout(),'managerDevice');showToast(action==='approve'?'تم اعتماد الجهاز':'تم رفض الجهاز','success');}
        catch(error){showToast('تعذر الحفظ. '+managerErrorText(error),'error');}
        loadPendingDevices();
      });buttons.push(button);row.appendChild(button);
    }
    return row;
  }));
}
loadApprovals=async function(){
  const list=document.getElementById('approvals-list');if(!list)return;
  const value=await managerListLoad('approvals',list,()=>managerListAll('employees'));if(!value)return;
  const items=Object.entries(value.items).filter(([,e])=>e.status==='pending');
  if(!items.length){managerListState(list,'empty',{text:'لا توجد طلبات'});return;}
  list.replaceChildren(...items.map(([key,emp])=>{const card=document.createElement('div');card.className='approval-card';card.append(secureManagerView.text('div',emp.name),secureManagerView.text('div',`${emp.empId||''} | ${emp.role||''}`));
    for(const [label,fn]of [['قبول',approveEmp],['رفض',rejectEmp]]){const button=secureManagerView.text('button',label);button.className='modal-btn';button.addEventListener('click',()=>fn(key,emp.name));card.appendChild(button);}return card;}));
};

loadWarehouses=async function(){
  const list=document.getElementById('warehouses-list');
  const value=await managerListLoad('warehouses',list,refreshStaff,{loading:'جاري تحميل الفروع...'});
  if(!value)return;populateWHSelects();
  const entries=Object.entries(ALL_WAREHOUSES);
  if(!entries.length){managerListState(list,'empty',{text:'لا توجد فروع بعد. أضف أول فرع من الأعلى.'});return;}
  list.replaceChildren(...entries.map(([id,wh])=>{
    const card=document.createElement('div');card.className='wh-card-admin';
    const info=document.createElement('div');info.className='wh-info';
    const name=secureManagerView.text('div',`🏭 ${wh.name||''}`);name.className='wh-name';
    const meta=secureManagerView.text('div',`${value.branches.counts[id]||0} موظف`);meta.className='wh-meta';
    const badges=document.createElement('div');badges.style.cssText='margin-top:4px;display:flex;flex-direction:column;gap:2px';
    const gz=wh.geoZone?.lat?secureManagerView.text('span',`📍 موقع محدد (${wh.geoZone.radius||300}م)`):secureManagerView.text('span','📍 لا يوجد موقع');gz.style.cssText=`font-size:11px;color:var(${wh.geoZone?.lat?'--green':'--text2'})`;
    const sc=wh.schedule?secureManagerView.text('span',`⏰ ${wh.schedule.checkIn?.from||'--'} – ${wh.schedule.checkOut?.to||'--'}`):secureManagerView.text('span','⏰ لا يوجد دوام خاص');sc.style.cssText=`font-size:11px;color:var(${wh.schedule?'--gold':'--text2'})`;
    badges.append(gz,sc);
    if(overlaps(wh.schedule)){const warn=secureManagerView.text('span','⚠️ أوقات متداخلة — صحّح دوام الفرع');warn.style.cssText='font-size:11px;color:var(--red);font-weight:700';badges.append(warn);}
    info.append(name,meta,badges);
    const actions=document.createElement('div');actions.className='wh-actions';
    for(const [label,cls,fn]of [['⏰','btn-gold',()=>showWhScheduleModal(id)],['📍','btn-green',()=>whSetGeoZone(id)],['✏️','btn-gray',()=>editWH(id)],['🗑','btn-red',()=>deleteWH(id)]]){const button=secureManagerView.text('button',label);button.className=`modal-btn ${cls}`;button.addEventListener('click',fn);actions.appendChild(button);}
    card.append(info,actions);return card;
  }));
};
// One branch change at a time; buttons stay disabled until the server answers (20 s limit), then the list reloads.
let branchBusy=false;
async function branchChange(payload,done,{button}={}){
  if(branchBusy)return false;branchBusy=true;if(button)button.disabled=true;
  try{await Basma.timeout(Basma.call('managerBranch',payload),managerListTimeout(),'managerBranch');showToast(done,'success');managerData.invalidate();loadWarehouses();return true;}
  catch(error){showToast('تعذر حفظ التغيير. '+managerErrorText(error),'error');return false;}
  finally{branchBusy=false;if(button)button.disabled=false;}
}
addWarehouse=async function(){
  const input=document.getElementById('new-wh-name'),name=input.value.trim();
  if(!name){showToast('أدخل اسم الفرع','error');return;}
  if(await branchChange({action:'add',name},'تم إضافة الفرع',{button:document.querySelector('[data-basma-click="addWarehouse()"]')}))input.value='';
};
editWH=async function(id){
  const answer=await BasmaDialogs.form('تعديل اسم الفرع',[{id:'name',label:'اسم الفرع',value:ALL_WAREHOUSES[id]?.name||''}]);
  const name=answer?.name?.trim();if(!name)return;await branchChange({action:'rename',id,name},'تم التعديل');
};
deleteWH=async function(id){
  if(!await BasmaDialogs.confirm('حذف الفرع',`هل تريد حذف الفرع «${ALL_WAREHOUSES[id]?.name||''}»؟`,'حذف'))return;
  await branchChange({action:'delete',id},'تم الحذف');
};
// v5.17 (owner Q3 = A): work days per branch, optional override per employee; start time decides lateness (Q2 = B).
const DAY_NAMES=['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
function renderDays(id,values){
  const box=document.getElementById(id);dayInputs[id]=[];if(!box)return;const chosen=new Set(Object.values(values||{}).map(Number));box.replaceChildren();
  DAY_NAMES.forEach((name,day)=>{const label=document.createElement('label');label.style.cssText='display:flex;gap:4px;align-items:center;padding:6px 8px;border:1px solid var(--border);border-radius:8px;font-size:12px';
    const input=document.createElement('input');input.type='checkbox';input.value=String(day);input.checked=chosen.has(day);dayInputs[id].push(input);label.append(input,document.createTextNode(name));box.append(label);});
}
const dayInputs={};
const readDays=id=>{const list=(dayInputs[id]||[]).filter(x=>x.checked).map(x=>Number(x.value));return list.length?list:null;};
const crossesMidnight=(...windows)=>windows.some(w=>w.from&&w.to&&w.from>=w.to);
const MIDNIGHT_MSG='كل نافذة يجب أن تبدأ وتنتهي في اليوم نفسه (مثل 08:00 إلى 09:00)';
// v5.19 (owner, 24 Nov 2026): the check-out window starts at or after the check-in window ends (same day).
// New saves are refused (here and on the server). Existing overlaps are NOT changed: the manager sees a warning.
const OVERLAP_MSG='أوقات متداخلة: وقت الانصراف يجب أن يبدأ عند نهاية وقت الحضور أو بعده';
const overlapsPair=(i,o)=>!!(i?.from&&i?.to&&o?.from&&i.from<=o.from&&o.from<i.to); // overnight pairs (out earlier on the clock) are not flagged
const overlaps=s=>overlapsPair(s?.checkIn,s?.checkOut);
const overlapText=s=>`⚠️ أوقات متداخلة: الحضور ${s.checkIn.from}–${s.checkIn.to} والانصراف يبدأ ${s.checkOut.from}. يعمل الجدول كما هو، لكن صحّحه ليبدأ الانصراف عند ${s.checkIn.to} أو بعده.`;
function setNote(id,text){const el=document.getElementById(id);if(!el)return;el.textContent=text||'';el.style.display=text?'block':'none';}
function refreshOverlapWarnings(){
  const names=Object.values(typeof ALL_EMPLOYEES==='object'?ALL_EMPLOYEES:{}).filter(e=>e?.status!=='rejected'&&overlaps(e.schedule)).map(e=>e.name||'');
  setNote('sched-overlap-warn',names.length?`⚠️ أوقات متداخلة في الجدول الخاص لـ: ${names.join('، ')}. اختر كل موظف وصحّح أوقاته.`:'');
}
showWhScheduleModal=function(id){
  whSchedCurrentId=id;const sc=ALL_WAREHOUSES[id]?.schedule||{};
  document.getElementById('wh-start').value=sc.startTime||'';renderDays('wh-days',ALL_WAREHOUSES[id]?.workDays);setNote('wh-overlap-note',overlaps(sc)?overlapText(sc):'');
  document.getElementById('wh-sched-modal-title').textContent='⏰ دوام: '+(ALL_WAREHOUSES[id]?.name||'');
  for(const [field,value]of [['wh-ci-from',sc.checkIn?.from],['wh-ci-to',sc.checkIn?.to],['wh-co-from',sc.checkOut?.from],['wh-co-to',sc.checkOut?.to]])document.getElementById(field).value=value||'';
  document.getElementById('wh-sched-modal').style.display='flex';
};
saveWhSchedule=async function(){
  const v=id=>document.getElementById(id).value,schedule={checkIn:{from:v('wh-ci-from'),to:v('wh-ci-to')},checkOut:{from:v('wh-co-from'),to:v('wh-co-to')}};
  if(!schedule.checkIn.from||!schedule.checkIn.to||!schedule.checkOut.from||!schedule.checkOut.to){showToast('أدخل جميع الأوقات','error');return;}
  if(crossesMidnight(schedule.checkIn,schedule.checkOut)){showToast(MIDNIGHT_MSG,'error');return;}
  if(schedule.checkOut.from<schedule.checkIn.to){showToast(OVERLAP_MSG,'error');setNote('wh-overlap-note',OVERLAP_MSG);return;}
  Object.assign(schedule,{startTime:v('wh-start')||null,workDays:readDays('wh-days')});
  if(await branchChange({action:'schedule',id:whSchedCurrentId,schedule},'تم حفظ أوقات الدوام')){
    const w=ALL_WAREHOUSES[whSchedCurrentId];if(w){w.schedule={checkIn:schedule.checkIn,checkOut:schedule.checkOut,...(schedule.startTime?{startTime:schedule.startTime}:{})};w.workDays=schedule.workDays;}document.getElementById('wh-sched-modal').style.display='none';}
};
clearWhSchedule=async function(){
  if(await branchChange({action:'schedule',id:whSchedCurrentId,schedule:null},'تم إزالة الدوام الخاص بالفرع'))document.getElementById('wh-sched-modal').style.display='none';
};
// The map opens with a saved zone from the loaded list (no database read). One map, two uses (v5.18):
// a branch location (saved at once) or an employee's special work location (kept in the schedule form until "save").
let gzMode='branch',empLocDraft=null;
async function openGzMap(title,zone,saveLabel){
  try{await window.basmaLoadLeaflet();}catch{showToast('تعذر تحميل الخريطة؛ تحقق من الاتصال','error');return;}
  whGzLat=null;whGzLng=null;
  document.getElementById('wh-gz-modal-title').textContent=title;
  const save=document.getElementById('wh-gz-save-btn');if(save)save.textContent=saveLabel;
  document.getElementById('wh-gz-modal').style.display='flex';
  setTimeout(()=>{
    if(!whGzReady){const el=document.getElementById('wh-gz-map');if(!el||!window.L)return;el.replaceChildren();
      whGzMap=L.map('wh-gz-map').setView([24.7136,46.6753],13);
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{attribution:'© Esri — Satellite',maxZoom:19}).addTo(whGzMap);
      whGzMap.on('click',e=>whGzSetLoc(e.latlng.lat,e.latlng.lng));whGzReady=true;}
    whGzMap.invalidateSize();
    const r=zone?.radius||300;document.getElementById('wh-gz-radius-val').value=r>=1000?(r/1000).toFixed(1):r;document.getElementById('wh-gz-radius-unit').value=r>=1000?'km':'m';
    if(zone?.lat!=null){whGzSetLoc(zone.lat,zone.lng);whGzMap.setView([zone.lat,zone.lng],16);}
  },300);
}
whSetGeoZone=function(id){
  gzMode='branch';whGzCurrentId=id;
  openGzMap('📍 موقع: '+(ALL_WAREHOUSES[id]?.name||''),ALL_WAREHOUSES[id]?.geoZone,'💾 حفظ موقع الفرع');
};
const zoneLabel=z=>z?`📍 ${Number(z.lat).toFixed(5)} ، ${Number(z.lng).toFixed(5)} — نطاق ${z.radius>=1000?(z.radius/1000).toFixed(1)+' كم':Math.round(z.radius)+' م'}`:'لم تُحدَّد نقطة بعد';
function showEmpLoc(){
  const mode=document.getElementById('sched-loc-mode')?.value||'branch',box=document.getElementById('sched-loc-box');
  if(box)box.style.display=mode==='other'?'block':'none';
  const text=document.getElementById('sched-loc-text');if(text)text.textContent=zoneLabel(empLocDraft);
}
window.empLocModeChanged=function(){showEmpLoc();};
window.pickEmpLocation=function(){
  const eid=document.getElementById('sched-emp-sel')?.value;if(!eid)return;const emp=ALL_EMPLOYEES[eid]||{};
  const branch=ALL_WAREHOUSES[emp.warehouseId]?.geoZone;
  // Default radius = his branch radius; the map starts at the saved point, else at his branch.
  const start=empLocDraft||(branch?.lat!=null?{lat:branch.lat,lng:branch.lng,radius:branch.radius||300}:{radius:300});
  gzMode='employee';openGzMap('🗺 موقع عمل: '+(emp.name||''),start,'✔ اعتماد هذه النقطة للموظف');
};
whGzSave=async function(){
  if(!whGzLat||!whGzLng){showToast('حدد الموقع على الخريطة أولاً','error');return;}
  if(gzMode==='employee'){
    empLocDraft={lat:whGzLat,lng:whGzLng,radius:Math.round(whGzGetRadius())};gzMode='branch';
    document.getElementById('wh-gz-modal').style.display='none';showEmpLoc();
    showToast('تم اختيار النقطة؛ اضغط «حفظ جدول الموظف» لاعتمادها','info');return;
  }
  if(await branchChange({action:'geoZone',id:whGzCurrentId,geoZone:{lat:whGzLat,lng:whGzLng,radius:whGzGetRadius()}},'تم حفظ موقع الفرع ✅'))document.getElementById('wh-gz-modal').style.display='none';
};
// Branch list for the "add employee" panel from the loaded list.
const originalToggleAddEmpPanel=typeof toggleAddEmpPanel==='function'?toggleAddEmpPanel:()=>{};
toggleAddEmpPanel=function(){
  originalToggleAddEmpPanel();
  const panel=document.getElementById('add-emp-panel'),select=document.getElementById('ae-wh');
  if(panel?.style.display!=='block'||!select)return;
  const fill=()=>{select.replaceChildren(Object.assign(document.createElement('option'),{value:'',textContent:'اختر الفرع...'}));for(const [id,wh]of Object.entries(ALL_WAREHOUSES).filter(([,wh])=>wh.active!==false))select.appendChild(Object.assign(document.createElement('option'),{value:id,textContent:wh.name||id}));};
  fill();if(!Object.keys(ALL_WAREHOUSES).length)managerListAll('warehouses').then(v=>{ALL_WAREHOUSES=v.items;fill();}).catch(error=>showToast('تعذر تحميل الفروع. '+managerErrorText(error),'error'));
};

loadSettings=async function(){
  const t0=Basma.clock();
  try{
    const {settings:s={}}=await managerListPage('settings');Basma.trace('الإعدادات',t0,true);
    document.getElementById('ci-from').value=s.checkIn?.from||'08:00';document.getElementById('ci-to').value=s.checkIn?.to||'09:00';
    document.getElementById('co-from').value=s.checkOut?.from||'16:00';document.getElementById('co-to').value=s.checkOut?.to||'17:00';
    loadHolidays(s.holidays||{});
  }catch(error){showToast('تعذر تحميل الإعدادات؛ لا تحفظ قبل «إعادة المحاولة». '+managerErrorText(error),'error');}
};

// Newest first, 50 per page, "عرض المزيد" for older messages.
loadMessages=async function(){
  const list=document.getElementById('sent-messages-list'),select=document.getElementById('msg-emp-select');
  const value=await managerListLoad('messages',list,async()=>{const [staff,page]=await Promise.all([managerListAll('employees'),managerListPage('messages')]);ALL_EMPLOYEES=staff.items;return page;},{loading:'جاري تحميل الرسائل...'});
  if(!value)return;
  const previous=select.value;select.replaceChildren(Object.assign(document.createElement('option'),{value:'',textContent:'اختر موظفاً...'}));
  for(const [id,e]of Object.entries(ALL_EMPLOYEES).filter(([,e])=>e.status==='approved'))select.appendChild(Object.assign(document.createElement('option'),{value:id,textContent:e.name}));
  if(previous)select.value=previous;
  const draw=page=>{
    for(const key of page.order||[]){const m=page.items[key];if(!m)continue;const item=document.createElement('div');item.className='msg-item';
      const head=document.createElement('div');head.className='msg-head';head.append(Object.assign(secureManagerView.text('span',ALL_EMPLOYEES[m.empId]?.name||m.empName||'موظف'),{className:'msg-emp'}),Object.assign(secureManagerView.text('span',m.read?'قُرئت':'لم تُقرأ'),{className:`msg-read ${m.read?'read':'unread'}`}));
      item.append(head,secureManagerView.text('div',m.message||''),Object.assign(secureManagerView.text('div',m.createdAt?new Date(m.createdAt).toLocaleString('ar'):''),{className:'msg-time'}));list.appendChild(item);}
    if(page.next){const more=secureManagerView.text('button','عرض المزيد');more.className='modal-btn';more.addEventListener('click',async()=>{more.disabled=true;try{const next=await managerListPage('messages',page.next);more.remove();draw(next);}catch(error){more.disabled=false;showToast('تعذر تحميل المزيد. '+managerErrorText(error),'error');}});list.appendChild(more);}
  };
  list.replaceChildren();if(!(value.order||[]).length){managerListState(list,'empty',{text:'لا توجد رسائل مرسلة'});return;}draw(value);
};

// Missions: newest first, 100 per page; filters apply to the loaded pages; "عرض المزيد" loads older ones.
let missionCache={order:[],items:{},next:null};
loadMissions=async function(){
  const list=document.getElementById('missions-list');if(!list)return;
  const value=await managerListLoad('missions',list,()=>managerListPage('missions'),{loading:'جاري تحميل المهام...'});
  if(!value)return;missionCache={order:[...(value.order||[])],items:{...(value.items||{})},next:value.next};drawMissions();
};
function drawMissions(){
  const list=document.getElementById('missions-list');if(!list)return;
  const emp=document.getElementById('mission-filter-emp')?.value||'all',status=document.getElementById('mission-filter-status')?.value||'all',date=document.getElementById('mission-filter-date')?.value||'';
  const rows=missionCache.order.map(key=>({key,...missionCache.items[key]})).filter(m=>(emp==='all'||m.empId===emp)&&(status==='all'||m.status===status)&&(!date||m.date===date));
  list.replaceChildren();
  if(!rows.length)managerListState(list,'empty',{text:missionCache.order.length?'لا توجد مهام مطابقة للتصفية':'لا توجد مهام'});
  const label={assigned:'🔔 مُسندة',started:'⚡ جارية',completed:'✅ مكتملة'},badge={assigned:'badge-gold',started:'badge-orange',completed:'badge-green'};
  for(const m of rows){
    const card=document.createElement('div');card.className=`mission-card mission-status-${m.status||'assigned'}`;
    const top=document.createElement('div');top.style.cssText='display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px';
    const who=document.createElement('div');who.append(Object.assign(secureManagerView.text('div',m.empName||'--'),{style:'font-size:15px;font-weight:700'}),Object.assign(secureManagerView.text('div',`📍 ${m.location||''}`),{style:'font-size:13px;color:var(--gold);margin-top:2px'}));
    if(m.description)who.appendChild(Object.assign(secureManagerView.text('div',m.description),{style:'font-size:12px;color:var(--text2);margin-top:4px'}));
    top.append(who,Object.assign(secureManagerView.text('span',label[m.status||'assigned']||m.status),{className:`badge ${badge[m.status||'assigned']||''}`}));
    const meta=secureManagerView.text('div',[`📅 ${m.date||''}`,m.expectedTime?`⏰ ${m.expectedTime}`:'',m.startedAt?`بدأت: ${format12(m.startedAt)}`:'',m.completedAt?`انتهت: ${format12(m.completedAt)}`:''].filter(Boolean).join('  •  '));meta.style.cssText='font-size:12px;color:var(--text2);margin-bottom:10px';
    const actions=document.createElement('div');actions.style.cssText='display:flex;gap:8px';
    for(const [text,cls,fn]of [['✏️ تعديل','btn-gray',()=>openMissionModal(m.key)],['🗑 حذف','btn-red',()=>deleteMission(m.key)]]){const button=secureManagerView.text('button',text);button.className=`modal-btn ${cls}`;button.addEventListener('click',fn);actions.appendChild(button);}
    card.append(top,meta,actions);list.appendChild(card);
  }
  if(missionCache.next){const more=secureManagerView.text('button','عرض المزيد');more.className='modal-btn';more.addEventListener('click',async()=>{more.disabled=true;try{const page=await managerListPage('missions',missionCache.next);missionCache.order.push(...(page.order||[]));Object.assign(missionCache.items,page.items||{});missionCache.next=page.next;drawMissions();}catch(error){more.disabled=false;showToast('تعذر تحميل المزيد. '+managerErrorText(error),'error');}});list.appendChild(more);}
}
// Editing a mission fills the form from the loaded list instead of reading the database.
const originalOpenMissionModal=typeof openMissionModal==='function'?openMissionModal:()=>{};
openMissionModal=function(key){
  originalOpenMissionModal();
  if(!key)return;const m=missionCache.items[key];if(!m)return;
  document.getElementById('mission-modal-title').textContent='✏️ تعديل مهمة';document.getElementById('mission-edit-key').value=key;
  document.getElementById('mission-emp-select').value=m.empId||'';
  for(const [field,value]of [['mission-location',m.location],['mission-desc',m.description],['mission-date',m.date],['mission-time',m.expectedTime]])document.getElementById(field).value=value||'';
};

// Activity notifications: newest 50 per page from the server; unread ones shown are marked read in the background.
loadAdminNotifPage=async function(){
  const list=document.getElementById('admin-notif-list');if(!list)return;
  try{window.BasmaNotifySound?.mountToggle(list.parentNode,list);}catch{} // v7.0a: mute/unmute the notification sound
  try{window.BasmaPush?.mount(list.parentNode,list);}catch(error){console.warn('push_mount_failed',error?.code||'error');} // v7.0b: phone notifications
  if(adminNotifPageListener){DB.ref(`companies/${COMPANY_ID}/notifications/admin`).off('value',adminNotifPageListener);adminNotifPageListener=null;}
  const value=await managerListLoad('notifications',list,()=>managerListPage('notifications'),{loading:'جاري تحميل الإشعارات...'});
  if(!value)return;
  const icon={checkin:'⏰',checkout:'🚪',excuse_new:'📝',leave_new:'🌴',reg_new:'👤',mission:'📋'},label={checkin:'تسجيل حضور',checkout:'تسجيل انصراف',excuse_new:'عذر جديد',leave_new:'طلب إجازة',reg_new:'طلب تسجيل',mission:'تحديث مهمة'};
  const draw=page=>{
    const unread={};
    for(const key of page.order||[]){const n=page.items[key];if(!n)continue;if(!n.read)unread[`${key}/read`]=true;
      const item=document.createElement('div');item.style.cssText=`padding:14px 16px;border-radius:12px;margin-bottom:10px;background:var(--surface);border:1px solid ${n.read?'var(--border)':'var(--gold)'};border-right:4px solid ${n.read?'var(--border)':'var(--gold)'}`;
      const head=document.createElement('div');head.style.cssText='display:flex;justify-content:space-between;align-items:center;margin-bottom:6px';
      head.append(Object.assign(secureManagerView.text('span',`${icon[n.type]||'🔔'} ${label[n.type]||''}`),{style:'font-weight:700;font-size:13px'}),Object.assign(secureManagerView.text('span',n.timestamp?new Date(n.timestamp).toLocaleString('ar'):''),{style:'font-size:11px;color:var(--text2)'}));
      item.append(head,Object.assign(secureManagerView.text('div',n.message||''),{style:'font-size:13px;line-height:1.6'}));list.appendChild(item);}
    if(Object.keys(unread).length)DB.ref(`companies/${COMPANY_ID}/notifications/admin`).update(unread).catch(()=>{});
    if(page.next){const more=secureManagerView.text('button','عرض المزيد');more.className='modal-btn';more.addEventListener('click',async()=>{more.disabled=true;try{const next=await managerListPage('notifications',page.next);more.remove();draw(next);}catch(error){more.disabled=false;showToast('تعذر تحميل المزيد. '+managerErrorText(error),'error');}});list.appendChild(more);}
  };
  list.replaceChildren();if(!(value.order||[]).length){managerListState(list,'empty',{text:'🔕 لا توجد إشعارات'});return;}draw(value);
};
// The inline page map holds the original functions; point it at the server-backed loaders.
if(typeof pageLoaders!=='undefined'){pageLoaders.emps=()=>loadEmployees();pageLoaders.warehouses=()=>{window.basmaLoadLeaflet().catch(()=>{});return loadWarehouses();};pageLoaders.messages=()=>loadMessages();pageLoaders.settings=async()=>{window.basmaLoadLeaflet().catch(()=>{});fillScheduleEmployees();refreshOverlapWarnings();renderLocalCard();updateRepDates();await loadSettings();const v=id=>document.getElementById(id)?.value;setNote('tw-overlap-note',overlapsPair({from:v('ci-from'),to:v('ci-to')},{from:v('co-from')})?overlapText({checkIn:{from:v('ci-from'),to:v('ci-to')},checkOut:{from:v('co-from')}}):'');};pageLoaders['admin-notifs']=()=>loadAdminNotifPage();}
// v6.4 (owner, 26 Nov 2026): Leaflet (148 KB) is loaded only when a map is needed, not on every open. Same file on
// this site (/manager/assets/leaflet/), same CSP; marker images come from the same folder.
let leafletLoading=null;
window.basmaLoadLeaflet=function(){
  if(window.L)return Promise.resolve(window.L);
  return leafletLoading||(leafletLoading=new Promise((resolve,reject)=>{
    const css=document.createElement('link');css.rel='stylesheet';css.href='/manager/assets/leaflet/leaflet.css';document.head.appendChild(css);
    const script=document.createElement('script');script.src='/manager/assets/leaflet/leaflet.js';
    script.onload=()=>{if(window.L?.Icon?.Default)window.L.Icon.Default.imagePath='/manager/assets/leaflet/images/';resolve(window.L);};
    script.onerror=()=>{leafletLoading=null;reject(new Error('تعذر تحميل الخريطة؛ تحقق من الاتصال'));};document.head.appendChild(script);
  }));
};
if(typeof _initLeafletMap==='function'){const originalInitMap=_initLeafletMap;window._initLeafletMap=async function(...args){try{await window.basmaLoadLeaflet();}catch{showToast('تعذر تحميل الخريطة؛ تحقق من الاتصال','error');return;}return originalInitMap.apply(this,args);};}
