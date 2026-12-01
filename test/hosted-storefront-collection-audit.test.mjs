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
  sourceOutsideFootprint:1,sourceUnresolved:0,matched:0,missingMembers:1,extraMembers:1,outsideFootprintMembers:1});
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

test('a storefront retry-after stops later source membership requests and keeps their status unverified',async()=>{
 const source={origin,products:[]},native={shop,products:[]};
 const target={shop,collections:[targetCollection(110,'first',10),targetCollection(111,'second',11)]};
 const requested=[];
 const result=await readStorefrontCollectionAudit(source,native,target,{
  fetcher:fetchFixture([sourceCollection(10,'first'),sourceCollection(11,'second')],{},requested,{
   '/collections/first/products.json':new Response(null,{status:429,headers:{'Retry-After':'120'}})
  })
 });
 assert.deepEqual(requested,['/collections.json','/collections/first/products.json']);
 assert.deepEqual(result.rows.map(row=>[row.membership_evidence,row.membership_match]),[
  ['source_blocked','unverified'],['source_blocked','unverified']
 ]);
 assert.equal(result.counts.missingMembers,0);
});
