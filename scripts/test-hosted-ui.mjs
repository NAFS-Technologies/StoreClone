import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {chromium} from 'playwright';
const require=createRequire(resolve('shopify-hosted/package.json'));
const {build}=require('esbuild');
const compiled=await build({entryPoints:['shopify-hosted/extensions/app-home/src/AppHome.jsx'],bundle:true,write:false,format:'esm',platform:'browser',target:'es2020',jsx:'automatic',jsxImportSource:'preact',footer:{js:''}});
const source=compiled.outputFiles[0].text;
const server=createServer((req,res)=>{
 if(req.url==='/bundle.js'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(source)}
 res.writeHead(200,{'Content-Type':'text/html'});
 res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script type="module">import start from "/bundle.js"; start();</script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
   // This tests the compiled Preact flow with mocked Shopify host services, not
   // the visual appearance of the real extension-native Admin renderer.
   const store=new Map(),writes=[];let saved=null,digest=null,rev=0;
   window.__writes=writes;
   window.shopify={storage:{get:async k=>store.get(k),set:async(k,v)=>store.set(k,v)},loading(){},toast:{show(){}},resourcePicker:async()=>undefined};
   // Custom-element hosts expose the same public value/checked props. No native UI
   // rendering is claimed here; page and table events are exercised on their hosts.
   for(const name of ['s-page','s-section','s-stack','s-box','s-heading','s-text','s-paragraph','s-button','s-link','s-select','s-option','s-text-field','s-number-field','s-checkbox','s-banner','s-badge','s-table','s-table-header-row','s-table-header','s-table-body','s-table-row','s-table-cell','s-thumbnail','s-search-field','s-divider','s-app-nav','s-spinner','s-modal']){
     if(customElements.get(name))continue;
     customElements.define(name,class extends HTMLElement{
       get value(){return this.getAttribute('value')||''}set value(v){this.setAttribute('value',String(v))}
       get checked(){return this.hasAttribute('checked')}set checked(v){this.toggleAttribute('checked',!!v)}
       get disabled(){return this.hasAttribute('disabled')}set disabled(v){this.toggleAttribute('disabled',!!v)}
     });
   }
   const original=window.fetch.bind(window);
   const shop={name:'Destination',myshopifyDomain:'destination.myshopify.com',currencyCode:'USD',primaryDomain:{url:'https://destination.myshopify.com'}};
   const products=['dress','coat'].map((handle,i)=>({id:i+1,handle,title:handle==='dress'?'Linen dress':'Cotton coat',vendor:'Brand',product_type:'Clothing',body_html:'<p>Test</p>',options:[{name:'Title'}],variants:[{option1:'Default Title',sku:'SKU-'+i,price:'10.00'}],images:[]}));
   window.fetch=async(input,opts)=>{
     const url=String(input);
     if(url.startsWith('shopify:admin/')){
       const {query,variables}=JSON.parse(opts.body);let data;
       if(query.startsWith('query HostedIdentity')||query.startsWith('query Destination'))data={shop};
       else if(query.startsWith('query StoreCloneState'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:saved?{value:JSON.stringify(saved),compareDigest:digest}:null}};
       else if(query.startsWith('mutation StoreCloneSave')){const f=variables.fields[0];if(f.compareDigest!==digest)throw Error('Checkpoint digest mismatch');saved=JSON.parse(f.value);window.__saved=saved;digest='r'+(++rev);data={metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}}}
       else if(query.startsWith('query StockLocations'))data={locations:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query ProductHandles'))data={products:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query CollectionHandles'))data={collections:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query ExistingProduct'))data={productByIdentifier:null};
       else if(query.startsWith('query ExistingCollection'))data={collectionByIdentifier:null};
       else if(query.startsWith('mutation CreateDraft')){if(saved.active.rows.find(r=>r.handle===variables.input.handle)?.state!=='started')throw Error('Missing pre-write claim');writes.push(variables);data={productSet:{product:{id:'gid://shopify/Product/'+(41+writes.length),handle:variables.input.handle,updatedAt:'2026-11-29T00:00:00Z'},userErrors:[]}}}
       else throw Error('Unexpected Shopify operation '+query.slice(0,50));
       return new Response(JSON.stringify({data}),{status:200,headers:{'Content-Type':'application/json'}});
     }
     if(url.startsWith('https://source.example.com/'))return new Response(JSON.stringify(new URL(url).pathname==='/collections.json'?{collections:[]}:{products}),{status:200,headers:{'Content-Type':'application/json'}});
     return original(input,opts);
   };
 });
 await page.goto(base);
 const heading=async text=>page.waitForFunction(t=>document.querySelector('s-page')?.getAttribute('heading')===t,text,{timeout:15000});
 const action=async text=>page.locator('s-page s-button').filter({hasText:text}).first().evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})));
 const field=async(label,value)=>page.locator('[label="'+label+'"]').first().evaluate((el,v)=>{if(typeof v==='boolean')el.checked=v;else el.value=v;el.dispatchEvent(new Event(typeof v==='boolean'?'change':'input',{bubbles:true,composed:true}))},value);
 const link=async text=>page.locator('s-page s-link').filter({hasText:text}).first().evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})));
 await heading('Migrations');await page.waitForFunction(()=>document.body.textContent.includes('Start your first migration'));
 await action('New migration');await heading('New migration');
 await field('Shopify storefront or collection URL','https://source.example.com');await action('Continue');await heading('Migration options');
 await action('Scan catalog');await heading('https://source.example.com');
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 const detailUrl=page.url();
 await link('View products');await heading('Products');
 await page.waitForFunction(()=>document.querySelectorAll('s-table-body s-table-row').length===2);
 await link('Linen dress');await heading('Linen dress');
 assert.match(await page.locator('s-page').textContent(),/Variants/);
 await link('Products');await heading('Products');
 await action('Exclude results');assert.match(await page.locator('s-page').textContent(),/0 of 2 included/);
 await action('Include results');assert.match(await page.locator('s-page').textContent(),/2 of 2 included/);
 await action('Review migration');await heading('Review migration');
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await field('I have permission to reuse this catalog and its images.',true);
 await field('I verified the source prices for USD; no conversion is applied.',true);
 await page.locator('s-modal#confirm-import s-button[slot="primary-action"]').evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})));
 await heading('Migration activity');
 await page.waitForFunction(()=>document.body.textContent.includes('2 of 2 records processed'));
 await page.waitForFunction(()=>window.__saved?.history?.[0]?.completed===true);
 assert.equal(await page.evaluate(()=>window.__writes.length),2);assert.equal(await page.evaluate(()=>window.__saved.active.rows.every(r=>r.state==='created')),true);
 assert.equal(await page.evaluate(()=>window.__writes.every(w=>w.input.status==='DRAFT')),true);
 await link('Migration');await heading('https://source.example.com');
 assert.equal(page.url(),detailUrl);
 assert.deepEqual(errors,[]);
 console.log('PASS: hosted compiled Preact route, resource index/detail, filtered selection, confirmation and activity journey (mocked Shopify host).');
}finally{await browser.close();await new Promise(r=>server.close(r))}
