import test from 'node:test';
import assert from 'node:assert/strict';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {sourcePageFingerprint} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {fullStoreConfig,previewFullStore,executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {readRunLedger,previewFingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {beginSession,readState,releaseFullRunBatch} from '../shopify-hosted/extensions/app-home/src/state.js';

const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={name:'Target',myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const refund=id=>({id,number:String(id),total:'100.00',currency:'BDT',status:'refunded',refunds:[{id:1000+id,total:'-100.00'}]});
function fixture(count=101){
 const saved=new Map(),created=new Map();let revision=0,rows=Array.from({length:count},(_,i)=>refund(i+1));
 const query=async(q,v)=>{
  if(q.startsWith('query Destination')||q.startsWith('query FullStoreIdentity'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[...created.values()],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query WooDuplicateVariants'))return {productVariants:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[]}};
  const key=q.startsWith('query FullRunLedger')?'full_run_v2':q.startsWith('query StoreCloneState')?'workspace_v1':q.startsWith('query HistoryLock')?'history_pending_v1':null;
  if(key)return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:saved.get(key)||null}};
  if(q.startsWith('mutation FullRunSave')||q.startsWith('mutation StoreCloneSave')){
   const f=v.fields[0];if(f.compareDigest!==(saved.get(f.key)?.compareDigest??null))return {metafieldsSet:{userErrors:[{code:'STALE_OBJECT'}],metafields:[]}};
   const compareDigest=String(++revision);saved.set(f.key,{value:f.value,compareDigest});
   return {metafieldsSet:{userErrors:[],metafields:[{compareDigest}]}};
  }
  if(q.startsWith('query ExistingProduct'))return {productByIdentifier:created.get(v.handle)||null};
  if(q.startsWith('mutation CreateDraft')){
   assert.ok(!created.has(v.input.handle),'a resumed catalog must not create an existing product again');
   const product={id:'gid://shopify/Product/'+(created.size+1),handle:v.input.handle,updatedAt:'2026-11-30T00:00:00Z',metafield:{value:v.input.metafields.find(m=>m.key==='storeclone_source_identity').value}};
   created.set(product.handle,product);return {productSet:{product,userErrors:[]}};
  }
  throw Error('Unexpected query '+q);
 };
 const fetcher=async url=>{
  const u=new URL(url);
  if(u.pathname.endsWith('woocommerce_currency'))return new Response(JSON.stringify({value:'BDT'}));
  assert.ok(u.pathname.endsWith('/orders'));
  const per=Number(u.searchParams.get('per_page')),page=Number(u.searchParams.get('page'));
  return new Response(JSON.stringify(rows.slice((page-1)*per,page*per)),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/per))}});
 };
 return {query,fetcher,created,saved,replace:r=>{rows=r},get rows(){return rows}};
}
const preview=m=>previewFullStore(conn,{selected:['refund_archive']},{...m,authorized:true});
async function pauseAfterFirstPage(m){
 let stopped=false;
 const p=await preview(m);
 const r=await executeFullStore(p,conn,{...m,confirmed:true,onExport:async()=>true,stop:()=>stopped,checkpoint:r=>{if(r.modules[0].nextPage===2)stopped=true}});
 assert.equal(r.state,'paused');assert.equal(r.modules[0].exported,100);
 return r;
}

test('full migration resumes the next export page without recounting an acknowledged page',async()=>{
 const m=fixture();await pauseAfterFirstPage(m);
 const saved=(await readRunLedger(m.query)).value;
 assert.match(saved.report.modules[0].previousPageFingerprint,/^[a-f0-9]{64}$/);
 const pages=[],r=await executeFullStore(await preview(m),conn,{...m,confirmed:true,resume:true,onExport:async p=>{pages.push(p.page);return true}});
 assert.deepEqual(pages,[2]);assert.equal(r.state,'complete');assert.equal(r.modules[0].processed,101);assert.equal(r.modules[0].exported,101);
});

test('same-count source shifts cannot skip records when a full migration resumes',async()=>{
 const m=fixture();await pauseAfterFirstPage(m);
 m.replace(Array.from({length:101},(_,i)=>refund(i+2)));
 let exports=0;
 const r=await executeFullStore(await preview(m),conn,{...m,confirmed:true,resume:true,onExport:async()=>{exports++;return true}});
 assert.equal(r.state,'interrupted');assert.equal(exports,0);assert.equal(r.modules[0].exported,100);
});

test('WooCommerce recommendations do not invalidate a product page checkpoint', async () => {
  const product = {id: 1, permalink: 'https://source.example.com/product/item', price: '20.00', related_ids: [2, 3]};
  for (const entity of ['redirects', 'product_updates']) {
    const original = await sourcePageFingerprint(entity, [product]);
    assert.equal(await sourcePageFingerprint(entity, [{...product, related_ids: [5, 4]}]), original);
    assert.notEqual(await sourcePageFingerprint(entity, [{...product, permalink: 'https://source.example.com/product/new-item'}]), original);
    assert.notEqual(await sourcePageFingerprint(entity, [{...product, price: '21.00'}]), original);
  }
});

test('unacknowledged export page detects changed source contents before offering a different CSV',async()=>{
 const m=fixture(1),p=await preview(m);
 const first=await executeFullStore(p,conn,{...m,confirmed:true,onExport:async()=>false});
 assert.equal(first.state,'interrupted');assert.equal(first.modules[0].processed,0);
 m.replace([{...refund(1),status:'partially-refunded',refunds:[{id:1001,total:'-50.00'}]}]);
 let exports=0;
 const r=await executeFullStore(await preview(m),conn,{...m,confirmed:true,resume:true,onExport:async()=>{exports++;return true}});
 assert.equal(r.state,'interrupted');assert.equal(exports,0);
});

test('saved migration settings restore choices without retaining credentials or consent',async()=>{
 const m=fixture(1),p=await preview(m);
 p.config={...p.config,fx:2.5,fields:{...p.config.fields,tags:false},updateFields:{...p.config.updateFields,prices:false},terminalOrders:true,reviewerIdentity:true,key:conn.key,secret:conn.secret,authorized:true,confirmed:true};
 await executeFullStore(p,conn,{...m,confirmed:true,stop:()=>true});
 const settings=(await readRunLedger(m.query)).value.settings;
 assert.equal(settings.fx,2.5);assert.equal(settings.fields.tags,false);assert.equal(settings.updateFields.prices,false);
 for(const k of ['terminalOrders','reviewerIdentity','key','secret','authorized','confirmed'])assert.equal(settings[k],undefined);
 assert.ok(!JSON.stringify(settings).includes(conn.secret));
});

test('older v2 checkpoints remain readable but resume refuses before checkpoint or record writes',async()=>{
 const m=fixture(1),p=await preview(m);
 await executeFullStore(p,conn,{...m,confirmed:true,stop:()=>true});
 const stored=m.saved.get('full_run_v2'),old=JSON.parse(stored.value),legacyConfig={...p.config};
 delete old.settings;delete legacyConfig.updateFields;
 old.fingerprint=await previewFingerprint({...p,config:legacyConfig});stored.value=JSON.stringify(old);
 assert.equal((await readRunLedger(m.query)).value.version,2);
 const before=structuredClone(stored);
 await assert.rejects(executeFullStore(p,conn,{...m,confirmed:true,resume:true}),/older checkpoint cannot resume safely/);
 assert.deepEqual(m.saved.get('full_run_v2'),before);assert.equal(m.created.size,0);
});

test('full-store mapped updates obey field selection and cannot widen catalog field exclusions',()=>{
 const c=fullStoreConfig({selected:['product_updates'],fields:{images:false,description:false,vendor:false,metadata:false},fillImages:true,updateFields:{title:false,prices:false,seo:true,cost:true,descriptionHtml:true,vendor:true}});
 assert.deepEqual(c.updateFields,{title:false,descriptionHtml:false,vendor:false,productType:true,seo:false,prices:false,cost:false});assert.equal(c.fillImages,false);
});

function catalogPreview(){
 const config=fullStoreConfig({selected:['products']});
 const catalog={origin:conn.url,platform:'woocommerce',target:{domain:shop.myshopifyDomain,currency:'BDT'},products:Array.from({length:6},(_,i)=>({handle:'item-'+i,title:'Item '+i,sourceId:'woo:'+i,input:{handle:'item-'+i,title:'Item '+i,status:'DRAFT'}})),collections:[],warnings:[]};
 return {origin:conn.url,target:catalog.target,sourceCurrency:'BDT',config,counts:[{entity:'products',total:6}],catalog};
}

test('a paused full catalog run resumes its own never-dispatched rows and preserves completed products',async()=>{
 const m=fixture(),p=catalogPreview();
 const first=await executeFullStore(p,conn,{...m,confirmed:true,stop:()=>m.created.size>=4});
 assert.equal(first.state,'paused');assert.equal(m.created.size,4);
 const journal=(await readState(m.query)).value.active,ledger=(await readRunLedger(m.query)).value;
 assert.equal(journal.fullRunId,ledger.id);assert.equal(journal.rows.filter(r=>r.state==='pending').length,2);
 const second=await executeFullStore(p,conn,{...m,confirmed:true,resume:true});
 assert.equal(m.created.size,6);assert.equal(second.modules[0].processed,6);assert.equal(second.modules[0].created,2);assert.equal(second.modules[0].skipped,4);
 // The fixture deliberately has no destination field-audit endpoint.
 assert.equal(second.state,'review');
});

test('full-run recovery refuses unrelated or dispatched journal rows and invalidates stale claimers',async()=>{
 const m=fixture(),p=catalogPreview(),runId='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',settings={platform:'woocommerce',source:conn.url,percentage:100,fx:1};
 const session=await beginSession(m.query,p.catalog,settings,{fullRunId:runId});
 await assert.rejects(releaseFullRunBatch(m.query,'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),/checkpoint/);
 await session.claim([{kind:'product',handle:'item-0'}]);
 await assert.rejects(releaseFullRunBatch(m.query,runId),/checkpoint/);
 await session.finish([{kind:'product',handle:'item-0',status:'retryable'}]);
 await releaseFullRunBatch(m.query,runId);
 assert.ok((await readState(m.query)).value.active.rows.every(r=>r.state==='skipped'));
 await assert.rejects(session.claim([{kind:'product',handle:'item-1'}]),/checkpoint/);
});
