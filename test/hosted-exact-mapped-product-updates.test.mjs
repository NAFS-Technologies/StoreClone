import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional, scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const conn=connection('https://exact-source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'exact-target.myshopify.com',currencyCode:'BDT'};
const owner='gid://shopify/AppInstallation/1';
const gid=(kind,id)=>`gid://shopify/${kind}/${id}`;
const marker=id=>JSON.stringify([conn.url,'woo:'+id]);
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const response=(rows,total=rows.length)=>Response.json(rows,{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':rows.length?'1':'0'}});

function fixture({productReply}={}) {
 const ids=[87,88,89];
 const source=ids.map(id=>({id,name:'Changed '+id,type:'simple',status:'publish',sku:'EXACT-'+id,price:'5.01',regular_price:'6.00'}));
 const products=ids.map(id=>({id:gid('Product',id),handle:'exact-'+id,title:'Existing '+id,status:'ACTIVE',updatedAt:'2026-11-01T00:00:00Z',
  metafield:{value:marker(id)},variants:page([{id:gid('ProductVariant',id),sku:'EXACT-'+id,price:'5.00'}])}));
 const calls=[], writes=[], reads=[];
 let journal=null,currency='BDT',validCatalog=true;
 const query=async(document,vars)=>{
  const operation=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='HistoryPermissions')return {shop,currentAppInstallation:{id:owner,accessScopes:[{handle:'write_products'}]}};
  if(operation==='ProductHandles'){
   const result=page(products.map(({id,handle,metafield})=>({id,handle,metafield})));
   if(!validCatalog)result.pageInfo={};
   return {products:result};
  }
  if(operation==='CutoverProduct')return {product:structuredClone(products.find(product=>product.id===vars.id))};
  if(operation==='ReadAppField')return {currentAppInstallation:{id:owner,metafield:journal}};
  if(operation==='WriteAppField'){
   const [entry]=vars.fields;
   assert.equal(entry.key,'history_pending_v1');
   assert.equal(entry.compareDigest,journal?.compareDigest??null);
   journal={value:entry.value,compareDigest:String(calls.length)};
   return {metafieldsSet:{metafields:[journal],userErrors:[]}};
  }
  if(operation==='CutoverScalars'){
   const {id,title}=vars.product;
   products.find(product=>product.id===id).title=title;
   writes.push(vars.product);
   return {productUpdate:{product:{id},userErrors:[]}};
  }
  assert.fail('Unexpected operation '+operation);
 };
 const fetcher=async(url,options)=>{
  const target=new URL(url);
  assert.equal(options.cache,'no-store');
  assert.equal(options.method,'GET');
  if(target.pathname.endsWith('/woocommerce_currency'))return Response.json({value:currency});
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
 return {source,products,calls,writes,reads,set currency(value){currency=value;},set validCatalog(value){validCatalog=value;},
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
