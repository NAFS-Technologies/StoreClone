import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyDuplicateStockCorrection, applyRetainedProductGroup, applyRetainedProductLink, parseDuplicateStockRequest, previewDuplicateStockCorrection, previewRetainedProductGroup, previewRetainedProductLink} from '../shopify-hosted/extensions/targeted-product-links/src/duplicate-stock-correction.js';

const conn=connection('https://fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const request=parseDuplicateStockRequest(87,'1','2');
const shop={id:gid('Shop',1),myshopifyDomain:'stock-qa.myshopify.com'};
const installId=gid('AppInstallation',3);
const sku='STOCK-87';
const quantities=['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'];
const graphPage=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});

function stockVariant(id,tracked,options={}) {
  const {sku:variantSku=sku,selectedOptions=[{name:'Title',value:'Default Title'}],
    product={id:gid('Product',id),handle:tracked?'fixture':'other-fixture',status:'ACTIVE',metafield:null}}=options;
  function level(location,active) {
    return {id:gid('InventoryLevel',`${location}?inventory_item_id=${id}`),isActive:active,
      location:{id:gid('Location',location),isActive:active},quantities:quantities.map(name=>({name,quantity:0}))};
  }
  return {id:gid('ProductVariant',id),sku:variantSku,availableForSale:!tracked,inventoryQuantity:0,inventoryPolicy:'DENY',
    selectedOptions,product,inventoryItem:{id:gid('InventoryItem',id),sku:variantSku,tracked,requiresShipping:true,trackedEditable:{locked:false},
      inventoryLevels:graphPage([level(7,true),level(8,false)])}};
}

function fixture({mutation='success',corrected=false}={}) {
  const scope={shop,currentAppInstallation:{id:installId,accessScopes:[{handle:'write_inventory'},{handle:'write_products'}]}};
  const source={id:87,parent_id:0,type:'simple',name:'Fixture',slug:'fixture',status:'publish',sku,
    virtual:false,price:'9.00',regular_price:'10.00',manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'};
  const retained=stockVariant(1,true), duplicate=stockVariant(2,false), writes=[], queries=[];
  const state={source,retained,duplicate,scope,ownerCount:1,extraShopifyOwner:false,otherMarker:false};
  const marker=JSON.stringify([conn.url,'woo:87']);
  if(corrected){duplicate.inventoryItem.tracked=true;duplicate.availableForSale=false;}
  const query=async(document,variables,options)=>{
    const name=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
    queries.push(name);
    if (name==='StoreCloneDuplicateTrackingScope') return structuredClone(scope);
    if (name==='StoreCloneStockTrackingEvidence') {
      assert.match(document,/includeInactive:true/);
      assert.deepEqual(variables.ids,[retained.id,duplicate.id]);
      return structuredClone({shop:scope.shop,nodes:[retained,duplicate]});
    }
    if (name==='StoreCloneDuplicateTrackingOwners') {
      assert.equal(variables.q,'sku:"'+retained.sku+'"');
      const rows=state.extraShopifyOwner?[retained,duplicate,stockVariant(4,true)]:[retained,duplicate];
      return structuredClone({...scope,productVariants:{nodes:rows.map(v=>({id:v.id,sku:v.sku,product:{id:v.product.id}})),pageInfo:{hasNextPage:false}}});
    }
    if(name==='ProductHandles'){
      const products=[retained.product,duplicate.product];
      if(state.otherMarker)products.push({id:gid('Product',4),handle:'unexpected-owner',metafield:{value:marker}});
      return structuredClone({products:{nodes:products,pageInfo:{hasNextPage:false}}});
    }
    if(name==='CutoverProduct'){
      assert.equal(variables.id,retained.product.id);
      return structuredClone({product:{...retained.product,title:'Fixture',updatedAt:retained.product.metafield?'linked-revision':'before',
        variants:{nodes:[retained],pageInfo:{hasNextPage:false}}}});
    }
    if(name==='StoreCloneRetainedLinkBarcodes'){
      assert.deepEqual(variables.ids,[retained.id,duplicate.id]);
      return structuredClone({...scope,nodes:[retained,duplicate].map(row=>({id:row.id,sku:row.sku,barcode:row.barcode??null,
        barcodes:{nodes:row.extraBarcodes??[],pageInfo:{hasNextPage:false}}}))});
    }
    if(name==='StoreCloneLinkSource'){
      assert.deepEqual(options,{retryThrottles:false});
      assert.deepEqual(variables.fields,[{ownerId:retained.product.id,namespace:'$app',key:'storeclone_source_identity',type:'json',value:marker,compareDigest:null}]);
      assert.equal(retained.product.metafield,null);
      writes.push({name,variables});
      if(mutation==='uncertain')throw Error('No mutation response');
      retained.product.metafield={value:marker};
      if(mutation==='lost_response')throw Error('Response was lost');
      return {metafieldsSet:{metafields:[retained.product.metafield],userErrors:[]}};
    }
    assert.equal(name,'StoreCloneEnableDuplicateTracking');
    assert.deepEqual(options,{retryThrottles:false});
    writes.push({name,variables});
    if (mutation==='uncertain') throw Error('No mutation response');
    duplicate.inventoryItem.tracked=true;
    duplicate.availableForSale=false;
    if (mutation==='lost_response') throw Error('Response was lost');
    return {inventoryItemUpdate:{inventoryItem:{id:duplicate.inventoryItem.id,tracked:true},userErrors:[]}};
  };
  const fetcher=async(url,options)=>{
    assert.equal(options.method,'GET');
    const {pathname,searchParams}=new URL(url);
    if (pathname.endsWith('/settings/general/woocommerce_currency')) return Response.json({value:'BDT'});
    assert.ok(pathname.endsWith('/products'));
    if (searchParams.has('sku')) {
      assert.equal(searchParams.get('sku'),sku);
      assert.equal(searchParams.get('status'),'any');
      assert.equal(searchParams.get('context'),'edit');
      const owner={id:87,parent_id:0,sku};
      const rows=state.ownerCount===1?[owner]:[owner,{...owner,id:89}];
      return Response.json(rows,{headers:{'x-wp-total':String(rows.length),'x-wp-totalpages':'1'}});
    }
    assert.equal(searchParams.get('include'),'87');
    return Response.json([source],{headers:{'x-wp-total':'1','x-wp-totalpages':'1'}});
  };
  const transport={query,fetcher};
  return {state,writes,queries,
    preview:(options={})=>previewDuplicateStockCorrection(conn,request,{...transport,...options}),
    apply:(preview,options={})=>applyDuplicateStockCorrection(preview,conn,{confirmed:true,...transport,...options}),
    linkPreview:(options={})=>previewRetainedProductLink(conn,request,{...transport,...options}),
    link:(preview,options={})=>applyRetainedProductLink(preview,conn,{confirmed:true,...transport,...options})};
}

test('validates one WooCommerce parent and two exact Shopify variant GIDs',()=>{
  assert.deepEqual(parseDuplicateStockRequest('87',gid('ProductVariant',1),'2'),request);
  for (const values of [['087','1','2'],['87','1','1'],['87',gid('Product',1),'2'],['999999999999999999999','1','2']]) {
    assert.throws(()=>parseDuplicateStockRequest(...values),/two different Shopify variant IDs/);
  }
});

test('previews without writes, requires the current confirmation, and corrects only the exact duplicate inventory item',async()=>{
  const {state,writes,preview,apply}=fixture();
  const retained=structuredClone(state.retained);
  const ready=await preview();
  assert.equal(ready.state,'ready');
  assert.equal(ready.sku,sku);
  assert.deepEqual(writes,[]);
  await assert.rejects(apply(ready,{confirmed:false}),/current stock correction preview/);
  await assert.rejects(apply({...ready}),/current stock correction preview/);
  assert.deepEqual(await apply(ready),{status:'corrected'});
  assert.deepEqual(writes,[{name:'StoreCloneEnableDuplicateTracking',variables:{id:gid('InventoryItem',2),input:{tracked:true}}}]);
  assert.deepEqual(state.retained,retained);
  assert.equal(state.duplicate.availableForSale,false);
  assert.deepEqual(await apply(ready),{status:'already_corrected'});
  const replay=await preview();
  assert.equal(replay.state,'already_corrected');
  assert.deepEqual(await apply(replay),{status:'already_corrected'});
  assert.equal(writes.length,1);
});

test('holds source ownership, native SKU ownership, unrelated links, and hidden inventory',async t=>{
  const cases=[
    ['source stock',state=>{state.source.stock_quantity=1;},/one published physical variant/],
    ['WooCommerce SKU owner',state=>{state.ownerCount=2;},null],
    ['Shopify SKU owner',state=>{state.extraShopifyOwner=true;},/exactly the two selected owners/],
    ['hidden incoming stock',state=>{state.duplicate.inventoryItem.inventoryLevels.nodes[1].quantities[3].quantity=1;},/zero stock at every level/],
    ['duplicate source mark',state=>{state.duplicate.product.metafield={value:'["https://other.example.com","woo:1"]'};},/duplicate must have no saved source link/],
    ['wrong retained options',state=>{state.retained.selectedOptions[0].value='Wrong';},/handle and options/],
  ];
  for (const [name,change,error] of cases) await t.test(name,async()=>{
    const {state,writes,preview}=fixture();
    change(state);
    if (error) await assert.rejects(preview(),error);
    else await assert.rejects(preview());
    assert.deepEqual(writes,[]);
  });
});

test('holds before writing on destination drift, cancellation, or a concurrent confirmation',async()=>{
  const {state,writes,preview,apply}=fixture();
  const ready=await preview();
  state.scope.currentAppInstallation.id=gid('AppInstallation',4);
  await assert.rejects(apply(ready),/differs from the preview/);
  state.scope.currentAppInstallation.id=installId;
  await assert.rejects(apply(ready,{stop:()=>true}),/stopped/);
  assert.deepEqual(writes,[]);
  const first=apply(ready);
  await assert.rejects(apply(ready),/already being verified/);
  assert.deepEqual(await first,{status:'corrected'});
  assert.equal(writes.length,1);
});

test('reconciles one lost response by rereading Shopify and invalidates a preview if no result can be verified',async()=>{
  for (const mutation of ['lost_response','uncertain']){
    const {writes,preview,apply}=fixture({mutation});
    const ready=await preview();
    if (mutation==='lost_response') assert.deepEqual(await apply(ready),{status:'corrected'});
    else {
      await assert.rejects(apply(ready),/result could not be verified/);
      await assert.rejects(apply(ready),/current stock correction preview/);
    }
    assert.equal(writes.length,1);
  }
});

test('links only the retained product after confirming a contained pair, then replays without any write',async()=>{
  const {state,writes,preview,apply,linkPreview,link}=fixture();
  await assert.rejects(linkPreview(),/Complete the duplicate stock correction/);
  assert.deepEqual(writes,[]);
  const stock=await preview();
  await apply(stock);
  state.duplicate.selectedOptions=[{name:'Color',value:'Merchant display option'}];
  const approved=await linkPreview();
  assert.equal(approved.state,'ready');
  const duplicate=structuredClone(state.duplicate);
  await assert.rejects(link(approved,{confirmed:false}),/Confirm the current retained product link/);
  await assert.rejects(link({...approved}),/Confirm the current retained product link/);
  assert.deepEqual(await link(approved),{status:'linked'});
  assert.deepEqual(state.duplicate,duplicate);
  assert.deepEqual(writes.map(row=>row.name),['StoreCloneEnableDuplicateTracking','StoreCloneLinkSource']);
  assert.deepEqual(await link(approved),{status:'already_linked'});
  const replay=await linkPreview();
  assert.equal(replay.state,'already_linked');
  assert.deepEqual(await link(replay),{status:'already_linked'});
  assert.equal(writes.length,2);
});

test('holds a competing source marker or secondary barcode even when both selected copies are unavailable',async t=>{
  for(const [label,change,message] of [
    ['competing marker',state=>{state.otherMarker=true;},/conflicts with an existing Shopify product link/],
    ['alternate barcode',state=>{state.duplicate.extraBarcodes=[{value:'alternative'}];},/extra or conflicting barcodes/],
  ])await t.test(label,async()=>{
    const {state,writes,linkPreview}=fixture({corrected:true});
    change(state);
    await assert.rejects(linkPreview(),message);
    assert.deepEqual(writes,[]);
  });
});

test('rechecks the global source marker and reconciles a lost conditional write without resending it',async()=>{
  const {state,writes,linkPreview,link}=fixture({corrected:true,mutation:'lost_response'});
  const approved=await linkPreview();
  state.otherMarker=true;
  await assert.rejects(link(approved),/conflicts with an existing Shopify product link/);
  assert.deepEqual(writes,[]);
  state.otherMarker=false;
  assert.deepEqual(await link(approved),{status:'linked'});
  assert.equal(writes.length,1);
});

function groupedFixture({corrected=false,linked=false,mutation='ok'}={}) {
  const scope={shop,currentAppInstallation:{id:installId,accessScopes:[{handle:'write_inventory'},{handle:'write_products'}]}};
  const parent={id:87,parent_id:0,type:'variable',name:'Fixture',slug:'fixture',status:'publish',
    attributes:[{id:9,name:'Color',variation:true}],variations:[871,872],manage_stock:false,backorders:'no'};
  const retainedProduct={id:gid('Product',1),handle:parent.slug,status:'ACTIVE',
    metafield:linked?{value:JSON.stringify([conn.url,'woo:87'])}:null};
  const duplicateProduct={id:gid('Product',2),handle:'other-fixture',status:'ACTIVE',metafield:null};
  const source=[], retained=[], duplicates=[], requests=[];
  for (const [index,color] of ['Blue','Red'].entries()) {
    const variationSku=sku+'-'+color.toUpperCase(), retainedId=index*2+1, duplicateId=retainedId+1;
    source.push({id:871+index,parent_id:87,status:'publish',sku:variationSku,
      attributes:[{id:9,name:'Color',option:color}],virtual:false,price:'9.00',regular_price:'10.00',
      manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'});
    const options={sku:variationSku,selectedOptions:[{name:'Color',value:color}]};
    retained.push(stockVariant(retainedId,true,{...options,product:retainedProduct}));
    duplicates.push(stockVariant(duplicateId,corrected,{...options,product:duplicateProduct}));
    requests.push(parseDuplicateStockRequest(parent.id,String(retainedId),String(duplicateId)));
  }
  const variants=[...retained,...duplicates];
  const reads=[], writes=[], wooReads=[];
  const state={retainedProduct,duplicateProduct,parent,source,retained,duplicates,competitors:[],
    sourceOwnerParent:parent.id,missingParent:false,barcodeSearchHasOwner:true,
    secondaryInstallation:null,productReads:0,currency:'BDT',updatedAt:'2026-12-01T16:41:24Z',observe:()=>{},afterLink:()=>{}};
  let scopeReads=0;
  const installationScope=id=>({...scope,currentAppInstallation:{...scope.currentAppInstallation,id}});
  const owner=variant=>({id:variant.id,sku:variant.sku,product:{id:variant.product.id}});
  const query=async(document,variables,options)=>{
    const [,kind,name]=/^(query|mutation) (\w+)/.exec(document) ?? [];
    if (kind==='mutation') {
      assert.equal(name,'StoreCloneLinkSource');
      const value=JSON.stringify([conn.url,'woo:87']);
      assert.deepEqual(variables.fields,[{ownerId:retainedProduct.id,namespace:'$app',key:'storeclone_source_identity',type:'json',value,compareDigest:null}]);
      assert.deepEqual(options,{retryThrottles:false});
      assert.equal(retainedProduct.metafield,null);
      writes.push(name);
      if (mutation==='uncertain') throw Error('Unknown mutation outcome');
      retainedProduct.metafield={value};
      state.updatedAt='2026-12-01T16:42:24Z';
      state.afterLink();
      if (mutation==='lost_response') throw Error('Response was lost');
      return {metafieldsSet:{metafields:[{value}],userErrors:[]}};
    }
    assert.equal(kind,'query');
    reads.push(name);
    await state.observe(name,variables);
    if (name==='StoreCloneDuplicateTrackingScope') {
      const secondPair=scopeReads++%2===1;
      return structuredClone(installationScope(secondPair && state.secondaryInstallation || installId));
    }
    if (name==='StoreCloneStockTrackingEvidence') {
      assert.match(document,/includeInactive:true/);
      return structuredClone({shop,nodes:variables.ids.map(id=>variants.find(row=>row.id===id) ?? null)});
    }
    if (name==='StoreCloneDuplicateTrackingOwners') {
      const rows=[...variants,...state.competitors].filter(row=>variables.q===`sku:"${row.sku}"`);
      const installation=rows[0]?.sku===source[1].sku && state.secondaryInstallation || installId;
      return structuredClone({...installationScope(installation),productVariants:graphPage(rows.map(owner))});
    }
    if (name==='ProductHandles') {
      return structuredClone({products:graphPage([retainedProduct,duplicateProduct,...state.competitors.map(row=>row.product)])});
    }
    if (name==='CutoverProduct') {
      state.productReads++;
      assert.deepEqual(variables,{id:retainedProduct.id});
      return structuredClone({product:{...retainedProduct,title:parent.name,updatedAt:state.updatedAt,
        options:[{id:gid('ProductOption',9),name:'Color'}],variants:graphPage(retained)}});
    }
    if (name==='StoreCloneRetainedLinkBarcodes') {
      return structuredClone({...scope,nodes:variables.ids.map(id=>{
        const row=variants.find(variant=>variant.id===id);
        return {id,sku:row.sku,barcode:row.barcode??null,barcodes:graphPage(row.extraBarcodes??[])};
      })});
    }
    if (name==='StoreCloneVariantBarcodes') return {nodes:variables.ids.map(id=>({id,barcodes:graphPage(retained.find(row=>row.id===id).extraBarcodes??[])}))};
    if (name==='StoreCloneVariantIdentifiers') {
      const expected=retained[0];
      assert.equal(variables.q,`barcode:"${expected.barcode}"`);
      const rows=state.barcodeSearchHasOwner?[{id:expected.id,sku:expected.sku,barcode:expected.barcode}]:[];
      return structuredClone({...scope,productVariants:graphPage(rows)});
    }
    throw Error(`Unexpected read ${name}`);
  };
  const fetcher=async(url,options)=>{
    assert.equal(options.method,'GET');
    const {origin,pathname,searchParams}=new URL(url);
    assert.equal(origin,conn.url);
    wooReads.push({pathname,include:searchParams.get('include'),cache:options.cache});
    reads.push(pathname);
    state.observe(pathname,searchParams);
    if (pathname.endsWith('/settings/general/woocommerce_currency')) return Response.json({value:state.currency});
    let body;
    if (pathname.endsWith('/products/87/variations')) body=source;
    else {
      assert.ok(pathname.endsWith('/products'));
      if (searchParams.has('sku')) {
        assert.equal(searchParams.get('status'),'any');
        assert.equal(searchParams.get('context'),'edit');
        const skus=searchParams.get('sku').split(',');
        body=source.filter(row=>skus.includes(row.sku)).map(({id,parent_id,sku})=>({
          id,parent_id:id===source[1].id?state.sourceOwnerParent:parent_id,sku,
        }));
      } else {
        assert.equal(searchParams.get('include'),'87');
        body=state.missingParent?[]:[parent];
      }
    }
    return Response.json(body,{headers:{'x-wp-total':String(body.length),'x-wp-totalpages':body.length?'1':'0'}});
  };
  return {state,requests,reads,writes,wooReads,
    preview:(inputs=requests,options={})=>previewRetainedProductGroup(conn,inputs,{query,fetcher,...options}),
    apply:(preview,options={})=>applyRetainedProductGroup(preview,conn,{query,fetcher,confirmed:true,...options})};
}

test('proves both duplicate SKU siblings in one read-only retained product group',async t=>{
  for (const [label,options,state,rowStatus,linked] of [
    ['corrections pending',{},'corrections_required','correction_required',false],
    ['all corrected',{corrected:true},'ready','already_corrected',false],
    ['retained product already linked',{corrected:true,linked:true},'already_linked','already_corrected',true],
  ]) await t.test(label,async()=>{
    const f=groupedFixture(options);
    const report=await f.preview();
    assert.equal(report.state,state);
    assert.equal(report.fullProductVerified,true);
    assert.equal(report.linked,linked);
    assert.equal(report.wooProductId,87);
    assert.deepEqual(report.shop,shop);
    assert.deepEqual(report.retained,{id:gid('Product',1),handle:'fixture'});
    assert.deepEqual(report.rows.map(({retained,duplicate,sku,status})=>[retained.id,duplicate.id,sku,status]),
      f.requests.map((row,index)=>[row.retainedVariantId,row.duplicateVariantId,f.state.source[index].sku,rowStatus]));
    assert.equal(f.state.productReads,2,'The retained product is read in both proof rounds');
    assert.deepEqual(f.writes,[]);
  });
});

test('holds full product proof when one sibling has a third unlisted SKU owner',async()=>{
  const f=groupedFixture({corrected:true});
  f.state.competitors.push(stockVariant(5,true,{sku:f.state.source[1].sku,
    product:{id:gid('Product',5),handle:'unlisted-competitor',status:'UNLISTED',metafield:null}}));
  const report=await f.preview();
  assert.equal(report.state,'held');
  assert.equal(report.fullProductVerified,false);
  assert.equal(report.retained,null);
  assert.deepEqual(report.rows.map(row=>row.status),['already_corrected','held']);
  assert.deepEqual(f.writes,[]);
});

test('rejects mixed Woo parents, reused Shopify IDs and invalid pair inputs before any reads',async()=>{
  const f=groupedFixture();
  const [first,second]=f.requests;
  for (const inputs of [
    [],[first,{...second,wooProductId:99}], [first,{...second,duplicateVariantId:first.retainedVariantId}],
    [first,{...second,retainedVariantId:gid('Product',3)}],
    [first,{...second,wooProductId:'99999999999999999999'}],
  ]) await assert.rejects(f.preview(inputs));
  assert.deepEqual(f.reads,[]);
  assert.deepEqual(f.writes,[]);
});

test('holds when a selected SKU belongs to a different WooCommerce parent',async()=>{
  const f=groupedFixture({corrected:true});
  f.state.sourceOwnerParent=99;
  const report=await f.preview();
  assert.equal(report.state,'held');
  assert.equal(report.fullProductVerified,false);
  assert.deepEqual(f.writes,[]);
});

test('grouped verification brackets each SKU owner round with shared inventory reads',async()=>{
  const f=groupedFixture({corrected:true});
  const observations=[];
  f.state.observe=(operation,variables)=>{
    if (operation==='StoreCloneStockTrackingEvidence') observations.push(variables.ids);
    if (operation==='StoreCloneDuplicateTrackingOwners') observations.push(variables.q);
  };
  assert.equal((await f.preview()).state,'ready');
  assert.equal(f.wooReads.filter(row=>row.include==='87').length,2);
  assert.equal(f.wooReads.filter(row=>row.pathname.endsWith('/products/87/variations')).length,2);
  assert.ok(f.wooReads.every(row=>row.cache==='no-store'));
  const ids=f.requests.flatMap(({retainedVariantId,duplicateVariantId})=>[retainedVariantId,duplicateVariantId]);
  const owners=f.state.source.map(({sku})=>`sku:"${sku}"`);
  assert.deepEqual(observations,[ids,...owners,ids,ids,...owners,ids]);
  assert.deepEqual(f.writes,[]);
});

test('retained verification holds the family when one sibling gains stock at an inactive location',async()=>{
  const f=groupedFixture({corrected:true});
  const duplicate=f.state.duplicates[1];
  let observations=0;
  f.state.observe=(operation,variables)=>{
    if (operation==='StoreCloneStockTrackingEvidence' && variables.ids.includes(duplicate.id) && ++observations===2) {
      duplicate.inventoryItem.inventoryLevels.nodes[1].quantities.find(row=>row.name==='incoming').quantity=1;
    }
  };
  const report=await f.preview();
  assert.ok(observations>=2);
  assert.equal(report.state,'held');
  assert.equal(report.fullProductVerified,false);
  assert.deepEqual(report.rows.map(row=>row.status),['already_corrected','held']);
  assert.deepEqual(f.writes,[]);
});

test('a shared inventory item across pairs holds the family without granting link authority',async()=>{
  const f=groupedFixture({corrected:true});
  const [first,second]=f.state.duplicates.map(row=>row.inventoryItem);
  second.id=first.id;
  second.inventoryLevels=structuredClone(first.inventoryLevels);

  const report=await f.preview();
  assert.equal(report.state,'held');
  assert.equal(report.fullProductVerified,false);
  assert.deepEqual(report.rows.map(row=>row.status),['held','held']);
  assert.equal(f.reads.filter(name=>name==='StoreCloneStockTrackingEvidence').length,1);
  assert.ok(!f.reads.includes('StoreCloneDuplicateTrackingOwners'));

  const reads=f.reads.length;
  await assert.rejects(f.apply(report),/Confirm the current retained product group first/);
  assert.equal(f.reads.length,reads);
  assert.deepEqual(f.writes,[]);
});

test('grouped verification does not fall back to per-pair reads when the exact WooCommerce parent is absent',async()=>{
  const f=groupedFixture({corrected:true});
  f.state.missingParent=true;
  const report=await f.preview();
  assert.equal(report.state,'held');
  assert.equal(report.fullProductVerified,false);
  assert.equal(report.retained,null);
  assert.deepEqual(report.rows.map(row=>row.status),['held','held']);
  assert.equal(f.wooReads.filter(row=>row.include==='87').length,1);
  assert.equal(f.reads.filter(name=>name==='StoreCloneStockTrackingEvidence').length,0);
  assert.deepEqual(f.writes,[]);
});

test('holds the group when internally consistent pairs resolve to different app installations',async()=>{
  const f=groupedFixture({corrected:true});
  f.state.secondaryInstallation=gid('AppInstallation',7);
  await assert.rejects(f.preview(),/Shopify destination or StoreClone installation changed/);
  assert.deepEqual(f.writes,[]);
});

test('grouped verification requires a known retained barcode to appear under the exact native owner',async t=>{
  for (const barcodeSearchHasOwner of [false,true]) await t.test(barcodeSearchHasOwner?'owner is present':'owner is absent',async()=>{
    const f=groupedFixture({corrected:true});
    const barcode='036000291452';
    f.state.source[0].global_unique_id=barcode;
    f.state.retained[0].barcode=barcode;
    f.state.retained[0].extraBarcodes=[{value:barcode}];
    f.state.barcodeSearchHasOwner=barcodeSearchHasOwner;
    const report=await f.preview();
    assert.equal(report.state,barcodeSearchHasOwner?'ready':'held');
    assert.equal(report.fullProductVerified,barcodeSearchHasOwner);
    assert.ok(f.reads.includes('StoreCloneVariantIdentifiers'));
    assert.deepEqual(f.writes,[]);
  });
});

test('rechecks grouped source bytes and handles a changed Shopify SKU owner during verification',async t=>{
  for (const [label,change] of [
    ['source price changes without changing identity or options',(f,operation)=>{
      if (!operation.endsWith('/products/87/variations') || !f.state.productReads) return false;
      f.state.source[1].price='8.75';
      return true;
    }],
    ['same SKU gains a third owner',(f,operation)=>{
      if (operation!=='StoreCloneDuplicateTrackingOwners' || !f.state.productReads) return false;
      f.state.competitors.push(stockVariant(5,true,{sku:f.state.source[1].sku,
        product:{id:gid('Product',5),handle:'late-owner',status:'UNLISTED',metafield:null}}));
      return true;
    }],
  ]) await t.test(label,async()=>{
    const f=groupedFixture({corrected:true});
    let changed=false;
    f.state.observe=operation=>{if (!changed) changed=change(f,operation);};
    const report=await f.preview();
    assert.equal(changed,true,'The initial product resolved before the fixture changed');
    assert.equal(report.state,'held');
    assert.equal(report.fullProductVerified,false);
    assert.deepEqual(f.writes,[]);
  });
});

test('saves only the marker for one issued complete group and replays without writing',async()=>{
  const f=groupedFixture({corrected:true});
  const approved=await f.preview();
  assert.equal(approved.state,'ready');
  const calls=f.reads.length;
  await assert.rejects(f.apply(structuredClone(approved)),/current retained product group/);
  await assert.rejects(f.apply(approved,{confirmed:false}),/current retained product group/);
  assert.equal(f.reads.length,calls);
  assert.deepEqual(await f.apply(approved),{status:'linked'});
  assert.deepEqual(f.writes,['StoreCloneLinkSource']);
  assert.deepEqual(f.state.retainedProduct.metafield,{value:JSON.stringify([conn.url,'woo:87'])});
  assert.equal(f.state.duplicateProduct.metafield,null);
  assert.deepEqual(await f.apply(approved),{status:'already_linked'});
  const replay=await f.preview();
  assert.equal(replay.state,'already_linked');
  assert.deepEqual(await f.apply(replay),{status:'already_linked'});
  assert.deepEqual(f.writes,['StoreCloneLinkSource']);
  assert.ok(f.wooReads.every(row=>row.cache==='no-store'));
});

test('a pending group cannot gain authority by editing the report or by correcting stock after preview',async()=>{
  const f=groupedFixture(), approved=await f.preview();
  assert.equal(approved.state,'corrections_required');
  for(const variant of f.state.duplicates){variant.inventoryItem.tracked=true;variant.availableForSale=false;}
  approved.state='ready';
  await assert.rejects(f.apply(approved),/current retained product group/);
  assert.deepEqual(f.writes,[]);
  assert.equal((await f.preview()).state,'ready');
});

test('group confirmation holds changed Woo revision, currency, stock, or ownership before any marker write',async t=>{
  for(const [label,change] of [
    ['Woo variation price',f=>{f.state.source[1].price='8.75';}],
    ['Woo currency',f=>{f.state.currency='USD';}],
    ['duplicate tracking',f=>{f.state.duplicates[1].inventoryItem.tracked=false;f.state.duplicates[1].availableForSale=true;}],
    ['extra marker owner',f=>{f.state.duplicateProduct.metafield={value:JSON.stringify([conn.url,'woo:87'])};}],
    ['new SKU owner',f=>{f.state.competitors.push(stockVariant(5,true,{sku:f.state.source[1].sku,
      product:{id:gid('Product',5),handle:'late-owner',status:'UNLISTED',metafield:null}}));}],
    ['new installation',f=>{f.state.secondaryInstallation=gid('AppInstallation',9);}],
  ])await t.test(label,async()=>{
    const f=groupedFixture({corrected:true}), approved=await f.preview();
    change(f);
    await assert.rejects(f.apply(approved),/differs from the preview|installation changed/);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.state.retainedProduct.metafield,null);
  });
});

test('reconciles lost group responses only through exact post-write proof and invalidates unverified plans',async t=>{
  for(const [label,mutation,drift] of [
    ['lost with exact marker','lost_response',false],['lost with other state change','lost_response',true],['unknown without marker','uncertain',false],
  ])await t.test(label,async()=>{
    const f=groupedFixture({corrected:true,mutation}), approved=await f.preview();
    if(drift)f.state.afterLink=()=>{f.state.source[1].price='8.75';};
    if(mutation==='lost_response'&&!drift){
      assert.deepEqual(await f.apply(approved),{status:'linked'});
      assert.deepEqual(await f.apply(approved),{status:'already_linked'});
    }else{
      await assert.rejects(f.apply(approved),/link could not be verified/);
      await assert.rejects(f.apply(approved),/current retained product group/);
    }
    assert.deepEqual(f.writes,['StoreCloneLinkSource']);
  });
});

test('two issued groups for the same Shopify product cannot dispatch concurrently',async()=>{
  const f=groupedFixture({corrected:true}), first=await f.preview(), second=await f.preview([...f.requests].reverse());
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  f.state.observe=async name=>{
    if(name==='StoreCloneDuplicateTrackingScope'){
      entered.resolve();
      await release.promise;
    }
  };
  const writing=f.apply(first);
  try {
    await entered.promise;
    await assert.rejects(f.apply(second),/already being verified/);
    assert.deepEqual(f.writes,[]);
  }finally{release.resolve();}
  assert.deepEqual(await writing,{status:'linked'});
  assert.deepEqual(await f.apply(second),{status:'already_linked'});
  assert.deepEqual(f.writes,['StoreCloneLinkSource']);
});
