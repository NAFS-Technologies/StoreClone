import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional,scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {normalizeCoupon} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const conn=connection('https://exact-coupon-source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'exact-coupon-target.myshopify.com',currencyCode:'BDT'};
const ownerId='gid://shopify/AppInstallation/1';
const discountId=id=>'gid://shopify/DiscountCodeNode/'+id;
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const marker=async id=>'scwoo-'+(await fingerprint([conn.url,'coupons',id])).slice(0,48);
const native=(id,input)=>({id,codeDiscount:{__typename:'DiscountCodeBasic',tags:input.tags,startsAt:input.startsAt,endsAt:null,status:'SCHEDULED',
 updatedAt:'2026-08-03T00:00:00Z',asyncUsageCount:0,appliesOncePerCustomer:input.appliesOncePerCustomer,usageLimit:input.usageLimit??null,
 codes:page([{code:input.code}]),minimumRequirement:null,context:{__typename:'DiscountBuyerSelectionAll'},
 combinesWith:{orderDiscounts:false,productDiscounts:false,shippingDiscounts:false},
 customerGets:{items:{__typename:input.customerGets.items.all?'AllDiscountItems':'DiscountProducts'},
  value:{__typename:'DiscountPercentage',percentage:input.customerGets.value.percentage}}}});

function fixture(){
 const source=[101,102,103].map(id=>({id,code:'private-fixture-code-'+id,discount_type:'percent',amount:'19.00',usage_count:0,
  individual_use:true,date_modified_gmt:'2026-08-03T00:00:00',product_ids:[],product_categories:[]}));
 const journal={field:null},coupons=[],reads=[],calls=[],writes=[],model={source,coupons,reads,calls,writes};
 const shopifyProduct='gid://shopify/Product/7', productMarker=JSON.stringify([conn.url,'woo:78']);
 const query=async(document,variables)=>{
  const operation=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='HistoryPermissions')return {shop,currentAppInstallation:{id:ownerId,accessScopes:[{handle:'write_discounts'}]}};
  if(operation==='Destination')return {shop};
  if(operation==='ProductHandles')return {products:page([{id:shopifyProduct,handle:'fixture',metafield:{value:productMarker}}])};
  if(operation==='CollectionHandles')return {collections:page([])};
  if(operation==='StoreCloneCollectionMembers')return {nodes:variables.ids.map(id=>({id,metafield:{value:model.scopeMarker??productMarker}}))};
  if(operation==='CouponScope')return {codeDiscountNode:{id:variables.id,codeDiscount:{customerGets:{items:{
   __typename:'DiscountProducts',products:page([{id:shopifyProduct}]),productVariants:page([])}}}}};
  if(operation==='ReadAppField')return {currentAppInstallation:{id:ownerId,metafield:journal.field}};
  if(operation==='WriteAppField'){
   const [field]=variables.fields;
   assert.equal(field.compareDigest,journal.field?.compareDigest??null);
   assert.doesNotMatch(field.value,/private-fixture-code/);
   const compareDigest=String(calls.length);
   journal.field={value:field.value,compareDigest};
   if(JSON.parse(field.value).pending)await model.afterClaim?.();
   return {metafieldsSet:{metafields:[{compareDigest}],userErrors:[]}};
  }
  if(operation==='HistoryCoupon')return {codeDiscountNodeByCode:coupons.find(node=>node.codeDiscount.codes.nodes[0].code.toLowerCase()===variables.code.toLowerCase())??null};
  if(operation==='MappedCoupon'){
   model.onOwnerRead?.();
   return {codeDiscountNodes:page(coupons.filter(node=>node.codeDiscount.tags.includes(variables.q.slice(4))))};
  }
  if(operation==='ExactCouponReadback')return {codeDiscountNode:structuredClone(coupons.find(node=>node.id===variables.id))};
  if(operation==='HistoryCouponCreate'){
   const {input}=variables,created=native(discountId(writes.length+1),input);
   writes.push(structuredClone(input));
   coupons.push(structuredClone(created));
   model.afterCreate?.(coupons.at(-1));
   return {discountCodeBasicCreate:{codeDiscountNode:created,userErrors:[]}};
  }
  assert.fail('Unexpected coupon operation '+operation);
 };
 const fetcher=async(url,init)=>{
  const target=new URL(url);
  assert.equal(init.method,'GET');assert.equal(init.cache,'no-store');
  assert.equal(target.origin,conn.url);
  if(target.pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
  assert.equal(target.pathname,'/wp-json/wc/v3/coupons');
  assert.equal(target.searchParams.get('page'),'1');assert.equal(target.searchParams.get('orderby'),'id');
  assert.equal(target.searchParams.get('order'),'asc');assert.equal(target.searchParams.get('per_page'),'100');
  const include=target.searchParams.get('include');
  reads.push(include);
  const nodes=source.filter(row=>!include||include.split(',').includes(String(row.id)));
  return model.sourceReply?.(nodes)??Response.json(nodes,{headers:{'X-WP-Total':String(nodes.length),'X-WP-TotalPages':nodes.length?'1':'0'}});
 };
 return Object.assign(model,{
  existing:async(row,{linked=true}={})=>{
   const {input}=normalizeCoupon(row,shop.currencyCode,shop.currencyCode);
   input.tags=linked?[await marker(row.id)]:[];
   const node=native(discountId(100+row.id),input);
   coupons.push(node);
   return node;
  },
  preview:(ids=[101,102],extra={})=>scanAdditional(conn,{entity:'coupons',authorized:true,
   options:{exactCouponIds:ids},...extra},query,fetcher),
  apply:(plan,extra={})=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,...extra}),
  pending:()=>JSON.parse(journal.field?.value??'null')?.pending,
  replaceClaim:token=>{
   const value=JSON.parse(journal.field.value);
   journal.field={value:JSON.stringify({...value,pending:{...value.pending,token}}),compareDigest:'replacement'};
  },
 });
}

test('exact coupon preview scopes Woo include, redacts coupon codes, and applies only approved IDs',async()=>{
 const m=fixture();
 m.source[1].date_expires_gmt='2080-08-03T07:04:05';
 const plan=await m.preview([102,101]);
 assert.deepEqual(m.reads,['101,102']);
 assert.deepEqual(plan.options.exactCouponIds,[101,102]);
 assert.deepEqual(plan.records.map(({sourceId,label})=>[sourceId,label]),[[101,'WooCommerce coupon 101'],[102,'WooCommerce coupon 102']]);
 assert.ok(plan.records.every(row=>row.payload&&!row.issue&&!row.skip));
 assert.doesNotMatch(JSON.stringify(plan),/private-fixture-code/);
 assert.ok(!m.calls.includes('WriteAppField'));
 await assert.rejects(m.apply(structuredClone(plan)),/source.*changed|confirm/i);
 const selected={...plan,records:[plan.records[1]]};
 assert.deepEqual(await m.apply(selected),[{position:2,status:'created',id:discountId(1)}]);
 assert.equal(m.writes.length,1);
 assert.equal(m.writes[0].code,m.source[1].code);
 assert.equal(m.writes[0].startsAt,'2099-01-01T00:00:00.000Z');
 assert.ok(m.writes[0].tags.includes('storeclone-woo-expiry-ms-'+Date.parse('2080-08-03T07:04:05Z')));
 assert.equal(m.writes[0].tags.at(-1),await marker(102));
 assert.ok(m.reads.every(ids=>ids==='101,102'));
 const replay=await m.preview([102]);
 assert.equal(replay.records[0].skip,true);
 const claims=m.calls.filter(operation=>operation==='WriteAppField').length;
 assert.deepEqual(await m.apply(replay),[{position:1,status:'skipped'}]);
 assert.equal(m.writes.length,1);
 assert.equal(m.calls.filter(operation=>operation==='WriteAppField').length,claims);
});

test('exact coupon readback holds a lost source expiry timestamp',async()=>{
 const m=fixture();
 m.source[0].date_expires_gmt='2080-08-03T07:04:05';
 const plan=await m.preview([101]);
 m.afterCreate=node=>{node.codeDiscount.tags=node.codeDiscount.tags.filter(tag=>!tag.startsWith('storeclone-woo-expiry-ms-'));};
 assert.equal((await m.apply(plan))[0].status,'review');
 assert.equal(m.writes.length,1);
 assert.ok(m.pending());
});

test('coupon previews hold AutomateWoo attribution before applying ordinary coupons',async()=>{
 const m=fixture();
 m.source[0].meta_data=[{id:1,key:'_is_aw_coupon',value:'1'}];
 m.source[1].meta_data=[{id:2,key:'_aw_workflow_id',value:'12'},{id:3,key:'_aw_customer_id',value:'34'}];
 m.source[2].meta_data=[{id:4,key:'_wc_gla_sync_status',value:'not-synced'}];
 for(const plan of [await m.preview([101,102,103],{options:{}}),await m.preview([101,102,103])]){
  assert.ok(plan.records[0].issue);
  assert.ok(plan.records[1].issue);
  assert.ok(plan.records[2].payload&&!plan.records[2].issue);
 }
 const plan=await m.preview([101,102,103]);
 const outcomes=await m.apply(plan);
 assert.deepEqual(outcomes.map(row=>row.status),['review','review','created']);
 assert.deepEqual(m.writes.map(input=>input.code),[m.source[2].code]);
});

test('exact coupon previews hold non-owned, changed, and case-folded duplicate codes',async()=>{
 const m=fixture();
 await m.existing(m.source[0],{linked:false});
 (await m.existing(m.source[1])).codeDiscount.customerGets.value.percentage=0.15;
 assert.ok((await m.preview([101,102])).records.every(row=>row.issue));
 m.source[2].code=m.source[0].code.toUpperCase();
 assert.ok((await m.preview([101,103])).records.every(row=>row.issue));
 assert.equal(m.writes.length,0);
});

test('rejects malformed IDs, update opt-in, and non-exact contexts before source or native reads',async()=>{
 for(const [ids,extra] of [
  [[],{}],[[101,101],{}],[[0],{}],[['101'],{}],[Array.from({length:26},(_,i)=>i+1),{}],
  [[101],{page:2}],[[101],{demo:true}],[[101],{entity:'customers'}],
  [[101],{options:{exactCouponIds:[101],modifiedAfter:'2025-01-01T00:00:00.000Z'}}],
  [[101],{options:{exactCouponIds:[101],updateCoupons:true}}],
 ]) {
  const m=fixture();
  await assert.rejects(m.preview(ids,extra),/exact|distinct|update/i);
  assert.deepEqual(m.calls,[]);
  assert.deepEqual(m.reads,[]);
 }
});

test('exact coupon blocks substituted Woo records and changed raw configuration',async()=>{
 const m=fixture();
 m.sourceReply=rows=>Response.json([rows[0],m.source[2]],{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
 await assert.rejects(m.preview(),/source.*changed/i);
 delete m.sourceReply;
 const plan=await m.preview();
 m.source[0].amount='21.00';
 await assert.rejects(m.apply(plan),/source.*changed/i);
 assert.ok(!m.calls.includes('WriteAppField'));
 assert.equal(m.writes.length,0);
});

test('exact coupon preserves approved products and holds a changed or broadened cart scope',async()=>{
 const m=fixture();
 m.source[0].product_ids=[78];
 m.source[1].minimum_amount='50.00';
 const plan=await m.preview();
 assert.equal(plan.records[0].issue,undefined);
 assert.ok(plan.records[1].issue);
 m.afterClaim=()=>{m.scopeMarker=JSON.stringify([conn.url,'woo:999']);};
 assert.equal((await m.apply(plan))[0].status,'review');
 assert.equal(m.writes.length,0);
 assert.equal(m.pending(),null);
});

test('exact coupon crosses neither expiry nor destination config drift',async t=>{
 const m=fixture();
 let now=Date.parse('2030-01-01T12:00:00Z');
 t.mock.method(Date,'now',()=>now);
 m.source[0].date_expires_gmt='2030-01-02T12:00:00';
 const expiring=await m.preview([101]);
 now=Date.parse('2030-01-03T12:00:00Z');
 await assert.rejects(m.apply(expiring),/expired/i);
 assert.equal(m.writes.length,0);
 assert.ok(!m.calls.includes('WriteAppField'));
 const plan=await m.preview([102]);
 m.afterCreate=node=>{node.codeDiscount.context={__typename:'DiscountCustomers'};};
 assert.equal((await m.apply(plan))[0].status,'review');
 assert.equal(m.writes.length,1);
 assert.ok(m.pending());
});

test('expiry between the last owner lookup and create clears the unattempted coupon claim',async t=>{
 const m=fixture();
 let now=Date.parse('2030-01-01T12:00:00Z');
 t.mock.method(Date,'now',()=>now);
 m.source[0].date_expires_gmt='2030-01-02T12:00:00';
 const plan=await m.preview([101]);
 m.afterClaim=()=>{
  let reads=0;
  m.onOwnerRead=()=>{
   if(++reads===2)now=Date.parse('2030-01-03T12:00:00Z');
  };
 };
 await assert.rejects(m.apply(plan),/expired/i);
 assert.equal(m.writes.length,0);
 assert.equal(m.pending(),null);
});

test('a replaced claim during the final coupon lookup prevents dispatch',async()=>{
 const m=fixture(),replacement='b'.repeat(64);
 const plan=await m.preview([101]);
 m.afterClaim=()=>{
  let reads=0;
  m.onOwnerRead=()=>{if(++reads===2)m.replaceClaim(replacement);};
 };
 assert.deepEqual(await m.apply(plan),[{position:1,status:'review'}]);
 assert.equal(m.writes.length,0);
 assert.equal(m.pending().token,replacement);
});

test('exact coupons preserve numeric caps and hold malformed or unsupported restrictions',async()=>{
 const m=fixture();
 m.source[0].usage_limit='2';
 m.source[1].minimum_amount='50x';
 m.source[2].usage_limit='2x';
 const preview=await m.preview([101,102,103]);
 assert.equal(preview.records[0].issue,undefined);
 assert.ok(preview.records[1].issue);
 assert.ok(preview.records[2].issue);
 await m.apply(preview);
 assert.equal(m.writes.length,1);
 assert.equal(m.writes[0].usageLimit,2);
});
