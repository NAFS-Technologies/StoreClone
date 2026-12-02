import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {parseStockAuditIds, prepareStockAudit} from '../shopify-hosted/extensions/catalog-audit/src/catalog-audit-export.js';

const conn = connection('https://example.com', 'ck_' + 'a'.repeat(40), 'cs_' + 'b'.repeat(40));
const shop = {id:'gid://shopify/Shop/1',name:'Destination',myshopifyDomain:'destination.myshopify.com',currencyCode:'BDT'};
const location = {id:'gid://shopify/Location/2',name:'Fulfillment',isActive:true};
const states = ['available','on_hand','committed','incoming','reserved','damaged','safety_stock','quality_control'];

function fixture({drift = false, tracking = false, extraOwner = false, incoming = 0, changes = false, active = true,
  wooOwners = 'unique', afterWooProof = ''} = {}) {
  const requests = [], operations = [], skuReads = [];
  const product = {id:87,type:'simple',status:'publish',slug:'legacy-cream',name:'Cream',sku:'SKU-87',
    price:'80',regular_price:'80',virtual:false,manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'};
  function owner(id,tracked,inventoryLevel,requiresShipping = true) {
    return {id:`gid://shopify/ProductVariant/${id}`,sku:'SKU-87',inventoryQuantity:10,inventoryPolicy:'DENY',
      product:{id:`gid://shopify/Product/${id}`,handle:`cream-${id}`,status:'ACTIVE'},
      inventoryItem:{id:`gid://shopify/InventoryItem/${id}`,tracked,requiresShipping,inventoryLevel}};
  }
  const untracked = {...owner(3,false,null),inventoryQuantity:0};
  const nodes = tracking ? (extraOwner ? [owner(1,true,null),untracked] : [untracked]) : [
    owner(1,true,{location:{id:location.id},quantities:[{name:'available',quantity:0}]}),
    owner(2,true,null),
    owner(3,false,null,false),
  ];
  let observations = 0;
  const query = async (document, variables) => {
    const name = /^query (\w+)/.exec(document)?.[1];
    operations.push(name);
    if (name === 'StoreCloneStockAuditTarget') return {shop};
    if (name === 'StoreCloneStockTrackingEvidence') {
      assert.deepEqual(variables.ids,[untracked.id]);
      assert.match(document,/includeInactive\s*:\s*true/);
      observations++;
      const level = (id,locationId,isActive,stock) => ({id:`gid://shopify/InventoryLevel/${id}?inventory_item_id=3`,isActive,
        location:{id:locationId,isActive},quantities:states.map(name=>({name,quantity:name==='incoming' ? stock :
          Number(name==='available' && locationId===location.id && afterWooProof==='quantity' && skuReads.length>0)}))});
      return {shop,nodes:[{...untracked,availableForSale:true,selectedOptions:[{name:'Title',value:'Default Title'}],
        product:{...untracked.product,metafield:{value:JSON.stringify([conn.url,'woo:87'])}},inventoryItem:{...untracked.inventoryItem,
          sku:untracked.sku,trackedEditable:{locked:false},inventoryLevels:{nodes:[
            level(10,location.id,active,0),level(11,'gid://shopify/Location/4',false,incoming + Number(changes && observations > 1)),
          ],pageInfo:{hasNextPage:false,endCursor:null}}}}]};
    }
    assert.equal(name,'StoreCloneTargetedStockOwners');
    assert.deepEqual(variables,{location:location.id,q:'sku:"SKU-87"',first:100});
    const owners = afterWooProof==='owner' && skuReads.length ? [...nodes,owner(1,true,null)] : nodes;
    return {shop,location,productVariants:{nodes:owners,pageInfo:{hasNextPage:false}}};
  };
  let reads = 0;
  const fetcher = async (request, options) => {
    assert.equal(options.method,'GET');
    const url = new URL(request), path = url.pathname.split('/wc/v3/')[1];
    requests.push(path);
    if (path === 'settings/general/woocommerce_currency') return Response.json({value:'BDT'});
    assert.equal(path,'products');
    if (url.searchParams.has('sku')) {
      skuReads.push(Object.fromEntries(url.searchParams));
      if (wooOwners === 'denied') return Response.json({code:'forbidden'},{status:403});
      const body = [{id:product.id,parent_id:wooOwners === 'wrong_parent' ? 42 : 0,sku:product.sku}];
      if (wooOwners === 'outside_batch') body.push({id:88,parent_id:0,sku:product.sku});
      const headers = wooOwners === 'incomplete' ? {} : {'x-wp-total':String(body.length),'x-wp-totalpages':'1'};
      return Response.json(body,{headers});
    }
    assert.equal(url.searchParams.get('include'),'87');
    reads++;
    const updated = {...product,related_ids:[reads],stock_quantity:drift && reads>1 ? 2 : 0};
    return Response.json([updated],{headers:{'x-wp-total':'1','x-wp-totalpages':'1'}});
  };
  return {query,fetcher,requests,operations,skuReads};
}

test('requires explicit, distinct parent IDs for the stock audit', () => {
  assert.deepEqual(parseStockAuditIds('87, 42\n13'),[13,42,87]);
  for (const value of ['', '87,87', '87,,42', '0042', '9007199254740992']) {
    assert.throws(() => parseStockAuditIds(value), /different WooCommerce product IDs/);
  }
});

test('exports exact location stock for every SKU owner and distinguishes zero, missing and untracked', async () => {
  const {requests,operations,...options} = fixture();
  const report = await prepareStockAudit(conn,{...options,location:location.id,productIds:[87]});
  assert.deepEqual(report.stockCounts,{sourceProducts:1,sourceVariants:1,sourceSkus:1,nativeVariants:3,sharedSkus:1});
  assert.deepEqual(requests,['settings/general/woocommerce_currency','products','settings/general/woocommerce_currency','products']);
  assert.deepEqual(operations,['StoreCloneStockAuditTarget','StoreCloneTargetedStockOwners','StoreCloneTargetedStockOwners']);
  const [header,...lines] = report.files[0].csv.trimEnd().split('\r\n');
  const rows = lines.map(line => Object.fromEntries(header.split(',').map((key,index) => [key,line.split(',')[index].slice(1,-1)])));
  assert.deepEqual(rows.map(row => [row.shopify_location_id,row.ownership,row.shopify_location_available,row.shopify_aggregate_quantity,row.quantity_match,row.shipping_match]),[
    [location.id,'duplicate_shopify_sku','0','10','matched','matched'],
    [location.id,'duplicate_shopify_sku','','10','shopify_level_missing','matched'],
    [location.id,'duplicate_shopify_sku','','10','shopify_untracked','different'],
  ]);
});

test('holds the export when WooCommerce changes stock during the destination read', async () => {
  const options = fixture({drift:true});
  await assert.rejects(prepareStockAudit(conn,{...options,location:location.id,productIds:[87]}),/stock, variant ownership, or shipping fields changed/);
});

test('previews only the linked zero-stock item and reports inactive inventory, missing active levels and duplicate SKU ownership', async () => {
  for (const [options,verdict,candidates,identityReview,inventoryReview] of [
    [{},'candidate',1,0,0],
    [{incoming:2},'nonzero_or_unverified_stock',0,0,1],
    [{extraOwner:true},'source_identity_review',0,1,0],
    [{active:false},'no_active_level_at_selected_location',0,0,1],
  ]) {
    const {operations,skuReads,...transport} = fixture({tracking:true,...options});
    const report = await prepareStockAudit(conn,{...transport,location:location.id,productIds:[87],trackingPreview:true});
    assert.deepEqual(report.trackingCounts,{candidates,identityReview,inventoryReview,unavailable:0});
    assert.equal(report.files[0].name,'storeclone-stock-tracking-preview-1.csv');
    assert.match(report.files[0].csv,new RegExp('"'+verdict+'"'));
    assert.match(report.files[0].csv,/shopify_all_inventory_levels/);
    assert.match(report.files[0].csv,/gid:\/\/shopify\/Location\/4/);
    assert.equal(operations.filter(name=>name==='StoreCloneStockTrackingEvidence').length,2);
    assert.equal(operations.filter(name=>name==='StoreCloneTargetedStockOwners').length,candidates===1 ? 4 : 2);
    assert.deepEqual(skuReads,candidates===1 ? [{
      sku:'SKU-87',status:'any',context:'edit',_fields:'id,parent_id,sku',per_page:'100',page:'1',orderby:'id',order:'asc',
    }] : []);
  }
});

test('requires global WooCommerce SKU ownership even when the selected product is otherwise eligible', async () => {
  for (const wooOwners of ['outside_batch','wrong_parent','incomplete','denied']) {
    const {skuReads,...options} = fixture({tracking:true,wooOwners});
    const report = await prepareStockAudit(conn,{...options,location:location.id,productIds:[87],trackingPreview:true});
    assert.deepEqual(report.trackingCounts,{candidates:0,identityReview:1,inventoryReview:0,unavailable:0},wooOwners);
    assert.match(report.files[0].csv,/"source_sku_review"/);
    assert.equal(skuReads.length,1);
    assert.equal(skuReads[0].status,'any');
  }
});

test('withholds the preview when Shopify ownership or selected stock changes during the WooCommerce SKU check', async () => {
  for (const [change, reason] of [
    ['owner', /Shopify SKU ownership or selected inventory changed/],
    ['quantity', /Shopify stock or source links changed/],
  ]) {
    const {skuReads,...options} = fixture({tracking:true,afterWooProof:change});
    await assert.rejects(prepareStockAudit(conn,{...options,location:location.id,productIds:[87],trackingPreview:true}),reason);
    assert.equal(skuReads.length,1);
  }
});

test('withholds the preview when an inactive level changes on recheck', async () => {
  const options = fixture({tracking:true,changes:true});
  await assert.rejects(prepareStockAudit(conn,{...options,location:location.id,productIds:[87],trackingPreview:true}),/Shopify stock or source links changed/);
});
