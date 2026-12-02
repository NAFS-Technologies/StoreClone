import assert from 'node:assert/strict';
import test from 'node:test';
import {executeFullStore,previewFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const productId='gid://shopify/Product/1', matteId='gid://shopify/ProductVariant/11', satinId='gid://shopify/ProductVariant/12';
const earlier='2026-09-27T12:00:00', inWindow='2026-09-28T12:00:00';
const config={selected:['product_updates','orders'],modifiedAfter:'2026-09-28T00:00:00Z',modifiedBefore:'2026-09-29T00:00:00Z',
 updateFields:{title:false,descriptionHtml:false,vendor:false,productType:false,seo:false,prices:true,cost:false}};

function fixture(parentModified,{mixed=false}={}){
 const parent={id:1,type:'variable',status:'publish',name:'Audit fixture',slug:'audit-fixture',date_modified_gmt:parentModified,
  attributes:[{id:3,name:'Finish',variation:true}],variations:[101,102]};
 const wooMatte={id:101,status:'publish',sku:'AUDIT-MATTE',price:'17.25',regular_price:'22.50',date_modified_gmt:earlier,attributes:[{id:3,option:'Matte'}]};
 const wooSatin={id:102,status:'publish',sku:'AUDIT-SATIN',price:'27.40',regular_price:'27.40',date_modified_gmt:earlier,attributes:[{id:3,option:'Satin'}]};
 const nativeMatte={id:matteId,sku:'AUDIT-MATTE',price:'17.25',compareAtPrice:'22.50',selectedOptions:[{name:'Finish',value:'Matte'}],inventoryItem:{tracked:false}};
 const nativeSatin={id:satinId,sku:'AUDIT-SATIN',price:'27.40',compareAtPrice:null,selectedOptions:[{name:'Finish',value:'Satin'}],inventoryItem:{tracked:false}};
 const product={id:productId,handle:parent.slug,title:parent.name,status:'DRAFT',updatedAt:earlier+'Z',
  descriptionHtml:'',vendor:'',productType:'',tags:[],metafield:{value:JSON.stringify([conn.url,'woo:1'])},
  options:[{id:'gid://shopify/ProductOption/3',name:'Finish',position:1,optionValues:[{name:'Matte'},{name:'Satin'}]}],
  variants:{nodes:[nativeMatte,nativeSatin],pageInfo:{hasNextPage:false}}};
 const stored=new Map(), requests=[], writes=[];
 const query=async(document,variables)=>{
  if(document.startsWith('query Destination')||document.startsWith('query FullStoreIdentity'))return {shop};
  if(document.startsWith('query ProductHandles'))return {products:{nodes:[structuredClone(product)],pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query WooDuplicateVariants'))return {productVariants:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query FullProductAudit')){
   assert.equal(variables.id,productId);
   return {shop,product:structuredClone(product)};
  }
  if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:
   ['write_products','write_customers','write_orders','read_all_orders'].map(handle=>({handle}))}};
  if(document.startsWith('query CutoverProduct')){
   assert.deepEqual(variables,{id:productId});
   return {product:structuredClone(product)};
  }
  if(document.startsWith('query ReadAppField'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:stored.get(variables.key)||null}};
  if(document.startsWith('mutation WriteAppField')){
   const {key,value,compareDigest}=variables.fields[0];
   const previous=stored.get(key)?.compareDigest??null;
   assert.equal(compareDigest,previous);
   const next=String(Number(previous)+1);
   stored.set(key,{value,compareDigest:next});
   return {metafieldsSet:{metafields:[{compareDigest:next}],userErrors:[]}};
  }
  assert.match(document,/^mutation CutoverPrices/);
  assert.deepEqual(variables,{id:productId,variants:[{id:matteId,price:'18.75'}]});
  writes.push(variables);
  nativeMatte.price=variables.variants[0].price;
  product.updatedAt=inWindow+'Z';
  return {productVariantsBulkUpdate:{productVariants:[{id:matteId}],userErrors:[]}};
 };
 const fetcher=async(url,{method})=>{
  assert.equal(method,'GET');
  const {pathname,searchParams}=new URL(url), path=pathname.split('/wc/v3/')[1];
  requests.push({path,fields:searchParams.get('_fields'),include:searchParams.get('include'),
   dateFilter:searchParams.has('modified_after')||searchParams.has('modified_before')});
  if(path==='settings/general/woocommerce_currency')return Response.json({value:'BDT'});
  let rows;
  if(path==='products')rows=[parent];
  if(path==='products/1/variations')rows=[wooMatte,wooSatin];
  if(['orders','customers','products/categories'].includes(path))rows=[];
  assert.ok(rows,path);
  const fields=searchParams.get('_fields');
  if(fields)rows=rows.map(row=>Object.fromEntries(fields.split(',').map(key=>[key,row[key]])));
  const size=Number(searchParams.get('per_page')), page=Number(searchParams.get('page'));
  return Response.json(rows.slice((page-1)*size,page*size),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/size))}});
 };
 const input=mixed?{...config,selected:['products','collections','product_updates','customers','orders'],fields:{metadata:false,images:false}}:config;
 const preview=()=>previewFullStore(conn,input,{query,fetcher,authorized:true});
 const execute=(plan,options={})=>executeFullStore(plan,conn,{query,fetcher,confirmed:true,...options});
 return {preview,execute,parent,product,wooMatte,nativeMatte,nativeSatin,requests,writes};
}

const products=report=>report.modules.find(module=>module.entity==='product_updates');

test('Full Store reconciles a variation-only price change outside the order window and replays without product writes',async()=>{
 const m=fixture(earlier);
 const baseline=await m.preview();
 assert.equal(baseline.counts.find(row=>row.entity==='product_updates').total,1);
 assert.equal(baseline.counts.find(row=>row.entity==='product_updates').windowFingerprint,undefined);
 assert.match(baseline.counts.find(row=>row.entity==='orders').windowFingerprint,/^[a-f0-9]{64}$/);
 const initial=await m.execute(baseline);
 assert.equal(initial.state,'complete');
 assert.equal(products(initial).skipped,1);
 assert.deepEqual(m.writes,[]);

 m.wooMatte.price='18.75';
 const changed=await m.execute(await m.preview());
 assert.equal(changed.state,'complete');
 assert.equal(products(changed).created,1);
 assert.equal(m.parent.date_modified_gmt,earlier);
 assert.equal(m.wooMatte.date_modified_gmt,earlier);
 assert.equal(m.nativeMatte.price,'18.75');
 assert.equal(m.nativeMatte.compareAtPrice,'22.50');
 assert.equal(m.nativeSatin.price,'27.40');
 assert.equal(m.writes.length,1);

 const replay=await m.execute(await m.preview());
 assert.equal(replay.state,'complete');
 assert.equal(products(replay).skipped,1);
 assert.equal(m.writes.length,1);
 assert.ok(m.requests.filter(({path})=>path==='products').every(({fields,include,dateFilter})=>
  fields!=='id,date_modified_gmt'&&include===null&&!dateFilter));
});

test('Full Store blocks a variation that changes after page planning before any product write',async()=>{
 const m=fixture(inWindow);
 m.wooMatte.price='18.75';
 let planned=false;
 const report=await m.execute(await m.preview(),{checkpoint:snapshot=>{
  if(planned||!products(snapshot).pageFingerprint)return;
  planned=true;
  m.wooMatte.price='20.25';
 }});
 assert.equal(planned,true);
 assert.equal(report.state,'interrupted');
 assert.equal(products(report).state,'interrupted');
 assert.equal(m.nativeMatte.price,'17.25');
 assert.deepEqual(m.writes,[]);
 assert.equal(m.requests.filter(({path})=>path==='products/1/variations').length,2);
});

test('mixed incremental product audits reflect the approved price update and hold only unresolved differences',async t=>{
 const catalog=report=>report.modules.find(module=>module.entity==='products');
 const changedFixture=()=>{
  const m=fixture(earlier,{mixed:true});
  m.wooMatte.price='18.75';
  return m;
 };
 const pauseAfterCatalog=async m=>{
  let paused=false;
  return m.execute(await m.preview(),{
   stop:()=>paused,
   checkpoint:r=>{if(r.state==='running'&&catalog(r).processed===1&&products(r).state==='pending')paused=true;},
  });
 };
 await t.test('final audit and fresh replay',async()=>{
  const m=changedFixture(),preview=await m.preview();
  assert.equal(preview.config.updateFields.prices,true);
  assert.deepEqual(m.writes,[]);
  const result=await m.execute(preview);
  assert.equal(m.nativeMatte.price,'18.75');
  assert.equal(products(result).created,1);
  assert.equal(m.writes.length,1);
  assert.equal(catalog(result).auditMissing,0);
  assert.deepEqual(catalog(result).exceptions,[]);
  assert.equal(catalog(result).verified,1);
  assert.equal(result.state,'complete');
  const replay=await m.execute(await m.preview());
  assert.equal(replay.state,'complete');
  assert.equal(catalog(replay).verified,1);
  assert.equal(products(replay).skipped,1);
  assert.equal(m.writes.length,1);
 });
 await t.test('pause after the catalog module and resume',async()=>{
  const m=changedFixture();
  const first=await pauseAfterCatalog(m);
  assert.equal(first.state,'paused');
  assert.equal(products(first).state,'pending');
  assert.deepEqual(m.writes,[]);
  const resumed=await m.execute(await m.preview(),{resume:true});
  assert.equal(resumed.state,'complete');
  assert.equal(catalog(resumed).auditMissing,0);
  assert.equal(products(resumed).created,1);
  assert.equal(m.nativeMatte.price,'18.75');
  assert.equal(m.writes.length,1);
 });
 const markerChanges={removed:product=>{product.metafield=null;},moved:product=>{product.id='gid://shopify/Product/2';}};
 for(const [change,mutate] of Object.entries(markerChanges))await t.test(`a marker ${change} after the resume preview stops all later modules`,async()=>{
  const m=changedFixture();
  const first=await pauseAfterCatalog(m);
  assert.equal(first.state,'paused');
  assert.deepEqual(m.writes,[]);
  const preview=await m.preview();
  mutate(m.product);
  const resumed=await m.execute(preview,{resume:true});
  assert.equal(resumed.state,'interrupted');
  assert.equal(products(resumed).state,'pending');
  assert.equal(resumed.modules.find(module=>module.entity==='orders').state,'pending');
  assert.equal(m.nativeMatte.price,'17.25');
  assert.deepEqual(m.writes,[]);
 });
 await t.test('a difference outside the approved fields remains in review',async()=>{
  const m=changedFixture();
  m.product.vendor='Unresolved vendor';
  const result=await m.execute(await m.preview());
  assert.equal(m.nativeMatte.price,'18.75');
  assert.equal(m.product.vendor,'Unresolved vendor');
  assert.equal(products(result).created,1);
  assert.equal(m.writes.length,1);
  assert.equal(result.state,'review');
  assert.equal(catalog(result).auditMissing,1);
  assert.deepEqual(catalog(result).exceptions.map(row=>row.reason),['vendor differs']);
 });
});
