import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyDuplicateStockCorrection} from '../shopify-hosted/extensions/targeted-product-links/src/duplicate-stock-correction.js';
import {applyDuplicateStockBatch, parseDuplicateStockBatch, previewDuplicateStockBatch} from '../shopify-hosted/extensions/targeted-product-links/src/duplicate-stock-batch.js';

const conn = connection('https://stock.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid = (type,id) => `gid://shopify/${type}/${id}`;
const header = 'woo_product_id,retained_variant_id,duplicate_variant_id';
const inputs = '87,1,2\n88,3,4\n89,5,6';
const shop = {id:gid('Shop',1),myshopifyDomain:'stock-qa.myshopify.com'};
const installation = {id:gid('AppInstallation',3),accessScopes:[{handle:'write_inventory'}]};
const quantities = ['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'];

function fixture({corrected = [88], held = [89], beforeEvidence = () => {},
  onEvidence = () => {}, onOwner = () => {}, onWooProduct = () => {}, onMutation,
  getInstallation = () => installation} = {}) {
  const pairs = new Map(), scopes = [], started = [], operations = [], writes = [], wooReads = [], events = [];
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
  const query = async (document,variables,options) => {
    const [,kind,operation] = /^(query|mutation) (\w+)/.exec(document) ?? [];
    operations.push(operation);
    if (kind==='mutation') {
      assert.ok(onMutation,'Batch preview must issue no mutations');
      assert.equal(operation,'StoreCloneEnableDuplicateTracking');
      const pair = [...pairs.values()].find(({nodes})=>nodes[1].inventoryItem.id===variables.id);
      assert.ok(pair,'Only the duplicate inventory item may change');
      assert.deepEqual(options,{retryThrottles:false});
      assert.deepEqual(variables,{id:pair.nodes[1].inventoryItem.id,input:{tracked:true}});
      writes.push({operation,variables});
      events.push({kind:'mutation',id:pair.source.id});
      return onMutation(pair,()=>{
        pair.nodes[1].inventoryItem.tracked=true;
        pair.nodes[1].availableForSale=false;
        return {inventoryItemUpdate:{inventoryItem:{id:variables.id,tracked:true},userErrors:[]}};
      });
    }
    assert.equal(kind,'query');
    if (operation==='StoreCloneDuplicateTrackingScope') {
      scopes.push(operation);
      return {shop,currentAppInstallation:getInstallation('scope',scopes.length)};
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
      events.push({kind:'evidence',id:pair.source.id,tracked:pair.nodes[1].inventoryItem.tracked});
      await onEvidence(pair);
      return structuredClone({shop,nodes:pair.nodes});
    }
    assert.equal(operation,'StoreCloneDuplicateTrackingOwners');
    const pair = [...pairs.values()].find(({source})=>variables.q==='sku:"'+source.sku+'"');
    assert.ok(pair);
    await onOwner(pair);
    return {shop,currentAppInstallation:getInstallation(pair.source.id,scopes.length),productVariants:{pageInfo:{hasNextPage:false},
      nodes:pair.nodes.map(({id,sku,product})=>({id,sku,product:{id:product.id}}))}};
  };
  const fetcher = async (target,options) => {
    assert.equal(options.method,'GET');
    const url = new URL(target);
    assert.equal(url.origin,conn.url);
    assert.equal(url.protocol,'https:');
    assert.equal(url.username,'');
    assert.equal(url.password,'');
    assert.equal(url.searchParams.has('consumer_key'),false);
    assert.equal(url.searchParams.has('consumer_secret'),false);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(new Headers(options.headers).get('authorization'),'Basic '+btoa(conn.key+':'+conn.secret));
    wooReads.push({cache:options.cache,url:url.pathname});
    if (url.pathname.endsWith('/settings/general/woocommerce_currency')) return Response.json({value:'BDT'});
    assert.match(url.pathname,/\/products$/);
    const sku=url.searchParams.get('sku');
    const pair=sku ? [...pairs.values()].find(({source})=>source.sku===sku) : pairs.get(Number(url.searchParams.get('include')));
    assert.ok(pair);
    if (sku) {
      assert.equal(url.searchParams.get('status'),'any');
      assert.equal(url.searchParams.get('context'),'edit');
    }
    const custom=await onWooProduct(pair,sku);
    if (custom) return custom;
    const {source} = pair;
    const body = sku ? [{id:source.id,parent_id:0,sku}] : [source];
    return Response.json(body,{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  };
  return {query,fetcher,scopes,started,operations,pairs,writes,wooReads,events};
}

function variableParentFixture({stockSnapshot = () => {}} = {}) {
  const woo = fixture({corrected:[],held:[]});
  const pairs = [woo.pairs.get(87),woo.pairs.get(88)];
  const [retained,duplicate] = pairs[0].nodes.map(({product})=>product);
  const parent = {...pairs[0].source,type:'variable',attributes:[{id:9,name:'Color',variation:true}],variations:[871,872],manage_stock:false};
  const variants = pairs.map(({source,nodes},index)=>{
    const color = ['Blue','Red'][index];
    for (const [index,node] of nodes.entries()) {
      node.product = index===0 ? retained : duplicate;
      node.selectedOptions = [{name:'Color',value:color}];
    }
    return {...source,id:parent.variations[index],parent_id:parent.id,attributes:[{id:9,name:'Color',option:color}]};
  });
  const parentReads = [], variationReads = [], inventoryReads = [], wooOwners = [], shopifyOwners = [];
  const query = async (document,variables) => {
    if (document.startsWith('query StoreCloneStockTrackingEvidence')) {
      assert.match(document,/includeInactive:true/);
      assert.deepEqual(variables.names,quantities);
      assert.equal(variables.after,null);
      inventoryReads.push([...variables.ids]);
      const nodes = structuredClone(variables.ids.map(id=>pairs.flatMap(pair=>pair.nodes).find(node=>node.id===id)));
      stockSnapshot(nodes,inventoryReads);
      return {shop,nodes};
    }
    if (document.startsWith('query StoreCloneDuplicateTrackingOwners')) shopifyOwners.push(variables.q);
    return woo.query(document,variables);
  };
  const fetcher = async (target,options) => {
    const {origin,pathname,searchParams} = new URL(target);
    assert.equal(origin,conn.url);
    assert.equal(options.method,'GET');
    assert.equal(options.cache,'no-store');
    if (pathname.endsWith('/settings/general/woocommerce_currency')) return woo.fetcher(target,options);
    let body;
    if (pathname.endsWith('/products/87/variations')) {
      variationReads.push(pathname);
      body = variants;
    } else if (searchParams.has('sku')) {
      assert.equal(searchParams.get('status'),'any');
      assert.equal(searchParams.get('context'),'edit');
      const skus = searchParams.get('sku').split(',');
      wooOwners.push(...skus);
      body = variants.filter(row=>skus.includes(row.sku)).map(({id,parent_id,sku})=>({id,parent_id,sku}));
    } else {
      assert.equal(searchParams.get('include'),'87');
      parentReads.push(pathname);
      body = [parent];
    }
    return Response.json(body,{headers:{'X-WP-Total':String(body.length),'X-WP-TotalPages':body.length?'1':'0'}});
  };
  return {query,fetcher,parentReads,variationReads,inventoryReads,wooOwners,shopifyOwners,writes:woo.writes};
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
  await assert.rejects(previewDuplicateStockBatch({...conn,url:'http://stock.example.com'},rows,options),/public HTTPS source URL/);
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

test('sibling pairs share fresh Woo catalog and Shopify all-location snapshots in each proof pass', async () => {
  const woo = variableParentFixture();
  const requests = parseDuplicateStockBatch('87,1,2\n87,3,4');
  const report = await previewDuplicateStockBatch(conn,requests,woo);
  assert.deepEqual(report.counts,{ready:2,alreadyCorrected:0,held:0});
  assert.deepEqual(report.rows.map(({status,sku})=>[status,sku]),[['ready','STOCK-87'],['ready','STOCK-88']]);
  const ids = [1,2,3,4].map(id=>gid('ProductVariant',id));
  const owners = ['STOCK-87','STOCK-87','STOCK-88','STOCK-88'];
  assert.deepEqual(woo.wooOwners.toSorted(),owners);
  assert.deepEqual(woo.shopifyOwners.toSorted(),owners.map(sku=>`sku:"${sku}"`));
  assert.deepEqual(woo.writes,[]);
  assert.deepEqual({parent:woo.parentReads.length,variations:woo.variationReads.length,inventory:woo.inventoryReads},
    {parent:2,variations:2,inventory:[ids,ids,ids,ids]});
});

test('shared inventory snapshots hold only the sibling whose inactive location changes on recheck', async () => {
  const changed = gid('ProductVariant',4);
  const woo = variableParentFixture({stockSnapshot:(nodes,reads)=>{
    if (reads.filter(ids=>ids.includes(changed)).length<=2) return;
    const row = nodes.find(node=>node.id===changed);
    if (!row) return;
    const inactive = row.inventoryItem.inventoryLevels.nodes.find(level=>!level.isActive);
    inactive.id = gid('InventoryLevel','9?inventory_item_id=4');
    inactive.location.id = gid('Location',9);
  }});
  const report = await previewDuplicateStockBatch(conn,parseDuplicateStockBatch('87,1,2\n87,3,4'),woo);
  assert.deepEqual(report.counts,{ready:1,alreadyCorrected:0,held:1});
  assert.deepEqual(report.rows.map(({duplicateVariantId,status})=>[duplicateVariantId,status]),
    [[gid('ProductVariant',2),'ready'],[changed,'held']]);
  assert.match(report.rows[1].reason,/stock evidence changed|inventory changed during verification/i);
  assert.deepEqual(woo.writes,[]);
});

test('an incomplete shared snapshot falls back to exact pairs and holds only the missing sibling', async () => {
  const missing = gid('ProductVariant',4);
  const woo = variableParentFixture({stockSnapshot:nodes=>{
    const index = nodes.findIndex(row=>row.id===missing);
    if (index>=0) nodes[index] = null;
  }});
  const report = await previewDuplicateStockBatch(conn,parseDuplicateStockBatch('87,1,2\n87,3,4'),woo);
  assert.deepEqual(report.counts,{ready:1,alreadyCorrected:0,held:1});
  assert.deepEqual(report.rows.map(({duplicateVariantId,status})=>[duplicateVariantId,status]),
    [[gid('ProductVariant',2),'ready'],[missing,'held']]);
  assert.equal(report.rows[1].reason,'Shopify returned incomplete inventory evidence.');
  const ids = [1,2,3,4].map(id=>gid('ProductVariant',id));
  assert.deepEqual(woo.inventoryReads[0],ids);
  assert.ok(woo.inventoryReads.slice(1).some(pair=>pair.join()===ids.slice(0,2).join()));
  assert.ok(woo.inventoryReads.slice(1).some(pair=>pair.join()===ids.slice(2).join()));
  assert.deepEqual(woo.writes,[]);
});

test('a conflicting inventory item in a shared snapshot rejects the whole preview without fallback', async () => {
  const woo = variableParentFixture({stockSnapshot:nodes=>{
    const item = nodes.find(row=>row.id===gid('ProductVariant',4))?.inventoryItem;
    if (!item) return;
    item.id = gid('InventoryItem',2);
    for (const level of item.inventoryLevels.nodes) level.id = level.id.replace(/inventory_item_id=4$/,'inventory_item_id=2');
  }});
  await assert.rejects(previewDuplicateStockBatch(conn,parseDuplicateStockBatch('87,1,2\n87,3,4'),woo),
    {message:'Shopify returned conflicting inventory item identities for this batch.'});
  assert.deepEqual(woo.inventoryReads,[[1,2,3,4].map(id=>gid('ProductVariant',id))]);
  assert.deepEqual(woo.writes,[]);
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

const previewBatch = woo => previewDuplicateStockBatch(conn,parseDuplicateStockBatch(inputs),woo);
const applyBatch = (woo,report,ids,overrides={}) => applyDuplicateStockBatch(report,conn,{
  ...woo,confirmed:true,duplicateVariantIds:ids.map(id=>gid('ProductVariant',id)),...overrides,
});

test('requires a genuine confirmation and a unique ready subset scoped to the original source',async()=>{
  const woo=fixture({onMutation:(_pair,commit)=>commit()});
  const report=await previewBatch(woo);
  const reads=woo.operations.length, sourceReads=woo.wooReads.length;
  const other=connection('https://other-stock.example.com',conn.key,conn.secret);
  const options={...woo,confirmed:true,duplicateVariantIds:[gid('ProductVariant',2)]};
  const held=report.rows[2];
  Reflect.set(held,'status','ready');
  for (const [preview,connection,overrides] of [
    [report,conn,{confirmed:false}],
    [report,conn,{confirmed:1}],
    [structuredClone(report),conn,{}],
    [report.rows[0],conn,{}],
    [report,other,{}],
    [report,conn,{duplicateVariantIds:[]}],
    [report,conn,{duplicateVariantIds:[gid('ProductVariant',2),gid('ProductVariant',2)]}],
    [report,conn,{duplicateVariantIds:[gid('ProductVariant',2),gid('ProductVariant',99)]}],
    [report,conn,{duplicateVariantIds:[gid('ProductVariant',1)]}],
    [report,conn,{duplicateVariantIds:[gid('ProductVariant',4)]}],
    [report,conn,{duplicateVariantIds:[gid('ProductVariant',6)]}],
    [report,conn,{duplicateVariantIds:['2']}],
  ]) await assert.rejects(applyDuplicateStockBatch(preview,connection,{...options,...overrides}));
  assert.equal(woo.operations.length,reads);
  assert.equal(woo.wooReads.length,sourceReads);
  assert.deepEqual(woo.writes,[]);
});

test('rejects mixed preview installations and holds a new installation at confirmation',async()=>{
  const alternate={...installation,id:gid('AppInstallation',7)};
  const mixed=fixture({held:[],corrected:[],getInstallation:(pair,scopeReads)=>
    (pair==='scope'?[2,4].includes(scopeReads):pair===88)?alternate:installation,
  });
  await assert.rejects(previewBatch(mixed),/The Shopify destination or StoreClone installation changed/);
  assert.deepEqual(mixed.writes,[]);

  let switched=false;
  const woo=fixture({held:[],corrected:[],getInstallation:()=>switched?alternate:installation,
    onMutation:(_pair,commit)=>commit()});
  const report=await previewBatch(woo), reads=woo.wooReads.length;
  switched=true;
  const output=await applyBatch(woo,report,[2,4]);
  assert.deepEqual(output.results.map(row=>row.status),['held','not_attempted']);
  assert.equal(output.results[0].reason,'The Shopify destination or StoreClone installation changed.');
  assert.equal(woo.wooReads.length,reads);
  assert.deepEqual(woo.writes,[]);
});

test('drains a delayed native scope mismatch even when the same pair already failed its Woo read',async()=>{
  const owner=Promise.withResolvers(), failedWoo=Promise.withResolvers(), release=Promise.withResolvers();
  const alternate={...installation,id:gid('AppInstallation',7)};
  const woo=fixture({held:[],corrected:[],getInstallation:pair=>pair===88?alternate:installation,
    onOwner:async pair=>{
      if (pair.source.id!==88) return;
      owner.resolve();
      await release.promise;
    },
    onWooProduct:(pair,sku)=>{
      if (pair.source.id!==88 || sku) return;
      failedWoo.resolve();
      return new Response(null,{status:403});
    },
  });
  let settled=false;
  const preview=previewBatch(woo);
  const finished=preview.then(()=>{settled=true;},()=>{settled=true;});
  try {
    await Promise.race([Promise.all([owner.promise,failedWoo.promise]),finished]);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false);
    assert.deepEqual(woo.started,[87,88]);
  } finally { release.resolve(); }
  await assert.rejects(preview,/The Shopify destination or StoreClone installation changed/);
  assert.deepEqual(woo.writes,[]);
});

test('rejects cross-pair inventory aliases and holds a remapped item before its selected mutation',async()=>{
  function alias(woo) {
    const item=woo.pairs.get(88).nodes[1].inventoryItem;
    item.id=woo.pairs.get(87).nodes[1].inventoryItem.id;
    for (const level of item.inventoryLevels.nodes) level.id=level.id.replace(/inventory_item_id=4$/,'inventory_item_id=2');
  }
  const conflict='Shopify returned conflicting inventory item identities for this batch.';
  const first=fixture({held:[],corrected:[]});
  alias(first);
  await assert.rejects(previewBatch(first),error=>error.message===conflict);
  assert.deepEqual(first.writes,[]);

  const woo=fixture({held:[],corrected:[],onMutation:(_pair,commit)=>commit()});
  const report=await previewBatch(woo);
  alias(woo);
  const output=await applyBatch(woo,report,[4,6]);
  assert.deepEqual(output.results.map(row=>row.status),['held','not_attempted']);
  assert.equal(output.results[0].reason,conflict);
  assert.deepEqual(woo.writes,[]);
});

test('applies an exact selected subset in preview order, waiting for native readback before the next pair',async()=>{
  const readback=Promise.withResolvers(), release=Promise.withResolvers(), progress=[];
  let applying=false;
  const woo=fixture({held:[],corrected:[],onMutation:(_pair,commit)=>commit(),onEvidence:async pair=>{
    if (applying && pair.source.id===87 && pair.nodes[1].inventoryItem.tracked) {
      readback.resolve();
      await release.promise;
    }
  }});
  const report=await previewBatch(woo), original=structuredClone([...woo.pairs.values()].map(pair=>pair.nodes[0]));
  assert.deepEqual(woo.writes,[]);
  const checkpoint=woo.events.length;
  applying=true;
  const result=applyBatch(woo,report,[6,2],{progress:(...args)=>progress.push(args)});
  const finished=result.then(()=>true,()=>true);
  try {
    await Promise.race([readback.promise,finished]);
    assert.deepEqual(woo.writes.map(row=>row.variables.id),[gid('InventoryItem',2)]);
    assert.ok(woo.events.slice(checkpoint).every(event=>event.id===87));
    assert.deepEqual(progress,[]);
    await assert.rejects(applyBatch(woo,report,[6,2]));
  } finally { release.resolve(); }
  const output=await result;
  assert.deepEqual(output.shop,shop);
  assert.deepEqual(output.results.map(({wooProductId,duplicateVariantId,status})=>[wooProductId,duplicateVariantId,status]),
    [[87,gid('ProductVariant',2),'corrected'],[89,gid('ProductVariant',6),'corrected']]);
  assert.deepEqual(output.counts,{corrected:2,alreadyCorrected:0,held:0,notAttempted:0});
  assert.deepEqual(progress,[[1,2],[2,2]]);
  assert.deepEqual(woo.writes.map(row=>row.variables),[2,6].map(id=>({id:gid('InventoryItem',id),input:{tracked:true}})));
  assert.deepEqual([...woo.pairs.values()].map(pair=>pair.nodes[0]),original);
  assert.equal(woo.pairs.get(88).nodes[1].inventoryItem.tracked,false);
  assert.ok(woo.wooReads.length>0 && woo.wooReads.every(read=>read.cache==='no-store'));
  const reads=woo.operations.length;
  await assert.rejects(applyBatch(woo,report,[4]));
  assert.equal(woo.operations.length,reads);
});

test('uses the existing exact readback for a lost response and an already-applied tracking change',async()=>{
  const woo=fixture({held:[],corrected:[],onMutation:(_pair,commit)=>{
    commit();
    throw Error('fixture-private lost response');
  }});
  const report=await previewBatch(woo);
  const duplicate=woo.pairs.get(88).nodes[1];
  duplicate.inventoryItem.tracked=true;
  duplicate.availableForSale=false;
  const output=await applyBatch(woo,report,[2,4]);
  assert.deepEqual(output.results.map(row=>row.status),['corrected','already_corrected']);
  assert.deepEqual(output.counts,{corrected:1,alreadyCorrected:1,held:0,notAttempted:0});
  assert.deepEqual(woo.writes.map(row=>row.variables.id),[gid('InventoryItem',2)]);
  assert.doesNotMatch(JSON.stringify(output),/fixture-private/);
});

test('retains verified results and stops after changed evidence or an uncertain native response',async t=>{
  for (const uncertain of [false,true]) await t.test(uncertain?'uncertain native response':'changed Woo stock',async()=>{
    const woo=fixture({held:[],corrected:[],onMutation:(pair,commit)=>{
      if (uncertain && pair.source.id===88) throw Error('fixture-private https://stock.example.com/?secret=value');
      return commit();
    }});
    const report=await previewBatch(woo), progress=[], start=woo.events.length;
    if (!uncertain) woo.pairs.get(88).source.stock_quantity=1;
    const output=await applyBatch(woo,report,[2,4,6],{progress:(...args)=>progress.push(args)});
    assert.deepEqual(output.results.map(({wooProductId,status})=>[wooProductId,status]),
      [[87,'corrected'],[88,'held'],[89,'not_attempted']]);
    assert.deepEqual(output.counts,{corrected:1,alreadyCorrected:0,held:1,notAttempted:1});
    assert.deepEqual(progress,[[1,3],[2,3]]);
    assert.equal(output.results[1].reason,uncertain?'The tracking result could not be verified. Run a fresh preview before continuing.':
      'WooCommerce must verify one published physical variant at zero stock with backorders off.');
    assert.equal(output.results[2].reason,'A previous correction could not be verified.');
    assert.doesNotMatch(JSON.stringify(output),/fixture-private|secret=value/);
    assert.deepEqual(woo.writes.map(row=>row.variables.id),[2,...(uncertain?[4]:[])].map(id=>gid('InventoryItem',id)));
    assert.ok(woo.events.slice(start).every(event=>event.id!==89));
    assert.equal(woo.pairs.get(89).nodes[1].inventoryItem.tracked,false);
  });
});

test('stops cleanly between pairs without touching later selected inventories',async()=>{
  const woo=fixture({held:[],corrected:[],onMutation:(_pair,commit)=>commit()});
  const report=await previewBatch(woo), start=woo.events.length, steps=[];
  let stop=false;
  const output=await applyBatch(woo,report,[2,4,6],{
    stop:()=>stop,progress:(...args)=>{steps.push(args);stop=true;},
  });
  assert.deepEqual(output.results.map(({wooProductId,status})=>[wooProductId,status]),
    [[87,'corrected'],[88,'not_attempted'],[89,'not_attempted']]);
  assert.deepEqual(output.counts,{corrected:1,alreadyCorrected:0,held:0,notAttempted:2});
  assert.deepEqual(steps,[[1,3]]);
  assert.deepEqual(woo.writes.map(row=>row.variables.id),[gid('InventoryItem',2)]);
  assert.ok(woo.events.slice(start).every(event=>event.id===87));
});

test('a stopped confirmation consumes authority without reading or writing any pair',async()=>{
  const woo=fixture({held:[],corrected:[],onMutation:(_pair,commit)=>commit()});
  const report=await previewBatch(woo), reads=woo.operations.length, sourceReads=woo.wooReads.length;
  const progress=()=>assert.fail('No pair was attempted');
  const output=await applyBatch(woo,report,[6,2],{stop:()=>true,progress});
  assert.deepEqual(output.results.map(({wooProductId,status,reason})=>[wooProductId,status,reason]),
    [87,89].map(id=>[id,'not_attempted','Stock correction stopped.']));
  assert.deepEqual(output.counts,{corrected:0,alreadyCorrected:0,held:0,notAttempted:2});
  await assert.rejects(applyBatch(woo,report,[2]));
  assert.equal(woo.operations.length,reads);
  assert.equal(woo.wooReads.length,sourceReads);
  assert.deepEqual(woo.writes,[]);
});
