import test from 'node:test';
import assert from 'node:assert/strict';
import {fullStoreConfig,previewFullStore,executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {auditProduct,auditCollection} from '../shopify-hosted/extensions/app-home/src/catalog-audit.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={name:'Target',myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const c={id:1,email:'person@example.com',first_name:'Test',last_name:'Customer',billing:{address_1:'Example',country:'BD',city:'Dhaka'},shipping:{}};
function source({count=1}={}){
 return async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.ok(!url.includes(conn.secret));
  if(url.includes('woocommerce_currency'))return {ok:true,status:200,json:async()=>({value:'BDT'}),headers:{get:()=>null}};
  const u=new URL(url),per=Number(u.searchParams.get('per_page'));
  if(u.pathname.endsWith('/customers'))return {ok:true,status:200,json:async()=>[c],headers:{get:k=>k==='x-wp-total'?String(count):String(Math.ceil(count/per))}};
  throw Error('Unexpected source request');
 };
}
function target(){
 let journal=null,digest=null,writes=0,run=null,runDigest=null;
 const query=async(q,v)=>{
  if(q.startsWith('query Destination')||q.startsWith('query FullStoreIdentity'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
  if(q.startsWith('query StoreCloneState'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:null}};
  if(q.startsWith('query FullRunLedger'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:run?{value:JSON.stringify(run),compareDigest:runDigest}:null}};
  if(q.startsWith('mutation FullRunSave')){const f=v.fields[0];assert.equal(f.compareDigest,runDigest);run=JSON.parse(f.value);runDigest=String((Number(runDigest)||0)+1);return {metafieldsSet:{metafields:[{compareDigest:runDigest}],userErrors:[]}};}
  if(q.startsWith('query HistoryLock'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:journal?{value:JSON.stringify(journal),compareDigest:digest}:null}};
  if(q.startsWith('mutation HistoryCheckpoint')){assert.equal(v.fields[0].compareDigest,digest);journal=JSON.parse(v.fields[0].value);digest=String((Number(digest)||0)+1);assert.ok(!JSON.stringify(journal).includes(c.email));return {metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}};}
  if(q.startsWith('query HistoryCustomer'))return {customers:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('mutation HistoryCustomerCreate')){writes++;return {customerCreate:{customer:{id:'gid://shopify/Customer/1'},userErrors:[]}}}
  throw Error('Unexpected query '+q);
 };
 return {query,get writes(){return writes}};
}
test('full-store workflow orders selected modules and validates configuration',()=>{
 assert.deepEqual(fullStoreConfig({selected:['orders','customers','products'],fx:1}).selected,['products','customers','orders']);
 assert.throws(()=>fullStoreConfig({selected:['posts']}),/blog/);
 assert.throws(()=>fullStoreConfig({selected:[],fx:1}),/module/);
});
test('unified count preview and confirmed native migration retain no customer payload in report',async()=>{
 const m=target(),fetcher=source(),p=await previewFullStore(conn,{selected:['customers']},{query:m.query,fetcher,authorized:true});
 assert.equal(p.counts[0].total,1);assert.equal(m.writes,0);assert.ok(!JSON.stringify(p).includes(c.email));
 await assert.rejects(executeFullStore(p,conn,{query:m.query,fetcher}),/Confirm/);
 const checkpoints=[],result=await executeFullStore(p,conn,{confirmed:true,query:m.query,fetcher,checkpoint:r=>checkpoints.push(r)});
 assert.equal(result.state,'complete');assert.equal(result.modules[0].created,1);assert.equal(m.writes,1);
 assert.ok(!JSON.stringify(checkpoints).includes(c.email));assert.ok(!JSON.stringify(checkpoints).includes(conn.secret));
});
test('unified migration stops before writes if source count changes after preview',async()=>{
 const m=target(),p=await previewFullStore(conn,{selected:['customers']},{query:m.query,fetcher:source(),authorized:true});
 const result=await executeFullStore(p,conn,{confirmed:true,query:m.query,fetcher:source({count:2})});
 assert.equal(result.state,'interrupted');assert.equal(m.writes,0);
});
test('unified preview blocks inaccessible historical orders',async()=>{
 const m=target(),p=await previewFullStore(conn,{selected:['orders']},{query:m.query,fetcher:source(),authorized:true});
 assert.equal(p.counts[0].blocked,true);await assert.rejects(executeFullStore(p,conn,{confirmed:true,query:m.query}),/unblocked/);
});
test('catalog verification distinguishes identity-only from actual price and media verification',async()=>{
 const id='gid://shopify/Product/1',row={input:{title:'Item',status:'DRAFT',tags:['a'],variants:[{price:'10.00',optionValues:[{optionName:'Title',name:'Default Title'}],inventoryItem:{sku:'S1',tracked:false}}],files:[{originalSource:'https://source.example.com/image.jpg'}]}};
 const query=async(q)=>q.startsWith('query FullProductAudit')?{product:{id,title:'Item',status:'DRAFT',tags:['a'],variants:{nodes:[{price:'9.00',sku:'S1',selectedOptions:[{name:'Title',value:'Default Title'}],inventoryItem:{tracked:false}}],pageInfo:{hasNextPage:false}}}}:{product:{media:{nodes:[{status:'PROCESSING',mediaContentType:'IMAGE'}],pageInfo:{hasNextPage:false}}}};
 assert.deepEqual(await auditProduct({},id,query),{identityOnly:true});
 assert.deepEqual((await auditProduct(row,id,query)).issues,['variant price differs','product media not all ready']);
 const result=await auditCollection({input:{title:'Collection',descriptionHtml:''}},'gid://shopify/Collection/1',[id],async()=>({collection:{id:'gid://shopify/Collection/1',title:'Collection',descriptionHtml:'',products:{nodes:[],pageInfo:{hasNextPage:false}}}}));
 assert.deepEqual(result.issues,['collection membership differs']);
});
