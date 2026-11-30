import test from 'node:test';
import assert from 'node:assert/strict';
import {connection,wooRead,prepareWooImport} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {selectionPlan,summarize,catalogDelta,saveHistory,readHistory} from '../shopify-hosted/extensions/app-home/src/workspace.js';
import {importCatalog} from '../shopify-hosted/extensions/app-home/src/admin.js';
const conn=connection('https://example.com/wp/','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const item={id:1,type:'simple',slug:'cleanser',name:'Cleanser',description:'<p>Clean</p>',price:'80',regular_price:'100',sku:'CL',manage_stock:true,stock_quantity:7,categories:[{id:4,name:'Skincare'}],brands:[{id:5,name:'Brand',slug:'brand'}],images:[{id:1,src:'https://example.com/a.jpg'}]};
const dest=()=>({domain:'target.myshopify.com',currency:'BDT',products:new Map(),collections:new Map(),locations:[{id:'gid://shopify/Location/1',name:'Main'}]});
const fetcher=async(url,opts)=>{assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.ok(opts.headers.Authorization.startsWith('Basic '));assert.ok(!url.includes('consumer_secret'));const p=new URL(url).pathname;const body=p.endsWith('/woocommerce_currency')?{value:'BDT'}:p.endsWith('/categories')?[{id:4,slug:'skin',name:'Skincare'}]:[item];return {ok:true,status:200,json:async()=>body,headers:{get:k=>Array.isArray(body)?'1':null}}};
test('hosted WooCommerce direct REST preview maps product, category, stock and sale price',async()=>{
 const plan=await prepareWooImport(conn,{location:'gid://shopify/Location/1'},dest,fetcher);
 assert.equal(plan.platform,'woocommerce');assert.equal(plan.products[0].input.status,'DRAFT');assert.equal(plan.products[0].input.variants[0].price,'80.00');assert.equal(plan.products[0].input.variants[0].compareAtPrice,'100.00');assert.equal(plan.products[0].input.variants[0].inventoryQuantities[0].quantity,7);
 assert.deepEqual(plan.collections.map(c=>c.handle),['skin','brand-brand']);
 assert.equal(JSON.stringify(plan).includes(conn.secret),false);
});
test('hosted demo is bounded and never creates collections',async()=>{
 const plan=await prepareWooImport(conn,{demo:true,fields:{images:false}},dest,fetcher);assert.equal(plan.collections.length,0);assert.equal(plan.products[0].input.files,undefined);
});
test('WooCommerce credentials are never sent in query strings or surfaced on failure',async()=>{
 assert.throws(()=>connection('http://example.com',conn.key,conn.secret));
 const read=wooRead(conn,async()=>{throw Error(conn.secret)});await assert.rejects(read('products'),e=>!e.message.includes(conn.secret));
});
test('selection, aggregate reconciliation and history remain summary-only',async()=>{
 const plan=await prepareWooImport(conn,{},dest,fetcher);
 const selected=selectionPlan(plan,new Set(['cleanser']));assert.equal(selected.products.length,0);assert.equal(selected.collections.length,0);
 const summary=summarize(plan,[{status:'created'}]);assert.equal(summary.completed,false);assert.equal(summary.outcomes.created,1);
 const storage=new Map();assert.equal(await saveHistory(storage,summary),true);assert.deepEqual(await readHistory(storage,plan.target.domain),[summary]);
 assert.equal(JSON.stringify(summary).includes(conn.secret),false);assert.equal(catalogDelta(plan,selected).missingProducts,1);
});
test('hosted import supports stop and continuation without replaying processed rows',async()=>{
 const plan=await prepareWooImport(conn,{demo:true},dest,fetcher);
 let writes=0;
 const query=async(q,v)=>q.startsWith('query Destination')?{shop:{myshopifyDomain:plan.target.domain,currencyCode:plan.target.currency}}:q.startsWith('query ExistingProduct')?{productByIdentifier:null}:(writes++,{productSet:{product:{id:'gid://shopify/Product/1',handle:v.input.handle},userErrors:[]}});
 assert.deepEqual(await importCatalog(plan,()=>{},query,{stop:()=>true}),[]);
 const first=await importCatalog(plan,()=>{},query);await importCatalog(plan,()=>{},query,{prior:first});assert.equal(writes,1);
});

test('Google product attribute metadata uses an explicit allowlist and respects metadata selection',async()=>{
 const fixture={...item,meta_data:[{key:'_wc_gla_mpn',value:'ABC-123'},{key:'_wc_gla_color',value:'Rose'},{key:'_wc_gla_google_ids',value:['private-id']},{key:'_wc_gla_sync_hash',value:'private-hash'},{key:'_wc_gla_material',value:'<script>bad</script>'},{key:'_yoast_wpseo_title',value:'%%title%%'}]};
 const fetch=async(url,opts)=>new URL(url).pathname.endsWith('/products')?{ok:true,status:200,json:async()=>[fixture],headers:{get:()=> '1'}}:fetcher(url,opts);
 const p=await prepareWooImport(conn,{demo:true},dest,fetch),m=p.products[0].input.metafields.find(x=>x.key==='google_product_attributes');
 assert.deepEqual(JSON.parse(m.value),{mpn:'ABC-123',color:'Rose'});assert.ok(!JSON.stringify(p).includes('private-hash'));assert.equal(p.products[0].input.seo,undefined);
 const off=await prepareWooImport(conn,{demo:true,fields:{metadata:false}},dest,fetch);assert.ok(!off.products[0].input.metafields?.some(x=>x.key==='google_product_attributes'));
});
