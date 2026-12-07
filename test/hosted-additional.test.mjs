import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {scanAdditional,executeAdditional,executeAdditionalSeries,additionalCsv,clearHistoryLock,customerAudit,orderProductMappings,readCustomerResumeOwner} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {normalizeCustomer,normalizeOrder,reviewExport,refundExport,exportCsv} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {addressKey} from '../shopify-hosted/extensions/app-home/src/mapped-updates.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';
import {shopifyOrderIndexFixture} from './helpers/shopify-order-index-fixture.mjs';
import {customerSourceTag,fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {commitCustomerProof,newCustomerProof,verifyCommittedCustomerProof} from '../shopify-hosted/extensions/app-home/src/customer-resume-proof.js';

const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const customer={id:1,email:'test@example.com',first_name:'Demo',last_name:'Person',billing:{address_1:'123 Demo',country:'BD',city:'Dhaka'},shipping:{}};
const order={id:5,number:'1005',currency:'BDT',status:'completed',customer_id:1,date_created_gmt:'2020-01-01T12:00:00',date_paid_gmt:'2020-01-01T12:10:00',date_completed_gmt:'2020-01-02T12:10:00',billing:{email:customer.email},total:'105.00',total_tax:'5.00',discount_total:'0.00',shipping_total:'0.00',line_items:[{name:'Product',quantity:1,total:'100.00',subtotal:'100.00',total_tax:'5.00',product_id:1,variation_id:0,sku:'S1'}],shipping_lines:[],fee_lines:[],refunds:[]};
test('redirects require a verified target and a complete unique path read',async()=>{
 const id='gid://shopify/Product/12',key=JSON.stringify([conn.url,'woo:3']);
 const target={id,handle:'serum',status:'ACTIVE',metafield:{value:key}};
 const redirect={id:'gid://shopify/UrlRedirect/1',path:'/product/serum',target:'/products/serum'};
 const row={id:3,permalink:conn.url+redirect.path},fetcher=source([row]);
 let published=false,redirects=[],moreRedirects=false,lock=null,revision=0,writes=0;
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_products','write_online_store_navigation'].map(handle=>({handle}))}};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[target],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query ReadAppField'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:lock}};
  if(q.startsWith('mutation WriteAppField')){
   assert.equal(v.fields[0].compareDigest,lock?.compareDigest??null);
   lock={value:v.fields[0].value,compareDigest:String(++revision)};
   return {metafieldsSet:{metafields:[{compareDigest:lock.compareDigest}],userErrors:[]}};
  }
  if(q.startsWith('query HistoryRedirectProduct')){
   if(!q.includes('products('))return {product:target};
   assert.equal(v.q,'id:12 published_status:published');
   return {products:{nodes:published?[target]:[],pageInfo:{hasNextPage:false}}};
  }
  if(q.startsWith('query HistoryRedirect'))return {urlRedirects:{nodes:redirects,pageInfo:{hasNextPage:moreRedirects}}};
  if(q.startsWith('mutation HistoryRedirectCreate')){
   assert.deepEqual(v.input,{path:redirect.path,target:redirect.target});
   writes++;
   redirects=[redirect];
   return {urlRedirectCreate:{urlRedirect:redirect,userErrors:[]}};
  }
  throw Error('Unexpected query: '+q);
 };
 const preview=()=>scanAdditional(conn,{entity:'redirects',authorized:true,crossCheck:true,mappedProducts:new Map([[key,target]])},query,fetcher);
 const apply=plan=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
 const exactFetch=async(url,opts)=>{
  assert.equal(new URL(url).searchParams.get('include'),'3');
  assert.equal(opts.cache,'no-store');
  assert.equal(opts.credentials,'omit');
  assert.equal(opts.redirect,'error');
  return Response.json([row],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
 };
 const previewExact=()=>scanAdditional(conn,{entity:'redirects',authorized:true,crossCheck:true,options:{exactProductIds:[3]}},query,exactFetch);
 const applyExact=plan=>executeAdditional(plan,{query,fetcher:exactFetch,sourceConnection:conn,confirmed:true});
 const unavailable=await preview();
 assert.match(unavailable.records[0].issue,/Publish reviewed mapped products/);
 assert.equal((await apply(unavailable))[0].status,'review');
 assert.equal(writes,0);
 published=true;
 const exact=await previewExact();
 assert.equal(exact.records[0].label,'WooCommerce product 3');
 assert.deepEqual(exact.records[0].payload.input,{path:redirect.path,target:redirect.target});
 const stale=await preview();
 row.permalink=conn.url+'/product/renamed';
 await assert.rejects(applyExact(exact),/source/i);
 await assert.rejects(apply(stale),/source/i);
 row.permalink=conn.url+redirect.path;
 published=false;
 assert.equal((await apply(stale))[0].status,'review');
 published=true;
 target.metafield={value:JSON.stringify([conn.url,'woo:4'])};
 assert.match((await preview()).records[0].issue,/No verified app-owned mapping/);
 assert.deepEqual((await apply(stale)).map(({status,reason})=>[status,reason]),[['review','No verified app-owned mapping.']]);
 assert.equal(writes,0);
 target.metafield={value:key};
 const conflicting={...redirect,id:'gid://shopify/UrlRedirect/2',target:'/products/other'};
 redirects=[conflicting];
 assert.match((await preview()).records[0].issue,/Existing redirect conflict/);
 assert.deepEqual((await apply(stale)).map(({status,reason})=>[status,reason]),[['review','Existing redirect conflict.']]);
 redirects=[redirect,conflicting];
 assert.match((await preview()).records[0].issue,/Existing redirect conflict/);
 redirects=[redirect];
 moreRedirects=true;
 assert.match((await preview()).records[0].issue,/Existing redirect conflict/);
 moreRedirects=false;
 redirects=[];
 assert.equal((await apply(await preview()))[0].status,'created');
 const exactReplay=await previewExact();
 assert.equal(exactReplay.records[0].skip,true);
 assert.equal((await applyExact(exactReplay))[0].status,'skipped');
 assert.equal((await apply(await preview()))[0].status,'skipped');
 redirects=[];
 assert.deepEqual((await apply(await preview())).map(({status,reason})=>[status,reason]),[['review','Existing redirect conflict.']]);
 assert.equal(writes,1);
});
function source(rows){
 return async(url,opts)=>{
  assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');assert.ok(!url.includes(conn.secret));
  return {ok:true,status:200,json:async()=>rows,headers:{get:k=>k==='x-wp-total'?String(rows.length):'1'}};
 };
}
function mock({failWrite=false,allow=true}={}){
 let stored=null,revision=0,writes=0,variables;
 const bag=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
 const orderRecord=()=>({id:'gid://shopify/Order/1',tags:variables.order.tags,email:variables.order.email,customAttributes:variables.order.customAttributes,updatedAt:'2026-11-29T12:00:00Z',processedAt:variables.order.processedAt,closedAt:variables.order.closedAt,cancelledAt:null,currencyCode:variables.order.currency,presentmentCurrencyCode:variables.order.presentmentCurrency,totalPriceSet:bag('105.00'),totalTaxSet:bag('5.00'),currentTotalPriceSet:bag('105.00'),currentTotalTaxSet:bag('5.00'),totalReceivedSet:bag('105.00'),totalRefundedSet:bag('0.00'),netPaymentSet:bag('105.00'),displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',transactions:variables.order.transactions,transactionsCount:{count:variables.order.transactions.length,precision:'EXACT'},customer:null,lineItems:{nodes:[{quantity:1,requiresShipping:true,variant:{id:'gid://shopify/ProductVariant/1'}}],pageInfo:{hasNextPage:false}}});
 const query=async(q,v)=>{
  const index=shopifyOrderIndexFixture(q,v,shop,variables?.order?[orderRecord()]:[]);
  if(index)return index;
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:allow?['write_customers','write_orders','read_all_orders','write_discounts'].map(handle=>({handle})):[]}};
  if((q.startsWith('query ReadAppField')&&v.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:stored?{value:JSON.stringify(stored),compareDigest:'r'+revision}:null}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='history_pending_v1')){
   const f=v.fields[0];assert.equal(f.compareDigest,stored?'r'+revision:null);
   assert.ok(!f.value.includes(customer.email));assert.ok(!f.value.includes('123 Demo'));assert.ok(!f.value.includes(conn.secret));
   stored=JSON.parse(f.value);revision++;
   return {metafieldsSet:{metafields:[{compareDigest:'r'+revision}],userErrors:[]}};
  }
  if(q.startsWith('query HistoryCustomer')){
   const input=variables?.input,matched=input&&[input.email,...(input.tags||[])].some(value=>value&&v.q.includes(JSON.stringify(value)));
   return {customers:{nodes:matched?[shopifyCustomerFixture('gid://shopify/Customer/1',input)]:[],pageInfo:{hasNextPage:false}}};
  }
  if(q.startsWith('query MergeCustomer'))return {customer:shopifyCustomerFixture(v.id,variables.input)};
  if(q.startsWith('mutation HistoryCustomerCreate')){writes++;variables=v;if(failWrite)throw Error('network disconnected');return {customerCreate:{customer:{id:'gid://shopify/Customer/1'},userErrors:[]}}}
  if(q.startsWith('query OrderDuplicateIdentity')||q.startsWith('query CutoverOrderAudit'))return {orders:{nodes:variables?.order?[orderRecord()]:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query OrderDuplicateLegacy'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CutoverMatchedOrder'))return {order:orderRecord()};
  if(q.startsWith('query ImportedOrderMoney'))return {order:orderRecord()};
  if(q.startsWith('query OrderLineAudit')){const order=orderRecord();return {order:{...order,discountCodes:[],lineItems:{...order.lineItems,nodes:order.lineItems.nodes.map((line,i)=>({...line,currentQuantity:line.quantity,sku:'S1',customAttributes:variables.order.lineItems[i].properties.map(({name,value})=>({key:name,value})),originalTotalSet:bag('100.00'),discountAllocations:[],taxLines:[{priceSet:bag('5.00')}]}))},shippingLines:{nodes:[],pageInfo:{hasNextPage:false}}}};}
  if(q.startsWith('query HistoryVariants'))return {product:{id:v.id,hasOnlyDefaultVariant:true,metafield:{value:JSON.stringify([conn.url,'woo:1'])},variants:{nodes:[{id:'gid://shopify/ProductVariant/1',sku:'S1',inventoryItem:{requiresShipping:true}}],pageInfo:{hasNextPage:false}}}};
  if(q.startsWith('mutation HistoryOrderCreate')){
   writes++;variables=v;
   return {orderCreate:{order:{id:'gid://shopify/Order/1',totalPriceSet:{shopMoney:{amount:'105.00',currencyCode:'BDT'}},totalTaxSet:{shopMoney:{amount:'5.00',currencyCode:'BDT'}},displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED'},userErrors:[]}};
  }
  throw Error('Unexpected query: '+q);
 };
 return {query,get writes(){return writes},get variables(){return variables},get stored(){return stored}};
}
test('customer scan is read-only, requires authorization and verifies destination scope',async()=>{
 const m=mock();
 await assert.rejects(scanAdditional(conn,{entity:'customers'},m.query,source([customer])),/authorization/);
 await assert.rejects(scanAdditional(conn,{entity:'customers',authorized:true},mock({allow:false}).query,source([customer])),/permissions/);
 const plan=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,source([customer]));
 assert.equal(plan.total,1);assert.equal(plan.records[0].payload.addresses[0].city,'Dhaka');assert.equal(m.writes,0);
 assert.ok(!JSON.stringify(plan).includes(conn.secret));await assert.rejects(executeAdditional(plan,{query:m.query}),/confirmation/);
 assert.deepEqual(await executeAdditional(plan,{query:m.query,confirmed:true}),[{position:1,status:'created',id:'gid://shopify/Customer/1'}]);
 assert.equal(m.variables.input.addresses[0].address1,'123 Demo');
 assert.deepEqual(await executeAdditional(plan,{query:m.query,confirmed:true}),[{position:1,status:'skipped'}]);assert.equal(m.writes,1);
});
test('uncertain write stops and cannot be replayed or prematurely unlocked',async()=>{
 const m=mock({failWrite:true}),plan=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,source([customer]));
 assert.deepEqual(await executeAdditional(plan,{query:m.query,confirmed:true}),[{position:1,status:'review'}]);
 assert.ok(m.stored.pending);assert.equal(m.writes,1);
 await assert.rejects(executeAdditional(plan,{query:m.query,confirmed:true}),/reconciliation/);
 await assert.rejects(clearHistoryLock(m.query,true),/15 minutes/);
});
test('targeted customer confirmation requires the exact previewed source page',async()=>{
 const m=mock(),scope={entity:'customers',authorized:true,crossCheck:true};
 const plan=await scanAdditional(conn,scope,m.query,source([customer]));
 const confirm=fetcher=>executeAdditional(plan,{sourceConnection:conn,query:m.query,confirmed:true,fetcher});
 await assert.rejects(confirm(source([{...customer,first_name:'Changed'}])),/source.*changed/i);
 await assert.rejects(executeAdditional(plan,{query:m.query,confirmed:true}),/source.*changed/i);
 assert.equal(m.stored,null);assert.equal(m.writes,0);
 assert.equal((await confirm(source([customer])))[0].status,'created');
 assert.equal((await confirm(source([customer])))[0].status,'skipped');
 assert.equal(m.writes,1);
});
test('customer preview labels source IDs and confirmation writes only the selected customer',async()=>{
 const m=mock();
 const other={...customer,id:72,email:'selected-private@example.com'};
 const fetcher=source([customer,other]);
 const plan=await scanAdditional(conn,{entity:'customers',authorized:true,crossCheck:true},m.query,fetcher);
 assert.deepEqual(plan.records.map(({position,label})=>({position,label})),[
  {position:1,label:'WooCommerce customer 1'},
  {position:2,label:'WooCommerce customer 72'},
 ]);
 assert.equal(m.writes,0);
 const selected={...plan,records:[plan.records[1]]};
 const result=await executeAdditional(selected,{sourceConnection:conn,query:m.query,fetcher,confirmed:true});
 assert.deepEqual(result,[{position:2,status:'created',id:'gid://shopify/Customer/1'}]);
 assert.equal(m.variables.input.email,other.email);
 assert.equal(m.writes,1);
});
test('targeted customer audit checks each field and exports only hashed IDs and statuses',async()=>{
 const row={...customer,billing:{...customer.billing,phone:'01712345678'},shipping:{...customer.billing,address_1:'45 Demo'}};
 const tag=await customerSourceTag(conn.url,row.id),id='gid://shopify/Customer/1';
 const expected=normalizeCustomer(row,tag);
 const good=shopifyCustomerFixture(id,{...expected.input,addresses:expected.addresses});
 const different={
  ...good,firstName:'Changed',lastName:null,defaultEmailAddress:{emailAddress:'other@example.com'},defaultPhoneNumber:null,
  addressesV2:{nodes:[],pageInfo:{hasNextPage:false}}
 };
 const blank=['','','','','','',''];
 const results=[
  [good,good,'matched','matched',['matched','matched','matched','matched','matched','matched','matched']],
  [different,different,'review','matched',['review','missing','review','missing','missing','missing','missing']],
  [{...good,tags:[]},{...good,tags:[]},'review','missing',['matched','matched','matched','matched','matched','matched','matched']],
  [{...good,tags:[]},{...different,tags:[]},'review','',blank],
  [good,{...good,addressesV2:{...good.addressesV2,nodes:good.addressesV2.nodes.slice(0,1)}},'review','matched',
   ['matched','matched','matched','matched','review','matched','review']],
  [good,{...good,addressesV2:{...good.addressesV2,pageInfo:{hasNextPage:true}}},'review','matched',
   ['matched','matched','matched','matched','review','review','review']],
  [{...good,tags:['scwoo-'+'d'.repeat(48)]},null,'review','',blank],
  [null,null,'missing','',blank]
 ];
 const hash=await fingerprint([conn.url,'customers',row.id]);
 for(const [candidate,profile,match,link,fields] of results){
  const query=async(q,v)=>{
   if(q.startsWith('query HistoryCustomer')){
    assert.ok(v.q.includes(tag));
    return {customers:{nodes:candidate?[candidate]:[],pageInfo:{hasNextPage:false}}};
   }
   assert.ok(q.startsWith('query MergeCustomer')&&profile);
   assert.equal(v.id,id);
   return {customer:profile};
  };
  const output=await customerAudit(row,hash,tag,query);
  assert.deepEqual(output,{
   source_customer_hash:hash,match,source_link_match:link,
   first_name_match:fields[0],last_name_match:fields[1],email_match:fields[2],phone_match:fields[3],addresses_match:fields[4],
   billing_address_match:fields[5],shipping_address_match:fields[6],billing_district_metadata_match:'',shipping_district_metadata_match:''
  });
  assert.match(hash,new RegExp('^'+tag.slice(6)+'[a-f0-9]{16}$'));
  const csv=exportCsv([output]);
  assert.match(csv,/^source_customer_hash,match,source_link_match,first_name_match,last_name_match,email_match,phone_match,addresses_match,billing_address_match,shipping_address_match/);
  assert.doesNotMatch(JSON.stringify(output)+csv,/example\.com.+@|test@example|other@example|Demo|123 Demo|1712345678|gid:\/\/shopify\/Customer/);
  await assert.rejects(executeAdditional({entity:'customers_audit',shop},{confirmed:true,query}),/confirmation/);
 }
});
test('WordPress media import reuses only an exact ready image original',async()=>{
 const m=mock(),filename='storeclone-asset.png',id='gid://shopify/MediaImage/1';
 const payload={filename,originalSource:conn.url+'/asset.png',contentType:'IMAGE',alt:'Asset',duplicateResolutionMode:'RAISE_ERROR'};
 const plan={entity:'media',shop,records:[{position:1,token:'a'.repeat(64),payload}]};
 const original='https://cdn.shopify.com/original/'+filename+'?signed=source';
 const image={id,fileStatus:'READY',image:{url:'https://cdn.shopify.com/files/'+filename},alt:payload.alt,imageOriginalSource:{url:original,fileSize:3}};
 let nodes=[{...image,fileStatus:'PROCESSING'}],uploads=0,sourceBytes='old';
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_files'},{handle:'read_files'}]}};
  if(q.startsWith('query WooMediaLookup')){
   assert.ok(['filename:"'+filename+'"','filename:"asset.png"'].includes(v.q));
   return {files:{nodes,pageInfo:{hasNextPage:false}}};
  }
  if(q.startsWith('mutation StoreCloneSharedImage')||q.startsWith('mutation StoreCloneStageVideo')){uploads++;assert.fail('The plan lacks an approved source digest');}
  return m.query(q,v);
 };
 const run=()=>executeAdditional(plan,{query,confirmed:true,fetcher:async url=>new Response(url===original?'old':sourceBytes)});
 assert.equal((await run())[0].status,'review');assert.equal(uploads,0);
 nodes=[];assert.equal((await run())[0].status,'review');
 nodes=[image,{...image,id:'gid://shopify/MediaImage/2'}];assert.equal((await run())[0].status,'review');
 nodes=[image];
 assert.equal((await run())[0].status,'review');
 payload.imageHash=createHash('sha256').update('old').digest('hex');
 assert.equal((await run())[0].status,'skipped');
 sourceBytes='new';assert.equal((await run())[0].status,'review');
 sourceBytes='old';
 nodes=[{...image,alt:'Changed'}];assert.equal((await run())[0].status,'review');
 nodes=[{...image,image:{url:'https://cdn.shopify.com/files/other.png'}}];assert.equal((await run())[0].status,'review');
 nodes=[];assert.equal((await run())[0].status,'review');
 assert.equal(uploads,0);assert.equal(m.stored.pending,null);
});
test('WordPress videos preview without writes, stage once when confirmed and verify replay',async()=>{
 const m=mock(),id='gid://shopify/Video/1',mimeType='video/mp4',resourceUrl='https://storage.example.com/staged/clip.mp4';
 const originalSource=conn.url+'/clip.mp4',bytes=new Uint8Array([1,2,3]);
 const row={id:19,media_type:'file',mime_type:mimeType,source_url:originalSource,alt_text:'Clip'};
 let file,uploads=0,stages=0,creates=0,reads=0,sourceStatus=206,uploadAllowed=false;
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_files'},{handle:'read_files'}]}};
  if(q.startsWith('query WooMediaLookup'))return {files:{nodes:file?[file]:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('mutation StoreCloneStageVideo')){
   stages++;
   assert.deepEqual(v.input,[{filename,mimeType,fileSize:'3',resource:'VIDEO',httpMethod:'POST'}]);
   return {stagedUploadsCreate:{stagedTargets:[{url:'https://storage.example.com/upload',resourceUrl,parameters:[{name:'key',value:'staged/clip.mp4'}]}],userErrors:[]}};
  }
  if(q.startsWith('mutation StoreCloneSharedImage')){
   creates++;
   assert.deepEqual(v.files,[{originalSource:resourceUrl,alt:row.alt_text,contentType:'VIDEO',filename,duplicateResolutionMode:'RAISE_ERROR'}]);
   return {fileCreate:{files:[{id,fileStatus:'READY',status:'PROCESSING'}],userErrors:[]}};
  }
  if(q.startsWith('query StoreCloneSharedImageStatus')){
   reads++;assert.equal(v.id,id);
   file={id,filename,fileStatus:'READY',status:'READY',alt:row.alt_text,originalSource:{mimeType},sources:[{mimeType}]};
   return {node:file};
  }
  return m.query(q,v);
 };
 const plan=await scanAdditional(conn,{entity:'media',authorized:true,crossCheck:true},query,async (url,opts)=>{
  assert.equal(new URL(url).searchParams.has('media_type'),false);
  return source([row])(url,opts);
 });
 const {filename}=plan.records[0].payload;
 assert.equal(stages,0);assert.equal(creates,0);
 const fetcher=async(url,opts)=>{
  assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
  if(new URL(url).pathname.endsWith('/wp-json/wp/v2/media'))return source([row])(url,opts);
  if(url===originalSource)return new Response(bytes,{status:sourceStatus,headers:{'Content-Type':mimeType,'Content-Length':String(bytes.length)}});
  assert.equal(url,'https://storage.example.com/upload');assert.equal(opts.method,'POST');
  uploads++;assert.deepEqual([...opts.body.keys()],['key','file']);assert.equal(opts.body.get('file').name,filename);
  assert.deepEqual(new Uint8Array(await opts.body.get('file').arrayBuffer()),bytes);
  return new Response(null,{status:uploadAllowed?204:403});
 };
 const run=()=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
 assert.equal((await run())[0].status,'review');assert.equal(stages,0);
 sourceStatus=200;
 assert.deepEqual(await run(),[{position:1,status:'review',reason:'Video could not be read or staged.'}]);
 assert.equal(m.stored.pending,null);assert.equal(creates,0);
 uploadAllowed=true;assert.deepEqual(await run(),[{position:1,status:'created',id}]);
 assert.deepEqual(await run(),[{position:1,status:'skipped'}]);
 file={...file,sources:[]};
 assert.deepEqual(await run(),[{position:1,status:'review',reason:'Review media status or metadata.'}]);
 assert.deepEqual({stages,uploads,creates,reads},{stages:2,uploads:2,creates:1,reads:1});
});
test('a confirmed video rejection releases the claim and keeps an uncertain upload held',async()=>{
 const filename='storeclone-fixture.mp4',id='gid://shopify/Video/1';
 const payload={filename,originalSource:conn.url+'/clip.mp4',contentType:'VIDEO',mimeType:'video/mp4',alt:'Fixture'};
 const failed={id,filename,alt:payload.alt,fileStatus:'FAILED',status:'FAILED'};
 const plan={entity:'media',shop,records:[
  {position:1,token:'a'.repeat(64),payload},
  {position:2,token:'b'.repeat(64),issue:'Separate fixture requires review.'}
 ]};
 const fetcher=async(url,options)=>options.method==='POST'?new Response(null,{status:204}):
  new Response(new Uint8Array([1]),{headers:{'Content-Type':'video/mp4','Content-Length':'1'}});
 for(const mode of ['failed','wrong filename','lost response']){
  const m=mock();
  let file,creates=0;
  const query=async(operation,v)=>{
   if(operation.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_files'},{handle:'read_files'}]}};
   if(operation.startsWith('query WooMediaLookup'))return {files:{nodes:file?[file]:[],pageInfo:{hasNextPage:false}}};
   if(operation.startsWith('mutation StoreCloneStageVideo'))return {stagedUploadsCreate:{stagedTargets:[
    {url:'https://storage.example.com/upload',resourceUrl:'https://storage.example.com/clip.mp4',parameters:[]}
   ],userErrors:[]}};
   if(operation.startsWith('mutation StoreCloneSharedImage')){
    creates++;
    if(mode==='lost response')throw Error('Response lost');
    file=mode==='failed'?failed:{...failed,filename:'another-clip.mp4'};
    return {fileCreate:{files:[file],userErrors:[]}};
   }
   return m.query(operation,v);
  };
  const run=()=>executeAdditional(plan,{query,fetcher,confirmed:true,resumeKey:'d'.repeat(64)});
  if(mode==='failed'){
   assert.deepEqual(await run(),[{position:1,status:'review',reason:'Shopify rejected the video. Check Files.'},{position:2,status:'review'}]);
   assert.equal(m.stored.pending,null);
   assert.deepEqual(m.stored.recent,[]);
   assert.equal(m.stored.cursor.outcomes,'rr');
   assert.deepEqual(await executeAdditional(plan,{query,fetcher,confirmed:true}),[
    {position:1,status:'review',reason:'Review media status or metadata.'},{position:2,status:'review'}
   ]);
  }else{
   assert.deepEqual(await run(),[{position:1,status:'review'}]);
   assert.equal(m.stored.pending.token,plan.records[0].token);
   assert.equal(m.stored.cursor.outcomes,'');
   await assert.rejects(run(),/reconciliation/);
  }
  assert.equal(creates,1);
 }
});
test('customer preview holds phone matches even when WooCommerce has a different email',async()=>{
 const m=mock(),query=async(q,v)=>{
  if(!q.startsWith('query HistoryCustomer'))return m.query(q,v);
  assert.ok(v.q.includes('email:'));assert.ok(v.q.includes('phone:'));assert.ok(v.q.includes('tag:'));
  return {customers:{nodes:[{id:'gid://shopify/Customer/42',tags:[],defaultEmailAddress:{emailAddress:'older@example.com'},defaultPhoneNumber:{phoneNumber:'+8801712345678'}}],pageInfo:{hasNextPage:false}}};
 };
 const plan=await scanAdditional(conn,{entity:'customers',authorized:true,crossCheck:true},query,source([{...customer,billing:{...customer.billing,phone:'01712345678'}}]));
 assert.match(plan.records[0].issue,/identity conflict/);
 assert.equal(m.writes,0);
});

test('customer creation and merge hold source fields that Shopify cannot preserve',async()=>{
 const rows=[
  {...customer,billing:{...customer.billing,phone:'invalid phone'}},
  {...customer,id:2,email:'invalid email',billing:{...customer.billing,phone:'01712345678'}},
  {...customer,id:3,shipping:{address_1:'Street without a country'}},
  {...customer,id:4,shipping:{...customer.billing,phone:'invalid shipping phone'}},
 ];
 const fetcher=source(rows),m=mock();
 const query=(document,variables)=>{
  assert.doesNotMatch(document,/^mutation|^query HistoryCustomer/);
  return m.query(document,variables);
 };
 for(const entity of ['customers','customer_merge']){
  const plan=await scanAdditional(conn,{entity,authorized:true,crossCheck:true},query,fetcher);
  assert.ok(plan.records.every(row=>!row.payload&&row.issue==='Review customer field differences.'));
  const outcomes=await executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
  assert.deepEqual(outcomes,rows.map((_,i)=>({position:i+1,status:'review',reason:'Review customer field differences.'})));
 }
});

test('a Bangladesh district that Shopify drops holds customer creation and merge before any writes',async()=>{
 const m=mock(),id='gid://shopify/Customer/46';
 const fetcher=source([{...customer,billing:{...customer.billing,state:'BD-13'}}]);
 const create=await scanAdditional(conn,{entity:'customers',authorized:true,crossCheck:true},m.query,fetcher);
 assert.match(create.records[0].issue,/customer field differences/i);
 assert.equal(m.writes,0);
 const profile={id,firstName:customer.first_name,lastName:customer.last_name,tags:[],defaultEmailAddress:{emailAddress:customer.email},addressesV2:{nodes:[],pageInfo:{hasNextPage:false}}};
 const query=async(q,v)=>{
  assert.doesNotMatch(q,/^mutation/);
  if(q.startsWith('query HistoryCustomer'))return {customers:{nodes:[profile],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query MergeCustomer'))return {customer:profile};
  return m.query(q,v);
 };
 const merge=await scanAdditional(conn,{entity:'customer_merge',authorized:true,crossCheck:true},query,fetcher);
 assert.match(merge.records[0].issue,/customer field differences/i);
});
const districtCustomer={
 ...customer,billing:{...customer.billing,state:'BD-13',postcode:'1207'},
 shipping:{...customer.billing,address_1:'Private shipping fixture',state:'bd-01',postcode:'1200'}
};
const districtScope={entity:'customers',authorized:true,crossCheck:true,options:{preserveCustomerDistricts:true}};
function districtDestination(mutateProfile=()=>{}){
 const m=mock(),writes=[];
 const query=async(q,v)=>{
  if(q.startsWith('mutation ')&&!q.startsWith('mutation WriteAppField'))writes.push(q.match(/^mutation (\w+)/)?.[1]);
  if(!q.startsWith('query MergeCustomer'))return m.query(q,v);
  assert.match(q,/wooDistricts:metafield\(namespace:"\$app",key:"woo_address_districts"\)\{jsonValue\}/);
  const input=m.variables.input;
  const profile=shopifyCustomerFixture(v.id,input);
  const nodes=profile.addressesV2.nodes;
  nodes.forEach((row,index)=>{row.id=`gid://shopify/MailingAddress/${170+index}?model_name=CustomerAddress`});
  profile.defaultAddress={id:nodes[0].id};
  profile.wooDistricts={jsonValue:JSON.parse(input.metafields[0].value)};
  mutateProfile(profile);
  return {customer:profile};
 };
 return {m,query,writes};
}
test('opt-in Bangladesh districts use one create request, record review and never write on replay',async()=>{
 const {m,query,writes}=districtDestination();
 const fetcher=source([districtCustomer]);
 const scan=()=>scanAdditional(conn,districtScope,query,fetcher);
 const preview=await scan(),row=preview.records[0];
 assert.equal(row.issue,undefined);
 assert.deepEqual(writes,[]);
 const expectedTag=await customerSourceTag(conn.url,districtCustomer.id);
 const native=normalizeCustomer(districtCustomer,expectedTag).addresses.map(({provinceCode,...rest})=>rest);
 const value={version:1,addresses:[
  ['billing','BD-13',await fingerprint(addressKey(native[0]))],
  ['shipping','BD-01',await fingerprint(addressKey(native[1]))]
 ]};
 assert.deepEqual(row.payload.addresses,native);
 const execute=(plan,options={})=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,...options});
 await assert.rejects(execute(preview,{fetcher:source([{...districtCustomer,billing:{...districtCustomer.billing,state:'BD-12'}}])}),/source.*changed/i);
 assert.deepEqual(writes,[]);
 assert.equal(m.stored,null);
 const [created]=await execute(preview,{resumeKey:'f'.repeat(64)});
 assert.deepEqual(writes,['HistoryCustomerCreate']);
 assert.deepEqual(m.variables.input.addresses,native);
 assert.deepEqual(m.variables.input.metafields,[{namespace:'$app',key:'woo_address_districts',type:'json',value:JSON.stringify(value)}]);
 assert.doesNotMatch(m.variables.input.metafields[0].value,/123 Demo|Private shipping fixture|"1207"|test@example/);
 assert.equal(created.status,'review');
 assert.equal(created.id,'gid://shopify/Customer/1');
 assert.match(created.reason,/district/i);
 assert.match(created.reason,/native/i);
 assert.match(created.reason,/metadata|metafield/i);
 assert.equal(m.stored.pending,null);
 assert.equal(m.stored.cursor.outcomes,'r');
 assert.ok(m.stored.recent.includes(row.token));
 const [replayed]=await execute(preview);
 assert.deepEqual(replayed,{position:1,status:'review',reason:created.reason});
 const fresh=await scan();
 assert.equal(fresh.records[0].issue,created.reason);
 assert.deepEqual((await execute(fresh))[0],{position:1,status:'review',reason:created.reason});
 assert.ok(m.stored.recent.includes(row.token));
 assert.deepEqual(writes,['HistoryCustomerCreate']);
});
test('opt-in Bangladesh districts hold invalid codes and conflicts on the same native address',async()=>{
 for(const fixture of [
  {...districtCustomer,billing:{...districtCustomer.billing,state:'BD-65'}},
  {...districtCustomer,shipping:{...districtCustomer.billing,state:'BD-01'}}
 ]){
  const {m,query,writes}=districtDestination();
  const fetcher=source([fixture]);
  const preview=await scanAdditional(conn,districtScope,query,fetcher);
  assert.match(preview.records[0].issue,/customer field differences/i);
  const [result]=await executeAdditional(preview,{query,fetcher,sourceConnection:conn,confirmed:true});
  assert.equal(result.status,'review');
  assert.deepEqual(writes,[]);
  assert.equal(m.stored,null);
 }
});
test('opt-in Bangladesh districts hold a raw district whose address has no usable street',async()=>{
 for(const shipping of [{},districtCustomer.shipping]){
  const {m,query,writes}=districtDestination();
  const fixture={...districtCustomer,billing:{...districtCustomer.billing,address_1:' '},shipping};
  const fetcher=source([fixture]);
  const preview=await scanAdditional(conn,districtScope,query,fetcher);
  assert.match(preview.records[0].issue,/district|customer field differences/i);
  const [result]=await executeAdditional(preview,{query,fetcher,sourceConnection:conn,confirmed:true});
  assert.equal(result.status,'review');
  assert.deepEqual(writes,[]);
  assert.equal(m.stored,null);
 }
});
test('opt-in Bangladesh districts hold an existing profile that has native addresses and no district metadata',async()=>{
 const {m,query:otherQuery,writes}=districtDestination();
 const id='gid://shopify/Customer/46',tag=await customerSourceTag(conn.url,districtCustomer.id);
 const normalized=normalizeCustomer(districtCustomer,tag);
 const addresses=normalized.addresses.map(({provinceCode,...native})=>native);
 const profile=shopifyCustomerFixture(id,{...normalized.input,addresses});
 profile.addressesV2.nodes.forEach((row,index)=>{row.id='gid://shopify/MailingAddress/'+(200+index)});
 profile.wooDistricts=null;
 const query=(document,variables)=>{
  if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:[profile],pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query MergeCustomer'))return {customer:profile};
  return otherQuery(document,variables);
 };
 const fetcher=source([districtCustomer]);
 const preview=await scanAdditional(conn,districtScope,query,fetcher);
 assert.match(preview.records[0].issue,/customer field differences/i);
 const [result]=await executeAdditional(preview,{query,fetcher,sourceConnection:conn,confirmed:true});
 assert.equal(result.status,'review');
 assert.deepEqual(writes,[]);
 assert.equal(m.stored,null);
});
test('opt-in Bangladesh districts retain the pending claim when metadata or native binding cannot be verified',async()=>{
 for(const mutate of [
  profile=>{profile.wooDistricts=null},
  profile=>{profile.wooDistricts.jsonValue.addresses[1][2]='f'.repeat(64)},
  profile=>{profile.defaultAddress.id=profile.addressesV2.nodes[1].id}
 ]){
  const {m,query,writes}=districtDestination(mutate);
  const fetcher=source([districtCustomer]);
  const preview=await scanAdditional(conn,districtScope,query,fetcher);
  const execute=()=>executeAdditional(preview,{query,fetcher,sourceConnection:conn,confirmed:true});
  assert.deepEqual(await execute(),[{position:1,status:'review'}]);
  assert.equal(m.stored.pending.token,preview.records[0].token);
  assert.deepEqual(m.stored.recent,[]);
  await assert.rejects(execute(),/reconciliation/);
  assert.deepEqual(writes,['HistoryCustomerCreate']);
 }
});
test('customer merges hold a phone assigned elsewhere at preview and again at confirmation',async()=>{
 const m=mock(),id='gid://shopify/Customer/44',phone='+12025550161';
 const profile={id,updatedAt:'2026-11-29T12:00:00Z',firstName:customer.first_name,lastName:customer.last_name,tags:[],defaultEmailAddress:{emailAddress:customer.email},defaultPhoneNumber:null,addressesV2:{nodes:[],pageInfo:{hasNextPage:false}}};
 const other={id:'gid://shopify/Customer/45',tags:[],defaultEmailAddress:{emailAddress:'different@example.com'},defaultPhoneNumber:{phoneNumber:phone}};
 const fetcher=source([{...customer,billing:{country:'US',phone}}]);
 let otherOwnsPhone=true,customerMutations=0;
 const query=async(q,v)=>{
  if(q.startsWith('query HistoryCustomer'))return {customers:{nodes:otherOwnsPhone&&v.q.includes('phone:'+JSON.stringify(phone))?[profile,other]:[profile],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query MergeCustomer')){assert.equal(v.id,id);return {customer:profile};}
  if(q.startsWith('mutation MergeCustomer'))customerMutations++;
  return m.query(q,v);
 };
 const scan=()=>scanAdditional(conn,{entity:'customer_merge',authorized:true,crossCheck:true},query,fetcher);
 assert.match((await scan()).records[0].issue,/identity conflict/i);
 otherOwnsPhone=false;
 const plan=await scan();
 assert.equal(plan.records[0].issue,undefined);
 assert.equal(plan.records[0].payload.patch.phone,phone);
 otherOwnsPhone=true;
 const [result]=await executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true});
 assert.equal(result.status,'review');
 assert.match(result.reason,/identity conflict/i);
 assert.equal(customerMutations,0);
 assert.equal(m.stored?.pending??null,null);
});
test('historical order normalization preserves totals, dates and excludes refunds or unsupported totals',()=>{
 const p=normalizeOrder(order,'scwoo-demo','BDT');
 assert.equal(p.expectedTotal,10500);assert.equal(p.expectedTax,500);assert.equal(p.input.processedAt,'2020-01-01T12:00:00.000Z');assert.equal(p.input.financialStatus,'PAID');
 assert.throws(()=>normalizeOrder({...order,refunds:[{id:1,total:'-10.00'}]},'scwoo-demo','BDT'),/reconciliation/);
 assert.throws(()=>normalizeOrder({...order,total:'101.00'},'scwoo-demo','BDT'),/reconcile/);
});
test('historical unpaid cancellations hold before creating a Shopify order',async()=>{
 const m=mock(),productId='gid://shopify/Product/1';
 const canceled={...order,status:'cancelled',customer_id:0,billing:{},date_paid_gmt:null,date_completed_gmt:null,
  total:'90.00',total_tax:'0.00',discount_total:'10.00',coupon_lines:[{code:'SOURCE10',discount:'10.00'}],
  line_items:[{...order.line_items[0],total:'90.00',total_tax:'0.00'}]};
 const marker=JSON.stringify([conn.url,'woo:1']);
 const query=(q,v)=>q.startsWith('query ProductHandles')?{products:{nodes:[
  {id:productId,handle:'product',metafield:{value:marker}}],pageInfo:{hasNextPage:false}}}:m.query(q,v);
 const fetcher=(url,options)=>source(new URL(url).pathname.endsWith('/products')?
  [{id:1,name:'Product',slug:'product',sku:'S1',type:'simple',virtual:false}]:[canceled])(url,options);
 const preview=await scanAdditional(conn,{entity:'orders',authorized:true,crossCheck:true,options:{terminalOrders:true}},query,fetcher);
 assert.match(preview.records[0].issue,/Cancelled, failed, refunded or custom-status orders need reconciliation/);
 const payload=normalizeOrder(canceled,'scwoo-'+'a'.repeat(48),'BDT',{terminal:true});
 assert.ok(payload.input.discountCode);
 const plan={entity:'orders',shop,origin:conn.url,mapping:new Map([[marker,{id:productId,orderParent:{sku:'S1',virtual:false}}]]),
  records:[{token:'a'.repeat(64),position:1,payload}]};
 const [result]=await executeAdditional(plan,{query,confirmed:true});
 assert.equal(result.status,'review');
 assert.equal(result.reason,preview.records[0].issue);
 assert.equal(m.writes,0);
 assert.equal(m.stored?.pending??null,null);
});
test('historical order writes bypass inventory and receipts, preserve historical transactions and avoid repeated writes',async()=>{
 const m=mock(),payload=normalizeOrder({...order,customer_id:0,billing:{}},'scwoo-'+'a'.repeat(48),'BDT');
 const plan={entity:'orders',shop,origin:conn.url,mapping:new Map([[JSON.stringify([conn.url,'woo:1']),{id:'gid://shopify/Product/1',orderParent:{sku:'S1',virtual:false}}]]),records:[{token:'a'.repeat(64),position:1,payload}]};
 const result=await executeAdditional(plan,{query:m.query,confirmed:true});
 assert.equal(result[0].status,'created');assert.deepEqual(m.variables.options,{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false});
 assert.equal(m.variables.order.transactions[0].amountSet.shopMoney.amount,'105.00');
 assert.equal(m.variables.order.lineItems[0].priceSet.shopMoney.amount,'100.00');
 assert.equal((await executeAdditional(plan,{query:m.query,confirmed:true}))[0].status,'skipped');assert.equal(m.writes,1);
});
test('historical parent-only lines require a verified WooCommerce simple product and Shopify default variant',async()=>{
 for(const mode of ['same','matchedBlankSku','unmappedBlankSku','destinationAddedSku','differentTitle','differentSource','duplicateShopSku','shippingMismatch','mappedShippingMismatch','sourceBecameVariable','destinationNamedVariant','sourceChangedSku','sourceMissing','sourceShippingUnknown','legacyBarcodeConflict','legacySecondaryBarcodeMatch','legacyIncompleteBarcodes','mappedBarcodeDrift']){
  const m=mock(),productId='gid://shopify/Product/1';
  let virtual=false;
  const marker={value:JSON.stringify([conn.url,'woo:1'])};
  const shippingMismatch=mode==='shippingMismatch'||mode==='mappedShippingMismatch';
  const noSku=['matchedBlankSku','unmappedBlankSku','destinationAddedSku'].includes(mode);
  const mapped=['mappedShippingMismatch','matchedBlankSku','destinationAddedSku','sourceChangedSku','sourceBecameVariable','sourceMissing','sourceShippingUnknown','mappedBarcodeDrift'].includes(mode);
  const sourceBarcode=mode.includes('Barcode')?'0123456789012':'';
  const query=async(q,v)=>{
   if(q.startsWith('query StoreCloneVariantBarcodes')){
    assert.deepEqual(v.ids,['gid://shopify/ProductVariant/1']);
    const values=['9876543210987'];
    if(mode==='legacySecondaryBarcodeMatch')values.push(sourceBarcode);
    return {nodes:[{id:v.ids[0],barcodes:{nodes:values.map(value=>({value})),pageInfo:{hasNextPage:mode==='legacyIncompleteBarcodes'}}}]};
   }
   if(q.startsWith('query Destination'))return {shop};
   if(q.startsWith('query ProductHandles'))return {products:{nodes:[{id:productId,handle:'sample',metafield:mapped?marker:null},{id:'gid://shopify/Product/2',handle:'s1'}],pageInfo:{hasNextPage:false}}};
   if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
   if(q.startsWith('query StoreCloneLinkSkus')){
    assert.equal(v.q,'sku:"S1"');
    const ids=['gid://shopify/ProductVariant/1'];
    if(mode==='duplicateShopSku')ids.push('gid://shopify/ProductVariant/2');
    return {productVariants:{nodes:ids.map(id=>({id,sku:'S1'})),pageInfo:{hasNextPage:false}}};
   }
   if(q.startsWith('query HistoryVariants')){
    assert.equal(v.id,productId);
    const {product}=await m.query(q,v);
    product.hasOnlyDefaultVariant=mode!=='destinationNamedVariant';
    product.variants.nodes[0].inventoryItem.requiresShipping=!shippingMismatch;
    if(noSku&&mode!=='destinationAddedSku')product.variants.nodes[0].sku=null;
    return {product:{...product,id:productId,handle:'sample',title:mode==='differentTitle'?'Unrelated':'Sample - Product',metafield:mode==='differentSource'?{value:JSON.stringify([conn.url,'woo:99'])}:mapped?marker:null}};
   }
   return m.query(q,v);
  };
  const fetcher=(url,options)=>{
   const u=new URL(url);
   if(u.pathname.endsWith('/products')){
    assert.equal(u.searchParams.get('include'),'1');
    assert.equal(u.searchParams.get('_fields'),'id,name,slug,sku,type,virtual,global_unique_id');
    if(mode==='sourceMissing')return new Response('[]',{headers:{'X-WP-Total':'0','X-WP-TotalPages':'0'}});
    return source([{id:1,name:'Sample –  Product',slug:'sample',sku:noSku?'':mode==='sourceChangedSku'?'OTHER':'S1',type:mode==='sourceBecameVariable'?'variable':'simple',virtual:mode==='sourceShippingUnknown'?undefined:virtual,global_unique_id:sourceBarcode}])(url,options);
   }
   return source([{...order,customer_id:0,billing:{},line_items:[{...order.line_items[0],sku:noSku?'':'S1'}]}])(url,options);
  };
  const p=await scanAdditional(conn,{entity:'orders',authorized:true,crossCheck:true},query,fetcher);
  if(mode==='same'){
   assert.ifError(p.records[0].issue);
   const confirm=()=>executeAdditional(p,{query,fetcher,sourceConnection:conn,confirmed:true});
   virtual=true;
   await assert.rejects(confirm(),/source.*changed/i);
   assert.equal(m.stored,null);assert.equal(m.writes,0);
   virtual=false;
   assert.equal((await confirm())[0].status,'created');
   assert.equal(m.variables.order.lineItems[0].variantId,'gid://shopify/ProductVariant/1');
  }else if(['matchedBlankSku','legacySecondaryBarcodeMatch','mappedBarcodeDrift'].includes(mode)){
   assert.ifError(p.records[0].issue);
   assert.equal(m.writes,0);
  }else{
   assert.ok(p.records[0].issue,mode);
   assert.match(p.records[0].issue,mode==='duplicateShopSku'?/Product match is ambiguous/:shippingMismatch?/shipping requirement differs/:/mapping is missing or ambiguous/);
   assert.equal(m.writes,0);
  }
 }
});
test('historical order mappings verify all 1,001 distinct simple parents in bounded WooCommerce batches',async()=>{
 const ids=Array.from({length:1001},(_,i)=>i+1);
 const key=id=>JSON.stringify([conn.url,'woo:'+id]);
 const snapshot=id=>({sku:'SKU-'+id,virtual:id%2===0});
 const catalog={products:new Map(),productMappings:new Map(ids.map(id=>[key(id),{id:'gid://shopify/Product/'+id}]))};
 const lines=[...ids,1].map(product_id=>({product_id,variation_id:0}));
 const orders=[];
 for(let i=0;i<lines.length;i+=25)orders.push({line_items:lines.slice(i,i+25)});
 const requests=[];
 const read=async(path,{include})=>{
  const ids=include.split(',').map(Number);
  requests.push({path,ids});
  return {
   body:ids.map(id=>({id,type:'simple',...snapshot(id)})),
   total:ids.length,
   pages:1,
  };
 };
 const mapping=await orderProductMappings(conn.url,orders,catalog,read,()=>false);
 assert.ok(requests.every(({path,ids})=>path==='products'&&ids.length>0&&ids.length<=100));
 for(const id of ids)assert.deepEqual(mapping.get(key(id))?.orderParent,{...snapshot(id),barcode:''},'WooCommerce parent '+id);
 const requested=requests.flatMap(request=>request.ids);
 assert.equal(requested.length,new Set(requested).size,'Repeated WooCommerce parent ID');
 assert.deepEqual(requested.sort((a,b)=>a-b),ids);
});
test('review and refund CSV are exports only, anonymized and spreadsheet-safe',()=>{
 const row=reviewExport({status:'approved',rating:5,review:'=1+1',date_created_gmt:'2020-01-02T00:00:00',reviewer_email:'private@example.com'},'product');
 const csv=additionalCsv({entity:'reviews',records:[{payload:row}]},true);
 assert.ok(csv.includes("'=1+1"));assert.ok(!csv.includes('private@example.com'));assert.ok(csv.includes('not-yet'));
 assert.throws(()=>additionalCsv({entity:'reviews',records:[{payload:row}]}),/confirmation/);
 assert.equal(refundExport({...order,refunds:[{id:1,total:'-5.00'}]}).refund_total,'5.00');
});
test('source page count mismatch is rejected before writes',async()=>{
 const m=mock();
 await assert.rejects(scanAdditional(conn,{entity:'customers',authorized:true,expectedTotal:2},m.query,source([customer])),/count changed/);
 assert.equal(m.writes,0);
});


function twoPages({overlap=false,changed=false}={}){
 const a=Array.from({length:100},(_,i)=>({...customer,id:i+1,email:'customer'+i+'@example.com'}));
 const b=[{...customer,id:overlap?100:101,email:'next@example.com'}];
 return async(url,opts)=>{
  assert.equal(opts.redirect,'error');
  const page=Number(new URL(url).searchParams.get('page'));
  return {ok:true,status:200,json:async()=>page===1?a:b,headers:{get:k=>k==='x-wp-total'?String(page===2&&changed?102:101):'2'}};
 };
}
test('full foreground migration advances pages with one authorization, no persisted credentials or source payload',async()=>{
 const m=mock(),fetcher=twoPages(),first=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
 // The operator selected one record in the first page. Subsequent pages use the approved rules.
 const plan={...first,records:first.records.slice(0,1)},checkpoints=[];
 const summary=await executeAdditionalSeries(plan,conn,{confirmed:true,query:m.query,fetcher,checkpoint:r=>checkpoints.push(r)});
 assert.equal(summary.state,'complete');assert.equal(summary.created,2);assert.equal(summary.nextPage,3);assert.equal(m.writes,2);
 assert.ok(checkpoints.some(c=>c.nextPage===2));
 assert.ok(!JSON.stringify(checkpoints).includes(conn.secret));assert.ok(!JSON.stringify(checkpoints).includes('@example.com'));
});
test('full migration stops on count drift, overlap and explicit pause, without replaying previous pages',async()=>{
 for(const settings of [{changed:true},{overlap:true}]){
  const m=mock(),fetcher=twoPages(settings),first=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
  const summary=await executeAdditionalSeries({...first,records:first.records.slice(0,1)},conn,{confirmed:true,query:m.query,fetcher});
  assert.equal(summary.state,'interrupted');assert.equal(summary.nextPage,2);assert.equal(m.writes,1);
 }
 const m=mock(),fetcher=twoPages(),first=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
 const summary=await executeAdditionalSeries(first,conn,{confirmed:true,query:m.query,fetcher,stop:()=>true});
 assert.equal(summary.state,'paused');assert.equal(summary.nextPage,1);assert.equal(m.writes,0);
 await assert.rejects(executeAdditionalSeries(first,conn,{query:m.query,fetcher}),/confirmed/);
});

test('targeted customer witness refuses a deleted or replaced settled owner',async t=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000001',gid='gid://shopify/Customer/1';
 const resumeKey=await fingerprint([runId,'customers',1]),fetcher=source([customer]);
 for(const scenario of ['created','owned skip'])await t.test(scenario,async()=>{
  const m=mock();
  let nativeOwner=gid;
  const query=async(document,variables)=>{
   const result=await m.query(document,variables);
   if(document.startsWith('query HistoryCustomer')){
    result.customers.nodes=result.customers.nodes.flatMap(node=>nativeOwner?[{...node,id:nativeOwner}]:[]);
   }
   return result;
  };
  const plan=await scanAdditional(conn,{entity:'customers',authorized:true},query,fetcher);
  const execute=(p,opts={})=>executeAdditional(p,{query,fetcher,sourceConnection:conn,confirmed:true,...opts});
  if(scenario==='owned skip')await execute(plan);
  const witnessed={...plan,settledCustomerWitness:{runId}};
  assert.equal((await execute(witnessed,{resumeKey}))[0].status,scenario==='created'?'created':'skipped');
  assert.equal(m.stored.cursor.customerProof.kinds,scenario==='created'?'3':'2');
  assert.doesNotMatch(JSON.stringify(m.stored.cursor),/gid:\/\/shopify\/Customer|test@example|123 Demo/);
  witnessed.settledCustomerWitness.requireExistingCursor=true;
  assert.equal((await execute(witnessed,{resumeKey}))[0].status,scenario==='created'?'created':'skipped');
  nativeOwner=null;
  await assert.rejects(execute(witnessed,{resumeKey}),/evidence did not match/);
  nativeOwner='gid://shopify/Customer/2';
  await assert.rejects(execute(witnessed,{resumeKey}),/evidence did not match/);
  assert.equal(m.writes,1);
 });
});

test('targeted customer witness retains district created-with-review and holds missing native metadata',async()=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000002';
 const resumeKey=await fingerprint([runId,'customers',1]),fetcher=source([districtCustomer]);
 let drift=false;
 const {m,query,writes}=districtDestination(profile=>{if(drift)profile.wooDistricts=null;});
 const scan=()=>scanAdditional(conn,districtScope,query,fetcher);
 const execute=async requireExistingCursor=>executeAdditional({...await scan(),settledCustomerWitness:{runId,requireExistingCursor}},
  {query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
 assert.equal((await execute(false))[0].status,'review');
 assert.equal(m.stored.cursor.customerProof.kinds,'1');
 assert.equal(m.stored.cursor.outcomes,'r');
 assert.equal((await execute(true))[0].status,'review');
 const merge=await scanAdditional(conn,{entity:'customer_merge',authorized:true,options:{pairedCustomers:true}},query,fetcher);
 assert.ok(merge.records[0].issue);
 assert.deepEqual(await readCustomerResumeOwner(merge,merge.records[0],1,{query,customerRow:(await scan()).records[0]}),
  {proven:true,ownerId:'gid://shopify/Customer/1'});
 drift=true;
 await assert.rejects(execute(true),/evidence did not match/);
 assert.deepEqual(writes,['HistoryCustomerCreate']);
});

test('targeted customer witness fails closed on missing or legacy settlement evidence and preserves ordinary calls',async()=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000003',fetcher=source([customer]);
 const resumeKey=await fingerprint([runId,'customers',1]),m=mock();
 const plan=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
 const execute=p=>executeAdditional(p,{query:m.query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
 const witnessed={...plan,settledCustomerWitness:{runId,requireExistingCursor:true}};
 await assert.rejects(execute(witnessed),/source.*changed/i);
 assert.equal(m.stored,null);
 assert.equal((await execute(plan))[0].status,'created');
 assert.equal(m.stored.cursor.customerProof,undefined);
 await assert.rejects(execute(witnessed),/evidence did not match/);
 assert.equal((await execute(plan))[0].status,'created');
 assert.equal(m.writes,1);
});

test('targeted customer witness and outcome do not advance after failed settlement CAS',async()=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000004',fetcher=source([customer]);
 const resumeKey=await fingerprint([runId,'customers',1]),m=mock();
 let rejected=0;
 const query=(document,variables)=>{
  if(document.startsWith('mutation WriteAppField')){
   const claim=JSON.parse(variables.fields[0].value);
   if(claim.cursor?.outcomes==='c'){
    assert.equal(claim.pending,null);
    assert.equal(claim.cursor.customerProof.kinds,'3');
    rejected++;
    return {metafieldsSet:{metafields:[],userErrors:[{code:'STALE_OBJECT'}]}};
   }
  }
  return m.query(document,variables);
 };
 const plan={...await scanAdditional(conn,{entity:'customers',authorized:true},query,fetcher),settledCustomerWitness:{runId}};
 const execute=()=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
 assert.deepEqual(await execute(),[{position:1,status:'review'}]);
 assert.equal(m.writes,1);
 assert.equal(rejected,1);
 assert.equal(m.stored.pending.token,plan.records[0].token);
 assert.equal(m.stored.cursor.outcomes,'');
 assert.equal(m.stored.cursor.customerProof.kinds,'');
 await assert.rejects(execute(),/reconciliation/);
});

test('targeted customer merge witness distinguishes settled owner, true deferral and review',async()=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000005';
 const ids=[1,2,3],rows=ids.map(id=>({...customer,id,email:'customer'+id+'@example.test',billing:{},shipping:{}}));
 const fetcher=source(rows),resumeKey=await fingerprint([runId,'customer_merge',1]),m=mock();
 const gid=n=>'gid://shopify/Customer/'+n;
 const profiles=await Promise.all(rows.map(async row=>{
  const tags=[await customerSourceTag(conn.url,row.id)];
  return {...shopifyCustomerFixture(gid(row.id),{email:row.email,firstName:row.first_name,tags}),updatedAt:'2026-12-03T00:00:00Z'};
 }));
 let native=[profiles[0],profiles[2],{...profiles[2],id:gid(30)}],writes=0;
 const query=(document,variables)=>{
  if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:native.filter(profile=>
   variables.q.includes(JSON.stringify(profile.defaultEmailAddress.emailAddress))||
   profile.tags.some(tag=>variables.q.includes(JSON.stringify(tag)))),pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query MergeCustomer'))return {customer:structuredClone(native.find(profile=>profile.id===variables.id))};
  if(document.startsWith('mutation MergeCustomerUpdate')){
   const {id,...patch}=variables.input;
   const profile=native.find(profile=>profile.id===id);
   Object.assign(profile,patch);writes++;
   return {customerUpdate:{customer:structuredClone(profile),userErrors:[]}};
  }
  return m.query(document,variables);
 };
 const scan=()=>scanAdditional(conn,{entity:'customer_merge',authorized:true,options:{pairedCustomers:true}},query,fetcher);
 const execute=async requireExistingCursor=>executeAdditional({
  ...await scan(),
  settledCustomerWitness:{runId,requireExistingCursor}},
  {query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
 assert.deepEqual((await execute(false)).map(x=>x.status),['created','skipped','review']);
 assert.equal(m.stored.cursor.customerProof.kinds,'310');
 assert.deepEqual((await execute(true)).map(x=>x.status),['created','skipped','review']);
 const proof=commitCustomerProof(newCustomerProof(runId),'customer_merge',1,m.stored.cursor.customerProof,3);
 const settled=await scan();
 assert.deepEqual(await verifyCommittedCustomerProof(proof,1,settled,(row,_entity,kind)=>readCustomerResumeOwner(settled,row,kind,{query})),
  new Map([[1,gid(1)],[2,null],[3,'review']]));
 native[0]={...profiles[0],id:gid(10)};
 await assert.rejects(execute(true),/evidence did not match/);
 native[0]=profiles[0];
 native.push(profiles[1]);
 await assert.rejects(execute(true),/evidence did not match|source.*changed/i);
 assert.equal(writes,1);
});

test('targeted customer witness holds a changed source projection with the same row count and IDs',async()=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000006',m=mock(),rows=[customer];
 const resumeKey=await fingerprint([runId,'customers',1]),fetcher=source(rows);
 const execute=async requireExistingCursor=>executeAdditional({
  ...await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher),
  settledCustomerWitness:{runId,requireExistingCursor}},
  {query:m.query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
 assert.equal((await execute(false))[0].status,'created');
 rows[0]={...customer,last_name:'Synthetic changed source'};
 await assert.rejects(execute(true),/evidence did not match/);
 assert.equal(m.writes,1);
});

test('targeted engine rechecks the active lease after acquiring either legacy or witnessed native claims',async t=>{
 for(const witnessed of [false,true])await t.test(witnessed?'witnessed':'legacy',async()=>{
  const runId='aaaaaaaa-0000-4000-8000-000000000007',m=mock(),fetcher=source([customer]);
  const base=await scanAdditional(conn,{entity:'customers',authorized:true},m.query,fetcher);
  const resumeKey=witnessed?await fingerprint([runId,'customers',1]):undefined;
  const plan={...base,...(witnessed?{settledCustomerWitness:{runId}}:{}),beforeAdditionalMutation:async()=>{
   assert.equal(m.stored.pending.token,base.records[0].token);
   assert.equal(m.writes,0);
   throw Error('Synthetic lease conflict');
  }};
  await assert.rejects(executeAdditional(plan,{query:m.query,fetcher,sourceConnection:conn,confirmed:true,resumeKey}),/migration may be running/);
  assert.equal(m.stored.pending,null);
  assert.equal(m.stored.cursor?.outcomes,witnessed?'':undefined);
  assert.equal(m.writes,0);
 });
});

test('targeted customer creation holds a merged owner deleted after proof and retains prior merge reviews',async()=>{
 const runId='aaaaaaaa-0000-4000-8000-000000000008',m=mock(),fetcher=source([customer]);
 const resumeKey=await fingerprint([runId,'customers',1]);
 const scanned=await scanAdditional(conn,{entity:'customers',authorized:true,options:{pairedCustomers:true}},m.query,fetcher);
 const plan={...scanned,settledCustomerWitness:{runId},pairedCustomerOwners:new Map([[1,'gid://shopify/Customer/1']])};
 const execute=()=>executeAdditional(plan,{query:m.query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
 await assert.rejects(execute(),/source.*changed/i);
 assert.equal(m.stored.pending,null);
 assert.equal(m.stored.cursor.outcomes,'');
 assert.equal(m.writes,0);
 plan.pairedCustomerOwners.set(1,'review');
 assert.equal((await execute())[0].status,'review');
 assert.equal(m.stored.cursor.customerProof.kinds,'0');
 assert.equal(m.writes,0);
});
