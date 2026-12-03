import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyDuplicateStockCorrection} from '../shopify-hosted/extensions/targeted-product-links/src/duplicate-stock-correction.js';
import {parseDuplicateStockBatch, previewDuplicateStockBatch} from '../shopify-hosted/extensions/targeted-product-links/src/duplicate-stock-batch.js';

const conn = connection('https://stock.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid = (type,id) => `gid://shopify/${type}/${id}`;
const header = 'woo_product_id,retained_variant_id,duplicate_variant_id';
const inputs = '87,1,2\n88,3,4\n89,5,6';
const shop = {id:gid('Shop',1),myshopifyDomain:'stock-qa.myshopify.com'};
const installation = {id:gid('AppInstallation',3),accessScopes:[{handle:'write_inventory'}]};
const quantities = ['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'];

function fixture({corrected = [88], held = [89], beforeEvidence = () => {}} = {}) {
  const pairs = new Map(), scopes = [], started = [], operations = [];
  for (const [id,retainedId,duplicateId] of [[87,1,2],[88,3,4],[89,5,6]]) {
    const sku = 'STOCK-'+id, slug = 'fixture-'+id;
    const source = {id,parent_id:0,type:'simple',name:'Stock fixture',slug,status:'publish',sku,
      virtual:false,price:'9.00',regular_price:'10.00',manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'};
    const variant = (variantId, retain) => {
      const tracked=retain || corrected.includes(id);
      const level = (location,active) => ({
        id:gid('InventoryLevel',location+'?inventory_item_id='+variantId),isActive:active,
        location:{id:gid('Location',location),isActive:active},
        quantities:quantities.map(name=>({name,quantity:!retain&&!active&&held.includes(id)&&name==='incoming'?1:0})),
      });
      return {id:gid('ProductVariant',variantId),sku,availableForSale:!tracked,inventoryQuantity:0,inventoryPolicy:'DENY',
        product:{id:gid('Product',variantId),handle:retain?slug:'duplicate-'+id,status:'ACTIVE',metafield:null},
        selectedOptions:[{name:'Title',value:'Default Title'}],
        inventoryItem:{id:gid('InventoryItem',variantId),sku,tracked,requiresShipping:true,trackedEditable:{locked:false},
          inventoryLevels:{nodes:[level(7,true),level(8,false)],pageInfo:{hasNextPage:false,endCursor:null}}}};
    };
    pairs.set(id,{source,nodes:[variant(retainedId,true),variant(duplicateId,false)]});
  }
  const query = async (document,variables) => {
    assert.match(document,/^query /,'Batch preview must issue no mutations');
    const [,operation] = /^query (\w+)/.exec(document);
    operations.push(operation);
    if (operation==='StoreCloneDuplicateTrackingScope') {
      scopes.push(operation);
      return {shop,currentAppInstallation:installation};
    }
    if (operation==='StoreCloneStockTrackingEvidence') {
      const pair = [...pairs.values()].find(({nodes})=>nodes[0].id===variables.ids[0]);
      assert.ok(pair);
      assert.deepEqual(variables.ids,pair.nodes.map(row=>row.id));
      assert.match(document,/includeInactive:true/);
      if (!started.includes(pair.source.id)) {
        started.push(pair.source.id);
        await beforeEvidence(pair.source.id);
      }
      return structuredClone({shop,nodes:pair.nodes});
    }
    assert.equal(operation,'StoreCloneDuplicateTrackingOwners');
    const pair = [...pairs.values()].find(({source})=>variables.q==='sku:"'+source.sku+'"');
    assert.ok(pair);
    return {shop,currentAppInstallation:installation,productVariants:{pageInfo:{hasNextPage:false},
      nodes:pair.nodes.map(({id,sku,product})=>({id,sku,product:{id:product.id}}))}};
  };
  const fetcher = async (target,options) => {
    assert.equal(options.method,'GET');
    const url = new URL(target);
    assert.equal(url.origin,conn.url);
    if (url.pathname.endsWith('/settings/general/woocommerce_currency')) return Response.json({value:'BDT'});
    assert.match(url.pathname,/\/products$/);
    const sku=url.searchParams.get('sku');
    const pair=sku ? [...pairs.values()].find(({source})=>source.sku===sku) : pairs.get(Number(url.searchParams.get('include')));
    assert.ok(pair);
    if (sku) {
      assert.equal(url.searchParams.get('status'),'any');
      assert.equal(url.searchParams.get('context'),'edit');
    }
    const {source} = pair;
    const body = sku ? [{id:source.id,parent_id:0,sku}] : [source];
    return Response.json(body,{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  };
  return {query,fetcher,scopes,started,operations};
}

test('parses up to 25 exact pairs with a header or whitespace and permits repeated Woo parents', () => {
  const rows = parseDuplicateStockBatch(header+'\r\n87,1,'+gid('ProductVariant',2)+'\r\n87 3 4');
  assert.deepEqual(rows,[
    {wooProductId:87,retainedVariantId:gid('ProductVariant',1),duplicateVariantId:gid('ProductVariant',2)},
    {wooProductId:87,retainedVariantId:gid('ProductVariant',3),duplicateVariantId:gid('ProductVariant',4)},
  ]);
  const many = count => Array.from({length:count},(_,i)=>`87,${2*i+1},${2*i+2}`).join('\n');
  assert.equal(parseDuplicateStockBatch(many(25)).length,25);
  for (const invalid of ['',header,'id,retained,duplicate\n87,1,2','087,1,2','87,1,1','87,1,2,3',
    '87,1,'+gid('Product',2),'87,1,2\n88,3,1','87,1,2\n88,2,3','87,1,2\n88,3,'+gid('ProductVariant',2),many(26)]) {
    assert.throws(()=>parseDuplicateStockBatch(invalid),Error,invalid);
  }
});

test('validates the whole submitted batch again before performing any reads', async () => {
  const rows = parseDuplicateStockBatch(inputs);
  const noRead=()=>assert.fail('Invalid batch must not perform reads');
  const options={query:noRead,fetcher:noRead};
  for (const invalid of [[],[rows[0],undefined],[rows[0],{...rows[1],duplicateVariantId:rows[0].retainedVariantId}],
    [rows[0],{...rows[1],wooProductId:'087'}],Array.from({length:26},()=>rows[0])]) {
    await assert.rejects(previewDuplicateStockBatch(conn,invalid,options),error=>!(error instanceof assert.AssertionError));
  }
});

test('reports ready, already corrected and held through the exact stock guard without granting apply authority', async () => {
  const woo = fixture();
  const progress = [];
  const report = await previewDuplicateStockBatch(conn,parseDuplicateStockBatch(inputs),{
    ...woo,progress:(...args)=>progress.push(args),
  });
  assert.deepEqual(report.shop,shop);
  assert.deepEqual(report.counts,{ready:1,alreadyCorrected:1,held:1});
  assert.deepEqual(report.rows.map(row=>[row.wooProductId,row.status]),[[87,'ready'],[88,'already_corrected'],[89,'held']]);
  assert.deepEqual(report.rows[0],{...parseDuplicateStockBatch(inputs)[0],status:'ready',sku:'STOCK-87',
    retained:{id:gid('ProductVariant',1),handle:'fixture-87'},duplicate:{id:gid('ProductVariant',2),handle:'duplicate-87'}});
  assert.match(report.rows[2].reason,/zero stock at every level/);
  assert.deepEqual(progress.at(-1),[3,3]);
  assert.ok(woo.operations.includes('StoreCloneDuplicateTrackingOwners'));
  for (const row of report.rows) await assert.rejects(
    applyDuplicateStockCorrection(row,conn,{confirmed:true,query:woo.query,fetcher:woo.fetcher}),/Confirm the current stock correction preview/,
  );
});

test('keeps input ordering when the second pair fails first and sanitizes unexpected failures', async () => {
  const first = Promise.withResolvers(), failed = Promise.withResolvers();
  const woo = fixture({beforeEvidence:async id=>{
    if (id===87) await first.promise;
    if (id===88) {
      failed.resolve();
      throw Error('fixture-private https://stock.example.com/?secret=hidden');
    }
  }});
  const preview = previewDuplicateStockBatch(conn,parseDuplicateStockBatch(inputs),woo);
  await failed.promise;
  assert.deepEqual(woo.started,[87,88]);
  assert.equal(woo.scopes.length,2);
  first.resolve();
  const result = await preview;
  assert.deepEqual(result.rows.map(row=>[row.wooProductId,row.status]),[[87,'ready'],[88,'held'],[89,'held']]);
  assert.equal(result.rows[1].reason,'The pair could not be verified. Run a fresh preview.');
  assert.doesNotMatch(JSON.stringify(result),/fixture-private|secret=hidden/);
});

test('drains current pair reads on cancellation and releases no partial report or next pair', async () => {
  const gates = [Promise.withResolvers(),Promise.withResolvers()], started = Promise.withResolvers();
  let stop = false, settled = false, drains = 0;
  const woo = fixture({beforeEvidence:async id=>{
    if (id===88) started.resolve();
    await gates[id-87].promise;
    drains++;
  }});
  const preview = previewDuplicateStockBatch(conn,parseDuplicateStockBatch(inputs),{...woo,stop:()=>stop});
  const outcome = preview.finally(()=>{settled=true;});
  const rejected = assert.rejects(outcome,/Stock correction stopped/);
  await started.promise;
  assert.deepEqual(woo.started,[87,88]);
  stop=true;
  gates[1].resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(drains,1);
  assert.equal(settled,false);
  gates[0].resolve();
  await rejected;
  assert.equal(drains,2);
  assert.deepEqual(woo.started,[87,88]);
  assert.equal(woo.scopes.length,2);
});
