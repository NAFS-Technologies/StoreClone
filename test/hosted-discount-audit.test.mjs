import test from 'node:test';
import assert from 'node:assert/strict';
import * as discountAudit from '../shopify-hosted/extensions/discount-audit/src/discount-audit.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';

const {prepareDiscountAuditCsv}=discountAudit;
const conn={url:'https://merchant.example',key:'fixture-key',secret:'fixture-secret'};
const shop={id:'gid://shopify/Shop/10',myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const start='2099-01-01T00:00:00Z';
const stableHash=id=>fingerprint([conn.url,'coupons',id]);
const tag=async id=>'scwoo-'+(await stableHash(id)).slice(0,48);
const codeId=id=>'gid://shopify/DiscountCodeNode/'+id;
const source=(id,patch={})=>({
 id,code:'fixture-code-'+id,discount_type:'percent',amount:'7.00',date_expires_gmt:null,
 usage_count:0,individual_use:true,product_ids:[],excluded_product_ids:[],usage_limit:3,usage_limit_per_user:0,
 limit_usage_to_x_items:0,free_shipping:false,product_categories:[],excluded_product_categories:[],exclude_sale_items:false,
 minimum_amount:'0.00',maximum_amount:'0.00',email_restrictions:[],...patch
});
const codes=(values,hasNextPage=false)=>({nodes:values.map(code=>({code})),pageInfo:{hasNextPage}});
const native=(id,row,tags,patch={})=>({
 id:codeId(id),discount:{
  __typename:'DiscountCodeBasic',tags,status:'SCHEDULED',startsAt:start,endsAt:null,asyncUsageCount:0,usageLimit:3,
  appliesOncePerCustomer:false,codes:codes([row.code.toUpperCase()]),minimumRequirement:null,context:{__typename:'DiscountBuyerSelectionAll'},
  combinesWith:{orderDiscounts:false,productDiscounts:false,shippingDiscounts:false},
  customerGets:{items:{__typename:'AllDiscountItems'},value:{__typename:'DiscountPercentage',percentage:0.07}},...patch
 }
});
function sourceFetcher(rows,total=rows.length,observed){
 return async(raw,options)=>{
  assert.equal(options.method,'GET');
  assert.equal(options.credentials,'omit');
  const url=new URL(raw);
  assert.equal(url.origin,conn.url);
  if(url.pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
  assert.match(url.pathname,/\/coupons$/);
  assert.equal(url.searchParams.get('orderby'),'id');
  observed?.push(Number(url.searchParams.get('page')));
  const page=Number(url.searchParams.get('page')),perPage=Number(url.searchParams.get('per_page'));
  const ordered=url.searchParams.get('order')==='desc'?[...rows].reverse():rows;
  return Response.json(ordered.slice((page-1)*perPage,page*perPage),{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':String(Math.ceil(total/perPage))}});
 };
}
const queryFor=(rows,{lookup={},target=shop,scopes=['read_discounts']}={})=>async(document,vars)=>{
 assert.match(document,/^query /,'The audit must remain read-only.');
 if(document.startsWith('query DiscountAuditShop'))return {shop:target,currentAppInstallation:{accessScopes:scopes.map(handle=>({handle}))}};
 if(document.startsWith('query DiscountAuditDestination')){
  const offset=vars.after?Number(vars.after):0;
  return {discountNodes:{nodes:rows.slice(offset,offset+40),pageInfo:{hasNextPage:offset+40<rows.length,endCursor:String(offset+40)}}};
 }
 if(document.startsWith('query DiscountAuditCodes')){
  return Object.fromEntries(Object.entries(vars).map(([key,code])=>[key,lookup[code]?{id:lookup[code]}:null]));
 }
 throw Error('Unexpected audit query');
};
function reportRows(report){
 return report.files.flatMap(file=>{
  const [header,...lines]=file.csv.trim().split(/\r\n/);
  const keys=header.split(',');
  return lines.map(line=>Object.fromEntries(line.slice(1,-1).split('","').map((value,i)=>[keys[i],value])));
 });
}

function exactSourceFetcher(replies,requests=[]){
 return async(raw,options)=>{
  assert.equal(options.method,'GET');
  const url=new URL(raw);
  if(url.pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
  const {body,total=body.length,pages=1,status=200,headers={}}=replies[requests.length]??replies.at(-1);
  requests.push(Object.fromEntries(url.searchParams));
  return Response.json(body,{status,headers:{'X-WP-Total':String(total),'X-WP-TotalPages':String(pages),...headers}});
 };
}

test('exact coupon ID input accepts distinct positive safe integers and rejects ambiguous selections',()=>{
 const {parseCouponAuditIds}=discountAudit;
 assert.deepEqual(parseCouponAuditIds('  42, 7\n19  '),[7,19,42]);
 for(const input of ['',',','0','1, 1','2,,3','2,','2.5','2e3','9007199254740992',Array.from({length:26},(_,i)=>i+1).join(',')]){
  assert.throws(()=>parseCouponAuditIds(input),/up to 25 different WooCommerce coupon IDs/);
 }
});

test('selected discounts verify a bounded WooCommerce include cohort and preserve redacted expiry evidence',async()=>{
 const rows=[source(7,{date_expires_gmt:'2090-02-01T17:28:05',email_restrictions:['private@example.test']}),source(42)];
 const actual=[
  native(17,rows[0],[await tag(7),'storeclone-original-expiry-2090-02-01']),
  native(51,source(99),[await tag(99)]),
 ];
 const requests=[];
 const report=await prepareDiscountAuditCsv(conn,{
  couponIds:[42,7],query:queryFor(actual),fetcher:exactSourceFetcher([{body:rows},{body:[...rows].reverse()}],requests),
 });
 assert.deepEqual(requests.map(({include,page,per_page,orderby})=>({include,page,per_page,orderby})),
  Array.from({length:2},()=>({include:'7,42',page:'1',per_page:'2',orderby:'id'})));
 assert.equal(report.counts.source,2);
 assert.equal(report.counts.destination,2);
 assert.equal(report.files[0].name,'storeclone-discount-audit-exact-1.csv');
 assert.equal(report.destinationOwnership,undefined);
 assert.deepEqual(reportRows(report).map(row=>row.source_coupon_id),['7','42']);
 assert.equal(reportRows(report)[0].shopify_discount_gid,codeId(17));
 assert.equal(reportRows(report)[0].source_original_expiry_utc,'2090-02-01T17:28:05.000Z');
 assert.equal(reportRows(report)[0].native_expiry_match,'metadata_only');
 assert.equal(reportRows(report)[0].source_hold_reasons,'email_restrictions');
 assert.doesNotMatch(JSON.stringify(report),/fixture-code|private@example|scwoo-|source_absent/i);
});

test('selected discounts reject missing, extra, repeated, or changed WooCommerce responses',async()=>{
 const a=source(7),b=source(42);
 const failures=[
  [{body:[a]}],
  [{body:[a,b],total:3}],
  [{body:[a,b],pages:2}],
  [{body:[a,source(99)]}],
  [{body:[a,a]}],
  [{body:[a,b]},{body:[a,{...b,amount:'9.00'}]}],
 ];
 for(const replies of failures){
  await assert.rejects(prepareDiscountAuditCsv(conn,{
   couponIds:[7,42],query:queryFor([]),fetcher:exactSourceFetcher(replies),
  }),/WooCommerce coupon selection/);
 }
 await assert.rejects(prepareDiscountAuditCsv(conn,{
  couponIds:[7,7],query:queryFor([]),fetcher:exactSourceFetcher([{body:[a]}]),
 }),/up to 25 different WooCommerce coupon IDs/);
});

test('selected discounts reject partial and non-200 responses even when the cohort agrees',async()=>{
 const body=[source(7)];
 for(const partial of [{status:206},{status:201},{headers:{'Content-Range':'items 0-0/1'}}]){
  await assert.rejects(prepareDiscountAuditCsv(conn,{
   couponIds:[7],query:queryFor([]),fetcher:exactSourceFetcher([{body},{body,...partial}]),
  }),/WooCommerce returned HTTP 400/);
 }
});

test('a selected Shopify discount privately resolves one Woo coupon and verifies its numeric ID',async()=>{
 const {parseShopifyDiscountAuditId}=discountAudit;
 assert.equal(parseShopifyDiscountAuditId('17'),codeId(17));
 assert.equal(parseShopifyDiscountAuditId(codeId(17)),codeId(17));
 for(const invalid of ['','0','1,2','latest','gid://shopify/DiscountAutomaticNode/17']){
  assert.throws(()=>parseShopifyDiscountAuditId(invalid),/Shopify discount ID/);
 }
 const row=source(7,{date_expires_gmt:'2090-02-01T17:28:05',email_restrictions:['private@example.test']});
 const actual=[native(17,row,[await tag(7),'storeclone-original-expiry-2090-02-01'])];
 const requests=[],paths=[],sourceRead=exactSourceFetcher([{body:[row]}],requests);
 const report=await prepareDiscountAuditCsv(conn,{
  shopifyDiscountId:'17',query:queryFor(actual),fetcher:(raw,options)=>{
   const url=new URL(raw);
   assert.equal(url.origin,conn.url);
   assert.equal(options.credentials,'omit');
   paths.push(url.pathname);
   return sourceRead(raw,options);
  },
 });
 assert.deepEqual(requests.map(({code,include,per_page})=>({code,include,per_page})),[
  {code:row.code,include:undefined,per_page:'1'},{code:undefined,include:'7',per_page:'1'},
 ]);
 assert.deepEqual(paths.map(path=>path.split('/').at(-1)),['coupons','woocommerce_currency','coupons','woocommerce_currency']);
 assert.equal(report.files[0].name,'storeclone-discount-audit-exact-1.csv');
 assert.equal(report.destinationOwnership,undefined);
 const [result]=reportRows(report);
 assert.equal(result.source_coupon_id,'7');
 assert.equal(result.shopify_discount_gid,codeId(17));
 assert.equal(result.identity_match,'matched');
 assert.equal(result.source_original_expiry_utc,'2090-02-01T17:28:05.000Z');
 assert.doesNotMatch(JSON.stringify(report),/fixture-code|private@example|scwoo-|authorization/i);
});

test('a selected Shopify discount requires a single globally owned redeem code before querying Woo',async()=>{
 const row=source(7),sourceTag=await tag(7),actual=native(17,row,[sourceTag]);
 const unsafe=[
  [],
  [native(17,row,[sourceTag],{__typename:'DiscountCodeApp'})],
  [native(17,row,[sourceTag],{codes:codes([row.code],true)})],
  [native(17,row,[sourceTag],{codes:codes([row.code,'fixture-other'])})],
  [actual,native(18,row,[])],
 ];
 for(const discounts of unsafe){
  const requests=[];
  await assert.rejects(prepareDiscountAuditCsv(conn,{
   shopifyDiscountId:codeId(17),query:queryFor(discounts),fetcher:exactSourceFetcher([{body:[row]}],requests),
  }),/Shopify discount.*single.*code/i);
  assert.equal(requests.length,0);
 }
});

test('Shopify ID lookup withholds a Woo coupon when the exact source response or link cannot be verified',async()=>{
 const row=source(7);
 const actual=[native(17,row,[await tag(7)])];
 const cases=[
  {body:[]},{body:[row],total:2},{body:[row,source(8)]},{body:[{...row,id:'7'}]},
  {body:[source(8)]},{body:[row],status:206},{body:[row],headers:{'Content-Range':'items 0-0/1'}},
 ];
 for(const invalid of cases){
  await assert.rejects(prepareDiscountAuditCsv(conn,{
   shopifyDiscountId:codeId(17),query:queryFor(actual),fetcher:exactSourceFetcher([invalid]),
  }),error=>/WooCommerce coupon/.test(error.message)&&!/fixture-code/.test(error.message));
 }
 await assert.rejects(prepareDiscountAuditCsv(conn,{
  shopifyDiscountId:codeId(17),query:queryFor([native(17,row,[await tag(99)])]),fetcher:exactSourceFetcher([{body:[row]}]),
 }),/verified source link/);
 await assert.rejects(prepareDiscountAuditCsv(conn,{
  shopifyDiscountId:codeId(17),query:queryFor(actual),fetcher:exactSourceFetcher([{body:[row]},{body:[{...row,usage_count:1}]}]),
 }),/WooCommerce coupon selection changed/);
});

test('discount audit proves exact identity, records independent field drift and excludes private inputs',async()=>{
 const rows=[
  source(1,{date_expires_gmt:'2090-02-01T17:00:00'}),
  source(2,{amount:'10.00',usage_count:1,usage_limit_per_user:1,email_restrictions:['private@example.test']}),
  source(3),source(4),source(5),source(6,{date_expires_gmt:'2090-04-01T03:04:05'}),
  source(7,{date_expires_gmt:'2020-02-29T00:00:00'}),
 ];
 const actual=[
  native(1,rows[0],[await tag(1),'storeclone-original-expiry-2090-02-01']),
  native(2,rows[1],[await tag(2)],{
   usageLimit:4,status:'ACTIVE',startsAt:'2021-01-01T00:00:00Z',endsAt:'2026-12-01T00:00:00Z',
   customerGets:{items:{__typename:'DiscountProducts'},value:{__typename:'DiscountPercentage',percentage:0.02}}
  }),
  native(3,rows[2],[]),
  native(4,rows[3],[await tag(99)]),
  native(5,source(105),[await tag(5)]),
  native(7,rows[6],[await tag(7),'storeclone-original-expiry-2020-02-29']),
  {id:'gid://shopify/DiscountAutomaticNode/1',discount:{__typename:'DiscountAutomaticBasic'}}
 ];
 const result=await prepareDiscountAuditCsv(conn,{query:queryFor(actual),fetcher:sourceFetcher(rows)});
 assert.deepEqual(result.counts,{source:7,destination:7,matched:1,missing:1,review:5,legacy:1,conflict:2,unsupported:2,missingScheduledCandidates:1});
 const [exact,drift,legacy,wrongTag,wrongCode,missing,expired]=reportRows(result);
 assert.equal(exact.source_coupon_hash,await fingerprint([shop.myshopifyDomain,await stableHash(1)]));
 assert.equal(exact.native_expiry_match,'metadata_only');
 assert.equal(exact.original_expiry_match,'matched');
 assert.equal(exact.source_expiry_state,'set');
 assert.equal(exact.source_original_expiry_utc,'2090-02-01T17:00:00.000Z');
 assert.equal(exact.shopify_discount_gid,codeId(1));
 assert.equal(exact.shopify_starts_at_utc,'2099-01-01T00:00:00.000Z');
 assert.equal(exact.shopify_ends_at_state,'none');
 assert.equal(exact.shopify_ends_at_utc,'');
 assert.equal(drift.amount_match,'review');
 assert.equal(drift.scope_match,'review');
 assert.equal(drift.buyer_match,'unsupported');
 assert.equal(drift.minimum_match,'matched');
 assert.equal(drift.usage_limit_match,'review');
 assert.equal(drift.per_buyer_limit_match,'review');
 assert.equal(drift.recorded_usage_match,'review');
 assert.equal(drift.schedule_match,'review');
 assert.equal(drift.original_expiry_match,'matched');
 assert.equal(drift.native_expiry_match,'review');
 assert.equal(drift.source_expiry_state,'none');
 assert.equal(drift.source_original_expiry_utc,'');
 assert.equal(drift.shopify_discount_gid,codeId(2));
 assert.equal(drift.shopify_starts_at_utc,'2021-01-01T00:00:00.000Z');
 assert.equal(drift.shopify_ends_at_state,'set');
 assert.equal(drift.shopify_ends_at_utc,'2026-12-01T00:00:00.000Z');
 assert.equal(legacy.identity_match,'legacy');
 assert.equal(legacy.amount_match,'matched');
 assert.equal(wrongTag.identity_match,'conflict');
 assert.equal(wrongCode.identity_match,'conflict');
 assert.equal(missing.identity_match,'unmapped');
 assert.equal(missing.source_expiry_state,'set');
 assert.equal(missing.source_original_expiry_utc,'2090-04-01T03:04:05.000Z');
 assert.equal(expired.source_support,'unsupported');
 assert.equal(expired.amount_match,'matched');
 assert.equal(expired.original_expiry_match,'matched');
 assert.doesNotMatch(JSON.stringify(result),/fixture-(?:code|key|secret)|private@example|scwoo-|storeclone-original-expiry-|authorization/i);
 for(const row of [legacy,wrongTag,wrongCode,missing]){
  assert.equal(row.shopify_discount_gid,'');
  assert.equal(row.shopify_starts_at_utc,'');
  assert.equal(row.shopify_ends_at_state,'unverified');
  assert.equal(row.shopify_ends_at_utc,'');
 }
 assert.deepEqual(reportRows(result.destinationOwnership),[
  {shopify_discount_gid:codeId(4),reason:'owner_marker_mismatch'},
  {shopify_discount_gid:codeId(5),reason:'code_mismatch'},
 ]);
});

test('discount audit exports validated UTC instants and withholds malformed schedule fields',async()=>{
 const rows=[
  source(1,{date_expires_gmt:'2090-02-01T00:01:02.345+06:00'}),
  source(2,{date_expires_gmt:'2090-02-30T17:00:00'}),
  source(3),
  source(4,{date_expires_gmt:undefined}),
 ];
 const actual=[
  native(1,rows[0],[await tag(1),'storeclone-original-expiry-2090-01-31'],{
   startsAt:'2089-12-31T20:30:45-05:00',endsAt:'2090-01-31T18:01:02.345Z'
  }),
  native(2,rows[1],[await tag(2)],{
   startsAt:'fixture-start-private',endsAt:'2090-02-30T17:00:00Z'
  }),
  native(3,rows[2],[await tag(3)],{__typename:'DiscountCodeApp',startsAt:undefined,endsAt:undefined}),
  native(4,rows[3],[await tag(4)],{endsAt:undefined}),
 ];
 const report=await prepareDiscountAuditCsv(conn,{query:queryFor(actual),fetcher:sourceFetcher(rows)});
 const [sameInstant,malformed,noSchedule,missingExpiry]=reportRows(report);
 assert.equal(sameInstant.native_expiry_match,'matched');
 assert.equal(sameInstant.source_original_expiry_utc,'2090-01-31T18:01:02.345Z');
 assert.equal(sameInstant.shopify_starts_at_utc,'2090-01-01T01:30:45.000Z');
 assert.equal(sameInstant.shopify_ends_at_utc,sameInstant.source_original_expiry_utc);
 assert.equal(malformed.source_expiry_state,'malformed');
 assert.equal(malformed.source_original_expiry_utc,'');
 assert.equal(malformed.native_expiry_match,'unverified');
 assert.equal(malformed.shopify_starts_at_utc,'');
 assert.equal(malformed.shopify_ends_at_state,'malformed');
 assert.equal(malformed.shopify_ends_at_utc,'');
 assert.equal(noSchedule.shopify_discount_gid,codeId(3));
 assert.equal(noSchedule.shopify_starts_at_utc,'');
 assert.equal(noSchedule.shopify_ends_at_state,'unverified');
 assert.equal(noSchedule.shopify_ends_at_utc,'');
 assert.equal(missingExpiry.source_expiry_state,'unverified');
 assert.equal(missingExpiry.original_expiry_match,'unverified');
 assert.equal(missingExpiry.native_expiry_match,'unverified');
 assert.equal(missingExpiry.shopify_ends_at_state,'unverified');
 assert.equal(missingExpiry.match,'review');
 assert.doesNotMatch(JSON.stringify(report),/fixture-start-private|2090-02-30/);
});

test('discount audit resolves codes beyond a Shopify redeem-code page and holds duplicate identities',async()=>{
 const rows=[source(1),source(2),source(3,{code:'Repeated'}),source(4,{code:'REPEATED'}),source(5)];
 const actual=[
  native(1,rows[0],[],{codes:codes(['first','second'],true)}),
  native(2,rows[1],[await tag(2)]),
  native(3,source(35),[await tag(2)]),
  native(5,rows[4],[await tag(5),'scwoo-'+'f'.repeat(48)])
 ];
 const result=await prepareDiscountAuditCsv(conn,{query:queryFor(actual,{lookup:{[rows[0].code]:codeId(1)}}),fetcher:sourceFetcher(rows)});
 assert.deepEqual(result.counts,{source:5,destination:4,matched:0,missing:0,review:5,legacy:1,conflict:4,unsupported:0,missingScheduledCandidates:0});
 assert.equal(reportRows(result)[0].identity_match,'legacy');
 assert.deepEqual(reportRows(result.destinationOwnership),[2,3,5].map(id=>({
  shopify_discount_gid:codeId(id),reason:'owner_marker_ambiguous',
 })));
});

test('discount audit verifies all Woo and Shopify pages, fails closed on a gap, and stops before export',async()=>{
 const rows=Array.from({length:101},(_,i)=>source(i+1));
 const actual=Array.from({length:41},(_,i)=>({id:'gid://shopify/DiscountAutomaticNode/'+(i+1),discount:{__typename:'DiscountAutomaticBasic'}}));
 const observed=[];
 const result=await prepareDiscountAuditCsv(conn,{query:queryFor(actual),fetcher:sourceFetcher(rows,101,observed)});
 assert.deepEqual(observed,[1,1,2,1,2]);
 assert.equal(result.counts.missing,101);
 assert.equal(result.counts.missingScheduledCandidates,101);
 assert.equal(result.counts.destination,41);
 assert.equal(reportRows(result).length,101);
 await assert.rejects(prepareDiscountAuditCsv(conn,{query:queryFor(actual),fetcher:sourceFetcher(rows.slice(0,-1),101)}),/census/);
 await assert.rejects(prepareDiscountAuditCsv(conn,{query:queryFor(actual,{scopes:[]}),fetcher:sourceFetcher(rows)}),/census/);
 let stopped=false;
 await assert.rejects(prepareDiscountAuditCsv(conn,{
  query:queryFor(actual),fetcher:sourceFetcher(rows),stop:()=>stopped,
  onProgress:event=>{if(event.phase==='compare')stopped=true}
 }),/stopped/);
});

test('the full discount audit pins the starting cutoff and defers a growing tail',async()=>{
 const rows=Array.from({length:100},(_,i)=>source((i+1)*2));
 const tail=[source(201),source(205),source(210)];
 const deferred=[native(999,tail[0],[await tag(201)])];
 const requests=[];
 const report=await prepareDiscountAuditCsv(conn,{query:queryFor(deferred),fetcher:(raw,options)=>{
  const url=new URL(raw);
  if(url.pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
  const order=url.searchParams.get('order');
  requests.push([order,Number(url.searchParams.get('page')),Number(url.searchParams.get('per_page'))]);
  const live=order==='desc'?rows:rows.concat(tail.slice(0,requests.length-1));
  return sourceFetcher(live)(raw,options);
 }});
 assert.deepEqual(requests,[['desc',1,1],['asc',1,100],['asc',2,100],['asc',1,100],['asc',2,100]]);
 assert.deepEqual(report.sourceCohort,{startingTotal:100,highestStartingId:200,deferredAtLastRead:3});
 assert.equal(reportRows(report).at(-1).source_coupon_id,'200');
 assert.equal(report.counts.source,100);
 assert.deepEqual(reportRows(report.destinationOwnership),[
  {shopify_discount_gid:codeId(999),reason:'source_absent_from_starting_cohort'},
 ]);
 assert.doesNotMatch(JSON.stringify(report),/fixture-code|scwoo-/);
});

test('the full discount audit rejects earlier deletions, field edits, boundary omissions, and incomplete headers',async()=>{
 const rows=Array.from({length:100},(_,i)=>source((i+1)*2));
 for(const fault of ['deletion','id replacement','source field edit','boundary omission','missing headers']){
  let reads=0;
  const fetcher=async(raw,options)=>{
   const url=new URL(raw);
   if(url.pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
   const order=url.searchParams.get('order'),page=Number(url.searchParams.get('page'));
   if(order==='desc')return sourceFetcher(rows)(raw,options);
   reads++;
   if(fault==='deletion')return sourceFetcher(rows.slice(1).concat(source(202)))(raw,options);
   if(fault==='boundary omission'){
    const tail=page===2?source(200):source(202);
    return sourceFetcher(rows.concat(tail))(raw,options);
   }
   if(fault==='source field edit'&&reads>1){
    return sourceFetcher([{...rows[0],amount:'9.00'},...rows.slice(1)])(raw,options);
   }
   if(fault==='id replacement'&&reads>1)return sourceFetcher([source(1),...rows.slice(1)])(raw,options);
   const response=await sourceFetcher(rows)(raw,options);
   if(fault==='missing headers')response.headers.delete('X-WP-TotalPages');
   return response;
  };
  await assert.rejects(prepareDiscountAuditCsv(conn,{query:queryFor([]),fetcher}),/coupon.*census|coupon.*cohort/i,fault);
 }
});

test('full coupon scans limit concurrent reads to four and verify pages in rank order',async()=>{
 const rows=Array.from({length:401},(_,i)=>source(i+1));
 const fetch=sourceFetcher(rows),finished=[],progress=[];
 let active=0,peak=0;
 const report=await prepareDiscountAuditCsv(conn,{query:queryFor([]),onProgress:event=>progress.push(event),fetcher:async(raw,options)=>{
  const params=new URL(raw).searchParams;
  if(params.get('order')!=='asc')return fetch(raw,options);
  const page=Number(params.get('page'));
  peak=Math.max(peak,++active);
  await new Promise(setImmediate);
  if(page===1)await new Promise(setImmediate);
  active--;
  finished.push(page);
  return fetch(raw,options);
 }});
 assert.equal(peak,4);
 assert.deepEqual(finished,[2,3,4,1,5,2,3,4,1,5]);
 for(const phase of ['source','verify-source']){
  assert.deepEqual(progress.filter(event=>event.phase===phase).map(event=>event.done),[100,200,300,400,401]);
 }
 assert.equal(reportRows(report).at(-1).source_coupon_id,'401');
});

test('discount audit resolves exact product and collection scope and reports unmapped scope independently',async()=>{
 const rows=[
  source(1,{discount_type:'fixed_product',product_ids:[10]}),
  source(2,{product_categories:[20]}),
  source(3,{product_ids:[30]}),
  source(4,{product_ids:[10]}),
  source(5,{product_categories:[20]}),
  source(6,{product_ids:[30]}),
  source(7,{product_ids:[40]}),
  source(8,{excluded_product_categories:undefined}),
  source(9,{date_expires_gmt:'2090-02-30T17:00:00'})
 ];
 const productId='gid://shopify/Product/101',collectionId='gid://shopify/Collection/201';
 const actual=[
  native(1,rows[0],[await tag(1)],{customerGets:{items:{__typename:'DiscountProducts'},value:{__typename:'DiscountAmount',amount:{amount:'7.0',currencyCode:'BDT'},appliesOnEachItem:true}}}),
  native(2,rows[1],[await tag(2)],{customerGets:{items:{__typename:'DiscountCollections'},value:{__typename:'DiscountPercentage',percentage:0.07}}}),
  native(3,rows[2],[await tag(3)])
 ];
 const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
 const fallback=queryFor(actual);
 const reads=[];
 const query=(document,vars)=>{
  assert.match(document,/^query /);
  if(document.startsWith('query Destination'))return {shop};
  if(document.startsWith('query ProductHandles'))return {products:page([
   {id:productId,handle:'product',metafield:{value:JSON.stringify([conn.url,'woo:10'])}},
   {id:'gid://shopify/ProductVariant/105',handle:'invalid',metafield:{value:JSON.stringify([conn.url,'woo:40'])}}
  ])};
  if(document.startsWith('query CollectionHandles'))return {collections:page([{id:collectionId,handle:'collection',metafield:{value:JSON.stringify([conn.url,'woo:category:20'])}}])};
  if(document.startsWith('query CouponScope')){
   assert.equal(vars.first,1);
   reads.push(vars.id);
   const items=vars.id===codeId(1)?{__typename:'DiscountProducts',products:page([{id:productId}]),productVariants:page([])}:
    {__typename:'DiscountCollections',collections:page([{id:collectionId}])};
   return {codeDiscountNode:{id:vars.id,codeDiscount:{customerGets:{items}}}};
  }
  return fallback(document,vars);
 };
 const result=await prepareDiscountAuditCsv(conn,{query,fetcher:sourceFetcher(rows)});
 assert.deepEqual(reads,[codeId(1),codeId(2)]);
 assert.equal(result.counts.missing,6);
 assert.equal(result.counts.unsupported,1);
 assert.equal(result.counts.missingScheduledCandidates,2);
 assert.deepEqual(reportRows(result).map(row=>[row.amount_match,row.scope_match,row.match,row.source_scope_mapping]),[
  ['matched','matched','matched','mapped'],['matched','matched','matched','mapped'],['matched','unmapped','review','unmapped'],
  ['','','missing','mapped'],['','','missing','mapped'],['','','missing','unmapped'],['','','missing','unmapped'],['','','missing','unverified'],
  ['','','missing','mapped']
 ]);
 assert.equal(reportRows(result).at(-1).source_support,'unsupported');
 assert.doesNotMatch(JSON.stringify(result),/gid:\/\/shopify\/(Product|Collection)\//i);
});

test('discount audit cannot claim eligibility parity when WooCommerce excludes eligible items',async()=>{
 const rows=[
  source(1,{excluded_product_ids:[10]}),
  source(2,{excluded_product_categories:[20]}),
  source(3,{exclude_sale_items:true}),
  source(4,{limit_usage_to_x_items:2}),
  source(5,{excluded_product_ids:[10]})
 ];
 const actual=await Promise.all(rows.slice(0,4).map(async row=>native(row.id,row,[await tag(row.id)])));
 const result=await prepareDiscountAuditCsv(conn,{query:queryFor(actual),fetcher:sourceFetcher(rows)});
 assert.equal(result.counts.missing,1);
 assert.equal(result.counts.unsupported,5);
 assert.equal(result.counts.missingScheduledCandidates,0);
 assert.deepEqual(reportRows(result).map(row=>[row.source_scope_mapping,row.scope_match,row.amount_match]),[
  ...Array.from({length:4},()=>['unsupported','unsupported','matched']),
  ['unsupported','','']
 ]);
});

test('coupon hold reasons report independent source gates in a fixed order without exposing values',async()=>{
 const rows=[
  source(1,{usage_count:1,individual_use:false}),
  source(2,{usage_count:3,usage_limit:3,free_shipping:true,exclude_sale_items:true,
   excluded_product_ids:[12341],excluded_product_categories:[12342],email_restrictions:['private@example.test'],
   maximum_amount:'123.45',limit_usage_to_x_items:2,usage_limit_per_user:2,date_expires_gmt:'2020-04-01T00:00:00'}),
  source(3,{discount_type:'fixture-custom-type',amount:'fixture-invalid-amount',date_expires_gmt:'fixture-invalid-expiry'}),
  source(4),
  source(5,{maximum_amount:{toString:'fixture-invalid-limit'}}),
 ];
 const nativeRows=[native(2,rows[1],[await tag(2),'storeclone-original-expiry-2020-04-01'])];
 const full=await prepareDiscountAuditCsv(conn,{query:queryFor(nativeRows),fetcher:sourceFetcher(rows)});
 const exact=await prepareDiscountAuditCsv(conn,{
  couponIds:[1,2,3,4,5],query:queryFor(nativeRows),fetcher:exactSourceFetcher([{body:rows}]),
 });
 const expected=[
  ['missing','unsupported','prior_usage|stacking_enabled'],
  ['review','unsupported','expired|prior_usage|usage_limit_exhausted|free_shipping|sale_items_excluded|product_exclusions|category_exclusions|email_restrictions|maximum_spend|item_use_limit|per_buyer_limit'],
  ['missing','unsupported','malformed_expiry|unsupported_type|unsupported_amount'],
  ['missing','supported',''],
  ['missing','unsupported','unsupported_configuration'],
 ];
 for(const report of [full,exact]){
  assert.deepEqual(reportRows(report).map(r=>[r.match,r.source_support,r.source_hold_reasons]),expected);
  assert.doesNotMatch(JSON.stringify(report),/fixture-code|private@example|fixture-custom-type|fixture-invalid|12341|12342|123\.45/);
 }
});

test('discount audit holds noncanonical and multiple owner markers away from new candidates',async()=>{
 const rows=[source(1),source(2),source(3),source(4),source(5)];
 const actual=[
  native(1,rows[0],[(await tag(1)).toUpperCase()]),
  native(2,source(99),[(await tag(2)).toUpperCase()]),
  native(3,rows[2],[await tag(3),'SCWOO-incomplete']),
  native(4,rows[3],[await tag(4),'shipping-policy']),
  native(5,rows[4],['SCWOO-incomplete'])
 ];
 const result=await prepareDiscountAuditCsv(conn,{query:queryFor(actual),fetcher:sourceFetcher(rows)});
 assert.deepEqual(reportRows(result).map(row=>row.identity_match),['conflict','conflict','conflict','matched','conflict']);
 assert.equal(result.counts.missingScheduledCandidates,0);
 assert.equal(result.counts.conflict,4);
 assert.equal(result.counts.legacy,0);
 assert.deepEqual(reportRows(result.destinationOwnership).map(row=>[row.shopify_discount_gid,row.reason]),[
  [codeId(1),'owner_marker_noncanonical'],[codeId(2),'owner_marker_noncanonical'],
  [codeId(3),'owner_marker_ambiguous'],[codeId(5),'owner_marker_noncanonical'],
 ]);
});

test('the destination ownership file reports observed source absence and code ambiguity with no added reads',async()=>{
 const rows=[
  source(1,{email_restrictions:['private@example.test']}),
  source(2,{code:'Repeated'}),source(3,{code:'REPEATED'}),
  source(4,{code:undefined}),
 ];
 const actual=[
  native(11,rows[0],[await tag(1)]),
  native(12,rows[1],[await tag(2)]),
  native(13,source(44),[await tag(4)]),
  native(14,source(55),[await tag(55)]),
  native(15,source(66),[]),
  {id:'gid://shopify/DiscountAutomaticNode/1',discount:{__typename:'DiscountAutomaticBasic'}},
 ];
 const nativeReads=[],wooReads=[], query=queryFor(actual),fetcher=sourceFetcher(rows);
 const report=await prepareDiscountAuditCsv(conn,{
  query:(document,vars)=>{nativeReads.push(document.split('(')[0].split('{')[0]);return query(document,vars);},
  fetcher:(url,options)=>{wooReads.push(new URL(url).pathname);return fetcher(url,options);},
 });
 assert.deepEqual(nativeReads,['query DiscountAuditShop','query DiscountAuditDestination','query DiscountAuditShop']);
 assert.deepEqual(wooReads,[
  '/wp-json/wc/v3/coupons','/wp-json/wc/v3/coupons','/wp-json/wc/v3/settings/general/woocommerce_currency',
  '/wp-json/wc/v3/coupons','/wp-json/wc/v3/settings/general/woocommerce_currency',
 ]);
 assert.equal(report.destinationOwnership.unmatched,3);
 assert.equal(report.destinationOwnership.files[0].name,'storeclone-discount-ownership-1.csv');
 assert.deepEqual(reportRows(report.destinationOwnership),[
  {shopify_discount_gid:codeId(12),reason:'code_ambiguous'},
  {shopify_discount_gid:codeId(13),reason:'source_code_unverified'},
  {shopify_discount_gid:codeId(14),reason:'source_absent_from_starting_cohort'},
 ]);
 assert.equal(report.files[0].name,'storeclone-discount-audit-1.csv');
 assert.equal(report.files[0].csv.split('\r\n')[0],[
  'source_coupon_hash','match','identity_match','source_support','source_scope_mapping','amount_match','scope_match',
  'buyer_match','minimum_match','combinations_match','usage_limit_match','per_buyer_limit_match','recorded_usage_match',
  'schedule_match','original_expiry_match','native_expiry_match','source_expiry_state','source_original_expiry_utc',
  'shopify_discount_gid','shopify_starts_at_utc','shopify_ends_at_state','shopify_ends_at_utc','source_coupon_id','source_hold_reasons',
 ].join(','));
 assert.deepEqual(reportRows(report).map(row=>row.source_coupon_id),['1','2','3','4']);
 assert.equal(reportRows(report)[0].identity_match,'matched');
 assert.equal(reportRows(report)[0].match,'review');
 assert.doesNotMatch(JSON.stringify(report),/fixture-code|repeated|private@example|fixture-secret|scwoo-/i);
});

test('a hidden redeem code with duplicate source codes takes precedence over marker absence',async()=>{
 const rows=[source(1,{code:'Repeated'}),source(2,{code:'REPEATED'})];
 const actual=[native(11,source(99),[await tag(99)],{codes:codes(['first','second'],true)})];
 const query=queryFor(actual,{lookup:{repeated:codeId(11)}});
 let lookupReads=0;
 const report=await prepareDiscountAuditCsv(conn,{
  query:(document,variables)=>{
   if(document.startsWith('query DiscountAuditCodes')){
    lookupReads++;
    assert.equal(variables.c0,'repeated');
   }
   return query(document,variables);
  },fetcher:sourceFetcher(rows),
 });
 assert.equal(lookupReads,1);
 assert.deepEqual(reportRows(report.destinationOwnership),[{shopify_discount_gid:codeId(11),reason:'code_ambiguous'}]);
 assert.doesNotMatch(JSON.stringify(report),/repeated|scwoo-/i);
});
