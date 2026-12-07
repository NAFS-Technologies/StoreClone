import assert from 'node:assert/strict';
import test from 'node:test';
import {applyHistoricalOrders, parseHistoricalOrderIds, previewHistoricalOrders} from '../shopify-hosted/extensions/additional-data-action/src/historical-order-pilot.js';
import {normalizeOrder} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {addressKey} from '../shopify-hosted/extensions/app-home/src/customer-districts.js';
import {customerSourceTag} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {fingerprint,sha256,utf8} from '../shopify-hosted/extensions/app-home/src/values.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {shopifyOrderIndexFixture} from './helpers/shopify-order-index-fixture.mjs';

const conn=connection('https://pilot.example.com/shop','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={id:'gid://shopify/Shop/1',myshopifyDomain:'pilot-qa.myshopify.com',currencyCode:'BDT'};
const appId='gid://shopify/AppInstallation/1';
const productId='gid://shopify/Product/8';
const email='recipient-private@example.com';
const time='2020-01-02T12:00:00';
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const bag=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
const sourceOrder=id=>({id,number:String(id),customer_id:0,currency:'BDT',status:'completed',date_created_gmt:'2020-01-01T12:00:00',
 date_modified_gmt:time,date_paid_gmt:'2020-01-01T12:01:00',date_completed_gmt:'2020-01-01T12:02:00',
 total:'10.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',billing:{},shipping:{},
 line_items:[{id:50+id,name:'Fixture item',sku:'PILOT',quantity:1,total:'10.00',subtotal:'10.00',total_tax:'0.00',product_id:8,variation_id:0}],
 shipping_lines:[],fee_lines:[],refunds:[]});

function fixture({confirm=()=>{},sourceReply,afterClaim=()=>{},afterCreate=()=>{},atFinalScope=()=>{},badReadback=false,missingMarker=false,exactGuestOwners,registeredOwners,customerSearch,guestRestore,source=conn}={}) {
 const orders=[41,42,43].map(sourceOrder), destination=[], fields=new Map(), calls=[], reads=[], creates=[];
 const product={id:8,name:'Fixture item',slug:'fixture',sku:'PILOT',type:'simple',virtual:false};
 const variation={id:87,sku:'PILOT',attributes:[{name:'Shade',option:'Sample'}],virtual:false};
 let installationId=appId, destinationShop=shop, variantId='gid://shopify/ProductVariant/8', customer=null;
 const query=async(document,vars)=>{
  const op=/^(query|mutation) (\w+)/.exec(document)?.[2];
  calls.push(op);
  if(op==='HistoryPermissions'&&JSON.parse(fields.get('history_pending_v1')?.value??'null')?.pending) atFinalScope();
  const install={id:installationId,accessScopes:['write_customers','write_orders','read_all_orders'].map(handle=>({handle}))};
  if(op==='ReadAppField')return {currentAppInstallation:{...install,metafield:fields.get(vars.key)??null}};
  if(op==='ExactHistoricalOrderSubmitFence')return {shop:destinationShop,ordersCount:{count:destination.length,precision:'EXACT'},
   currentAppInstallation:{...install,metafield:fields.get('history_pending_v1')??null}};
  if(op==='HistoryPermissions')return {shop:destinationShop,currentAppInstallation:install};
  const index=shopifyOrderIndexFixture(document,vars,destinationShop,destination);
  if(index)return index;
  if(op==='ProductHandles')return {products:page([{id:productId,handle:product.slug,metafield:{value:JSON.stringify([conn.url,'woo:8'])}}])};
  if(op==='OrderDuplicateIdentity')return {orders:page(destination.filter(row=>vars.q.includes(row.sourceIdentifier)))};
  if(op==='OrderDuplicateLegacy')return {orders:page([])};
  if(op==='HistoryCustomer')return {customers:page(customerSearch??(Array.isArray(customer)?customer:customer?[customer]:[]))};
  if(op==='ExactHistoricalRegisteredContacts')return registeredOwners(vars,customer);
  if(op==='ExactHistoricalGuestContacts'){
   if(exactGuestOwners)return exactGuestOwners;
   const holders=Array.isArray(customer)?customer:customer?[customer]:[];
   const email=holders.find(row=>row.defaultEmailAddress?.emailAddress?.trim().toLowerCase()===vars.email);
   const phone=holders.find(row=>row.defaultPhoneNumber?.phoneNumber===vars.phone);
   return {emailOwner:email?{id:email.id}:null,phoneOwner:phone?{id:phone.id}:null};
  }
  if(op==='MergeCustomer')return {customer:structuredClone(customer)};
  if(op==='HistoryVariants')return {product:{id:productId,hasOnlyDefaultVariant:product.type==='simple',metafield:{value:JSON.stringify([conn.url,'woo:8'])},
   variants:page([{id:variantId,sku:product.sku,inventoryItem:{requiresShipping:true},
    ...(product.type==='variable'?{selectedOptions:[{name:'Shade',value:'Sample'}]}:{})}])}};
  if(op==='WriteAppField'){
   const [field]=vars.fields;
   assert.equal(field.key,'history_pending_v1');
   assert.equal(field.ownerId,installationId);
   assert.equal(field.compareDigest,fields.get(field.key)?.compareDigest??null);
   assert.doesNotMatch(field.value,/recipient-private|ck_|cs_|WooCommerce order number/);
   const compareDigest='rev-'+calls.length;
   fields.set(field.key,{value:field.value,compareDigest});
   if(JSON.parse(field.value).pending)afterClaim();
   return {metafieldsSet:{metafields:[{compareDigest}],userErrors:[]}};
  }
  if(op==='HistoryOrderCreate'){
   creates.push(vars);
   const order=vars.order,id='gid://shopify/Order/'+(100+creates.length);
   const lines=order.lineItems.map(line=>({variant:{id:line.variantId},requiresShipping:line.requiresShipping,quantity:line.quantity,
    currentQuantity:line.quantity,sku:line.sku,originalTotalSet:bag('10.00'),discountAllocations:[],taxLines:[],
    customAttributes:line.properties.map(({name,value})=>({key:name,value}))}));
   destination.push({id,updatedAt:'2021-01-01T12:01:00Z',tags:order.tags,sourceIdentifier:missingMarker?null:order.sourceIdentifier,
    processedAt:order.processedAt,closedAt:order.closedAt,cancelledAt:null,currencyCode:'BDT',presentmentCurrencyCode:'BDT',
    displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',totalPriceSet:bag(badReadback?'11.00':'10.00'),
    totalReceivedSet:bag('10.00'),netPaymentSet:bag('10.00'),totalRefundedSet:bag('0.00'),currentTotalPriceSet:bag('10.00'),totalTaxSet:bag('0.00'),
    currentTotalTaxSet:bag('0.00'),transactions:order.transactions,transactionsCount:{count:1,precision:'EXACT'},
    customAttributes:order.customAttributes,customer:null,email:order.email,phone:order.phone,
    billingAddress:order.billingAddress,shippingAddress:order.shippingAddress,
    lineItems:page(lines),shippingLines:page([]),discountCodes:[]});
   afterCreate(destination.at(-1));
   return {orderCreate:{order:{id,sourceIdentifier:order.sourceIdentifier,customer:null},userErrors:[]}};
  }
  if(op==='LinkImportedOrderCustomer'){
   const order=destination.find(row=>row.id===vars.id);
   assert.equal(vars.customer,customer.id);
   order.customer={id:customer.id};
   order.email=customer.defaultEmailAddress.emailAddress.trim().toLowerCase();
   order.phone=customer.defaultPhoneNumber?.phoneNumber?.replace(/[ ().-]/g,'')??null;
   return {orderCustomerSet:{order,userErrors:[]}};
  }
  if(op==='RestoreImportedOrderContact'){
   const order=destination.find(row=>row.id===vars.input.id);
   assert.deepEqual(Object.keys(vars.input),['id','email','phone']);
   if(order.tags.includes('storeclone-guest-detached'))assert.equal(order.customer,null);
   Object.assign(order,{email:vars.input.email,phone:vars.input.phone});
   guestRestore?.(order);
   return {orderUpdate:{order:{id:order.id},userErrors:[]}};
  }
  if(op==='ImportedOrderMoney'||op==='OrderLineAudit')return {order:destination.find(row=>row.id===vars.id)};
  assert.fail('Unexpected operation '+op);
 };
 const fetcher=async(url,init)=>{
  const target=new URL(url),params=target.searchParams;
  reads.push([target.pathname,params.get('include')]);
  assert.equal(target.origin,new URL(source.apiUrl??source.url).origin);
  assert.equal(init.method,'GET');
  assert.equal(init.redirect,'error');
  assert.equal(init.credentials,'omit');
  assert.equal(init.cache,'no-store');
  assert.equal(new Headers(init.headers).get('authorization'),'Basic '+btoa(conn.key+':'+conn.secret));
  if(target.pathname==='/shop/wp-json/wc/v3/products')return Response.json([product],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  if(target.pathname==='/shop/wp-json/wc/v3/products/8/variations')return Response.json([variation],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  assert.equal(target.pathname,'/shop/wp-json/wc/v3/orders');
  assert.equal(params.get('page'),'1');
  assert.equal(params.get('orderby'),'id');
  assert.equal(params.get('order'),'asc');
  assert.equal(params.get('per_page'),'100');
  const ids=params.get('include').split(',').map(Number), rows=orders.filter(row=>ids.includes(row.id));
  return sourceReply?.(rows,orders)??Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
 };
 const options={query,fetcher};
 return {orders,product,calls,reads,creates,fields,destination,
  preview:ids=>previewHistoricalOrders(source,ids,options),
  apply:(preview,ids,settings={},currentSource=source)=>{confirm();return applyHistoricalOrders(preview,currentSource,{...options,confirmed:true,orderIds:ids,...settings});},
  set install(id){installationId=id;},set shop(value){destinationShop=value;},set variant(id){variantId=id;},set customer(value){customer=value;}};
}

test('strictly parses and bounds an exact historical order selection',()=>{
 assert.deepEqual(parseHistoricalOrderIds('42,41\n43'),[41,42,43]);
 for(const invalid of ['', '01', '0', '2.5', '#41', '41 41', '1 2 3 4 5 6', '9007199254740992']){
  assert.throws(()=>parseHistoricalOrderIds(invalid),/1 to 5 distinct/);
 }
});

test('exact orders keep canonical markers and require a fresh preview after a transport change',async()=>{
 const run=fixture({source:{...conn,apiUrl:'https://legacy.pilot.example.com/shop'}});
 const preview=await run.preview([41]);
 assert.equal(preview.origin,conn.url);
 assert.equal(preview.rows[0].status,'ready');
 const count=run.calls.length, reads=run.reads.length;
 await assert.rejects(run.apply(preview,[41],{},conn),/current exact order preview/);
 assert.equal(run.calls.length,count);
 assert.equal(run.reads.length,reads);
 assert.equal((await run.apply(preview,[41])).counts.created,1);
 const marker='scwoo-'+(await fingerprint([conn.url,'orders',41])).slice(0,48);
 assert.equal(run.creates[0].order.sourceIdentifier,marker);
 assert.ok(run.creates[0].order.tags.includes(marker));
});

test('exact preview writes nothing, confirmation creates only a selected order and native replay agrees',async()=>{
 const run=fixture();
 run.orders[2].fee_lines=[{id:8,total:'1.00'}];
 const preview=await run.preview([43,42,41]);
 assert.deepEqual(preview.rows.map(row=>[row.sourceId,row.status]),[[41,'ready'],[42,'ready'],[43,'held']]);
 assert.deepEqual(preview.rows[0].sourceStatus,{paid:true,fulfilled:true});
 assert.equal(preview.rows[2].sourceStatus,undefined);
 assert.deepEqual(preview.counts,{ready:2,alreadyPresent:0,held:1});
 assert.equal(run.fields.size,0);
 assert.equal(run.creates.length,0);
 assert.doesNotMatch(JSON.stringify(preview),/Installation|ck_|cs_|payload|Fixture item/);
 await assert.rejects(run.apply(structuredClone(preview),[42]),/current exact order preview/);
 await assert.rejects(run.apply(preview,[42,42]),/distinct/);
 await assert.rejects(run.apply(preview,[43]),/ready orders/);
 const result=await run.apply(preview,[42]);
 assert.deepEqual(result.results,[{sourceId:42,status:'created',id:'gid://shopify/Order/101'}]);
 assert.deepEqual(result.counts,{created:1,alreadyPresent:0,held:0,notAttempted:0});
 assert.equal(run.creates[0].order.customAttributes.find(a=>a.key==='WooCommerce order number').value,'42');
 assert.deepEqual(run.creates[0].options,{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false});
 assert.deepEqual([...run.fields.keys()],['history_pending_v1']);
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending,null);
 assert.ok(run.calls.includes('ImportedOrderMoney')&&run.calls.includes('OrderLineAudit'));
 assert.ok(run.reads.filter(([path])=>path.endsWith('/orders')).every(([,ids])=>ids==='41,42,43'));
 await assert.rejects(run.apply(preview,[41]),/current exact order preview/);
 assert.deepEqual((await run.preview([42])).rows,[{sourceId:42,status:'already_present'}]);
 assert.equal(run.creates.length,1);
});

test('exact historical confirmation shares two native census passes across the claim',async()=>{
 const run=fixture(),preview=await run.preview([41,42]);
 const marker=op=>op==='StoreCloneOrderMarkerPage';
 assert.equal(run.calls.filter(marker).length,2);
 const start=run.calls.length;
 const result=await run.apply(preview,[41,42]);
 const calls=run.calls.slice(start),claim=calls.indexOf('WriteAppField');
 assert.equal(calls.slice(0,claim).filter(marker).length,1);
 assert.equal(calls.slice(claim).filter(marker).length,1);
 assert.equal(calls.filter(op=>op==='ExactHistoricalOrderSubmitFence').length,2);
 assert.deepEqual(result.counts,{created:2,alreadyPresent:0,held:0,notAttempted:0});
 assert.equal(run.destination.filter(row=>row.customer===null).length,2);
 assert.equal((await run.preview([41])).rows[0].status,'already_present');
 assert.equal(run.creates.length,2);
});

test('exact historical confirmation holds a same-count marker added while the claim starts',async()=>{
 const tag='scwoo-'+(await fingerprint([conn.url,'orders',41])).slice(0,48);
 const native={id:'gid://shopify/Order/9',name:'#9',tags:[],sourceIdentifier:null,updatedAt:time};
 const run=fixture({afterClaim:()=>{native.tags=[tag];}});
 run.destination.push(native);
 const preview=await run.preview([41]);
 const start=run.calls.length;
 const result=await run.apply(preview,[41]);
 assert.deepEqual(result.counts,{created:0,alreadyPresent:0,held:1,notAttempted:0});
 assert.equal(run.calls.slice(start).filter(op=>op==='StoreCloneOrderMarkerPage').length,2);
 assert.equal(run.creates.length,0);
});

test('exact historical confirmation fences a late concurrent create or manual claim removal',async t=>{
 for(const event of ['order count increased','claim cleared'])await t.test(event,async()=>{
  let run;
  run=fixture({atFinalScope:()=>{
   if(event==='claim cleared')run.fields.delete('history_pending_v1');
   else run.destination.push({id:'gid://shopify/Order/9',name:'#9',tags:[],sourceIdentifier:null,updatedAt:time});
  }});
  const preview=await run.preview([41]);
  await assert.rejects(run.apply(preview,[41]),/could not be verified/);
  assert.equal(run.creates.length,0);
 });
});

test('the shared census retains the under-claim WooCommerce fingerprint recheck',async()=>{
 let run;
 run=fixture({afterClaim:()=>{run.orders[0].customer_note='Changed after the first confirmation pass';}});
 await assert.rejects(run.apply(await run.preview([41]),[41]),/could not be verified/);
 assert.equal(run.creates.length,0);
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending,null);
});

test('exact preview shows only ordered source quantities, subtotals and planned variant IDs',async()=>{
 const run=fixture(),order=run.orders[0];
 Object.assign(run.product,{type:'variable'});
 order.billing.email=email;
 order.total='16.00';
 order.line_items=[
  {...order.line_items[0],variation_id:87},
  {id:99,name:'Custom fixture title',quantity:2,subtotal:'6.00',total:'6.00',total_tax:'0.00',product_id:0,variation_id:0},
 ];
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.deepEqual(preview.rows[0].lineEvidence,[
  {sourceProductId:8,sourceVariationId:87,shopifyVariantId:'gid://shopify/ProductVariant/8',quantity:1,originalSubtotal:'10.00',currency:'BDT'},
  {sourceProductId:null,sourceVariationId:null,shopifyVariantId:null,quantity:2,originalSubtotal:'6.00',currency:'BDT'},
 ]);
 assert.equal(run.fields.size,0);
 assert.equal(run.creates.length,0);
 assert.doesNotMatch(JSON.stringify(preview),/recipient-private|Installation|ck_|cs_|payload|Fixture item|Custom fixture title|PILOT|orderCustomerProof/);
});

test('exact preview gives contact presence and district format without contact values',async()=>{
 const run=fixture();
 const address={last_name:'Private Fixture',address_1:'Private Road',city:'Private Town',country:'BD'};
 run.orders[0].billing={...address,email,phone:'+12025550199',state:'BD-13'};
 run.orders[0].shipping={...address,phone:'+12025550198',state:'District fixture label'};
 run.orders[1].shipping={...address,state:''};
 run.orders[2].shipping={...address,country:'US',state:'TX'};
 const preview=await run.preview([41,42,43]);
 assert.deepEqual(preview.rows.map(row=>row.sourceContact),[
  {email:true,phone:true,billing:{phone:true,bangladeshDistrict:'code'},shipping:{phone:true,bangladeshDistrict:'other'}},
  {email:false,phone:false,billing:null,shipping:{phone:false,bangladeshDistrict:'absent'}},
  {email:false,phone:false,billing:null,shipping:{phone:false,bangladeshDistrict:null}},
 ]);
 assert.doesNotMatch(JSON.stringify(preview),/recipient-private|Private Fixture|Private Road|Private Town|1202555019[89]|BD-13|District fixture label|TX/);
 assert.equal(run.fields.size,0);
 assert.equal(run.creates.length,0);
});

test('a malformed Shopify variant ID cannot enter the exact order preview',async()=>{
 const run=fixture();
 run.variant=email;
 await assert.rejects(run.preview([41]),error=>/could not be verified/.test(error.message)&&!error.message.includes(email));
 assert.equal(run.fields.size,0);
});

test('editing preview line evidence cannot change the order submitted for confirmation',async()=>{
 const run=fixture(),preview=await run.preview([41]);
 Object.assign(preview.rows[0].lineEvidence[0],{shopifyVariantId:'gid://shopify/ProductVariant/999',quantity:5,originalSubtotal:'42.00'});
 const result=await run.apply(preview,[41]);
 assert.equal(result.results[0].status,'created');
 const [line]=run.creates[0].order.lineItems;
 assert.equal(line.variantId,'gid://shopify/ProductVariant/8');
 assert.equal(line.quantity,1);
 assert.deepEqual(line.priceSet,bag('10.00'));
});

test('rejects partial, ignored, replaced, unordered or malformed exact WooCommerce responses',async t=>{
 const reply=(rows,total='2',status=200)=>Response.json(rows,{status,headers:{'X-WP-Total':total,'X-WP-TotalPages':'1'}});
 for(const [label,sourceReply] of [
  ['partial rows',rows=>reply(rows.slice(0,1),'1')],
  ['include ignored',(_rows,all)=>reply(all,'3')],
  ['same-size replacement',rows=>reply([rows[0],sourceOrder(43)])],
  ['out of order',rows=>reply([...rows].reverse())],
  ['invalid revision',rows=>reply([rows[0],{...rows[1],date_modified_gmt:'2020-02-31T12:00:00'}])],
  ['partial HTTP',rows=>reply(rows,'2',206)],
 ])await t.test(label,async()=>{
  const run=fixture({sourceReply});
  await assert.rejects(run.preview([41,42]),/could not be verified/);
  assert.equal(run.fields.size,0);
 });
});

test('preflight holds changed source content, dependency, variant, shop or installation before the first claim',async t=>{
 for(const [label,alter] of [
  ['source body without changing the revision',run=>{run.orders[0].customer_note='changed while review was open';}],
  ['exact source dependency',run=>{run.product.name='changed product';}],
  ['Shopify variant',run=>{run.variant='gid://shopify/ProductVariant/9';}],
  ['Shopify store',run=>{run.shop={...shop,myshopifyDomain:'other.myshopify.com'};}],
  ['Shopify installation',run=>{run.install='gid://shopify/AppInstallation/2';}],
 ])await t.test(label,async()=>{
  const run=fixture(), approved=await run.preview([41]);
  alter(run);
  await assert.rejects(run.apply(approved,[41]),/could not be verified/);
  assert.equal(run.fields.size,0);
  assert.equal(run.creates.length,0);
 });
});

test('late customer association drift holds under the native claim and the preview discloses the guest contact possibility',async()=>{
 let run;
 run=fixture({afterClaim:()=>{run.customer={id:'gid://shopify/Customer/2',tags:[],defaultEmailAddress:{emailAddress:email}};}});
 run.orders[0].billing={email};
 const approved=await run.preview([41]);
 assert.match(approved.guestContactCaveat,/may create a customer profile/);
 assert.doesNotMatch(JSON.stringify(approved),/recipient-private|Customer\/2/);
 assert.deepEqual((await run.apply(approved,[41])).results.map(row=>[row.sourceId,row.status]),[[41,'held']]);
 assert.equal(run.creates.length,0);
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending,null);
});

test('exact orders hold contact data that cannot be preserved',async t=>{
 const address={last_name:'Fixture',address_1:'Sample Road',country:'US'};
 const truncatedPhone='+12025550197'.padEnd(255,' ')+'invalid';
 const cases=[
  ['invalid billing email',{billing:{email:'not an email'}}],
  ['invalid billing phone',{billing:{phone:'01812BAD',country:'BD'}}],
  ['numeric billing phone',{billing:{phone:12025550197}}],
  ['invalid shipping phone',{shipping:{...address,phone:'invalid'}}],
  ['partial billing address',{billing:{city:'Austin',country:'US',phone:'+12025550197'}}],
  ['partial shipping address',{shipping:{last_name:'Fixture',country:'US',postcode:'78701'}}],
  ['shipping phone without a postal address',{shipping:{phone:'+12025550197'}}],
  ['numeric shipping postcode',{shipping:{...address,postcode:78701}}],
  ['lossy Bangladesh billing postcode',{billing:{...address,country:'BD',postcode:'8123, 1205'}}],
  ['lossy Bangladesh shipping postcode',{shipping:{...address,country:'BD',postcode:'8123, 1205'}}],
  ['numeric shipping recipient',{shipping:{...address,first_name:12}}],
  ['truncated billing email',{billing:{email:'a@'+'x'.repeat(249)+'.org.example'}}],
  ['truncated billing phone',{billing:{phone:truncatedPhone}}],
  ['truncated shipping phone',{shipping:{...address,phone:truncatedPhone}}],
  ['truncated address line',{shipping:{...address,address_1:'x'.repeat(256)}}],
  ['truncated postal code',{shipping:{...address,postcode:'1'.repeat(31)}}],
 ];
 for(const [label,sourceFields] of cases)await t.test(label,async()=>{
  const run=fixture();
  Object.assign(run.orders[0],sourceFields);
  assert.equal((await run.preview([41])).rows[0].status,'held');
  assert.equal(run.fields.size,0);
  assert.equal(run.creates.length,0);
 });
});

test('full contact checks preserve address names and earlier financial and date errors',()=>{
 const row={...sourceOrder(41),shipping:{first_name:'Fixture',address_1:'Sample Road',country:'US'}};
 const flags={completeContact:true};
 const {input}=normalizeOrder(row,'test-owner','BDT',flags);
 assert.deepEqual(input.shippingAddress,{lastName:'Fixture',address1:'Sample Road',countryCode:'US'});
 const contactLoss={...row,shipping:{...row.shipping,postcode:78701}};
 assert.throws(()=>normalizeOrder({...contactLoss,total:'11.00'},'test-owner','BDT',flags),/totals do not reconcile/);
 assert.throws(()=>normalizeOrder({...contactLoss,date_paid_gmt:'not a date'},'test-owner','BDT',flags),/dates are invalid/);
});

test('empty postal placeholders replay cleanly and a later contact loss holds the existing order',async()=>{
 const run=fixture();
 Object.assign(run.orders[0],{
  billing:{phone:' ',email:'',country:'US',last_name:'Fixture'},
  shipping:{first_name:'Fixture',country:'US',address_1:' ',postcode:''},
 });
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal(preview.guestContactCaveat,undefined);
 assert.equal((await run.apply(preview,[41])).results[0].status,'created');
 assert.equal((await run.preview([41])).rows[0].status,'already_present');
 run.orders[0].billing.phone='invalid';
 assert.equal((await run.preview([41])).rows[0].status,'held');
 assert.equal(run.creates.length,1);
});

test('a historical guest order with only a valid billing phone remains ready and replays',async()=>{
 const run=fixture();
 run.orders[0].billing={phone:'01712345678',country:'BD'};
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.deepEqual(preview.rows[0].sourceStatus,{paid:true,fulfilled:true});
 assert.match(preview.guestContactCaveat,/may create a customer profile/);
 const result=await run.apply(preview,[41]);
 assert.equal(result.results[0].status,'created');
 assert.equal(run.creates[0].order.phone,'+8801712345678');
 assert.equal(run.creates[0].order.billingAddress,undefined);
 assert.equal((await run.preview([41])).rows[0].status,'already_present');
 assert.equal(run.creates.length,1);
});

test('exact order preview and confirmation hold a registered customer without its source tag',async()=>{
 const customer={id:'gid://shopify/Customer/7',tags:[],defaultEmailAddress:{emailAddress:email}};
 const run=fixture({afterClaim:()=>{customer.tags=[];}});
 Object.assign(run.orders[0],{customer_id:7,billing:{email}});
 run.customer=customer;
 assert.equal((await run.preview([41])).rows[0].status,'held');
 assert.equal(run.fields.size,0);
 customer.tags=[await customerSourceTag(conn.url,7)];
 const approved=await run.preview([41]);
 assert.equal(approved.rows[0].status,'ready');
 assert.equal((await run.apply(approved,[41])).results[0].status,'held');
 assert.equal(run.creates.length,0);
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending,null);
});

test('exact orders require an explicit guest or registered WooCommerce customer ID',async t=>{
 for(const [label,customerId] of [['missing',undefined],['null',null],['string','7'],['negative',-1]]){
  await t.test(label,async()=>{
   const run=fixture();
   if(customerId===undefined)delete run.orders[0].customer_id;
   else run.orders[0].customer_id=customerId;
   const preview=await run.preview([41,42]);
   assert.deepEqual(preview.rows.map(row=>row.status),['held','ready']);
   await assert.rejects(run.apply(preview,[41]),/Choose ready orders/);
   assert.equal(run.fields.size,0);
   assert.equal(run.creates.length,0);
  });
 }
});

test('late installation or shop drift stops the order create after the history claim',async t=>{
 for(const field of ['shop','install'])await t.test(field,async()=>{
  let run;
  run=fixture({atFinalScope:()=>{
   if(field==='shop')run.shop={...shop,myshopifyDomain:'other.myshopify.com'};
   else run.install='gid://shopify/AppInstallation/2';
  }});
  const approved=await run.preview([41]);
  await assert.rejects(run.apply(approved,[41]),/could not be verified/);
  assert.equal(run.creates.length,0);
 });
});

test('private GraphQL errors during approval or confirmation stay out of the user response',async()=>{
 const run=fixture(), approved=await run.preview([41]);
 const query=()=>{throw Error('Shopify error containing '+email+' and an untrusted address');};
 const safe=error=>/could not be verified/.test(error.message)&&!error.message.includes(email);
 await assert.rejects(previewHistoricalOrders(conn,[41],{query}),safe);
 await assert.rejects(run.apply(approved,[41],{query}),safe);
 assert.equal(run.fields.size,0);
});

test('uncertain native order readback keeps the ordinary pending claim and stops later selected orders',async t=>{
 for(const check of ['badReadback','missingMarker'])await t.test(check,async()=>{
  const run=fixture({[check]:true});
  const confirmed=await run.apply(await run.preview([41,42]),[41,42]);
  assert.deepEqual(confirmed.results.map(row=>[row.sourceId,row.status]),[[41,'held'],[42,'not_attempted']]);
  assert.equal(run.creates.length,1);
  assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending.entity,'orders');
  assert.ok(confirmed.results.every(row=>!row.id));
 });
});

test('matched registered buyer contacts preserve distinct historical recipient names and phones',async()=>{
 const run=fixture(),source=run.orders[0];
 const tag=await customerSourceTag(conn.url,19);
 const buyer={id:'gid://shopify/Customer/19',firstName:'Account Mononym',lastName:'',tags:[tag],
  defaultEmailAddress:{emailAddress:email.toUpperCase(),marketingState:'NOT_SUBSCRIBED'},
  defaultPhoneNumber:{phoneNumber:'+880 (1812) 345678',marketingState:'NOT_SUBSCRIBED'},
  defaultAddress:{id:'gid://shopify/MailingAddress/19'},
  addressesV2:page([{id:'gid://shopify/MailingAddress/19',address1:'Account Road',countryCodeV2:'BD'}])};
 Object.assign(source,{customer_id:19,
  billing:{first_name:'Billing Recipient',address_1:'Billing Road',country:'BD',email,phone:'01812345678'},
  shipping:{first_name:'Shipping Recipient',address_1:'Shipping Road',country:'BD',phone:'01712345678'}});
 run.customer=buyer;
 const snapshot=structuredClone(buyer),approved=await run.preview([41]);
 assert.equal(approved.rows[0].status,'ready');
 assert.equal((await run.apply(approved,[41])).results[0].status,'created');
 const [submission]=run.creates;
 assert.equal(submission.order.customer,undefined);
 assert.equal(submission.order.email,undefined);
 assert.equal(submission.order.phone,undefined);
 assert.equal(run.calls.filter(op=>op==='LinkImportedOrderCustomer').length,1);
 const [created]=run.destination;
 assert.equal(created.customer.id,buyer.id);
 assert.equal(created.email,email);
 assert.equal(created.phone,'+8801812345678');
 assert.deepEqual(created.billingAddress,{lastName:'Billing Recipient',address1:'Billing Road',countryCode:'BD',phone:'+8801812345678'});
 assert.deepEqual(created.shippingAddress,{lastName:'Shipping Recipient',address1:'Shipping Road',countryCode:'BD',phone:'+8801712345678'});
 assert.deepEqual(buyer,snapshot);
 assert.equal((await run.preview([41])).rows[0].status,'already_present');
 assert.equal(run.creates.length,1);
});

async function registeredSavedPhone({override=()=>{},afterClaim=()=>{},afterCreate=()=>{}}={}){
 const id='gid://shopify/Customer/19', tag=await customerSourceTag(conn.url,19);
 const billing={id:'gid://shopify/MailingAddress/19?model_name=CustomerAddress',address1:'Saved billing',countryCodeV2:'BD',phone:'+8801812345678'};
 const shipping={id:'gid://shopify/MailingAddress/20?model_name=CustomerAddress',address1:'Saved shipping',countryCodeV2:'BD',phone:'+8801712345678'};
 const buyer={id,tags:[tag],firstName:'Account',lastName:'Owner',defaultAddress:{id:billing.id},
  defaultEmailAddress:{emailAddress:email.toUpperCase()},defaultPhoneNumber:null,addressesV2:page([billing,shipping]),
  sourceId:{type:'id',value:'19'},savedPhoneRoles:{type:'json',jsonValue:{version:1,addresses:await Promise.all(
   [['billing',billing],['shipping',shipping]].map(async([role,address])=>[role,await sha256(utf8(addressKey(address)))]))}}};
 const other={id:'gid://shopify/Customer/20',tags:[],defaultPhoneNumber:null};
 const searchResults=[buyer,other];
 const run=fixture({customerSearch:searchResults,afterClaim:()=>afterClaim(buyer),afterCreate:order=>afterCreate(buyer,order),registeredOwners(vars){
  assert.equal(vars.sourceId,'19');
  const result={sourceOwner:structuredClone(buyer),emailOwner:{id},tagOwners:page([{id}]),billingOwner:null,shippingOwner:null};
  override(result,buyer);
  return result;
 }});
 run.customer=buyer;
 Object.assign(run.orders[0],{customer_id:19,
  billing:{first_name:'Billing Recipient',address_1:'Order billing',country:'BD',email,phone:'01812345678'},
  shipping:{first_name:'Shipping Recipient',address_1:'Order shipping',country:'BD',phone:'01712345678'}});
 return {run,buyer,billing,shipping,searchResults};
}

test('an exact registered archive order uses proven saved phone roles when the phone search matches multiple profiles',async()=>{
 const {run,buyer,billing,shipping}=await registeredSavedPhone();
 const protectedProfile=structuredClone(buyer),preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal(run.creates.length,0);
 assert.equal((await run.apply(preview,[41])).results[0].status,'created');
 const [submission]=run.creates, [order]=run.destination;
 assert.equal(submission.order.customer,undefined);
 assert.equal(submission.order.email,undefined);
 assert.equal(submission.order.phone,undefined);
 assert.deepEqual(submission.options,{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false});
 assert.equal(order.customer.id,buyer.id);
 assert.equal(order.email,email);
 assert.equal(order.phone,billing.phone);
 assert.equal(order.shippingAddress.phone,shipping.phone);
 assert.deepEqual(buyer,protectedProfile);
 assert.equal((await run.preview([41])).rows[0].status,'already_present');
 assert.equal(run.creates.length,1);
});

test('an exact registered archive order requires matching unique roots and current saved phone roles',async t=>{
 for(const [reason,override] of [
  ['another root billing phone owner',r=>{r.billingOwner={id:'gid://shopify/Customer/20'};}],
  ['another root shipping phone owner',r=>{r.shippingOwner={id:'gid://shopify/Customer/20'};}],
  ['a different email owner',r=>{r.emailOwner={id:'gid://shopify/Customer/20'};}],
  ['a duplicate source tag',r=>{r.tagOwners.nodes.push({id:'gid://shopify/Customer/20'});}],
  ['a missing role',r=>{r.sourceOwner.savedPhoneRoles.jsonValue.addresses.pop();}],
  ['a stale role hash',r=>{r.sourceOwner.addressesV2.nodes[0].address1='Changed billing';}],
 ])await t.test(reason,async()=>{
  const {run}=await registeredSavedPhone({override});
  assert.equal((await run.preview([41])).rows[0].status,'held');
  assert.ok(run.calls.includes('ExactHistoricalRegisteredContacts'));
  assert.equal(run.creates.length,0);
 });
});

test('a saved historical buyer role changed under the claim blocks creation',async()=>{
 const {run}=await registeredSavedPhone({afterClaim:buyer=>{buyer.savedPhoneRoles.jsonValue.addresses.pop();}});
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal((await run.apply(preview,[41])).results[0].status,'held');
 assert.equal(run.creates.length,0);
});

test('a saved-role historical order with only a billing address and no city holds before creation',async()=>{
 const {run}=await registeredSavedPhone();
 run.orders[0].shipping={};
 assert.equal((await run.preview([41])).rows[0].status,'held');
 assert.ok(run.calls.includes('ExactHistoricalRegisteredContacts'));
 assert.equal(run.creates.length,0);
 assert.equal(run.fields.size,0);
});

test('a saved-role historical order with a billing city preserves its lone address',async()=>{
 const {run,buyer}=await registeredSavedPhone();
 run.orders[0].shipping={};
 run.orders[0].billing.city='Dhaka';
 const before=structuredClone(buyer),preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal((await run.apply(preview,[41])).results[0].status,'created');
 assert.equal(run.destination[0].billingAddress.city,'Dhaka');
 assert.equal(run.destination[0].shippingAddress,undefined);
 assert.deepEqual(buyer,before);
 assert.equal((await run.preview([41])).rows[0].status,'already_present');
 assert.equal(run.creates.length,1);
});

test('a dropped detached billing address blocks association and contact restoration',async()=>{
 const {run}=await registeredSavedPhone({afterCreate:(_buyer,order)=>{order.billingAddress=null;}});
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal((await run.apply(preview,[41])).results[0].status,'held');
 assert.equal(run.creates.length,1);
 assert.equal(run.destination[0].customer,null);
 assert.equal(run.calls.includes('LinkImportedOrderCustomer'),false);
 assert.equal(run.calls.includes('RestoreImportedOrderContact'),false);
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending.entity,'orders');
});

test('a saved buyer role lost during detached creation blocks order association and contact restoration',async()=>{
 const {run}=await registeredSavedPhone({afterCreate:buyer=>{buyer.savedPhoneRoles.jsonValue.addresses.pop();}});
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal((await run.apply(preview,[41])).results[0].status,'held');
 assert.equal(run.creates.length,1);
 assert.equal(run.destination[0].customer,null);
 assert.equal(run.calls.includes('LinkImportedOrderCustomer'),false);
 assert.equal(run.calls.includes('RestoreImportedOrderContact'),false);
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending.entity,'orders');
});

test('exact replay holds when a saved buyer role is lost even if the broad customer search becomes unique',async()=>{
 const {run,buyer,searchResults}=await registeredSavedPhone();
 const preview=await run.preview([41]);
 assert.equal((await run.apply(preview,[41])).results[0].status,'created');
 searchResults.pop();
 buyer.savedPhoneRoles.jsonValue.addresses.pop();
 assert.equal((await run.preview([41])).rows[0].status,'held');
 assert.equal(run.creates.length,1);
});

const guestPhone='+8801812345678';
const guestHolder=()=>({id:'gid://shopify/Customer/19',firstName:'Existing',lastName:'Account',tags:[],
 defaultEmailAddress:{emailAddress:email},defaultPhoneNumber:{phoneNumber:guestPhone},addressesV2:page([])});
const guestAddress={first_name:'Historic',last_name:'Recipient',address_1:'Historical Road',country:'BD',email,phone:'01812345678'};

test('exact guest orders restore contact only on the detached order and keep the unique holder unchanged',async t=>{
 for(const mode of ['email and phone','email only','phone only'])await t.test(mode,async()=>{
  const run=fixture(),holder=guestHolder();
  if(mode==='email only')holder.defaultPhoneNumber=null;
  if(mode==='phone only')holder.defaultEmailAddress=null;
  run.customer=holder;
  const unchanged=structuredClone(holder);
  run.orders[0].billing={...guestAddress};
  const preview=await run.preview([41]);
  assert.equal(preview.rows[0].status,'ready');
  assert.equal(preview.guestContactCaveat,undefined);
  assert.equal(run.creates.length,0);
  assert.equal((await run.apply(preview,[41])).results[0].status,'created');
  assert.equal(run.creates.length,1);
  const [creation]=run.creates;
  assert.equal(creation.order.email,undefined);
  assert.equal(creation.order.phone,undefined);
  assert.equal(creation.order.customer,undefined);
  assert.deepEqual(creation.options,{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false});
  assert.equal(run.calls.filter(op=>op==='RestoreImportedOrderContact').length,1);
  assert.equal(run.calls.includes('LinkImportedOrderCustomer'),false);
  const [order]=run.destination;
  assert.equal(order.customer,null);
  assert.equal(order.email,email);
  assert.equal(order.phone,guestPhone);
  assert.deepEqual(order.billingAddress,{firstName:'Historic',lastName:'Recipient',address1:'Historical Road',countryCode:'BD',phone:guestPhone});
  assert.deepEqual(holder,unchanged);
  assert.equal((await run.preview([41])).rows[0].status,'already_present');
  order.customer={id:holder.id};
  assert.equal((await run.preview([41])).rows[0].status,'held');
  assert.equal(run.creates.length,1);
 });
});

test('exact guest orders hold conflicting or incomplete holder proof before creation',async t=>{
 const holderId=guestHolder().id;
 for(const [mode,configure] of [
  ['split identifiers',()=>fixture({exactGuestOwners:{emailOwner:{id:holderId},phoneOwner:{id:'gid://shopify/Customer/20'}}})],
  ['incomplete exact lookup',()=>fixture({exactGuestOwners:{emailOwner:{id:holderId}}})],
  ['incomplete profile',()=>fixture()],
 ])await t.test(mode,async()=>{
  const run=configure(),holder=guestHolder();
  if(mode==='incomplete profile')holder.addressesV2.pageInfo.hasNextPage=true;
  run.customer=holder;
  run.orders[0].billing={...guestAddress};
  assert.equal((await run.preview([41])).rows[0].status,'held');
  assert.equal(run.creates.length,0);
  assert.equal(run.fields.size,0);
 });
});

test('an unexpected customer on detached guest readback keeps the history claim',async()=>{
 const holder=guestHolder();
 const run=fixture({guestRestore:order=>{order.customer={id:holder.id};}});
 run.customer=holder;
 run.orders[0].billing={...guestAddress};
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal((await run.apply(preview,[41])).results[0].status,'held');
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending.entity,'orders');
 assert.equal((await run.preview([41])).rows[0].status,'held');
 assert.equal(run.creates.length,1);
});

test('a detached guest holder changed under the claim prevents order creation',async()=>{
 const holder=guestHolder();
 const run=fixture({afterClaim:()=>{holder.lastName='Changed';}});
 run.customer=holder;
 run.orders[0].billing={...guestAddress};
 const preview=await run.preview([41]);
 assert.equal(preview.rows[0].status,'ready');
 assert.equal((await run.apply(preview,[41])).results[0].status,'held');
 assert.equal(JSON.parse(run.fields.get('history_pending_v1').value).pending,null);
 assert.equal(run.creates.length,0);
 assert.equal(run.calls.includes('RestoreImportedOrderContact'),false);
});

test('recipient-name mismatch still holds with weak contacts or conflicting registered owners',async t=>{
 for(const [label,change] of [
  ['buyer phone differs',(_,buyer)=>{buyer.defaultPhoneNumber.phoneNumber='+8801812345679';}],
  ['buyer email differs',(_,buyer)=>{buyer.defaultEmailAddress.emailAddress='different@example.com';}],
  ['buyer phone missing despite matching shipping phone',source=>{delete source.billing.phone;}],
  ['buyer email missing',source=>{delete source.billing.email;}],
  ['source marker missing',(_,buyer)=>{buyer.tags=[];}],
  ['multiple matching owners',(_,buyer)=>[buyer,{...buyer,id:'gid://shopify/Customer/20'}]],
 ])await t.test(label,async()=>{
  const run=fixture(),source=run.orders[0],tag=await customerSourceTag(conn.url,19);
  const buyer={id:'gid://shopify/Customer/19',firstName:'Account Mononym',lastName:'',tags:[tag],
   defaultEmailAddress:{emailAddress:email},defaultPhoneNumber:{phoneNumber:'+8801812345678'},addressesV2:page([])};
  Object.assign(source,{customer_id:19,
   billing:{first_name:'Billing Recipient',address_1:'Billing Road',country:'BD',email,phone:'01812345678'},
   shipping:{first_name:'Shipping Recipient',address_1:'Shipping Road',country:'BD',phone:'01812345678'}});
  run.customer=change(source,buyer)??buyer;
  const preview=await run.preview([41]);
  assert.equal(preview.rows[0].status,'held');
  assert.equal(run.fields.size,0);
  assert.equal(run.creates.length,0);
 });
});
