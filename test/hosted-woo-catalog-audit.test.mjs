import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {readWooCatalogAudit} from '../shopify-hosted/extensions/catalog-audit/src/woo-catalog-audit.js';

const conn=connection('https://example.com/wp','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const date='2026-11-24T02:10:11';
const product=(id,extra={})=>({id,type:'simple',status:'publish',slug:`product-${id}`,name:`Product ${id}`,price:'80',regular_price:'100',manage_stock:false,date_modified_gmt:date,...extra});
const variation=(id,extra={})=>({id,parent_id:1,status:'publish',sku:`SKU-${id}`,price:'80',regular_price:'100',manage_stock:true,stock_quantity:7,backorders:'no',date_modified_gmt:date,attributes:[{id:2,option:`Shade ${id}`}],...extra});
const variable=(children,extra={})=>product(1,{type:'variable',attributes:[{id:2,name:'Shade',variation:true}],variations:children.filter(v=>['publish','private'].includes(v.status)).map(v=>v.id),...extra});

function fixture(resources,override=()=>{},{productInclude}={}){
 const calls=[];
 const fetcher=async (request,options)=>{
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.ok(options.headers.Authorization.startsWith('Basic '));
  assert.ok(!request.includes(conn.secret));
  const url=new URL(request),path=url.pathname.split('/wc/v3/')[1],page=Number(url.searchParams.get('page'));
  calls.push([path,page]);
  if(path==='settings/general/woocommerce_currency')return Response.json({value:'BDT'});
  if(path==='settings/products/woocommerce_weight_unit')return Response.json({value:'g'});
  const include=path==='products'&&productInclude?{include:productInclude}:{};
  assert.deepEqual(Object.fromEntries(url.searchParams),{per_page:'100',page:String(page),orderby:'id',order:'asc',status:'any',...include});
  assert.ok(resources[path],`unexpected path ${path}`);
  const rows=resources[path],body=rows.slice((page-1)*100,page*100);
  const headers={'x-wp-total':String(rows.length),'x-wp-totalpages':String(Math.ceil(rows.length/100))};
  return (await override({path,page,body,headers}))??Response.json(body,{headers});
 };
 return {fetcher,calls};
}

test('reads every source page and sees changes to effective child fields with identical modification timestamps',async()=>{
 const children=Array.from({length:101},(_,index)=>variation(1000+index));
 const parents=[variable(children),...Array.from({length:100},(_,index)=>product(2+index))];
 const {fetcher,calls}=fixture({products:parents,'products/1/variations':children});
 const progress=[];
 const first=await readWooCatalogAudit(conn,{fetcher,onProgress:step=>progress.push(step)});
 assert.deepEqual(first.counts,{products:101,variations:101,unverifiedVariationParents:0});
 assert.equal(first.currency,'BDT');
 assert.deepEqual(calls,[['settings/general/woocommerce_currency',0],['products',1],['products',2],['products/1/variations',1],['products/1/variations',2]]);
 assert.deepEqual(progress.at(-1),{phase:'variations',parentId:1,done:101,total:101,parentsDone:1,parentsTotal:1,parentsUnverified:0});
 assert.equal(first.products[100].variants[0].id,101);
 assert.equal(first.products[0].expected.status,undefined);

 children[100]={...children[100],sku:'Updated',price:'60',stock_quantity:9,backorders:'yes',attributes:[{id:2,option:'Renamed shade'}]};
 const latest=await readWooCatalogAudit(conn,{fetcher});
 const old=first.products[0].variants.at(-1),current=latest.products[0].variants.at(-1);
 assert.equal(first.products[0].raw.date_modified_gmt,latest.products[0].raw.date_modified_gmt);
 assert.equal(old.raw.date_modified_gmt,current.raw.date_modified_gmt);
 assert.deepEqual([current.id,current.parentId],[1100,1]);
 assert.deepEqual(current.expected.optionValues,[{optionName:'Shade',name:'Renamed shade'}]);
 assert.equal(current.expected.inventoryItem.sku,'Updated');
 assert.equal(current.expected.price,'60.00');
 assert.equal(current.expected.compareAtPrice,'100.00');
 assert.equal(current.expected.inventoryPolicy,'CONTINUE');
 assert.equal(current.stock.quantity,9);
});

test('catalog audit infers a sole-child wildcard only from the whole verified variation census',async()=>{
 const axes=[{id:2,name:'Shade',variation:true,options:['Matte']}];
 const child=variation(200,{attributes:[]});
 const expected=[{optionName:'Shade',name:'Matte'}];
 const read=async children=>{
  const {fetcher}=fixture({products:[variable(children,{attributes:axes})],'products/1/variations':children});
  return (await readWooCatalogAudit(conn,{fetcher})).products[0];
 };
 const singleton=await read([child]);
 assert.deepEqual(singleton.variants[0].expected?.optionValues,expected);
 assert.equal(singleton.variants[0].id,200);
 assert.equal(singleton.variants[0].stock.quantity,7);
 for(const status of ['publish','draft']){
  const siblings=await read([child,variation(201,{status})]);
  assert.equal(siblings.expected,null);
  assert.equal(siblings.variants[0].expected,null);
  assert.ok(siblings.variants[0].unsupported);
 }
});

test('reads only the requested parents and projects their complete child and stock evidence',async()=>{
 const children=[variation(1000,{stock_quantity:-1,stock_status:'outofstock'}),variation(1001,{stock_quantity:12,backorders:'yes'})];
 const {fetcher,calls}=fixture({products:[variable(children),product(7)],'products/1/variations':children},undefined,{productInclude:'1,7'});
 const requested=[7,1];
 const {products,counts}=await readWooCatalogAudit(conn,{fetcher,productIds:requested});
 assert.deepEqual(requested,[7,1]);
 assert.deepEqual(calls,[['settings/general/woocommerce_currency',0],['products',1],['products/1/variations',1]]);
 assert.deepEqual(counts,{products:2,variations:2,unverifiedVariationParents:0});
 assert.deepEqual(products.map(row=>row.id),[1,7]);
 assert.equal(products[0].variationEvidence,'verified');
 assert.deepEqual(products[0].variants.map(row=>[row.id,row.parentId,row.stock.quantity,row.expected.inventoryPolicy]),[
  [1000,1,-1,'DENY'],
  [1001,1,12,'CONTINUE'],
 ]);
});

test('rejects missing, foreign and child records without falling back to a full scan',async()=>{
 const requested=[1,7];
 for(const products of [
  [product(1)],
  [product(1),product(8)],
  [product(1),product(7,{type:'variation',parent_id:1})],
  Array.from({length:101},(_,i)=>product(i+1)),
 ]){
  const {fetcher,calls}=fixture({products},undefined,{productInclude:'1,7'});
  await assert.rejects(readWooCatalogAudit(conn,{fetcher,productIds:requested}),/differs from the requested parent product IDs/);
  assert.deepEqual(calls,[['settings/general/woocommerce_currency',0],['products',1]]);
 }
});

test('rejects invalid targeted product IDs before any network access',async()=>{
 let calls=0;
 const fetcher=()=>{calls++;};
 for(const productIds of [
  null,[],[1,1],[0],['1'],[1.5],new Array(1),Array.from({length:26},(_,i)=>i+1),
 ]){
  await assert.rejects(readWooCatalogAudit(conn,{fetcher,productIds}),/Enter 1 to 25 different WooCommerce parent product IDs/);
 }
 assert.equal(calls,0);
});

test('retains unsupported products and children with raw ownership, plus independent valid fields',async()=>{
 const children=[variation(1000,{weight:'12',manage_stock:'parent',stock_quantity:30}),variation(1001,{status:'private'}),variation(1002,{status:'draft'}),variation(1003,{attributes:[{id:2,option:''}]})];
 const {fetcher}=fixture({products:[variable(children,{manage_stock:true}),product(2,{type:'external'}),product(3,{downloadable:true})],'products/1/variations':children});
 const {products,counts}=await readWooCatalogAudit(conn,{fetcher});
 assert.deepEqual(counts,{products:3,variations:4,unverifiedVariationParents:0});
 const [parent,external,download]=products;
 assert.match(parent.unsupported,/Disabled or downloadable/);
 const [shared,disabled,draft,wildcard]=parent.variants;
 assert.equal(shared.id,1000);
 assert.equal(shared.stock.quantity,null);
 assert.match(shared.stock.unsupported,/Shared parent stock/);
 assert.equal(shared.expected.inventoryItem.tracked,undefined);
 assert.deepEqual(shared.expected.inventoryItem.measurement.weight,{value:12,unit:'GRAMS'});
 assert.match(disabled.unsupported,/Disabled/);
 assert.match(draft.unsupported,/Disabled/);
 assert.equal(draft.raw.parent_id,1);
 assert.match(wildcard.unsupported,/Wildcard/);
 assert.match(external.unsupported,/Unsupported WooCommerce product/);
 assert.match(download.variants[0].unsupported,/Unsupported WooCommerce product/);
});

test('rejects missing headers, changing totals and reused IDs before returning a census',async()=>{
 const rows=Array.from({length:101},(_,index)=>product(1+index));
 for(const override of [
  ({page,body})=>page===2?Response.json(body):null,
  ({page,body,headers})=>page===2?Response.json([...body,product(102)],{headers:{...headers,'x-wp-total':'102'}}):null,
  ({page,headers})=>page===2?Response.json([product(100)],{headers}):null,
  ({page,headers})=>page===2?Response.json([],{headers}):null,
 ]){
  const {fetcher}=fixture({products:rows},override);
  await assert.rejects(readWooCatalogAudit(conn,{fetcher}),/catalog census|WooCommerce pagination|Source/);
 }
});

test('keeps independent parents when variation ownership or declared IDs disagree',async()=>{
 const missing=variation(1000),unrelated=variation(1100,{parent_id:3}),good=variation(1200,{parent_id:3});
 const {fetcher}=fixture({products:[variable([missing]),variable([unrelated],{id:2}),variable([good],{id:3})],
  'products/1/variations':[variation(1001)],'products/2/variations':[unrelated],'products/3/variations':[good]});
 const progress=[];
 const result=await readWooCatalogAudit(conn,{fetcher,onProgress:event=>progress.push(event)});
 assert.deepEqual(result.counts,{products:3,variations:1,unverifiedVariationParents:2});
 const [first,second,third]=result.products;
 assert.deepEqual(first.raw.variations,[1000]);
 assert.equal(first.variationEvidence,'unverified');
 assert.deepEqual(first.variants,[]);
 assert.equal(first.expected,null);
 assert.match(first.variationIssue,/header total 1, header pages 1, declared IDs 1, received 1, eligible IDs 1.*missing eligible IDs 1, unexpected eligible IDs 1/);
 assert.match(second.variationIssue,/conflicting parent IDs 1/);
 assert.equal(third.variationEvidence,'verified');
 assert.equal(third.variationIssue,null);
 assert.equal(third.variants[0].id,1200);
 assert.match(result.warnings[0],/unverified for 2 products/);
 assert.equal(progress.at(-1).parentsDone,3);
 assert.equal(progress.at(-1).parentsUnverified,2);
});

test('marks variation headers and same-parent repeated IDs unverified with sanitized counts',async()=>{
 const child=variation(1000),other=variation(1200,{parent_id:2});
 const resources={products:[variable([child]),variable([other],{id:2})],
  'products/1/variations':[child],'products/2/variations':[other]};
 const {fetcher}=fixture(resources,({path,body})=>{
  if(path==='products/1/variations')return Response.json(body,{headers:{'x-wp-total':conn.secret}});
  if(path==='products/2/variations')return Response.json([other,other],{headers:{'x-wp-total':'2','x-wp-totalpages':'1'}});
 });
 const {products}=await readWooCatalogAudit(conn,{fetcher});
 const [first,second]=products;
 assert.match(first.variationIssue,/header total invalid, header pages missing, expected page rows unknown, received 1, distinct observed IDs 1, eligible IDs 1, declared IDs 1/);
 assert.ok(!first.variationIssue.includes(conn.secret));
 assert.match(second.variationIssue,/IDs are invalid, repeated, or out of order.*received 2, distinct observed IDs 1/);
 assert.ok(products.every(row=>row.variationEvidence==='unverified'));
});

test('scans up to four variation parents in parallel while preserving source ID order', {timeout:3000}, async()=>{
 const ids=[1,2,3,4,5];
 const resources={products:ids.map(id=>variable([variation(1000+id)],{id}))};
 for(const id of ids)resources[`products/${id}/variations`]=[variation(1000+id,{parent_id:id})];
 const firstWave=Promise.withResolvers(),fifth=Promise.withResolvers();
 const releaseFirst=Promise.withResolvers(),releaseOthers=Promise.withResolvers();
 const started=[],progress=[];
 let active=0,peak=0;
 const {fetcher}=fixture(resources,async ({path})=>{
  if(path==='products')return;
  const id=Number(path.split('/')[1]);
  started.push(id);
  peak=Math.max(peak,++active);
  if(started.length===4)firstWave.resolve();
  if(id===1)await releaseFirst.promise;
  if(id>=2&&id<=4)await releaseOthers.promise;
  active--;
 });
 const audit=readWooCatalogAudit(conn,{fetcher,onProgress:event=>{
  if(event.phase!=='variations'||!event.parentId)return;
  progress.push(event);
  if(event.parentId===5)fifth.resolve();
 }});
 await firstWave.promise;
 assert.deepEqual(started,[1,2,3,4]);
 releaseOthers.resolve();
 await fifth.promise;
 releaseFirst.resolve();
 const result=await audit;
 assert.equal(peak,4);
 assert.deepEqual(result.products.map(row=>row.id),ids);
 assert.deepEqual(progress.map(row=>row.parentsDone),ids);
 assert.equal(progress.at(-1).parentId,1);
 assert.ok(progress.every(row=>row.parentsTotal===5));
});

test('rejects global ID collisions even when a concurrently read page fails its own census',async()=>{
 const child=variation(1000);
 const resources={products:[variable([child]),variable([child],{id:2})],
  'products/1/variations':[child],'products/2/variations':[{...child,parent_id:2}]};
 for(const invalid of [false,true]){
  const {fetcher}=fixture(resources,({path,body})=>invalid&&path==='products/1/variations'?Response.json(body):null);
  await assert.rejects(readWooCatalogAudit(conn,{fetcher}),/A variation ID is shared by multiple catalog records/);
 }
 const {fetcher}=fixture({products:[variable([child]),product(1000)],'products/1/variations':[child]});
 await assert.rejects(readWooCatalogAudit(conn,{fetcher}),/A variation ID is shared by multiple catalog records/);
});

test('stops cooperatively before any further source read or successful return',async()=>{
 const {fetcher,calls}=fixture({products:[variable([])]});
 let stopped=false;
 await assert.rejects(readWooCatalogAudit(conn,{fetcher,onProgress:()=>{stopped=true;},stop:()=>stopped}),/Scan stopped/);
 assert.deepEqual(calls,[['settings/general/woocommerce_currency',0],['products',1]]);
});
