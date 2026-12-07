import assert from 'node:assert/strict';
import test from 'node:test';
import {scanAdditional,executeAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {previewFullStore,executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {createShopifyOrderMarkerGuard} from '../shopify-hosted/extensions/app-home/src/shopify-order-markers.js';
import {shopifyOrderCursorPage,shopifyOrderIndexFixture} from './helpers/shopify-order-index-fixture.mjs';

const conn=connection('https://guard-fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const source={
 id:41,number:'41',customer_id:0,currency:'BDT',status:'completed',
 date_created_gmt:'2020-01-01T12:00:00',date_modified_gmt:'2020-01-02T12:00:00',
 date_paid_gmt:'2020-01-01T12:01:00',date_completed_gmt:'2020-01-01T12:02:00',
 total:'10.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
 line_items:[{id:52,name:'Fixture item',quantity:1,total:'10.00',subtotal:'10.00',total_tax:'0.00',product_id:0,variation_id:0}],
 shipping_lines:[],fee_lines:[],refunds:[],billing:{},shipping:{},
};
const shop={id:'gid://shopify/Shop/1',myshopifyDomain:'guard-fixture.myshopify.com',currencyCode:'BDT',name:'Fixture'};
const installation={id:'gid://shopify/AppInstallation/1',accessScopes:['read_all_orders','write_orders','write_customers'].map(handle=>({handle}))};
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const sourceFetcher=rows=>async url=>new URL(url).pathname.endsWith('woocommerce_currency')
 ? Response.json({value:'BDT'})
 : Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});

test('native cursor pages can mix ID ranges and vary display order between passes',async()=>{
 const tag='scwoo-'+'a'.repeat(48);
 const rows=Array.from({length:253},(_,index)=>{
  const number=index+98;
  return {id:'gid://shopify/Order/'+number,name:'#'+number,updatedAt:'2026-12-01T10:00:00Z',
   sourceIdentifier:index===0?tag:null,tags:[]};
 });
 const nativeOrder=[...rows.slice(1),rows[0]],cursors=[];
 let counts=0,duplicate=false;
 const query=async(document,variables)=>{
  if(document.includes('StoreCloneOrderIndexCount')){
   counts++;
   return {shop,ordersCount:{count:rows.length,precision:'EXACT'},currentAppInstallation:installation};
  }
  assert.equal(variables.first,250);
  cursors.push(variables.after);
  const {nodes,pageInfo}=shopifyOrderCursorPage(nativeOrder,variables);
  if(counts===1)nodes.reverse();else nodes.push(nodes.shift());
  if(duplicate&&variables.after!==null)nodes[0]=nativeOrder[10];
  return {shop,orders:{nodes,pageInfo}};
 };
 const guard=()=>createShopifyOrderMarkerGuard({shop,query,stop:()=>false});
 assert.deepEqual(await guard().lookup(tag,'98',98),{owner:rows[0].id,numberCandidate:true});
 assert.deepEqual(cursors,[null,'shopify-test-cursor:250',null,'shopify-test-cursor:250']);
 duplicate=true;
 await assert.rejects(guard().lookup(tag,'98',98),/repeated or returned an invalid historical order ID/);
});

test('historical order imports hold when the native census cannot prove an order is new',async t=>{
 const tag='scwoo-'+(await fingerprint([conn.url,'orders',source.id])).slice(0,48);
 const owner={id:'gid://shopify/Order/999',name:'#999',sourceIdentifier:tag,tags:[tag],
  updatedAt:'2021-01-01T10:00:00Z'};
 const wrongOwner={...owner,id:'gid://shopify/Order/998'};
 const legacyOwner={...owner,sourceIdentifier:null,tags:[]};
 const censusRows={
  'exact owner omitted':[owner],
  'different owner':[owner],
  'legacy native name omitted':[{...legacyOwner,name:'#41'}],
  'legacy source number omitted':[{...legacyOwner,sourceIdentifier:'41'}],
  'malformed native name':[{...legacyOwner,name:null}],
  'malformed source identifier':[{...legacyOwner,sourceIdentifier:{id:tag}}],
  'malformed tags':[{...legacyOwner,tags:[null]}],
 };
 const secondSource={...source,id:42,number:'42'};
 const secondTag='scwoo-'+(await fingerprint([conn.url,'orders',secondSource.id])).slice(0,48);
 const secondOwner={...owner,id:'gid://shopify/Order/1000',name:'#1000',sourceIdentifier:secondTag,tags:[secondTag]};
 for(const entry of ['targeted','Full Store'])for(const search of [...Object.keys(censusRows),...(entry==='targeted'?['owners added before confirmation']:[])]){
  await t.test(entry+' · '+search,async()=>{
   const delayed=search==='owners added before confirmation';
   const malformed=search.startsWith('malformed');
   const sourceRows=delayed?[source,secondSource]:[source];
   const fetcher=sourceFetcher(sourceRows);
   const journal=new Map(),operations=[],censusPages=[];
   let confirming=false,revision=0;
   const query=async(q,v)=>{
    const op=/^(?:query|mutation) (\w+)/.exec(q)?.[1];
    operations.push(op);
    if(['HistoryPermissions','Destination','FullStoreIdentity'].includes(op))return {shop,currentAppInstallation:installation};
    const owners=!confirming&&(delayed||malformed)?[]:delayed?[owner,secondOwner]:censusRows[search];
    if(op==='StoreCloneOrderMarkerPage')censusPages.push(owners.length);
    const census=shopifyOrderIndexFixture(q,v,shop,owners);
    if(census)return census;
    if(op==='OrderDuplicateIdentity')return {orders:page(confirming&&search==='different owner'?[wrongOwner]:[])};
    if(op==='OrderDuplicateLegacy')return {orders:page([])};
    if(op==='ProductHandles')return {products:page([])};
    if(op==='CollectionHandles')return {collections:page([])};
    if(op==='ReadAppField')return {currentAppInstallation:{...installation,metafield:journal.get(v.key)??null}};
    if(op==='WriteAppField'){
     const [field]=v.fields;
     assert.equal(field.compareDigest,journal.get(field.key)?.compareDigest??null);
     const compareDigest=String(++revision);
     journal.set(field.key,{value:field.value,compareDigest});
     return {metafieldsSet:{metafields:[{compareDigest}],userErrors:[]}};
    }
    assert.fail('Unexpected operation '+op);
   };
   const options={query,fetcher,authorized:true};
   let results,state;
   if(entry==='targeted'){
    const preview=await scanAdditional(conn,{entity:'orders',authorized:true,crossCheck:true},query,fetcher);
    if(delayed||malformed){
     assert.equal(preview.records.length,sourceRows.length);
     for(const record of preview.records){
      assert.equal(record.issue,undefined);
      assert.equal(record.skip,undefined);
     }
    }
    confirming=true;
    results=await executeAdditional(preview,{...options,sourceConnection:conn,confirmed:true});
   }else{
    const preview=await previewFullStore(conn,{selected:['orders']},options);
    confirming=true;
    const report=await executeFullStore(preview,conn,{...options,confirmed:true});
    results=report.modules;
    state=report.state;
   }
   assert.ok(!operations.includes('HistoryOrderCreate'),'an existing or unverifiable native owner must block order creation');
   assert.ok(!operations.includes('ImportedOrderMoney'),'do not read details of the mismatched filtered owner');
   assert.ok(operations.includes('StoreCloneOrderMarkerPage'),'check the native marker census');
   if(entry==='Full Store')assert.equal(state,'review');
   assert.deepEqual(results.map(result=>result.state??result.status),delayed?['review','review']:['review']);
   if(delayed)assert.deepEqual(censusPages,[0,0,2,2],'initial census and verification are shared across each two-order phase');
   if(malformed)assert.equal(censusPages.at(-1),1,'confirmation reads the malformed native order');
   assert.equal(JSON.parse(journal.get('history_pending_v1')?.value??'{}').pending??null,null);
  });
 }
});
