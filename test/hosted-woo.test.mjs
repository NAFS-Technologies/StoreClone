import test from 'node:test';
import assert from 'node:assert/strict';
import {connection,wooRead,prepareWooImport} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {selectionPlan,summarize,catalogDelta,saveHistory,readHistory} from '../shopify-hosted/extensions/app-home/src/workspace.js';
import {importCatalog,readDestination} from '../shopify-hosted/extensions/app-home/src/admin.js';
const conn=connection('https://example.com/wp/','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const item={id:1,type:'simple',slug:'cleanser',name:'Cleanser',description:'<p>Clean</p>',price:'80',regular_price:'100',sku:'CL',manage_stock:true,stock_quantity:7,categories:[{id:4,name:'Skincare'}],brands:[{id:5,name:'Brand',slug:'brand'}],images:[{id:1,src:'https://example.com/a.jpg'}]};
const dest=()=>({domain:'target.myshopify.com',currency:'BDT',products:new Map(),collections:new Map(),locations:[{id:'gid://shopify/Location/1',name:'Main'}]});
const fetcher=async(url,opts)=>{assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.equal(opts.cache,'no-store');assert.ok(opts.headers.Authorization.startsWith('Basic '));assert.ok(!url.includes('consumer_secret'));const p=new URL(url).pathname;const body=p.endsWith('/woocommerce_currency')?{value:'BDT'}:p.endsWith('/categories')?[{id:4,slug:'skin',name:'Skincare'}]:[item];return {ok:true,status:200,json:async()=>body,headers:{get:k=>Array.isArray(body)?'1':null}}};
test('hosted WooCommerce direct REST preview maps product, category, stock and sale price',async()=>{
 const plan=await prepareWooImport(conn,{location:'gid://shopify/Location/1'},dest,fetcher);
 assert.equal(plan.platform,'woocommerce');assert.equal(plan.products[0].input.status,'DRAFT');assert.equal(plan.products[0].input.variants[0].price,'80.00');assert.equal(plan.products[0].input.variants[0].compareAtPrice,'100.00');assert.equal(plan.products[0].input.variants[0].inventoryQuantities[0].quantity,7);
 assert.deepEqual(plan.collections.map(c=>c.handle),['skin','brand-brand']);
 assert.equal(JSON.stringify(plan).includes(conn.secret),false);
});
test('WooCommerce catalog projects a verified sole child with no selectors or one unambiguous wildcard',async()=>{
 const axes=[{id:3,name:'Finish',variation:true,options:['Matte']},{id:4,name:'Size',variation:true,options:['88ml']}];
 const parents=[{...item,type:'variable',attributes:[],variations:[10]},
  {...item,id:2,slug:'bundle',name:'Bundle',type:'variable',attributes:axes,variations:[20]}];
 const children=[{...item,id:10,parent_id:1,sku:'CHILD-10',global_unique_id:'0987',attributes:[],stock_quantity:8},
  {...item,id:20,parent_id:2,sku:'CHILD-20',global_unique_id:'0123',attributes:[{id:3,option:'Matte'},{id:4,option:''}],stock_quantity:9}];
 const fetch=async(url,options)=>{
  const path=new URL(url).pathname;
  const rows=path.endsWith('/products')?parents:path.endsWith('/variations')?[children[path.endsWith('/1/variations')?0:1]]:null;
  return rows?Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}}):fetcher(url,options);
 };
 const preview=()=>prepareWooImport(conn,{location:dest().locations[0].id},dest,fetch);
 const {products}=await preview();
 assert.ok(products.every(row=>row.input),products.map(row=>row.issue).join(', '));
 assert.deepEqual(products.map(row=>[row.sourceId,row.input.variants[0].optionValues]),[
  ['woo:1',[{optionName:'Title',name:'Default Title'}]],
  ['woo:2',[{optionName:'Finish',name:'Matte'},{optionName:'Size',name:'88ml'}]],
 ]);
 assert.deepEqual(products.map(({input:{variants:[v]}})=>[v.inventoryItem.sku,v.barcode,v.price,v.compareAtPrice,v.inventoryQuantities[0].quantity]),[
  ['CHILD-10','0987','80.00','100.00',8],['CHILD-20','0123','80.00','100.00',9],
 ]);
 const original=structuredClone(children[1]);
 for(const [childEdit,axisEdit,parentEdit] of [
  [{},{options:['88ml','100ml']},{}],
  [{attributes:[{id:3,option:'Matte'},{id:3,option:'Matte'}]}, {}, {}],
  [{attributes:[{id:3,option:'Matte'},{id:5,option:'Unknown'}]}, {}, {}],
  [{parent_id:1},{},{}],
  [{},{name:'Finish'},{}],
  [{},{},{variations:undefined}],
 ]){
  children[1]={...original,...childEdit};parents[1]={...parents[1],attributes:[axes[0],{...axes[1],...axisEdit}],variations:[20],...parentEdit};
  assert.ok((await preview()).products[1].issue);
 }
});
test('WooCommerce import decodes the brand vendor once without changing identity or other fields',async()=>{
 const brands=['Bath &amp; Body','Bath & Body','Bath &amp;amp; Body'];
 const rows=brands.map((name,index)=>({...item,id:index+1,slug:'cleanser-'+index,name:'Cleanser &amp; Toner '+index,sku:'CL-'+index,brands:[{id:5,name,slug:'brand'}]}));
 const fetch=async(url,options)=>new URL(url).pathname.endsWith('/products')
  ?Response.json(rows,{headers:{'X-WP-Total':'3','X-WP-TotalPages':'1'}}):fetcher(url,options);
 const plan=await prepareWooImport(conn,{},dest,fetch);
 assert.deepEqual(plan.products.map(row=>[row.sourceId,row.handle,row.input.title,row.input.vendor]),[
  ['woo:1','cleanser-0','Cleanser &amp; Toner 0','Bath & Body'],
  ['woo:2','cleanser-1','Cleanser &amp; Toner 1','Bath & Body'],
  ['woo:3','cleanser-2','Cleanser &amp; Toner 2','Bath &amp; Body'],
 ]);
 assert.ok(plan.collections.some(row=>row.sourceId==='woo:brand:5'&&row.handle==='brand-brand'));
 assert.ok((await prepareWooImport(conn,{fields:{vendor:false}},dest,fetch)).products.every(row=>!Object.hasOwn(row.input,'vendor')));
});
test('WooCommerce catalog preview holds negative tracked quantity only with Shopify stock sync',async()=>{
 const rows=[-1,0,7].map((quantity,i)=>({...item,id:i+1,slug:'stock-'+i,name:'Stock '+i,sku:'STOCK-'+i,stock_quantity:quantity}));
 const fetch=async(url,options)=>new URL(url).pathname.endsWith('/products')?
  Response.json(rows,{headers:{'X-WP-Total':'3','X-WP-TotalPages':'1'}}):fetcher(url,options);
 const preview=options=>prepareWooImport(conn,options,dest,fetch);
 const {products}=await preview({location:dest().locations[0].id});
 assert.match(products[0].issue,/stock is unknown|negative/i);
 assert.equal(products[0].input,undefined);
 assert.deepEqual(products.slice(1).map(row=>row.input.variants[0].inventoryQuantities[0].quantity),[0,7]);
 const withoutStock=await preview({});
 assert.ok(withoutStock.products.every(row=>row.input && !row.input.variants[0].inventoryQuantities));
});
test('WooCommerce flags legacy title, SKU and barcode matches without taking over mappings',async()=>{
 const sourceRows=[
  item,
  {...item,id:2,slug:'moisturizer',name:'Moisturizer',sku:'MT'},
  {...item,id:3,slug:'serum',name:'Serum',sku:'SE',global_unique_id:'001234'},
  {...item,id:4,slug:'toner',name:'Toner',sku:'TN'},
  {...item,id:5,slug:'balm',name:'Balm',sku:'BL'},
 ];
 const fetch=async(url,opts)=>new URL(url).pathname.endsWith('/products')?new Response(JSON.stringify(sourceRows),{headers:{'X-WP-Total':'5','X-WP-TotalPages':'1'}}):fetcher(url,opts);
 const pages=[];
 const query=async(q,v)=>{
  if(q.startsWith('query WooDuplicateVariants')){
   pages.push(v.after);
   return {productVariants:v.after?{nodes:[{id:'variant-2',sku:'MT',barcodes:{nodes:[],pageInfo:{hasNextPage:false}}}],pageInfo:{hasNextPage:false}}:{nodes:[{id:'variant-1',barcodes:{nodes:[{value:'001234'}],pageInfo:{hasNextPage:false}}}],pageInfo:{hasNextPage:true,endCursor:'next'}}};
  }
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[{id:'p-1',handle:'renamed-cleanser',title:'ＣＬＥＡＮＳＥＲ'},{id:'p-2',handle:'toner',title:'Toner'},{id:'p-3',handle:'renamed-balm',title:'Balm',metafield:{value:JSON.stringify([conn.url,'woo:5'])}}],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[{id:'c-1',handle:'renamed-skin',title:' Skincare '}],pageInfo:{hasNextPage:false}}};
  return {shop:{myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'}};
 };
 const plan=await prepareWooImport(conn,{},()=>readDestination(query,{wooDuplicates:true}),fetch);
 assert.deepEqual(pages,[null,'next']);
 assert.deepEqual(plan.products.map(r=>[r.handle,r.needsReview,r.existingId,r.destinationHandle]),[
  ['cleanser',true,undefined,undefined],['moisturizer',true,undefined,undefined],['serum',true,undefined,undefined],['toner',undefined,'p-2',undefined],['balm',undefined,'p-3','renamed-balm'],
 ]);
 assert.ok(plan.products.slice(0,3).every(r=>!r.input&&/Possible Shopify duplicate/.test(r.issue)));
 assert.equal(plan.collections.find(r=>r.handle==='skin').needsReview,true);
});

test('WooCommerce checks refreshed variant identifiers before a catalog write',async()=>{
 let sku=null,writes=0;
 const query=async(q)=>{
  if(q.startsWith('query WooDuplicateVariants'))return {productVariants:{nodes:[{id:'variant-1',sku,barcodes:{nodes:[],pageInfo:{hasNextPage:false}}}],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query ExistingProduct'))return {productByIdentifier:null};
  if(q.startsWith('mutation')){writes++;throw Error('Unexpected write');}
  return {shop:{myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'}};
 };
 const plan=await prepareWooImport(conn,{demo:true},()=>readDestination(query,{wooDuplicates:true}),fetcher);
 assert.ok(plan.products[0].input);
 sku='CL';
 const [row]=await importCatalog(plan,()=>{},query);
 assert.equal(row.status,'review');
 assert.match(row.detail,/Possible Shopify duplicate/);
 assert.equal(writes,0);
});
test('WooCommerce holds an existing Shopify secondary barcode in both preview and the pre-write recheck',async()=>{
 const id='gid://shopify/ProductVariant/1', barcode='036000291452', primary='9876543210987';
 const source={...item,global_unique_id:barcode};
 const sourceFetch=(url,opts)=>new URL(url).pathname.endsWith('/products')?
  Response.json([source],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}}):fetcher(url,opts);
 const barcodes=(values,hasNextPage)=>({nodes:values.map(value=>({value})),pageInfo:{hasNextPage}});
 let secondary=true, truncated=false, writes=0;
 const query=async(q,v)=>{
  if(q.startsWith('query WooDuplicateVariants'))return {productVariants:{nodes:[{id,sku:'OTHER',barcode:primary,barcodes:barcodes(secondary?[primary,barcode]:[primary],truncated)}],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query ExistingProduct'))return {productByIdentifier:null};
  if(q.startsWith('mutation')){writes++;throw Error('Unexpected write');}
  return {shop:{myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'}};
 };
 const preview=()=>prepareWooImport(conn,{demo:true},()=>readDestination(query,{wooDuplicates:true}),sourceFetch);
 const [held]=(await preview()).products;
 assert.equal(held.needsReview,true);
 assert.match(held.issue,/Possible Shopify duplicate/);
 secondary=false;
 const plan=await preview();
 assert.ok(plan.products[0].input);
 secondary=true;
 const [row]=await importCatalog(plan,()=>{},query);
 assert.equal(row.status,'review');
 assert.match(row.detail,/Possible Shopify duplicate/);
 assert.equal(writes,0);
 truncated=true;
 await assert.rejects(()=>readDestination(query,{wooDuplicates:true}));
});
test('WooCommerce holds both new source records when catalog identities collide',async()=>{
 const sourceRows=[
  item,
  {...item,id:2,slug:'another-cleanser',name:' Ｃｌｅａｎｓｅｒ ',sku:'CL2'},
  {...item,id:3,slug:'toner',name:'Toner',sku:' TN '},
  {...item,id:4,slug:'another-toner',name:'Different toner',sku:'TN'},
  {...item,id:5,slug:'balm',name:'Balm',sku:'BL',global_unique_id:'00123'},
  {...item,id:6,slug:'oil',name:'Oil',sku:'O',global_unique_id:'00123'},
  {...item,id:7,slug:'cream',name:'Cream',sku:'00123'},
 ];
 const categories=[{id:4,slug:'skin',name:'Skincare'},{id:8,slug:'skin-alt',name:'skinCARE'}];
 const fetch=async(url,opts)=>{
  const path=new URL(url).pathname;
  const rows=path.endsWith('/products')?sourceRows:path.endsWith('/categories')?categories:null;
  return rows?new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}}):fetcher(url,opts);
 };
 const plan=await prepareWooImport(conn,{},dest,fetch);
 const held=row=>row.needsReview===true&&!row.input&&/Duplicate source records/.test(row.issue);
 assert.equal(plan.products.filter(held).length,6);
 assert.ok(plan.products.find(row=>row.handle==='cream').input);
 assert.equal(plan.collections.filter(row=>['skin','skin-alt'].includes(row.handle)&&held(row)).length,2);

 const first={handle:'first',title:'Same Name',input:{title:'Same Name'}};
 const second={handle:'second',title:' same name ',input:{title:' same name '}};
 const results=await importCatalog({...plan,products:[first,second],collections:[]},()=>{},async q=>{
  assert.ok(q.startsWith('query Destination'),'source collisions must stop before write lookups');
  return {shop:{myshopifyDomain:plan.target.domain,currencyCode:plan.target.currency}};
 });
 assert.deepEqual(results.map(row=>row.status),['review','review']);
});
test('Full Store holds collection membership when a source handle or publication status is ambiguous',async()=>{
 const sourceRows=[
  {...item,status:'publish',categories:[{id:4}]},
  {...item,id:2,slug:'Cleanser',status:'publish',categories:[{id:8}]},
  {...item,id:3,slug:'toner',categories:[{id:9}]},
 ];
 const terms=[{id:4,slug:'skin',name:'Skincare'},{id:8,slug:'face',name:'Face'},{id:9,slug:'toners',name:'Toners'}];
 const fetch=async(url,opts)=>{
  const path=new URL(url).pathname;
  const rows=path.endsWith('/products')?sourceRows:path.endsWith('/categories')?terms:null;
  return rows?new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}}):fetcher(url,opts);
 };
 const plan=await prepareWooImport(conn,{auditExisting:true},dest,fetch);
 assert.deepEqual(plan.collections.slice(0,3).map(c=>[c.handle,c.needsReview]),[['skin',true],['face',true],['toners',true]]);
 assert.ok(plan.collections.every(c=>!c.input&&!c.emptySource));
});
test('hosted demo is bounded and never creates collections',async()=>{
 const plan=await prepareWooImport(conn,{demo:true,fields:{images:false}},dest,fetcher);assert.equal(plan.collections.length,0);assert.equal(plan.products[0].input.files,undefined);
});
test('WooCommerce credentials are never sent in query strings or surfaced on failure',async()=>{
 assert.throws(()=>connection('http://example.com',conn.key,conn.secret));
 let attempts=0;
 const read=wooRead(conn,async()=>{attempts++;throw Error(conn.secret)});
 await assert.rejects(read('products'),e=>!e.message.includes(conn.secret));
 assert.equal(attempts,4);
});
test('WooCommerce GET retry recovers from transport rejection and truncated JSON with the same request policy',async()=>{
 const requests=[];
 const read=wooRead(conn,async(url,options)=>{
  requests.push({url,options});
  if(requests.length===1)throw Error('Fixture socket closed');
  if(requests.length===2)return new Response('[{"id":42');
  return new Response('[{"id":42}]',{headers:{'X-WP-Total':'101','X-WP-TotalPages':'2'}});
 });
 assert.deepEqual(await read('customers',{page:2,per_page:100,_fields:'id,billing.country'}),{body:[{id:42}],total:'101',pages:'2'});
 assert.equal(requests.length,3);
 for(const {url,options} of requests){
  assert.equal(url,'https://example.com/wp/wp-json/wc/v3/customers?page=2&per_page=100&_fields=id%2Cbilling.country');
  assert.equal(options.method,'GET');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  assert.deepEqual(options.headers,{Authorization:'Basic '+btoa(conn.key+':'+conn.secret),Accept:'application/json'});
  assert.ok(options.signal instanceof AbortSignal);
 }
 assert.equal(new Set(requests.map(({options})=>options.signal)).size,requests.length);
});
test('WooCommerce GET retry stops on explicit HTTP 401 without reading the body',async()=>{
 let requests=0,bodyReads=0;
 const read=wooRead(conn,async()=>{
  requests++;
  return {ok:false,status:401,json:async()=>{bodyReads++;throw Error(conn.secret)}};
 });
 await assert.rejects(read('customers'),e=>/401/.test(e.message)&&!e.message.includes(conn.secret));
 assert.equal(requests,1);
 assert.equal(bodyReads,0);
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
