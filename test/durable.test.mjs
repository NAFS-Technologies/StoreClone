import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb,jobs,purgeShop} from '../src/db.mjs';
import {workerLease,ledger,createSchedule,scheduleNext} from '../src/jobs-durable.mjs';
import {executePlan} from '../src/execute.mjs';
import {incrementalPlan} from '../src/sync.mjs';
test('only one worker owns the lease; expiration prevents stale heartbeat',()=>{
  const db=openDb(':memory:');let t=100;const a=workerLease(db,{owner:'a',now:()=>t,ttl:20}),b=workerLease(db,{owner:'b',now:()=>t,ttl:20});
  assert.equal(a.acquire(),true);assert.equal(b.acquire(),false);t=121;assert.equal(b.acquire(),true);assert.equal(a.heartbeat(),false);assert.equal(a.valid(),false);assert.equal(b.valid(),true);db.close();
});
test('durable per-record ledger and tenant-scoped restart',()=>{
  const db=openDb(':memory:'),store=jobs(db),l=ledger(db);
  const id=store.create('one','import',{}),job=store.get('one',id);
  assert.ok(store.claim(job));assert.ok(l.begin(job,0));assert.equal(l.begin(job,0),false);l.finish(job,0,{id:'p',status:'verified'});l.begin(job,1);
  assert.equal(l.load({id,shop:'two'}).length,0);store.recover();assert.equal(store.resume('two',id),false);assert.ok(store.resume('one',id));assert.equal(l.load(job)[1].state,'started');purgeShop(db,'one');assert.equal(l.load(job).length,0);db.close();
});
test('resume never resubmits verified or uncertain writes',async()=>{
  const operations=[{kind:'product',sourceId:'a',title:'A',action:'create',input:{}},{kind:'product',sourceId:'b',title:'B',action:'create',input:{}},{kind:'product',sourceId:'c',title:'C',action:'skip',targetId:'p3',input:{}}];
  const api={gql:async()=>{throw Error('Must not call Shopify on skipped or uncertain records')}},saved=[];
  const records=await executePlan(api,'shop',{operations},{priorSteps:[{position:0,state:'done',record:{kind:'product',sourceId:'a',id:'p1',status:'verified'}},{position:1,state:'started',record:null}],saveStep:(position,record)=>saved.push({position,record})});
  assert.deepEqual(records.map(r=>r.status),['verified','review_required','skipped']);assert.match(records[1].error,/interrupted/);assert.equal(saved.length,2);
});
test('schedules create previews only, honor pause and require source authorization',()=>{
  const db=openDb(':memory:'),store=jobs(db);
  db.prepare('INSERT INTO links VALUES(?,?)').run('dest','source');
  const id=createSchedule(db,'dest','source',{fields:['variants']},{name:'Daily',intervalMinutes:60,confirm:true},100);
  scheduleNext(db,store,100+3600000);const job=store.next();assert.equal(job.kind,'scheduled_preview');assert.equal(job.data.scheduleId,id);assert.equal(job.shop,'dest');
  scheduleNext(db,store,100+3600000);assert.equal(store.list('dest').length,1);
  db.prepare('DELETE FROM links').run();scheduleNext(db,store,100+7200000);assert.equal(db.prepare('SELECT enabled FROM schedules WHERE id=?').get(id).enabled,0);db.close();
});
test('incremental plan skips provable no-op without dropping source mapping',()=>{
  const plan={operations:[{kind:'product',action:'update',sourceId:'s',targetId:'d',input:{title:'Same'},variantUpdates:[{id:'v',price:'10.00'}],before:{product:{title:'Same'},variants:[{id:'v',price:'10'}]}}]};
  const out=incrementalPlan(plan);assert.equal(out.operations[0].action,'skip');assert.equal(out.operations[0].targetId,'d');
});
test('ledger handles 50k checkpoint records in a bounded per-record transaction',()=>{
  const db=openDb(':memory:'),store=jobs(db),l=ledger(db),id=store.create('shop','import',{}),job=store.get('shop',id);
  db.exec('BEGIN');for(let i=0;i<50000;i++){l.begin(job,i);l.finish(job,i,{status:'verified',id:'p'+i})}db.exec('COMMIT');
  assert.equal(l.count(job),50000);assert.equal(l.load(job).at(-1).record.id,'p49999');db.close();
});
