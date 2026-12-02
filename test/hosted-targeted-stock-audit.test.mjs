import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {parseStockAuditIds, prepareStockAudit} from '../shopify-hosted/extensions/catalog-audit/src/catalog-audit-export.js';

const conn = connection('https://example.com', 'ck_' + 'a'.repeat(40), 'cs_' + 'b'.repeat(40));
const shop = {id:'gid://shopify/Shop/1',name:'Destination',myshopifyDomain:'destination.myshopify.com',currencyCode:'BDT'};
const location = {id:'gid://shopify/Location/2',name:'Fulfillment',isActive:true};

function fixture({drift = false} = {}) {
  const requests = [], operations = [];
  const product = {id:87,type:'simple',status:'publish',slug:'legacy-cream',name:'Cream',sku:'SKU-87',
    price:'80',regular_price:'80',virtual:false,manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'};
  function owner(id,tracked,inventoryLevel,requiresShipping = true) {
    return {id:`gid://shopify/ProductVariant/${id}`,sku:'SKU-87',inventoryQuantity:10,inventoryPolicy:'DENY',
      product:{id:`gid://shopify/Product/${id}`,handle:`cream-${id}`,status:'ACTIVE'},
      inventoryItem:{id:`gid://shopify/InventoryItem/${id}`,tracked,requiresShipping,inventoryLevel}};
  }
  const nodes = [
    owner(1,true,{location:{id:location.id},quantities:[{name:'available',quantity:0}]}),
    owner(2,true,null),
    owner(3,false,null,false),
  ];
  const query = async (document, variables) => {
    const name = /^query (\w+)/.exec(document)?.[1];
    operations.push(name);
    if (name === 'StoreCloneStockAuditTarget') return {shop};
    assert.equal(name,'StoreCloneTargetedStockOwners');
    assert.deepEqual(variables,{location:location.id,q:'sku:"SKU-87"',first:100});
    return {shop,location,productVariants:{nodes,pageInfo:{hasNextPage:false}}};
  };
  let reads = 0;
  const fetcher = async (request, options) => {
    assert.equal(options.method,'GET');
    const url = new URL(request), path = url.pathname.split('/wc/v3/')[1];
    requests.push(path);
    if (path === 'settings/general/woocommerce_currency') return Response.json({value:'BDT'});
    assert.equal(path,'products');
    assert.equal(url.searchParams.get('include'),'87');
    reads++;
    const updated = {...product,related_ids:[reads],stock_quantity:drift && reads>1 ? 2 : 0};
    return Response.json([updated],{headers:{'x-wp-total':'1','x-wp-totalpages':'1'}});
  };
  return {query,fetcher,requests,operations};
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
