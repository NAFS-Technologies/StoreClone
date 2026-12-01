import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceWatermarks,fingerprint,openRunLedger,previewFingerprint,readRunLedger,savedChangeWindow,previousRunSummaries,cutoverReady} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {normalizeCustomer,normalizedPhone} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {readRoute} from '../shopify-hosted/extensions/app-home/src/workspace.js';
const start='2026-01-01T00:00:00.000Z',end='2026-01-02T00:00:00.000Z',later='2026-01-03T00:00:00.000Z',origin='https://source.example.com';
const module={entity:'orders',state:'complete',processed:10,total:10,review:0,auditMissing:0};
const report={origin,startedAt:start,state:'complete',modules:[module]};
const orderMark=at=>({at,scope:'2'});
test('incremental checkpoints advance only fully reconciled contiguous source windows',()=>{
 assert.deepEqual(advanceWatermarks({},report),{orders:orderMark(start)});
 assert.deepEqual(advanceWatermarks({},report,{modified_after:start,modified_before:end}),{});
 const old={orders:orderMark(start)};
 assert.deepEqual(advanceWatermarks(old,report,{modified_after:start,modified_before:end}),{orders:orderMark(end)});
 assert.deepEqual(advanceWatermarks(old,report,{modified_after:end,modified_before:later}),old);
 for(const r of [{...report,demo:true},{...report,state:'running'},{...report,state:'paused'},{...report,state:'interrupted'},{...report,modules:[{...module,review:1}]},{...report,modules:[{...module,processed:9}]}])assert.deepEqual(advanceWatermarks(old,r,{modified_after:start,modified_before:end}),old);
 const orderAudit={...module,entity:'orders_audit',exported:10,verified:9};
 assert.deepEqual(advanceWatermarks({}, {...report,modules:[orderAudit]}),{});
 assert.deepEqual(advanceWatermarks({}, {...report,modules:[{...orderAudit,verified:10}]}),{orders_audit:orderMark(start)});
 const window={modified_after:start,modified_before:end},audits={...report,startedAt:later,modules:[module,{...orderAudit,verified:10}]};
 assert.deepEqual(advanceWatermarks(old,audits,window,{cutover:true}),{orders:orderMark(end),orders_audit:orderMark(later)});
 assert.deepEqual(advanceWatermarks(old,audits,window,{}),{orders:orderMark(end)});
});
test('saved windows require a common same-source checkpoint and overlap five minutes',()=>{
 const ledger={report,watermarks:{orders:orderMark(start),orders_audit:orderMark(end)}};
 assert.deepEqual(savedChangeWindow(ledger,origin,['orders','orders_audit'],Date.parse(later)),{modifiedAfter:'2025-12-31T23:55:00.000Z',modifiedBefore:later});
 assert.deepEqual(savedChangeWindow({report,watermarks:{orders:orderMark(start)}},origin,['orders','orders_audit'],Date.parse(later),{cutover:true}),{modifiedAfter:'2025-12-31T23:55:00.000Z',modifiedBefore:later});
 assert.equal(savedChangeWindow(ledger,'https://other.example.com',['orders'],Date.parse(later)),null);
 assert.equal(savedChangeWindow(ledger,origin,['orders','product_updates'],Date.parse(later)),null);
 assert.deepEqual(readRoute('/incremental'),{page:'incremental'});
});
test('product checkpoints only cover the completed fields, inventory location and draft additions',()=>{
 const productModule={...module,entity:'product_updates'},productReport={...report,modules:[productModule]};
 const pricesOnly={stock:'',updateFields:{title:false,descriptionHtml:false,vendor:false,productType:false,seo:false,prices:true,cost:false}};
 const marks=advanceWatermarks({orders:orderMark(start)},productReport,{},pricesOnly);
 assert.equal(marks.product_updates.at,start);
 const ledger={report,watermarks:marks},now=Date.parse(later),selected=['orders','product_updates'];
 assert.deepEqual(savedChangeWindow(ledger,origin,selected,now,pricesOnly),{modifiedAfter:'2025-12-31T23:55:00.000Z',modifiedBefore:later});
 assert.equal(savedChangeWindow(ledger,origin,selected,now),null);
 const window={modified_after:start,modified_before:end};
 for(const next of [
  {...pricesOnly,updateFields:{...pricesOnly.updateFields,title:true}},
  {...pricesOnly,updateFields:{...pricesOnly.updateFields,requiresShipping:true}},
  {...pricesOnly,updateFields:{...pricesOnly.updateFields,inventoryPolicy:true}},
  {...pricesOnly,stock:'gid://shopify/Location/7'},
  {...pricesOnly,fillImages:true},
  {...pricesOnly,addVariants:true},
 ]){
  assert.equal(savedChangeWindow(ledger,origin,selected,now,next),null);
  assert.equal(savedChangeWindow(ledger,origin,['orders'],now,next).modifiedBefore,later);
  assert.deepEqual(advanceWatermarks(marks,productReport,window,next),marks);
 }
 const masked={...pricesOnly,fields:{images:false,metadata:false},fillImages:true,updateFields:{...pricesOnly.updateFields,seo:true,cost:true}};
 assert.equal(savedChangeWindow(ledger,origin,selected,now,masked).modifiedBefore,later);
 const advanced=advanceWatermarks(marks,productReport,window,pricesOnly);
 assert.equal(advanced.product_updates.at,end);
 const stock={...pricesOnly,stock:'gid://shopify/Location/7'};
 const refreshed=advanceWatermarks(marks,{...productReport,startedAt:end},{},stock);
 assert.equal(savedChangeWindow({report,watermarks:refreshed},origin,selected,now,stock).modifiedBefore,later);
 assert.equal(savedChangeWindow({report,watermarks:refreshed},origin,selected,now,pricesOnly),null);
 const shipping={...pricesOnly,updateFields:{...pricesOnly.updateFields,requiresShipping:true}};
 const shippingMarks=advanceWatermarks(marks,productReport,{},shipping);
 assert.equal(savedChangeWindow({report,watermarks:shippingMarks},origin,selected,now,shipping).modifiedBefore,later);
 assert.equal(savedChangeWindow({report,watermarks:shippingMarks},origin,selected,now,pricesOnly),null);
 const policy={...pricesOnly,updateFields:{...pricesOnly.updateFields,inventoryPolicy:true}};
 const policyMarks=advanceWatermarks(marks,productReport,{},policy);
 assert.equal(savedChangeWindow({report,watermarks:policyMarks},origin,selected,now,policy).modifiedBefore,later);
 assert.equal(savedChangeWindow({report,watermarks:policyMarks},origin,selected,now,shipping),null);
 assert.equal(savedChangeWindow({report,watermarks:shippingMarks},origin,selected,now,policy),null);
});

test('readable legacy marks require a fresh baseline before advancing a Woo change window',async()=>{
 const legacy={orders:start,orders_audit:start,product_updates:start};
 const valid={version:2,id:'a'.repeat(24),fingerprint:'b'.repeat(64),lease:null,report:{...report,modules:[{...module,exceptions:[]}]}};
 const read=watermarks=>readRunLedger(async()=>({currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:{value:JSON.stringify({...valid,watermarks}),compareDigest:'digest'}}}));
 const {value}=await read(legacy),now=Date.parse(later),productReport={...report,modules:[{...module,entity:'product_updates'}]};
 assert.deepEqual(value.watermarks,legacy);
 assert.equal(savedChangeWindow(value,origin,['orders'],now),null);
 assert.equal(savedChangeWindow(value,origin,['orders_audit'],now),null);
 assert.equal(savedChangeWindow(value,origin,['product_updates'],now,{}),null);
 const window={modified_after:start,modified_before:end};
 const auditReport={...report,modules:[module,{...module,entity:'orders_audit',exported:10,verified:10}]};
 assert.deepEqual(advanceWatermarks(legacy,auditReport,window),legacy);
 const refreshed=advanceWatermarks(legacy,auditReport,{});
 assert.deepEqual((await read(refreshed)).value.watermarks,refreshed);
 assert.equal(savedChangeWindow({report,watermarks:refreshed},origin,['orders','orders_audit'],now).modifiedBefore,later);
 assert.deepEqual(advanceWatermarks(legacy,productReport,{modified_after:start,modified_before:end},{}),legacy);
 const scoped=advanceWatermarks(legacy,productReport,{},{});
 assert.deepEqual((await read(scoped)).value.watermarks,scoped);
 assert.equal(savedChangeWindow({report,watermarks:scoped},origin,['product_updates'],now,{}).modifiedBefore,later);
 assert.match(scoped.product_updates.scope,/^2:/);
 const oldScope={...scoped,product_updates:{...scoped.product_updates,scope:scoped.product_updates.scope.replace(/^2:/,'1:')}};
 const oldLedger=(await read(oldScope)).value;
 assert.deepEqual(oldLedger.watermarks,oldScope);
 assert.equal(savedChangeWindow(oldLedger,origin,['product_updates'],now,{}),null);
 assert.equal(savedChangeWindow({...oldLedger,watermarks:{...oldScope,orders:orderMark(start)}},origin,['orders'],now).modifiedBefore,later);
 assert.deepEqual(advanceWatermarks(oldScope,productReport,{modified_after:start,modified_before:end},{}),oldScope);
 await assert.rejects(read({...scoped,product_updates:{...scoped.product_updates,scope:'bad-scope'}}));
 await assert.rejects(read({...scoped,orders:{at:start,scope:'bad-scope'}}));
});
test('a window fingerprint changes resume identity without changing prior unwindowed signatures',async()=>{
 const target={domain:'target.myshopify.com',currency:'BDT'},sourceCurrency='BDT',config={selected:['product_updates']};
 const row={entity:'product_updates',total:2};
 const preview={origin,target,sourceCurrency,config,counts:[row]};
 const prior=await fingerprint([origin,target.domain,target.currency,sourceCurrency,config,[[row.entity,row.total]],null]);
 assert.equal(await previewFingerprint(preview),prior);
 const revised=windowFingerprint=>({...preview,counts:[{...row,windowFingerprint}]});
 const a=revised('a'.repeat(64)),signature=await previewFingerprint(a);
 assert.notEqual(signature,prior);
 assert.notEqual(signature,await previewFingerprint(revised('b'.repeat(64))));
 const previous={version:2,id:'a'.repeat(24),fingerprint:prior,lease:null,settings:config,report:{...report,state:'paused',modules:[]}};
 const resume=async document=>{
  assert.match(document,/^query /);
  return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:{value:JSON.stringify(previous),compareDigest:'digest'}}};
 };
 await assert.rejects(openRunLedger(resume,a,report,{resume:true}),/resume with the same source/i);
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
 const modules=['products','collections','product_updates','customers','orders','orders_audit'];
 assert.equal(cutoverReady(modules,false,true),true);assert.equal(cutoverReady(modules,true,true),false);assert.equal(cutoverReady(modules,false,false),false);assert.equal(cutoverReady(modules.slice(0,-1),false,true),false);
 assert.equal(cutoverReady(modules.filter(key=>key!=='collections'),false,true),false);
 assert.deepEqual(readRoute('/cutover'),{page:'cutover'});assert.deepEqual(readRoute('/migration-history'),{page:'migration-history'});
});
