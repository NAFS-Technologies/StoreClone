import test from 'node:test';
import assert from 'node:assert/strict';
import {scanAdditional,executeAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {sourceIdentity} from '../shopify-hosted/extensions/app-home/src/values.js';
import {previewFullStore,executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';

const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'qa-menu.myshopify.com',currencyCode:'BDT'};
const menuId='gid://shopify/Menu/1';
const node=(title,resourceId,items=[])=>({title,type:'COLLECTION',resourceId,tags:[],items});
const category=(id,name,parent=0)=>({id,name,parent});
const handle='storeclone-woo-'+(await fingerprint([conn.url,'category_menu'])).slice(0,16);

function fixture(){
 const categories=[category(1,'Face'),category(2,'Care',1),category(3,'Serum',2)];
 const owners=categories.map(({id})=>({
  id:'gid://shopify/Collection/'+id,handle:'collection-'+id,metafield:{value:sourceIdentity(conn.url,'woo:category:'+id)},
 }));
 const items=[node('Face',owners[0].id,[node('Care',owners[1].id,[node('Serum',owners[2].id)])])];
 const expected={id:menuId,title:'Imported WooCommerce categories',handle,items};
 const state={categories,owners,expected,published:new Set(owners.map(r=>r.id)),live:null,moreMenus:false,writes:0};
 const journals=new Map();
 let revision=0;
 const fetcher=async(url,opts)=>{
  if(new URL(url).pathname.endsWith('/settings/general/woocommerce_currency'))return new Response('{"value":"BDT"}');
  assert.equal(new URL(url).pathname,'/wp-json/wc/v3/products/categories');
  assert.equal(opts.credentials,'omit');
  const perPage=Number(new URL(url).searchParams.get('per_page'));
  const headers=state.withoutTotals?{}:{'X-WP-Total':String(categories.length),'X-WP-TotalPages':String(Math.ceil(categories.length/perPage))};
  return new Response(JSON.stringify(categories.slice(0,perPage)),{headers});
 };
 const query=async(document,variables)=>{
  const last={hasNextPage:false};
  if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_products','write_online_store_navigation'].map(handle=>({handle}))}};
  if(document.startsWith('query Destination')||document.startsWith('query FullStoreIdentity'))return {shop};
  if(document.startsWith('query ProductHandles'))return {products:{nodes:[],pageInfo:last}};
  if(document.startsWith('query CollectionHandles'))return {collections:{nodes:owners,pageInfo:last}};
  if(document.startsWith('query WooMenuPublishedCollections')){
   const ids=owners.filter(row=>variables.filter.includes('id:'+row.id.split('/').at(-1)));
   assert.match(variables.filter,/published_status:published/);
   return {collections:{nodes:ids.filter(row=>state.published.has(row.id)),pageInfo:last}};
  }
  if(document.startsWith('query WooCategoryMenuList')||document.startsWith('query WooCategoryMenu{')){
   return {menus:{nodes:state.live?[{id:menuId,handle}]:[],pageInfo:{hasNextPage:state.moreMenus}}};
  }
  if(document.startsWith('query WooCategoryMenuDetail')){
   assert.equal(variables.id,menuId);
   return {menu:state.live&&structuredClone(state.live)};
  }
  if(document.startsWith('query ReadAppField'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:journals.get(variables.key)??null}};
  if(document.startsWith('mutation WriteAppField')){
   const field=variables.fields[0];
   assert.equal(field.compareDigest,journals.get(field.key)?.compareDigest??null);
   const compareDigest=String(++revision);
   journals.set(field.key,{value:field.value,compareDigest});
   return {metafieldsSet:{metafields:[{compareDigest}],userErrors:[]}};
  }
  if(document.startsWith('mutation WooCategoryMenuCreate')){
   assert.deepEqual(Object.keys(variables).sort(),['handle','items','title']);
   assert.equal(variables.handle,handle);
   state.writes++;
   state.live=structuredClone(expected);
   return {menuCreate:{menu:{id:menuId,handle},userErrors:[]}};
  }
  throw Error('Unexpected Shopify operation: '+document);
 };
 const preview=()=>scanAdditional(conn,{entity:'category_menu',authorized:true,crossCheck:true},query,fetcher);
 const apply=plan=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
 return {state,preview,apply,query,fetcher};
}

test('category menu skips only the same complete native hierarchy and keeps conflicts intact',async()=>{
 const {state,preview,apply}=fixture();
 state.live=structuredClone(state.expected);
 assert.equal((await preview()).records[0].skip,true);
 assert.equal((await apply(await preview()))[0].status,'skipped');
 state.live.items[0].items[0].items[0].title='Merchant label';
 assert.match((await preview()).records[0].issue,/Menu details unverified/);
 assert.equal((await apply(await preview()))[0].status,'review');
 assert.equal(state.live.items[0].items[0].items[0].title,'Merchant label');
 state.live=structuredClone(state.expected);
 state.moreMenus=true;
 assert.match((await preview()).records[0].issue,/Menu list exceeds lookup limit/);
 assert.equal(state.writes,0);
});

test('category menu confirms only current published collection mappings and verifies an unchanged replay',async()=>{
 const {state,preview,apply}=fixture();
 const planned=await preview();
 assert.ok(planned.records[0].payload);
 state.categories[2].name='New source title';
 await assert.rejects(apply(planned),/source/i);
 state.categories[2].name='Serum';
 const id=state.owners[2].id;
 state.published.delete(id);
 assert.match((await preview()).records[0].issue,/Publication status not verified/);
 assert.equal((await apply(planned))[0].status,'review');
 state.published.add(id);
 const marker=state.owners[2].metafield.value;
 state.owners[2].metafield.value='different-owner';
 assert.equal((await apply(planned))[0].status,'review');
 state.owners[2].metafield.value=marker;
 assert.equal((await apply(planned))[0].status,'created');
 assert.equal((await apply(await preview()))[0].status,'skipped');
 assert.equal(state.writes,1);
 state.live=null;
 assert.equal((await apply(await preview()))[0].status,'review');
 assert.equal(state.writes,1);
});

test('full-store confirmation holds a same-count change to the previewed category tree',async()=>{
 const {state,query,fetcher}=fixture();
 const plan=await previewFullStore(conn,{selected:['category_menu']},{query,fetcher,authorized:true});
 assert.equal(plan.counts[0].total,3);
 state.categories[2].parent=1;
 await assert.rejects(executeFullStore(plan,conn,{query,fetcher,confirmed:true}),/source/i);
 assert.equal(state.writes,0);
});

test('category menu requires an authoritative WooCommerce term count',async()=>{
 const {state,preview,query,fetcher}=fixture();
 const plan=await previewFullStore(conn,{selected:['category_menu']},{query,fetcher,authorized:true});
 state.withoutTotals=true;
 await assert.rejects(preview(),/X-WP-Total/);
 await assert.rejects(executeFullStore(plan,conn,{query,fetcher,confirmed:true}),/X-WP-Total/);
 assert.equal(state.writes,0);
});

test('full-store resume rechecks a completed menu before continuing remaining modules',async()=>{
 const {state,query,fetcher}=fixture();
 const config={selected:['category_menu','configuration']};
 const preview=()=>previewFullStore(conn,config,{query,fetcher,authorized:true});
 let pause=false;
 const first=await executeFullStore(await preview(),conn,{
  query,fetcher,confirmed:true,stop:()=>pause,
  progress:report=>{if(report.modules.find(row=>row.entity==='category_menu')?.state==='complete')pause=true;},
 });
 assert.equal(first.state,'paused');
 assert.equal(state.writes,1);
 state.live.items[0].items[0].title='Merchant label';
 const resumed=await executeFullStore(await preview(),conn,{query,fetcher,confirmed:true,resume:true});
 assert.equal(resumed.state,'interrupted');
 assert.equal(resumed.modules.find(row=>row.entity==='configuration')?.state,'pending');
 assert.equal(state.writes,1);
});
