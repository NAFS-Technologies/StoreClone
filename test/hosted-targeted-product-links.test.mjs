import test from 'node:test';
import assert from 'node:assert/strict';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyProductLinks,parseProductLinkIds,previewProductLinks} from '../shopify-hosted/extensions/targeted-product-links/src/targeted-product-links.js';

const origin='https://link-fixture.example.com';
const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'link-fixture.myshopify.com',currencyCode:'BDT'};
const appId='gid://shopify/AppInstallation/1';
const gid=(kind,id)=>`gid://shopify/${kind}/${id}`;
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const marker=id=>JSON.stringify([origin,'woo:'+id]);
const selectedStatuses=report=>report.results.map(({sourceId,status})=>[sourceId,status]);

function fixture(){
 const simple=id=>({id,type:'simple',status:'publish',slug:'fixture-'+id,name:'Product '+id,sku:'LINK-'+id});
 const variation={id:111,sku:'LINK-11',global_unique_id:'036000291452',attributes:[{id:1,name:'Color',option:'Rose'}]};
 const variations=[variation];
 const parents=[{...simple(11),type:'variable',variations:[111],attributes:[{id:1,name:'Color',variation:true}]},simple(22),
  {...simple(77),type:'grouped'}];
 const destinations=parents.slice(0,2).map(source=>({
  id:gid('Product',source.id),handle:source.slug,title:source.name,updatedAt:'before',status:'DRAFT',metafield:null,
  options:[{id:gid('ProductOption',source.id),name:source.id===11?'Color':'Title'}],
  variants:page([{id:gid('ProductVariant',source.id),sku:source.sku,price:'8.00',barcode:source.id===11?variation.global_unique_id:null,
   selectedOptions:[source.id===11?{name:'Color',value:'Rose'}:{name:'Title',value:'Default Title'}]}]),
 }));
 const [first,second]=destinations;
 const state={shop:{...shop},scopes:['write_products'],unsolicited:false,skuCollision:false};
 const includes=[],mutations=[],links=[],reads=[];
 let lock=null,revision=0;
 const fetcher=async(input,options)=>{
  const url=new URL(input),params=url.searchParams;
  assert.equal(url.origin,origin);
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.equal(options.credentials,'omit');
  assert.equal(params.get('page'),'1');
  let rows;
  if(url.pathname==='/wp-json/wc/v3/products'){
   assert.equal(params.get('per_page'),'100');
   assert.equal(params.get('orderby'),'id');
   assert.equal(params.get('order'),'asc');
   const include=params.get('include');
   assert.match(include,/^\d+(?:,\d+)*$/);
   const ids=include.split(',').map(Number);
   includes.push(ids);
   rows=parents.filter(row=>ids.includes(row.id));
   if(state.unsolicited)rows.push(simple(88));
  }else{
   assert.equal(url.pathname,'/wp-json/wc/v3/products/11/variations');
   rows=variations;
  }
  return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Number(!!rows.length))}});
 };
 const query=async(document,variables)=>{
  if(document.startsWith('mutation '))mutations.push(document.match(/^mutation (\w+)/)[1]);
  if(document.startsWith('query HistoryPermissions'))return {shop:{...state.shop},currentAppInstallation:{accessScopes:state.scopes.map(handle=>({handle}))}};
  if(document.startsWith('query ProductHandles'))return {products:page(structuredClone(destinations))};
  if(document.startsWith('query CutoverProduct')){
   if(state.productError)throw Error(state.productError);
   const product=destinations.find(row=>row.id===variables.id);
   reads.push([variables.id,product?.metafield?.value??null]);
   return {product:structuredClone(product??null)};
  }
  if(document.startsWith('query StoreCloneLinkSkus')){
   const variants=destinations.flatMap(row=>row.variants.nodes).filter(row=>variables.q==='sku:'+JSON.stringify(row.sku));
   if(state.skuCollision&&variants[0]?.sku==='LINK-11')variants.push({...variants[0],id:gid('ProductVariant',991)});
   return {productVariants:page(variants)};
  }
  if(document.startsWith('query StoreCloneVariantIdentifiers')){
   assert.equal(variables.q,'barcode:"036000291452"');
   return {productVariants:page(first.variants.nodes)};
  }
  if(document.startsWith('query ReadAppField')&&variables.key==='history_pending_v1')
   return {currentAppInstallation:{id:appId,metafield:lock}};
  if(document.startsWith('mutation WriteAppField')&&variables.fields[0].key==='history_pending_v1'){
   const [field]=variables.fields;
   assert.equal(field.ownerId,appId);
   assert.equal(field.compareDigest,lock?.compareDigest??null);
   lock={value:field.value,compareDigest:String(++revision)};
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(document.startsWith('mutation StoreCloneLinkSource')){
   const [field]=variables.fields;
   const product=destinations.find(row=>row.id===field.ownerId);
   assert.equal(product.metafield,null);
   const sourceId=Number(product.id.split('/').at(-1));
   assert.deepEqual(variables.fields,[{ownerId:product.id,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:marker(sourceId)}]);
   assert.equal(JSON.parse(lock.value).pending?.entity,'product_links');
   product.metafield={value:field.value};
   product.updatedAt='after';
   links.push(field);
   return {metafieldsSet:{metafields:[product.metafield],userErrors:[]}};
  }
  assert.fail('Unexpected Shopify operation '+document);
 };
 const preview=(productIds=[11,22,77,99],options={})=>previewProductLinks(conn,{productIds,fetcher,query,...options});
 const apply=(plan,sourceIds=[11],options={})=>applyProductLinks(plan,conn,{sourceIds,confirmed:true,fetcher,query,...options});
 return {preview,apply,state,parents,variation,variations,first,second,includes,mutations,links,reads};
}

test('product-link IDs accept a bounded unique set of positive ASCII safe integers',()=>{
 assert.deepEqual(parseProductLinkIds(' 22, 77\n11 99 '),[11,22,77,99]);
 assert.deepEqual(parseProductLinkIds('9007199254740991'),[Number.MAX_SAFE_INTEGER]);
 const boundary=Array.from({length:25},(_,i)=>i+1);
 assert.deepEqual(parseProductLinkIds(boundary.toReversed().join(',')),boundary);
 for(const invalid of ['', ' ', '0', '-1', '+1', '1.5', '1e2', '১', '9007199254740992','11 11', [...boundary,26].join(' ')])
  assert.throws(()=>parseProductLinkIds(invalid),undefined,JSON.stringify(invalid));
});

test('selected product linking uses exact Woo IDs and verifies a single conditional marker write',async()=>{
 const {preview,apply,first,second,includes,mutations,links,reads}=fixture();
 const plan=await preview();
 assert.deepEqual(plan.rows.map(({sourceId,status})=>[sourceId,status]),[[11,'ready'],[22,'ready'],[77,'review'],[99,'review']]);
 assert.match(plan.rows[0].label,/Product 11/);
 assert.deepEqual(plan.rows.slice(2).map(row=>row.reason),['source_unsupported','source_unavailable']);
 assert.deepEqual(includes,[[11,22,77,99]]);
 assert.deepEqual(mutations,[]);
 await assert.rejects(apply(plan,[11],{confirmed:false}));
 for(const invalid of [[],[77],[99],[111],[11,11]])await assert.rejects(apply(plan,invalid));
 assert.deepEqual(await apply(plan,[11],{stop:()=>true}),{results:[],stopped:true});
 assert.deepEqual(mutations,[]);

 const result=await apply(plan);
 assert.deepEqual(selectedStatuses(result),[[11,'linked']]);
 assert.equal(result.stopped,false);
 assert.equal(first.metafield?.value,marker(11));
 assert.equal(first.variants.nodes[0].price,'8.00');
 assert.equal(first.status,'DRAFT');
 assert.equal(second.metafield,null);
 assert.deepEqual(reads.at(-1),[first.id,marker(11)]);
 assert.ok(includes.every(ids=>ids.length===4&&ids.join(',')==='11,22,77,99'));
 assert.ok(includes.length>1);

 assert.deepEqual(selectedStatuses(await apply(plan)),[[11,'already_linked']]);
 assert.equal(links.length,1);
 assert.equal((await preview()).rows[0].status,'linked');
 assert.equal(links.length,1);
});

test('unexpected Woo products reject preview before any mutation',async()=>{
 const {preview,state,mutations}=fixture();
 state.unsolicited=true;
 await assert.rejects(preview([11,22]));
 assert.deepEqual(mutations,[]);
});

test('stale Woo parents, variations, Shopify destination, scope, or catalog mapping reject apply',async()=>{
 const cases=[
  ['Woo parent',f=>{f.parents[0].name='Changed after preview'}],
  ['Woo variation',f=>{f.variation.attributes[0].option='Other color'}],
  ['Shopify destination',f=>{f.state.shop.myshopifyDomain='changed.myshopify.com'}],
  ['Shopify scope',f=>{f.state.scopes=['read_products']}],
  ['Shopify catalog mapping',f=>{f.second.metafield={value:marker(11)}}],
 ];
 for(const [description,change] of cases){
  const f=fixture();
  const plan=await f.preview();
  change(f);
  await assert.rejects(f.apply(plan),undefined,description);
  assert.deepEqual(f.mutations,[],description);
  assert.equal(f.first.metafield,null,description);
 }
});

test('conflicting existing marker and SKU ownership are held without modifying products',async()=>{
 const f=fixture();
 f.state.skuCollision=true;
 assert.equal((await f.preview()).rows[0].reason,'match_unverified');
 f.state.skuCollision=false;
 const plan=await f.preview();
 f.first.metafield={value:marker(333)};
 assert.deepEqual(selectedStatuses(await f.apply(plan)),[[11,'review']]);
 assert.equal(f.first.metafield.value,marker(333));
 assert.equal(f.second.metafield,null);
 assert.deepEqual(f.links,[]);
 assert.equal((await f.preview()).rows[0].reason,'source_identity_conflict');
});

test('product link preview exposes verified blockers and sanitizes ambiguous or unknown failures',async()=>{
 const cases=[
  ['shopify_product_missing',f=>{f.parents[0].slug='unmapped-handle'}],
  ['shopify_variant_limit',f=>{f.first.variants.pageInfo.hasNextPage=true}],
  ['variant_structure_mismatch',f=>{f.parents[0].variations=[111,112]}],
  ['variant_options_mismatch',f=>{f.variation.attributes[0].option='Other color'}],
  ['variant_sku_unverified',f=>{f.first.variants.nodes[0].sku='OTHER'}],
  ['source_sku_duplicate',f=>{
   f.parents[0].variations.push(112);
   f.variations.push({...f.variation,id:112});
   f.first.variants.nodes.push({...f.first.variants.nodes[0],id:gid('ProductVariant',12),sku:'OTHER'});
  }],
  ['source_variant_unsupported',f=>{f.variation.downloadable=true}],
  ['source_option_unverified',f=>{f.variation.attributes[0].option=''}],
  ['match_unverified',f=>{f.first.title='Different title'}],
  ['match_unverified',f=>{f.state.productError='private-backend-detail'}],
 ];
 for(const [reason,change] of cases){
  const f=fixture();
  change(f);
  const preview=await f.preview([11]);
  assert.deepEqual([preview.rows[0].status,preview.rows[0].reason],['review',reason]);
  assert.doesNotMatch(JSON.stringify(preview),/private-backend-detail/);
  assert.deepEqual(f.mutations,[]);
 }
});

test('product link preview reports when multiple WooCommerce products resolve to one Shopify target',async()=>{
 const f=fixture();
 f.parents.push({...f.parents[1],id:44});
 const preview=await f.preview([22,44]);
 assert.deepEqual(preview.rows.map(row=>[row.sourceId,row.status,row.reason]),
  [[22,'review','target_conflict'],[44,'review','target_conflict']]);
 await assert.rejects(f.apply(preview,[22]),/Choose verified products/);
 assert.deepEqual(f.mutations,[]);
});
