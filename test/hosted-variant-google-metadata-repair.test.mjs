import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyProductMetadata,previewProductMetadata} from '../shopify-hosted/extensions/targeted-product-links/src/product-metadata-repair.js';

const conn=connection('https://variant-metadata.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const fieldKey='google_variant_attributes';
const key='google_product_attributes';
const sourceId='81:811';
const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const shop={id:gid('Shop',1),myshopifyDomain:'variant-metadata.myshopify.com'};
const installation=gid('AppInstallation',2);
const productId=gid('Product',1081);
const variantId=gid('ProductVariant',1811);
const date='2026-12-06T01:00:00';
const sku='FIXTURE-LARGE';
const google={mpn:'MODEL-811',gtin:'0012345678905'};
const json=value=>({type:'json',value:JSON.stringify(value)});
const ownerMarker=id=>({value:JSON.stringify([conn.url,`woo:${id}`])});
const page=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});
const wooPage=rows=>Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':rows.length?'1':'0'}});

function fixture(){
 const parent={id:81,status:'publish',slug:'fixture-product',name:'Fixture product',type:'variable',weight:'12',
  date_modified_gmt:date,attributes:[{id:9,name:'Size',variation:true,options:['Large','Small']}],variations:[811]};
 const variation={id:811,parent_id:81,status:'publish',sku,date_modified_gmt:date,regular_price:'10.00',price:'10.00',
  weight:'',virtual:false,downloadable:false,
  attributes:[{id:9,name:'Size',option:'Large'}],meta_data:[
   {key:'_wc_gla_mpn',value:google.mpn},{key:'_wc_gla_gtin',value:google.gtin},
   {key:'_wc_gla_sync_status',value:'Private plugin state'},
  ]};
 const product={id:productId,handle:'fixture-product',status:'ACTIVE',metafield:ownerMarker(81),productMetadata:json({mpn:'Parent unchanged'})};
 const variant={id:variantId,sku,selectedOptions:[{name:'Size',value:'Large'}],product,productMetadata:null,barcode:'Native barcode stays',
  price:'10.00',compareAtPrice:null,inventoryPolicy:'DENY',inventoryQuantity:4,barcodes:page([{value:'Native barcode stays'}]),
  inventoryItem:{id:gid('InventoryItem',2811),requiresShipping:true,
   tracked:true,measurement:{weight:{unit:'KILOGRAMS',value:0}},variants:page([{id:variantId}])}};
 const writes=[],calls=[],reads=[];
 const m={parent,variation,product,variant,writes,calls,reads};
 const query=async(document,variables,options)=>{
  const op=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(op);
  if(op==='StoreCloneProductMetadataScope')return {shop,currentAppInstallation:{id:installation,accessScopes:[{handle:'write_products'},{handle:'write_inventory'}]}};
  if(op==='ProductHandles'||op==='StoreCloneOrderCatalog')return {shop,products:page([structuredClone(product)])};
  if(op==='StoreCloneVariantMetadataOwners'){
   const owners=m.shopifySkuDuplicate?[variant,{...variant,id:gid('ProductVariant',1822)}]:[variant];
   return {shop,currentAppInstallation:{id:installation},productVariants:page(structuredClone(owners))};
  }
  if(op==='StoreCloneVariantMetadataTargets'){
   assert.deepEqual(variables.ids,[variantId]);
   assert.equal(variables.key,key);
   return {shop,nodes:[structuredClone(variant)]};
  }
  if(op==='StoreCloneVariantWeightTargets'){
   assert.deepEqual(variables.ids,[variantId]);
   if(m.takeClaim&&m.lock){
    const locked=JSON.parse(m.lock.value);
    m.lock={value:JSON.stringify({...locked,pending:{...locked.pending,token:'a'.repeat(64)}}),compareDigest:'another-owner'};
   }
   return {nodes:[structuredClone(variant)]};
  }
  if(op==='ReadAppField'){
   assert.equal(variables.key,'history_pending_v1');
   m.onLockRead?.();
   return {currentAppInstallation:{id:installation,metafield:m.lock??null}};
  }
  if(op==='WriteAppField'){
   const [field]=variables.fields;
   assert.equal(field.compareDigest,m.lock?.compareDigest??null);
   m.lock={value:field.value,compareDigest:`lock-${calls.length}`};
   return {metafieldsSet:{metafields:[{compareDigest:m.lock.compareDigest}],userErrors:[]}};
  }
  if(op==='StoreCloneFillVariantWeights'){
   assert.equal(options?.retryThrottles,false);
   assert.equal(JSON.parse(m.lock?.value).pending.entity,'product_updates');
   assert.equal(variables.productId,productId);
   writes.push(structuredClone(variables.variants));
   const [patch]=variables.variants;
   assert.deepEqual(patch,{id:variantId,inventoryItem:{measurement:{weight:{unit:'GRAMS',value:12}}}});
   if(!m.noMutationOutcome)variant.inventoryItem.measurement.weight=patch.inventoryItem.measurement.weight;
   if(m.lostResponse)throw Error('Transport lost the accepted weight response');
   return {productVariantsBulkUpdate:{productVariants:[{id:variantId}],userErrors:[]}};
  }
  if(op==='StoreCloneSaveProductMetadata'){
   const {fields}=variables;
   assert.equal(options?.retryThrottles,false);
   assert.equal(variant.productMetadata,null);
   writes.push(structuredClone(fields));
   const [{ownerId,namespace,key,type,value}]=fields;
   variant.productMetadata={type,value};
   if(m.lostResponse)throw Error('Transport lost the accepted variant write response');
   return {metafieldsSet:{metafields:[{owner:{id:ownerId},namespace,key,type,value}],userErrors:[]}};
  }
  assert.fail('Unexpected Shopify operation '+op);
 };
 const fetcher=async(url,init)=>{
  const target=new URL(url);
  assert.equal(target.origin,conn.url);
  assert.equal(init.method,'GET');
  assert.equal(init.cache,'no-store');
  assert.equal(init.redirect,'error');
  reads.push({path:target.pathname,params:Object.fromEntries(target.searchParams)});
  if(target.pathname==='/wp-json/wc/v3/settings/products/woocommerce_weight_unit'){
   return Response.json({id:'woocommerce_weight_unit',value:m.unit??'g'});
  }
  if(target.pathname==='/wp-json/wc/v3/products'&&target.searchParams.has('sku')){
   assert.equal(target.searchParams.get('sku'),sku);
   assert.equal(target.searchParams.get('status'),'any');
   assert.equal(target.searchParams.get('context'),'edit');
   const owner={id:variation.id,parent_id:parent.id,sku:variation.sku};
   return wooPage(m.wooSkuDuplicate?[owner,{...owner,id:912,parent_id:91}]:[owner]);
  }
  if(target.pathname==='/wp-json/wc/v3/products'){
   assert.equal(target.searchParams.get('include'),String(parent.id));
   assert.equal(target.searchParams.get('context'),'edit');
   return wooPage([parent]);
  }
  if(target.pathname==='/wp-json/wc/v3/products/81/variations'){
   assert.equal(target.searchParams.get('context'),'edit');
   return wooPage([variation]);
  }
  assert.fail('Unexpected WooCommerce endpoint '+target.pathname);
 };
 return Object.assign(m,{
  preview:(options={})=>previewProductMetadata(conn,{fieldKey,sourceIds:[sourceId],query,fetcher,...options}),
  apply:(preview,options={})=>applyProductMetadata(preview,conn,{fieldKey,sourceIds:[sourceId],confirmed:true,query,fetcher,...options}),
 });
}

test('exact physical variant weight fills an empty native value, then replays present',async()=>{
 const m=fixture(),options={fieldKey:'shipping_weight'},before=structuredClone(m.variant);
 const preview=await m.preview(options),[row]=preview.rows;
 assert.equal(row.status,'ready');
 assert.deepEqual(row.value,{unit:'GRAMS',value:12});
 assert.deepEqual(row.currentWeight,{unit:'KILOGRAMS',value:0});
 assert.equal(m.writes.length,0);
 const result=await m.apply(preview,options);
 assert.equal(result.rows[0].status,'saved');
 before.inventoryItem.measurement.weight={unit:'GRAMS',value:12};
 assert.deepEqual(m.variant,before);
 assert.equal(JSON.parse(m.lock.value).pending,null);
 assert.equal((await m.preview(options)).rows[0].status,'present');
 assert.equal(m.writes.length,1);
});

test('variant weight holds an existing positive value and source drift, then settles a lost response by readback',async()=>{
 const options={fieldKey:'shipping_weight'},m=fixture();
 m.variant.inventoryItem.measurement.weight={unit:'GRAMS',value:15};
 assert.equal((await m.preview(options)).rows[0].status,'held');
 m.variant.inventoryItem.measurement.weight={unit:'KILOGRAMS',value:0};
 let preview=await m.preview(options);
 m.parent.weight='13';
 await assert.rejects(m.apply(preview,options),/changed|fresh preview/i);
 assert.equal(m.writes.length,0);
 m.parent.weight='12';
 preview=await m.preview(options);
 m.lostResponse=true;
 assert.equal((await m.apply(preview,options)).rows[0].status,'saved');
 assert.equal(m.writes.length,1);
 assert.equal(JSON.parse(m.lock.value).pending,null);
 assert.equal((await m.preview(options)).rows[0].status,'present');
});

test('variant weight never uses a contested claim or a shipping-disabled or shared inventory item',async()=>{
 const options={fieldKey:'shipping_weight'},m=fixture();
 m.variant.inventoryItem.requiresShipping=false;
 assert.equal((await m.preview(options)).rows[0].status,'held');
 m.variant.inventoryItem.requiresShipping=true;
 m.variant.inventoryItem.variants.nodes.push({id:gid('ProductVariant',1812)});
 assert.equal((await m.preview(options)).rows[0].status,'held');
 m.variant.inventoryItem.variants.nodes.pop();
 const preview=await m.preview(options);
 m.takeClaim=true;
 await assert.rejects(m.apply(preview,options),/claim|pending|another/i);
 assert.equal(m.writes.length,0);
 assert.equal(m.lock.compareDigest,'another-owner');
});

test('a missing transport response without the intended native weight retains the pending claim',async()=>{
 const m=fixture(),options={fieldKey:'shipping_weight'},preview=await m.preview(options);
 m.lostResponse=true;
 m.noMutationOutcome=true;
 await assert.rejects(m.apply(preview,options),/could not verify|fresh preview/i);
 assert.equal(m.writes.length,1);
 assert.equal(JSON.parse(m.lock.value).pending.entity,'product_updates');
});

test('exact linked variant Google metadata fills the chosen variant with CAS absence and replays present',async()=>{
 const m=fixture(),before=structuredClone(m.variant);
 const preview=await m.preview();
 const [ready]=preview.rows;
 assert.deepEqual({sourceId:ready.sourceId,shopifyProductId:ready.shopifyProductId,shopifyVariantId:ready.shopifyVariantId,status:ready.status},
  {sourceId,shopifyProductId:productId,shopifyVariantId:variantId,status:'ready'});
 assert.deepEqual(JSON.parse(ready.value),google);
 assert.deepEqual(m.writes,[]);
 const result=await m.apply(preview);
 assert.equal(result.rows[0].status,'saved');
 const [[{value,...field}]]=m.writes;
 assert.deepEqual(field,{ownerId:variantId,namespace:'woocommerce',key,type:'json',compareDigest:null});
 assert.deepEqual(JSON.parse(value),google);
 assert.deepEqual(m.variant,{...before,productMetadata:{type:'json',value}});
 const fresh=await m.preview();
 assert.equal(fresh.rows[0].status,'present');
 assert.equal(m.writes.length,1);
});

test('variant Google preview holds duplicate SKU owners, different options, and an existing different value',async t=>{
 for(const [name,alter] of [
  ['duplicate Woo SKU',m=>{m.wooSkuDuplicate=true;}],
  ['duplicate Shopify SKU',m=>{m.shopifySkuDuplicate=true;}],
  ['different Shopify selected options',m=>{m.variant.selectedOptions[0].value='Small';}],
  ['conflicting variant metadata',m=>{m.variant.productMetadata=json({mpn:'Merchant selection'});}],
 ])await t.test(name,async()=>{
  const m=fixture();
  alter(m);
  const preview=await m.preview();
  assert.equal(preview.rows[0].status,'held');
  await assert.rejects(m.apply(preview));
  assert.deepEqual(m.writes,[]);
 });
});

test('variant Google apply rejects missing confirmation and fresh owner or source drift before the write',async t=>{
 for(const [name,alter,options] of [
  ['missing confirmation',()=>{},{confirmed:false}],
  ['changed Shopify parent ownership',m=>{m.product.metafield=ownerMarker(92);}],
  ['changed Woo variant metadata at the same timestamp',m=>{m.variation.meta_data[0].value='NEW-MODEL';}],
 ])await t.test(name,async()=>{
  const m=fixture(),preview=await m.preview();
  assert.equal(preview.rows[0].status,'ready');
  alter(m);
  await assert.rejects(m.apply(preview,options));
  assert.deepEqual(m.writes,[]);
 });
});

test('variant Google apply stops if a second Shopify SKU owner appears during the history check',async()=>{
 const m=fixture(),preview=await m.preview();
 assert.equal(preview.rows[0].status,'ready');
 m.onLockRead=()=>{m.shopifySkuDuplicate=true;};
 await assert.rejects(m.apply(preview));
 assert.deepEqual(m.writes,[]);
});

test('variant Google metadata never resubmits an accepted write with a lost response',async()=>{
 const m=fixture(),preview=await m.preview();
 m.lostResponse=true;
 await assert.rejects(m.apply(preview),/could not verify.*fresh preview/i);
 assert.equal(m.writes.length,1);
 assert.deepEqual(JSON.parse(m.variant.productMetadata.value),google);
 await assert.rejects(m.apply(preview),/current preview/i);
 assert.equal((await m.preview()).rows[0].status,'present');
 assert.equal(m.writes.length,1);
});
