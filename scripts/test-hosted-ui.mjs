import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
const require=createRequire(resolve('shopify-hosted/package.json'));
const {build}=require('esbuild');
const compiled=await build({entryPoints:['shopify-hosted/extensions/app-home/src/AppHome.jsx'],bundle:true,write:false,format:'esm',platform:'browser',target:'es2020',jsx:'automatic',jsxImportSource:'preact',footer:{js:''}});
const source=compiled.outputFiles[0].text;
const translations=JSON.parse(readFileSync('shopify-hosted/extensions/app-home/locales/en.default.json','utf8'));
const server=createServer((req,res)=>{
 if(req.url==='/bundle.js'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(source)}
 res.writeHead(200,{'Content-Type':'text/html'});
 res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script type="module">import start from "/bundle.js"; start();</script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
try{
 const page=await browser.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(messages=>{
   // This tests the compiled Preact flow with mocked Shopify host services, not
   // the visual appearance of the real extension-native Admin renderer.
   const writes=[];let saved=null,digest=null,rev=0,history=null,historyDigest=null,historyRev=0,fullRun=null,fullDigest=null,fullRev=0;
   window.__writes=writes;
   window.shopify={i18n:{translate(key){if(typeof messages[key]!=='string')throw Error('Missing translation: '+key);return messages[key]}},auth:{idToken:async()=>['header',btoa(JSON.stringify({sub:'fixture-shopify-staff'})),'signature'].join('.')},storage:{get:async k=>JSON.parse(localStorage.getItem('mock-storage:'+k)),set:async(k,v)=>localStorage.setItem('mock-storage:'+k,JSON.stringify(v)),delete:async k=>localStorage.removeItem('mock-storage:'+k)},loading(){},toast:{show(){}},resourcePicker:async()=>undefined};
   // Custom-element hosts expose the same public value/checked props. No native UI
   // rendering is claimed here; page and table events are exercised on their hosts.
   for(const name of ['s-page','s-section','s-stack','s-box','s-heading','s-text','s-paragraph','s-button','s-link','s-select','s-option','s-text-field','s-text-area','s-number-field','s-checkbox','s-banner','s-badge','s-table','s-table-header-row','s-table-header','s-table-body','s-table-row','s-table-cell','s-thumbnail','s-search-field','s-divider','s-app-nav','s-spinner','s-modal']){
     if(customElements.get(name))continue;
     customElements.define(name,class extends HTMLElement{
       connectedCallback(){if(name==='s-modal')this.hidden=true}
       showOverlay(){this.hidden=false}
       hideOverlay(){this.hidden=true}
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
       if(query.startsWith('query HostedIdentity')||query.startsWith('query Destination')||query.startsWith('query FullStoreIdentity'))data={shop};
       else if(query.startsWith('query StoreCloneState'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:saved?{value:JSON.stringify(saved),compareDigest:digest}:null}};
       else if(query.startsWith('query WooSavedConnection'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:JSON.parse(localStorage.getItem('mock-woo-connection'))}};
       else if(query.startsWith('mutation WooSaveConnection')){const {value,compareDigest}=variables.fields[0];if(compareDigest!==(JSON.parse(localStorage.getItem('mock-woo-connection'))?.compareDigest??null))throw Error('Woo digest mismatch');const metafield={value,compareDigest:value};localStorage.setItem('mock-woo-connection',JSON.stringify(metafield));data={metafieldsSet:{metafields:[metafield],userErrors:[]}}}
       else if(query.startsWith('mutation StoreCloneSave')){const f=variables.fields[0];if(f.compareDigest!==digest)throw Error('Checkpoint digest mismatch');saved=JSON.parse(f.value);window.__saved=saved;digest='r'+(++rev);data={metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}}}
       else if(query.startsWith('query HistoryPermissions'))data={shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
       else if(query.startsWith('query FullRunLedger'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:fullRun?{value:JSON.stringify(fullRun),compareDigest:fullDigest}:null}};
       else if(query.startsWith('mutation FullRunSave')){const f=variables.fields[0];if(f.compareDigest!==fullDigest)throw Error('Full run checkpoint mismatch');fullRun=JSON.parse(f.value);fullDigest='f'+(++fullRev);data={metafieldsSet:{metafields:[{compareDigest:fullDigest}],userErrors:[]}}}
       else if(query.startsWith('query HistoryLock'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:history?{value:JSON.stringify(history),compareDigest:historyDigest}:null}};
       else if(query.startsWith('mutation HistoryCheckpoint')){const f=variables.fields[0];if(f.compareDigest!==historyDigest)throw Error('History checkpoint mismatch');history=JSON.parse(f.value);historyDigest='h'+(++historyRev);data={metafieldsSet:{metafields:[{compareDigest:historyDigest}],userErrors:[]}}}
       else if(query.startsWith('query HistoryCustomer'))data={customers:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('mutation HistoryCustomerCreate')){writes.push({customer:true});data={customerCreate:{customer:{id:'gid://shopify/Customer/1'},userErrors:[]}}}
       else if(query.startsWith('query StockLocations'))data={locations:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query ProductHandles'))data={products:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query CollectionHandles'))data={collections:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query WooDuplicateVariants'))data={productVariants:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query ExistingProduct'))data={productByIdentifier:null};
       else if(query.startsWith('query ExistingCollection'))data={collectionByIdentifier:null};
       else if(query.startsWith('mutation CreateDraft')){if(saved.active.rows.find(r=>r.handle===variables.input.handle)?.state!=='started')throw Error('Missing pre-write claim');writes.push(variables);data={productSet:{product:{id:'gid://shopify/Product/'+(41+writes.length),handle:variables.input.handle,updatedAt:'2026-11-29T00:00:00Z'},userErrors:[]}}}
       else if(query.startsWith('mutation CreateCollection')){const {handle}=variables.collection;if(saved.active.rows.find(r=>r.handle===handle)?.state!=='started')throw Error('Missing pre-write claim');writes.push({collection:handle});data={collectionCreate:{collection:{id:'gid://shopify/Collection/3',handle,updatedAt:'2026-11-29T00:00:00Z'},userErrors:[]}}}
       else throw Error('Unexpected Shopify operation '+query.slice(0,50));
       return new Response(JSON.stringify({data}),{status:200,headers:{'Content-Type':'application/json'}});
     }
     if(url.includes('/wp-json/wc/v3/settings/general/woocommerce_currency'))return new Response(JSON.stringify({value:'USD'}),{status:200});
     if(url.includes('/wp-json/wc/v3/customers'))return new Response(JSON.stringify([{id:1,email:'fixture@example.com',first_name:'Test',last_name:'Person',billing:{},shipping:{}}]),{status:200,headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
     if(url.includes('/wp-json/wc/v3/products/categories'))return new Response(JSON.stringify([
       {id:1,name:'Sample catalog category',slug:'sample-catalog-category'},
       {id:2,name:'Other catalog category',slug:'other-catalog-category'},
     ]),{status:200,headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
     if(url.includes('/wp-json/wc/v3/products'))return new Response('[]',{status:200,headers:{'X-WP-Total':'0','X-WP-TotalPages':'0'}});
     if(url.startsWith('https://source.example.com/'))return new Response(JSON.stringify(new URL(url).pathname==='/collections.json'?{collections:[]}:{products}),{status:200,headers:{'Content-Type':'application/json'}});
     return original(input,opts);
   };
 },translations);
 await page.goto(base);
 const heading=async text=>page.waitForFunction(t=>document.querySelector('s-page')?.getAttribute('heading')===t,text,{timeout:15000});
 const action=async text=>{const target=page.locator('s-page s-button').filter({hasText:text}).first();assert.equal(await target.evaluate(el=>el.disabled),false,text+' must be enabled');return target.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})))};
 const field=async(label,value)=>page.locator('[label="'+label+'"]').first().evaluate((el,v)=>{if(typeof v==='boolean')el.checked=v;else el.value=v;el.dispatchEvent(new Event(typeof v==='boolean'||el.localName==='s-select'?'change':'input',{bubbles:true,composed:true}))},value);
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
 const confirmation=page.locator('s-modal#confirm-import');
 const confirmImport=async()=>{await action('Import catalog');await confirmation.waitFor({state:'visible'});await confirmation.locator('s-button[slot="primary-action"]').click()};
 await action('Import catalog');await confirmation.waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await confirmation.locator('s-button[slot="secondary-actions"]').click();await confirmation.waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await confirmImport();
 await heading('Migration activity');
 await page.waitForFunction(()=>document.body.textContent.includes('2 of 2 records processed'));
 await page.waitForFunction(()=>window.__saved?.history?.[0]?.completed===true);
 assert.equal(await page.evaluate(()=>window.__writes.length),2);assert.equal(await page.evaluate(()=>window.__saved.active.rows.every(r=>r.state==='created')),true);
 assert.equal(await page.evaluate(()=>window.__writes.every(w=>w.input.status==='DRAFT')),true);
 await link('Migration');await heading('https://source.example.com');
 assert.equal(page.url(),detailUrl);
 // Exercise the unified merchant flow using the same compiled extension.
 await page.goto(base+'/full-migration');await heading('WooCommerce full-store migration');
 await field('WooCommerce installation URL','https://source.example.com');
 await field('Consumer key','ck_'+'a'.repeat(40));
 await field('Consumer secret','cs_'+'b'.repeat(40));
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await field('Remember WooCommerce connection',true);
 const phrase='Unique browser test passphrase';
 await field('Passphrase (16–256 characters)',phrase);
 await field('Confirm passphrase',phrase);
 await action('Continue to data selection');
 await page.locator('s-section[heading="Data to migrate"]').waitFor({state:'attached'});
 const savedKey=await page.evaluate(()=>localStorage.getItem('mock-woo-connection'));
 for(const value of ['ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40),phrase,'https://source.example.com'])assert.ok(!savedKey.includes(value));
 await page.locator('s-app-nav s-link[href="/incremental"]').evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})));
 await heading('WooCommerce incremental migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-text-field[label="Consumer secret"]').count(),0);
 await page.goto(base+'/full-migration');await heading('WooCommerce full-store migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-text-field[label="Passphrase (16–256 characters)"]').count(),0);
 // An existing vault with no trusted browser must unlock once, then survive reloads.
 await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.startsWith('mock-storage:storeclone:woo-browser:'))localStorage.removeItem(key)});
 await page.reload();await heading('WooCommerce full-store migration');
 await page.locator('s-text-field[label="Passphrase (16–256 characters)"]').waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)','Incorrect attempt at unlock');await action('Unlock saved connection');
 await page.getByText('Check your passphrase or reconnect.',{exact:true}).waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await page.reload();await heading('WooCommerce full-store migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-text-field[label="Passphrase (16–256 characters)"]').count(),0);
 assert.equal(await page.locator('s-page s-button').filter({hasText:'Continue to data selection'}).evaluate(el=>el.disabled),true);
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await page.locator('s-section[heading="Data to migrate"]').waitFor({state:'attached'});
 await field('Select all initial migration modules',false);
 await field('Customers and addresses',true);
 await action('Scan selected data');
 await page.waitForFunction(()=>document.body.textContent.includes('Eligibility checked on processing'));
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await field('I verified the source and destination, understand the selected updates and exports, and authorize this migration',true);
 await action('Start full migration');
 await page.waitForFunction(()=>document.body.textContent.includes('1 processed · 1 submitted'));
 await page.waitForFunction(()=>document.body.textContent.includes('Start a fresh preview'));
 assert.equal(await page.evaluate(()=>window.__writes.filter(w=>w.customer).length),1);
 await action('Prepare consolidated CSV');
 const download=page.locator('s-button[download="storeclone-report.csv"]');
 const reportCsv=decodeURIComponent((await download.getAttribute('href')).split(',').slice(1).join(','));
 assert.ok(reportCsv.startsWith('\uFEFF'));assert.match(reportCsv,/customers/);
 assert.equal(await page.locator('s-text-area').count(),0);await action('Show CSV');
 assert.equal(await page.locator('s-text-area').evaluate(el=>el.value),reportCsv.slice(1));
 await page.locator('s-app-nav s-link[href="/migrations"]').click();await heading('Migrations');
 await action('New migration');await heading('New migration');await field('Source platform','woocommerce');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-text-field[label="Consumer secret"]').count(),0);
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');await heading('Migration options');
 await action('Scan catalog');await heading('https://source.example.com');
 await link('View collections');await heading('Collections');
 await action('Exclude results');
 await field('Search collections','Sample catalog category');
 await action('Include results');
 assert.match(await page.locator('s-page').textContent(),/1 of 2 included/);
 await link('Migration');await heading('https://source.example.com');
 await action('Collections only');await action('Review migration');await heading('Review migration');
 await field('I have permission to reuse this catalog and its images.',true);
 await field('I verified USD → USD at multiplier 1.',true);
 await action('Import catalog');await confirmation.waitFor({state:'visible'});
 assert.match(await confirmation.textContent(),/0 new products and 1 new collections/);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:true}]);
 await confirmation.locator('s-button[slot="primary-action"]').click();await heading('Migration activity');
 await page.waitForFunction(()=>window.__saved?.active?.rows?.[0]?.state==='created');
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:true},{collection:'sample-catalog-category'}]);
 await page.goto(base+'/full-migration');await heading('WooCommerce full-store migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await action('Disconnect source');
 await page.locator('s-text-field[label="Passphrase (16–256 characters)"]').waitFor({state:'attached'});
 assert.deepEqual(errors,[]);
 console.log('PASS: catalog confirmation and cancel, WooCommerce connection reuse and collection-only submission (mocked Shopify host).');
}finally{await browser.close();await new Promise(r=>server.close(r))}
