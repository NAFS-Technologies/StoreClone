import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional, scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {selectExactMappedGroups,selectMappedGroups} from '../shopify-hosted/extensions/app-home/src/mapped-updates.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const conn=connection('https://exact-source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'exact-target.myshopify.com',currencyCode:'BDT'};
const owner='gid://shopify/AppInstallation/1';
const gid=(kind,id)=>`gid://shopify/${kind}/${id}`;
const locationId=gid('Location',7), inventoryItemId=gid('InventoryItem',87);
const marker=id=>JSON.stringify([conn.url,'woo:'+id]);
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const response=(rows,total=rows.length)=>Response.json(rows,{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':rows.length?'1':'0'}});

function fixture({productReply}={}) {
 const ids=[87,88,89];
 const source=ids.map(id=>({id,name:'Changed '+id,type:'simple',status:'publish',sku:'EXACT-'+id,price:'5.01',regular_price:'6.00'}));
 const products=ids.map(id=>({id:gid('Product',id),handle:'exact-'+id,title:'Existing '+id,status:'ACTIVE',updatedAt:'2026-11-01T00:00:00Z',
  metafield:{value:marker(id)},variants:page([{id:gid('ProductVariant',id),sku:'EXACT-'+id,price:'5.00',inventoryPolicy:'DENY',
   inventoryItem:{id:gid('InventoryItem',id),tracked:true}}])}));
 const calls=[], writes=[], reads=[], inventoryWrites=[], variantWrites=[], variations=[];
 const stock=new Map(ids.map(id=>[gid('InventoryItem',id),0]));
 let journal=null,currency='BDT',validCatalog=true,scopes=['write_products','write_inventory'];
 const query=async(document,vars)=>{
  const operation=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='HistoryPermissions')return {shop,currentAppInstallation:{id:owner,accessScopes:scopes.map(handle=>({handle}))}};
  if(operation==='ProductHandles'){
   const result=page(products.map(({id,handle,metafield})=>({id,handle,metafield})));
   if(!validCatalog)result.pageInfo={};
   return {products:result};
  }
  if(operation==='CutoverProduct')return {product:structuredClone(products.find(product=>product.id===vars.id))};
  if(operation==='CutoverStock'){
   assert.equal(vars.location,locationId);
   return {nodes:vars.ids.map(id=>({id,tracked:true,inventoryLevel:{quantities:[{name:'available',quantity:stock.get(id)}]}}))};
  }
  if(operation==='ReadAppField')return {currentAppInstallation:{id:owner,metafield:journal}};
  if(operation==='WriteAppField'){
   const [entry]=vars.fields;
   assert.equal(entry.key,'history_pending_v1');
   assert.equal(entry.compareDigest,journal?.compareDigest??null);
   journal={value:entry.value,compareDigest:String(calls.length)};
   return {metafieldsSet:{metafields:[journal],userErrors:[]}};
  }
  if(operation==='CutoverScalars'){
   const {id,...fields}=vars.product;
   Object.assign(products.find(product=>product.id===id),fields);
   writes.push(vars.product);
   return {productUpdate:{product:{id},userErrors:[]}};
  }
  if(operation==='CutoverPrices'){
   variantWrites.push(vars.variants);
   const variants=products.find(product=>product.id===vars.id).variants.nodes;
   for(const {id,inventoryItem,...fields} of vars.variants){
    const variant=variants.find(row=>row.id===id);
    Object.assign(variant,fields);
    Object.assign(variant.inventoryItem,inventoryItem);
   }
   return {productVariantsBulkUpdate:{productVariants:vars.variants.map(({id})=>({id})),userErrors:[]}};
  }
  if(operation==='CutoverInventory'){
   assert.match(document,/@idempotent\(key:\$key\)/);
   assert.match(vars.key,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
   inventoryWrites.push(vars.input);
   const changes=vars.input.quantities.map(entry=>{
    assert.equal(entry.locationId,locationId);
    assert.equal(entry.changeFromQuantity,stock.get(entry.inventoryItemId));
    stock.set(entry.inventoryItemId,entry.quantity);
    return {name:'available',quantityAfterChange:entry.quantity};
   });
   return {inventorySetQuantities:{inventoryAdjustmentGroup:{changes},userErrors:[]}};
  }
  assert.fail('Unexpected operation '+operation);
 };
 const fetcher=async(url,options)=>{
  const target=new URL(url);
  assert.equal(options.cache,'no-store');
  assert.equal(options.method,'GET');
  if(target.pathname.endsWith('/woocommerce_currency'))return Response.json({value:currency});
  if(target.pathname==='/wp-json/wc/v3/products/87/variations')return response(variations);
  assert.equal(target.pathname,'/wp-json/wc/v3/products');
  assert.equal(target.searchParams.get('page'),'1');
  assert.equal(target.searchParams.get('per_page'),'100');
  assert.equal(target.searchParams.get('orderby'),'id');
  assert.equal(target.searchParams.get('order'),'asc');
  const requested=target.searchParams.get('include');
  reads.push(requested);
  const rows=source.filter(row=>requested?.split(',').includes(String(row.id)));
  return productReply?.(rows,source)??response(rows);
 };
 return {source,products,calls,writes,reads,inventoryWrites,variantWrites,variations,stock,set currency(value){currency=value;},set validCatalog(value){validCatalog=value;},
  set scopes(value){scopes=value;},
  get pending(){return JSON.parse(journal?.value??'null')?.pending;},
  preview:(ids=[87,88],extra={})=>scanAdditional(conn,{entity:'product_updates',authorized:true,crossCheck:true,
   options:{exactProductIds:ids,updateFields:{title:true}},...extra},query,fetcher),
  apply:(plan,extra={})=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,...extra})};
}

test('loads exactly the approved WooCommerce IDs, preserves labels and changes only a selected durable owner',async()=>{
 const run=fixture(), plan=await run.preview([88,87]);
 assert.deepEqual(run.reads,['87,88']);
 assert.deepEqual(plan.options.exactProductIds,[87,88]);
 assert.deepEqual(plan.records.map(row=>row.label),['WooCommerce product 87','WooCommerce product 88']);
 assert.ok(plan.records.every(row=>!row.issue&&row.payload.changeCount===1));
 assert.equal(run.writes.length,0);
 assert.ok(!run.calls.includes('WriteAppField'));
 run.source[0].related_ids=[999];
 const results=await run.apply({...plan,records:[plan.records[1]]});
 assert.deepEqual(results,[{position:2,status:'created',id:gid('Product',88)}]);
 assert.deepEqual(run.writes,[{id:gid('Product',88),title:'Changed 88'}]);
 assert.deepEqual(run.reads,['87,88','87,88']);
 assert.equal(run.pending,null);
});

test('mapped vendor updates decode one entity pass and replay without another write',async()=>{
 const run=fixture(),ids=[87,88,89];
 const sourceVendors=['Bath &amp; Body','Bath & Body','Bath &amp;amp; Body'];
 const nativeVendors=['Bath &amp; Body','Bath & Body','Bath &amp; Body'];
 for(const [i,row] of run.source.entries()){
  row.brands=[{id:5,name:sourceVendors[i],slug:'bath-body'}];
  run.products[i].vendor=nativeVendors[i];
 }
 const preview=()=>run.preview(ids,{options:{exactProductIds:ids,updateFields:{vendor:true}}});
 const plan=await preview();
 assert.deepEqual(plan.records.map(row=>row.payload.scalar),[{vendor:'Bath & Body'},{},{}]);
 await run.apply(plan);
 assert.deepEqual(run.writes,[{id:gid('Product',87),vendor:'Bath & Body'}]);
 assert.deepEqual(run.products.map(row=>row.title),ids.map(id=>'Existing '+id));
 const replay=await preview();
 assert.ok(replay.records.every(row=>row.payload.changeCount===0));
 await run.apply(replay);
 assert.equal(run.writes.length,1);
});

test('rejects exact mode on invalid inputs or wider page, demo, date, and entity scopes',async()=>{
 const run=fixture();
 for(const ids of [[],[87,87],['87'],[NaN],[0],[Number.MAX_SAFE_INTEGER+1],Array.from({length:26},(_,i)=>i+1)]){
  await assert.rejects(run.preview(ids),/1 to 25 distinct/);
 }
 for(const extra of [{page:2},{demo:true},{entity:'orders'},{windowProof:{}},{options:{exactProductIds:[87],modifiedAfter:'2026-11-01T00:00:00Z'}}]){
  await assert.rejects(run.preview([87],extra),/exact update preview/);
 }
 assert.equal(run.reads.length,0);
});

test('holds missing, foreign, duplicate, unordered, and unfiltered responses before preview',async t=>{
 for(const [label,productReply] of [
  ['missing',rows=>response(rows.slice(0,1))],
  ['foreign with same count',(rows,all)=>response([rows[0],all[2]])],
  ['duplicates',rows=>response([rows[0],rows[0]])],
  ['unordered',rows=>response([...rows].reverse())],
  ['ignored filter',(_rows,all)=>response(all)],
 ])await t.test(label,async()=>{
  const run=fixture({productReply});
  await assert.rejects(run.preview());
  assert.equal(run.writes.length,0);
  assert.ok(!run.calls.includes('ProductHandles'));
 });
});

test('rechecks the exact response, source revisions and Woo dependencies before writing',async t=>{
 for(const [label,alter] of [
  ['disappeared source',run=>run.source.shift()],
  ['changed source',run=>{run.source[0].name='Newer';}],
  ['changed currency',run=>{run.currency='USD';}],
 ])await t.test(label,async()=>{
  const run=fixture(), plan=await run.preview();
  alter(run);
  await assert.rejects(run.apply(plan));
  assert.deepEqual(run.reads,['87,88','87,88']);
  assert.equal(run.writes.length,0);
  assert.ok(!run.calls.includes('WriteAppField'));
 });
});

test('labels unmapped or ambiguous source IDs and holds a new competing or moved marker under the write claim',async t=>{
 const run=fixture();
 run.products[2].metafield={value:marker(87)};
 run.products[1].metafield=null;
 const blocked=await run.preview();
 assert.deepEqual(blocked.records.map(row=>[row.label,!!row.issue]),[['WooCommerce product 87',true],['WooCommerce product 88',true]]);
 for(const retainOriginal of [true,false])await t.test(retainOriginal?'duplicate owner':'moved owner',async()=>{
  const active=fixture(), plan=await active.preview([87]);
  const results=await active.apply({...plan,beforeAdditionalMutation:async()=>{
   assert.equal(active.pending.entity,'product_updates');
   active.products[2].metafield={value:marker(87)};
   if(!retainOriginal)active.products[0].metafield=null;
  }});
  assert.equal(results[0].status,'review');
  assert.equal(active.writes.length,0);
  assert.equal(active.pending,null);
  assert.equal(active.calls.filter(operation=>operation==='CutoverProduct').length,1,'hold before any mapped action reads');
 });
});

test('requires complete ownership pages and avoids a second census for unchanged rows',async()=>{
 const run=fixture();
 run.validCatalog=false;
 await assert.rejects(run.preview([87]));
 run.validCatalog=true;
 const plan=await run.preview([87]);
 run.validCatalog=false;
 assert.equal((await run.apply(plan))[0].status,'review');
 assert.equal(run.writes.length,0);
 assert.equal(run.pending,null);

 const unchanged=fixture();
 unchanged.products[0].title=unchanged.source[0].name;
 const noop=await unchanged.preview([87]);
 assert.equal(noop.records[0].payload.changeCount,0);
 assert.equal((await unchanged.apply(noop))[0].status,'skipped');
 assert.equal(unchanged.calls.filter(operation=>operation==='ProductHandles').length,1);
});

const previewStock=run=>run.preview([87],{options:{exactProductIds:[87],location:locationId,updateFields:{inventoryPolicy:false}}});
const stockOnly=plan=>({...plan,records:plan.records.map(row=>({...row,payload:selectMappedGroups(row.payload,group=>group==='stock')}))});
test('exact mapped selection retains the target quantity and policy while excluding a sibling quantity',()=>{
 const target={inventoryItemId,locationId,quantity:6,changeFromQuantity:9};
 const sibling={inventoryItemId:gid('InventoryItem',88),locationId,quantity:4,changeFromQuantity:5};
 const policy={id:gid('ProductVariant',87),inventoryPolicy:'CONTINUE'};
 const payload={
  scalar:{title:'New title'},before:{title:'Old title'},patches:[policy],quantities:[target,sibling],
  variantBefore:[{id:policy.id,inventoryItemId,inventoryPolicy:'DENY'},{id:gid('ProductVariant',88),inventoryItemId:sibling.inventoryItemId}],
 };
 const selected=selectMappedGroups(payload,()=>true,id=>id!==sibling.inventoryItemId);
 assert.deepEqual(selected.quantities,[target]);
 assert.deepEqual(selected.patches,[policy]);
 assert.deepEqual(selected.scalar,payload.scalar);
 assert.deepEqual(selected.variantBefore,payload.variantBefore);
 assert.equal(selected.changeCount,3);
 assert.deepEqual(payload.quantities,[target,sibling]);
});

const targetVariantId=gid('ProductVariant',87), siblingVariantId=gid('ProductVariant',8702);
const siblingItemId=gid('InventoryItem',8702);
function variantCorrectionFixture(){
 const run=fixture();
 const [source]=run.source,[product]=run.products;
 const [target]=product.variants.nodes;
 const [optionId,optionName]=[gid('ProductOption',87),'Color'];
 Object.assign(source,{type:'variable',sku:'',attributes:[{name:optionName,variation:true}],variations:[8701,8702]});
 product.options=[{id:optionId,name:optionName}];
 const sibling={...structuredClone(target),id:siblingVariantId,sku:'EXACT-sibling'};
 sibling.inventoryItem.id=siblingItemId;
 product.variants.nodes.push(sibling);
 for(const [i,variant] of product.variants.nodes.entries()){
  const shade=['Black','Blue'][i];
  variant.selectedOptions=[{name:optionName,value:shade}];
  variant.inventoryItem.requiresShipping=false;
  run.variations.push({id:source.variations[i],sku:variant.sku,status:'publish',virtual:false,manage_stock:true,backorders:'no',
   stock_quantity:i===0?24:-1,stock_status:i===0?'instock':'outofstock',attributes:[{name:optionName,option:shade}]});
 }
 run.stock.set(siblingItemId,18);
 return {run,target,sibling};
}
const stockAndShipping=run=>run.preview([87],{options:{exactProductIds:[87],location:locationId,updateFields:{requiresShipping:true}}});
const selectVariant=(plan,target=targetVariantId,groups=()=>true,stockItems=()=>true)=>({...plan,records:plan.records.map(row=>({...row,
 payload:selectExactMappedGroups(row.payload,groups,stockItems,id=>id===target)}))});

test('exact mapped variant selection writes only the selected shipping and quantity and replays without sibling writes',async()=>{
 const {run,target,sibling}=variantCorrectionFixture();
 const plan=selectVariant(await stockAndShipping(run));
 const inventory={inventoryItemId,locationId,quantity:24,changeFromQuantity:0};
 const shipping=[{id:targetVariantId,inventoryItem:{requiresShipping:true}}];
 assert.deepEqual(plan.records[0].payload.patches,shipping);
 assert.deepEqual(plan.records[0].payload.quantities,[inventory]);
 assert.deepEqual(plan.records[0].payload.variantBefore,[{id:targetVariantId,sku:target.sku,
  selectedOptions:target.selectedOptions,requiresShipping:false,inventoryItemId}]);
 sibling.inventoryItem.requiresShipping=true;
 sibling.inventoryPolicy='CONTINUE';
 run.stock.set(siblingItemId,20);
 assert.deepEqual((await run.apply(plan)).map(result=>result.status),['created']);
 assert.deepEqual(run.variantWrites,[shipping]);
 assert.deepEqual(run.inventoryWrites,[{name:'available',reason:'correction',quantities:[inventory]}]);
 assert.equal(target.inventoryItem.requiresShipping,true);
 assert.equal(run.stock.get(siblingItemId),20);
 sibling.inventoryItem.requiresShipping=false;
 sibling.inventoryPolicy='DENY';
 const replay=selectVariant(await stockAndShipping(run));
 assert.equal(replay.records[0].payload.changeCount,0);
 assert.deepEqual((await run.apply(replay)).map(result=>result.status),['skipped']);
 assert.equal(run.variantWrites.length,1);
 assert.equal(run.inventoryWrites.length,1);
});

test('exact selection holds changed shipping and quantity before writing either field',async t=>{
 for(const [name,change] of [
  ['shipping',({target})=>{target.inventoryItem.requiresShipping=true;}],
  ['quantity',({run})=>{run.stock.set(inventoryItemId,1);}],
 ])await t.test(name,async()=>{
  const fixture=variantCorrectionFixture();
  const {run}=fixture;
  const plan=selectVariant(await stockAndShipping(run));
  change(fixture);
  assert.deepEqual((await run.apply(plan)).map(result=>result.status),['review']);
  assert.deepEqual(run.variantWrites,[]);
  assert.deepEqual(run.inventoryWrites,[]);
 });
});

test('exact row selection keeps per-item stock controls and signed-quantity policy checks',async()=>{
 const {run,sibling}=variantCorrectionFixture();
 const plan=await stockAndShipping(run);
 const shippingOnly=selectVariant(plan,targetVariantId,()=>true,()=>false).records[0].payload;
 assert.deepEqual(shippingOnly.quantities,[]);
 assert.deepEqual(shippingOnly.patches,[{id:targetVariantId,inventoryItem:{requiresShipping:true}}]);
 assert.ok(!Object.hasOwn(shippingOnly.variantBefore[0],'inventoryItemId'));
 const signedOnly=selectVariant(plan,siblingVariantId,group=>group==='stock');
 assert.deepEqual(signedOnly.records[0].payload.quantities,[{inventoryItemId:siblingItemId,locationId,quantity:-1,changeFromQuantity:18}]);
 assert.deepEqual(signedOnly.records[0].payload.patches,[]);
 assert.deepEqual(signedOnly.records[0].payload.variantBefore,[{id:siblingVariantId,sku:sibling.sku,
  selectedOptions:sibling.selectedOptions,inventoryPolicy:'DENY',inventoryItemId:siblingItemId}]);
 sibling.inventoryPolicy='CONTINUE';
 assert.deepEqual((await run.apply(signedOnly)).map(result=>result.status),['review']);
 assert.deepEqual(run.variantWrites,[]);
 assert.deepEqual(run.inventoryWrites,[]);
});

const signedStock=(run,quantity,stockStatus,backorders='no')=>{
 Object.assign(run.source[0],{manage_stock:true,stock_quantity:quantity,stock_status:stockStatus,backorders});
};

test('signed exact stock uses the existing tracked variant and the native location CAS, then replays as a no-op',async t=>{
 for(const [quantity,status,backorders,policy] of [[-1,'outofstock','no','DENY'],[-2,'onbackorder','yes','CONTINUE'],[3,'instock','no','DENY']]){
  await t.test(`${quantity} ${policy}`,async()=>{
   const run=fixture();
   signedStock(run,quantity,status,backorders);
   run.products[0].variants.nodes[0].inventoryPolicy=policy;
   const plan=await previewStock(run), [row]=plan.records;
   assert.equal(row.issue,undefined);
   const inventory={inventoryItemId,locationId,quantity,changeFromQuantity:0};
   assert.deepEqual(row.payload.quantities,[inventory]);
   assert.deepEqual(row.payload.patches,[]);
   assert.equal(run.inventoryWrites.length,0);
   assert.deepEqual(await run.apply(stockOnly(plan)),[{position:1,status:'created',id:gid('Product',87)}]);
   assert.deepEqual(run.inventoryWrites,[{name:'available',reason:'correction',quantities:[inventory]}]);
   assert.equal(run.stock.get(inventoryItemId),quantity);
   assert.equal(run.products[0].variants.nodes[0].inventoryPolicy,policy);
   assert.equal(run.pending,null);

   run.scopes=['write_products','read_inventory'];
   const fresh=await previewStock(run);
   assert.equal(fresh.records[0].issue,undefined);
   assert.equal(fresh.records[0].payload.changeCount,0);
   assert.deepEqual((await run.apply(stockOnly(fresh))).map(result=>result.status),['skipped']);
   assert.equal(run.inventoryWrites.length,1);
  });
 }
});

test('signed exact stock holds stale policy and stock even when only the stock group is selected',async t=>{
 for(const [label,alter] of [
  ['changed policy',run=>{run.products[0].variants.nodes[0].inventoryPolicy='CONTINUE';}],
  ['changed stock',run=>{run.stock.set(inventoryItemId,1);}],
 ])await t.test(label,async()=>{
  const run=fixture();
  signedStock(run,-1,'outofstock');
  const plan=await previewStock(run);
  assert.equal(plan.records[0].issue,undefined);
  alter(run);
  assert.deepEqual((await run.apply(stockOnly(plan))).map(result=>result.status),['review']);
  assert.equal(run.inventoryWrites.length,0);
  assert.equal(run.writes.length,0);
  assert.equal(run.pending,null);
 });
});

test('contradictory negative Woo stock snapshots are held before Shopify writes',async t=>{
 for(const [status,policy] of [['instock','DENY'],['onbackorder','DENY'],['outofstock','CONTINUE']])await t.test(`${status} ${policy}`,async()=>{
  const run=fixture();
  signedStock(run,-1,status);
  run.products[0].variants.nodes[0].inventoryPolicy=policy;
  const plan=await previewStock(run);
  assert.ok(plan.records[0].issue);
  assert.deepEqual((await run.apply(plan)).map(result=>result.status),['review']);
  assert.equal(run.inventoryWrites.length,0);
  assert.equal(run.writes.length,0);
  assert.ok(!run.calls.includes('WriteAppField'));
 });
});

test('mapped stock preview holds a real zero correction without the installed inventory write scope',async()=>{
 const run=fixture();
 signedStock(run,0,'outofstock');
 run.stock.set(inventoryItemId,2);
 run.scopes=['write_products','read_inventory'];
 const plan=await previewStock(run);
 assert.match(plan.records[0].issue,/write_inventory/);
 assert.deepEqual((await run.apply(plan)).map(result=>result.status),['review']);
 assert.equal(run.inventoryWrites.length,0);
 assert.ok(!run.calls.includes('WriteAppField'));
});

test('revoked inventory write scope prevents all writes before a claim while a selected title-only update still works',async()=>{
 const run=fixture();
 signedStock(run,0,'outofstock');
 run.stock.set(inventoryItemId,2);
 const plan=await run.preview([87],{options:{exactProductIds:[87],location:locationId,updateFields:{title:true}}});
 assert.equal(plan.records[0].issue,undefined);
 assert.equal(plan.records[0].payload.changeCount,2);
 run.scopes=['write_products','read_inventory'];
 await assert.rejects(run.apply(plan),/write_inventory/);
 assert.equal(run.writes.length,0);
 assert.equal(run.inventoryWrites.length,0);
 assert.ok(!run.calls.includes('ReadAppField'));
 assert.ok(!run.calls.includes('WriteAppField'));

 const titleOnly={...plan,records:plan.records.map(row=>({...row,payload:selectMappedGroups(row.payload,group=>group==='title')}))};
 assert.deepEqual((await run.apply(titleOnly)).map(result=>result.status),['created']);
 assert.deepEqual(run.writes,[{id:gid('Product',87),title:'Changed 87'}]);
 assert.equal(run.stock.get(inventoryItemId),2);
 assert.equal(run.inventoryWrites.length,0);
 assert.equal(run.pending,null);
});
