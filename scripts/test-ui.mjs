import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
const base=new URL('../public/',import.meta.url);
const source='source.myshopify.com',dest='destination.myshopify.com';
const product={id:'p1',title:'Silk dress',handle:'silk-dress',vendor:'Supplier',productType:'Dresses',variants:3,images:4,incomplete:false};
const scan={id:'scan1',kind:'scan',status:'complete',source:'https://'+source,sourceShop:source,currency:'USD',metadataScanned:true,eligibleProducts:1,brands:['Supplier'],productTypes:['Dresses'],categories:[{id:'aa-1',name:'Clothing'}],counts:{products:1,variants:3,images:4,collections:1,brands:1,types:1,assets:1,menus:1},products:[product],collections:[{id:'c1',title:'Dresses',handle:'dresses',members:1}],assets:[{id:'a1',alt:'Summer banner',device:'desktop',group:'hero',url:'https://images.example.com/hero.jpg'}],menus:[{id:'m1',title:'Main menu',handle:'main-menu',items:[]}],locations:[{id:'gid://shopify/Location/10',name:'Source warehouse'}],warnings:['Some private data is unavailable.'],totalFiltered:1,page:1};
const preview={id:'preview1',kind:'preview',status:'complete',source:'https://'+source,sourceShop:source,scanId:'scan1',destinationCurrency:'BDT',page:1,totalOperations:1,counts:{'product:update':1},operations:[{kind:'product',action:'update',title:'Silk dress',handle:'silk-dress',targetId:'gid://shopify/Product/9',fields:['vendor'],changes:{before:{vendor:'Supplier'},after:{vendor:'Mapped brand'},variants:[],beforeVariants:[],stock:[]}}],conflicts:[],warnings:['Review changes.']};
const report={id:'import1',kind:'import',status:'complete',result:{records:[{kind:'product',action:'update',sourceId:'p1',title:'Silk dress',id:'gid://shopify/Product/9',status:'verified',rollback:{before:{product:{vendor:'Supplier'}}}}]}};
let posts=[],connected=true,preset=null,draft=null;
const json=(res,data)=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data))};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost'),path=url.pathname;
  if(path.startsWith('/api/')){
    assert.equal(req.headers.authorization,'Bearer fixture-token');
    let data=null;if(req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;data=JSON.parse(raw);posts.push({path,data})}
    if(path==='/api/me')return json(res,{shop:dest,currency:'BDT',sources:connected?[source]:[],destinations:[],locations:[{id:'gid://shopify/Location/20',name:'Main warehouse'}]});
    if(path==='/api/presets'){if(req.method==='POST'){preset=data;return json(res,{ok:true})}return json(res,{presets:preset?[{name:preset.name,rules:preset.rules}]:[]})}
    if(path==='/api/drafts')return json(res,{draft});
    if(path==='/api/drafts/save'){draft={rules:{...data.rules,rights:false,currencyConfirmed:false},revision:(draft?.revision||0)+1,updated:Date.now()};return json(res,{draft})}
    if(path==='/api/catalogs')return json(res,{catalogs:[{id:'scan1',source,updated:Date.now(),revision:draft?.revision||0}]});
    if(path==='/api/account')return json(res,{usage:{active:{used:0,limit:3},daily:{used:3,limit:50},schedules:{used:0,limit:10},drafts:{used:1,limit:50}},subscription:{status:'not_configured'}});
    if(path==='/api/dashboard')return json(res,{totals:{verifiedProducts:0,needsReview:0},imports:{},active:[],attention:[],schedules:0,connections:1,activity:[]});
    if(path==='/api/catalog/check')return json(res,{selectedProducts:1,blocking:0,warnings:1,checks:[{label:'Products without discovered images',severity:'warning',count:1,examples:['Silk dress']}]});
    if(path==='/api/jobs')return json(res,{jobs:posts.some(x=>x.path==='/api/import')?[{id:'import1',kind:'import',status:'complete',updated:Date.now()}]:[]});
    if(path==='/api/schedules')return json(res,{schedules:[]});
    if(path==='/api/scan')return json(res,{id:'scan1'});
    if(path==='/api/preview')return json(res,{id:'preview1'});
    if(path==='/api/import')return json(res,{id:'import1'});
    if(path==='/api/jobs/scan1')return json(res,{...scan,products:url.searchParams.get('q')==='missing'?[]:[product],totalFiltered:url.searchParams.get('q')==='missing'?0:1});
    if(path==='/api/jobs/preview1')return json(res,{...preview,rules:posts.filter(p=>p.path==='/api/preview').at(-1)?.data.rules,operations:preview.operations.map(o=>({...o,sourceId:'p1'}))});
    if(path==='/api/jobs/import1')return json(res,report);
    if(path==='/api/link/revoke'){connected=false;return json(res,{ok:true})}
    res.writeHead(404);return res.end('{}');
  }
  const name=path==='/app.js'?'app.js':path==='/style.css'?'style.css':'index.html';
  res.writeHead(200,{'Content-Type':name==='app.js'?'text/javascript':name==='style.css'?'text/css':'text/html'});
  res.end(readFileSync(new URL(name,base),'utf8').replaceAll('__SHOPIFY_API_KEY__','test-client-id'));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
try{
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser page error:',e.message)});page.setDefaultTimeout(15000);
  // Only App Bridge is mocked. The actual Polaris 2 library is loaded from Shopify's CDN.
  await page.route('https://cdn.shopify.com/shopifycloud/app-bridge.js',route=>route.fulfill({status:200,contentType:'text/javascript',body:"window.shopify={idToken:async()=> 'fixture-token',toast:{show(){}},config:{shop:'destination.myshopify.com'}};customElements.define('s-app-nav',class extends HTMLElement{});"}));
  await page.goto(origin+'/?shop='+dest,{waitUntil:'domcontentloaded'});
  const waitPanel=async id=>{await page.waitForFunction(id=>!document.getElementById(id).hidden,id,{timeout:30000})};
  const host=id=>page.locator('css:light=#'+id);
  const click=async id=>{console.log('UI action: '+id);await host(id).click({timeout:10000})};
  const set=async(id,v,event='change')=>host(id).evaluate((e,{v,event})=>{if(typeof v==='boolean')e.checked=v;else e.value=v;e.dispatchEvent(new Event(event,{bubbles:true,composed:true}))},{v,event});
  await waitPanel('home-panel');await page.waitForFunction(()=>document.getElementById('dashboard-metrics').textContent.includes('Verified product operations'));
  assert.ok(await page.evaluate(()=>!!customElements.get('s-table')));
  await page.waitForFunction(()=>document.getElementById('home-activity').textContent.includes('No imports yet'));
  await page.locator('#home-panel s-button[data-route="/imports"]:visible').first().click();
  await waitPanel('source-panel');assert.equal(new URL(page.url()).pathname,'/imports');
  await set('source-mode','connected');await set('source-shop',source);await set('scan-metafields',true);await set('media',true);
  await click('scan-submit-bottom');await waitPanel('selection-panel');
  await page.waitForFunction(()=>document.querySelectorAll('#products s-table-row').length===1);
  assert.match(await host('selection-count').textContent(),/1 products selected/);
  await click('clear');assert.match(await host('selection-count').textContent(),/0 products selected/);
  await click('select-page');assert.match(await host('selection-count').textContent(),/1 products selected/);
  await set('search','missing','input');await page.waitForFunction(()=>!document.getElementById('product-empty').hidden);
  await set('search','','input');await page.waitForFunction(()=>document.querySelectorAll('#products s-table-row').length===1);
  await click('selection-next-bottom');await waitPanel('config-panel');
  await set('mode','merge');await click('run-readiness');await page.waitForFunction(()=>document.getElementById('readiness-summary').textContent.includes('warning groups'));
  await page.locator('#mapping-list s-button').first().click();
  await page.waitForFunction(()=>document.querySelector('#mapping-rows .map-source')!==null);
  await page.locator('#mapping-rows .map-source').evaluate(e=>{e.value='Supplier'});
  await page.locator('#mapping-rows .map-destination').evaluate(e=>{e.value='Mapped brand'});
  await click('save-mapping');
  assert.match(await host('mapping-list').textContent(),/1 mapped/);
  await click('build-preview-bottom');await page.waitForFunction(()=>document.getElementById('config-notice').textContent.includes('permission'));
  assert.equal(posts.filter(p=>p.path==='/api/preview').length,0);
  await set('rights',true);await set('currency',true);
  await click('build-preview-bottom');await waitPanel('preview-panel');assert.ok(draft);assert.equal(draft.rules.rights,false);assert.equal(draft.rules.currencyConfirmed,false);
  const request=posts.find(p=>p.path==='/api/preview').data;
  assert.deepEqual(request.rules.vendorMap,{Supplier:'Mapped brand'});
  assert.deepEqual(request.rules.products,['p1']);
  assert.deepEqual(request.rules.collections,['c1']);
  assert.equal(request.rules.rights,true);
  await page.locator('#operations s-button').first().click();
  assert.match(await host('detail-content').textContent(),/Mapped brand/);
  await page.locator('css:light=#detail-modal > s-button[command="--hide"]').click();
  await click('review-confirm-bottom');await click('dismiss');await page.waitForTimeout(300);
  assert.equal(posts.filter(x=>x.path==='/api/import').length,0);
  await click('review-confirm-bottom');await click('execute');await waitPanel('result-panel');
  assert.equal(posts.find(x=>x.path==='/api/import').data.confirm,true);
  try{await page.waitForFunction(()=>document.getElementById('results').textContent.includes('Verified'),null,{timeout:5000})}catch(e){console.error('Result state:',await page.evaluate(()=>({filter:document.getElementById('result-filter').value,search:document.getElementById('result-search').value,summary:document.getElementById('result-summary').textContent,error:document.getElementById('result-error').textContent,rows:document.getElementById('results').children.length})));throw e}assert.match(await host('results').textContent(),/Verified/);assert.equal(new URL(page.url()).pathname,'/operations');
  await page.locator('s-button#result-history').click();await waitPanel('history-panel');
  await page.waitForFunction(()=>document.querySelectorAll('#history-rows s-table-row').length===1);
  // Native responsive table layout, route loading, and no overflow at a compact viewport.
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2));
  await page.goto(origin+'/settings?shop='+dest,{waitUntil:'domcontentloaded'});await waitPanel('settings-panel');
  await page.waitForFunction(()=>document.getElementById('connected-stores').textContent.includes('source.myshopify.com'));
  await page.waitForFunction(()=>document.getElementById('account-subscription').textContent.includes('Shopify App Pricing has not been configured'));
  assert.deepEqual(errors,[]);
  console.log('PASS: native Polaris workflow, mapping, permissions, confirmation, results, history and mobile layout (mocked Shopify API).');
}finally{await browser.close();await new Promise(r=>server.close(r))}
