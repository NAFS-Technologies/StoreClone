import test from 'node:test';
import assert from 'node:assert/strict';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {reviewManifest,readReviewManifests,reviewRevision} from '../shopify-hosted/extensions/app-home/src/review-delta.js';
import {couponAction} from '../shopify-hosted/extensions/app-home/src/coupon-sync.js';
import {additionalCsv} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {reviewExport} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
const domain='target.myshopify.com',tag='scwoo-'+'a'.repeat(48);
test('review manifests contain only scoped hashes and reject wrong destination or conflicting revisions',async()=>{
 const payload={body:'private review',reviewer_email:'private@example.com',source_review_id:'b'.repeat(64)},target=await fingerprint(domain),revision=await reviewRevision(payload,target);
 const rows=[{payload:{...payload,source_review_revision:revision,source_review_target:target}}],csv=reviewManifest(rows);
 assert.ok(!csv.includes('private'));const out=await readReviewManifests([new Blob(['\uFEFF'+csv])],domain);assert.equal(out[payload.source_review_id],revision);
 await assert.rejects(readReviewManifests([new Blob([csv])],'other.myshopify.com'),/manifest/i);
 await assert.rejects(readReviewManifests([new Blob([csv]),new Blob([csv.replace(revision,'c'.repeat(64))])],domain),/manifest/i);
 assert.notEqual(await reviewRevision({...payload,body:'edit'},target),revision);
 assert.equal(reviewManifest([{...rows[0],skip:true}]),'');
});
test('the Judge.me template keeps moderation and product mapping separate from the replay manifest',async()=>{
 const review=reviewExport({status:'approved',rating:4,review:'Good shade',date_created_gmt:'2026-11-21T21:01:00'},'renamed-product');
 const target=await fingerprint(domain),id='b'.repeat(64);
 const payload={...review,picture_urls:'',source_review_id:id};
 payload.source_review_revision=await reviewRevision(payload,target);
 payload.source_review_target=target;
 const records=[{payload},{payload:{...payload,body:'Already imported'},skip:true}];
 const csv=additionalCsv({entity:'reviews',records},true);
 assert.equal(csv,'product_handle,title,body,rating,review_date,reviewer_name,reviewer_email,curated,picture_urls\r\n"renamed-product","","Good shade","4","21/11/2026","","","not-yet",""\r\n');
 const baseline=await readReviewManifests([new Blob([reviewManifest(records)])],domain);
 assert.equal(baseline[id],payload.source_review_revision);
});
const startsAt='2099-01-01T00:00:00.000Z',p={sourceTag:tag,currency:'BDT',input:{code:'summer',startsAt,tags:[tag],customerGets:{items:{all:true},value:{percentage:0.2}},appliesOncePerCustomer:false,usageLimit:10}};
function fixture(patch={}){
 let node={id:'discount',codeDiscount:{__typename:'DiscountCodeBasic',tags:[tag],status:'SCHEDULED',startsAt,endsAt:null,updatedAt:'2026-01-01',asyncUsageCount:0,usageLimit:5,appliesOncePerCustomer:false,codes:{nodes:[{code:'summer'}],pageInfo:{hasNextPage:false}},minimumRequirement:null,context:{__typename:'DiscountBuyerSelectionAll'},combinesWith:{orderDiscounts:false,productDiscounts:false,shippingDiscounts:false},customerGets:{items:{__typename:'AllDiscountItems'},value:{__typename:'DiscountPercentage',percentage:0.1}},...patch}},writes=0;
 return {get writes(){return writes},setTags(tags){node.codeDiscount.tags=tags},query:async(q,v)=>{
  if(q.startsWith('query HistoryCoupon'))return {codeDiscountNodeByCode:{id:node.id}};
  if(q.startsWith('query MappedCoupon'))return {codeDiscountNodes:{nodes:[structuredClone(node)],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('mutation UpdateMappedCoupon')){writes++;assert.equal(v.input.startsAt,undefined);assert.equal(v.input.customerGets.items,undefined);node.codeDiscount.customerGets.value.percentage=v.input.customerGets.value.percentage;node.codeDiscount.usageLimit=v.input.usageLimit;return {discountCodeBasicUpdate:{codeDiscountNode:{id:node.id},userErrors:[]}}}
  throw Error(q);
 }};
}
test('coupon updates require explicit consent and same mapped inactive unused eligibility',async()=>{
 const d=fixture();await assert.rejects(couponAction(p,d.query,false),/discount/i);assert.equal(d.writes,0);
 await (await couponAction(p,d.query,true))();assert.equal(d.writes,1);assert.equal(await couponAction(p,d.query,true),null);
 for(const patch of [{status:'ACTIVE'},{asyncUsageCount:1},{tags:[]},{context:{__typename:'DiscountCustomers'}},{minimumRequirement:{__typename:'DiscountMinimumSubtotal'}}]){const d=fixture(patch);await assert.rejects(couponAction(p,d.query,true),/discount/i);assert.equal(d.writes,0)}
});

test('coupon writes hold multiple source owners at preview and immediately before update',async()=>{
 const other='scwoo-'+'b'.repeat(48);
 for(const tags of [[tag,other],[tag,other.toUpperCase()],[tag,'scwoo-invalid']]){
  const held=fixture({tags});
  await assert.rejects(couponAction(p,held.query,true),/discount/i);
  assert.equal(held.writes,0);
 }
 const changed=fixture({tags:[tag,'merchant tag']});
 const update=await couponAction(p,changed.query,true);
 changed.setTags([tag,other]);
 await assert.rejects(update(),/discount/i);
 assert.equal(changed.writes,0);
});

test('coupon creation verifies the mutation result without waiting for search indexing',async()=>{
 for(const code of ['summer','unrelated']){
  let created=false;
  const query=async(q)=>{
   assert.equal(created,false,'A freshly created coupon need not be searchable yet');
   if(q.startsWith('query HistoryCoupon'))return {codeDiscountNodeByCode:null};
   if(q.startsWith('query MappedCoupon'))return {codeDiscountNodes:{nodes:[],pageInfo:{hasNextPage:false}}};
   assert.match(q,/^mutation HistoryCouponCreate/);created=true;
   const codeDiscount={tags:[tag],status:'SCHEDULED',startsAt,usageLimit:10,appliesOncePerCustomer:false,codes:{nodes:[{code}],pageInfo:{hasNextPage:false}},customerGets:{value:{__typename:'DiscountPercentage',percentage:0.2}}};
   return {discountCodeBasicCreate:{codeDiscountNode:{id:'new-coupon',codeDiscount},userErrors:[]}};
  };
  const create=await couponAction(p,query);
  if(code===p.input.code)assert.equal((await create()).id,'new-coupon');
  else await assert.rejects(create(),/discount/i);
  assert.equal(created,true);
 }
});

test('scheduled scoped coupons reconcile exact native scope and never broaden it',async()=>{
 for(const products of [true,false]){
  const type=products?'DiscountProducts':'DiscountCollections',key=products?'products':'collections',resource='gid://shopify/'+(products?'Product':'Collection')+'/1';
  const input=structuredClone(p);input.input.customerGets.items=products?{products:{productsToAdd:[resource]}}:{collections:{add:[resource]}};
  const d=fixture({usageLimit:10,customerGets:{items:{__typename:type},value:{__typename:'DiscountPercentage',percentage:0.2}}});
  let id=resource,hasNextPage=false,variants=[];
  const query=async(q,v)=>q.startsWith('query CouponScope')?{codeDiscountNode:{id:'discount',codeDiscount:{customerGets:{items:{__typename:type,[key]:{nodes:[{id}],pageInfo:{hasNextPage}},productVariants:{nodes:variants,pageInfo:{hasNextPage:false}}}}}}}:d.query(q,v);
  assert.equal(await couponAction(input,query),null);
  await assert.rejects(couponAction({...input,input:{...input.input,usageLimit:11}},query,true),/discount/i);
  id=resource+'0';await assert.rejects(couponAction(input,query),/discount/i);
  id=resource;hasNextPage=true;await assert.rejects(couponAction(input,query),/discount/i);
  if(products){hasNextPage=false;variants=[{id:'gid://shopify/ProductVariant/1'}];await assert.rejects(couponAction(input,query),/discount/i);}
  assert.equal(d.writes,0);
 }
});
