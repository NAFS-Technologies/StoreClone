import test from 'node:test';
import assert from 'node:assert/strict';
import {fingerprint,openRunLedger,readRunLedger,closeRunLedger,reportRows} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {executeAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {bulkCatalog,readBulkRows,bulkResultUrl} from '../shopify-hosted/extensions/app-home/src/bulk-read.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';
const origin='https://source.example.com',domain='target.myshopify.com',shop={myshopifyDomain:domain,currencyCode:'BDT'};
const p={origin,target:{domain,currency:'BDT'},sourceCurrency:'BDT',config:{selected:['customers'],demo:false},counts:[{entity:'customers',total:2}]};
const report={origin,destination:domain,demo:false,state:'running',startedAt:'2026-11-30T00:00:00Z',modules:[{entity:'customers',total:2,state:'pending',exceptions:[]}]};
function mock(){
 const data=new Map(),customers=new Map();let rev=0,writes=0,fail=false;
 const query=async(q,v)=>{
  if(q.startsWith('query ReadAppField')){
   const m=data.get(v.key);
   return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:m?{value:m.value,compareDigest:m.digest}:null}};
  }
  if(q.startsWith('mutation WriteAppField')){
   const f=v.fields[0],old=data.get(f.key);
   if(f.compareDigest!==(old?.digest??null))return {metafieldsSet:{userErrors:[{code:'STALE_OBJECT'}],metafields:[]}};
   assert.ok(!f.value.includes('@example.com'));assert.ok(!f.value.includes('consumer_secret'));
   const digest='r'+(++rev);data.set(f.key,{value:f.value,digest});
   return {metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}};
  }
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
  if(q.startsWith('query HistoryCustomer')){
   const nodes=[...customers.values()].filter(c=>v.q.includes('email:'+JSON.stringify(c.defaultEmailAddress?.emailAddress))||c.tags.some(tag=>v.q.includes('tag:'+JSON.stringify(tag))));
   return {customers:{nodes,pageInfo:{hasNextPage:false}}};
  }
  if(q.startsWith('query MergeCustomer'))return {customer:customers.get(v.id)};
  if(q.startsWith('mutation HistoryCustomerCreate')){writes++;if(fail)throw Error('lost response');const id='gid://shopify/Customer/'+writes;customers.set(id,shopifyCustomerFixture(id,v.input));return {customerCreate:{customer:{id},userErrors:[]}}}
  throw Error('Unexpected '+q);
 };
 return {query,data,get writes(){return writes},fail:()=>{fail=true}};
}
test('shop-owned full-run resume requires matching source fingerprint, excludes personal data and prevents concurrent sessions',async()=>{
 const m=mock(),first=await openRunLedger(m.query,p,report);
 await assert.rejects(openRunLedger(m.query,p,report,{resume:true}),/running/);
 await first.checkpoint({...report,state:'paused',modules:[{...report.modules[0],state:'interrupted',nextPage:2,processed:1,created:1}]},{finish:true});
 await assert.rejects(openRunLedger(m.query,{...p,counts:[{entity:'customers',total:3}]},report,{resume:true}),/same source/);
 const second=await openRunLedger(m.query,p,report,{resume:true});assert.equal(second.id,first.id);assert.equal(second.report.modules[0].nextPage,2);
 await second.checkpoint({...second.report,state:'complete'},{finish:true});
 assert.equal((await readRunLedger(m.query)).value.report.state,'complete');
 assert.equal(reportRows(second.report)[0].created,1);
});
test('per-record cursor resumes the exact unprocessed suffix and rejects source drift',async()=>{
 const m=mock(),records=[1,2,3].map(i=>({position:i,token:String(i).repeat(64),payload:{input:{email:'user'+i+'@example.com',tags:['scwoo-'+String(i).repeat(48)]},addresses:[]}}));
 const plan={entity:'customers',shop,origin,records},resumeKey=await fingerprint(['run',1]);
 const first=await executeAdditional(plan,{confirmed:true,query:m.query,resumeKey,stop:()=>m.writes>=1});
 assert.equal(first.length,1);assert.equal(m.writes,1);
 const result=await executeAdditional(plan,{confirmed:true,query:m.query,resumeKey});
 assert.equal(m.writes,3);assert.equal(result.length,3);assert.ok(result.every(r=>r.status==='created'));
 await assert.rejects(executeAdditional({...plan,records:[...records].reverse()},{confirmed:true,query:m.query,resumeKey}),/page changed/);
});
test('uncertain record never advances the durable cursor',async()=>{
 const m=mock();m.fail();
 const plan={entity:'customers',shop,origin,records:[{position:1,token:'a'.repeat(64),payload:{input:{email:'user@example.com'},addresses:[]}}]};
 const resumeKey=await fingerprint(['run',2]);
 await executeAdditional(plan,{confirmed:true,query:m.query,resumeKey});
 const state=JSON.parse(m.data.get('history_pending_v1').value);
 assert.equal(state.cursor.outcomes,'');assert.ok(state.pending);
 await assert.rejects(executeAdditional(plan,{confirmed:true,query:m.query,resumeKey}),/reconciliation/);
});
test('bulk export is streamed, validates complete counts and refuses non-Shopify result hosts',async()=>{
 assert.throws(()=>bulkResultUrl('https://private.example.com/a'),/host/);
 const row={id:'gid://shopify/Product/1',handle:'a',vendor:'Brand',metafield:{value:JSON.stringify([origin,'woo:1'])}};
 const result=await bulkCatalog('products',async q=>q.startsWith('mutation')?{bulkOperationRunQuery:{bulkOperation:{id:'gid://shopify/BulkOperation/1',status:'CREATED'},userErrors:[]}}:{bulkOperation:{id:'gid://shopify/BulkOperation/1',status:'COMPLETED',rootObjectCount:'1',objectCount:'1',url:'https://storage.googleapis.com/result?signed=abc'}},{fetcher:async(u,o)=>{assert.equal(o.credentials,'omit');assert.equal(o.redirect,'error');return new Response(JSON.stringify(row)+'\n')},delay:async()=>{}});
 assert.equal(result.identities.get(JSON.stringify([origin,'woo:1'])).id,row.id);
 await assert.rejects(readBulkRows(new Response(JSON.stringify(row)),()=>{},{expected:2}),/count/);
});
