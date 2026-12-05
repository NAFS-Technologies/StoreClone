import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional, readHistoryLock, scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const origin='https://woo.example.com';
const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const gid=(kind,id)=>'gid://shopify/'+kind+'/'+id;
const category={id:13763,slug:'hair-serum',name:'Hair Serum',description:'<p>Care</p>'};
const options={linkedCollectionMembers:true,categorySlug:category.slug,categoryId:category.id,createMissingUnpublished:true};
const member=(id,term=category)=>({id,slug:'woo-'+id,status:'publish',categories:[term]});
const owner=id=>({id:gid('Product',id),handle:'shop-'+id,title:'Product '+id,metafield:identity('woo:'+id)});
const identity=key=>({value:JSON.stringify([origin,key])});
const categoryIdentity=identity('woo:category:'+category.id);
const nativeId=gid('Collection',13763);
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});

function fixture(){
 const duplicate={...category,id:14500,slug:'hair-serum-hair-care-skin-care'};
 const terms=[{...category},duplicate],source=[member(1),member(2,duplicate)];
 const products=[owner(1),owner(2)],collections=[],requests=[],writes=[],claims=[];
 let lock=null,digest=0;
 const model={terms,source,products,collections,requests,writes,claims};
 const fetcher=async(url,{cache})=>{
  const u=new URL(url),path=u.pathname.split('/wp-json/wc/v3/')[1],params=u.searchParams;
  requests.push({path,params:Object.fromEntries(params),cache});
  const rows=path==='products/categories'?terms.filter(term=>term.slug===params.get('slug')):
    path==='products'?source.filter(product=>product.categories.some(row=>String(row.id)===params.get('category'))):assert.fail('Unexpected Woo route '+path);
  return new Response(JSON.stringify(rows),{headers:{'x-wp-total':String(rows.length),'x-wp-totalpages':String(Math.ceil(rows.length/100))}});
 };
 const query=async(document,variables)=>{
  if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[
   {handle:'write_products'},...(!model.publicationScopeMissing?[{handle:'read_publications'}]:[]),
  ]}};
  if(document.startsWith('query Destination'))return {shop};
  if(document.startsWith('query ProductHandles'))return {products:page(products)};
  if(document.startsWith('query CollectionHandles')){
   model.beforeCollectionRead?.();
   return {collections:page(collections)};
  }
  if(document.startsWith('query StoreCloneCollectionMembers'))return {nodes:variables.ids.map(id=>products.find(product=>product.id===id)??null)};
  if(document.startsWith('query MappedCollectionMembers'))return {collection:collections.find(row=>row.id===variables.id)??null};
  if(document.startsWith('query ExactCategoryUnpublished')){
   assert.deepEqual(variables,{id:nativeId});
   assert.match(document,/resourcePublicationsCount\(onlyPublished:false\)\{count precision\}/);
   if(model.publicationDenied)throw Error('Shopify denied the exact publication proof.');
   const row=collections.find(row=>row.id===variables.id);
   return {shop,collection:row?{id:row.id,updatedAt:model.publicationRevision??row.updatedAt,
    resourcePublicationsCount:row.resourcePublicationsCount}:null};
  }
  if(document.startsWith('query ReadAppField'))return {currentAppInstallation:{id:gid('AppInstallation',1),metafield:lock}};
  if(document.startsWith('mutation WriteAppField')){
   const {value,compareDigest}=variables.fields[0];
   assert.equal(compareDigest,lock?.compareDigest??null);
   const {pending}=JSON.parse(value);
   if(pending){claims.push(pending);model.afterClaim?.();}
   lock={value,compareDigest:String(++digest)};
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(document.startsWith('mutation CreateCollection')){
   const {collection}=variables;
   writes.push(collection);
   assert.deepEqual(Object.keys(collection).sort(),['descriptionHtml','handle','metafields','sources','title']);
   assert.deepEqual(collection.metafields,[{namespace:'$app',key:'storeclone_source_identity',type:'json',...categoryIdentity}]);
   const ids=collection.sources.flatMap(({source})=>source.inclusion.selections.map(row=>row.productId));
   collections.push({id:nativeId,handle:collection.handle,title:collection.title,descriptionHtml:collection.descriptionHtml,
    updatedAt:'same',metafield:categoryIdentity,products:page(ids.map(id=>({id}))),
    resourcePublicationsCount:{count:0,precision:'EXACT'}});
   model.afterWrite?.();
   return {collectionCreate:{collection:{id:nativeId,handle:collection.handle},userErrors:[]}};
  }
  assert.fail('Unexpected Shopify operation '+document.split(/[({]/)[0]);
 };
 return Object.assign(model,{
  scan:(selection=options)=>scanAdditional(conn,{entity:'collection_merge',authorized:true,options:selection},query,fetcher),
  execute:(plan,confirmed=true)=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed}),
  pending:async()=>(await readHistoryLock(query)).pending,
 });
}

test('exact category creates only its verified unpublished collection and the same preview replays with zero writes',async()=>{
 const m=fixture(),plan=await m.scan();
 assert.equal(plan.records[0].categoryId,13763);
 assert.equal(plan.records[0].collectionMembers.length,1);
 assert.deepEqual(plan.records[0].collectionMembers.map(({sourceId,shopifyId,state})=>[sourceId,shopifyId,state]),[[1,gid('Product',1),'add']]);
 assert.deepEqual(m.requests.map(({path,cache,params})=>[path,cache,params.slug||params.category]),[
  ['products/categories','no-store','hair-serum'],['products','no-store','13763'],
 ]);
 assert.deepEqual(m.writes,[]);
 await assert.rejects(m.execute(plan,false),/confirm/i);
 assert.deepEqual(await m.execute(plan),[{position:1,status:'created',id:nativeId}]);
 assert.deepEqual(await m.execute(plan),[{position:1,status:'skipped'}]);
 const replay=await m.scan();
 assert.equal(replay.records[0].skip,true);
 assert.equal(replay.records[0].payload.row.existingId,nativeId);
 assert.deepEqual(await m.execute(replay),[{position:1,status:'skipped'}]);
 assert.equal(m.writes.length,1);
 assert.equal(m.claims.length,1);
 assert.equal(await m.pending(),null);
});

test('exact category rejects a wrong term ID and holds unmapped members, existing title, handle, or marker conflicts',async t=>{
 await t.test('wrong term ID',async()=>{
  const m=fixture();
  await assert.rejects(m.scan({...options,categoryId:14500}),/mapping|term/i);
  assert.equal(m.writes.length,0);
 });
 for(const [label,change] of [
  ['missing product owner',m=>m.products.shift()],
  ['duplicate product marker',m=>m.products[1].metafield=m.products[0].metafield],
  ['destination title',m=>m.collections.push({id:gid('Collection',2),handle:'other',title:'Hair Serum',metafield:null})],
  ['destination handle',m=>m.collections.push({id:gid('Collection',2),handle:category.slug,title:'Other',metafield:null})],
  ['wrong marker handle',m=>m.collections.push({id:gid('Collection',2),handle:'other',title:'Other',metafield:categoryIdentity})],
 ]){
  await t.test(label,async()=>{
   const m=fixture();change(m);
   assert.ok((await m.scan()).records[0].issue);
   assert.equal(m.claims.length,0);
   assert.equal(m.writes.length,0);
  });
 }
});

test('exact category checks approved membership and destination collisions under the claim',async t=>{
 for(const [label,change] of [
  ['source member change',m=>m.source.push(member(2))],
  ['destination collision',m=>m.collections.push({id:gid('Collection',2),handle:'other',title:'Hair Serum',metafield:null})],
 ]){
  await t.test(label,async()=>{
   const m=fixture(),plan=await m.scan();
   m.afterClaim=()=>change(m);
   assert.deepEqual((await m.execute(plan)).map(row=>row.status),['review']);
   assert.equal(m.writes.length,0);
  });
 }
});

test('an uncertain or mispublished exact category stays claimed and never resubmits',async t=>{
 for(const [label,change] of [
  ['lost response',()=>{throw Error('Lost Shopify response');}],
  ['other-channel or scheduled publication',m=>{m.collections[0].resourcePublicationsCount.count=1;}],
  ['imprecise publication count',m=>{m.collections[0].resourcePublicationsCount.precision='AT_LEAST';}],
  ['absent publication count',m=>{m.collections[0].resourcePublicationsCount=null;}],
  ['denied publication count',m=>{m.publicationDenied=true;}],
  ['publication read revision changed',m=>{m.publicationRevision='different';}],
  ['wrong members',m=>{m.collections[0].products=page([]);}],
 ]){
  await t.test(label,async()=>{
   const m=fixture(),plan=await m.scan();
   m.afterWrite=()=>change(m);
   assert.deepEqual((await m.execute(plan)).map(row=>row.status),['review']);
   assert.equal(m.writes.length,1);
   assert.ok(await m.pending());
   await assert.rejects(m.execute(plan));
   assert.equal(m.writes.length,1);
  });
 }
});

test('the exact category replay requires existing all-channel publication proof',async t=>{
 for(const [label,change] of [
  ['scheduled or other channel',m=>{m.collections[0].resourcePublicationsCount.count=1;}],
  ['imprecise count',m=>{m.collections[0].resourcePublicationsCount.precision='AT_LEAST';}],
  ['missing count',m=>{delete m.collections[0].resourcePublicationsCount;}],
  ['permission denied',m=>{m.publicationDenied=true;}],
  ['revision changed',m=>{m.publicationRevision='different';}],
 ]){
  await t.test(label,async()=>{
   const m=fixture(),plan=await m.scan();
   assert.deepEqual(await m.execute(plan),[{position:1,status:'created',id:nativeId}]);
   change(m);
   assert.ok((await m.scan()).records[0].issue);
   await assert.rejects(m.execute(plan));
   assert.equal(m.writes.length,1);
   assert.equal(m.claims.length,1);
   assert.equal(await m.pending(),null);
  });
 }
});

test('exact category requires read_publications before source preview, claim and collection write',async()=>{
 const m=fixture();
 m.publicationScopeMissing=true;
 await assert.rejects(m.scan(),/read_publications/);
 assert.equal(m.requests.length,0);
 assert.equal(m.claims.length,0);
 m.publicationScopeMissing=false;
 const plan=await m.scan();
 m.publicationScopeMissing=true;
 await assert.rejects(m.execute(plan),/read_publications/);
 assert.equal(m.claims.length,0);
 assert.equal(m.writes.length,0);

 m.publicationScopeMissing=false;
 m.beforeCollectionRead=()=>{m.publicationScopeMissing=true;};
 await assert.rejects(m.execute(plan),/read_publications/);
 assert.equal(m.claims.length,0);
 assert.equal(m.writes.length,0);

 m.beforeCollectionRead=null;
 m.publicationScopeMissing=false;
 m.afterClaim=()=>{m.publicationScopeMissing=true;};
 const [held]=await m.execute(plan);
 assert.equal(held.status,'review');
 assert.match(held.reason,/read_publications/);
 assert.equal(m.claims.length,1);
 assert.equal(m.writes.length,0);
 assert.equal(await m.pending(),null);
});
