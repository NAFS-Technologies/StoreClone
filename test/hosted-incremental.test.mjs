import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceWatermarks,fingerprint,openRunLedger,previewFingerprint,readRunLedger,savedChangeWindow,previousRunSummaries,cutoverReady} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {normalizeCustomer,normalizedPhone} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {readRoute} from '../shopify-hosted/extensions/app-home/src/workspace.js';
import {executeFullStore,previewFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
const start='2026-01-01T00:00:00.000Z',end='2026-01-02T00:00:00.000Z',later='2026-01-03T00:00:00.000Z',origin='https://source.example.com';
const module={entity:'orders',state:'complete',processed:10,total:10,review:0,auditMissing:0};
const report={origin,startedAt:start,state:'complete',modules:[module]};
const orderMark=at=>({at,scope:'3'});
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
 assert.match(scoped.product_updates.scope,/^3:/);
 for(const version of ['1','2']){
  const oldScope={orders:{at:start,scope:'2'},orders_audit:{at:start,scope:'2'},product_updates:{...scoped.product_updates,scope:scoped.product_updates.scope.replace(/^3:/,version+':')}};
  const oldLedger=(await read(oldScope)).value;
  assert.deepEqual(oldLedger.watermarks,oldScope);
  for(const entity of ['orders','orders_audit','product_updates'])assert.equal(savedChangeWindow(oldLedger,origin,[entity],now,{}),null);
  assert.equal(savedChangeWindow({...oldLedger,watermarks:{...oldScope,orders:orderMark(start)}},origin,['orders'],now).modifiedBefore,later);
  assert.deepEqual(advanceWatermarks(oldScope,auditReport,window),oldScope);
  assert.deepEqual(advanceWatermarks(oldScope,productReport,window,{}),oldScope);
 }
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
test('adjacent UTC previews and confirmed runs process an exact midnight update once',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const shop={name:'Target',myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
 const product={id:'gid://shopify/Product/42',handle:'boundary',title:'Before',updatedAt:start,
  metafield:{value:JSON.stringify([origin,'woo:42'])},
  variants:{nodes:[{id:'gid://shopify/ProductVariant/42',sku:'BOUNDARY'}],pageInfo:{hasNextPage:false}}};
 const source={id:42,type:'simple',name:'Boundary update',sku:'BOUNDARY',date_modified_gmt:end.slice(0,19)};
 const stored=new Map(), writes=[];
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_products'}]}};
  if(q.startsWith('query Destination')||q.startsWith('query FullStoreIdentity'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[product],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CutoverProduct'))return {product};
  if(q.startsWith('query ReadAppField'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:stored.get(v.key)||null}};
  if(q.startsWith('mutation WriteAppField')){
   const {key,value,compareDigest}=v.fields[0],previous=stored.get(key)?.compareDigest??null;
   assert.equal(compareDigest,previous);
   const next=String(Number(previous)+1);
   stored.set(key,{value,compareDigest:next});
   return {metafieldsSet:{metafields:[{compareDigest:next}],userErrors:[]}};
  }
  assert.match(q,/^mutation CutoverScalars/);
  writes.push(v.product);
  product.title=v.product.title;
  return {productUpdate:{product:{id:product.id},userErrors:[]}};
 };
 const fetcher=async url=>{
  const {pathname,searchParams}=new URL(url);
  if(pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
  assert.match(pathname,/\/products$/);
  for(const key of ['modified_after','modified_before','dates_are_gmt'])assert.equal(searchParams.has(key),false);
  const fields=searchParams.get('_fields');
  if(fields)assert.equal(fields,'id,date_modified_gmt');
  else assert.equal(searchParams.get('include'),'42');
  return Response.json([fields?{id:42,date_modified_gmt:source.date_modified_gmt}:source],{headers:{'x-wp-total':'1','x-wp-totalpages':'1'}});
 };
 const config={selected:['product_updates'],updateFields:{descriptionHtml:false,vendor:false,productType:false,seo:false,prices:false,cost:false}};
 const oldReport={...report,destination:shop.myshopifyDomain,modules:[{...module,entity:'product_updates',total:0,processed:0}]};
 const watermarks=advanceWatermarks({},oldReport,{},config);
 stored.set('full_run_v2',{value:JSON.stringify({version:2,id:'a'.repeat(24),fingerprint:'b'.repeat(64),lease:null,
  report:{...oldReport,modules:[{...oldReport.modules[0],exceptions:[]}]},watermarks}),compareDigest:'1'});
 for(const [modifiedAfter,modifiedBefore,total] of [[start,end,0],[end,later,1]]){
  const preview=await previewFullStore(conn,{...config,modifiedAfter,modifiedBefore},{query,fetcher,authorized:true});
  assert.equal(preview.counts[0].blocked,undefined);
  assert.equal(preview.counts[0].total,total);
  assert.notEqual(preview.counts[0].windowFingerprint,await fingerprint(total?[[42,Date.parse(end)]]:[]));
  const outcome=await executeFullStore(preview,conn,{query,fetcher,confirmed:true});
  assert.equal(outcome.state,'complete');
  assert.equal(outcome.modules[0].processed,total);
  assert.equal(writes.length,total);
  assert.equal((await readRunLedger(query)).value.watermarks.product_updates.at,modifiedBefore);
 }
 assert.deepEqual(writes,[{id:product.id,title:'Boundary update'}]);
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
