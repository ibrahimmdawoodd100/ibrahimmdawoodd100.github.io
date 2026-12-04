'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {measure}=require('../scripts/measure-flows');
test('employee startup uses own home projection, no direct database reads or listeners, no archive queries',async()=>{
 const x=await measure(path.join(__dirname,'..'),'employee');
 // ONE call opens the page (employeeHome carries the profile). v6.17.1: a warm server = NO warm-up calls (cold: see below).
 assert.deepEqual(x.opening.callables.map(c=>c.name),['employeeHome']);
 assert.equal(x.opening.freshLimitedUseRequests,0);
 // v5.11: NO direct database read or listener at all (today + company status start from employeeHome; the realtime
 // connection is not even opened, so a stalled WebSocket cannot slow the page).
 assert.deepEqual(x.opening.reads,[]);assert.deepEqual(x.action.reads,[]);
 assert.deepEqual(x.opening.errors,[]);
 assert.deepEqual(x.action.callables.map(c=>c.name),['beginWebAuthn','finishWebAuthn','recordAttendance','employeeHome']);
 assert.equal(x.action.freshLimitedUseRequests,0);assert.deepEqual(x.action.errors,[]);
});
test('manager opening bounds request reads and reuses metadata for attendance',async()=>{
 const x=await measure(path.join(__dirname,'..'),'manager');
 // Opening = profile + ONE managerHome call; the dashboard makes no direct reads of staff, settings or today's data.
 assert.deepEqual(x.opening.callables.map(c=>c.name),['managerHome']);
 // Attendance = ONE managerRecords call for the chosen day; no direct database read of records, leaves or excuses.
 assert.deepEqual(x.action.callables.map(c=>c.name),['managerRecords']);
 assert.equal(x.opening.reads.some(r=>/^companies\/c1\/(info|employees|settings|warehouses|records|leaves|excuses)$/.test(r.path)&&r.kind==='once'),false);
 for(const r of x.opening.reads.filter(r=>/\/(leaves|excuses)$/.test(r.path)))assert.ok(r.order==='date'||r.order==='status');
 assert.equal(x.action.reads.some(r=>/\/(employees|settings|warehouses)$/.test(r.path)),false);
 assert.equal(x.action.reads.some(r=>/\/(records|leaves|excuses)$/.test(r.path)&&r.kind==='once'),false);
 // v5.11: badges and company status come inside managerHome: no direct database read or listener on open.
 assert.deepEqual(x.opening.reads,[]);assert.deepEqual(x.action.reads,[]);
 assert.deepEqual(x.opening.errors,[]);assert.deepEqual(x.action.errors,[]);
});
test('adding resolved history outside October does not increase opening or monthly request payload',async()=>{
 const oldMode=process.env.BASMA_MEASUREMENT_MODE,oldAction=process.env.BASMA_MANAGER_ACTION,oldCount=process.env.BASMA_LEAVES_PER_EMPLOYEE;
 try{
  process.env.BASMA_MEASUREMENT_MODE='month-stability';process.env.BASMA_MANAGER_ACTION='month';const values=[];
  for(const count of [10,120,200]){process.env.BASMA_LEAVES_PER_EMPLOYEE=String(count);const x=await measure(path.join(__dirname,'..'),'manager');assert.deepEqual(x.opening.errors,[]);assert.deepEqual(x.action.errors,[]);values.push([x.opening.jsonPayloadBytes+x.opening.callableResponseJsonBytes,x.action.jsonPayloadBytes+x.action.callableResponseJsonBytes]);}
  assert.deepEqual(values[0],values[1]);assert.deepEqual(values[1],values[2]);
 }finally{for(const [name,value]of [['BASMA_MEASUREMENT_MODE',oldMode],['BASMA_MANAGER_ACTION',oldAction],['BASMA_LEAVES_PER_EMPLOYEE',oldCount]]){if(value===undefined)delete process.env[name];else process.env[name]=value;}}
});
test('v6.17.1: when the server says it was cold, the check-in functions are warmed in the background (and only then)',async()=>{
 process.env.BASMA_MEASURE_COLD='1';
 try{const x=await measure(path.join(__dirname,'..'),'employee');
  assert.deepEqual(x.opening.callables.map(c=>c.name),['employeeHome','beginWebAuthn','finishWebAuthn','recordAttendance']);
  assert.deepEqual(x.opening.reads,[]);assert.deepEqual(x.opening.errors,[]);}
 finally{delete process.env.BASMA_MEASURE_COLD;}
});
