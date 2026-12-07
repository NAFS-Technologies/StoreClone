import test from 'node:test';
import assert from 'node:assert/strict';
import {executeAdditional,preflightMissingHistoricalOrders,scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {normalizeOrder,normalizeCustomer} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {historicalLineProperties,orderAmountsMatch,orderMetadataChecks,orderRefundsMatch,orderTransactionsMatch} from '../shopify-hosted/extensions/app-home/src/order-amounts.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';
import {shopifyOrderIndexFixture} from './helpers/shopify-order-index-fixture.mjs';

const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const sourceOrder={id:5,currency:'BDT',status:'completed',customer_id:0,date_created_gmt:'2020-01-01T12:00:00',date_paid_gmt:'2020-01-01T12:10:00',date_completed_gmt:'2020-01-02T12:10:00',billing:{},total:'105.00',total_tax:'5.00',discount_total:'0.00',shipping_total:'0.00',line_items:[{name:'Product',quantity:1,total:'100.00',subtotal:'100.00',total_tax:'5.00'}],shipping_lines:[],fee_lines:[],refunds:[]};
const orderTag='scwoo-'+'a'.repeat(48);
const payload=()=>normalizeOrder(sourceOrder,orderTag,'BDT');
const plan=()=>({entity:'orders',shop,origin:conn.url,mapping:new Map(),records:[{token:'c'.repeat(64),position:1,payload:payload()}]});
const money=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
const connectionPage=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const lineSource=(product='',variation='')=>[
 {key:'WooCommerce product ID',value:product},{key:'WooCommerce variation ID',value:variation},{key:'Original subtotal',value:'100.00'}
];
function destination({exists=true,patch={}}={}){
 let stored=null,revision=0,writes=0,reads=0;
 const input=payload().input;
 const actual={id:'gid://shopify/Order/1',tags:[orderTag],updatedAt:'2026-11-29T12:00:00Z',processedAt:input.processedAt,closedAt:input.closedAt,cancelledAt:null,currencyCode:input.currency,presentmentCurrencyCode:input.presentmentCurrency,totalPriceSet:money('105.00'),totalTaxSet:money('5.00'),currentTotalPriceSet:money('105.00'),currentTotalTaxSet:money('5.00'),totalReceivedSet:money('105.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('105.00'),displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',transactions:input.transactions,customAttributes:input.customAttributes,customer:null,lineItems:connectionPage([{quantity:1,variant:null}]),...patch};
 Object.defineProperty(actual,'transactionsCount',{enumerable:true,get:()=>({count:actual.transactions.length,precision:'EXACT'})});
 const amounts={title:'Product',quantity:1,currentQuantity:1,sku:null,customAttributes:lineSource(),originalTotalSet:money('100.00'),discountAllocations:[],taxLines:[{priceSet:money('5.00')}]};
 const query=async(q,v)=>{
  const index=shopifyOrderIndexFixture(q,v,shop,exists?[actual]:[]);
  if(index)return index;
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['write_customers','write_orders','read_all_orders'].map(handle=>({handle}))}};
  if((q.startsWith('query ReadAppField')&&v.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:stored?{value:JSON.stringify(stored),compareDigest:String(revision)}:null}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='history_pending_v1')){assert.equal(v.fields[0].compareDigest,stored?String(revision):null);stored=JSON.parse(v.fields[0].value);return {metafieldsSet:{metafields:[{compareDigest:String(++revision)}],userErrors:[]}}}
  if(q.startsWith('query OrderDuplicateIdentity'))return {orders:{nodes:exists?[actual]:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query OrderDuplicateLegacy'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query HistoryCustomer('))return {customers:connectionPage([])};
  if(q.startsWith('query CutoverMatchedOrder')){reads++;return {order:actual}}
  if(q.startsWith('query CutoverOrderAudit')){reads++;return {orders:{nodes:[actual],pageInfo:{hasNextPage:false}}}}
  if(q.startsWith('query ImportedOrderMoney')){reads++;return {order:actual}}
  if(q.startsWith('query OrderLineAudit'))return {order:{id:actual.id,updatedAt:actual.updatedAt,discountCodes:[],lineItems:connectionPage([amounts]),shippingLines:connectionPage([])}};
  if(q.startsWith('mutation HistoryOrderCreate')){writes++;exists=true;return {orderCreate:{order:actual,userErrors:[]}}}
  throw Error('Unexpected operation: '+q);
 };
 return {query,actual,amounts,get writes(){return writes},get reads(){return reads},get stored(){return stored}};
}

test('existing historical orders verify current and original amounts, receipts, currencies and cancellation state',async()=>{
 for(const patch of [
  {totalReceivedSet:money('0.00'),netPaymentSet:money('0.00')},
  {totalRefundedSet:money('5.00'),netPaymentSet:money('100.00')},
  {netPaymentSet:money('100.00')},
  {currentTotalPriceSet:money('100.00')},
  {currentTotalTaxSet:money('0.00')},
  {currentTotalTaxSet:null},
  {totalTaxSet:{shopMoney:{amount:'5.00',currencyCode:'USD'}}},
  {currencyCode:'USD'},
  {presentmentCurrencyCode:'USD'},
  {presentmentCurrencyCode:undefined},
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

test('a historical order with unchanged totals is held when a transaction or closing date differs',async()=>{
 const p=plan(),sale=p.records[0].payload.input.transactions[0];
 for(const patch of [
  {transactions:[{...sale,processedAt:'2020-01-01T12:11:00Z'}]},
  {transactions:[{...sale,gateway:'Other gateway'}]},
  {transactions:[{...sale,status:'FAILURE'}]},
  {transactions:[{...sale,amountSet:money('104.00')}]},
  {transactions:[]},
  {closedAt:'2020-01-02T12:11:00Z'},
 ]){
  const d=destination({patch});
  assert.equal((await executeAdditional(p,{confirmed:true,query:d.query}))[0].status,'review');
  assert.equal(d.writes,0);
 }
 const afterCreate=destination({exists:false,patch:{transactions:[{...sale,processedAt:null}]}});
 assert.equal((await executeAdditional(p,{confirmed:true,query:afterCreate.query}))[0].status,'review');
 assert.equal(afterCreate.writes,1);
 assert.ok(afterCreate.stored.pending);
});

test('refund reconciliation matches individual entries and requires an exact transaction count',()=>{
 const input=normalizeOrder({...sourceOrder,refunds:[{id:1,total:'-11.00'},{id:2,total:'-19.00'}]},orderTag,'BDT',{terminal:true,refundDetails:[{id:1,amount:'11.00',date_created_gmt:'2020-01-03T12:00:00'},{id:2,amount:'19.00',date_created_gmt:'2020-01-04T12:00:00'}]}).input;
 const [sale,first,second]=input.transactions;
 const actual={transactions:[second,sale,first],transactionsCount:{count:3,precision:'EXACT'}};
 assert.equal(orderTransactionsMatch(input,actual),true);
 assert.equal(orderTransactionsMatch(input,{...actual,transactions:[sale,{...first,amountSet:money('12.00')},{...second,amountSet:money('18.00')}]}),false);
 assert.equal(orderTransactionsMatch(input,{...actual,transactionsCount:{count:3,precision:'AT_LEAST'}}),false);
 assert.equal(orderTransactionsMatch(input,{...actual,transactionsCount:{count:4,precision:'EXACT'}}),false);
});

test('Shopify refund records and linked transactions are checked independently',()=>{
 const input=normalizeOrder({...sourceOrder,payment_method_title:'Manual',refunds:[{id:1,total:'-10.00'}]},orderTag,'BDT',{terminal:true,refundDetails:[{id:1,amount:'10.00',date_created_gmt:'2020-01-03T12:00:00'}]}).input;
 const [sale,refund]=input.transactions;
 const asManual=t=>({...t,gateway:'manual',manualPaymentGateway:true});
 const actual={
  customAttributes:input.customAttributes,
  transactionsCount:{count:2,precision:'EXACT'},
  transactions:[{...asManual(sale),id:'sale'},{...asManual(refund),id:'refund',parentTransaction:{id:'sale'},processedAt:'2026-11-30T16:23:48Z'}],
  refunds:[{processedAt:refund.processedAt,totalRefundedSet:refund.amountSet,transactions:connectionPage([{id:'refund'}])}],
 };
 assert.equal(orderRefundsMatch(input,actual),true);
 assert.equal(orderTransactionsMatch(input,actual,true),false);
 assert.equal(orderTransactionsMatch(input,actual),false);
 const transactions=[actual.transactions[0],{...actual.transactions[1],processedAt:refund.processedAt}];
 assert.equal(orderTransactionsMatch(input,{...actual,transactions},true),true);
 assert.equal(orderTransactionsMatch(input,{...actual,transactions,customAttributes:[]},true),false);
 for(const difference of [
  {refunds:[]},
  {refunds:[{...actual.refunds[0],processedAt:'2020-01-03T12:01:00Z'}]},
  {refunds:[{...actual.refunds[0],transactions:connectionPage([{id:'other'}])}]},
  {refunds:[{...actual.refunds[0],totalRefundedSet:money('11.00')}]},
  {transactions:[actual.transactions[0],{...actual.transactions[1],parentTransaction:{id:'other sale'}}]},
 ])assert.equal(orderRefundsMatch(input,{...actual,...difference}),false);
});

test('an order matched in preview is rechecked on confirmation and is never recreated if it disappears',async()=>{
 const p=plan();
 p.records[0].skip=true;
 for(const d of [destination({patch:{netPaymentSet:money('100.00')}}),destination({exists:false})]){
  const [result]=await executeAdditional(p,{confirmed:true,query:d.query});
  assert.equal(result.status,'review');
  assert.equal(d.writes,0);
  assert.equal(d.stored.pending,null);
 }
});

test('incremental replay checks per-line allocations before considering an existing order verified',async()=>{
 const d=destination(),p=plan();
 assert.equal((await executeAdditional(p,{confirmed:true,query:d.query}))[0].status,'skipped');
 const variant=d.amounts.customAttributes.find(({key})=>key==='WooCommerce variation ID');
 variant.value='0';
 assert.equal((await executeAdditional(p,{confirmed:true,query:d.query}))[0].status,'skipped');
 variant.value='123';
 assert.equal((await executeAdditional(p,{confirmed:true,query:d.query}))[0].status,'review');
 variant.value='0';
 d.amounts.originalTotalSet=money('110.00');d.amounts.discountAllocations.push({allocatedAmountSet:money('10.00')});
 const [result]=await executeAdditional(p,{confirmed:true,query:d.query});
 assert.equal(result.status,'review');assert.match(result.reason,/order amounts/i);assert.equal(d.writes,0);
});

test('order audit detects amounts or source identities swapped between variants with the same SKU',async()=>{
 const lines=[1,2].map(id=>({
  sku:'DUPLICATED',quantity:1,requiresShipping:true,
  variantId:'gid://shopify/ProductVariant/'+id,priceSet:money('100.00'),
  properties:historicalLineProperties({sourceProductId:id,sourceVariationId:0,originalSubtotal:'100.00'}),
  taxLines:[{priceSet:money(String(id))}]
 }));
 const rows=lines.map(({variantId,properties,...line})=>({
  ...line,currentQuantity:line.quantity,variant:{id:variantId},
  customAttributes:properties.map(({name:key,value})=>({key,value})),
  originalTotalSet:line.priceSet,discountAllocations:[]
 }));
 const order={id:'gid://shopify/Order/1',updatedAt:'2026-12-01T00:00:00Z'};
 const audit=async nodes=>{
  const fields={};
  const result=await orderAmountsMatch(order,{currency:'BDT',shippingLines:[]},lines,async()=>({
   order:{...order,discountCodes:[],lineItems:connectionPage(nodes),shippingLines:connectionPage([])}
  }),[],fields);
  return [result,fields.line_amounts_match,fields.line_source_identity_match];
 };
 assert.deepEqual(await audit([rows[1],rows[0]]),[true,'matched','matched']);
 assert.deepEqual(await audit(rows.map((row,i)=>({...row,taxLines:rows[1-i].taxLines}))),[false,'review','matched']);
 assert.deepEqual(await audit(rows.map((row,i)=>({...row,customAttributes:rows[1-i].customAttributes}))),[false,'review','review']);
});

test('a single exactly proportional coupon uses native allocations and ambiguous discounts stop before order creation',async()=>{
 const line=(subtotal,total,total_tax)=>({name:'Product',quantity:1,subtotal,total,total_tax});
 const discounted={...sourceOrder,total:'95.00',discount_total:'10.00',coupon_lines:[{code:'OLD-10',discount:'10.00'}],line_items:[line('40.00','36.00','2.00'),line('60.00','54.00','3.00')]};
 const native=normalizeOrder(discounted,orderTag,'BDT');
 assert.deepEqual(native.input.discountCode,{itemFixedDiscountCode:{code:'OLD-10',amountSet:money('10.00')}});
 assert.deepEqual(native.lineItems.map(r=>r.priceSet.shopMoney.amount),['36.00','54.00']);
 for(const patch of [{line_items:[line('40.00','35.00','2.00'),line('60.00','55.00','3.00')]},{coupon_lines:[]},{coupon_lines:[{code:'OLD-10',discount:'5.00'},{code:'OTHER',discount:'5.00'}]},{...sourceOrder,coupon_lines:[{code:'FREE-SHIPPING',discount:'0.00'}]}]){
  const d=destination({exists:false}),p=plan(),unsupported=normalizeOrder({...discounted,...patch},orderTag,'BDT');
  assert.equal(unsupported.input.discountCode,undefined);
  p.records[0].payload=unsupported;
  assert.deepEqual(await executeAdditional(p,{confirmed:true,query:d.query}),[{position:1,status:'review',reason:'Review order discount allocation.'}]);
  assert.equal(d.writes,0);assert.equal(d.stored.pending,null);
 }
});

test('a proportional coupon preserves exact line totals when the net cannot divide by quantity',async()=>{
 const discounted={...sourceOrder,total:'29.00',total_tax:'0.00',discount_total:'1.00',coupon_lines:[{code:'OLD-1',discount:'1.00'}],line_items:[{...sourceOrder.line_items[0],quantity:3,subtotal:'30.00',total:'29.00',total_tax:'0.00'}]};
 const p=normalizeOrder(discounted,orderTag,'BDT');
 assert.deepEqual(p.input.discountCode,{itemFixedDiscountCode:{code:'OLD-1',amountSet:money('1.00')}});
 assert.deepEqual(p.lineItems[0].priceSet,money('10.00'));
 assert.deepEqual(p.lineNetTotals,[2900]);
 assert.throws(()=>normalizeOrder({...discounted,coupon_lines:[]},orderTag,'BDT'),/represented exactly/);
 const {originalSubtotal,sourceProductId,sourceVariationId,...line}=p.lineItems[0];
 const expected={...line,properties:historicalLineProperties({originalSubtotal,sourceProductId,sourceVariationId})};
 const order={id:'gid://shopify/Order/1',updatedAt:'2026-12-03T00:00:00Z'};
 const audit=async discount=>orderAmountsMatch(order,p.input,[expected],async()=>({order:{
  ...order,discountCodes:p.couponCodes,shippingLines:connectionPage([]),lineItems:connectionPage([{
   title:expected.title,sku:expected.sku,quantity:3,currentQuantity:3,variant:null,
   customAttributes:expected.properties.map(({name:key,value})=>({key,value})),
   originalTotalSet:money('30.00'),discountAllocations:[{allocatedAmountSet:money(discount)}],taxLines:[],
  }]),
 }}),p.couponCodes,{},p.lineNetTotals);
 assert.equal(await audit('1.00'),true);
 assert.equal(await audit('0.99'),false);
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

test('saved order metadata must match before completing a write or skipping an incremental replay',async()=>{
 const p=plan();
 const shipment={provider:'Sample carrier',number:'Fixture-123',date:'2020-01-02'};
 const {input}=p.records[0].payload=normalizeOrder({...sourceOrder,customer_note:'Sample delivery note',billing:{email:'buyer@example.com',phone:'01712345678',country:'BD'},meta_data:[{key:'_wc_shipment_tracking_items',value:[{tracking_provider:shipment.provider,tracking_number:shipment.number,date_shipped:shipment.date}]}]},orderTag,'BDT');
 assert.equal(input.phone,'+8801712345678');
 assert.equal(input.billingAddress,undefined);
 const matched={email:input.email,phone:input.phone,note:input.note,customAttributes:input.customAttributes,shipmentHistory:{jsonValue:[shipment]}};
 const run=current=>executeAdditional(p,{confirmed:true,query:(q,v)=>{
  if(q.startsWith('query HistoryCustomer'))return {customers:connectionPage([])};
  if(q.startsWith('mutation HistoryOrderCreate'))assert.equal(v.order.phone,'+8801712345678');
  return current.query(q,v);
 }});
 for(const patch of [{email:null},{phone:null},{customer:{id:'gid://shopify/Customer/99'}},{note:'Changed note'},{shipmentHistory:null},{customAttributes:[]}]){
  const current=destination({exists:false,patch:{...matched,...patch}});
  assert.equal((await run(current))[0].status,'review');
  assert.ok(current.stored.pending);
  assert.equal(current.writes,1);
 }
 const current=destination({exists:false,patch:matched});
 assert.equal((await run(current))[0].status,'created');
 assert.equal((await run(current))[0].status,'skipped');
 current.actual.phone='+12025550197';
 assert.equal((await run(current))[0].status,'review');
 assert.equal(current.writes,1);
 assert.equal(current.stored.pending,null);
});

test('historical order addresses preserve a single name and detect dropped or changed fields',async()=>{
 const billing={first_name:'Sample Buyer',address_1:'Billing Road',city:'Dhaka',country:'BD',state:'BD-13',phone:'01712345678'};
 const shipping={...billing,address_1:'Shipping Road',address_2:'Unit 2',state:'BD-12',phone:'+12025550199'};
 const metadata={key:'_wc_shipment_tracking_items',value:[{tracking_provider:'Carrier',tracking_number:'TRACK-1',date_shipped:'2020-01-02'}]};
 const p=plan();p.records[0].payload=normalizeOrder({...sourceOrder,billing,shipping,meta_data:[metadata]},orderTag,'BDT');
 const toShopifyAddress=({countryCode,provinceCode,...fields})=>({...fields,countryCodeV2:countryCode,provinceCode:null,province:null});
 const {input}=p.records[0].payload;
 assert.deepEqual(input.shippingAddress,{lastName:'Sample Buyer',address1:'Shipping Road',address2:'Unit 2',city:'Dhaka',countryCode:'BD',provinceCode:'BD-12',phone:'+12025550199'});
 assert.equal(input.phone,'+8801712345678');
 assert.throws(()=>normalizeOrder({...sourceOrder,billing:{...billing,first_name:''}},orderTag,'BDT'),/details differ/);
 const jsonValue={version:1,addresses:{billing:'BD-13',shipping:'BD-12'}};
 for(const fault of ['', 'address removed', 'metafield removed', 'metafield changed', 'metafield type changed']){
  const d=destination({exists:false,patch:{phone:input.phone,billingAddress:toShopifyAddress(input.billingAddress),
   shippingAddress:fault==='address removed'?null:toShopifyAddress(input.shippingAddress),
   shipmentHistory:{jsonValue:JSON.parse(input.metafields[0].value)},
   wooAddressDistricts:fault==='metafield removed'?null:{type:fault==='metafield type changed'?'single_line_text_field':'json',
    jsonValue:fault==='metafield changed'?{...jsonValue,addresses:{...jsonValue.addresses,shipping:'BD-01'}}:jsonValue}}});
  let submission;
  const query=(q,v)=>{
   if(q.startsWith('mutation HistoryOrderCreate'))submission=v.order;
   if(q.startsWith('query ImportedOrderDistricts')){
    assert.match(q,/wooAddressDistricts:metafield\(namespace:"\$app",key:"woo_order_address_districts"\)\{type jsonValue\}/);
    return {order:{id:v.id,updatedAt:d.actual.updatedAt,wooAddressDistricts:d.actual.wooAddressDistricts}};
   }
   return d.query(q,v);
  };
  const run=()=>executeAdditional(p,{confirmed:true,query});
  assert.equal((await run())[0].status,fault?'review':'created');
  assert.deepEqual(submission.metafields,[...input.metafields,{namespace:'$app',key:'woo_order_address_districts',type:'json',value:JSON.stringify(jsonValue)}]);
  const withoutDistrict=({provinceCode,...fields})=>fields;
  assert.deepEqual(submission.billingAddress,withoutDistrict(input.billingAddress));
  assert.deepEqual(submission.shippingAddress,withoutDistrict(input.shippingAddress));
  assert.equal(d.writes,1);assert.equal(Boolean(d.stored.pending),!!fault);
  if(!fault){
   assert.equal((await run())[0].status,'skipped');
   const saved=d.actual.wooAddressDistricts;
   d.actual.wooAddressDistricts=null;
   assert.equal((await run())[0].status,'review');
   d.actual.wooAddressDistricts=saved;
   d.actual.shippingAddress.address2='Wrong unit';
   assert.equal((await run())[0].status,'review');
   assert.equal(d.writes,1);assert.equal(d.stored.pending,null);
  }
 }
});

test('a foreign province resembling a WooCommerce district is never stripped or ignored',async()=>{
 const shipping={last_name:'Buyer',address_1:'Shipping Road',city:'Town',country:'US',state:'BD-13'},p=plan();
 const {input}=p.records[0].payload=normalizeOrder({...sourceOrder,shipping},orderTag,'BDT');
 const d=destination({exists:false,patch:{shippingAddress:{...input.shippingAddress,provinceCode:null}}});
 let submission;
 const query=(q,v)=>{
  if(q.startsWith('mutation HistoryOrderCreate'))submission=v.order;
  return d.query(q,v);
 };
 assert.equal((await executeAdditional(p,{confirmed:true,query}))[0].status,'review');
 assert.equal(submission.shippingAddress.provinceCode,'BD-13');
 assert.equal(submission.metafields,undefined);
 assert.equal(d.writes,1);
 assert.ok(d.stored.pending);
});

test('a phone-only guest can verify Shopify’s generated customer but cannot claim a pre-existing phone match',async()=>{
 const phone='+12025550197',id='gid://shopify/Customer/99';
 const p=plan();p.records[0].payload=normalizeOrder({...sourceOrder,billing:{phone}},orderTag,'BDT');
 for(const alreadyPresent of [false,true]){
  const d=destination({exists:false,patch:{phone,customer:{id}}});
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryCustomer(')){
    assert.equal(v.q,'phone:"'+phone+'"');
    return {customers:connectionPage(alreadyPresent||d.writes?[{id,tags:[],defaultPhoneNumber:{phoneNumber:phone}}]:[])};
   }
   if(q.startsWith('mutation HistoryOrderCreate'))assert.equal(v.order.customer,undefined);
   return d.query(q,v);
  };
  const run=()=>executeAdditional(p,{confirmed:true,query});
  assert.equal((await run())[0].status,alreadyPresent?'review':'created');
  if(!alreadyPresent)assert.equal((await run())[0].status,'skipped');
  assert.equal(d.writes,alreadyPresent?0:1);
  assert.equal(d.stored.pending,null);
 }
});

test('historical orders link a verified customer without replacing their saved addresses',async()=>{
 const customerId='gid://shopify/Customer/7',mail='single-name@example.com',name='Sample Buyer';
 const sourceTag='scwoo-'+(await fingerprint([conn.url,'customers',7])).slice(0,48);
 const shipping={first_name:name,address_1:'Shipping Road',city:'Dhaka',country:'BD',postcode:'1205'};
 const billing={...shipping,address_1:'Billing Road',email:mail,phone:'01712345678'},p=plan();
 const {input}=p.records[0].payload=normalizeOrder({...sourceOrder,customer_id:7,billing,shipping},orderTag,'BDT');
 const registered={id:customerId,tags:[sourceTag],defaultEmailAddress:{emailAddress:mail}};
 for(const mode of ['match','historical address','changed name','email only','incomplete profile','profile source tag conflict','link rejected',
  'new order linked unexpectedly','customer changed during import','customer source tag lost during import']){
  const d=destination({exists:false,patch:{sourceIdentifier:orderTag,billingAddress:input.billingAddress,shippingAddress:input.shippingAddress}});
  let links=0,contacts=0;
  const query=(operation,variables)=>{
   if(operation.startsWith('query MergeCustomer')){
    assert.equal(variables.id,customerId);
    const firstName=mode==='changed name'?'Another Buyer':name;
    const address={...input.shippingAddress,id:'saved-address',firstName,lastName:null,address1:mode==='historical address'?'Current road':'Shipping Road'};
    const tags=mode==='email only'||mode==='customer source tag lost during import'&&links?[]:[sourceTag];
    if(mode==='profile source tag conflict')tags.push('scwoo-'+'f'.repeat(48));
    return {customer:{id:customerId,tags,firstName,lastName:null,
     defaultAddress:{id:mode==='customer changed during import'&&links?'another-address':address.id},
     addressesV2:{...connectionPage([address]),pageInfo:{hasNextPage:mode==='incomplete profile'}}}};
   }
   if(operation.startsWith('query HistoryCustomer'))return {customers:connectionPage([mode==='email only'?{...registered,tags:[]}:registered])};
   if(operation.startsWith('mutation HistoryOrderCreate')){
    assert.equal(variables.order.customer,undefined);
    assert.equal(variables.order.email,undefined);
    assert.equal(variables.order.phone,undefined);
    assert.equal(variables.order.buyerAcceptsMarketing,undefined);
    assert.equal(variables.order.billingAddress.lastName,name);
    assert.equal(variables.order.shippingAddress.lastName,name);
    d.actual.customer=mode==='new order linked unexpectedly'?{id:customerId}:null;
   }
   if(operation.startsWith('mutation LinkImportedOrderCustomer')){
    assert.deepEqual(variables,{id:d.actual.id,customer:customerId});
    links++;
    if(mode==='link rejected')return {orderCustomerSet:{userErrors:[{field:['customerId']}]}};
    d.actual.customer={id:customerId};
    return {orderCustomerSet:{order:{id:d.actual.id,customer:d.actual.customer},userErrors:[]}};
   }
   if(operation.startsWith('mutation RestoreImportedOrderContact')){
    assert.deepEqual(variables.input,{id:d.actual.id,email:mail,phone:input.phone});
    assert.equal(links,1);contacts++;
    Object.assign(d.actual,{email:mail,phone:input.phone});
    return {orderUpdate:{order:{id:d.actual.id},userErrors:[]}};
   }
   return d.query(operation,variables);
  };
  const approved=['match','historical address'].includes(mode);
  const drift=['customer changed during import','customer source tag lost during import'].includes(mode);
  const attempted=approved||drift||['link rejected','new order linked unexpectedly'].includes(mode);
  assert.equal((await executeAdditional(p,{confirmed:true,query}))[0].status,approved?'created':'review');
  assert.equal(d.writes,attempted?1:0);
  assert.equal(Boolean(d.stored.pending),attempted&&!approved);
  assert.equal(links,attempted&&mode!=='new order linked unexpectedly'?1:0);
  assert.equal(contacts,approved||drift?1:0);
  if(approved)assert.deepEqual(await executeAdditional(p,{confirmed:true,query}),[{position:1,status:'skipped'}]);
 }
});

test('known WooCommerce product lines require a native variant and verify the Shopify relationship',async()=>{
 const product='gid://shopify/Product/5',variant='gid://shopify/ProductVariant/6';
 for(const mode of ['unmapped','unprovedSourceVariation','reusedSku','wrongOption','wrongParent','ambiguous','linked','missingLink','wrongShippingFlag']){
  const p=plan(),d=destination({exists:false});
  Object.assign(p.records[0].payload.lineItems[0],{sku:'SAMPLE-SKU',sourceProductId:5,sourceVariationId:6});
  if(mode!=='unmapped')p.mapping.set(JSON.stringify([conn.url,'woo:5']),{id:product,orderVariants:new Map(
   mode==='unprovedSourceVariation'?[]:[[6,{sku:mode==='reusedSku'?'CHANGED-SKU':'SAMPLE-SKU',options:[['Shade','Rose']],virtual:false}]]
  )});
  const item={id:variant,sku:'SAMPLE-SKU',selectedOptions:[{name:'Shade',value:mode==='wrongOption'?'Peach':'Rose'}],inventoryItem:{requiresShipping:true}};
  d.actual.lineItems={pageInfo:{hasNextPage:false},nodes:[{quantity:1,requiresShipping:true,variant:mode==='linked'?{id:variant}:null}]};
  Object.assign(d.amounts,{sku:'SAMPLE-SKU',customAttributes:lineSource('5','6'),variant:mode==='missingLink'?null:{id:variant},requiresShipping:mode!=='wrongShippingFlag'});
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryVariants')){
    assert.equal(v.id,product);
    return {product:{id:product,metafield:{value:JSON.stringify([conn.url,mode==='wrongParent'?'woo:7':'woo:5'])},variants:{nodes:mode==='ambiguous'?[item,{...item,id:'gid://shopify/ProductVariant/7'}]:[item],pageInfo:{hasNextPage:false}}}};
   }
   if(q.startsWith('mutation HistoryOrderCreate')){
    assert.equal(v.order.lineItems[0].variantId,variant);
    assert.equal(v.order.lineItems[0].requiresShipping,true);
   }
   return d.query(q,v);
  };
  const [result]=await executeAdditional(p,{confirmed:true,query});
  assert.equal(result.status,mode==='linked'?'created':'review');
  assert.equal(d.writes,['linked','missingLink','wrongShippingFlag'].includes(mode)?1:0);
  assert.equal(Boolean(d.stored.pending),['missingLink','wrongShippingFlag'].includes(mode));
 }
});

test('the order audit requires exact provenance, variant links and customer identity',async()=>{
 const billing={first_name:'Sample Buyer',address_1:'Private Road',city:'Dhaka',country:'BD',email:'buyer@example.com',phone:'+12025550197'};
 const order={...sourceOrder,customer_note:'Private delivery note',customer_id:71,billing,shipping:{...billing,address_1:'Private Shipping Road'},line_items:[{...sourceOrder.line_items[0],product_id:5,variation_id:6,sku:'SAMPLE-SKU'}],meta_data:[{key:'_wc_shipment_tracking_items',value:[{tracking_provider:'Sample carrier',tracking_number:'Fixture-123',date_shipped:'2020-01-02'}]}]};
 const sourceTag='scwoo-'+(await fingerprint([conn.url,'orders',order.id])).slice(0,48);
 const customerTag='scwoo-'+(await fingerprint([conn.url,'customers',71])).slice(0,48);
 const product='gid://shopify/Product/5',variant='gid://shopify/ProductVariant/6',customer='gid://shopify/Customer/71';
 const billingAddress={lastName:'Sample Buyer',address1:'Private Road',city:'Dhaka',countryCodeV2:'BD',phone:billing.phone};
 const input=normalizeOrder(order,sourceTag,'BDT').input;
 const actual={...destination().actual,tags:[],sourceIdentifier:sourceTag,email:input.email,phone:input.phone,note:input.note,customAttributes:input.customAttributes,shipmentHistory:{jsonValue:JSON.parse(input.metafields[0].value)},customer:{id:customer},billingAddress,shippingAddress:{...billingAddress,address1:'Private Shipping Road'},closed:true,merchantEditable:false,updatedAt:'2026-11-30T12:00:00Z',lineItems:{pageInfo:{hasNextPage:false},nodes:[{variant:{id:variant},quantity:1,requiresShipping:true}]}};
 const detail={...actual.lineItems.nodes[0],currentQuantity:1,sku:'SAMPLE-SKU',customAttributes:lineSource('5','6'),originalTotalSet:money('100.00'),discountAllocations:[],taxLines:[{priceSet:money('5.00')}]};
 const modes=[
  ['same',{},'matched'],
  ['legacy unique SKU',{},'review'],
  ['legacy duplicate SKU',{},'review'],
  ['legacy secondary barcode',{},'review'],
  ['legacy conflicting barcode',{},'review'],
  ['current total changed',{currentTotalPriceSet:money('103.00')},'review'],
  ['current tax changed',{currentTotalTaxSet:money('3.00')},'review'],
  ['presentment currency changed',{presentmentCurrencyCode:'USD'},'review'],
  ['multiple issues',{billingAddress:null,customer:{id:'gid://shopify/Customer/72'},displayFinancialStatus:'PENDING',transactions:[],closedAt:'2020-01-03T12:10:00Z'},'review'],
  ['wrong variant',{lineItems:{...actual.lineItems,nodes:[{...actual.lineItems.nodes[0],variant:{id:'gid://shopify/ProductVariant/7'}}]}},'review'],
  ['missing native variant',{lineItems:{...actual.lineItems,nodes:[{...actual.lineItems.nodes[0],variant:null}]}},'review'],
  ['wrong quantity',{lineItems:{...actual.lineItems,nodes:[{...actual.lineItems.nodes[0],quantity:2}]}},'review'],
  ['missing billing',{billingAddress:null},'review'],
  ['wrong billing address',{billingAddress:{...billingAddress,address2:'Other unit'}},'review'],
  ['missing shipping',{shippingAddress:null},'review'],
  ['wrong shipping address',{shippingAddress:billingAddress},'review'],
  ['missing buyer email',{email:' '},'review'],
  ['wrong buyer email',{email:'different@example.com'},'review'],
  ['missing buyer phone',{phone:null},'review'],
  ['wrong buyer phone',{phone:'+12025550199'},'review'],
  ['wrong order note',{note:'Changed note'},'review'],
  ['ambiguous source attributes',{customAttributes:[...input.customAttributes,input.customAttributes[0]]},'review'],
  ['wrong tracking',{shipmentHistory:{jsonValue:[{provider:'Sample carrier',number:'Changed-123',date:'2020-01-02'}]}},'review'],
  ['wrong allocation',{},'review'],
  ['wrong shipping',{},'review'],
  ['wrong tax',{},'review'],
  ['wrong discount code',{},'review'],
  ['wrong stored WooCommerce variation',{},'review'],
  ['duplicate stored WooCommerce variation',{},'review'],
  ['removed destination line',{},'review'],
  ['stale details',{},'review'],
  ['wrong customer',{customer:{id:'gid://shopify/Customer/72'}},'review'],
  ['customer exact email without source tag',{},'review'],
  ['conflicting customer source',{},'review'],
  ['unproved variant',{},'review'],
  ['unproved variant and wrong tax',{},'review'],
  ['first failing line',{},'review'],
  ['wrong variation from WooCommerce',{},'review'],
  ['duplicate source options',{},'review'],
  ['duplicate source options without SKU',{},'review'],
  ['distinct source options',{},'matched'],
  ['wildcard source options',{},'review'],
  ['inconsistent source options',{},'review'],
  ['wrong variant options',{},'review'],
  ['wrong catalog shipping flag',{},'review'],
  ['unproved customer',{},'review'],
  ['changed provenance',{sourceIdentifier:null},'review'],
 ];
 for(const [mode,patch,expected] of modes){
  const legacy=mode.startsWith('legacy');
  const sourceBarcode=mode.endsWith('barcode')?'036000291452':'';
  const catalogVariant={id:variant,sku:'SAMPLE-SKU',selectedOptions:[{name:'Shade',value:mode==='wrong variant options'?'Peach':'Rose'},{name:'Finish',value:'Matte'}],inventoryItem:{requiresShipping:mode!=='wrong catalog shipping flag'}};
  const catalogProduct={id:product,handle:'sample',title:'Sample',metafield:legacy?null:{value:JSON.stringify([conn.url,'woo:5'])}};
  const example=order.line_items[0];
  const orderRow=mode==='first failing line'?{...order,line_items:[
   {...example,total:'40.00',subtotal:'40.00',total_tax:'2.00'},
   {...example,variation_id:9,total:'30.00',subtotal:'30.00',total_tax:'1.50'},
   {...example,variation_id:10,total:'30.00',subtotal:'30.00',total_tax:'1.50'},
  ]}:order;
  let variationReads=0,skuReads=0;
  const fetcher=async url=>{
   const path=new URL(url);
   let rows=[orderRow];
   if(path.pathname.endsWith('/products/5/variations')){
    assert.equal(path.searchParams.get('include'),null);
    assert.equal(path.searchParams.get('_fields'),'id,sku,attributes,virtual,global_unique_id');
    const finish={name:'Finish',option:'Matte'};
    rows=[{id:mode==='wrong variation from WooCommerce'?7:6,sku:'SAMPLE-SKU',attributes:[{name:'Shade',option:'Rose'},finish],virtual:false,global_unique_id:sourceBarcode}];
    if(['duplicate source options','duplicate source options without SKU','distinct source options','wildcard source options','inconsistent source options'].includes(mode)){
     const option=mode==='distinct source options'?'Peach':mode==='wildcard source options'?'':'Rose';
     rows.push({id:8,sku:mode.endsWith('without SKU')?'':'OTHER-SKU',attributes:[finish,{name:mode==='inconsistent source options'?'Color':'Shade',option}],virtual:false});
    }
    variationReads++;
   }else if(legacy&&path.pathname.endsWith('/products'))rows=[{id:5,name:'Sample',slug:'sample',type:'variable',virtual:false}];
   else assert.match(url,/\/orders\?/);
   return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
  };
  const query=async(q,v)=>{
   const index=shopifyOrderIndexFixture(q,v,shop,[{...actual,sourceIdentifier:sourceTag}]);
   if(index)return index;
   if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'read_orders'},{handle:'read_all_orders'}]}};
   if(q.startsWith('query Destination'))return {shop};
   if(q.startsWith('query ProductHandles'))return {products:connectionPage([catalogProduct])};
   if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
   if(q.startsWith('query OrderDuplicateIdentity')){
    assert.ok(v.q.includes('source_identifier:"'+sourceTag+'"'));
    return {orders:{nodes:[{id:actual.id,tags:[],sourceIdentifier:sourceTag}],pageInfo:{hasNextPage:false}}};
   }
   if(q.startsWith('query ImportedOrderMoney'))return {order:{...actual,...patch}};
   if(q.startsWith('query ImportedOrderDistricts'))return {order:{id:actual.id,updatedAt:actual.updatedAt,wooAddressDistricts:null}};
   if(q.startsWith('query OrderLineAudit')){
    const line=structuredClone({...detail,...patch.lineItems?.nodes[0]}),shipping=[];
    if(mode==='wrong allocation'){line.originalTotalSet=money('110.00');line.discountAllocations.push({allocatedAmountSet:money('10.00')});}
    if(mode==='wrong shipping'){line.originalTotalSet=money('95.00');shipping.push({title:'Shipping',isRemoved:false,originalPriceSet:money('5.00'),taxLines:[],discountAllocations:[]});}
    if(mode.includes('wrong tax')||mode==='multiple issues')line.taxLines[0].priceSet=money('0.00');
    if(mode==='wrong stored WooCommerce variation')line.customAttributes=lineSource('5','7');
    if(mode==='duplicate stored WooCommerce variation')line.customAttributes.push(line.customAttributes[1]);
    if(mode==='removed destination line')line.currentQuantity=0;
    return {order:{id:actual.id,updatedAt:mode==='stale details'?'2026-11-30T13:00:00Z':actual.updatedAt,discountCodes:mode==='wrong discount code'?['OTHER']:[],lineItems:{nodes:[line],pageInfo:{hasNextPage:false}},shippingLines:{nodes:shipping,pageInfo:{hasNextPage:false}}}};
   }
   if(q.startsWith('query HistoryVariants'))return {product:{...catalogProduct,variants:connectionPage(mode.startsWith('unproved variant')?[]:[catalogVariant])}};
   if(q.startsWith('query StoreCloneVariantBarcodes')){
    assert.deepEqual(v.ids,[variant]);
    const codes=['0987654321098'];
    if(mode==='legacy secondary barcode')codes.push(sourceBarcode);
    return {nodes:[{id:variant,barcodes:connectionPage(codes.map(value=>({value})))}]};
   }
   if(q.startsWith('query StoreCloneLinkSkus')){
    skuReads++;assert.equal(v.q,'sku:"SAMPLE-SKU"');
    const other={id:'gid://shopify/ProductVariant/99',sku:catalogVariant.sku};
    return {productVariants:connectionPage(mode==='legacy duplicate SKU'?[catalogVariant,other]:[catalogVariant])};
   }
   if(q.startsWith('query HistoryCustomer')){
    const tags=mode==='customer exact email without source tag'?[]:mode==='conflicting customer source'?['scwoo-'+'f'.repeat(48)]:[customerTag];
    return {customers:connectionPage(mode==='unproved customer'?[]:[{id:customer,defaultEmailAddress:{emailAddress:billing.email},tags}])};
   }
   assert.fail('Order audit must only perform expected reads: '+q);
  };
  const {records:[record]}=await scanAdditional(conn,{entity:'orders_audit',authorized:true},query,fetcher);
  assert.equal(variationReads,1);
  assert.equal(skuReads,legacy?1:0);
  assert.equal(record.payload?.match,expected,mode);
  assert.equal(record.payload.destination_order_id,actual.id);
  assert.equal(record.payload.destination_order_closed,true);
  assert.equal(record.payload.destination_merchant_editable,false);
  const unmapped=['unproved variant','unproved variant and wrong tax','first failing line','wrong variation from WooCommerce','duplicate source options','duplicate source options without SKU','wildcard source options','inconsistent source options','wrong variant options','wrong catalog shipping flag','legacy duplicate SKU','legacy conflicting barcode'].includes(mode);
  const amountDifference=['wrong quantity','wrong allocation','wrong shipping','wrong tax','unproved variant and wrong tax','first failing line','removed destination line','multiple issues'].includes(mode);
  const sourceLineDifference=['wrong stored WooCommerce variation','duplicate stored WooCommerce variation','wrong quantity','first failing line'].includes(mode);
  const lineDifference=amountDifference||sourceLineDifference||['wrong variant','missing native variant','wrong discount code','stale details'].includes(mode);
  const staleIdentity=mode==='changed provenance';
  const customerMismatch=['wrong customer','conflicting customer source','unproved customer','multiple issues'].includes(mode);
  const summaryDifference=['multiple issues','current total changed','current tax changed','presentment currency changed'].includes(mode);
  assert.equal(record.payload.order_summary_match,staleIdentity?'':summaryDifference?'review':'matched',mode);
  assert.equal(record.payload.destination_current_total,mode==='current total changed'?'103.00':'105.00',mode);
  assert.equal(record.payload.destination_current_tax,mode==='current tax changed'?'3.00':'5.00',mode);
  assert.equal(record.payload.payment_ledger_match,staleIdentity?'':mode==='multiple issues'?'review':'matched',mode);
  assert.equal(record.payload.closed_at_match,staleIdentity?'':mode==='multiple issues'?'review':'matched',mode);
  assert.equal(record.payload.catalog_mapping_match,staleIdentity?'':unmapped?'review':'matched',mode);
  assert.equal(record.payload.catalog_source_link_match,staleIdentity||unmapped?'':legacy?'missing':'matched',mode);
  const diagnostic={
   'unproved variant':'shopify_variant_missing',
   'unproved variant and wrong tax':'shopify_variant_missing',
   'first failing line':'source_variant_unverified',
   'wrong variation from WooCommerce':'source_variant_unverified',
   'duplicate source options':'source_variant_unverified',
   'duplicate source options without SKU':'source_variant_unverified',
   'wildcard source options':'source_variant_unverified',
   'inconsistent source options':'source_variant_unverified',
   'wrong variant options':'variant_options_conflict',
   'wrong catalog shipping flag':'shipping_requirement_conflict',
   'legacy duplicate SKU':'legacy_sku_unverified',
   'legacy conflicting barcode':'legacy_barcode_conflict',
  }[mode];
  const lineDiagnostic=diagnostic&&diagnostic!=='legacy_sku_unverified';
  assert.equal(record.payload.catalog_mapping_issue||'',diagnostic||'',mode);
  assert.equal(record.payload.catalog_source_product_id||'',lineDiagnostic?5:'',mode);
  assert.equal(record.payload.catalog_source_variation_id||'',lineDiagnostic?(mode==='first failing line'?9:6):'',mode);
  assert.equal(record.payload.line_items_match,staleIdentity||unmapped?'':lineDifference?'review':'matched',mode);
  const detailsUnavailable=staleIdentity||mode==='stale details';
  assert.equal(record.payload.line_amounts_match,detailsUnavailable?'':amountDifference?'review':'matched',mode);
  assert.equal(record.payload.line_source_identity_match,detailsUnavailable?'':sourceLineDifference?'review':'matched',mode);
  assert.equal(record.payload.shipping_lines_match,detailsUnavailable?'':mode==='wrong shipping'?'review':'matched',mode);
  assert.equal(record.payload.discount_codes_match,detailsUnavailable?'':mode==='wrong discount code'?'review':'matched',mode);
  assert.equal(record.payload.customer_link_match,staleIdentity?'':customerMismatch?'review':'matched',mode);
  assert.equal(record.payload.customer_source_link_match,staleIdentity?'':customerMismatch?'review':mode==='customer exact email without source tag'?'missing':'matched',mode);
  assert.equal(record.payload.billing_address_match,['missing billing','multiple issues'].includes(mode)?'missing':mode==='wrong billing address'?'review':'matched');
  assert.equal(record.payload.shipping_address_match,mode==='missing shipping'?'missing':mode==='wrong shipping address'?'review':'matched');
  assert.equal(record.payload.buyer_email_match,mode==='missing buyer email'?'missing':mode==='wrong buyer email'?'review':'matched');
  assert.equal(record.payload.buyer_phone_match,mode==='missing buyer phone'?'missing':mode==='wrong buyer phone'?'review':'matched');
  assert.equal(record.payload.order_note_match,mode==='wrong order note'?'review':'matched');
  assert.equal(record.payload.source_attributes_match,mode==='ambiguous source attributes'?'review':'matched');
  assert.equal(record.payload.shipment_tracking_match,mode==='wrong tracking'?'review':'matched');
  assert.doesNotMatch(JSON.stringify(record.payload),/buyer@example\.com|different@example\.com|12025550197|Private delivery note|Changed note|Changed-123|Sample Buyer|Private (?:Shipping )?Road|gid:\/\/shopify\/Customer|gid:\/\/shopify\/ProductVariant/);
 }
});

test('order audit recognizes Shopify trimming a Bangladesh checkout mobile trunk zero', ()=>{
 const input={phone:'+88001712345678',billingAddress:{countryCode:'BD'},customAttributes:[]};
 assert.equal(orderMetadataChecks(input,{phone:'+8801712345678'}).buyer_phone_match,'matched');
 assert.equal(orderMetadataChecks(input,{phone:input.phone}).buyer_phone_match,'matched');
 assert.equal(orderMetadataChecks(input,{phone:'+8801712345679'}).buyer_phone_match,'review');
 assert.equal(orderMetadataChecks({...input,billingAddress:{countryCode:'US'}},{phone:'+8801712345678'}).buyer_phone_match,'review');
 assert.equal(orderMetadataChecks({...input,phone:'+88001212345678'},{phone:'+8801212345678'}).buyer_phone_match,'review');
 assert.equal(orderMetadataChecks(input,{phone:''}).buyer_phone_match,'missing');
});

function historicalVariantPreviewFixture(){
 const product='gid://shopify/Product/5',variant='gid://shopify/ProductVariant/6';
 const marker={value:JSON.stringify([conn.url,'woo:5'])};
 const sourceLine={...sourceOrder.line_items[0],product_id:5,variation_id:6,sku:'SAMPLE-SKU'};
 const order={...sourceOrder,line_items:[sourceLine]};
 const sourceVariant={id:6,sku:sourceLine.sku,attributes:[{name:'Shade',option:'Rose'}],virtual:false};
 let collision=false,nativeVariantId=variant;
 const fetcher=async url=>{
  const path=new URL(url).pathname;
  assert.match(path,/\/(orders|products\/5\/variations)$/);
  const rows=path.endsWith('/orders')?[order]:collision?[sourceVariant,{...sourceVariant,id:7}]:[sourceVariant];
  return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
 };
 const destinationFixture=destination({exists:false});
 const mutations=[],resourceWrites=[],variantReads=[];
 const query=async(q,v)=>{
  if(q.startsWith('query Destination'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:connectionPage([{id:product,handle:'sample',metafield:marker}])};
  if(q.startsWith('query CollectionHandles'))return {collections:connectionPage([])};
  if(q.startsWith('query HistoryVariants')){
   assert.equal(v.id,product);
   variantReads.push(nativeVariantId);
   return {product:{id:product,metafield:marker,variants:connectionPage([{id:nativeVariantId,sku:sourceLine.sku,selectedOptions:[{name:'Shade',value:'Rose'}],inventoryItem:{requiresShipping:true}}])}};
  }
  if(q.startsWith('mutation ')){
   const name=q.match(/^mutation (\w+)/)[1];
   mutations.push(name);
   if(name!=='WriteAppField')resourceWrites.push({name,variantId:v.order?.lineItems[0]?.variantId});
  }
  if(q.startsWith('mutation HistoryOrderCreate')){
   const {sourceIdentifier,tags}=v.order,item=v.order.lineItems[0];
   Object.assign(destinationFixture.actual,{sourceIdentifier,tags,lineItems:connectionPage([{quantity:item.quantity,variant:{id:item.variantId}}])});
   Object.assign(destinationFixture.amounts,{sku:item.sku,requiresShipping:item.requiresShipping,variant:{id:item.variantId},customAttributes:lineSource('5','6')});
  }
  return destinationFixture.query(q,v);
 };
 const options={entity:'orders',authorized:true,crossCheck:true};
 return {variant,variantReads,mutations,resourceWrites,addSourceSibling:()=>{collision=true;},replaceNativeVariant:id=>{nativeVariantId=id;},
  preview:()=>scanAdditional(conn,options,query,fetcher),
  execute:preview=>executeAdditional(preview,{confirmed:true,sourceConnection:conn,query,fetcher})};
}

test('a sibling variation added after preview invalidates the order import before any mutation',async()=>{
 const m=historicalVariantPreviewFixture(),preview=await m.preview();
 assert.equal(preview.records[0].issue,undefined);
 m.addSourceSibling();
 await assert.rejects(m.execute(preview),/Source page changed/);
 assert.ok((await m.preview()).records[0].issue);
 assert.deepEqual(m.mutations,[]);
});

test('a replacement Shopify variant after preview holds a historical order without writing',async()=>{
 const stable=historicalVariantPreviewFixture(),unchanged=await stable.preview();
 assert.equal(unchanged.records[0].issue,undefined);
 assert.deepEqual(stable.resourceWrites,[]);
 assert.equal((await stable.execute(unchanged))[0].status,'created');
 assert.equal((await stable.execute(unchanged))[0].status,'skipped');
 assert.deepEqual(stable.resourceWrites,[{name:'HistoryOrderCreate',variantId:stable.variant}]);

 const m=historicalVariantPreviewFixture(),preview=await m.preview();
 assert.equal(preview.records[0].issue,undefined);
 assert.equal(preview.records[0].skip,undefined);
 assert.deepEqual(m.variantReads,[m.variant]);
 assert.deepEqual(m.resourceWrites,[]);
 const replacement='gid://shopify/ProductVariant/7';
 m.replaceNativeVariant(replacement);
 const [result]=await m.execute(preview);
 assert.ok(m.variantReads.includes(replacement));
 assert.deepEqual(m.resourceWrites,[]);
 assert.equal(result.status,'review');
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
  if(q.startsWith('mutation HistoryOrderCreate')&&d.writes){
   Object.assign(d.actual,{id:'gid://shopify/Order/2',tags:v.order.tags,sourceIdentifier:v.order.sourceIdentifier,customAttributes:v.order.customAttributes});
  }
  return d.query(q,v);
 };
 const first=await executeAdditional(plan(),{query,confirmed:true});
 assert.equal(first[0].status,'created');
 assert.equal(d.stored.orderAt,Date.now());
 const next=plan();next.records[0].token='d'.repeat(64);
 next.records[0].sourceId=6;
 next.records[0].payload=normalizeOrder({...sourceOrder,id:6},'scwoo-'+'b'.repeat(48),'BDT');
 const second=executeAdditional(next,{query,confirmed:true});
 await new Promise(resolve=>setImmediate(resolve));
 t.mock.timers.tick(12_499);
 assert.equal(d.writes,1);
 t.mock.timers.tick(1);
 assert.equal((await second)[0].status,'created');
 assert.equal(d.writes,2);
 assert.equal(d.stored.orderAt,Date.now());
});

test('missing completion dates and invalid historical dates cannot silently change order history',()=>{
 for(const patch of [
  {status:'processing',date_paid_gmt:'not-a-date'},
  {date_paid_gmt:'2020-02-31T12:00:00'},
  {date_paid_gmt:'2019-12-31T12:00:00'},
  {date_completed_gmt:null},
  {date_completed_gmt:'not-a-date'},
  {date_completed_gmt:'2019-12-31T12:00:00'},
  {date_created_gmt:'2099-01-01T00:00:00',date_paid_gmt:null,date_completed_gmt:null,status:'pending'},
  {date_paid_gmt:'2099-01-01T00:00:00'},
 ])assert.throws(()=>normalizeOrder({...sourceOrder,...patch},'tag','BDT'),/dates/);
 assert.equal(payload().expectedReceived,10500);
 assert.equal(normalizeOrder({...sourceOrder,date_created_gmt:'2020-01-01T18:00:00+06:00'},'tag','BDT').input.processedAt,'2020-01-01T12:00:00.000Z');
 assert.equal(normalizeOrder({...sourceOrder,status:'pending',date_paid_gmt:null,date_completed_gmt:null},'tag','BDT').expectedReceived,0);
});

test('orders without addresses retain direct customer association and preserve marketing consent',async()=>{
 const email='customer@example.com',id='gid://shopify/Customer/1';
 const p=plan();p.records[0].payload=normalizeOrder({...sourceOrder,billing:{email}},orderTag,'BDT');
 assert.equal(Object.hasOwn(p.records[0].payload.input,'buyerAcceptsMarketing'),false);
 const d=destination({exists:false,patch:{customer:{id},email}});
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryCustomer'))return {customers:connectionPage([{id,tags:[],defaultEmailAddress:{emailAddress:email}}])};
  if(q.startsWith('mutation HistoryOrderCreate')){assert.deepEqual(v.order.customer,{toAssociate:{id}});assert.equal(Object.hasOwn(v.order,'buyerAcceptsMarketing'),false)}
  return d.query(q,v);
 };
 assert.equal((await executeAdditional(p,{query,confirmed:true}))[0].status,'created');
 assert.equal(d.writes,1);
});

test('registered orders require exact customer source proof before creation and replay',async t=>{
 const email='registered@example.com',id='gid://shopify/Customer/7';
 const row={...sourceOrder,customer_id:7,billing:{email}},p=plan();
 const tag='scwoo-'+(await fingerprint([conn.url,'customers',7])).slice(0,48);
 p.records[0].payload=normalizeOrder(row,orderTag,'BDT');
 for(const verified of [false,true]){
  for(const exists of [false,true])await t.test(`${verified?'source-tagged':'email-only'} owner on ${exists?'replay':'creation'}`,async()=>{
   const customer={id,tags:verified?[tag]:[],defaultEmailAddress:{emailAddress:email}};
   const d=destination({exists,patch:{customer:{id},email}});
   const query=(q,v)=>q.startsWith('query HistoryCustomer')?{customers:connectionPage([customer])}:d.query(q,v);
   const [preflight]=await preflightMissingHistoricalOrders({rows:[row],origin:conn.url,shop,query,stop:()=>false});
   const [result]=await executeAdditional(p,{query,confirmed:true});
   assert.deepEqual([preflight.customer_link_preflight,result.status,d.writes],verified?
    ['passed',exists?'skipped':'created',exists?0:1]:['review','review',0]);
   assert.equal(d.stored.pending,null);
  });
 }
});

test('customer replay verifies exact source fields and preserves changed, conflicting or missing profiles',async()=>{
 const tag='scwoo-'+'a'.repeat(48),mail='fixture@example.com',id='gid://shopify/Customer/1';
 const payload=normalizeCustomer({email:mail,first_name:'Same',last_name:'Person',billing:{address_1:'Old Road',country:'BD',phone:'01712345678'}},tag);
 for(const mode of ['matched','email','name','phone','address','incomplete addresses','conflict','conflicting source','remembered missing']){
  const d=destination(),p={entity:'customers',shop,origin:conn.url,records:[{token:'a'.repeat(64),position:1,payload}]};
  const matched=shopifyCustomerFixture(id,{...payload.input,addresses:payload.addresses}),profile=structuredClone(matched);
  if(mode==='email')profile.defaultEmailAddress.emailAddress='changed@example.com';
  if(mode==='name')profile.lastName='Other';
  if(mode==='phone')profile.defaultPhoneNumber.phoneNumber='+8801700000000';
  if(mode==='address')profile.addressesV2.nodes[0].address1='Other Road';
  if(mode==='conflicting source')profile.tags.push('scwoo-'+'f'.repeat(48));
  if(mode==='incomplete addresses')profile.addressesV2.pageInfo.hasNextPage=true;
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryCustomer')){
    assert.ok(v.q.includes('email:'));assert.ok(v.q.includes('tag:'));
    const nodes=mode==='remembered missing'?[]:[matched,...(mode==='conflict'?[{...matched,id:'gid://shopify/Customer/2'}]:[])];
    return {customers:connectionPage(nodes)};
   }
   if(q.startsWith('query MergeCustomer'))return {customer:profile};
   return d.query(q,v);
  };
  await executeAdditional(p,{query:differentQuery(matched,d.query),confirmed:true});
  const [result]=await executeAdditional(p,{query,confirmed:true});
  assert.equal(result.status,mode==='matched'?'skipped':'review',mode);
  assert.equal(d.writes,0);assert.equal(d.stored.pending,null);
  assert.doesNotMatch(JSON.stringify(d.stored),/fixture@example\.com|Old Road/);
 }
 function differentQuery(profile,base){return async(q,v)=>{
  if(q.startsWith('query HistoryCustomer'))return {customers:connectionPage([profile])};
  if(q.startsWith('query MergeCustomer'))return {customer:profile};
  return base(q,v);
 };}
});

test('refund history rejects duplicate source IDs and future recorded payments',()=>{
 const o={...sourceOrder,status:'refunded',refunds:[{id:1,total:'-52.50'},{id:1,total:'-52.50'}]};
 assert.throws(()=>normalizeOrder(o,'tag','BDT',{terminal:true,refundDetails:[{id:1,amount:'52.50',date_created_gmt:'2020-01-03T00:00:00'},{id:2,amount:'52.50',date_created_gmt:'2020-01-03T00:00:00'}]}),/ambiguous/);
 assert.throws(()=>normalizeOrder({...o,refunds:[{id:1,total:'-105.00'}]},'tag','BDT',{terminal:true,refundDetails:[{id:1,amount:'105.00',date_created_gmt:'2099-01-03T00:00:00'}]}),/date/);
});

test('order reconciliation checks refunds and cancellations without opting into terminal orders import',async()=>{
 const refundDetails=[
  {id:61,amount:'11.00',date_created_gmt:'2020-01-03T12:00:00'},
  {id:62,amount:'19.00',date_created_gmt:'2020-01-04T12:00:00'}
 ];
 const fixtures=[
  {order:{...sourceOrder,refunds:refundDetails.map(({id,amount})=>({id,total:'-'+amount}))},
   refunds:refundDetails,destinationFields:{displayFinancialStatus:'PARTIALLY_REFUNDED',totalRefundedSet:money('30.00'),netPaymentSet:money('75.00')}},
  {order:{...sourceOrder,id:6,status:'cancelled',date_paid_gmt:null,date_completed_gmt:null},
   refunds:[],destinationFields:{cancelledAt:'2020-01-03T12:00:00Z',displayFinancialStatus:'VOIDED',displayFulfillmentStatus:'UNFULFILLED',
    currentTotalPriceSet:money('0.00'),currentTotalTaxSet:money('0.00'),totalReceivedSet:money('0.00'),netPaymentSet:money('0.00')}}
 ];
 for(const {order,refunds,destinationFields} of fixtures){
  const tag='scwoo-'+(await fingerprint([conn.url,'orders',order.id])).slice(0,48);
  const {input}=normalizeOrder(order,tag,'BDT',{terminal:true,refundDetails:refunds});
  const transactions=(input.transactions||[]).map((t,i)=>({...t,id:'tx-'+i,...(i?{parentTransaction:{id:'tx-0'}}:{})}));
  const refundRecords=transactions.filter(t=>t.kind==='REFUND').map(t=>({processedAt:t.processedAt,totalRefundedSet:t.amountSet,transactions:connectionPage([{id:t.id}])}));
  const d=destination({patch:{tags:[tag],closedAt:input.closedAt,transactions,refunds:refundRecords,customAttributes:input.customAttributes,...destinationFields}});
  if(destinationFields.cancelledAt)d.amounts.currentQuantity=0;
  const query=(q,v)=>{
   if(q.startsWith('query Destination'))return {shop};
   if(q.startsWith('query ProductHandles'))return {products:connectionPage([])};
   if(q.startsWith('query CollectionHandles'))return {collections:connectionPage([])};
   assert.match(q,/^query /);
   return d.query(q,v);
  };
  let refundReads=0;
  const fetcher=async url=>{
   const path=new URL(url).pathname;
   const refundPath=path.endsWith('/orders/'+order.id+'/refunds');
   assert.ok(refundPath||path.endsWith('/orders'));
   if(refundPath)refundReads++;
   const rows=refundPath?refunds:[order];
   return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
  };
  const scan=entity=>scanAdditional(conn,{entity,authorized:true},query,fetcher);
  assert.ok((await scan('orders')).records[0].issue);
  assert.equal(refundReads,0);
  const audit=await scan('orders_audit'),{payload}=audit.records[0];
  assert.equal(payload.match,'matched');
  assert.equal(payload.order_summary_match,'matched');
  assert.equal(payload.payment_ledger_match,'matched');
  assert.equal(payload.refund_record_match,refunds.length?'matched':'');
  assert.equal(refundReads,refunds.length?1:0);
  await assert.rejects(executeAdditional(audit,{confirmed:true,query}),/confirm/i);
  if(refunds.length){
   const missing=destination({exists:false});
   const newOrder=plan();newOrder.records[0].payload=normalizeOrder(order,tag,'BDT',{terminal:true,refundDetails:refunds});
   assert.equal((await executeAdditional(newOrder,{confirmed:true,query:missing.query}))[0].status,'review');
   assert.equal(missing.writes,0);
   assert.equal(missing.stored.pending,null);
   const [refundRecord]=refundRecords;
   d.actual.refunds=[{...refundRecord,processedAt:'2026-12-01T18:20:20Z'},refundRecords[1]];
   const {payload:wrongRefundDate}=(await scan('orders_audit')).records[0];
   assert.equal(wrongRefundDate.payment_ledger_match,'matched');
   assert.equal(wrongRefundDate.refund_record_match,'review');
   assert.equal(wrongRefundDate.match,'review');
   d.actual.refunds=refundRecords;
   const [sale,first,second]=d.actual.transactions;
   d.actual.transactions=[sale,{...first,amountSet:money('12.00')},{...second,amountSet:money('18.00')}];
   const {payload:changed}=(await scan('orders_audit')).records[0];
   assert.equal(changed.order_summary_match,'matched');
   assert.equal(changed.payment_ledger_match,'review');
   assert.equal(changed.match,'review');
  }else{
   d.amounts.quantity=2;
   const {payload:changed}=(await scan('orders_audit')).records[0];
   assert.equal(changed.line_items_match,'review');
   assert.equal(changed.match,'review');
  }
  assert.equal(d.writes,0);
 }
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
   if(q.startsWith('query LifecycleOrder')){
    assert.match(q,/\bprocessedAt currencyCode presentmentCurrencyCode displayFinancialStatus\b/);
    return {order:d.actual};
   }
   if(q.startsWith('mutation RecordImportedPayment')){
    writes++;assert.equal(v.date,'2020-01-01T12:10:00.000Z');assert.equal(Object.hasOwn(v,'amount'),false);
    assert.doesNotMatch(q,/paymentMethodName/);
    Object.assign(d.actual,{displayFinancialStatus:'PAID',totalReceivedSet:money('105.00'),netPaymentSet:money('105.00'),totalOutstandingSet:money('0.00'),transactions:[{kind:'SALE',status:'SUCCESS',processedAt:v.date,gateway:'manual',manualPaymentGateway:true,amountSet:money('105.00')}]});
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
