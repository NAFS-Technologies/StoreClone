import test from 'node:test';
import assert from 'node:assert/strict';
import {readState,writeState,safeSettings,savePreset,beginSession,recoveryPlan,journalRows,unfinished,archiveDraft,resolveBlocked} from '../shopify-hosted/extensions/app-home/src/state.js';
import {nextBatch,transformPlan,mappingSuggestions,matches,collectionsOnly} from '../shopify-hosted/extensions/app-home/src/controls.js';
import {sharedImages} from '../shopify-hosted/extensions/app-home/src/media.js';
import {importCatalog,readDestination} from '../shopify-hosted/extensions/app-home/src/admin.js';
const source='https://source.example.com',domain='target.myshopify.com';
const settings={platform:'shopify',source,percentage:100,fx:1,markup:0};
const row=(handle,id)=>({handle,title:handle,sourceId:String(id),input:{handle,title:handle,status:'DRAFT',vendor:' brand ',productType:'skin',variants:[{price:'10',compareAtPrice:'12',inventoryItem:{sku:'sku-'+handle}}]}});
const plan={origin:source,platform:'shopify',target:{domain,currency:'BDT',vendors:['Brand'],types:['Skin']},products:[row('a',1),row('b',2)],collections:[],warnings:[],sourceProductCount:2};
const productId='gid://shopify/Product/1',updated='2026-11-29T00:00:00Z';
function mock(){
 let value=null,digest=null,revision=0;
 const query=async(q,v)=>{
   if((q.startsWith('query ReadAppField')&&v.key==='workspace_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:value===null?null:{value:JSON.stringify(value),compareDigest:digest}}};
   if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='workspace_v1')){
     const f=v.fields[0];
     if(f.compareDigest!==digest)return {metafieldsSet:{userErrors:[{code:'STALE_OBJECT'}],metafields:[]}};
     assert.equal(f.ownerId,'gid://shopify/AppInstallation/1');assert.equal(f.type,'json');
     value=JSON.parse(f.value);digest='digest-'+(++revision);return {metafieldsSet:{userErrors:[],metafields:[{compareDigest:digest}]}};
   }
   throw Error('Unexpected query');
 };
 return {query,get value(){return value}};
}
test('private app-data CAS prevents competing sessions from claiming the same records',async()=>{
 const {query}=mock(),a=await beginSession(query,plan,settings),b=await beginSession(query,plan,settings,{resume:true});
 await assert.rejects(a.claim([{kind:'product',handle:'a'}]),/checkpoint/);
 await b.claim([{kind:'product',handle:'a'}]);await b.finish([{kind:'product',handle:'a',status:'created',id:productId,updatedAt:updated}]);
 const s=await readState(query);assert.equal(s.value.active.rows[0].id,productId);assert.equal(s.value.active.rows[1].state,'pending');
 assert.equal(s.value.history[0].outcomes.created,1);
});
test('presets whitelist configuration and reject credential-bearing settings',async()=>{
 const {query}=mock();
 await savePreset(query,'Default',{...settings,secret:'cs_'+'b'.repeat(40),permission:true,rights:true});
 const s=await readState(query);assert.equal(s.value.presets[0].settings.secret,undefined);assert.equal(s.value.presets[0].settings.permission,undefined);
 assert.throws(()=>safeSettings({...settings,source:source+'/?key=cs_'+'a'.repeat(40)}));
 const stale=await readState(query);await savePreset(query,'Another',settings);await assert.rejects(writeState(query,stale,stale.value),/checkpoint/);
});
test('recent in-flight batches are locked; stale uncertain writes are never replayed',async()=>{
 const {query}=mock(),s=await beginSession(query,plan,settings);
 await s.claim([{kind:'product',handle:'a'}]);
 await assert.rejects(beginSession(query,plan,settings,{resume:true}),/Another session/);
 const later=Date.now()+16*60*1000,restored=await beginSession(query,plan,settings,{resume:true,now:later});
 assert.equal(restored.prior[0].status,'review');assert.equal(restored.prior[0].handle,'a');
 await restored.claim([{kind:'product',handle:'b'}]);await restored.finish([{kind:'product',handle:'b',status:'skipped'}]);
 assert.equal(unfinished(restored.state.active),false);
 await assert.rejects(beginSession(query,plan,settings),/previous uncertain/);
 await resolveBlocked(query,source,'product','1');
 assert.ok(await beginSession(query,plan,settings));
});
test('pre-write errors retry, post-mutation uncertainty is terminal and checkpointed',async()=>{
 const {query:stateQuery}=mock(),s=await beginSession(stateQuery,plan,settings);
 let lookup=0,writes=0;
 const query=async(q,v)=>{
  if(q.startsWith('query Destination'))return {shop:{myshopifyDomain:domain,currencyCode:'BDT'}};
  if(q.startsWith('query ExistingProduct')){if(v.handle==='a'&&lookup++===0)throw Error('Lookup unavailable');return {productByIdentifier:null};}
  if(q.startsWith('mutation CreateDraft')){writes++;if(v.input.handle==='b')throw Error('Network loss after dispatch');assert.equal(v.input.metafields[0].key,'storeclone_source_identity');return {productSet:{product:{id:productId,handle:'a',updatedAt:updated},userErrors:[]}};}
  throw Error('Unexpected query');
 };
 const run=async session=>importCatalog(plan,()=>{},query,{persistent:true,prior:session.prior,claim:b=>session.claim(b),checkpoint:(_,b)=>session.finish(b)});
 const first=await run(s);assert.deepEqual(first.map(r=>r.status),['retryable','review']);
 const resumed=await beginSession(stateQuery,plan,settings,{resume:true});const second=await run(resumed);
 assert.deepEqual(second.map(r=>r.status),['review','created']);assert.equal(writes,2);assert.equal(unfinished(resumed.state.active),false);
});
test('saved selections protect source identity and collection membership across recovery',async()=>{
 const c={handle:'set',title:'Set',sourceId:'3',handles:['a','b'],input:{handle:'set',title:'Set'}},initial={...plan,collections:[c]};
 const rows=await journalRows(initial);const journal={destination:domain,currency:'BDT',origin:source,settings,rows};
 const changed=await recoveryPlan({...initial,collections:[{...c,handles:['a']}]},journal);
 assert.equal(changed.collections[0].needsReview,true);assert.equal(changed.collections[0].input,undefined);
 const missing=await recoveryPlan({...initial,products:[{...plan.products[0],sourceId:'100'},plan.products[1]]},journal);
 assert.equal(missing.products[0].needsReview,true);
});
test('a collection held before mutation can be retried with a fresh preview',async()=>{
 const {query}=mock();
 const collection={handle:'set',sourceId:'woo:category:1',handles:['a'],input:{handle:'set'}};
 const selected={...plan,collections:[collection],products:[]};
 const run=await beginSession(query,selected,settings);
 await run.claim([{kind:'collection',handle:'set'}]);
 await run.finish([{kind:'collection',handle:'set',status:'review',noWrite:true}]);
 assert.equal(run.state.active.rows[0].state,'review');
 assert.equal(run.state.blocked.length,0);
 assert.ok(await beginSession(query,selected,settings));
});
test('collections-only batch includes only complete destination membership',()=>{
 const c={handle:'set',title:'Set',sourceId:'3',handles:['a','b'],input:{handle:'set',title:'Set'}};
 const p={...plan,products:[{...plan.products[0],input:undefined,existingId:productId},plan.products[1]],collections:[c]};
 assert.equal(collectionsOnly(p).collections.length,0);
 const next=collectionsOnly({...p,products:[p.products[0],{...p.products[1],input:undefined,existingId:'gid://shopify/Product/2'}]});
 assert.equal(next.products.length,0);assert.equal(next.collections.length,1);assert.equal(next.dependencies.length,2);
});
test('transform preview never alters original plan and applies only explicitly selected mapping suggestions',()=>{
 assert.deepEqual(mappingSuggestions(plan).map(r=>r.target),['Brand','Skin']);
 const transformed=transformPlan(plan,{markup:10,suggestions:true});
 assert.equal(transformed.products[0].input.vendor,'Brand');assert.equal(transformed.products[0].input.variants[0].price,'11.00');assert.equal(transformed.products[0].input.variants[0].compareAtPrice,'13.20');assert.equal(plan.products[0].input.variants[0].price,'10');
 assert.equal(matches(plan.products[0],'sku-a'),true);
});
test('50k synthetic catalog selection stays bounded; oversized journals fail before writes',async()=>{
 const big={...plan,products:Array.from({length:50000},(_,i)=>row('product-'+i,i))};
 const excluded=nextBatch(big,250);assert.equal(excluded.size,49750);
 await assert.rejects(journalRows(big),/at most 500/);
 const {query}=mock();const small={...big,products:big.products.slice(0,250)};
 const s=await beginSession(query,small,settings);assert.equal(s.state.active.rows.length,250);
});
test('shared image URLs stage once, only reuse READY media IDs and keep alt-distinct files separate',async()=>{
 const f={originalSource:'https://source.example.com/image.png',alt:'Image',contentType:'IMAGE'};
 const p={...plan,products:plan.products.map(r=>({...r,input:{...r.input,files:[f],variants:[{file:f}]}}))};
 let count=0;const reuse=sharedImages(p,async(q,v)=>{count++;assert.match(q,/fileCreate/);assert.equal(v.files[0].originalSource,f.originalSource);return {fileCreate:{files:[{id:'gid://shopify/MediaImage/8',fileStatus:'READY',alt:f.alt}],userErrors:[]}}});
 const [a,b]=await Promise.all(p.products.map(r=>reuse(r.input)));
 assert.equal(count,1);assert.deepEqual(a.files,[{id:'gid://shopify/MediaImage/8'}]);assert.deepEqual(b.variants[0].file,a.files[0]);
});
test('a single variant image uses one prepared Shopify file in both the gallery and variant',async()=>{
 const file={originalSource:'https://source.example.com/variant.png',alt:'Rose',contentType:'IMAGE'},id='gid://shopify/MediaImage/11';
 const input={files:[file],variants:[{file}]};let uploads=0;
 const reuse=sharedImages({products:[{input}]},async()=>{
  uploads++;return {fileCreate:{files:[{id,alt:file.alt,fileStatus:'READY'}],userErrors:[]}};
 });
 assert.deepEqual(await reuse(input),{files:[{id}],variants:[{file:{id}}]});
 assert.equal(uploads,1);
});
test('rollback only archives unchanged owned draft; refuses edited draft',async()=>{
 const {query:stateQuery}=mock(),p={...plan,products:[plan.products[0]]},s=await beginSession(stateQuery,p,settings);
 await s.claim([{kind:'product',handle:'a'}]);await s.finish([{kind:'product',handle:'a',status:'created',id:productId,updatedAt:updated}]);
 let changed=true,mutations=0,productReads=0;
 const query=async(q,v)=>{
  if(q.startsWith('query StoreCloneArchiveCheck')){
   productReads++;
   return {product:{id:productId,handle:'a',status:'DRAFT',updatedAt:changed?'2026-11-30T00:00:00Z':updated,metafield:{value:JSON.stringify([source,'1'])}}};
  }
  if(q.startsWith('mutation StoreCloneArchive')){
   mutations++;
   return {productUpdate:{product:{id:productId,status:'ARCHIVED'},userErrors:[]}};
  }
  return stateQuery(q,v);
 };
 const expected={runId:s.state.active.id,id:productId,updatedAt:updated};
 await assert.rejects(archiveDraft(query,'a',{...expected,runId:'different-batch'}),/unchanged drafts/);
 await assert.rejects(archiveDraft(query,'a',{...expected,id:'gid://shopify/Product/2'}),/unchanged drafts/);
 assert.equal(productReads,0);
 await assert.rejects(archiveDraft(query,'a'),/changed/);assert.equal(mutations,0);changed=false;
 const result=await archiveDraft(query,'a',expected);assert.equal(mutations,1);assert.equal(result.value.active.rows[0].state,'archived');
 await assert.rejects(archiveDraft(query,'a',expected),/unchanged drafts/);
 assert.equal(mutations,1);
});
test('destination provenance is indexed independently of a renamed handle',async()=>{
 const dest=await readDestination(async(q)=>q.startsWith('query Destination')?{shop:{myshopifyDomain:domain,currencyCode:'BDT'}}:q.startsWith('query ProductHandles')?{products:{nodes:[{id:productId,handle:'renamed',vendor:'Brand',metafield:{value:JSON.stringify([source,'1'],null,2)}}],pageInfo:{hasNextPage:false}}}:{collections:{nodes:[],pageInfo:{hasNextPage:false}}});
 assert.deepEqual(dest.productMappings.get(JSON.stringify([source,'1'])),{id:productId,handle:'renamed'});
});
