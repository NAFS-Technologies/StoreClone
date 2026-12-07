import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {fullStoreConfig,previewFullStore,executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {scanAdditional,executeAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {auditProduct,auditCollection} from '../shopify-hosted/extensions/app-home/src/catalog-audit.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {customerSourceTag,fingerprint,openRunLedger,previewFingerprint,readRunLedger} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {normalizeOrder} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {historicalLineProperties} from '../shopify-hosted/extensions/app-home/src/order-amounts.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';
import {shopifyOrderIndexFixture} from './helpers/shopify-order-index-fixture.mjs';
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
const modifiedAfter='2026-09-28T00:00:00Z',modifiedBefore='2026-09-29T00:00:00Z';
function datedSource(entity,rows,requests=[],includeRows=rows){
 return (url,options)=>{
  const u=new URL(url);
  if(!u.pathname.endsWith('/'+entity))return source()(url,options);
  const params=u.searchParams,per=Number(params.get('per_page')),page=Number(params.get('page'));
  const fields=params.get('_fields'),include=params.get('include')?.split(',').map(Number);
  const descending=params.get('order')==='desc';
  assert.equal(params.get('modified_after'),null);
  assert.equal(params.get('modified_before'),null);
  assert.equal(params.get('dates_are_gmt'),null);
  if(descending)assert.deepEqual([entity,page,per,fields,include],['orders',1,1,'id,date_modified_gmt',undefined]);
  else assert.equal(params.get('order'),'asc');
  assert.equal(params.get('orderby'),'id');
  if(fields)assert.equal(fields,'id,date_modified_gmt');
  if(include){assert.equal(page,1);assert.equal(per,include.length)}
  requests.push({page,per,fields,include,...(descending?{descending}: {})});
  const matches=include?includeRows.filter(row=>include.includes(row.id)):descending?rows.toReversed():rows;
  let body=matches.slice((page-1)*per,page*per);
  if(fields)body=body.map(({id,date_modified_gmt})=>({id,date_modified_gmt}));
  return new Response(JSON.stringify(body),{headers:{'x-wp-total':String(matches.length),'x-wp-totalpages':String(Math.ceil(matches.length/per))}});
 };
}
const windowItem=(id,stamp='2026-09-28T01:00:00')=>({id,date_modified_gmt:stamp});
function target(){
 let journal=null,digest=null,writes=0,run=null,runDigest=null,customer;
 const query=async(q,v)=>{
  const index=shopifyOrderIndexFixture(q,v,shop);
  if(index)return index;
  if(q.startsWith('query Destination')||q.startsWith('query FullStoreIdentity'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
  if((q.startsWith('query ReadAppField')&&v.key==='workspace_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:null}};
  if((q.startsWith('query ReadAppField')&&v.key==='full_run_v2'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:run?{value:JSON.stringify(run),compareDigest:runDigest}:null}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='full_run_v2')){const f=v.fields[0];assert.equal(f.compareDigest,runDigest);run=JSON.parse(f.value);runDigest=String((Number(runDigest)||0)+1);return {metafieldsSet:{metafields:[{compareDigest:runDigest}],userErrors:[]}};}
  if((q.startsWith('query ReadAppField')&&v.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:journal?{value:JSON.stringify(journal),compareDigest:digest}:null}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='history_pending_v1')){assert.equal(v.fields[0].compareDigest,digest);journal=JSON.parse(v.fields[0].value);digest=String((Number(digest)||0)+1);assert.ok(!JSON.stringify(journal).includes(c.email));return {metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}};}
  if(q.startsWith('query HistoryCustomer'))return {customers:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query MergeCustomer'))return {customer};
  if(q.startsWith('mutation HistoryCustomerCreate')){writes++;customer=shopifyCustomerFixture('gid://shopify/Customer/1',v.input);return {customerCreate:{customer:{id:customer.id},userErrors:[]}}}
  throw Error('Unexpected query '+q);
 };
 return {query,get writes(){return writes}};
}
test('full-store workflow orders selected modules and validates configuration',()=>{
 assert.deepEqual(fullStoreConfig({selected:['orders','customers','products'],fx:1}).selected,['products','customers','orders']);
 assert.throws(()=>fullStoreConfig({selected:['posts']}),/blog/);
 assert.throws(()=>fullStoreConfig({selected:[],fx:1}),/module/);
});
test('a cutover catalog preview requires a stock location',async()=>{
 await assert.rejects(previewFullStore(conn,{selected:['products'],cutover:true},{
  authorized:true,query:()=>assert.fail('No destination read before inventory is selected')
 }),/Select a Shopify stock location/);
 const stock='gid://shopify/Location/1';
 assert.equal(fullStoreConfig({selected:['products'],cutover:true,stock}).stock,stock);
});
test('full-store collection sync adds a later-linked member even when its product fields need review',async t=>{
 for(const kind of ['category','brand'])await t.test(kind,async()=>{
  const m=target(),page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
  const term={id:7,name:'Fixture collection',slug:'fixture',description:''};
  const sourceRow=(id,slug,status,price)=>({id,name:slug,slug,status,price,type:'simple',
   categories:kind==='category'?[term]:[],brands:kind==='brand'?[term]:[]});
  const products=[sourceRow(1,'existing','publish','10.00'),sourceRow(2,'later-linked','publish',''),sourceRow(3,'draft-only','draft','12.00')];
  const product=(id,handle,linked=true)=>({id:`gid://shopify/Product/${id}`,handle,
   metafield:linked?{value:JSON.stringify([conn.url,`woo:${id}`])}:null});
  const existing=product(1,'existing'),later=product(2,'renamed-in-shopify',false),draft=product(3,'draft-only'),extra=product(4,'merchant-extra',false);
  const collection={id:'gid://shopify/Collection/7',handle:kind==='brand'?'brand-fixture':'fixture',title:term.name,
   descriptionHtml:'',updatedAt:'2026-12-01T00:00:00Z',metafield:{value:JSON.stringify([conn.url,`woo:${kind}:7`])}};
  const nativeProducts=[existing,later,draft,extra],members=[existing.id,extra.id],catalogWrites=[];
  let workspace=null;
  const query=async(document,variables)=>{
   if(document.startsWith('query ProductHandles'))return {products:page(nativeProducts)};
   if(document.startsWith('query CollectionHandles'))return {collections:page([collection])};
   if(document.startsWith('query WooDuplicateVariants'))return {productVariants:page([])};
   if(document.startsWith('query ExistingCollection'))return {collectionByIdentifier:variables.handle===collection.handle?collection:null};
   if(document.startsWith('query MappedCollectionMembers')){
    assert.equal(variables.id,collection.id);
    return {collection:{...collection,products:page(members.map(id=>({id})))}};
   }
   if(document.startsWith('query StoreCloneCollectionMembers'))return {nodes:variables.ids.map(id=>nativeProducts.find(row=>row.id===id)??null)};
   if(document.startsWith('query ReadAppField')&&variables.key==='workspace_v1')return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:workspace}};
   if(document.startsWith('mutation WriteAppField')&&variables.fields[0].key==='workspace_v1'){
    const {value,compareDigest}=variables.fields[0];
    assert.equal(compareDigest,workspace?.compareDigest??null);
    workspace={value,compareDigest:String((Number(compareDigest)||0)+1)};
    return {metafieldsSet:{metafields:[workspace],userErrors:[]}};
   }
   if(document.startsWith('mutation')&&!document.startsWith('mutation WriteAppField'))catalogWrites.push(document.match(/^mutation (\w+)/)?.[1]);
   if(document.startsWith('mutation MergeCollectionMembers')){
    assert.equal(variables.collection.id,collection.id);
    assert.deepEqual(Object.keys(variables.collection),['id','sourcesToCreate']);
    const additions=variables.collection.sourcesToCreate.flatMap(({source})=>source.inclusion.selections.map(({productId})=>productId));
    assert.deepEqual(additions,[later.id]);
    members.push(...additions);
    return {collectionUpdate:{collection:{id:collection.id},userErrors:[],job:null}};
   }
   return m.query(document,variables);
  };
  const fetcher=(url,options)=>{
   const path=new URL(url).pathname;
   const rows=path.endsWith('/products/categories')?(kind==='category'?[term]:[]):path.endsWith('/products')?products:null;
   return rows?Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':rows.length?'1':'0'}}):source()(url,options);
  };
  const options={query,fetcher,authorized:true};
  const preview=(cutover=false)=>previewFullStore(conn,{selected:['collections'],mergeCollections:true,fields:{metadata:false,images:false},cutover},options);
  const run=plan=>executeFullStore(plan,conn,{...options,confirmed:true});

  const missing=await run(await preview());
  assert.equal(missing.state,'review');
  assert.equal(missing.modules[0].review,1);
  assert.match(missing.modules[0].exceptions[0].reason,/Source mapping or members missing/);
  assert.deepEqual(catalogWrites,[]);
  assert.deepEqual(members,[existing.id,extra.id]);

  later.metafield=product(2,later.handle).metafield;
  const linkedPreview=await preview();
  assert.match(linkedPreview.catalog.products.find(row=>row.sourceId==='woo:2')?.issue??'',/Invalid price/);
  assert.deepEqual(catalogWrites,[]);
  const linked=await run(linkedPreview);
  assert.equal(linked.state,'complete');
  assert.equal(linked.modules[0].verified,1);
  assert.equal(linked.modules[0].auditMissing,0);
  assert.deepEqual(members,[existing.id,extra.id,later.id]);
  assert.deepEqual(catalogWrites,['MergeCollectionMembers']);

  const replay=await run(await preview());
  assert.equal(replay.state,'complete');
  assert.equal(replay.modules[0].verified,1);
  assert.equal(replay.modules[0].auditMissing,0);
  assert.deepEqual(members,[existing.id,extra.id,later.id]);
  assert.deepEqual(catalogWrites,['MergeCollectionMembers']);

  const cutover=await run(await preview(true));
  assert.equal(cutover.state,'review');
  assert.equal(cutover.modules[0].verified,0);
  assert.equal(cutover.modules[0].auditMissing,1);
  assert.match(cutover.modules[0].exceptions[0].reason,/collection membership differs/);
  assert.deepEqual(members,[existing.id,extra.id,later.id]);
  assert.deepEqual(catalogWrites,['MergeCollectionMembers']);
 });
});
test('unified count preview and confirmed native migration retain no customer payload in report',async()=>{
 const m=target(),fetcher=source(),p=await previewFullStore(conn,{selected:['customers']},{query:m.query,fetcher,authorized:true});
 assert.equal(p.counts[0].total,1);assert.equal(m.writes,0);assert.ok(!JSON.stringify(p).includes(c.email));
 await assert.rejects(executeFullStore(p,conn,{query:m.query,fetcher}),/Confirm/);
 const checkpoints=[],result=await executeFullStore(p,conn,{confirmed:true,query:m.query,fetcher,checkpoint:r=>checkpoints.push(r)});
 assert.equal(result.state,'complete');assert.equal(result.modules[0].created,1);assert.equal(m.writes,1);
 assert.ok(!JSON.stringify(checkpoints).includes(c.email));assert.ok(!JSON.stringify(checkpoints).includes(conn.secret));
});
test('unified customer sync preserves opt-in districts, records native review and replays without creation',async()=>{
 const m=target(),id='gid://shopify/Customer/1';
 const row={...c,billing:{...c.billing,state:'BD-13'}},fetcher=datedSource('customers',[row]);
 let profile,creates=0;
 const query=(document,v)=>{
  if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:profile?[profile]:[],pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query MergeCustomer'))return {customer:profile};
  if(document.startsWith('mutation HistoryCustomerCreate')){
   creates++;
   assert.equal(v.input.addresses[0].provinceCode,undefined);
   const metadata=JSON.parse(v.input.metafields[0].value);
   assert.deepEqual(metadata.addresses[0].slice(0,2),['billing','BD-13']);
   profile=shopifyCustomerFixture(id,v.input);
   profile.addressesV2.nodes[0].id='gid://shopify/MailingAddress/1';
   profile.defaultAddress=profile.addressesV2.nodes[0];
   profile.wooDistricts={jsonValue:metadata};
   return {customerCreate:{customer:{id},userErrors:[]}};
  }
  return m.query(document,v);
 };
 const options={query,fetcher,authorized:true};
 const input={selected:['customers'],preserveCustomerDistricts:true,modifiedAfter,modifiedBefore};
 const preview=await previewFullStore(conn,input,options);
 assert.equal(creates,0);
 assert.equal(preview.config.preserveCustomerDistricts,true);
 assert.match(preview.warnings.join(' '),/District in metadata/);
 const execute=plan=>executeFullStore(plan,conn,{...options,confirmed:true});
 const result=await execute(preview);
 assert.equal(result.state,'review');
 assert.equal(result.modules[0].review,1);
 const {value}=await readRunLedger(query);
 assert.equal(value.settings.preserveCustomerDistricts,true);
 assert.match(value.report.modules[0].exceptions[0].reason,/District in metadata/);
 assert.doesNotMatch(JSON.stringify(value),/person@example\.com|BD-13|MailingAddress/);
 const replay=await execute(await previewFullStore(conn,input,options));
 assert.equal(replay.modules[0].review,1);
 assert.equal(creates,1);
});
test('resumed customer merges recheck settled rows before writing the remaining page',async t=>{
 for(const drift of ['unchanged','conflicting source tag','missing merged field'])await t.test(drift,async()=>{
  const m=target(),writes=[];
  const rows=[1,2].map(id=>({id,email:`merge${id}@example.test`,last_name:'Fixture',billing:{},shipping:{}}));
  const profiles=await Promise.all(rows.map(async row=>({
   id:`gid://shopify/Customer/${row.id}`,updatedAt:'2026-09-29T10:00:00Z',firstName:null,lastName:null,
   tags:[await customerSourceTag(conn.url,row.id)],defaultEmailAddress:{emailAddress:row.email},defaultPhoneNumber:null,
   addressesV2:{nodes:[],pageInfo:{hasNextPage:false}},
  })));
  const query=(document,v)=>{
   if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:profiles.filter(profile=>
    v.q.includes('email:'+JSON.stringify(profile.defaultEmailAddress.emailAddress))||
    profile.tags.some(tag=>v.q.includes('tag:'+JSON.stringify(tag)))),pageInfo:{hasNextPage:false}}};
   if(document.startsWith('query MergeCustomer'))return {customer:structuredClone(profiles.find(profile=>profile.id===v.id))};
   if(document.startsWith('mutation MergeCustomerUpdate')){
    const customer=profiles.find(profile=>profile.id===v.input.id);
    writes.push(customer.id);Object.assign(customer,v.input);
    return {customerUpdate:{customer:structuredClone(customer),userErrors:[]}};
   }
   return m.query(document,v);
  };
  const fetcher=datedSource('customers',rows),options={query,fetcher,authorized:true};
  const preview=()=>previewFullStore(conn,{selected:['customer_merge']},options);
  const run=(plan,extra)=>executeFullStore(plan,conn,{...options,confirmed:true,...extra});
  const paused=await run(await preview(),{stop:()=>writes.length===1});
  assert.equal(paused.state,'paused');
  assert.deepEqual(writes,[profiles[0].id]);
  assert.equal((await readRunLedger(query)).value.report.modules[0].nextPage,1);
  if(drift==='conflicting source tag')profiles[0].tags.push('scwoo-'+'f'.repeat(48));
  if(drift==='missing merged field')profiles[0].lastName=null;
  const resumed=await run(await preview(),{resume:true});
  if(drift==='unchanged'){
   assert.equal(resumed.state,'complete');
   assert.equal(resumed.modules[0].created,2);
   assert.deepEqual(writes,profiles.map(profile=>profile.id));
  }else{
   assert.equal(resumed.state,'interrupted');
   assert.deepEqual(writes,[profiles[0].id]);
   assert.equal(profiles[1].lastName,null);
  }
 });
});

function pairedCustomerFixture(existing=1){
 const m=target(),writes=[],profiles=[];
 const rows=[1,2].map(id=>({id,email:`paired${id}@example.test`,first_name:'Test',last_name:'Fixture',billing:{},shipping:{}}));
 const addOwner=(sourceId,id=`gid://shopify/Customer/${sourceId}`)=>{
  const row=rows.find(r=>r.id===sourceId);
  const profile={...shopifyCustomerFixture(id,{email:row.email,firstName:row.first_name,tags:['merchant']}),updatedAt:'2026-09-29T10:00:00Z'};
  profiles.push(profile);
  return profile;
 };
 const original=addOwner(existing);
 const query=(document,v)=>{
  if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:profiles.filter(profile=>
   v.q.includes('email:'+JSON.stringify(profile.defaultEmailAddress.emailAddress))||
   profile.tags.some(tag=>v.q.includes('tag:'+JSON.stringify(tag)))),pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query MergeCustomer'))return {customer:structuredClone(profiles.find(profile=>profile.id===v.id))};
  if(document.startsWith('mutation MergeCustomerUpdate')){
   const profile=profiles.find(row=>row.id===v.input.id);
   writes.push({operation:'merge',id:profile.id});Object.assign(profile,v.input);
   return {customerUpdate:{customer:structuredClone(profile),userErrors:[]}};
  }
  if(document.startsWith('mutation MergeCustomerIdentity')){
   const profile=profiles.find(row=>row.id===v.id);
   writes.push({operation:'tag',id:profile.id});profile.tags.push(...v.tags);
   return {tagsAdd:{node:{id:profile.id},userErrors:[]}};
  }
  if(document.startsWith('mutation HistoryCustomerCreate')){
   const row=rows.find(row=>row.email===v.input.email),id=`gid://shopify/Customer/${row.id}`;
   assert.ok(!profiles.some(profile=>profile.defaultEmailAddress.emailAddress===row.email));
   writes.push({operation:'create',id});
   profiles.push({...shopifyCustomerFixture(id,v.input),updatedAt:'2026-09-29T10:00:00Z'});
   return {customerCreate:{customer:{id},userErrors:[]}};
  }
  return m.query(document,v);
 };
 const options={query,fetcher:datedSource('customers',rows),authorized:true};
 const preview=()=>previewFullStore(conn,{selected:['customers','customer_merge']},options);
 const run=(plan,extra)=>executeFullStore(plan,conn,{...options,confirmed:true,...extra});
 return {addOwner,original,profiles,rows,writes,preview,run};
}

test('paired customer migration merges the exact existing profile before creating one missing customer and replays without writes',async()=>{
 const m=pairedCustomerFixture(),preview=await m.preview();
 assert.deepEqual(m.writes,[]);
 const result=await m.run(preview);
 const ids=m.profiles.map(profile=>profile.id);
 const expected=[{operation:'merge',id:m.original.id},{operation:'tag',id:m.original.id},{operation:'create',id:'gid://shopify/Customer/2'}];
 assert.deepEqual(m.writes,expected);
 assert.deepEqual(result.modules.map(row=>[row.entity,row.created,row.skipped,row.review]),[
  ['customer_merge',1,1,0],['customers',1,1,0],
 ]);
 assert.equal(result.state,'complete');
 assert.equal(m.original.lastName,'Fixture');
 assert.deepEqual(m.original.tags,['merchant',await customerSourceTag(conn.url,1)]);
 assert.equal(m.profiles.length,2);
 assert.ok(m.profiles[1].tags.includes(await customerSourceTag(conn.url,2)));
 const replay=await m.run(await m.preview());
 assert.equal(replay.state,'complete');
 assert.deepEqual(replay.modules.map(row=>[row.entity,row.created,row.skipped,row.review]),[
  ['customer_merge',0,2,0],['customers',0,2,0],
 ]);
 assert.deepEqual(m.writes,expected);
 assert.deepEqual(m.profiles.map(profile=>profile.id),ids);
});

test('paired customer migration holds a conflicting existing identity',async()=>{
 const m=pairedCustomerFixture(),collision=m.addOwner(1,'gid://shopify/Customer/10');
 const result=await m.run(await m.preview());
 assert.equal(result.state,'review');
 assert.ok(result.modules.every(row=>row.review===1));
 assert.deepEqual(m.writes,[{operation:'create',id:'gid://shopify/Customer/2'}]);
 for(const profile of [m.original,collision]){
  assert.equal(profile.lastName,undefined);
  assert.deepEqual(profile.tags,['merchant']);
 }
});

test('paired customer confirmation holds a changed WooCommerce page before any entity write',async()=>{
 const m=pairedCustomerFixture();
 let changed=false;
 const result=await m.run(await m.preview(),{checkpoint:report=>{
  if(changed||!report.modules[0].pageFingerprint)return;
  m.rows[0].last_name='Changed after planning';
  changed=true;
 }});
 assert.equal(changed,true);
 assert.equal(result.state,'interrupted');
 assert.equal(result.modules[1].state,'pending');
 assert.deepEqual(m.writes,[]);
});

test('paired customer resume rechecks a settled missing-owner row before proceeding',async t=>{
 for(const changed of [false,true])await t.test(changed?'owner appears':'still missing',async()=>{
  const m=pairedCustomerFixture(2);
  let paused=false;
  const first=await m.run(await m.preview(),{
   stop:()=>paused,
   progress:r=>{if(r.current?.entity==='customer_merge'&&r.current.pageProcessed===1)paused=true;},
  });
  assert.equal(first.state,'paused');
  assert.deepEqual(m.writes,[]);
  if(changed)m.addOwner(1);
  const resumed=await m.run(await m.preview(),{resume:true});
  if(changed){
   assert.equal(resumed.state,'interrupted');
   assert.deepEqual(m.writes,[]);
   assert.equal(m.original.lastName,undefined);
  }else{
   assert.equal(resumed.state,'complete');
   assert.deepEqual(m.writes,[{operation:'merge',id:m.original.id},{operation:'tag',id:m.original.id},{operation:'create',id:'gid://shopify/Customer/1'}]);
  }
 });
});

test('paired customer resume holds a deleted owner after a settled write on the current page',async()=>{
 const m=pairedCustomerFixture();
 let paused=false;
 const first=await m.run(await m.preview(),{
  stop:()=>paused,
  progress:r=>{if(r.current?.entity==='customer_merge'&&r.current.pageProcessed===1)paused=true;},
 });
 assert.equal(first.state,'paused');
 const expected=[{operation:'merge',id:m.original.id},{operation:'tag',id:m.original.id}];
 assert.deepEqual(m.writes,expected);
 m.profiles.length=0;
 const resumed=await m.run(await m.preview(),{resume:true});
 assert.equal(resumed.state,'interrupted');
 assert.equal(resumed.modules[1].state,'pending');
 assert.deepEqual(m.writes,expected);
});

test('paired customer resume preserves a settled review while continuing unrelated rows',async()=>{
 const m=pairedCustomerFixture();
 const collision=m.addOwner(1,'gid://shopify/Customer/10');
 let paused=false;
 const first=await m.run(await m.preview(),{
  stop:()=>paused,
  progress:r=>{if(r.current?.entity==='customer_merge'&&r.current.pageProcessed===1)paused=true;},
 });
 assert.equal(first.state,'paused');
 assert.deepEqual(m.writes,[]);
 const resumed=await m.run(await m.preview(),{resume:true});
 assert.equal(resumed.state,'review');
 assert.ok(resumed.modules.every(row=>row.review===1));
 assert.deepEqual(m.writes,[{operation:'create',id:'gid://shopify/Customer/2'}]);
 for(const profile of [m.original,collision])assert.deepEqual(profile.tags,['merchant']);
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
test('historical order resumes recheck source dependencies and settled Shopify orders',async t=>{
 const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
 const money=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
 const variant={id:'gid://shopify/ProductVariant/6',sku:'SYNTHETIC-ROSE',selectedOptions:[{name:'Shade',value:'Rose'}],inventoryItem:{requiresShipping:true}};
 const product={id:'gid://shopify/Product/5',handle:'synthetic-product',title:'Synthetic product',
  metafield:{value:JSON.stringify([conn.url,'woo:5'])},variants:page([variant])};
 const orderFor=id=>({id,number:String(id),status:'pending',currency:'BDT',customer_id:0,
  date_created_gmt:'2020-01-01T01:00:00',date_modified_gmt:'2020-01-02T01:00:00',
  total:'1.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
  line_items:[{product_id:5,variation_id:6,name:product.title,sku:variant.sku,quantity:1,total:'1.00',subtotal:'1.00',total_tax:'0.00'}]});
 for(const mode of ['drift before first write','drift while paused','unchanged while paused',
  'deleted after a committed page','total changed after a committed page','unchanged after a committed page',
  'earlier source page changed after a committed page','unchanged after two committed pages',
  'deleted after a committed page with a held order','unchanged after a committed page with a held order',
  'total changed just before completion'])await t.test(mode,async()=>{
  const m=target(),created=new Map();
  const twoPages=mode.startsWith('earlier source page')||mode.endsWith('two committed pages');
  const mixed=mode.endsWith('with a held order');
  const committed=twoPages?200:100;
  const written=committed-Number(mixed);
  const nextPage=twoPages?3:2;
  const afterPage=twoPages||mixed||mode.endsWith('after a committed page');
  const atCompletion=mode==='total changed just before completion';
  const orders=Array.from({length:afterPage?committed+1:2},(_,i)=>orderFor(i+1));
  if(mixed)orders[1].fee_lines=[{id:12,name:'Synthetic fee',total:'1.00',total_tax:'0.00'}];
  const cachedOrders=[{...orders[0]},...orders.slice(1)];
  let variationReads=0,resumed=false,pageCommitted=false,creationCount=0;
  const fetcher=(url,options)=>{
   const u=new URL(url);
   if(!u.pathname.endsWith('/products/5/variations')){
    const useCachedOrders=mode.startsWith('earlier source page')&&options.cache!=='no-store';
    return datedSource('orders',useCachedOrders?cachedOrders:orders)(url,options);
   }
   assert.equal(u.searchParams.get('_fields'),'id,sku,attributes,virtual,global_unique_id');
   variationReads++;
   const drift=mode==='drift before first write'&&variationReads>1||mode==='drift while paused'&&resumed;
   return new Response(JSON.stringify([
    {id:6,sku:variant.sku,attributes:[{name:'Shade',option:'Rose'}],virtual:false},
    {id:7,sku:'SYNTHETIC-SIBLING',attributes:[{name:'Shade',option:drift?'Coral':'Peach'}],virtual:false},
   ]),{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
  };
  const query=(q,v)=>{
   const index=shopifyOrderIndexFixture(q,v,shop,[...created.values()].map(({order})=>order));
   if(index)return index;
   if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['write_customers','write_orders','read_all_orders'].map(handle=>({handle}))}};
   if(q.startsWith('query ProductHandles'))return {products:page([product])};
   if(q.startsWith('query HistoryVariants'))return {product};
   if(q.startsWith('query OrderDuplicateIdentity'))return {orders:page([...created.values()].map(r=>r.order).filter(o=>v.q.includes(o.sourceIdentifier)))};
   if(q.startsWith('query OrderDuplicateLegacy'))return {orders:page([])};
   if(q.startsWith('mutation HistoryOrderCreate')){
    const input=v.order,line=input.lineItems[0];
    assert.equal(line.variantId,variant.id);
    const order={id:'gid://shopify/Order/'+(++creationCount),updatedAt:modifiedBefore,tags:input.tags,sourceIdentifier:input.sourceIdentifier,
     processedAt:input.processedAt,currencyCode:'BDT',presentmentCurrencyCode:'BDT',cancelledAt:null,customer:null,
     displayFinancialStatus:'PENDING',displayFulfillmentStatus:'UNFULFILLED',customAttributes:input.customAttributes,
     totalPriceSet:money('1.00'),currentTotalPriceSet:money('1.00'),totalTaxSet:money('0.00'),currentTotalTaxSet:money('0.00'),
     totalReceivedSet:money('0.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('0.00'),transactions:[],transactionsCount:{count:0,precision:'EXACT'}};
    const detail={...line,variant:{id:variant.id},currentQuantity:1,originalTotalSet:money('1.00'),discountAllocations:[],
     customAttributes:line.properties.map(({name,value})=>({key:name,value}))};
    created.set(order.id,{order,detail});
    return {orderCreate:{order,userErrors:[]}};
   }
   if(q.startsWith('query ImportedOrderMoney'))return {order:created.get(v.id).order};
   if(q.startsWith('query OrderLineAudit')){
    const {order,detail}=created.get(v.id);
    return {order:{id:order.id,updatedAt:order.updatedAt,discountCodes:[],shippingLines:page([]),lineItems:page([detail])}};
   }
   return m.query(q,v);
  };
  const run={query,fetcher,confirmed:true};
  const preview=()=>previewFullStore(conn,{selected:['orders']},{query,fetcher,authorized:true});
  const firstPreview=await preview();
  const priorAt='2026-09-27T00:00:00.000Z';
  if(afterPage||atCompletion){
   const prior={origin:conn.url,destination:shop.myshopifyDomain,startedAt:priorAt,demo:false,state:'complete',
    modules:[{entity:'orders',total:0,processed:0,state:'complete'}]};
   const ledger=await openRunLedger(query,firstPreview,prior);
   await ledger.checkpoint(prior,{finish:true});
  }
  const first=await executeFullStore(firstPreview,conn,{...run,
   stop:()=>afterPage?pageCommitted:!atCompletion&&created.size===1,
   checkpoint:checkpoint=>{
    if(afterPage&&checkpoint.modules[0].nextPage===nextPage)pageCommitted=true;
    if(atCompletion&&checkpoint.modules[0].state==='complete')created.get('gid://shopify/Order/1').order.currentTotalPriceSet=money('2.00');
   }});
  assert.ok(variationReads>=2,'write confirmation must independently recheck the source variants');
  if(mode==='drift before first write'){
   assert.equal(first.state,'interrupted');assert.equal(created.size,0);return;
  }
  if(atCompletion){
   assert.equal(first.state,'interrupted');assert.equal(creationCount,2);
   assert.equal(first.modules[0].state,'interrupted');
   assert.equal((await readRunLedger(query)).value.watermarks.orders.at,priorAt);
   return;
  }
  if(afterPage){
   assert.equal(first.state,'paused');assert.equal(creationCount,written);
   assert.equal(first.modules[0].review,Number(mixed));
   const {value:paused}=await readRunLedger(query);
   assert.equal(paused.report.modules[0].nextPage,nextPage);
   const firstShopifyId='gid://shopify/Order/1';
   if(mode.startsWith('deleted'))created.delete(firstShopifyId);
   if(mode.startsWith('total changed'))created.get(firstShopifyId).order.currentTotalPriceSet=money('2.00');
   if(mode.startsWith('earlier source page'))orders[0].date_modified_gmt='2020-01-02T01:00:01';
   const second=await executeFullStore(await preview(),conn,{...run,resume:true});
   if(mode.startsWith('unchanged')){
    assert.equal(second.state,mixed?'review':'complete');assert.equal(creationCount,written+1);
    if(mixed)assert.equal((await readRunLedger(query)).value.watermarks.orders.at,priorAt);
   }else{
    assert.equal(second.state,'interrupted');assert.equal(creationCount,written);
    const {value:stopped}=await readRunLedger(query);
    assert.equal(stopped.report.modules[0].nextPage,nextPage);
    assert.equal(stopped.watermarks.orders.at,priorAt);
   }
   return;
  }
  assert.equal(first.state,'paused');assert.equal(created.size,1);
  const saved=(await readRunLedger(query)).value.report.modules[0];
  assert.equal(saved.nextPage,1);
  assert.match(saved.pageFingerprint,/^[0-9a-f]{64}$/);
  assert.match(saved.pageDependencyFingerprint,/^[0-9a-f]{64}$/);
  resumed=true;
  const second=await executeFullStore(await preview(),conn,{...run,resume:true});
  if(mode==='drift while paused'){
   assert.equal(second.state,'interrupted');assert.equal(created.size,1);
   const pending=(await readRunLedger(query)).value.report.modules[0];
   assert.equal(pending.pageFingerprint,saved.pageFingerprint);
   assert.equal(pending.pageDependencyFingerprint,saved.pageDependencyFingerprint);
  }else{
   assert.equal(second.state,'complete');assert.equal(created.size,2);
   assert.equal(second.modules[0].created,2);
   assert.equal((await readRunLedger(query)).value.report.modules[0].pageDependencyFingerprint,undefined);
  }
 });
});
test('App Home build flags retain the settled Shopify order check',()=>{
 const flags=`Object.assign(globalThis,{
  STORECLONE_PRODUCTION:true,STORECLONE_APP_HOME:true,STORECLONE_AUDIT_ONLY:false,
  STORECLONE_ORDER_AUDIT:false,STORECLONE_TARGETED_PRODUCT_LINKS:false,STORECLONE_SINGLE_PAGE:false
 });`;
 const output=execFileSync(process.execPath,[
  '--import',new URL('./helpers/hosted-runtime.mjs',import.meta.url).href,
  '--import','data:text/javascript,'+encodeURIComponent(flags),
  '--test','--test-reporter=tap','--test-name-pattern=historical order resumes recheck',fileURLToPath(import.meta.url),
 ],{encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined}});
 assert.match(output,/^\s*ok \d+ - unchanged after a committed page/m);
});
test('incremental preview checks the first full source page and rejects same-count drift before writes',async()=>{
 const m=target();
 const config={selected:['customers','orders'],modifiedAfter,modifiedBefore};
 const query=(q,v)=>q.startsWith('query HistoryPermissions')
  ?{shop,currentAppInstallation:{accessScopes:['write_customers','write_orders','read_all_orders'].map(handle=>({handle}))}}
  :m.query(q,v);
 const first=windowItem(1),second=windowItem(2),older=windowItem(3,'2026-09-27T23:59:59'),later=windowItem(4,'2026-09-29T00:00:01');
 const options={query,authorized:true};
 const blocked=await previewFullStore(conn,config,{...options,fetcher:datedSource('orders',[first,windowItem(2,'2026-02-30T01:00:00')])});
 assert.match(blocked.counts.find(row=>row.entity==='orders').reason,/changed|window/i);
 const requests=[],statuses=[];
 const clean=await previewFullStore(conn,config,{...options,fetcher:datedSource('orders',[first,second,older,later],requests),
  progress:message=>statuses.push(message)});
 assert.deepEqual(statuses.slice(-2),['Checking Historical orders','Checking WooCommerce order pages 1 / 1']);
 const count=clean.counts.find(row=>row.entity==='orders');
 assert.equal(count.total,2);
 assert.match(count.firstSourceFingerprint,/^[a-f0-9]{64}$/);
 assert.match(count.windowFingerprint,/^[a-f0-9]{64}$/);
 const anchor={page:1,per:1,fields:'id,date_modified_gmt',include:undefined,descending:true};
 assert.deepEqual(requests,[anchor,{page:1,per:100,fields:'id,date_modified_gmt',include:undefined},anchor,{page:1,per:2,fields:null,include:[1,2]}]);
 await assert.rejects(executeFullStore(clean,conn,{query,confirmed:true,fetcher:datedSource('orders',[first,windowItem(3),later])}),/changed|drift/i);
 assert.equal(m.writes,0);
});
test('Full Store rejects a changed second order-window page before any mutation',async()=>{
 const m=target(),rows=Array.from({length:102},(_,i)=>windowItem(i+1));
 let allowJournal=false;
 const query=(q,v)=>{
  if(q.startsWith('mutation'))assert.ok(allowJournal&&q.startsWith('mutation WriteAppField'),'drift must stop before the run journal or order mutations');
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}};
  return m.query(q,v);
 };
 const config={selected:['orders_audit'],modifiedAfter,modifiedBefore};
 const p=await previewFullStore(conn,config,{query,fetcher:datedSource('orders',rows),authorized:true});
 assert.equal(p.counts[0].total,102);
 assert.match(p.counts[0].windowFingerprint,/^[a-f0-9]{64}$/);
 for(const changed of [[...rows.slice(0,-1),windowItem(103)],rows.slice(0,-1)]){
  await assert.rejects(executeFullStore(p,conn,{query,confirmed:true,fetcher:datedSource('orders',changed)}),/changed|drift/i);
 }
 let pause=false;
 allowJournal=true;
 const paused=await executeFullStore(p,conn,{query,confirmed:true,fetcher:datedSource('orders',rows),onExport:async()=>true,
  stop:()=>pause,checkpoint:r=>{if(r.modules[0].nextPage===2)pause=true}});
 assert.equal(paused.state,'paused');
 assert.equal(paused.modules[0].processed,100);
 allowJournal=false;
 const shifted=datedSource('orders',[...rows.slice(0,-1),windowItem(103)]);
 const newer=await previewFullStore(conn,config,{query,fetcher:shifted,authorized:true});
 assert.equal(newer.counts[0].total,p.counts[0].total);
 assert.equal(newer.counts[0].firstSourceFingerprint,p.counts[0].firstSourceFingerprint);
 assert.notEqual(newer.counts[0].windowFingerprint,p.counts[0].windowFingerprint);
 await assert.rejects(executeFullStore(newer,conn,{query,fetcher:shifted,confirmed:true,resume:true}),/checkpoint|resume|changed/i);
 assert.equal(m.writes,0);
});
test('Additional pins exact order IDs and dates on page two and before confirmation',async()=>{
 const m=target(),rows=Array.from({length:102},(_,i)=>windowItem(i+1));
 const query=(q,v)=>{
  assert.ok(!q.startsWith('mutation'),'source drift must stop before the run journal or order mutations');
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['write_customers','write_orders','read_all_orders'].map(handle=>({handle}))}};
  return m.query(q,v);
 };
 const requests=[];
 const options={entity:'orders',page:2,authorized:true,crossCheck:true,options:{modifiedAfter,modifiedBefore}};
 const preview=await scanAdditional(conn,options,query,datedSource('orders',rows,requests));
 assert.equal(preview.total,102);
 assert.equal(preview.records.length,2);
 assert.deepEqual(requests.at(-1),{page:1,per:2,fields:null,include:[101,102]});
 for(const drift of [[...rows.slice(0,-1),windowItem(102,'2026-09-28T01:00:01')],rows.slice(0,-1)]){
  const fetcher=datedSource('orders',rows,[],drift);
  await assert.rejects(scanAdditional(conn,options,query,fetcher),/changed|drift/i);
  await assert.rejects(executeAdditional(preview,{query,confirmed:true,sourceConnection:conn,fetcher}),/changed|drift/i);
 }
 assert.equal(m.writes,0);
});
test('a new order candidate found by the final census preserves the prior watermark',async()=>{
 const priorWatermark='2026-09-28T00:30:00.000Z';
 for(const drift of [false,true]){
  const m=target();
  let processed=false;
  const query=(q,v)=>{
   if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}};
   return m.query(q,v);
  };
  const fetcher=(url,options)=>datedSource('orders',[windowItem(1,drift&&processed?'2026-09-28T02:00:00':'2026-09-27T01:00:00')])(url,options);
  const input={selected:['orders_audit'],modifiedAfter,modifiedBefore};
  const preview=await previewFullStore(conn,input,{query,fetcher,authorized:true});
  assert.equal(preview.counts[0].total,0);
  const prior={origin:conn.url,destination:shop.myshopifyDomain,startedAt:priorWatermark,demo:false,state:'complete',
   modules:[{entity:'orders_audit',total:0,processed:0,verified:0,state:'complete'}]};
  const ledger=await openRunLedger(query,{...preview,config:{...preview.config,window:{}}},prior);
  await ledger.checkpoint(prior,{finish:true});
  assert.equal((await readRunLedger(query)).value.watermarks.orders_audit.at,priorWatermark);
  const sourceChecks=[];
  const result=await executeFullStore(preview,conn,{query,fetcher,confirmed:true,
   onSourceProgress:message=>sourceChecks.push([processed,message]),checkpoint:r=>{if(r.modules[0].nextPage===2)processed=true}});
  const saved=(await readRunLedger(query)).value;
  assert.deepEqual(sourceChecks,[false,true].map(later=>[later,'Checking WooCommerce order pages 1 / 1']));
  assert.equal(processed,true);
  assert.equal(m.writes,0);
  assert.equal(result.state,drift?'interrupted':'complete');
  assert.equal(saved.watermarks.orders_audit.at,drift?priorWatermark:new Date(modifiedBefore).toISOString());
  assert.equal(saved.report.modules[0].previousPageFingerprint,preview.counts[0].firstSourceFingerprint);
  assert.equal(saved.fingerprint,await previewFingerprint(preview));
 }
});
for(const drift of [false,true])test(`a verified financial audit ${drift?'withholds a checkpoint after earlier-page drift':'checkpoints two unchanged pages'}`,async()=>{
 const m=target(),page=nodes=>({nodes,pageInfo:{hasNextPage:false}}),money=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
 const rows=Array.from({length:101},(_,i)=>({
  ...windowItem(i+1,'2020-01-02T01:00:00'),number:String(i+1),status:'pending',currency:'BDT',customer_id:0,
  date_created_gmt:'2020-01-01T01:00:00',total:'1.00',total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00',
  line_items:[{name:'Synthetic item',quantity:1,total:'1.00',subtotal:'1.00',total_tax:'0.00'}],
 }));
 const orders=[],details=new Map();
 for(const row of rows){
  const tag='scwoo-'+(await fingerprint([conn.url,'orders',row.id])).slice(0,48);
  const {input,lineItems:[line]}=normalizeOrder(row,tag,'BDT',{terminal:true});
  const id='gid://shopify/Order/'+row.id,updatedAt=modifiedBefore;
  orders.push({id,updatedAt,tags:[tag],sourceIdentifier:tag,processedAt:input.processedAt,customer:null,cancelledAt:null,
   currencyCode:'BDT',presentmentCurrencyCode:'BDT',displayFinancialStatus:'PENDING',displayFulfillmentStatus:'UNFULFILLED',
   customAttributes:input.customAttributes,totalPriceSet:money('1.00'),currentTotalPriceSet:money('1.00'),
   totalTaxSet:money('0.00'),currentTotalTaxSet:money('0.00'),totalReceivedSet:money('0.00'),
   totalRefundedSet:money('0.00'),netPaymentSet:money('0.00'),transactions:[],transactionsCount:{count:0,precision:'EXACT'},
   refunds:[],lineItems:page([{variant:null}])});
  details.set(id,{id,updatedAt,discountCodes:[],shippingLines:page([]),lineItems:page([{
   title:line.title,quantity:1,currentQuantity:1,variant:null,originalTotalSet:money('1.00'),discountAllocations:[],taxLines:[],
   customAttributes:historicalLineProperties(line).map(({name:key,value})=>({key,value})),
  }])});
 }
 const query=(q,v)=>{
  const index=shopifyOrderIndexFixture(q,v,shop,orders);
  if(index)return index;
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}};
  if(q.startsWith('query OrderDuplicateIdentity'))return {orders:page(orders.filter(order=>v.q.includes(order.sourceIdentifier)))};
  if(q.startsWith('query ImportedOrderMoney'))return {order:orders.find(order=>order.id===v.id)};
  if(q.startsWith('query OrderLineAudit'))return {order:details.get(v.id)};
  return m.query(q,v);
 };
 const reads=[],exports=[];
 const fetcher=datedSource('orders',rows,reads);
 const preview=await previewFullStore(conn,{selected:['orders_audit']},{query,fetcher,authorized:true});
 const result=await executeFullStore(preview,conn,{query,fetcher,confirmed:true,onExport:async part=>{
  exports.push(part.page);
  if(drift&&part.page===2)rows[0].customer_note='Changed after the first page was verified';
  return true;
 }});
 assert.deepEqual(exports,[1,2]);
 assert.equal(result.modules[0].verified,101);
 assert.equal(result.state,drift?'interrupted':'complete');
 assert.equal((await readRunLedger(query)).value.watermarks.orders_audit?.at,drift?undefined:result.startedAt);
 assert.equal(m.writes,0);
});
test('a pause after the last order audit page preserves the prior watermark',async()=>{
 const m=target(),fetcher=datedSource('orders',[]),priorWatermark='2026-09-28T00:30:00.000Z';
 const query=(q,v)=>q.startsWith('query HistoryPermissions')
  ?{shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}}:m.query(q,v);
 const preview=await previewFullStore(conn,{selected:['orders_audit'],modifiedAfter,modifiedBefore},{query,fetcher,authorized:true});
 const prior={origin:conn.url,destination:shop.myshopifyDomain,startedAt:priorWatermark,demo:false,state:'complete',
  modules:[{entity:'orders_audit',total:0,processed:0,verified:0,state:'complete'}]};
 const ledger=await openRunLedger(query,{...preview,config:{...preview.config,window:{}}},prior);
 await ledger.checkpoint(prior,{finish:true});
 let pause=false;
 const result=await executeFullStore(preview,conn,{query,fetcher,confirmed:true,stop:()=>pause,
  checkpoint:r=>{if(r.modules[0].state==='complete')pause=true}});
 assert.equal(result.state,'paused');
 assert.equal((await readRunLedger(query)).value.watermarks.orders_audit.at,priorWatermark);
});
test('resuming a settled order audit checks the last page for same-second source changes',async()=>{
 const m=target(),row={...windowItem(1),total:'1.00'},priorWatermark='2026-09-28T00:30:00.000Z';
 const query=(q,v)=>q.startsWith('query HistoryPermissions')
  ?{shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}}:m.query(q,v);
 const fetcher=datedSource('orders',[row]),input={selected:['orders_audit'],modifiedAfter,modifiedBefore};
 const preview=()=>previewFullStore(conn,input,{query,fetcher,authorized:true});
 const original=await preview();
 const prior={origin:conn.url,destination:shop.myshopifyDomain,startedAt:priorWatermark,demo:false,state:'complete',
  modules:[{entity:'orders_audit',total:0,processed:0,verified:0,state:'complete'}]};
 const ledger=await openRunLedger(query,{...original,config:{...original.config,window:{}}},prior);
 await ledger.checkpoint(prior,{finish:true});
 const settled={...prior,state:'paused',modules:[{...prior.modules[0],total:1,processed:1,verified:1,exported:1,
  nextPage:2,previousPageFingerprint:original.counts[0].firstSourceFingerprint}]};
 const paused=await openRunLedger(query,original,settled);
 await paused.checkpoint(settled,{finish:true});
 row.total='9.00';
 const fresh=await preview();
 assert.equal(fresh.counts[0].windowFingerprint,original.counts[0].windowFingerprint);
 assert.notEqual(fresh.counts[0].firstSourceFingerprint,original.counts[0].firstSourceFingerprint);
 const result=await executeFullStore(fresh,conn,{query,fetcher,confirmed:true,resume:true});
 assert.equal(result.state,'interrupted');
 assert.equal((await readRunLedger(query)).value.watermarks.orders_audit.at,priorWatermark);
 assert.equal(m.writes,0);
});
for(const legacy of [false,true])test(`final cutover audits older orders when resuming with ${legacy?'legacy page proof':'a rolling source proof'}`,async()=>{
 const m=target(),input={selected:['orders_audit'],modifiedAfter,modifiedBefore};
 const orders=Array.from({length:101},(_,i)=>({id:i+1,number:String(i+1),status:'pending',currency:'BDT',
  date_created_gmt:'2020-01-01T01:00:00',date_modified_gmt:i===100?'2026-09-28T01:00:00':'2020-01-01T01:00:00',
  total:'1.00',total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00',
  line_items:[{name:'Synthetic item',quantity:1,total:'1.00',subtotal:'1.00',total_tax:'0.00'}]}));
 const requests=[];
 const fetcher=datedSource('orders',orders,requests);
 const query=(q,v)=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}};
  if(q.startsWith('query OrderDuplicateIdentity')||q.startsWith('query OrderDuplicateLegacy'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(legacy&&q.startsWith('mutation WriteAppField')&&v.fields[0].key==='full_run_v2'){
   const [field]=v.fields,value=JSON.parse(field.value);
   if(value.report.state==='paused'){
    delete value.report.modules[0].orderSourceFingerprint;
    return m.query(q,{fields:[{...field,value:JSON.stringify(value)}]});
   }
  }
  return m.query(q,v);
 };
 const options={query,fetcher,authorized:true};
 const ordinary=await previewFullStore(conn,input,options);
 assert.equal(ordinary.counts[0].total,1);
 assert.deepEqual(requests.at(-1).include,[101]);
 requests.length=0;
 const preview=()=>previewFullStore(conn,{...input,cutover:true},options);
 const p=await preview();assert.equal(p.counts[0].total,101);
 const pages=[];let pause=false;
 const run={query,fetcher,confirmed:true,onExport:async part=>{pages.push([part.page,part.records]);return true}};
 const first=await executeFullStore(p,conn,{...run,stop:()=>pause,checkpoint:r=>{if(r.modules[0].nextPage===2)pause=true}});
 assert.equal(first.state,'paused');
 const saved=(await readRunLedger(query)).value;
 assert.equal(saved.settings.cutover,true);
 assert.equal(Boolean(saved.report.modules[0].orderSourceFingerprint),!legacy);
 const finished=await executeFullStore(await preview(),conn,{...run,resume:true});
 assert.deepEqual(pages,legacy?[[1,100],[1,100],[2,1]]:[[1,100],[2,1]]);
 assert.ok(requests.every(r=>!r.fields&&!r.include));
 assert.ok(requests.some(r=>r.page===2));
 assert.equal(finished.state,'review');
 assert.equal(finished.modules[0].review,101);
 assert.equal((await readRunLedger(query)).value.watermarks.orders_audit,undefined);
 assert.equal(m.writes,0);
});
test('Full Store order audit holds changed source or Shopify evidence before completion',async t=>{
 for(const mode of ['Shopify during export','WooCommerce during export','Shopify between resumed pages','Shopify during final WooCommerce census'])await t.test(mode,async()=>{
  const m=target(),resume=mode==='Shopify between resumed pages',duringCensus=mode==='Shopify during final WooCommerce census';
  const rows=Array.from({length:resume?101:1},(_,i)=>({
   ...windowItem(i+1),number:String(i+1),status:'pending',currency:'BDT',customer_id:0,date_created_gmt:'2026-09-28T01:00:00',
   total:'1.00',total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00',
   line_items:[{name:'Synthetic item',quantity:1,total:'1.00',subtotal:'1.00',total_tax:'0.00'}],
  }));
  const money={shopMoney:{amount:'2.00',currencyCode:'BDT'}};
  const native={id:'gid://shopify/Order/1',updatedAt:modifiedAfter,processedAt:modifiedAfter,totalPriceSet:money,currentTotalPriceSet:money};
  const query=(q,v)=>{
   const index=shopifyOrderIndexFixture(q,v,shop,[native]);
   if(index)return index;
   if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}};
   if(q.startsWith('query OrderDuplicateIdentity')||q.startsWith('query OrderDuplicateLegacy'))return {orders:{nodes:[],pageInfo:{hasNextPage:false}}};
   return m.query(q,v);
  };
  const exports=[],readSource=datedSource('orders',rows);
  const fetcher=(url,options)=>{
   if(duringCensus&&exports.length&&new URL(url).searchParams.has('_fields'))native.updatedAt=modifiedBefore;
   return readSource(url,options);
  };
  const input={selected:['orders_audit'],...(duringCensus?{modifiedAfter,modifiedBefore}:{})};
  const preview=()=>previewFullStore(conn,input,{query,fetcher,authorized:true});
  let pause=false;
  const options={query,fetcher,confirmed:true,onExport:async part=>{
   exports.push(part.page);
   if(mode==='Shopify during export')native.updatedAt=modifiedBefore;
   if(mode==='WooCommerce during export')rows[0].total='9.00';
   return true;
  }};
  let result=await executeFullStore(await preview(),conn,{...options,stop:()=>pause,checkpoint:r=>{if(resume&&r.modules[0].nextPage===2)pause=true}});
  if(resume){
   assert.equal(result.state,'paused');
   const saved=(await readRunLedger(query)).value.report.modules[0];
   assert.match(saved.orderAuditFingerprint,/^[0-9a-f]{64}$/);
   native.updatedAt=modifiedBefore;
   result=await executeFullStore(await preview(),conn,{...options,resume:true});
  }
  assert.equal(result.state,'interrupted');
  assert.deepEqual(exports,[1]);
  assert.equal(result.modules[0].processed,resume?100:duringCensus?1:0);
  assert.equal(result.modules[0].nextPage,resume||duringCensus?2:1);
  assert.equal((await readRunLedger(query)).value.watermarks.orders_audit,undefined);
  assert.equal(m.writes,0);
 });
});
test('catalog verification distinguishes identity-only from actual price and media verification',async()=>{
 const id='gid://shopify/Product/1',row={input:{title:'Item',status:'DRAFT',tags:['a'],variants:[{price:'10.00',optionValues:[{optionName:'Title',name:'Default Title'}],inventoryItem:{sku:'S1',tracked:false}}],files:[{originalSource:'https://source.example.com/image.jpg'}]}};
 const query=async(q)=>q.startsWith('query FullProductAudit')?{product:{id,title:'Item',status:'DRAFT',tags:['a'],variants:{nodes:[{price:'9.00',sku:'S1',selectedOptions:[{name:'Title',value:'Default Title'}],inventoryItem:{tracked:false}}],pageInfo:{hasNextPage:false}}}}:{product:{media:{nodes:[{status:'PROCESSING',mediaContentType:'IMAGE'}],pageInfo:{hasNextPage:false}}}};
 assert.deepEqual(await auditProduct({},id,query),{identityOnly:true});
 assert.deepEqual((await auditProduct(row,id,query)).issues,['variant price differs','product media not all ready']);
 const result=await auditCollection({input:{title:'Collection',descriptionHtml:''}},'gid://shopify/Collection/1',[id],async()=>({collection:{id:'gid://shopify/Collection/1',title:'Collection',descriptionHtml:'',products:{nodes:[],pageInfo:{hasNextPage:false}}}}));
 assert.deepEqual(result.issues,['collection membership differs']);
});
