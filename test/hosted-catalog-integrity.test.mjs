import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareImport} from '../shopify-hosted/extensions/app-home/src/catalog.js';
import {importCatalog,readDestination,mergeCollectionMembers} from '../shopify-hosted/extensions/app-home/src/admin.js';
import {collectionsOnly} from '../shopify-hosted/extensions/app-home/src/controls.js';
import {auditProduct,auditCollection} from '../shopify-hosted/extensions/app-home/src/catalog-audit.js';
import {previewMappedProduct,mappedProductAction} from '../shopify-hosted/extensions/app-home/src/mapped-updates.js';
import {connection,prepareWooImport} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {scanAdditional,executeAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';

const origin='https://source.example.com',domain='target.myshopify.com';
const productId='gid://shopify/Product/1',variantId='gid://shopify/ProductVariant/1',collectionId='gid://shopify/Collection/1';
const target=()=>({domain,currency:'BDT',products:new Map(),collections:new Map()});
const marker=JSON.stringify([origin,'woo:1']);

test('legacy product linking records a verified source identity once and leaves other fields intact',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const shop={myshopifyDomain:domain,currencyCode:'BDT'};
 const source={id:1,type:'variable',status:'publish',slug:'legacy',name:'Legacy – item',variations:[2],attributes:[{id:1,name:'Color',variation:true}]};
 const variant={id:variantId,sku:'LEGACY-R',barcode:'036000291452',price:'8.00',selectedOptions:[{name:'Color',value:'Rose'}]};
 const dest={id:productId,handle:source.slug,title:'Legacy - item',updatedAt:'before',metafield:null,status:'ACTIVE',options:[{id:'gid://shopify/ProductOption/1',name:'Color'}],variants:connectionPage([variant])};
 const otherVariant='gid://shopify/ProductVariant/2';
 let related=1,color='Rose',duplicate=false,barcodeOwner=variantId,lock=null,revision=0,links=0;
 const fetcher=async url=>{
  const u=new URL(url);
  const row=u.pathname.endsWith('/variations')?{id:2,sku:variant.sku,global_unique_id:variant.barcode,attributes:[{id:1,name:'Color',option:color}]}:{...source,related_ids:[related++]};
  return new Response(JSON.stringify([row]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
 };
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_products'}]}};
  if(q.startsWith('query Destination'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:connectionPage([{id:productId,handle:dest.handle,metafield:dest.metafield}])};
  if(q.startsWith('query CollectionHandles'))return {collections:connectionPage([])};
  if(q.startsWith('query CutoverProduct'))return {product:structuredClone(dest)};
  if(q.startsWith('query StoreCloneLinkSkus')){
   assert.equal(v.q,'sku:"LEGACY-R"');
   return {productVariants:connectionPage(duplicate?[variant,{...variant,id:otherVariant}]:[variant])};
  }
  if(q.startsWith('query StoreCloneVariantIdentifiers')){
   assert.ok(v.q.split(' OR ').includes('barcode:"036000291452"'));
   return {productVariants:connectionPage([{id:barcodeOwner,sku:barcodeOwner===variantId?variant.sku:'OTHER',barcode:variant.barcode}])};
  }
  if(q.startsWith('query StoreCloneVariantBarcodes'))return {nodes:v.ids.map(id=>({id,barcodes:connectionPage([{value:variant.barcode}])}))};
  if((q.startsWith('query ReadAppField')&&v.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:lock}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='history_pending_v1')){
   assert.equal(v.fields[0].compareDigest,lock?.compareDigest??null);
   lock={value:v.fields[0].value,compareDigest:String(++revision)};
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(q.startsWith('mutation StoreCloneLinkSource')){
   assert.deepEqual(v.fields,[{ownerId:productId,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:marker}]);
   assert.equal(dest.metafield,null);
   dest.metafield={value:marker};dest.updatedAt='after';links++;
   return {metafieldsSet:{metafields:[dest.metafield],userErrors:[]}};
  }
  assert.fail('Unexpected store operation: '+q);
 };
 const scan=()=>scanAdditional(conn,{entity:'product_links',authorized:true,crossCheck:true},query,fetcher);
 const execute=plan=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
 duplicate=true;assert.equal((await scan()).records[0].issue,'shopify_sku_owner_conflict');
 duplicate=false;barcodeOwner=otherVariant;
 assert.equal((await scan()).records[0].issue,'shopify_barcode_owner_conflict');assert.equal(links,0);
 barcodeOwner=variantId;dest.metafield={value:JSON.stringify([origin,'woo:22'])};
 assert.match((await scan()).records[0].issue,/not explicitly mapped/);
 dest.metafield=null;const plan=await scan();
 assert.equal(plan.records[0].label,'Legacy – item · legacy');assert.equal(links,0);
 barcodeOwner=otherVariant;
 assert.deepEqual((await execute(plan)).map(r=>r.status),['review']);assert.equal(links,0);assert.equal(dest.metafield,null);
 barcodeOwner=variantId;
 color='Peach';await assert.rejects(execute(plan),/source page changed|page changed|rescan/i);assert.equal(links,0);
 color='Rose';assert.deepEqual(await execute(plan),[{position:1,status:'created',id:productId}]);
 assert.equal((await scan()).records[0].skip,true);
 assert.deepEqual(await execute(plan),[{position:1,status:'skipped'}]);
 assert.equal(links,1);assert.equal(dest.variants.nodes[0].price,'8.00');assert.equal(dest.status,'ACTIVE');
});

test('one collection preview adds only approved mapped members and preserves existing products',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const shop={myshopifyDomain:domain,currencyCode:'BDT'},options={categorySlug:'bronzer'};
 const id2='gid://shopify/Product/2',other='gid://shopify/Product/3';
 const category={id:8,slug:options.categorySlug,name:'Bronzer'};
 const categoryMarker=JSON.stringify([origin,'woo:category:8']);
 const collection={id:collectionId,handle:'bronzer',title:'Bronzer',metafield:{value:categoryMarker}};
 const source=id=>({id,status:'publish',categories:[{id:8}]});
 let members=[productId,other],mapped=[productId,id2],woo=[source(1),source(2),{...source(3),status:'private'},{...source(4),categories:[{id:19}]}],lock=null,version=0,writes=0,links=0;
 const fetcher=async url=>{
  const u=new URL(url),isCategory=u.pathname.endsWith('/products/categories');
  assert.ok(isCategory?u.searchParams.get('slug')==='bronzer':u.searchParams.get('status')==='publish'&&u.searchParams.get('category')==='8');
  const rows=isCategory?[category]:woo;
  return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
 };
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_products'}]}};
  if(q.startsWith('query Destination'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:connectionPage(mapped.map((id,i)=>({id,handle:'product-'+i,metafield:{value:JSON.stringify([origin,'woo:'+(i+1)])}})))};
  if(q.startsWith('query StoreCloneCollectionMembers'))return {nodes:v.ids.map(id=>mapped.includes(id)?{id,metafield:{value:JSON.stringify([origin,'woo:'+(mapped.indexOf(id)+1)])}}:null)};
  if(q.startsWith('query CollectionHandles'))return {collections:connectionPage([collection])};
  if(q.startsWith('query MappedCollectionMembers')){
   assert.equal(v.id,collectionId);
   return {collection:{...collection,updatedAt:'stamp',products:connectionPage(members.map(id=>({id})))}};
  }
  if((q.startsWith('query ReadAppField')&&v.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:lock}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='history_pending_v1')){
   assert.equal(v.fields[0].compareDigest,lock?.compareDigest??null);
   lock={value:v.fields[0].value,compareDigest:String(++version)};
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(q.startsWith('mutation StoreCloneLinkSource')){
   assert.equal(collection.metafield,null);
   assert.deepEqual(v.fields,[{ownerId:collectionId,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:categoryMarker}]);
   collection.metafield={value:categoryMarker};links++;
   return {metafieldsSet:{metafields:[collection.metafield],userErrors:[]}};
  }
  if(q.startsWith('mutation MergeCollectionMembers')){
   assert.equal(v.collection.id,collectionId);
   assert.deepEqual(Object.keys(v.collection),['id','sourcesToCreate']);
   const [addition]=v.collection.sourcesToCreate[0].source.inclusion.selections;
   assert.equal(addition.productId,id2);
   members.push(id2);writes++;
   return {collectionUpdate:{collection:{id:collectionId},userErrors:[],job:null}};
  }
  assert.fail('Unexpected collection operation: '+q);
 };
 const scan=()=>scanAdditional(conn,{entity:'collection_merge',options,authorized:true},query,fetcher);
 const execute=plan=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
 mapped=[productId];assert.match((await scan()).records[0].label,/1 unmapped/);
 mapped=[productId,id2];const plan=await scan();
 assert.equal(plan.records[0].label,'Bronzer · 1 present · 1 to add · 0 unmapped · 1 unmatched');
 assert.equal(writes,0);
 woo.push(source(5));await assert.rejects(execute(plan),/source page changed/i);assert.equal(writes,0);woo.pop();
 members=[other];const [stale]=await execute(plan);
 assert.equal(stale.status,'review');assert.match(stale.reason,/destination changed/i);assert.equal(writes,0);
 assert.equal(JSON.parse(lock.value).pending,null);
 members=[productId,other];
 assert.deepEqual(await execute(plan),[{position:1,status:'created',id:collectionId}]);
 assert.deepEqual(await execute(plan),[{position:1,status:'skipped'}]);
 assert.deepEqual(members,[productId,other,id2]);assert.equal(writes,1);

 collection.metafield=null;
 assert.ok((await scan()).records[0].issue,'An unlinked collection with unrelated members needs review');
 members=[];
 assert.ok((await scan()).records[0].issue,'Matching name and handle require corroborating membership');
 members=[productId];collection.title='Other Bronzer';
 assert.ok((await scan()).records[0].issue);
 collection.title=category.name;collection.metafield={value:JSON.stringify([origin,'woo:category:44'])};
 assert.ok((await scan()).records[0].issue,'A conflicting marker must be preserved');
 collection.metafield=null;
 const legacyPlan=await scan();
 assert.match(legacyPlan.records[0].label,/link existing collection/);
 assert.equal(legacyPlan.records[0].skip,false);
 assert.equal(links,0);
 await assert.rejects(execute(plan),/source page changed/i,'An earlier mapped preview cannot claim a lost mapping');
 assert.deepEqual(await execute(legacyPlan),[{position:1,status:'created',id:collectionId}]);
 assert.deepEqual(await execute(legacyPlan),[{position:1,status:'skipped'}]);
 assert.deepEqual(members,[productId,id2]);
 assert.equal(links,1);assert.equal(writes,2);
});

test('storefront scanning rejects partial page overlap and renamed duplicate source IDs',async()=>{
 const first=Array.from({length:250},(_,i)=>({id:i+1,handle:'item-'+i,title:'Item '+i}));
 for(const repeated of [{...first[0]}, {...first[0],handle:'renamed-item'}]){
  await assert.rejects(prepareImport(origin,100,target,async url=>{
   const u=new URL(url),body=u.pathname==='/collections.json'?{collections:[]}:
    {products:u.searchParams.get('page')==='1'?first:[repeated,{id:251,handle:'new-item',title:'New item'}]};
   return {ok:true,json:async()=>body};
  }),/pagination repeated or changed/);
 }
});

test('destination scan rejects duplicate handles and IDs across pages',async()=>{
 const first={id:productId,handle:'first'};
 for(const repeated of [{...first,id:'gid://shopify/Product/2'}, {...first,handle:'renamed'}]){
  await assert.rejects(readDestination(async(q,v)=>{
   if(q.startsWith('query Destination'))return {shop:{myshopifyDomain:domain,currencyCode:'BDT'}};
   if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
   return {products:{nodes:[v.after?repeated:first],pageInfo:{hasNextPage:!v.after,endCursor:v.after?null:'next'}}};
  }),/Destination catalog changed/);
 }
});

test('reconciliation and collection merging never accept missing continuation cursors',async()=>{
 const connection={nodes:[],pageInfo:{hasNextPage:true,endCursor:null}};
 await assert.rejects(auditProduct({input:{variants:[]}},productId,async()=>({product:{id:productId,variants:connection}})),/pagination/);
 await assert.rejects(auditCollection({input:{}},collectionId,[],async()=>({collection:{id:collectionId,products:connection}})),/pagination/);
 let writes=0;
 await assert.rejects(mergeCollectionMembers({existingId:collectionId,sourceId:'woo:1'},origin,[productId],async q=>{
  if(q.startsWith('mutation'))writes++;
  return {collection:{id:collectionId,updatedAt:'2026-01-01',metafield:{value:marker},products:connection}};
 }),/collection audit pagination/i);
 assert.equal(writes,0);
});

test('WooCommerce Collections only leaves same-handle products without a source mapping in review',()=>{
 const product={handle:'bronzer',existingId:productId,sourceId:'woo:1'};
 const collection={handle:'makeup',handles:['bronzer'],input:{handle:'makeup'}};
 const plan={platform:'woocommerce',origin,target:target(),products:[product],collections:[collection],warnings:[]};
 assert.equal(collectionsOnly(plan,{all:true}).collections[0].needsReview,true);
 plan.target.productMappings=new Map([[marker,{id:productId,handle:'bronzer'}]]);
 assert.deepEqual(collectionsOnly(plan).collections,[collection]);
});

test('WooCommerce collection creation and merging recheck exact member provenance before writes',async()=>{
 const product={handle:'bronzer',destinationHandle:'existing-bronzer',existingId:productId,sourceId:'woo:1'};
 for(const mergeMembers of [false,true])for(const value of [null,JSON.stringify([origin,'woo:2']),marker]){
  const row={handle:'makeup',sourceId:'woo:category:1',handles:[product.handle],input:{handle:'makeup'},...(mergeMembers?{mergeMembers,existingId:collectionId}:{})};
  const plan={platform:'woocommerce',origin,target:target(),products:[product],collections:[row]};
  let writes=0;
  const query=async (q,variables)=>{
   if(q.startsWith('query Destination'))return {shop:{myshopifyDomain:domain,currencyCode:'BDT'}};
   if(q.startsWith('query ExistingProduct'))return {productByIdentifier:{id:productId}};
   if(q.startsWith('query ExistingCollection'))return {collectionByIdentifier:mergeMembers?{id:collectionId}:null};
   if(q.startsWith('query StoreCloneCollectionMembers')){
    assert.deepEqual(variables.ids,[productId]);
    return {nodes:[{id:productId,handle:product.destinationHandle,metafield:value?{value}:null}]};
   }
   if(q.startsWith('query MappedCollectionMembers'))return {collection:{id:collectionId,updatedAt:'2026-01-01',metafield:{value:JSON.stringify([origin,row.sourceId])},products:connectionPage(writes?[{id:productId}]:[])}};
   if(q.startsWith('mutation MergeCollectionMembers')){writes++;return {collectionUpdate:{collection:{id:collectionId},userErrors:[]}};}
   if(q.startsWith('mutation CreateCollection')){writes++;return {collectionCreate:{collection:{id:collectionId,handle:row.handle},userErrors:[]}};}
   throw Error('Unexpected query');
  };
  const results=await importCatalog(plan,()=>{},query,{persistent:true});
  if(value===marker){assert.equal(writes,1);assert.equal(results[1].status,mergeMembers?'verified':'created');}
  else{assert.equal(writes,0);assert.equal(results[1].status,'review');assert.equal(results[1].noWrite,true);assert.match(results[1].detail,/verified app-owned mapping/);}
 }
});

test('paginated audits reject a resource edited between pages',async()=>{
 for(const kind of ['product','collection']){
  let page=0;
  const query=async()=>{
   page++;
   return {[kind]:{id:kind==='product'?productId:collectionId,updatedAt:'revision-'+page,
    [kind==='product'?'variants':'products']:{nodes:kind==='collection'&&page===1?[{id:productId}]:[],pageInfo:{hasNextPage:page===1,endCursor:page===1?'next':null}}}};
  };
  await assert.rejects(kind==='product'?auditProduct({input:{variants:[]}},productId,query):auditCollection({input:{}},collectionId,[],query),/changed during audit/);
 }
});

function mappedFixture(){
 const source={id:1,type:'simple',name:'New title',sku:'ONE',price:'15.00',regular_price:'20.00',meta_data:[{key:'_wc_cog_cost',value:'5.00'}]};
 const dest={id:productId,handle:'one',status:'DRAFT',title:'Old title',descriptionHtml:'',vendor:'',productType:'',updatedAt:'2026-01-01T00:00:00Z',metafield:{value:marker},
  variants:{nodes:[{id:variantId,sku:'ONE',price:'10.00',compareAtPrice:null,inventoryItem:{id:'gid://shopify/InventoryItem/1',unitCost:{amount:'2.00'}}}],pageInfo:{hasNextPage:false}}};
 let writes=0;
 return {source,dest,query:async q=>{if(q.startsWith('mutation'))writes++;return {product:structuredClone(dest)}},get writes(){return writes}};
}

test('mapped updates refuse changed before-values even when updatedAt is unchanged',async()=>{
 const edits=[p=>p.title='Merchant title',p=>p.variants.nodes[0].price='12.00',p=>p.variants.nodes[0].sku='MERCHANT',p=>p.variants.nodes[0].inventoryItem.unitCost.amount='3.00'];
 for(const edit of edits){
  const m=mappedFixture(),preview=await previewMappedProduct(m.source,origin,{id:productId},null,m.query);
  edit(m.dest);
  await assert.rejects(mappedProductAction(preview,m.query),/changed since preview/);
  assert.equal(m.writes,0);
 }
});

test('missing variants cannot silently replace unknown or shared source inventory with zero stock',async()=>{
 for(const sourceStock of [{manage_stock:true,stock_quantity:null},{manage_stock:'parent'}]){
  const m=mappedFixture();
  m.dest.options=[{id:'gid://shopify/ProductOption/1',name:'Size'}];
  m.dest.variants.nodes[0].selectedOptions=[{name:'Size',value:'Small'}];
  const source={...m.source,type:'variable',variations:[1,2],attributes:[{id:1,name:'Size',variation:true}]};
  const rows=[{id:1,sku:'ONE',price:'10',regular_price:'10',attributes:[{id:1,option:'Small'}]},
   {id:2,sku:'TWO',price:'15',regular_price:'20',attributes:[{id:1,option:'Large'}],...sourceStock}];
  await assert.rejects(previewMappedProduct(source,origin,{id:productId},async()=>({body:rows,total:'2',pages:'1'}),m.query,
   {location:'gid://shopify/Location/1',fields:{addVariants:true}}),/stock is unknown|Shared parent stock/);
  assert.equal(m.writes,0);
 }
});

test('mapped stock previews hold negative tracked quantity for existing and added variants only when stock sync is selected',async()=>{
 const m=mappedFixture(),location='gid://shopify/Location/1';
 m.dest.options=[{id:'gid://shopify/ProductOption/1',name:'Size'}];
 m.dest.variants.nodes[0].selectedOptions=[{name:'Size',value:'Small'}];
 const source={...m.source,type:'variable',variations:[1,2],attributes:[{id:1,name:'Size',variation:true}]};
 const query=async(q)=>{
  if(q.startsWith('query CutoverStock'))return {nodes:[{
   id:m.dest.variants.nodes[0].inventoryItem.id,tracked:true,inventoryLevel:{quantities:[{name:'available',quantity:4}]},
  }]};
  if(q.startsWith('query StoreCloneVariantIdentifiers'))return {productVariants:connectionPage([])};
  return m.query(q);
 };
 const preview=(existing,added,stockLocation=location)=>{
  const rows=[
   {id:1,sku:'ONE',price:'10',regular_price:'10',manage_stock:true,stock_quantity:existing,attributes:[{id:1,option:'Small'}]},
   {id:2,sku:'TWO',price:'15',regular_price:'20',manage_stock:true,stock_quantity:added,attributes:[{id:1,option:'Large'}]},
  ];
  return previewMappedProduct(source,origin,{id:productId},async()=>({body:rows,total:'2',pages:'1'}),query,
   {location:stockLocation,fields:{addVariants:true}});
 };
 await assert.rejects(preview(-1,0),/stock is unknown|negative/i);
 await assert.rejects(preview(0,-1),/stock is unknown|negative/i);
 for(const [existing,added] of [[0,7],[7,0]]){
  const plan=await preview(existing,added);
  assert.deepEqual(plan.quantities.map(row=>[row.changeFromQuantity,row.quantity]),[[4,existing]]);
  assert.deepEqual(plan.additions[0].inventoryQuantities,[{locationId:location,availableQuantity:added}]);
 }
 const withoutStock=await preview(-1,-2,'');
 assert.deepEqual(withoutStock.quantities,[]);
 assert.equal(withoutStock.additions[0].inventoryQuantities,undefined);
 assert.equal(m.writes,0);
});

test('mapped variant additions stop all writes when a SKU or barcode becomes occupied after preview',async t=>{
 const otherVariant='gid://shopify/ProductVariant/2',barcode='036000291452';
 for(const [label,owner] of [['SKU',{id:otherVariant,sku:'TWO',barcode:null}],['barcode',{id:otherVariant,sku:'OTHER',barcode}],['secondary barcode',{id:otherVariant,sku:'OTHER',barcode:'0987654321098'}]]){
  await t.test(label,async()=>{
   const m=mappedFixture(),{dest}=m;
   dest.options=[{id:'gid://shopify/ProductOption/1',name:'Size'}];
   dest.variants.nodes[0].selectedOptions=[{name:'Size',value:'Small'}];
   const source={...m.source,type:'variable',variations:[1,2],attributes:[{id:1,name:'Size',variation:true}]};
   const read=async()=>({total:'2',pages:'1',body:[
    {id:1,sku:'ONE',price:'10',regular_price:'10',attributes:[{id:1,option:'Small'}]},
    {id:2,sku:'TWO',global_unique_id:barcode,price:'15',regular_price:'20',attributes:[{id:1,option:'Large'}]}
   ]});
   let occupied=false,checks=0;
   const query=async(q,variables)=>{
    if(q.startsWith('query StoreCloneVariantBarcodes')){
     const values=label==='SKU'?[]:label==='barcode'?[barcode]:[owner.barcode,barcode];
     return {nodes:[{id:owner.id,barcodes:connectionPage(values.map(value=>({value})))}]};
    }
    if(!q.startsWith('query StoreCloneVariantIdentifiers'))return m.query(q);
    const terms=variables.q.split(' OR ');
    assert.deepEqual(new Set(terms),new Set(['sku:"TWO"','barcode:"036000291452"']));
    if(occupied)checks++;
    return {productVariants:connectionPage(occupied?[owner]:[])};
   };
   const plan=await previewMappedProduct(source,origin,{id:productId},read,query,{fields:{title:true,addVariants:true}});
   assert.equal(plan.additions.length,1);assert.equal(plan.scalar.title,source.name);
   occupied=true;
   await assert.rejects(async()=>{const write=await mappedProductAction(plan,query);await write();});
   assert.ok(checks>0);assert.equal(m.writes,0);
  });
 }
});

test('mapped variant changes require matching source options as well as SKU',async()=>{
 const m=mappedFixture(),{source:base,dest}=m;
 const source={...base,type:'variable',variations:[2],attributes:[{id:1,name:'Size',variation:true}]};
 const read=async()=>({body:[{id:2,price:'15.00',regular_price:'20.00',sku:'ONE',attributes:[{id:1,option:'Small'}]}],total:'1',pages:'1'});
 dest.options=[{id:'gid://shopify/ProductOption/1',name:'Size'}];
 dest.variants.nodes[0].selectedOptions=[{name:'Size',value:'Medium'}];
 const preview=()=>previewMappedProduct(source,origin,{id:productId},read,m.query);
 await assert.rejects(preview(),/Variant options must match/);
 dest.variants.nodes[0].selectedOptions[0].value='Small';
 const mapped=await preview();
 dest.variants.nodes[0].selectedOptions[0].value='Medium';
 await assert.rejects(mappedProductAction(mapped,m.query),/changed since preview/);
 assert.equal(m.writes,0);
});

test('shipping-only WooCommerce tax status does not enable product taxes and audits verify tax and stock policy',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const product={id:1,slug:'one',type:'simple',name:'One',price:'10',regular_price:'10',tax_status:'shipping'};
 const plan=await prepareWooImport(conn,{fields:{collections:false}},target,async url=>{
  const path=new URL(url).pathname,body=path.endsWith('/woocommerce_currency')?{value:'BDT'}:path.endsWith('/products')?[product]:[];
  return {ok:true,status:200,json:async()=>body,headers:{get:k=>Array.isArray(body)?String(k==='x-wp-total'?body.length:Math.ceil(body.length/100)):null}};
 });
 const variant=plan.products[0].input.variants[0];
 assert.equal(variant.taxable,false);
 const expected={...variant,inventoryPolicy:'CONTINUE'};
 const actual={...variant,inventoryPolicy:'DENY',taxable:true,id:variantId,selectedOptions:[{name:'Title',value:'Default Title'}]};
 const audit=await auditProduct({input:{variants:[expected]}},productId,async()=>({product:{id:productId,variants:{nodes:[actual],pageInfo:{hasNextPage:false}}}}));
 assert.ok(audit.issues.includes('taxable differs'));assert.ok(audit.issues.includes('inventoryPolicy differs'));
});

const connectionPage=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const image=(id,alt)=>({id,alt,mediaContentType:'IMAGE',status:'READY',image:{url:`https://cdn.example.com/${id.split('/').at(-1)}.jpg`}});

test('blank vendor accepts the native shop-name default and checks actual imported brands',async()=>{
 const query=async()=>({shop:{name:'Shop name'},product:{id:productId,vendor:'Shop name',variants:connectionPage([])}});
 assert.deepEqual((await auditProduct({input:{vendor:''}},productId,query)).issues,[]);
 assert.deepEqual((await auditProduct({input:{vendor:'Source vendor'}},productId,query)).issues,['vendor differs']);
});

test('product audit verifies mapped handles, ordered options, blank SKUs and cost currency',async()=>{
 const option={name:'Size',position:1},values=[{name:'Small'},{name:'Medium'}];
 const row={destinationHandle:'merchant-handle',expectedInput:{handle:'original-handle',productOptions:[{...option,values}],variants:[{
  price:'10.00',inventoryItem:{cost:'3.00'},optionValues:[{optionName:'Size',name:'Small'}]
 }]}};
 const actual={id:productId,handle:'merchant-handle',options:[{...option,optionValues:[...values]}],variants:connectionPage([{
  id:variantId,sku:null,price:'10',selectedOptions:[{name:'Size',value:'Small'}],inventoryItem:{unitCost:{amount:'3',currencyCode:'BDT'}}
 }])};
 const query=async()=>({shop:{currencyCode:'BDT'},product:actual});
 assert.deepEqual((await auditProduct(row,productId,query)).issues,[]);
 actual.handle='different';actual.options[0].optionValues.reverse();
 actual.variants.nodes[0].sku='UNEXPECTED';actual.variants.nodes[0].inventoryItem.unitCost.currencyCode='USD';
 assert.deepEqual((await auditProduct(row,productId,query)).issues,['product handle differs','product options differ','SKU differs','cost differs']);
});

test('mapped product audit detects missing metadata and variant-level drift without changing records',async()=>{
 const metafield=(key,value,type='json')=>({namespace:'woocommerce',key,type,value});
 const brand=metafield('attributes','[{"name":"Brand","values":["Benefit Cosmetics"]}]');
 const description=metafield('short_description','Benefit Cosmetics Hoola Powder bronzer','multi_line_text_field');
 const dimensions=metafield('dimensions','{"length":10,"width":2,"height":3,"unit":"cm"}');
 const returned=({namespace,key,...field})=>({...field,key:namespace+'.'+key});
 const row={expectedInput:{metafields:[brand,description],variants:[{
  price:'10',optionValues:[{optionName:'Color',name:'Hoola'}],metafields:[dimensions]
 }]}};
 const variant={id:variantId,price:'10',selectedOptions:[{name:'Color',value:'Hoola'}],metafields:connectionPage([
  returned({...dimensions,value:'{"unit":"cm","height":3,"width":2,"length":10}'})
 ])};
 const product={id:productId,variants:connectionPage([variant]),metafields:connectionPage([
  returned({...brand,value:'[{"values":["Benefit Cosmetics"],"name":"Brand"}]'}),returned(description)
 ])};
 const query=async (operation,variables)=>{
  assert.match(operation,/^query FullProductAudit/);
  assert.deepEqual(variables.keys,['woocommerce.attributes','woocommerce.short_description','woocommerce.dimensions']);
  return {product};
 };
 assert.deepEqual((await auditProduct(row,productId,query)).issues,[]);
 product.metafields.nodes.pop();
 variant.metafields.nodes[0].value='{"length":10,"width":2,"height":3,"unit":"in"}';
 assert.deepEqual((await auditProduct(row,productId,query)).issues,[
  'product metafield short_description differs','variant metafield dimensions differs'
 ]);
 variant.metafields.nodes=[returned({...dimensions,type:'multi_line_text_field'})];
 assert.ok((await auditProduct(row,productId,query)).issues.includes('variant metafield dimensions differs'));
});

test('product audit distinguishes verified gallery and variant associations from unrelated READY images',async()=>{
 const first=image('gid://shopify/MediaImage/1','First'),second=image('gid://shopify/MediaImage/2','Second');
 const row={input:{files:[{id:first.id,alt:first.alt},{id:second.id,alt:second.alt}],variants:[{
  price:'10',optionValues:[{optionName:'Title',name:'Default Title'}],file:{id:first.id}
 }]}};
 const actual={id:productId,updatedAt:'same',media:connectionPage([first,second]),variants:connectionPage([{
  id:variantId,price:'10',selectedOptions:[{name:'Title',value:'Default Title'}],media:connectionPage([first])
 }])};
 const query=async()=>({product:actual});
 assert.deepEqual((await auditProduct(row,productId,query)).issues,[]);
 actual.media.nodes.reverse();actual.variants.nodes[0].media.nodes=[second];
 assert.deepEqual((await auditProduct(row,productId,query)).issues,['variant image association differs','product image identity or order differs','product image alt text differs']);
 row.input.files=[{originalSource:'https://source.example.com/2.jpg',alt:second.alt},{originalSource:'https://source.example.com/1.jpg',alt:first.alt}];
 row.input.variants[0].file={originalSource:'https://source.example.com/2.jpg'};
 assert.deepEqual((await auditProduct(row,productId,query)).issues,['variant image identity unverified','product image identity unverified']);
});

test('product audit batches available inventory by location and detects missing stock evidence',async()=>{
 const warehouse='gid://shopify/Location/1',secondary='gid://shopify/Location/2';
 const items=Array.from({length:51},(_,index)=>{
  const value=String(index);
  const id='gid://shopify/InventoryItem/'+(index+1);
  const quantities=[{locationId:warehouse,name:'available',quantity:index}];
  if(index===0)quantities.push({locationId:secondary,name:'available',quantity:5});
  return {id,value,quantities};
 });
 const row={input:{variants:items.map(({value,quantities})=>({
  price:'10',optionValues:[{optionName:'Shade',name:value}],inventoryQuantities:quantities
 }))}};
 const variants=items.map(({id,value})=>({
  price:'10',selectedOptions:[{name:'Shade',value}],inventoryItem:{id}
 }));
 const calls=[];
 let missing=false;
 const query=async (operation,variables)=>{
  if(operation.startsWith('query FullProductAudit')){
   const page=variables.after?connectionPage(variants.slice(50)):{
    nodes:variants.slice(0,50),pageInfo:{hasNextPage:true,endCursor:'next'}
   };
   return {product:{id:productId,updatedAt:'stock-audit',variants:page}};
  }
  assert.match(operation,/^query CutoverStock/);
  const {ids,location}=variables;
  calls.push([location,ids.length]);
  return {nodes:ids.map(id=>{
   const quantity=items.find(item=>item.id===id).quantities.find(q=>q.locationId===location).quantity;
   return missing&&location===secondary?null:{id,tracked:true,inventoryLevel:{quantities:[{name:'available',quantity}]}};
  })};
 };
 assert.deepEqual((await auditProduct(row,productId,query)).issues,[]);
 assert.deepEqual(calls,[[warehouse,50],[warehouse,1],[secondary,1]]);
 missing=true;
 assert.deepEqual((await auditProduct(row,productId,query)).issues,['inventory quantity differs']);
});

test('collection audit distinguishes additive extras and missing source members, and checks image identity',async()=>{
 const extra='gid://shopify/Product/2',cover={id:'gid://shopify/Image/1',url:'https://cdn.example.com/cover.jpg',altText:'Cover'};
 const row={input:{handle:'collection',image:{src:cover.url,altText:cover.altText}}};
 const collection={id:collectionId,handle:'collection',image:cover,products:connectionPage([{id:productId},{id:extra}])};
 const query=async()=>({collection});
 assert.deepEqual(await auditCollection(row,collectionId,[productId],query),{extraMembers:1,issues:['collection membership differs']});
 assert.deepEqual(await auditCollection({...row,mergeMembers:true},collectionId,[productId],query),{extraMembers:1,issues:[]});
 collection.products.nodes.shift();row.input.image.src='https://source.example.com/cover.jpg';
 assert.deepEqual(await auditCollection({...row,mergeMembers:true},collectionId,[productId],query),{
  extraMembers:1,issues:['collection image identity unverified','collection membership differs']
 });
});

test('collection import readback accepts Shopify apostrophe serialization in sanitized description text',async()=>{
 const row={input:{descriptionHtml:'<strong>Maker&#039;s collection</strong>'}};
 const collection={id:collectionId,descriptionHtml:"<strong>Maker's collection</strong>",products:connectionPage([])};
 const query=async()=>({collection});
 assert.deepEqual((await auditCollection(row,collectionId,[],query)).issues,[]);
 row.input.descriptionHtml='<p title="Maker&#039;s">Collection</p>';
 collection.descriptionHtml='<p title="Maker\'s">Collection</p>';
 assert.deepEqual((await auditCollection(row,collectionId,[],query)).issues,['descriptionHtml differs']);
});
