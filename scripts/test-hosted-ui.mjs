// Standalone hosted App Home component/logic smoke test using mocked Shopify and
// WooCommerce responses. Real Remote DOM/Shopify Admin still requires a dev store.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const require=createRequire(new URL('../shopify-hosted/package.json',import.meta.url));
const {build}=require('esbuild');
const bundle=(await build({entryPoints:[fileURLToPath(new URL('../shopify-hosted/extensions/app-home/src/AppHome.jsx',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',jsxImportSource:'preact',target:'es2022'})).outputFiles[0].text;
const source='https://source.example.com',dest='target.myshopify.com',key='ck_'+'a'.repeat(40),secret='cs_'+'b'.repeat(40);
let saved=null,digest=null,revision=0,productWrites=0,imageWrites=0;
const products=[];
const items=['Cleanser','Toner'].map((name,i)=>({id:i+1,type:'simple',slug:name.toLowerCase(),name,description:'<p>Clean</p>',price:'100',regular_price:'120',sku:'SKU-'+i,images:[{id:9,src:source+'/shared.png',alt:'Shared'}]}));
const json=(res,x,headers={})=>{res.writeHead(200,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(x))};
const server=createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,'http://localhost');
  if(u.pathname==='/bundle.js'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(bundle)}
  if(u.pathname==='/fixture/admin'){
   let body='';for await(const chunk of req)body+=chunk;const {query:q,variables:v}=JSON.parse(body);let data;
   if(q.startsWith('query HostedIdentity')||q.startsWith('query Destination'))data={shop:{name:'Target',myshopifyDomain:dest,currencyCode:'BDT'}};
   else if(q.startsWith('query StockLocations'))data={locations:{nodes:[],pageInfo:{hasNextPage:false}}};
   else if(q.startsWith('query StoreCloneState'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:saved?{value:JSON.stringify(saved),compareDigest:digest}:null}};
   else if(q.startsWith('mutation StoreCloneSave')){
    const field=v.fields[0];assert.equal(field.ownerId,'gid://shopify/AppInstallation/1');assert.equal(field.compareDigest,digest);assert.ok(!field.value.includes(key));assert.ok(!field.value.includes(secret));saved=JSON.parse(field.value);digest='r'+(++revision);data={metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}};
   }else if(q.startsWith('query ProductHandles'))data={products:{nodes:products,pageInfo:{hasNextPage:false}}};
   else if(q.startsWith('query CollectionHandles'))data={collections:{nodes:[],pageInfo:{hasNextPage:false}}};
   else if(q.startsWith('query ExistingProduct'))data={productByIdentifier:products.find(p=>p.handle===v.handle)||null};
   else if(q.startsWith('mutation StoreCloneSharedImage')){imageWrites++;data={fileCreate:{files:[{id:'gid://shopify/MediaImage/9',fileStatus:'READY'}],userErrors:[]}}}
   else if(q.startsWith('mutation CreateDraft')){
    const input=v.input;assert.equal(input.status,'DRAFT');assert.equal(input.variants[0].price,'110.00');assert.deepEqual(input.files,[{id:'gid://shopify/MediaImage/9'}]);assert.equal(saved.active.rows.find(r=>r.handle===input.handle).state,'started');
    productWrites++;const p={id:'gid://shopify/Product/'+productWrites,handle:input.handle,updatedAt:'2026-11-29T00:00:00Z',vendor:input.vendor,metafield:{value:input.metafields[0].value}};products.push(p);data={productSet:{product:p,userErrors:[]}};
   }else throw Error('Unexpected query: '+q.slice(0,60));
   return json(res,{data});
  }
  if(u.pathname==='/fixture/woo'){
   assert.equal(req.headers.authorization,'Basic '+Buffer.from(key+':'+secret).toString('base64'));
   const path=u.searchParams.get('path');if(path.endsWith('/woocommerce_currency'))return json(res,{value:'BDT'});
   const rows=path.endsWith('/categories')?[]:items;return json(res,rows,{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/100))});
  }
  res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><body><script type="module">import init from "/bundle.js";await init();</script></body>');
 }catch(e){console.error('Mock API assertion:',e.message);res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:String(e.message)}))}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({headless:true});
try{
 async function open(){
  const page=await browser.newPage();
  await page.addInitScript(({source})=>{
   for(const name of ['s-select','s-text-field','s-number-field','s-checkbox','s-button']){
     customElements.define(name,class extends HTMLElement{
       get value(){return this.getAttribute('value')||''}set value(v){this.setAttribute('value',String(v))}
       get checked(){return this.hasAttribute('checked')}set checked(v){this.toggleAttribute('checked',!!v)}
       get disabled(){return this.hasAttribute('disabled')}set disabled(v){this.toggleAttribute('disabled',!!v)}
     });
   }
   const real=window.fetch.bind(window);
   window.fetch=(url,opts)=>String(url).startsWith('shopify:admin/')?real('/fixture/admin',opts):String(url).startsWith(source+'/wp-json/')?real('/fixture/woo?path='+encodeURIComponent(new URL(url).pathname),opts):real(url,opts);
  },{source});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Hosted UI error:',e.message)});
  await page.goto(origin);await page.waitForFunction(()=>!!document.querySelector('s-section[heading="Migration workspace"]'));return {page,errors};
 }
 const {page,errors}=await open();
 const field=(tag,label)=>page.locator(tag+'[label="'+label+'"]');
 const set=async(tag,label,v,event='input')=>field(tag,label).evaluate((e,{v,event})=>{if(typeof v==='boolean')e.checked=v;else e.value=v;e.dispatchEvent(new Event(event,{bubbles:true}))},{v,event});
 const button=async name=>{console.log('Hosted UI action:',name);await page.waitForFunction(name=>[...document.querySelectorAll('s-button')].some(e=>e.textContent.trim()===name&&!e.disabled),name);await page.locator('s-button').filter({hasText:new RegExp('^'+name+'
 await set('s-select','Source platform','woocommerce','change');
 await set('s-text-field','WooCommerce installation URL',source);
 await set('s-text-field','Consumer key',key);await set('s-text-field','Consumer secret',secret);
 await set('s-number-field','Price adjustment (%)','10');
 await set('s-checkbox','Demo migration (up to 20 products, no collections)',true,'change');
 await set('s-text-field','Save configuration as a preset','Catalog demo');
 await page.waitForFunction(()=>[...document.querySelectorAll('s-button')].find(e=>e.textContent==='Save preset'&&!e.disabled));
 await button('Save preset');await page.waitForFunction(()=>document.body.textContent.includes('Catalog demo'));
 await button('Preview import');await page.waitForFunction(()=>!!document.querySelector('s-section[heading="Import preview"]'));
 await page.waitForFunction(()=>document.querySelector('s-text-field[label="Consumer secret"]').value==='');
 await set('s-checkbox','I have permission to reuse this catalog and its images.',true,'change');
 await set('s-checkbox','I verified BDT → BDT at multiplier 1.',true,'change');
 await button('Import catalog');await page.waitForFunction(()=>document.body.textContent.includes('2 created · 0 skipped'));
 assert.equal(productWrites,2);assert.equal(imageWrites,1);assert.equal(saved.active.rows.every(r=>r.state==='created'),true);assert.equal(saved.history[0].completed,true);
 assert.deepEqual(errors,[]);await page.close();
 // A completely new page reads installation-owned history and presets, not local storage.
 const second=await open();await second.page.waitForFunction(()=>document.body.textContent.includes('Catalog demo'));
 await second.page.locator('s-button').filter({hasText:/^Migration history$/}).evaluate(e=>e.click());
 await second.page.waitForFunction(()=>document.body.textContent.includes('2/2 processed'));
 assert.deepEqual(second.errors,[]);await second.page.close();
 console.log('PASS: hosted App Home preview, persistent preset, WooCommerce credential clearing, claimed draft import, shared media, cross-device history (mocked APIs).');
}finally{await browser.close();await new Promise(r=>server.close(r))}
)}).evaluate(e=>e.click())};
 await set('s-select','Source platform','woocommerce','change');
 await set('s-text-field','WooCommerce installation URL',source);
 await set('s-text-field','Consumer key',key);await set('s-text-field','Consumer secret',secret);
 await set('s-number-field','Price adjustment (%)','10');
 await set('s-checkbox','Demo migration (up to 20 products, no collections)',true,'change');
 await set('s-text-field','Save configuration as a preset','Catalog demo');
 await page.waitForFunction(()=>[...document.querySelectorAll('s-button')].find(e=>e.textContent==='Save preset'&&!e.disabled));
 await button('Save preset');await page.waitForFunction(()=>document.body.textContent.includes('Catalog demo'));
 await button('Preview import');await page.waitForFunction(()=>!!document.querySelector('s-section[heading="Import preview"]'));
 await page.waitForFunction(()=>document.querySelector('s-text-field[label="Consumer secret"]').value==='');
 await set('s-checkbox','I have permission to reuse this catalog and its images.',true,'change');
 await set('s-checkbox','I verified BDT → BDT at multiplier 1.',true,'change');
 await button('Import catalog');await page.waitForFunction(()=>document.body.textContent.includes('2 created · 0 skipped'));
 assert.equal(productWrites,2);assert.equal(imageWrites,1);assert.equal(saved.active.rows.every(r=>r.state==='created'),true);assert.equal(saved.history[0].completed,true);
 assert.deepEqual(errors,[]);await page.close();
 // A completely new page reads installation-owned history and presets, not local storage.
 const second=await open();await second.page.waitForFunction(()=>document.body.textContent.includes('Catalog demo'));
 await second.page.locator('s-button').filter({hasText:/^Migration history$/}).evaluate(e=>e.click());
 await second.page.waitForFunction(()=>document.body.textContent.includes('2/2 processed'));
 assert.deepEqual(second.errors,[]);await second.page.close();
 console.log('PASS: hosted App Home preview, persistent preset, WooCommerce credential clearing, claimed draft import, shared media, cross-device history (mocked APIs).');
}finally{await browser.close();await new Promise(r=>server.close(r))}
