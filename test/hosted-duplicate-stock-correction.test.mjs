import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyDuplicateStockCorrection, parseDuplicateStockRequest, previewDuplicateStockCorrection} from '../shopify-hosted/extensions/targeted-product-links/src/duplicate-stock-correction.js';

const conn=connection('https://fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const request=parseDuplicateStockRequest(87,'1','2');
const shop={id:gid('Shop',1),myshopifyDomain:'stock-qa.myshopify.com'};
const installId=gid('AppInstallation',3);
const sku='STOCK-87';
const quantities=['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'];

function fixture({mutation='success'}={}) {
  const scope={shop,currentAppInstallation:{id:installId,accessScopes:[{handle:'write_inventory'}]}};
  const source={id:87,parent_id:0,type:'simple',name:'Fixture',slug:'fixture',status:'publish',sku,
    virtual:false,price:'9.00',regular_price:'10.00',manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'};
  const variant=(id,tracked)=>({id:gid('ProductVariant',id),sku,availableForSale:!tracked,inventoryQuantity:0,inventoryPolicy:'DENY',
    selectedOptions:[{name:'Title',value:'Default Title'}],product:{id:gid('Product',id),handle:tracked?'fixture':'other-fixture',status:'ACTIVE',metafield:null},
    inventoryItem:{id:gid('InventoryItem',id),sku,tracked,requiresShipping:true,trackedEditable:{locked:false},
      inventoryLevels:{nodes:[level(id,7,true),level(id,8,false)],pageInfo:{hasNextPage:false,endCursor:null}}}});
  function level(item,id,active) {
    return {id:gid('InventoryLevel',`${id}?inventory_item_id=${item}`),isActive:active,
      location:{id:gid('Location',id),isActive:active},quantities:quantities.map(name=>({name,quantity:0}))};
  }
  const retained=variant(1,true), duplicate=variant(2,false), writes=[], queries=[];
  const state={source,retained,duplicate,scope,ownerCount:1,extraShopifyOwner:false};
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
      const rows=state.extraShopifyOwner?[retained,duplicate,variant(4,true)]:[retained,duplicate];
      return structuredClone({...scope,productVariants:{nodes:rows.map(v=>({id:v.id,sku:v.sku,product:{id:v.product.id}})),pageInfo:{hasNextPage:false}}});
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
    apply:(preview,options={})=>applyDuplicateStockCorrection(preview,conn,{confirmed:true,...transport,...options})};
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
