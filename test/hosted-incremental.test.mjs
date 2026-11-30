import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceWatermarks,savedChangeWindow,previousRunSummaries,cutoverReady} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {normalizeCustomer,normalizedPhone} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {readRoute} from '../shopify-hosted/extensions/app-home/src/workspace.js';
const start='2026-01-01T00:00:00.000Z',end='2026-01-02T00:00:00.000Z',later='2026-01-03T00:00:00.000Z',origin='https://source.example.com';
const module={entity:'orders',state:'complete',processed:10,total:10,review:0,auditMissing:0};
const report={origin,startedAt:start,state:'complete',modules:[module]};
test('incremental checkpoints advance only fully reconciled contiguous source windows',()=>{
 assert.deepEqual(advanceWatermarks({},report),{orders:start});
 assert.deepEqual(advanceWatermarks({},report,{modified_after:start,modified_before:end}),{});
 const old={orders:start};
 assert.deepEqual(advanceWatermarks(old,report,{modified_after:start,modified_before:end}),{orders:end});
 assert.deepEqual(advanceWatermarks(old,report,{modified_after:end,modified_before:later}),old);
 for(const r of [{...report,demo:true},{...report,state:'paused'},{...report,state:'interrupted'},{...report,modules:[{...module,review:1}]},{...report,modules:[{...module,processed:9}]}])assert.deepEqual(advanceWatermarks(old,r,{modified_after:start,modified_before:end}),old);
});
test('saved windows require a common same-source checkpoint and overlap five minutes',()=>{
 const ledger={report,watermarks:{orders:start,orders_audit:end}};
 assert.deepEqual(savedChangeWindow(ledger,origin,['orders','orders_audit'],Date.parse(later)),{modifiedAfter:'2025-12-31T23:55:00.000Z',modifiedBefore:later});
 assert.equal(savedChangeWindow(ledger,'https://other.example.com',['orders'],Date.parse(later)),null);
 assert.equal(savedChangeWindow(ledger,origin,['orders','product_updates'],Date.parse(later)),null);
 assert.deepEqual(readRoute('/incremental'),{page:'incremental'});
});
test('normalize known Bangladesh numbers without guessing the country',()=>{
 for(const p of ['01712345678','+8801712345678','8801712345678','008801712345678','01712-345678'])assert.equal(normalizedPhone(p,'BD'),'+8801712345678');
 assert.equal(normalizedPhone('01712345678','US'),undefined);
 assert.equal(normalizedPhone('01712345678',''),undefined);
 const p=normalizeCustomer({billing:{country:'BD',phone:'01712345678'}},'scwoo-source');
 assert.equal(p.input.phone,'+8801712345678');assert.equal(p.input.email,undefined);
 assert.throws(()=>normalizeCustomer({billing:{phone:'01712345678'}},'tag'),/no usable/);
});


test('prior full run history is bounded, summarized and free of raw exceptions',()=>{
 const previous={report:{...report,modules:[{...module,exceptions:[{reason:'not retained'}],omittedExceptions:1}]},history:Array.from({length:5},()=>report)};
 const h=previousRunSummaries(previous);assert.equal(h.length,5);assert.deepEqual(h[0].modules[0].exceptions,[]);assert.equal(h[0].modules[0].omittedExceptions,2);assert.ok(!JSON.stringify(h).includes('not retained'));
 assert.deepEqual(previousRunSummaries(null),[]);
});
test('final cutover requires a non-demo frozen source and key reconciliation modules',()=>{
 const modules=['products','product_updates','customers','orders','orders_audit'];
 assert.equal(cutoverReady(modules,false,true),true);assert.equal(cutoverReady(modules,true,true),false);assert.equal(cutoverReady(modules,false,false),false);assert.equal(cutoverReady(modules.slice(0,-1),false,true),false);
 assert.deepEqual(readRoute('/cutover'),{page:'cutover'});assert.deepEqual(readRoute('/migration-history'),{page:'migration-history'});
});
