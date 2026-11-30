import test from 'node:test';
import assert from 'node:assert/strict';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {scanAdditional,executeAdditional,executeAdditionalSeries,additionalCsv,clearHistoryLock} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {normalizeCustomer,normalizeOrder,reviewExport,refundExport,exportCsv} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';

const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const customer={id:1,email:'test@example.com',first_name:'Demo',last_name:'Person',billing:{address_1:'123 Demo',country:'BD',city:'Dhaka'},shipping:{}};
const order={id:5,number:'1005',currency:'BDT',status:'completed',customer_id:1,date_created_gmt:'2020-01-01T12:00:00',date_paid_gmt:'2020-01-01T12:10:00',date_completed_gmt:'2020-01-02T12:10:00',billing:{email:customer.email},total:'105.00',total_tax:'5.00',discount_total:'0.00',shipping_total:'0.00',line_items:[{name:'Product',quantity:1,total:'100.00',subtotal:'100.00',total_tax:'5.00',product_id:1,variation_id:0,sku:'S1'}],shipping_lines:[],fee_lines:[],refunds:[]};
function source(rows){
 return async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.ok(!url.includes(conn.secret));
  return {ok:true,status:200,json:async()=>rows,headers:{get:k=>k==='x-wp-total'?String(rows.length):'1'}};
 };
}
function mock({failWrite=false,allow=true}={}){
 let stored=null,revision=0,writes=0,variables;
 const bag=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
 const orderRecord=()=>({id:'gid://shopify/Order/1',tags:variables.order.tags,processedAt:variables.order.processedAt,cancelledAt:null,totalPriceSet:bag('105.00'),totalTaxSet:bag('5.00'),totalReceivedSet:bag('105.00'),totalRefundedSet:bag('0.00'),netPaymentSet:bag('105.00'),displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',transactions:[{kind:'SALE',status:'SUCCESS'}],lineItems:{nodes:[{quantity:1,requiresShipping:true,variant:{id:'gid://shopify/ProductVariant/1'}}],pageInfo:{hasNextPage:false}}});
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:allow?['write_customers','write_orders','read_all_orders','write_discounts'].map(handle=>({handle})):[]}};
  if(q.startsWith('query HistoryLock'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:stored?{value:JSON.stringify(stored),compareDigest:'r'+revision}:null}};
  if(q.startsWith('mutation HistoryCheckpoint')){
   const f=v.fields[0];assert.equal(f.compareDigest,stored?'r'+revision:null);
   assert.ok(!f.value.includes(customer.email));assert.ok(!f.value.includes('123 Demo'));assert.ok(!f.value.includes(conn.secret));
   stored=JSON.parse(f.value);revision++;
   return {metafieldsSet:{metafields:[{compareDigest:'r'+revision}],userErrors:[]}};
  }
  if(q.startsWith('query HistoryCustomer'))return {customers:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('mutation HistoryCustomerCreate')){writes++;variables=v;if(failWrite)throw Error('network disconnected');return {customerCreate:{customer:{id:'gid://shopify/Customer/1'},userErrors:[]}}}
  if(q.startsWith('query OrderDuplicateIdentity')||q.startsWith('query CutoverOrderAudit'))return {orders:{nodes:variables?.order?[orderRecord()]:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query OrderDuplicateLegacy'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CutoverMatchedOrder'))return {order:orderRecord()};
  if(q.startsWith('query ImportedOrderMoney'))return {order:orderRecord()};
  if(q.startsWith('query HistoryVariants'))return {product:{variants:{nodes:[{id:'gid://shopify/ProductVariant/1',sku:'S1',inventoryItem:{requiresShipping:true}}],pageInfo:{hasNextPage:false}}}};
  if(q.startsWith('mutation HistoryOrderCreate')){
   writes++;variables=v;
   return {orderCreate:{order:{id:'gid://shopify/Order/1',totalPriceSet:{shopMoney:{amount:'105.00',currencyCode:'BDT'}},totalTaxSet:{shopMoney:{amount:'5.00',currencyCode:'BDT'}},displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED'},userErrors:[]}};
  }
  throw Error('Unexpected query: '+q);
 };
 return {query,get writes(){return writes},get variables(){return variables},get stored(){return stored}};
}
test('customer scan is read-only, requires authorization and verifies destination scope',async()=>{
 const m=mock();
 await assert.rejects(scanAdditional(conn,{entity:'customers'},m.query,source([customer])),/authorization/);
 await assert.rejects(scanAdditional(conn,{entity:'customers',authorized:true},mock({allow:false}).query,source([customer])),/permissions/);
 const plan=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,source([customer]));
 assert.equal(plan.total,1);assert.equal(plan.records[0].payload.addresses[0].city,'Dhaka');assert.equal(m.writes,0);
 assert.ok(!JSON.stringify(plan).includes(conn.secret));await assert.rejects(executeAdditional(plan,{query:m.query}),/confirmation/);
 assert.deepEqual(await executeAdditional(plan,{query:m.query,confirmed:true}),[{position:1,status:'created',id:'gid://shopify/Customer/1'}]);
 assert.equal(m.variables.input.addresses[0].address1,'123 Demo');
 assert.deepEqual(await executeAdditional(plan,{query:m.query,confirmed:true}),[{position:1,status:'skipped'}]);assert.equal(m.writes,1);
});
test('uncertain write stops and cannot be replayed or prematurely unlocked',async()=>{
 const m=mock({failWrite:true}),plan=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,source([customer]));
 assert.deepEqual(await executeAdditional(plan,{query:m.query,confirmed:true}),[{position:1,status:'review'}]);
 assert.ok(m.stored.pending);assert.equal(m.writes,1);
 await assert.rejects(executeAdditional(plan,{query:m.query,confirmed:true}),/reconciliation/);
 await assert.rejects(clearHistoryLock(m.query,true),/15 minutes/);
});
test('customer preview holds phone matches even when WooCommerce has a different email',async()=>{
 const m=mock(),query=async(q,v)=>{
  if(!q.startsWith('query HistoryCustomer'))return m.query(q,v);
  assert.ok(v.q.includes('email:'));assert.ok(v.q.includes('phone:'));assert.ok(v.q.includes('tag:'));
  return {customers:{nodes:[{id:'gid://shopify/Customer/42',tags:[],defaultEmailAddress:{emailAddress:'older@example.com'},defaultPhoneNumber:{phoneNumber:'+8801712345678'}}],pageInfo:{hasNextPage:false}}};
 };
 const plan=await scanAdditional(conn,{entity:'customers',authorized:true,crossCheck:true},query,source([{...customer,billing:{...customer.billing,phone:'01712345678'}}]));
 assert.match(plan.records[0].issue,/identity conflict/);
 assert.equal(m.writes,0);
});
test('historical order normalization preserves totals, dates and excludes refunds or unsupported totals',()=>{
 const p=normalizeOrder(order,'scwoo-demo','BDT');
 assert.equal(p.expectedTotal,10500);assert.equal(p.expectedTax,500);assert.equal(p.input.processedAt,'2020-01-01T12:00:00.000Z');assert.equal(p.input.financialStatus,'PAID');
 assert.throws(()=>normalizeOrder({...order,refunds:[{id:1,total:'-10.00'}]},'scwoo-demo','BDT'),/reconciliation/);
 assert.throws(()=>normalizeOrder({...order,total:'101.00'},'scwoo-demo','BDT'),/reconcile/);
});
test('historical order writes bypass inventory and receipts, preserve historical transactions and avoid repeated writes',async()=>{
 const m=mock(),payload=normalizeOrder({...order,customer_id:0,billing:{}},'scwoo-'+'a'.repeat(48),'BDT');
 const plan={entity:'orders',shop,origin:conn.url,mapping:new Map([[JSON.stringify([conn.url,'woo:1']),{id:'gid://shopify/Product/1'}]]),records:[{token:'a'.repeat(64),position:1,payload}]};
 const result=await executeAdditional(plan,{query:m.query,confirmed:true});
 assert.equal(result[0].status,'created');assert.deepEqual(m.variables.options,{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false});
 assert.equal(m.variables.order.transactions[0].amountSet.shopMoney.amount,'105.00');
 assert.equal(m.variables.order.lineItems[0].priceSet.shopMoney.amount,'100.00');
 await executeAdditional(plan,{query:m.query,confirmed:true});assert.equal(m.writes,1);
});
test('historical preview reuses an exact legacy catalog product and holds conflicting titles',async()=>{
 for(const sameTitle of [true,false]){
  const m=mock(),productId='gid://shopify/Product/1';
  const query=async(q,v)=>{
   if(q.startsWith('query Destination'))return {shop};
   if(q.startsWith('query ProductHandles'))return {products:{nodes:[{id:productId,handle:'sample'}],pageInfo:{hasNextPage:false}}};
   if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
   if(q.startsWith('query HistoryVariants')){
    const {product}=await m.query(q,v);
    return {product:{...product,id:productId,handle:'sample',title:sameTitle?'Sample Product':'Unrelated'}};
   }
   return m.query(q,v);
  };
  const fetcher=(url,options)=>{
   const u=new URL(url);
   if(u.pathname.endsWith('/products')){
    assert.equal(u.searchParams.get('include'),'1');
    return source([{id:1,name:'Sample  Product',slug:'sample',sku:'S1'}])(url,options);
   }
   return source([{...order,customer_id:0,billing:{}}])(url,options);
  };
  const p=await scanAdditional(conn,{entity:'orders',authorized:true,crossCheck:true},query,fetcher);
  if(sameTitle){
   assert.ifError(p.records[0].issue);
   assert.equal((await executeAdditional(p,{query,confirmed:true}))[0].status,'created');
   assert.equal(m.variables.order.lineItems[0].variantId,'gid://shopify/ProductVariant/1');
  }else{
   assert.match(p.records[0].issue,/mapping is missing or ambiguous/);
   assert.equal(m.writes,0);
  }
 }
});
test('review and refund CSV are exports only, anonymized and spreadsheet-safe',()=>{
 const row=reviewExport({status:'approved',rating:5,review:'=1+1',date_created_gmt:'2020-01-02T00:00:00',reviewer_email:'private@example.com'},'product');
 const csv=additionalCsv({entity:'reviews',records:[{payload:row}]},true);
 assert.ok(csv.includes("'=1+1"));assert.ok(!csv.includes('private@example.com'));assert.ok(csv.includes('not-yet'));
 assert.throws(()=>additionalCsv({entity:'reviews',records:[{payload:row}]}),/confirmation/);
 assert.equal(refundExport({...order,refunds:[{id:1,total:'-5.00'}]}).refund_total,'5.00');
});
test('source page count mismatch is rejected before writes',async()=>{
 const m=mock();
 await assert.rejects(scanAdditional(conn,{entity:'customers',authorized:true,expectedTotal:2},m.query,source([customer])),/count changed/);
 assert.equal(m.writes,0);
});


function twoPages({overlap=false,changed=false}={}){
 const a=Array.from({length:100},(_,i)=>({...customer,id:i+1,email:'customer'+i+'@example.com'}));
 const b=[{...customer,id:overlap?100:101,email:'next@example.com'}];
 return async(url,opts)=>{
  assert.equal(opts.redirect,'error');
  const page=Number(new URL(url).searchParams.get('page'));
  return {ok:true,status:200,json:async()=>page===1?a:b,headers:{get:k=>k==='x-wp-total'?String(page===2&&changed?102:101):'2'}};
 };
}
test('full foreground migration advances pages with one authorization, no persisted credentials or source payload',async()=>{
 const m=mock(),fetcher=twoPages(),first=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
 // The operator selected one record in the first page. Subsequent pages use the approved rules.
 const plan={...first,records:first.records.slice(0,1)},checkpoints=[];
 const summary=await executeAdditionalSeries(plan,conn,{confirmed:true,query:m.query,fetcher,checkpoint:r=>checkpoints.push(r)});
 assert.equal(summary.state,'complete');assert.equal(summary.created,2);assert.equal(summary.nextPage,3);assert.equal(m.writes,2);
 assert.ok(checkpoints.some(c=>c.nextPage===2));
 assert.ok(!JSON.stringify(checkpoints).includes(conn.secret));assert.ok(!JSON.stringify(checkpoints).includes('@example.com'));
});
test('full migration stops on count drift, overlap and explicit pause, without replaying previous pages',async()=>{
 for(const settings of [{changed:true},{overlap:true}]){
  const m=mock(),fetcher=twoPages(settings),first=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
  const summary=await executeAdditionalSeries({...first,records:first.records.slice(0,1)},conn,{confirmed:true,query:m.query,fetcher});
  assert.equal(summary.state,'interrupted');assert.equal(summary.nextPage,2);assert.equal(m.writes,1);
 }
 const m=mock(),fetcher=twoPages(),first=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
 const summary=await executeAdditionalSeries(first,conn,{confirmed:true,query:m.query,fetcher,stop:()=>true});
 assert.equal(summary.state,'paused');assert.equal(summary.nextPage,1);assert.equal(m.writes,0);
 await assert.rejects(executeAdditionalSeries(first,conn,{query:m.query,fetcher}),/confirmed/);
});
