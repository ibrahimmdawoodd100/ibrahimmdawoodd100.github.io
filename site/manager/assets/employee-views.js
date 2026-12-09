'use strict';
const secureEmployeeDate=()=>BasmaReports.dateAt(new Date(secureAttendanceWindows.now()),COMPANY_INFO.timeZone||'UTC');
function secureZoneCheck(){
  const zone=WAREHOUSE_GEO_ZONE&&WAREHOUSE_GEO_ZONE.enabled!==false?WAREHOUSE_GEO_ZONE:SETTINGS?.geoZone?.enabled?SETTINGS.geoZone:null;
  const alert=document.getElementById('geo-zone-alert');
  if(!zone){GEO_ZONE_OK=true;alert.style.display='none';return true;}
  let message='';
  if(!Number.isFinite(GPS_DATA.lat)||!Number.isFinite(GPS_DATA.lng)){GEO_ZONE_OK=false;message='اسمح بتحديد الموقع وانتظر اكتماله';}
  else{
    const zones=zone.zones?Object.values(zone.zones):[zone],tolerance=Math.min(Math.max(GPS_DATA.accuracy||0,0),150);
    const valid=zones.filter(z=>Number.isFinite(z.lat)&&Number.isFinite(z.lng)&&Number.isFinite(z.radius)&&z.radius>0&&z.radius<=100000);
    const excess=Math.min(...valid.map(z=>getDistanceMeters(GPS_DATA.lat,GPS_DATA.lng,z.lat,z.lng)-z.radius));
    GEO_ZONE_OK=excess<=tolerance;
    if(!GEO_ZONE_OK)message=valid.length?`خارج النطاق بمقدار ${Math.ceil(excess)} متر؛ السماحية ${Math.round(tolerance)} متر، والزائد بعدها ${Math.ceil(excess-tolerance)} متر.`:'يلزم ضبط نطاق الموقع بواسطة المدير';
  }
  alert.style.display=GEO_ZONE_OK?'none':'flex';if(message)alert.querySelector('.gz-text').textContent=message;return GEO_ZONE_OK;
}
checkGeoZone=function(){secureZoneCheck();return secureAttendanceWindows.evaluate();};
getGPS=async function(){
  const dot=document.getElementById('gps-dot'),label=document.getElementById('gps-text');dot.className='gps-dot gps-loading';label.textContent='جاري تحديد الموقع...';
  try{GPS_DATA={...await Basma.getGPS(),name:'موقع الجهاز'};dot.className='gps-dot gps-ok';label.textContent=`الموقع محدد؛ دقة GPS نحو ${Math.round(GPS_DATA.accuracy)} متر`;window.basmaLocationAddress?.({lat:GPS_DATA.lat,lng:GPS_DATA.lng,accuracy:GPS_DATA.accuracy});} /* v6.10: the address in EVERY state (holiday, leave, out of range...), never only after a check-in */
  catch(error){GPS_DATA={lat:null,lng:null,accuracy:null,name:null};dot.className='gps-dot gps-err';label.textContent=window.BasmaErrors?.message(error)??error.message;}
  secureZoneCheck();secureAttendanceWindows.evaluate();
};
checkHoliday=function(date,settings){const day=BasmaReports.dateAt(date,COMPANY_INFO.timeZone||'UTC');return Object.values(settings?.weekendDays??[5]).includes(new Date(`${day}T12:00:00Z`).getUTCDay())||Object.values(settings?.holidays||{}).some(h=>h.date===day&&h.active!==false);};
// v6.15: a refusal because the account is disabled or no longer allowed (server: permission-denied / signed out).
function refusedText(error){const code=String(error?.code||'');return /permission-denied|unauthenticated/.test(code)?'لم يعد حسابك مسموحًا بالتسجيل (موقوف أو تغيّرت صلاحيته). تواصل مع المدير.':'';}
const secureAttendanceWindows=(()=>{
  let anchor=null,clockPending=null,view=null,seeded=null,current=null,knownVersion=null,loadedAt=-Infinity,lastRefusal='';
  const mono=()=>performance.now();
  function now(){return anchor&&mono()-anchor.at<1800000?anchor.server+mono()-anchor.at:NaN;} // 30 min (sleep detector re-anchors after sleep)
  async function sync(){
    if(clockPending)return clockPending;
    clockPending=(async()=>{const before=mono(),result=await Basma.call('serverClock'),after=mono();if(!Number.isFinite(result.serverTime))throw Error('تعذرت مزامنة وقت الخادم');anchor={server:result.serverTime+(after-before)/2,at:after};SERVER_TIME_OFFSET=anchor.server-Date.now();})();
    try{await clockPending;}finally{clockPending=null;}
  }
  // Never replace today's state with an OLDER copy of the same day (a re-read can arrive before the projection
  // trigger has written the new check-in; the attendance answer itself carries the newer state). E2E v5.12.
  const newer=(old,incoming)=>{incoming=incoming||{};if(old?.dateKey&&old.dateKey===incoming.dateKey&&(Number(old.ledgerRevision)||0)>(Number(incoming.ledgerRevision)||0))return old;if(old?.dateKey&&incoming.dateKey&&old.dateKey>incoming.dateKey)return old;if(old?.dateKey&&!incoming.dateKey&&(Number(old.ledgerRevision)||0)>0)return old;return incoming;};
  function apply(home,before=mono()){
    const after=mono();loadedAt=after;lastRefusal='';
    if(!Number.isFinite(home.serverTime))throw Error('تعذرت مزامنة وقت الخادم');
    anchor={server:home.serverTime+(after-before)/2,at:after};SERVER_TIME_OFFSET=anchor.server-Date.now();
    COMPANY_INFO=home.info;SETTINGS=home.settings||{};geocoderConfig=home.geocoder||null;Basma.appVersion?.().then(v=>{const el=document.getElementById('app-version');if(el)el.textContent=`الإصدار ${v}`;}).catch(()=>{});EMP={...home.employee,id:ACTIVATION_UID||EMP.id};
    const wh=home.warehouse||{};WAREHOUSE_GEO_ZONE=(home.employee?.geoZone?.lat!=null&&home.employee.geoZone.enabled!==false?home.employee.geoZone:wh.geoZone)||null; // v5.18: his special work location first
    WAREHOUSE_SCHEDULE=wh.schedule||null; // v6.11: this assignment was inside the comment above since v5.18
    window.basmaShowLastAddress?.(home.date);window.basmaLocationAddressRefresh?.(); // v6.10: the GPS fix may come before the server setting and the branch
    current={today:newer(current?.today,home.today),date:home.date,onLeave:home.onLeave,schedule:EMP.schedule||wh.schedule||SETTINGS,device:home.device||{status:'none'},workDays:Array.isArray(home.workDays)?home.workDays:null,startTime:home.startTime||null};
    knownVersion=home.scheduleVersion??knownVersion;
    for(const id of ['main-wh-name','profile-wh'])document.getElementById(id).textContent=wh.name||EMP.warehouseName||'';
    for(const id of ['splash-company-name','wh-company-name','reg-company-name','main-company-name']){const el=document.getElementById(id);if(el)el.textContent=COMPANY_INFO.nameAr||COMPANY_INFO.name||'الشركة';}
    for(const id of ['splash-logo','wh-logo','reg-logo','login-logo','main-logo']){const el=document.getElementById(id);if(el)el.textContent=COMPANY_INFO.logo||'🏭';}
    return current;
  }
  async function load(){
    if(seeded){const home=seeded;seeded=null;return apply(home);}
    const before=mono(),home=await Basma.call('employeeHome');return apply(home,before);
  }
  function updateToday(snapshot){if(current){current.today=newer(current.today,snapshot.val());view?.evaluate();}}
  function render(cache,stamp){
    const inButton=document.getElementById('btn-checkin'),outButton=document.getElementById('btn-checkout');
    inButton.disabled=true;outButton.disabled=true;
    if(!cache||!Number.isFinite(stamp)){document.getElementById('win-msg').textContent=lastRefusal||'بانتظار مزامنة وقت الخادم والجدول؛ تحقق من الاتصال';return 60000;} // v6.15: a refusal stays visible
    const zone=COMPANY_INFO.timeZone||'UTC',day=BasmaClock.parts(stamp,zone).date,state=cache.today.dateKey===day?cache.today:{};
    if(cache.date!==day){get().refresh();return 1000;}
    const onLeave=cache.onLeave===true;
    // v5.17: work days come from the server (branch, employee override, else company weekend); holidays still apply.
    const holiday=checkHoliday(new Date(stamp),SETTINGS)||(cache.workDays?!cache.workDays.includes(new Date(`${day}T12:00:00Z`).getUTCDay()):false),schedule=cache.schedule;
    document.getElementById('leave-banner').style.display=onLeave?'block':'none';document.getElementById('holiday-banner').style.display=holiday?'block':'none';document.getElementById('fp-card').style.display=onLeave||holiday?'none':'block';
    const incoming=BasmaClock.windowState(stamp,zone,schedule.checkIn),outgoing=BasmaClock.windowState(stamp,zone,schedule.checkOut);
    const geo=secureZoneCheck();
    inButton.disabled=onLeave||holiday||!geo||!incoming.open||!!state.checkIn||!!state.checkOut;
    outButton.disabled=onLeave||holiday||!geo||!outgoing.open||!!state.checkOut||!(state.checkIn||state.checkInExcused);
    // v5.19: the server refuses a check-out within 10 minutes of the check-in; the button waits too.
    const sinceIn=state.checkIn?stamp-Date.parse(state.checkIn):Infinity,waitMins=sinceIn<600000?Math.ceil((600000-sinceIn)/60000):0;
    if(waitMins&&!state.checkOut)outButton.disabled=true;
    // v6.16.1 (owner): after the check-out time ends, a check-in without check-out is shown clearly and points to the excuse.
    const noOut=!onLeave&&!holiday&&!!state.checkIn&&!state.checkOut&&!state.checkOutExcused&&windowEnded(schedule.checkOut,stamp);
    const notStarted=!onLeave&&!holiday&&!state.checkIn&&!state.checkInExcused&&shiftNotStarted(schedule.checkIn,stamp); // v6.16.3 label only
    setProfileStatus(onLeave?'في إجازة':holiday?'عطلة':noOut?'لم يسجل انصرافًا':notStarted?'لم يبدأ دوامك بعد':state.statusLabel||'بانتظار الحضور',noOut?'badge-red':state.attendanceStatus==='excused_out'?'badge-blue':'badge-gray');
    document.getElementById('win-msg').textContent=noOut?'انتهى وقت الانصراف ولم تسجّل انصرافك؛ أرسل عذر «لم أسجل الانصراف» من صفحة الأعذار اليوم':(state.checkInExcused&&!state.checkOut?'العذر معتمد؛ يمكنك تسجيل الانصراف ضمن وقته وبالتحقق من البصمة والموقع':state.statusLabel||'سجّل حضورك ضمن نافذة الدوام')+(state.checkIn&&cache.startTime&&state.delayMins>0?` — متأخر ${state.delayMins} دقيقة`:'')+(waitMins&&!state.checkOut?` — يمكنك الانصراف بعد ${waitMins} دقيقة`:'');
    document.getElementById('tw-in-range').textContent=`${schedule.checkIn.from} — ${schedule.checkIn.to}`;document.getElementById('tw-out-range').textContent=`${schedule.checkOut.from} — ${schedule.checkOut.to}`;
    document.getElementById('tw-in-status').textContent=incoming.label;document.getElementById('tw-out-status').textContent=outgoing.label;
    // v5.15: a fingerprint/device the manager has not approved yet cannot record attendance (the server refuses too).
    if(cache.device?.status==='pending'){inButton.disabled=true;outButton.disabled=true;document.getElementById('win-msg').textContent='بصمتك أو جهازك الجديد بانتظار اعتماد المدير؛ لا يمكن تسجيل الحضور قبل الاعتماد. ستتحدث الصفحة وحدها بعد الاعتماد.';}
    window.basmaRenderPartial?.();
    return Math.min(incoming.nextMs,outgoing.nextMs,waitMins&&!state.checkOut?Math.max(1000,(600000-sinceIn)%60000||60000):Infinity); // re-check each minute while waiting
  }
  function get(){if(!view)view=BasmaClock.controller({now,load,render,refreshMs:0,onError:error=>{lastRefusal=refusedText(error);document.getElementById('btn-checkin').disabled=true;document.getElementById('btn-checkout').disabled=true;document.getElementById('win-msg').textContent=refusedText(error)||(window.BasmaErrors?.message(error)??error.message);}}); /* v6.15: no 15-min reload; open, foreground, schedule change and check-in refresh */return view;}
  function foreground(){if(EMP?.id&&view)get().foreground();}
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')foreground();});
  for(const event of ['focus','pageshow','online','basma-attendance-settled'])window.addEventListener(event,foreground);
  // v5.15: manager changes (schedules, branches, holidays, device approval) reach an open page within ~30 s: one tiny
  // server call returns the company's schedule version; only a CHANGED version re-reads employeeHome.
  async function checkVersion(){
    if(!EMP?.id||!view||document.visibilityState==='hidden')return;
    try{const value=(await Basma.timeout(Basma.call('employeeList',{kind:'version'}),20000,'employeeList')).value??0;if(knownVersion!==null&&value!==knownVersion){knownVersion=value;get().refresh();}else knownVersion=value;}catch(error){if(refusedText(error))get().refresh();} // v6.15: refused (disabled) -> reload shows why
  }
  // v5.16 cost: every 3 min +-30 s (jitter spreads load), only while visible; focus/online/wake re-read at once.
  const pollEvery=()=>{const base=Number(window.BASMA_VERSION_POLL_MS)||600000; /* v6.15: 10 min (was 3), only while visible */return base+(window.BASMA_VERSION_POLL_MS?0:Math.round((Math.random()-0.5)*60000));};
  const schedulePoll=()=>{if(typeof setTimeout==='function')setTimeout(async()=>{await checkVersion();schedulePoll();},pollEvery());};
  schedulePoll();
  // Phone sleep: performance.now() may stop while asleep, so the server-anchored clock would lag. If wall-clock time
  // jumped well past the monotonic clock, re-read (new server-time anchor) before showing any window state.
  let wall=Date.now(),monoAt=mono();
  if(typeof setInterval==='function')setInterval(()=>{const w=Date.now(),m=mono();if((w-wall)-(m-monoAt)>5000)foreground();wall=w;monoAt=m;},2000);
  return {seed:home=>{seeded=home;apply(home);},updateToday,get today(){return current?.today||{};},start:()=>get().start(),refresh:()=>get().foreground(),evaluate:()=>view?.evaluate(),sync,now,ageMs:()=>mono()-loadedAt,cache:()=>current};
})();
loadWinStatus=()=>secureAttendanceWindows.start();
// v6.16 / v6.16.1 (owner table, 1 Dec 2026): the excuse page offers the ONE excuse that applies right now (the server checks
// everything again and decides): 1 no check-in, check-in window closed, check-out time not ended -> no_checkin;
// 2 checked in, no check-out, check-out time ended -> no_checkout; 3 neither, check-out time ended (same day) -> no_both.
function windowEnded(range,stamp){
  if(!range?.from||!range?.to||!Number.isFinite(stamp))return false;
  const at=BasmaClock.parts(stamp,COMPANY_INFO.timeZone||'UTC').seconds,from=BasmaClock.seconds(range.from),to=BasmaClock.seconds(range.to);
  return from<to?at>=to:(at>=to&&at<from);
}
// v6.16.3 (owner): DISPLAY ONLY - today's check-in window has not opened yet (windows never cross midnight).
function shiftNotStarted(range,stamp){
  if(!range?.from||!Number.isFinite(stamp))return false;
  return BasmaClock.parts(stamp,COMPANY_INFO.timeZone||'UTC').seconds<BasmaClock.seconds(range.from);
}
function availableExcuse(){
  try{
    const cache=secureAttendanceWindows.cache?.(),stamp=secureAttendanceWindows.now();
    if(!cache||!Number.isFinite(stamp)||cache.onLeave)return null;
    const parts=BasmaClock.parts(stamp,COMPANY_INFO.timeZone||'UTC'),t=cache.today?.dateKey===parts.date?cache.today:{};
    if(cache.workDays&&!cache.workDays.includes(new Date(`${parts.date}T12:00:00Z`).getUTCDay()))return null;
    if(t.checkOut||t.checkOutExcused||t.checkInExcused)return null;
    const outEnded=windowEnded(cache.schedule?.checkOut,stamp);
    if(t.checkIn)return outEnded?'no_checkout':null;
    if(outEnded)return 'no_both';
    return windowEnded(cache.schedule?.checkIn,stamp)?'no_checkin':null;
  }catch{return null;}
}
function checkinClosedWithoutCheckIn(){return availableExcuse()==='no_checkin';}
const EXCUSE_OPTIONS={
  no_checkin:['🚪 وصلت بعد إغلاق بصمة الحضور (لم أسجل الحضور)','إذا وافق المدير تُفتح بصمة الانصراف ويُحسب اليوم حضورًا بعذر بلا خصم. إذا رفض تبقى بصمة الانصراف مغلقة ويُحسب اليوم غيابًا.'],
  no_checkout:['🚪 انتهى وقت الانصراف ولم أسجل انصرافي','يُقدَّم اليوم نفسه فقط. إذا وافق المدير يُحسب اليوم حضورًا بعذر بلا خصم. إذا رفض يُحسب اليوم غيابًا ويُخصم.'],
  no_both:['🚪 لم أسجل الحضور ولا الانصراف اليوم','يُقدَّم اليوم نفسه فقط. إذا وافق المدير يُحسب اليوم حضورًا بعذر بلا خصم. إذا رفض يُحسب اليوم غيابًا ويُخصم.']
};
if(typeof loadExcusePage==='function'){const originalExcusePage=loadExcusePage;loadExcusePage=async function(...args){
  const result=await originalExcusePage.apply(this,args);
  const late=document.getElementById('et1'),group=late?.closest?.('.radio-group'),type=availableExcuse();
  try{const cache=secureAttendanceWindows.cache?.(),stamp=secureAttendanceWindows.now(),parts=Number.isFinite(stamp)?BasmaClock.parts(stamp,COMPANY_INFO.timeZone||'UTC'):null,t=cache?.today?.dateKey===parts?.date?cache.today:{};
    if(cache&&!cache.onLeave&&!(cache.workDays&&!cache.workDays.includes(new Date(`${parts.date}T12:00:00Z`).getUTCDay()))&&!t.checkIn&&!t.checkInExcused&&shiftNotStarted(cache.schedule?.checkIn,stamp)){const ts=document.getElementById('excuse-ts-val');if(ts){ts.textContent='لم يبدأ دوامك بعد';ts.style.color='var(--text2)';}}}catch{} // v6.16.3 label only
  if(type==='no_checkout'){const ts=document.getElementById('excuse-ts-val');if(ts){ts.textContent='حاضر — لم يسجل انصرافًا (انتهى وقت الانصراف)';ts.style.color='var(--red)';}}
  if(group&&!document.getElementById('et0')&&type){
    const [text,help]=EXCUSE_OPTIONS[type];
    const opt=document.createElement('div');opt.className='radio-opt';
    const input=document.createElement('input');input.type='radio';input.name='excuse-type';input.id='et0';input.value=type;input.checked=true;
    const label=document.createElement('label');label.htmlFor='et0';label.textContent=text;
    opt.append(input,label);group.insertBefore(opt,group.firstChild);
    const hint=document.createElement('div');hint.id='et0-hint';hint.style.cssText='font-size:12px;color:var(--text2);margin-top:6px';
    hint.textContent=help;
    group.appendChild(hint);
    for(const node of group.children||[])if(node!==hint&&/^العذر للتأخير فقط/.test(String(node.textContent||'')))node.style.display='none'; // the lateness-only hint does not apply here
  }
  return result;
};}
loadTodayStats=async function(){
  const raw=secureAttendanceWindows.today,day=raw.dateKey===secureEmployeeDate()?raw:{};
  const clock=value=>new Date(value).toLocaleTimeString('ar',{timeZone:COMPANY_INFO.timeZone||'UTC',hour:'2-digit',minute:'2-digit'});
  document.getElementById('stat-in').textContent=day.checkIn?clock(day.checkIn):day.checkInExcused?'بعذر':'—';
  document.getElementById('stat-out').textContent=day.checkOut?clock(day.checkOut):day.checkOutExcused?'بعذر':'—';
  document.getElementById('stat-hrs').textContent=day.actualWorkMinutes==null?'—':`${(day.actualWorkMinutes/60).toFixed(1)} ساعة`;
  document.getElementById('stat-delay').textContent=day.delayMins?`${day.delayMins} دقيقة`:'—';document.getElementById('stat-loc').textContent=day.locationName||'—';
};
submitExcuse=async function(){
  try{await Basma.call('submitRequest',{kind:'excuse',reason:document.getElementById('excuse-reason').value,type:document.querySelector('input[name="excuse-type"]:checked')?.value});showToast('أُرسل العذر بتاريخ الخادم','success');loadExcusePage();}catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}
};
loadHistory=async function(){
  const container=document.getElementById('main-tab-hist');container.replaceChildren();
  const title=document.createElement('h2');title.textContent='سجلاتي';container.appendChild(title);
  try{
    const snapshot=await DB.ref(`companies/${COMPANY_ID}/records`).orderByChild('empId').equalTo(EMP.id).limitToLast(200).once('value');
    const records=Object.values(snapshot.val()||{}).sort((a,b)=>(b.dateKey||b.timestamp).localeCompare(a.dateKey||a.timestamp));
    // v6.16.2 (owner): a CLOSED day from 2 Dec 2026 with a check-in, no check-out and no approved excuse = absent (no extra read).
    const byDay={};for(const r of records){const d=r.dateKey||BasmaReports.dateAt(r.timestamp,COMPANY_INFO.timeZone||'UTC');(byDay[d]||(byDay[d]={}))[r.type]=true;}
    let todayKey='';try{todayKey=secureEmployeeDate();}catch{} const shown={};
    for(const record of records){
      const day=record.dateKey||BasmaReports.dateAt(record.timestamp,COMPANY_INFO.timeZone||'UTC'),flags=byDay[day]||{};
      if(!shown[day]){shown[day]=true;if(flags.in&&!flags.out&&!flags.excused&&day>='2026-12-02'&&todayKey&&day<todayKey){const note=document.createElement('div');note.className='today-status-card';note.style.color='var(--red)';note.textContent=`${day} — غائب: لم يسجل انصرافًا ولا عذر (إن كان لديك عذر قيد المراجعة فلا خصم حتى يقرر المدير)`;container.appendChild(note);}}
      const card=document.createElement('div');card.className='today-status-card';
      const label={in:'حضور',out:'انصراف',excused:'عذر معتمد',mission_start:'بدء مهمة',mission_end:'إنهاء مهمة',departure:'مغادرة زمنية',return:'عودة من إجازة زمنية'}[record.type]||'سجل حضور';
      const stamp=record.type==='excused'?'':new Date(record.timestamp).toLocaleTimeString('ar',{timeZone:COMPANY_INFO.timeZone||'UTC',hour:'2-digit',minute:'2-digit'});
      card.textContent=`${record.dateKey||BasmaReports.dateAt(record.timestamp,COMPANY_INFO.timeZone||'UTC')} — ${label} ${stamp}`;container.appendChild(card);
    }
    if(!records.length){const empty=document.createElement('p');empty.textContent='لا توجد سجلات بعد';container.appendChild(empty);}
  }catch(error){showToast(window.BasmaErrors?.message(error)??error.message,'error');}
};

serverNow=()=>{const value=secureAttendanceWindows.now();return new Date(Number.isFinite(value)?value:Date.now()+SERVER_TIME_OFFSET);};
updateClock=function(){
  const value=secureAttendanceWindows.now();
  if(!Number.isFinite(value)){document.getElementById('main-clock').textContent='مزامنة الوقت…';return;}
  const now=new Date(value),timeZone=COMPANY_INFO.timeZone||'UTC';
  document.getElementById('main-clock').textContent=now.toLocaleTimeString('ar-SA',{timeZone,hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  document.getElementById('main-date').textContent=now.toLocaleDateString('ar-SA',{timeZone,weekday:'long',year:'numeric',month:'long',day:'numeric'});
};

// Delay uses the same own-day projection; no extra read on home open.
loadMonthlyDelay=async function(){
  const raw=secureAttendanceWindows.today,day=raw.dateKey===secureEmployeeDate()?raw:{};
  const card=document.getElementById('delay-card');card.style.display=day.checkIn&&day.delayMins>0?'flex':'none';
  if(day.delayMins>0){document.getElementById('monthly-delay-val').textContent=day.delayMins;document.getElementById('monthly-delay-label').textContent=`${Math.floor(day.delayMins/60)} ساعة و${day.delayMins%60} دقيقة`;}
};
const secureNotificationPage=loadNotifPage;
loadNotifPage=function(){loadNotifBadge();return secureNotificationPage();};
// v5.11: notifications page from the employeeList server call (newest 100), 20 s limit, Arabic error + retry,
// empty text; shown unread items are marked read through the server. Text only (no HTML from data).
let notifTicket=0;
// v7.0a (owner, 9 Dec 2026): same unread badge as before, plus a short sound + vibration for a NEW unread notification
// (notify-sound.js decides: never on first load, never for old/seen ones, at most once per 2 s, mute toggle).
loadNotifBadge=function(){
  try{window.BasmaPush?.refresh();}catch(error){console.warn('push_refresh_failed',error?.code||'error');} // v7.0b: once per open, signed in
  if(notifListener)DB.ref(`companies/${COMPANY_ID}/notifications/${EMP.id}`).off('value',notifListener);
  notifListener=DB.ref(`companies/${COMPANY_ID}/notifications/${EMP.id}`).on('value',snap=>{
    let count=0;snap.forEach(c=>{const v=c.val();if(v&&typeof v==='object'&&!v.read)count++;});
    const badge=document.getElementById('notif-badge'),navBadge=document.getElementById('nav-notif-badge');
    if(count>0){badge.style.display='flex';badge.textContent=count;navBadge.style.display='flex';navBadge.textContent=count;}
    else{badge.style.display='none';navBadge.style.display='none';}
    try{const sound=window.BasmaNotifySound;if(sound)sound.track(`employee:${COMPANY_ID}/${EMP.id}`,sound.keysOf(snap,true));}catch{/* a sound failure never breaks the badge */}
  });
};
loadNotifPage=async function(){
  const container=document.getElementById('main-tab-notifs');if(!container)return;
  const ticket=++notifTicket,header=document.createElement('div');header.className='page-header';header.appendChild(Object.assign(document.createElement('h2'),{textContent:'🔔 الإشعارات'}));try{window.BasmaNotifySound?.mountToggle(header);}catch{}try{window.BasmaPush?.mount(header);}catch(error){console.warn('push_mount_failed',error?.code||'error');}
  const list=document.createElement('div');list.className='notif-list';list.id='notif-list';list.style.paddingBottom='90px';container.replaceChildren(header,list);
  list.replaceChildren(Basma.stateBox('loading',{text:'جاري تحميل الإشعارات...'}));
  try{loadNotifBadge();}catch{}
  let result;
  try{result=await Basma.timeout(Basma.call('employeeList',{kind:'notifications'}),Number(window.BASMA_LIST_TIMEOUT_MS)||20000,'employeeList');}
  catch(error){if(ticket!==notifTicket)return;list.replaceChildren(Basma.stateBox('error',{text:'تعذر تحميل الإشعارات. '+(window.BasmaErrors?.message(error,'')||error?.message||''),error,retry:()=>loadNotifPage()}));return;}
  if(ticket!==notifTicket)return;
  const items=(result.order||[]).slice().reverse().map(key=>({key,...result.items?.[key]})).filter(n=>n&&typeof n==='object'&&n.message!==undefined);
  if(!items.length){list.replaceChildren(Basma.stateBox('empty',{text:'🔕 لا توجد إشعارات'}));return;}
  const icon={approved:'✅',rejected:'❌',excuse_res:'📝',leave_res:'🌴',private_msg:'💬',broadcast:'🔔',loc_rejected:'📍',checkin:'⏰',checkout:'🚪',mission_assigned:'📋',mission:'📋'};
  list.replaceChildren(...items.map(n=>{
    const item=document.createElement('div');item.className='notif-item'+(n.read?'':' unread')+(n.type==='private_msg'?' private':'');
    const head=document.createElement('div');head.className='notif-head';
    head.append(Object.assign(document.createElement('span'),{className:'notif-icon-type',textContent:`${icon[n.type]||'🔔'}${n.type==='private_msg'?' رسالة خاصة':''}`}),Object.assign(document.createElement('span'),{className:'notif-date',textContent:n.timestamp?new Date(n.timestamp).toLocaleString('ar'):''}));
    item.append(head,Object.assign(document.createElement('div'),{className:'notif-msg',textContent:String(n.message||'')}));return item;}));
  const updates={};for(const n of items)if(!n.read)updates[`${n.key}/read`]=true;
  if(Object.keys(updates).length)DB.ref(`companies/${COMPANY_ID}/notifications/${EMP.id}`).update(updates).catch(()=>{});
};
// v6.8/v6.9 (owner, 27 Nov 2026): readable address of a check-in/out, AFTER it is saved. One request at most (cache
// first), timeout from the server setting, ONE retry 20 s later. At once (even if the service is blocked or slow): the
// distance from the branch + a map link, with «جارٍ تحديد العنوان…»; the address replaces it when found.
// The last one of today is kept on this phone (basma_ key: removed on logout) and shown again when the app reopens.
let geocoderConfig=null;
const LAST_ADDRESS='basma_last_address';
function showAddress(text,href,credit,loading){
  const box=document.getElementById('gps-address');if(!box)return;
  box.replaceChildren();box.style.display='block';
  box.append(document.createTextNode(`📍 ${loading?'جارٍ تحديد العنوان… ':''}${text||''}`));
  if(href){const a=document.createElement('a');a.href=href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=' (الخريطة)';box.append(a);}
  if(credit){const c=document.createElement('a');c.href='https://www.openstreetmap.org/copyright';c.target='_blank';c.rel='noopener noreferrer';c.textContent=' '+credit;c.style.cssText='font-size:10px;opacity:.7';box.append(c);}
}
function keepAddress(value){try{localStorage.setItem(LAST_ADDRESS,JSON.stringify(value));}catch{}}
window.basmaShowLastAddress=function(today){
  if(locationShown)return; // v6.10: the current location's address is newer
  try{const v=JSON.parse(localStorage.getItem(LAST_ADDRESS)||'null');if(v&&v.date===today)showAddress(v.text,v.href,v.credit,false);}catch{}
};
// The branch for the "near <branch>, <distance> m" fallback: the nearest of the branch's zones.
function addressBranch(point){
  const zone=WAREHOUSE_GEO_ZONE||(SETTINGS?.geoZone?.enabled?SETTINGS.geoZone:null);if(!zone)return null;
  const zones=(zone.zones?Object.values(zone.zones):[zone]).filter(z=>Number.isFinite(z?.lat)&&Number.isFinite(z?.lng));
  const best=zones.map(z=>({z,d:BasmaAddress.meters(point,z)})).filter(x=>x.d!==null).sort((a,b)=>a.d-b.d)[0];
  return best?{name:document.getElementById('main-wh-name')?.textContent||'الفرع',geoZone:best.z}:null;
}
let addressSeq=0,locationShown=false,locationState=null;
// v6.10 (owner bug, 27 Nov 2026): the box under "الموقع محدد" shows the address of the CURRENT location as soon as a
// location is found, in every state (holiday, leave day, out of range, inside range). Nothing is sent to the server.
window.basmaLocationAddress=async function(point){
  if(!window.BasmaAddress||!Number.isFinite(point?.lat)||!Number.isFinite(point?.lng))return;
  const seq=++addressSeq,config=geocoderConfig,branch=addressBranch(point);
  locationShown=true;locationState={point,hadConfig:!!config,hadBranch:!!branch};
  const near=BasmaAddress.place({lat:point.lat,lng:point.lng},branch),href=BasmaAddress.mapUrl(point);
  const nearText=near?.text?`(${near.text})`:'(موقعك الحالي)';
  showAddress(nearText,href,'',true); // at once: loading text + distance + map, never an empty box
  const found=config?await BasmaAddress.lookup(config,point):(BasmaAddress.note?.('fallback','no-config'),null);
  if(seq!==addressSeq)return; // a newer location or a check-in took over
  if(found)showAddress(found.text,href,config.credit||'',false);else showAddress(nearText,href,'',false);
};
window.basmaLocationAddressRefresh=function(){
  const s=locationState;if(!s)return;
  if((!s.hadConfig&&geocoderConfig)||(!s.hadBranch&&addressBranch(s.point)))window.basmaLocationAddress(s.point);
};
window.basmaCheckinAddress=async function(type,date,point){
  if(!window.BasmaAddress)return;
  const seq=++addressSeq,config=geocoderConfig,branch=addressBranch(point);
  const near=BasmaAddress.place({lat:point.lat,lng:point.lng},branch),href=BasmaAddress.mapUrl({lat:point.lat,lng:point.lng});
  const fallback=()=>{const v={date,text:near?.text?`(${near.text})`:'تم التسجيل',href:near?.href||href,credit:''};keepAddress(v);if(seq===addressSeq)showAddress(v.text,v.href,'',false);};
  showAddress(near?.text?`(${near.text})`:'',near?.href||href,'',true); // at once: distance + map, never an empty box
  let found=config?await BasmaAddress.lookup(config,point):null;
  if(!found){fallback();if(!config)return;await new Promise(r=>setTimeout(r,20000));found=await BasmaAddress.lookup(config,point);} // one retry later
  if(!found)return;
  const v={date,text:found.text,href,credit:config.credit||''};keepAddress(v);if(seq===addressSeq)showAddress(v.text,v.href,v.credit,false);
  try{await Basma.call('employeeList',{kind:'setAddress',type,date,text:found.text,lang:found.lang});}catch(error){Basma.trace?.('حفظ عنوان الحضور',Basma.clock?.()||0,false,error?.code||'error');}
};
