import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileHistoricalOrder} from '../shopify-hosted/extensions/app-home/src/order-reconcile.js';

const tag='scwoo-'+'a'.repeat(48),id='gid://shopify/Order/88';
const source={tag,orderNumber:'WC-501',sourceId:501,processedAt:'2025-04-07T13:45:00.000Z',expectedTotal:10250,currency:'BDT',email:'buyer@example.com',phone:'+8801712345678'};
const shopifyOrder={id,name:'#894',sourceIdentifier:null,processedAt:'2025-04-07T14:00:00Z',totalPriceSet:{shopMoney:{amount:'102.50',currencyCode:'BDT'}},email:'buyer@example.com',phone:null,customer:null};
const page=(nodes,hasNextPage=false)=>({orders:{nodes,pageInfo:{hasNextPage}}});

test('a unique StoreClone source identifier is authoritative even without its tag',async()=>{
  const match=await reconcileHistoricalOrder(async(document,{q})=>{
    assert.match(document,/^query OrderDuplicateIdentity/);
    assert.equal(q,`tag:"${tag}" OR source_identifier:"${tag}"`);
    return page([{id,tags:[],sourceIdentifier:tag}]);
  },source);
  assert.deepEqual(match,{status:'matched',id});
});

test('conflicting StoreClone provenance and multiple exact orders hold for review',async()=>{
  const other='scwoo-'+'b'.repeat(48);
  const conflict=page([{id,tags:[other],sourceIdentifier:tag}]);
  const multiple=page([{id,tags:[tag],sourceIdentifier:null},{id:'gid://shopify/Order/89',tags:[],sourceIdentifier:tag}]);
  for(const response of [conflict,multiple,page([{id,tags:[tag],sourceIdentifier:tag}],true)]){
    assert.deepEqual(await reconcileHistoricalOrder(async()=>response,source),{status:'review'});
  }
});

test('Woo order numbers and date, exact total and customer identity only hold for review',async()=>{
  const fromNumber={...shopifyOrder,name:'#WC-501',processedAt:'2025-03-01T01:00:00Z'};
  const fromSourceId={...shopifyOrder,sourceIdentifier:'501',processedAt:'2025-03-01T01:00:00Z'};
  const fromEmail={...shopifyOrder,email:' BUYER@example.com '};
  const fromPhone={...shopifyOrder,email:'other@example.com',phone:'+880 1712-345678'};
  for(const row of [fromNumber,fromSourceId,fromEmail,fromPhone]){
    const actual=await reconcileHistoricalOrder(async(document,{q})=>{
      if(document.startsWith('query OrderDuplicateIdentity'))return page([]);
      assert.match(q,/source_identifier:"WC-501" OR source_identifier:"501"/);
      assert.match(q,/name:"WC-501" OR name:"#WC-501"/);
      assert.match(q,/processed_at:>="2025-04-07T00:00:00\.000Z" AND processed_at:<"2025-04-08T00:00:00\.000Z"/);
      return page([row]);
    },source);
    assert.deepEqual(actual,{status:'review'});
  }
});

test('no evidence allows new and incomplete or broadened lookups fail closed',async()=>{
  const find=legacy=>reconcileHistoricalOrder(async(document)=>document.startsWith('query OrderDuplicateIdentity')?page([]):legacy,source);
  const otherBuyer={...shopifyOrder,email:'other@example.com'};
  assert.deepEqual(await find(page([otherBuyer])),{status:'new'});
  assert.deepEqual(await find(page([otherBuyer],true)),{status:'review'});
  assert.deepEqual(await find(page([{...otherBuyer,email:null}])),{status:'review'});
  await assert.rejects(find(page([{...otherBuyer,processedAt:'2025-04-09T12:00:00Z'}])),/^Error: Order lookup ambiguous or inaccessible\.$/);
  await assert.rejects(reconcileHistoricalOrder(async()=>page([{id,tags:['unrelated'],sourceIdentifier:null}]),source),/lookup ambiguous or inaccessible/);
  await assert.rejects(reconcileHistoricalOrder(async()=>{throw Error('protected caller details');},source),error=>error.message==='Order lookup ambiguous or inaccessible.');
});
