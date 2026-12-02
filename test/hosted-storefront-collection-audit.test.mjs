import test from 'node:test';
import assert from 'node:assert/strict';
import {readStorefrontCollectionAudit} from '../shopify-hosted/extensions/catalog-audit/src/storefront-collection-audit.js';
import {compareStorefrontCatalogAudit} from '../shopify-hosted/extensions/catalog-audit/src/storefront-catalog-audit.js';

const origin='https://catalog.example.com';
const shop={id:'gid://shopify/Shop/5',myshopifyDomain:'gear-shop.myshopify.com',currencyCode:'BDT'};
const pId=id=>'gid://shopify/Product/'+id;
const cId=id=>'gid://shopify/Collection/'+id;
const mark=id=>({value:JSON.stringify([origin,String(id)])});
const sourceProduct=(id,handle)=>({id,handle,title:handle,options:[],variants:[],images:[]});
const sourceCollection=(id,handle)=>({id,handle,title:handle,body_html:'<p>Collection</p>',image:null,published_at:'2026-01-01T00:00:00Z'});
const targetProduct=(id,handle,source)=>({id:pId(id),handle,metafield:source==null?null:mark(source),variants:[]});
const targetCollection=(id,handle,source,members=[])=>({
 id:cId(id),handle,title:handle,metafield:source==null?null:mark(source),descriptionHtml:'<p>Collection</p>',image:null,
 publishedOnlineStore:true,membershipType:'manual',productsCount:{count:members.length,precision:'EXACT'},
 products:{nodes:members.map(id=>({id:pId(id)})),pageInfo:{hasNextPage:false}}
});

function fetchFixture(collections,memberPages,requested,failures={}){
 return async(raw,options)=>{
  const url=new URL(raw);
  assert.equal(url.origin,origin);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  assert.equal(url.search,'?limit=250&page=1');
  requested.push(url.pathname);
  if(url.pathname==='/collections.json')return Response.json({collections});
  if(failures[url.pathname])return failures[url.pathname];
  assert(Object.hasOwn(memberPages,url.pathname),`Unexpected collection membership request: ${url.pathname}`);
  return Response.json({products:memberPages[url.pathname]});
 };
}

test('storefront collection audit checks only covered collections and separates excluded products from confirmed gaps',async()=>{
 const items=[
  sourceProduct(1,'present'),sourceProduct(2,'missing'),sourceProduct(3,'outside'),
  sourceProduct(4,'extra'),sourceProduct(5,'legacy-product')
 ];
 const collections=[sourceCollection(10,'owned'),sourceCollection(11,'legacy'),sourceCollection(12,'unselected')];
 const source={origin,products:items};
 const products={shop,products:[
  targetProduct(101,'present',1),targetProduct(102,'missing',2),targetProduct(104,'extra',4),targetProduct(105,'legacy-product',null)
 ]};
 const target={shop,collections:[
  targetCollection(110,'owned',10,[101,104]),targetCollection(111,'legacy',null),targetCollection(112,'merchant-only',null)
 ]};
 const requested=[];
 const result=await readStorefrontCollectionAudit(source,products,target,{
  productRows:compareStorefrontCatalogAudit(source,products).rows,
  fetcher:fetchFixture(collections,{
   '/collections/owned/products.json':[items[0],items[1],items[2],items[4]],
   '/collections/legacy/products.json':[items[0]]
  },requested)
 });
 assert.deepEqual(requested,['/collections.json','/collections/owned/products.json','/collections/legacy/products.json']);
 assert.deepEqual(result.counts,{source:3,destination:3,owned:1,legacy:1,ambiguous:0,destinationOnly:1,
  sourceOutsideFootprint:1,sourceUnresolved:0,matched:0,missingMembers:1,extraMembers:1,outsideFootprintMembers:1,
  membershipChecked:2,observedInScopePresent:1,observedInScopeAbsent:3,observedInScopeExtra:1});
 const [owned,legacy,extra]=result.rows.filter(row=>row.record==='collection');
 assert.equal(owned.membership_match,'different');
 assert.equal(owned.matched_member_count,1);
 assert.equal(owned.missing_member_count,1);
 assert.equal(owned.outside_footprint_count,1);
 assert.equal(owned.legacy_observed_diff_count,1);
 assert.equal(owned.image_byte_identity_match,'unverified');
 assert.equal(owned.online_store_publication_match,'matched');
 assert.equal(owned.public_destination_access_match,'unverified');
 assert.equal(legacy.membership_match,'unverified');
 assert.equal(legacy.missing_member_count,0);
 assert.equal(legacy.legacy_observed_diff_count,1);
 assert.equal(extra.match,'destination_only');
 assert(!result.rows.some(row=>row.source_handle==='outside'),'Outside sample stays a count');
 assert.deepEqual(result.rows.filter(row=>row.record==='collection_member'&&row.shopify_collection_id===cId(110))
  .map(row=>[row.source_handle,row.match,row.observed_membership]),[
   ['present','matched','present'],['missing','missing','absent'],['legacy-product','unverified','absent'],['extra','extra','extra']
  ]);
});

test('an inconsistent public member is unverified and cannot make another mapped product an extra member',async()=>{
 const product=sourceProduct(1,'one'),second=sourceProduct(2,'two');
 const source={origin,products:[product,second]};
 const native={shop,products:[targetProduct(101,'one',1),targetProduct(102,'two',2)]};
 const target={shop,collections:[targetCollection(110,'owned',10,[101,102])]};
 const result=await readStorefrontCollectionAudit(source,native,target,{
  fetcher:fetchFixture([sourceCollection(10,'owned')],{'/collections/owned/products.json':[product,{...second,id:900}]},[])
 });
 assert.equal(result.counts.extraMembers,0);
 assert.equal(result.counts.missingMembers,0);
 assert.equal(result.rows[0].membership_match,'unverified');
 assert.equal(result.rows[0].unverified_member_count,2);
});

test('exact linked membership matches even when additional public source products are outside the footprint',async()=>{
 const product=sourceProduct(1,'inside'),outside=sourceProduct(2,'outside');
 const result=await readStorefrontCollectionAudit({origin,products:[product,outside]},
  {shop,products:[targetProduct(101,'inside',1)]},{shop,collections:[targetCollection(110,'owned',10,[101])]},{
   fetcher:fetchFixture([sourceCollection(10,'owned')],{'/collections/owned/products.json':[product,outside]},[])
  });
 assert.equal(result.counts.matched,1);
 assert.equal(result.counts.missingMembers,0);
 assert.equal(result.counts.outsideFootprintMembers,1);
 assert.equal(result.rows[0].membership_match,'matched');
});

test('a capped product source compares only observed links and leaves whole membership and publication unverified',async()=>{
 const present=sourceProduct(1,'present'),absent=sourceProduct(2,'absent'),extra=sourceProduct(3,'extra');
 const source={origin,products:[present,absent,extra,sourceProduct(4,'source-only')],coverage:{complete:false,reason:'source_http',terminalStatus:400}};
 const native={shop,products:[
  targetProduct(101,'present',null),targetProduct(102,'absent',null),targetProduct(103,'extra',null),targetProduct(105,'unseen',null)
 ]};
 const target={shop,collections:[{...targetCollection(110,'legacy',null,[101,103,105]),publishedOnlineStore:false}]};
 const requested=[];
 const result=await readStorefrontCollectionAudit(source,native,target,{
  productRows:compareStorefrontCatalogAudit(source,native).rows,
  fetcher:fetchFixture([sourceCollection(10,'legacy')],{
   '/collections/legacy/products.json':[present,absent,source.products[3],sourceProduct(5,'unseen')]
  },requested),
 });
 assert.deepEqual(result.coverage,{productScope:'observed_product_links',sourceAccessStopped:false});
 assert.deepEqual(requested,['/collections.json','/collections/legacy/products.json']);
 assert.equal(result.counts.membershipChecked,1);
 assert.equal(result.counts.observedInScopePresent,1);
 assert.equal(result.counts.observedInScopeAbsent,1);
 assert.equal(result.counts.observedInScopeExtra,1);
 assert.equal(result.counts.missingMembers,0);
 assert.equal(result.counts.extraMembers,0);
 assert.equal(result.counts.outsideFootprintMembers,undefined);
 const [collection,...members]=result.rows;
 assert.equal(collection.membership_match,'unverified');
 assert.equal(collection.online_store_publication_match,'unverified');
 assert.equal(collection.shopify_online_store_published,'');
 assert.equal(collection.source_member_count,undefined);
 assert.equal(collection.shopify_member_count,undefined);
 assert.deepEqual(members.map(row=>[row.source_handle,row.match,row.observed_membership]),[
  ['present','unverified','present'],['absent','unverified','absent'],['extra','unverified','extra']
 ]);
});

test('a scoped source ID observed under a changed handle cannot establish an extra native member',async()=>{
 const mapped=sourceProduct(1,'observed');
 const source={origin,products:[mapped],coverage:{complete:false,reason:'page_limit'}};
 const result=await readStorefrontCollectionAudit(source,{shop,products:[targetProduct(101,'observed',1)]},
  {shop,collections:[targetCollection(110,'owned',10,[101])]},
  {fetcher:fetchFixture([sourceCollection(10,'owned')],{'/collections/owned/products.json':[sourceProduct(1,'renamed')]},[])});
 assert.equal(result.counts.observedInScopeExtra,0);
 assert.equal(result.rows[1].observed_membership,'unverified');
 assert(!result.rows.some(row=>row.source_handle==='renamed'));
});

for(const status of [403,429])test('HTTP '+status+' stops collection source requests immediately',async()=>{
 const source={origin,products:[]},native={shop,products:[]};
 const target={shop,collections:[targetCollection(110,'first',10),targetCollection(111,'second',11)]};
 const requested=[];
 const result=await readStorefrontCollectionAudit(source,native,target,{
  fetcher:fetchFixture([sourceCollection(10,'first'),sourceCollection(11,'second')],{},requested,{
   '/collections/first/products.json':new Response(null,{status,headers:{'Retry-After':'0'}})
  })
 });
 assert.deepEqual(requested,['/collections.json','/collections/first/products.json']);
 assert.deepEqual(result.rows.map(row=>[row.membership_evidence,row.membership_match]),[
  ['source_blocked','unverified'],['source_blocked','unverified']
 ]);
 assert.equal(result.counts.missingMembers,0);
 assert.equal(result.counts.membershipChecked,0);
 assert.deepEqual(result.coverage,{productScope:'catalog',sourceAccessStopped:true,terminalStatus:status});
});

test('a prior source access failure prevents starting collection reads',async()=>{
 const native={shop,products:[]},target={shop,collections:[]};
 for(const coverage of [
  {complete:false,reason:'source_http',terminalStatus:403},
  {complete:false,reason:'source_http',terminalStatus:429},
  {complete:false,reason:'source_network'},
 ]){
  await assert.rejects(readStorefrontCollectionAudit({origin,products:[],coverage},native,target,{
   fetcher:async()=>assert.fail('Collection reads must not start'),
  }),/accessible source/);
 }
});
