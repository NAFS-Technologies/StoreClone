import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyLinkedStockRepair,previewLinkedStockRepair} from '../shopify-hosted/extensions/targeted-product-links/src/linked-stock-repair.js';

const conn=connection('https://linked-stock.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const shop={id:gid('Shop',1),myshopifyDomain:'linked-stock.myshopify.com'};
const app=gid('AppInstallation',2), selected=gid('Location',3), other=gid('Location',4);
const productId=gid('Product',5), variantId=gid('ProductVariant',6), item=gid('InventoryItem',7), wooId=81;
const spec={wooProductId:String(wooId),shopifyVariantId:'6',locationId:selected};
const sku='STOCK TEST WARM', names=['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'];
const marker={value:JSON.stringify([conn.url,`woo:${wooId}`])};
const firstWooVariant=82, secondWooVariant=83;
const variantBinding=()=>({type:'json',value:JSON.stringify([conn.url,`woo:${wooId}`,`woo:${firstWooVariant}`]),compareDigest:'a'.repeat(64)});
const wooOption={id:28,name:'size',option:'60ml'};
const level=(location,id,quantity=0,isActive=true)=>({id:gid('InventoryLevel',`${id}?inventory_item_id=7`),isActive,
  location:{id:location,isActive},quantities:names.map(name=>({name,quantity:['available','on_hand'].includes(name)?quantity:0}))});
const page=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});

function fixture({interrupt,lose,deny,atClaim=()=>{},startingAvailable=null,duplicateSku=false}={}){
 let tracked=startingAvailable!==null, available=startingAvailable, field=null, revision=0, readFails=false, nativeMarker=marker, scopeId=app, shopOwner=variantId;
 const calls=[], stockWrites=[], historyWrites=[];
 let otherLevel=level(other,8,0,false), nativePolicy='DENY', selectedActive=true, saleable, committed=0;
 let appVariantBinding=duplicateSku?variantBinding():null, extraWooOwners=[], wooOwnerTotal;
 let nativeSelectedOptions=duplicateSku?[{name:'size',value:'60ml'}]:[{name:'Title',value:'Default Title'}];
 const source={id:wooId,slug:'fixture',name:'Fixture Stock',status:'publish',type:'simple',sku,virtual:false,regular_price:'6.00',price:'5.00',
  stock_quantity:-1,manage_stock:true,stock_status:'outofstock',backorders:'no'};
 if(duplicateSku)Object.assign(source,{id:firstWooVariant,parent_id:wooId,type:'variation',attributes:[wooOption]});
 const secondSource={...source,id:secondWooVariant,stock_quantity:27,stock_status:'instock'};
 const variableParent={...source,id:wooId,type:'variable',parent_id:0,sku:'',manage_stock:false,
  attributes:[{id:28,name:'size',variation:true,options:['60ml']}],variations:[firstWooVariant,secondWooVariant]};
 function mutate(phase,input,options,success){
  assert.equal(options.retryThrottles,false);
  stockWrites.push({phase,input});
  if(lose===phase)throw Error('private connection failure');
  if(deny===phase)return {userErrors:[{field:['location'],message:'private rejection'}]};
  if(interrupt===phase)readFails=true;
  return {...success(),userErrors:[]};
 }
 const query=async(doc,vars,options)=>{
  const op=/^(?:query|mutation) (\w+)/.exec(doc)?.[1];
  calls.push(op);
  if(op==='StoreCloneLinkedStockScope'){
   if(readFails){readFails=false;throw Error('private readback outage');}
   assert.equal(vars.id,selected);
   return {shop,currentAppInstallation:{id:scopeId,accessScopes:[{handle:'write_inventory'}]},location:{id:selected,name:'Shop',isActive:true}};
  }
  if(op==='StoreCloneStockTrackingEvidence'){
   assert.deepEqual(vars.ids,[variantId]);
   assert.match(doc,/includeInactive:true/);
   const selectedLevel=available===null?null:level(selected,9,available,selectedActive);
   if(selectedLevel)selectedLevel.quantities.find(row=>row.name==='committed').quantity=committed;
   return {shop,nodes:[{id:variantId,sku,availableForSale:saleable??(!tracked||available>0),inventoryQuantity:tracked?available??0:null,inventoryPolicy:nativePolicy,
    selectedOptions:nativeSelectedOptions,product:{id:productId,handle:'fixture',status:'ACTIVE',metafield:nativeMarker},
    inventoryItem:{id:item,sku,tracked,requiresShipping:true,trackedEditable:{locked:false},
     inventoryLevels:page([otherLevel,...(selectedLevel?[selectedLevel]:[])])}}]};
  }
  if(op==='StoreCloneLinkedVariantSource'){
   assert.equal(duplicateSku,true);
   assert.equal(vars.id,variantId);
   assert.match(doc,/metafield\(namespace:"\$app",key:"storeclone_source_identity"\)/);
   return {shop,currentAppInstallation:{id:scopeId},
    productVariant:{id:variantId,sku,product:{id:productId},metafield:appVariantBinding}};
  }
  if(op==='StoreCloneDuplicateTrackingOwners')return {shop,currentAppInstallation:{id:scopeId},
   productVariants:page([{id:shopOwner,sku,product:{id:productId}}])};
  if(op==='ProductHandles')return {products:page([{id:productId,handle:'fixture',metafield:nativeMarker}])};
  if(op==='ReadAppField'){
   assert.equal(vars.key,'history_pending_v1');
   return {currentAppInstallation:{id:scopeId,metafield:field}};
  }
  if(op==='WriteAppField'){
   const [entry]=vars.fields;
   assert.equal(entry.ownerId,scopeId);
   assert.equal(entry.compareDigest,field?.compareDigest??null);
   assert.doesNotMatch(entry.value,/ck_|cs_/);
   field={value:entry.value,compareDigest:String(++revision)};
   historyWrites.push(JSON.parse(field.value).pending);
   atClaim();
   return {metafieldsSet:{metafields:[field],userErrors:[]}};
  }
  if(op==='StoreCloneEnableDuplicateTracking')return {inventoryItemUpdate:mutate('tracking',vars,options,()=>{
   assert.deepEqual(vars,{id:item,input:{tracked:true}});tracked=true;return {inventoryItem:{id:item,tracked}};
  })};
  if(op==='StoreCloneActivateLinkedLevel')return {inventoryActivate:mutate('activation',vars,options,()=>{
   assert.equal(vars.id,item);assert.equal(vars.location,selected);assert.match(doc,/available:0\).*@idempotent/);
   assert.match(vars.key,/^[a-f0-9-]{36}$/);assert.equal(available,null);assert.equal(tracked,true);
   available=0;return {inventoryLevel:{id:gid('InventoryLevel','9?inventory_item_id=7')}};
  })};
  if(op==='StoreCloneSetLinkedQuantity')return {inventorySetQuantities:mutate('quantity',vars,options,()=>{
   assert.deepEqual(vars.input,{name:'available',reason:'correction',quantities:[{inventoryItemId:item,locationId:selected,quantity:source.stock_quantity,changeFromQuantity:available}]});
   assert.match(vars.key,/^[a-f0-9-]{36}$/);assert.notEqual(available,null);assert.equal(tracked,true);
   available=vars.input.quantities[0].quantity;return {inventoryAdjustmentGroup:{__typename:'InventoryAdjustmentGroup'}};
  })};
  assert.fail('Unexpected GraphQL operation '+op);
 };
 const fetcher=async(url,options)=>{
  const target=new URL(url);
  assert.equal(target.origin,conn.url);
  assert.equal(options.cache,'no-store');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
  if(target.pathname.endsWith('/woocommerce_currency'))return Response.json({value:'BDT'});
  if(duplicateSku&&target.pathname.endsWith(`/products/${wooId}/variations`)){
   return Response.json([source,secondSource],{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
  }
  assert.ok(target.pathname.endsWith('/products'));
  const lookup=target.searchParams.get('sku');
  if(lookup){
   assert.equal(lookup,sku);
   assert.equal(target.searchParams.get('status'),'any');
   assert.equal(target.searchParams.get('context'),'edit');
  }else assert.equal(target.searchParams.get('include'),String(wooId));
  const rows=lookup?(duplicateSku?[{id:firstWooVariant,parent_id:wooId,sku},{id:secondWooVariant,parent_id:wooId,sku},...extraWooOwners]:[{id:wooId,parent_id:0,sku}]):
   [duplicateSku?variableParent:source];
  return Response.json(rows,{headers:{'X-WP-Total':String(lookup?(wooOwnerTotal??rows.length):rows.length),'X-WP-TotalPages':'1'}});
 };
 const options={query,fetcher};
 return {source,calls,stockWrites,historyWrites,get available(){return available;},set available(value){available=value;},get tracked(){return tracked;},
  set marker(value){nativeMarker=value;},set sourceBinding(value){appVariantBinding=value;},
  set extraOwners(value){extraWooOwners=value;},set ownerTotal(value){wooOwnerTotal=value;},set selectedOptions(value){nativeSelectedOptions=value;},set scope(value){scopeId=value;},set skuOwner(value){shopOwner=value;},
  set policy(value){nativePolicy=value;},set selectedActive(value){selectedActive=value;},set saleable(value){saleable=value;},
  set committed(value){committed=value;},
  set occupied(value){otherLevel=level(other,8,value,false);},set pending(value){field={value:JSON.stringify({pending:value,recent:[],cursor:null}),compareDigest:'seed'};},
  get pending(){return JSON.parse(field?.value??'null')?.pending??null;},
  preview:extra=>previewLinkedStockRepair(conn,spec,{...options,...extra}),
  apply:(preview,extra)=>applyLinkedStockRepair(preview,conn,{...options,confirmed:true,...extra})};
}

test('exact linked stock repair tracks, activates only Shop, sets signed stock once and cleanly replays',async()=>{
 const run=fixture(), preview=await run.preview();
 assert.deepEqual(preview,{state:'ready',shop,wooProductId:wooId,wooVariantId:wooId,shopifyVariantId:variantId,sku,quantity:-1,
  tracked:false,available:null,willActivate:true,location:{id:selected,name:'Shop'}});
 assert.equal(run.historyWrites.length,0);
 assert.equal(run.stockWrites.length,0);
 await assert.rejects(run.apply(structuredClone(preview)),/current linked stock/);
 assert.deepEqual(await run.apply(preview),{status:'corrected'});
 assert.deepEqual(run.stockWrites.map(entry=>entry.phase),['tracking','activation','quantity']);
 assert.equal(run.tracked,true);
 assert.equal(run.available,-1);
 assert.equal(run.pending,null);
 assert.equal((await run.preview()).state,'already_corrected');
 assert.equal(run.stockWrites.length,3);
});

test('changes positive location stock to the exact sold-out Woo quantity with compare-and-swap',async()=>{
 const run=fixture({startingAvailable:3});
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 assert.equal(preview.available,3);
 assert.equal(preview.quantity,-1);
 assert.equal(run.stockWrites.length,0);
 assert.deepEqual(await run.apply(preview),{status:'corrected'});
 assert.deepEqual(run.stockWrites.map(entry=>entry.phase),['quantity']);
 assert.equal(run.stockWrites[0].input.input.quantities[0].changeFromQuantity,3);
 assert.equal(run.available,-1);
 assert.equal(run.pending,null);
 assert.equal((await run.preview()).state,'already_corrected');
 assert.equal(run.stockWrites.length,1);
});

test('holds positive stock changed after the exact journal claim',async()=>{
 let run;
 run=fixture({startingAvailable:3,atClaim:()=>{run.available=4;}});
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 assert.equal((await run.apply(preview)).status,'held');
 assert.equal(run.available,4);
 assert.equal(run.stockWrites.length,0);
 assert.equal(run.pending,null);
});

const stocked=(run,quantity,backorders='no')=>{
 Object.assign(run.source,{stock_quantity:quantity,stock_status:'instock',backorders});
 run.policy=backorders==='no'?'DENY':'CONTINUE';
};

test('reconciles a tracked in-stock linked variant with one quantity write and no replay writes',async t=>{
 for(const {before,after,backorders} of [{before:54,after:53,backorders:'no'},{before:22,after:13,backorders:'notify'}]){
  await t.test(backorders,async()=>{
   const run=fixture({startingAvailable:before});
   stocked(run,after,backorders);
   const preview=await run.preview();
   assert.equal(preview.state,'ready');
   assert.equal(preview.available,before);
   assert.equal(preview.quantity,after);
   assert.equal(run.historyWrites.length,0);
   assert.deepEqual(await run.apply(preview),{status:'corrected'});
   assert.deepEqual(run.stockWrites.map(write=>write.phase),['quantity']);
   assert.equal(run.stockWrites[0].input.input.quantities[0].changeFromQuantity,before);
   assert.equal(run.available,after);
   assert.equal(run.pending,null);
   assert.equal((await run.preview()).state,'already_corrected');
   assert.equal(run.stockWrites.length,1);
  });
 }
});

test('holds positive quantity reconciliation if the level or matched policy cannot be verified',async t=>{
 for(const [name,before,alter] of [
  ['untracked or missing level',null,()=>{}],['no positive available quantity',0,()=>{}],
  ['inactive level',8,run=>{run.selectedActive=false;}],['not saleable',8,run=>{run.saleable=false;}],
  ['other location stock',8,run=>{run.occupied=2;}],['committed stock',8,run=>{run.committed=1;}],
  ['policy disagreement',8,run=>{run.policy='CONTINUE';}],['unknown Woo policy',8,run=>{delete run.source.backorders;}],
  ['contradictory Woo stock status',8,run=>{run.source.stock_status='outofstock';}],
 ])await t.test(name,async()=>{
  const run=fixture({startingAvailable:before});
  stocked(run,3);
  alter(run);
  assert.equal((await run.preview()).state,'held');
  assert.equal(run.stockWrites.length,0);
  assert.equal(run.historyWrites.length,0);
 });
});

test('holds when both shops change the matched positive stock policy under the claim',async()=>{
 let run;
 run=fixture({startingAvailable:8,atClaim:()=>stocked(run,3,'yes')});
 stocked(run,3);
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 assert.equal((await run.apply(preview)).status,'held');
 assert.equal(run.available,8);
 assert.equal(run.stockWrites.length,0);
 assert.equal(run.pending,null);
});

test('reconciles a positive write with interrupted readback without sending the quantity twice',async()=>{
 const run=fixture({startingAvailable:8,interrupt:'quantity'});
 stocked(run,3,'yes');
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 assert.equal((await run.apply(preview)).status,'held');
 assert.equal(run.pending.linkedStock.phase,'quantity');
 const replay=await run.preview();
 assert.equal(replay.state,'ready');
 assert.deepEqual(await run.apply(replay),{status:'corrected'});
 assert.equal(run.available,3);
 assert.equal(run.pending,null);
 assert.deepEqual(run.stockWrites.map(write=>write.phase),['quantity']);
});

test('an authoritative fresh preview resumes only after a prior stage is observed and never repeats it',async t=>{
 for(const phase of ['tracking','quantity'])await t.test(phase,async()=>{
  const run=fixture({interrupt:phase});
  const first=await run.apply(await run.preview());
  assert.equal(first.status,'held');
  assert.match(first.reason,/could not be verified/);
  assert.equal(run.pending.linkedStock.phase,phase);
  const fresh=await run.preview();
  assert.equal(fresh.state,'ready');
  assert.equal(fresh.tracked,true);
  assert.deepEqual(await run.apply(fresh),{status:'corrected'});
  assert.deepEqual(run.stockWrites.map(entry=>entry.phase),['tracking','activation','quantity']);
  assert.equal(run.pending,null);
 });
});

test('holds an unobserved lost write and releases only its own definitively rejected unchanged claim',async()=>{
 const lost=fixture({lose:'activation'}), rejected=fixture({deny:'activation'});
 const lostResult=await lost.apply(await lost.preview());
 assert.equal(lostResult.status,'held');
 assert.doesNotMatch(lostResult.reason,/private/);
 assert.equal(lost.pending.linkedStock.phase,'activation');
 assert.equal((await lost.preview()).state,'held');
 assert.deepEqual(lost.stockWrites.map(entry=>entry.phase),['tracking','activation']);

 const rejectedResult=await rejected.apply(await rejected.preview());
 assert.deepEqual(rejectedResult,{status:'held',reason:'Shopify rejected this stock step. Run a fresh preview before continuing.'});
 assert.equal(rejected.pending,null);
 assert.equal((await rejected.preview()).state,'ready');
 assert.deepEqual(rejected.stockWrites.map(entry=>entry.phase),['tracking','activation']);
});

test('never mutates a wrong owner, positive source, inactive-location occupancy, or unrelated pending write',async t=>{
 for(const [name,alter] of [
  ['unmarked',run=>{run.marker=null;}],['wrong exact SKU owner',run=>{run.skuOwner=gid('ProductVariant',9);}],
  ['positive source',run=>{run.source.stock_quantity=2;}],['inactive occupied location',run=>{run.occupied=2;}],
  ['unrelated pending',run=>{run.pending={entity:'orders',token:'b'.repeat(64),started:0};}],
 ])await t.test(name,async()=>{
  const run=fixture();alter(run);
  const preview=await run.preview();
  assert.equal(preview.state,'held');
  assert.equal(run.stockWrites.length,0);
  assert.equal(run.historyWrites.length,0);
 });
});

test('stops a changed installation after acquiring the exact journal claim before dispatch',async()=>{
 let run;
 run=fixture({atClaim:()=>{run.scope=gid('AppInstallation',12);}});
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 const result=await run.apply(preview);
 assert.equal(result.status,'held');
 assert.equal(run.stockWrites.length,0);
});

test('a trusted Woo child marker disambiguates a duplicate SKU for one tracked quantity write',async()=>{
 const run=fixture({startingAvailable:9,duplicateSku:true});
 stocked(run,8);
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 assert.equal(preview.wooVariantId,firstWooVariant);
 assert.equal(preview.quantity,8);
 assert.equal(run.stockWrites.length,0);
 assert.equal(run.historyWrites.length,0);
 assert.deepEqual(await run.apply(preview),{status:'corrected'});
 assert.deepEqual(run.stockWrites.map(write=>write.phase),['quantity']);
 assert.equal(run.stockWrites[0].input.input.quantities[0].changeFromQuantity,9);
 assert.equal(run.available,8);
 assert.equal(run.pending,null);
 const replay=await run.preview();
 assert.equal(replay.state,'already_corrected');
 assert.equal(replay.wooVariantId,firstWooVariant);
 assert.equal(run.stockWrites.length,1);
 assert.equal(run.historyWrites.length,2);
});

test('duplicate Woo stock holds when the typed binding or exact ownership cannot be verified',async t=>{
 for(const [name,alter] of [
  ['no app marker',r=>{r.sourceBinding=null;}],
  ['wrong marker type',r=>{r.sourceBinding={...variantBinding(),type:'single_line_text_field'};}],
  ['wrong marker parent',r=>{r.sourceBinding={...variantBinding(),value:JSON.stringify([conn.url,'woo:999',`woo:${firstWooVariant}`])};}],
  ['wrong marker child',r=>{r.sourceBinding={...variantBinding(),value:JSON.stringify([conn.url,`woo:${wooId}`,'woo:999'])};}],
  ['wrong Shopify parent marker',r=>{r.marker={value:JSON.stringify([conn.url,'woo:999'])};}],
  ['different mapped options',r=>{r.selectedOptions=[{name:'size',value:'100ml'}];}],
  ['external Woo duplicate',r=>{r.extraOwners=[{id:99,parent_id:98,sku}];}],
  ['extra Woo owner contradicts the count headers',r=>{r.extraOwners=[{id:99,parent_id:98,sku}];r.ownerTotal=2;}],
  ['wrong Shopify SKU owner',r=>{r.skuOwner=gid('ProductVariant',9);}],
 ])await t.test(name,async()=>{
  const run=fixture({startingAvailable:9,duplicateSku:true});
  stocked(run,8);
  alter(run);
  assert.equal((await run.preview()).state,'held');
  assert.equal(run.stockWrites.length,0);
  assert.equal(run.historyWrites.length,0);
 });
});

test('duplicate Woo stock requires an already tracked active location even when sold out',async t=>{
 for(const startingAvailable of [null,1]){
  await t.test(`initial stock ${startingAvailable}`,async()=>{
   const run=fixture({startingAvailable,duplicateSku:true});
   run.source.stock_quantity=0;
   if(startingAvailable!==null)run.selectedActive=false;
   assert.equal((await run.preview()).state,'held');
   assert.equal(run.stockWrites.length,0);
   assert.equal(run.historyWrites.length,0);
  });
 }
});

test('duplicate Woo stock rechecks variant provenance after the CAS claim',async()=>{
 let run;
 run=fixture({startingAvailable:9,duplicateSku:true,atClaim:()=>{
  run.sourceBinding={...variantBinding(),compareDigest:'b'.repeat(64)};
 }});
 stocked(run,8);
 const preview=await run.preview();
 assert.equal(preview.state,'ready');
 assert.equal((await run.apply(preview)).status,'held');
 assert.equal(run.available,9);
 assert.equal(run.stockWrites.length,0);
 assert.equal(run.pending,null);
});
