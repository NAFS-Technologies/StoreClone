import test from 'node:test';
import assert from 'node:assert/strict';
import {readStorefrontCatalogAudit,compareStorefrontCatalogAudit} from '../shopify-hosted/extensions/catalog-audit/src/storefront-catalog-audit.js';

const origin='https://catalog.example.com';
const shop={id:'gid://shopify/Shop/5',myshopifyDomain:'gear-shop.myshopify.com',currencyCode:'BDT',name:'Gear and Go'};
const media=(nodes=[])=>({nodes,pageInfo:{hasNextPage:false}});
const publicImage='https://cdn.shopify.com/s/files/pimage.jpg?v=123';
const published='2026-01-01T12:00:00Z';
const sku='shared-SKU';
const row=(id,patch={})=>({
 id,sku,barcode:'12345678',option1:'Black',price:'20.00',compare_at_price:'25',
 taxable:true,requires_shipping:true,available:true,featured_image:{id:80},...patch
});
const product=(id,handle,patch={})=>({
 id,handle,title:'Original title',body_html:'<p>Visible <a href="/">body</a></p>',vendor:'Brand',
 product_type:'Accessory',tags:'beta, alpha',published_at:published,options:[{name:'Color'}],
 images:[{id:80,src:publicImage,alt:'Side view'}],variants:[row(id+100)],...patch
});
const nativeVariant=(id,patch={})=>({
 id:'gid://shopify/ProductVariant/'+id,sku,barcode:'12345678',price:'20.0',compareAtPrice:'25.00',
 taxable:true,selectedOptions:[{name:'Color',value:'Black'}],availableForSale:true,inventoryItem:{tracked:false,requiresShipping:true},
 media:media([{id:'gid://shopify/MediaImage/10',mediaContentType:'IMAGE',status:'READY',alt:'Side view',image:{url:publicImage}}]),...patch
});
const native=(id,handle,owner,patch={})=>({
 id:'gid://shopify/Product/'+id,handle,metafield:owner===null?null:{value:JSON.stringify(owner)},title:'Original title',
 descriptionHtml:'<p>Visible body</p>',vendor:'Brand',productType:'Accessory',tags:['alpha','beta'],status:'ACTIVE',
 publishedAt:published,onlineStoreUrl:null,options:[{name:'Color',position:1,optionValues:[{name:'Black'}]}],
 media:media([{id:'gid://shopify/MediaImage/10',mediaContentType:'IMAGE',status:'READY',alt:'Side view',image:{url:publicImage}},
  {id:'gid://shopify/Video/10',mediaContentType:'VIDEO',status:'READY'}]),
 variants:[nativeVariant(id+1000)],...patch
});
const source=(products,currency='')=>({origin,currency,products});
const destination=products=>({shop,products});
const firstPage=Array.from({length:250},(_,i)=>product(i+1,'item-'+(i+1)));

test('public storefront census uses only the anonymous product listing and honors rate limits',async()=>{
 const progress=[];
 const found=await readStorefrontCatalogAudit(origin,{sourceCurrency:'GBP',onProgress:event=>progress.push(event),fetcher:async(raw,options)=>{
  const url=new URL(raw);
  assert.equal(url.origin,origin);assert.equal(url.pathname,'/products.json');
  assert.equal(url.search,'?limit=250&page=1');
  assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert(options.signal);
  return Response.json({products:[product(1,'one')]});
 }});
 assert.deepEqual(found.counts,{products:1,publicPages:1});
 assert.deepEqual(found.coverage,{complete:true,mode:'offset'});
 assert.equal(found.currency,'GBP');
 assert.deepEqual(progress,[{phase:'source',kind:'storefront-page',done:1}]);
 let limited=0;
 await assert.rejects(readStorefrontCatalogAudit(origin,{fetcher:async()=>{
  limited++;
  return new Response(null,{status:429,headers:{'Retry-After':'0'}});
 }}),Error);
 assert.equal(limited,1);
 await assert.rejects(readStorefrontCatalogAudit(origin+'/products/one',{fetcher:()=>assert.fail('Root validation must stop the read')}),/root URL/);
});

test('a terminal HTTP error preserves the validated prefix without guessing the remaining products',async()=>{
 const requested=[],progress=[];
 const census=await readStorefrontCatalogAudit(origin,{onProgress:event=>progress.push(event.done),fetcher:async raw=>{
  const query=new URL(raw).search;
  requested.push(query);
  return query==='?limit=250&page=1'?Response.json({products:firstPage}):new Response(null,{status:400});
 }});
 assert.deepEqual(requested,['?limit=250&page=1','?limit=250&page=2']);
 assert.deepEqual(progress,[1]);
 assert.deepEqual(census.counts,{products:250,publicPages:1});
 assert.deepEqual(census.coverage,{complete:false,mode:'offset',reason:'source_http',terminalStatus:400});
 const result=compareStorefrontCatalogAudit(census,destination([
  native(1,'item-1',[origin,'1']),
  native(2,'item-2',[origin,'350']), // Its handle collides with a different observed product.
  native(3,'unseen-legacy',null),
  native(4,'duplicate-owner-a',[origin,'500']),
  native(5,'duplicate-owner-b',[origin,'500']),
 ]));
 assert.equal(result.counts.owned,1);
 assert.equal(result.counts.unobserved,2);
 assert.equal(result.counts.ambiguous,2);
 assert.equal(result.counts.destinationOnly,0);
 assert.deepEqual(result.rows.slice(2,6).map(({ownership,match})=>[ownership,match]),
  Array.from({length:4},()=>['source_unobserved','unverified']));
});

test('a repeated record excludes the entire rejected page from the retained source prefix',async()=>{
 const census=await readStorefrontCatalogAudit(origin,{fetcher:async raw=>Response.json({
  products:new URL(raw).searchParams.get('page')==='1'?firstPage:[product(251,'new-record'),firstPage[0]],
 })});
 assert.deepEqual(census.coverage,{complete:false,mode:'offset',reason:'repeated_record'});
 assert.equal(census.products.length,250);
 assert.ok(!census.products.some(row=>row.handle==='new-record'));
});

test('a browser network failure preserves source evidence and stops further requests',async()=>{
 let attempts=0;
 const census=await readStorefrontCatalogAudit(origin,{fetcher:async raw=>{
  if(new URL(raw).searchParams.get('page')==='1')return Response.json({products:firstPage});
  attempts++;
  throw TypeError('Failed to fetch');
 }});
 assert.equal(attempts,1);
 assert.deepEqual(census.counts,{products:250,publicPages:1});
 assert.deepEqual(census.coverage,{complete:false,mode:'offset',reason:'source_network'});
});

test('storefront audit shows exact markers, legacy handles, conflicts and destination-only rows independently',()=>{
 const publicRows=[product(1,'copied'),product(2,'legacy'),product(3,'held'),product(4,'outside')];
 const nativeRows=[
  native(1,'copied',[origin,'1']),
  native(2,'legacy',null),
  native(3,'held',['https://other.example.com','3']),
  native(4,'merchant-only',null)
 ];
 const result=compareStorefrontCatalogAudit(source(publicRows,'GBP'),destination(nativeRows));
 assert.deepEqual(result.counts,{source:4,destination:4,sourceOutsideFootprint:1,sourceUnresolved:1,owned:1,
  legacy:1,ambiguous:1,destinationOnly:1,matched:0,variants:4,destinationVariants:4});
 const [copied,actual,legacy,legacyVariant,held,,extra]=result.rows;
 assert.equal(copied.ownership,'source_marker');
 assert.equal(copied.raw_description_match,'different');
 assert.equal(copied.import_description_match,'matched');
 assert.equal(copied.online_store_publication_match,'unverified');
 assert.equal(copied.shopify_video_count,1);
 assert.equal(copied.video_parity_match,'unverified');
 assert.equal(copied.image_url_match,'matched');
 assert.equal(copied.image_byte_identity_match,'unverified');
 assert.equal(actual.pairing,'options_and_sku');
 assert.equal(actual.price_match,'unverified');
 assert.equal(actual.compare_at_match,'unverified');
 assert.equal(actual.shipping_match,'matched');
 assert.equal(actual.source_inventory_tracking_match,'unverified');
 assert.equal(actual.source_stock_quantity_match,'unverified');
 assert.equal(legacy.ownership,'legacy_handle');
 assert.equal(legacyVariant.shopify_variant_id,nativeRows[1].variants[0].id);
 assert.equal(held.match,'ambiguous');
 assert.equal(extra.match,'destination_only');
});

test('storefront export compares supplied same-currency prices and isolates an image copy from source URL evidence',()=>{
 const raw=product(1,'one');
 const target=native(1,'one',[origin,'1'],{
  onlineStoreUrl:'https://gear-shop.example.com/products/one',
  media:media([{id:'gid://shopify/MediaImage/65',mediaContentType:'IMAGE',status:'READY',alt:'Side view',
   image:{url:'https://cdn.shopify.com/s/files/another-asset.jpg'}}])
 });
 const result=compareStorefrontCatalogAudit(source([raw],'BDT'),destination([target]));
 const [productRow,variantRow]=result.rows;
 assert.equal(productRow.image_count_match,'matched');
 assert.equal(productRow.ordered_image_alt_values_match,'matched');
 assert.equal(productRow.image_url_match,'unverified');
 assert.equal(productRow.image_byte_identity_match,'unverified');
 assert.equal(productRow.source_currency_evidence,'supplied');
 assert.equal(productRow.online_store_publication_match,'matched');
 assert.equal(productRow.public_destination_access_match,'unverified');
 assert.equal(variantRow.price_match,'matched');
 assert.equal(variantRow.compare_at_match,'matched');
});

test('storefront publication uses the native partition and leaves anonymous access unverified',()=>{
 const raw=product(1,'one');
 const target=native(1,'one',[origin,'1'],{publishedOnlineStore:true,onlineStoreUrl:null});
 const read=()=>compareStorefrontCatalogAudit(source([raw],'BDT'),destination([target])).rows[0];
 assert.equal(read().online_store_publication_match,'matched');
 assert.equal(read().public_destination_access_match,'unverified');
 target.publishedOnlineStore=false;
 target.onlineStoreUrl='https://gear-shop.example.com/products/one';
 assert.equal(read().online_store_publication_match,'different');
});

test('storefront audit never picks between conflicting same-product option and SKU targets',()=>{
 const raw=product(1,'one',{variants:[row(100,{sku:'A'}),row(101,{sku:'B',option1:'Blue'})]});
 const target=native(1,'one',[origin,'1'],{variants:[
  nativeVariant(1000,{sku:'B'}),nativeVariant(1001,{sku:'A',selectedOptions:[{name:'Color',value:'Blue'}]})
 ]});
 const report=compareStorefrontCatalogAudit(source([raw],'BDT'),destination([target]));
 assert.equal(report.rows[0].match,'ambiguous');
 assert.deepEqual(report.rows.slice(1,3).map(row=>[row.pairing,row.shopify_variant_id]),[['ambiguous',''],['ambiguous','']]);
 assert.equal(report.rows.slice(3).every(row=>row.match==='ambiguous'),true);
 const duplicateOwner=compareStorefrontCatalogAudit(source([raw]),destination([target,native(2,'rewritten',[origin,'1'])]));
 assert.equal(duplicateOwner.counts.owned,0);
 assert.equal(duplicateOwner.counts.ambiguous,2);
 assert.equal(duplicateOwner.counts.sourceOutsideFootprint,0);
});
