import test from 'node:test';
import assert from 'node:assert/strict';
import {executeAdditional,scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {normalizeOrder,normalizeCustomer} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const sourceOrder={id:5,currency:'BDT',status:'completed',customer_id:0,date_created_gmt:'2020-01-01T12:00:00',date_paid_gmt:'2020-01-01T12:10:00',date_completed_gmt:'2020-01-02T12:10:00',billing:{},total:'105.00',total_tax:'5.00',discount_total:'0.00',shipping_total:'0.00',line_items:[{name:'Product',quantity:1,total:'100.00',subtotal:'100.00',total_tax:'5.00'}],shipping_lines:[],fee_lines:[],refunds:[]};
const orderTag='scwoo-'+'a'.repeat(48);
const payload=()=>normalizeOrder(sourceOrder,orderTag,'BDT');
const plan=()=>({entity:'orders',shop,origin:conn.url,mapping:new Map(),records:[{token:'c'.repeat(64),position:1,payload:payload()}]});
const money=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
function destination({exists=true,patch={}}={}){
 let stored=null,revision=0,writes=0,reads=0;
 const actual={id:'gid://shopify/Order/1',tags:[orderTag],processedAt:'2020-01-01T12:00:00.000Z',cancelledAt:null,totalPriceSet:money('105.00'),totalTaxSet:money('5.00'),totalReceivedSet:money('105.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('105.00'),displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',transactions:[{kind:'SALE',status:'SUCCESS'}],...patch};
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['write_customers','write_orders','read_all_orders'].map(handle=>({handle}))}};
  if(q.startsWith('query HistoryLock'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:stored?{value:JSON.stringify(stored),compareDigest:String(revision)}:null}};
  if(q.startsWith('mutation HistoryCheckpoint')){assert.equal(v.fields[0].compareDigest,stored?String(revision):null);stored=JSON.parse(v.fields[0].value);return {metafieldsSet:{metafields:[{compareDigest:String(++revision)}],userErrors:[]}}}
  if(q.startsWith('query OrderDuplicateIdentity'))return {orders:{nodes:exists?[actual]:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query OrderDuplicateLegacy'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CutoverMatchedOrder')){reads++;return {order:actual}}
  if(q.startsWith('query CutoverOrderAudit')){reads++;return {orders:{nodes:[actual],pageInfo:{hasNextPage:false}}}}
  if(q.startsWith('query ImportedOrderMoney')){reads++;return {order:actual}}
  if(q.startsWith('mutation HistoryOrderCreate')){writes++;exists=true;return {orderCreate:{order:actual,userErrors:[]}}}
  throw Error('Unexpected operation: '+q);
 };
 return {query,actual,get writes(){return writes},get reads(){return reads},get stored(){return stored}};
}

test('existing historical orders verify actual receipts, zero refunds, currencies and cancellation state',async()=>{
 for(const patch of [
  {totalReceivedSet:money('0.00'),netPaymentSet:money('0.00')},
  {totalRefundedSet:money('5.00'),netPaymentSet:money('100.00')},
  {netPaymentSet:money('100.00')},
  {totalTaxSet:{shopMoney:{amount:'5.00',currencyCode:'USD'}}},
  {cancelledAt:'2020-01-03T00:00:00Z'},
 ]){
  const d=destination({patch});
  assert.equal((await executeAdditional(plan(),{confirmed:true,query:d.query}))[0].status,'review');
  assert.equal(d.writes,0);assert.equal(d.stored.pending,null);
 }
 const valid=destination();assert.equal((await executeAdditional(plan(),{confirmed:true,query:valid.query}))[0].status,'skipped');
});

test('a recent order receipt does not conceal later destination financial changes',async()=>{
 const d=destination(),p=plan();
 assert.equal((await executeAdditional(p,{confirmed:true,query:d.query}))[0].status,'skipped');
 d.actual.totalRefundedSet=money('5.00');d.actual.netPaymentSet=money('100.00');
 assert.equal((await executeAdditional(p,{confirmed:true,query:d.query}))[0].status,'review');
 assert.equal(d.reads,2);assert.equal(d.writes,0);
});

test('new orders require a verified payment ledger before their checkpoint is released',async()=>{
 const broken=destination({exists:false,patch:{totalReceivedSet:money('0.00'),netPaymentSet:money('0.00')}});
 assert.equal((await executeAdditional(plan(),{confirmed:true,query:broken.query}))[0].status,'review');
 assert.equal(broken.writes,1);assert.ok(broken.stored.pending);
 await assert.rejects(executeAdditional(plan(),{confirmed:true,query:broken.query}),/reconciliation/);
 const valid=destination({exists:false});
 assert.equal((await executeAdditional(plan(),{confirmed:true,query:valid.query}))[0].status,'created');
 assert.equal(valid.writes,1);assert.equal(valid.stored.pending,null);
});

test('known WooCommerce product lines require a native variant and verify the Shopify relationship',async()=>{
 const product='gid://shopify/Product/5',variant='gid://shopify/ProductVariant/6';
 for(const mode of ['unmapped','ambiguous','linked','missingLink']){
  const p=plan(),d=destination({exists:false});
  Object.assign(p.records[0].payload.lineItems[0],{sku:'SAMPLE-SKU',sourceProductId:5,sourceVariationId:6});
  if(mode!=='unmapped')p.mapping.set(JSON.stringify([conn.url,'woo:5']),{id:product});
  const item={id:variant,sku:'SAMPLE-SKU',inventoryItem:{requiresShipping:true}};
  d.actual.lineItems={pageInfo:{hasNextPage:false},nodes:[{quantity:1,requiresShipping:true,variant:mode==='linked'?{id:variant}:null}]};
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryVariants')){
    assert.equal(v.id,product);
    return {product:{variants:{nodes:mode==='ambiguous'?[item,{...item,id:'gid://shopify/ProductVariant/7'}]:[item],pageInfo:{hasNextPage:false}}}};
   }
   if(q.startsWith('mutation HistoryOrderCreate')){
    assert.equal(v.order.lineItems[0].variantId,variant);
    assert.equal(v.order.lineItems[0].requiresShipping,true);
   }
   return d.query(q,v);
  };
  const [result]=await executeAdditional(p,{confirmed:true,query});
  assert.equal(result.status,mode==='linked'?'created':'review');
  assert.equal(d.writes,['linked','missingLink'].includes(mode)?1:0);
  assert.equal(Boolean(d.stored.pending),mode==='missingLink');
 }
});

test('development order writes retain rate-limit spacing across batches',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1_700_000_000_000});
 const d=destination({exists:false});
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions')){
   const permissions=await d.query(q,v);
   return {...permissions,shop:{...shop,plan:{partnerDevelopment:true,displayName:'Development'}}};
  }
  if(q.startsWith('query OrderDuplicateIdentity'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
  return d.query(q,v);
 };
 const first=await executeAdditional(plan(),{query,confirmed:true});
 assert.equal(first[0].status,'created');
 assert.equal(d.stored.orderAt,Date.now());
 d.actual.id='gid://shopify/Order/2';
 const next=plan();next.records[0].token='d'.repeat(64);
 const second=executeAdditional(next,{query,confirmed:true});
 await new Promise(resolve=>setImmediate(resolve));
 t.mock.timers.tick(12_499);
 assert.equal(d.writes,1);
 t.mock.timers.tick(1);
 assert.equal((await second)[0].status,'created');
 assert.equal(d.writes,2);
 assert.equal(d.stored.orderAt,Date.now());
});

test('invalid or inverted historical dates cannot silently change payment history',()=>{
 for(const patch of [
  {status:'processing',date_paid_gmt:'not-a-date'},
  {date_paid_gmt:'2020-02-31T12:00:00'},
  {date_paid_gmt:'2019-12-31T12:00:00'},
  {date_completed_gmt:'not-a-date'},
  {date_completed_gmt:'2019-12-31T12:00:00'},
  {date_created_gmt:'2099-01-01T00:00:00',date_paid_gmt:null,date_completed_gmt:null,status:'pending'},
  {date_paid_gmt:'2099-01-01T00:00:00'},
 ])assert.throws(()=>normalizeOrder({...sourceOrder,...patch},'tag','BDT'),/dates/);
 assert.equal(payload().expectedReceived,10500);
 assert.equal(normalizeOrder({...sourceOrder,date_created_gmt:'2020-01-01T18:00:00+06:00'},'tag','BDT').input.processedAt,'2020-01-01T12:00:00.000Z');
 assert.equal(normalizeOrder({...sourceOrder,status:'pending',date_paid_gmt:null,date_completed_gmt:null},'tag','BDT').expectedReceived,0);
});

test('historical addresses cannot replace an existing customer default or alter marketing consent',async()=>{
 const email='customer@example.com',id='gid://shopify/Customer/1';
 const billing={email,first_name:'Current',last_name:'Customer',address_1:'Old Road',country:'BD',city:'Dhaka'};
 const p=plan();p.records[0].payload=normalizeOrder({...sourceOrder,billing},orderTag,'BDT');
 assert.equal(Object.hasOwn(p.records[0].payload.input,'buyerAcceptsMarketing'),false);
 for(const same of [false,true]){
  const d=destination({exists:false,patch:{customer:{id}}});
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryCustomerProfile'))return {customer:{id,firstName:'Current',lastName:'Customer',defaultAddress:{firstName:'Current',lastName:'Customer',address1:same?'Old Road':'Current Road',countryCodeV2:'BD',city:'Dhaka'}}};
   if(q.startsWith('query HistoryCustomer'))return {customers:{nodes:[{id,tags:[],defaultEmailAddress:{emailAddress:email}}],pageInfo:{hasNextPage:false}}};
   if(q.startsWith('mutation HistoryOrderCreate')){assert.deepEqual(v.order.customer,{toAssociate:{id}});assert.equal(v.order.billingAddress.address1,'Old Road');assert.equal(Object.hasOwn(v.order,'buyerAcceptsMarketing'),false)}
   return d.query(q,v);
  };
  const result=await executeAdditional(p,{query,confirmed:true});
  assert.equal(result[0].status,same?'created':'review');assert.equal(d.writes,same?1:0);
  if(!same)assert.match(result[0].reason,/customer profile/);
 }
});

test('customer source identity prevents duplicates after an email change and rejects conflicting identities',async()=>{
 const tag='scwoo-'+'a'.repeat(48),mail='changed@example.com',id='gid://shopify/Customer/1';
 for(const conflict of [false,true]){
  const d=destination(),p={entity:'customers',shop,origin:conn.url,records:[{token:'a'.repeat(64),position:1,payload:normalizeCustomer({email:mail},tag)}]};
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryCustomer')){
    assert.ok(v.q.includes('email:'));assert.ok(v.q.includes('tag:'));
    return {customers:{nodes:[{id,tags:[tag],defaultEmailAddress:{emailAddress:'original@example.com'}},...(conflict?[{id:'gid://shopify/Customer/2',tags:[],defaultEmailAddress:{emailAddress:mail}}]:[])],pageInfo:{hasNextPage:false}}};
   }
   return d.query(q,v);
  };
  assert.equal((await executeAdditional(p,{query,confirmed:true}))[0].status,conflict?'review':'skipped');
  assert.equal(d.writes,0);assert.equal(d.stored.pending,null);
 }
});

test('refund history rejects duplicate source IDs and future recorded payments',()=>{
 const o={...sourceOrder,status:'refunded',refunds:[{id:1,total:'-52.50'},{id:1,total:'-52.50'}]};
 assert.throws(()=>normalizeOrder(o,'tag','BDT',{terminal:true,refundDetails:[{id:1,amount:'52.50',date_created_gmt:'2020-01-03T00:00:00'},{id:2,amount:'52.50',date_created_gmt:'2020-01-03T00:00:00'}]}),/ambiguous/);
 assert.throws(()=>normalizeOrder({...o,refunds:[{id:1,total:'-105.00'}]},'tag','BDT',{terminal:true,refundDetails:[{id:1,amount:'105.00',date_created_gmt:'2099-01-03T00:00:00'}]}),/date/);
});

test('page fingerprints detect changed source content when IDs, counts and dates stay the same',async()=>{
 const query=async()=>({shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}});
 const fetcher=first_name=>async()=>({ok:true,json:async()=>[{id:1,email:'customer@example.com',first_name,date_created_gmt:'2020-01-01T00:00:00'}],headers:{get:()=> '1'}});
 const a=await scanAdditional(conn,{entity:'customers',authorized:true},query,fetcher('Original'));
 const b=await scanAdditional(conn,{entity:'customers',authorized:true},query,fetcher('Changed'));
 assert.match(a.sourceFingerprint,/^[a-f0-9]{64}$/);assert.notEqual(a.sourceFingerprint,b.sourceFingerprint);
 assert.equal(a.records[0].token,b.records[0].token);
});


test('opt-in manual historical payment only records a fully outstanding matching imported order',async()=>{
 const p=plan();p.options={recordManualPayments:true};
 const pending={totalReceivedSet:money('0.00'),netPaymentSet:money('0.00'),displayFinancialStatus:'PENDING',transactions:[],currentTotalPriceSet:money('105.00'),totalOutstandingSet:money('105.00')};
 for(const invalid of [null,{transactions:[{kind:'AUTHORIZATION',status:'SUCCESS'}]},{totalOutstandingSet:money('104.00')},{sourceIdentifier:'different'},{lineItems:{nodes:[],pageInfo:{hasNextPage:false}}},{production:true}]){
  const line={id:'line',sku:null,quantity:1,currentQuantity:1,originalUnitPriceSet:money('100.00'),customAttributes:[{key:'WooCommerce product ID',value:''},{key:'WooCommerce variation ID',value:''}]};
  const d=destination({patch:{...pending,sourceIdentifier:orderTag,lineItems:{nodes:[line],pageInfo:{hasNextPage:false}},...invalid}});let writes=0;
  const query=async(q,v)=>{
   if(q.startsWith('query LifecyclePermissions'))return {shop:{plan:{partnerDevelopment:!invalid?.production}},currentAppInstallation:{accessScopes:[]}};
   if(q.startsWith('query LifecycleOrder'))return {order:d.actual};
   if(q.startsWith('mutation RecordImportedPayment')){
    writes++;assert.equal(v.date,'2020-01-01T12:10:00.000Z');assert.equal(Object.hasOwn(v,'amount'),false);
    assert.doesNotMatch(q,/paymentMethodName/);
    Object.assign(d.actual,{displayFinancialStatus:'PAID',totalReceivedSet:money('105.00'),netPaymentSet:money('105.00'),totalOutstandingSet:money('0.00'),transactions:[{kind:'SALE',status:'SUCCESS',processedAt:v.date,manualPaymentGateway:true,amountSet:money('105.00')}]});
    return {orderCreateManualPayment:{order:{id:d.actual.id},userErrors:[]}};
   }
   return d.query(q,v);
  };
  const result=await executeAdditional(p,{query,confirmed:true});
  assert.equal(writes,invalid?0:1);assert.equal(result[0].status,invalid?'review':'created');
  if(!invalid){assert.equal((await executeAdditional(p,{query,confirmed:true}))[0].status,'skipped');assert.equal(writes,1)}
 }
});
test('manual payment reconciliation stays disabled without explicit permission',async()=>{
 const d=destination({patch:{displayFinancialStatus:'PENDING',totalReceivedSet:money('0.00'),netPaymentSet:money('0.00'),transactions:[]}});
 assert.equal((await executeAdditional(plan(),{query:d.query,confirmed:true}))[0].status,'review');assert.equal(d.writes,0);
});
