import assert from 'node:assert/strict';
import test from 'node:test';
import {clearHistoryLock, executeAdditional, scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const origin='https://woo.example.com';
const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const gid=(kind,id)=>`gid://shopify/${kind}/${id}`;
const [present,addition,extra]=[1,2,4].map(id=>gid('Product',id));
const brand={id:17,slug:'differin',name:'Differin'};
const brandId=gid('Collection',17),categoryId=gid('Collection',8);
const identity=key=>({value:JSON.stringify([origin,key])});
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const sourceProduct=id=>({id,slug:'woo-product-'+id,status:'publish',brands:[brand]});
const options={categorySlug:'differin',collectionTermType:'brand',linkedCollectionMembers:true};

function fixture(){
 const category={id:8,slug:brand.slug,name:brand.name};
 const products=new Map([present,addition,extra].map(id=>[id,{id,handle:'shopify-product-'+id.split('/').at(-1),metafield:identity('woo:'+id.split('/').at(-1))}]));
 const collections=new Map([[brandId,{id:brandId,handle:'brand-differin',title:brand.name,metafield:identity('woo:brand:17')}],
  [categoryId,{id:categoryId,handle:brand.slug,title:brand.name,metafield:identity('woo:category:8')}]]);
 const members=[present,extra],writes=[],requests=[],claims=[];
 const source={terms:[brand],rows:[1,2,3].map(sourceProduct),headers:{}};
 let lock=null,digest=0;
 const m={collections,members,writes,requests,source,claims};
 const fetcher=async(url,{cache})=>{
  const u=new URL(url),path=u.pathname.replace('/wp-json/wc/v3/',''),params=Object.fromEntries(u.searchParams);
  requests.push({path,params,cache});
  let rows;
  if(path==='products/brands')rows=source.terms;
  else if(path==='products/categories')rows=[category];
  else if(path==='products')rows=params.category?source.rows.map(row=>({...row,categories:[category]})):source.rows;
  else assert.fail('Unexpected Woo path '+path);
  const body=rows.slice((Number(params.page)-1)*100,Number(params.page)*100);
  return new Response(JSON.stringify(body),{headers:{'x-wp-total':String(rows.length),'x-wp-totalpages':String(Math.ceil(rows.length/100)),...source.headers[path]}});
 };
 const query=async(document,variables)=>{
  if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_products'}]}};
  if(document.startsWith('query Destination'))return {shop};
  if(document.startsWith('query ProductHandles'))return {products:page([...products.values()])};
  if(document.startsWith('query CollectionHandles'))return {collections:page([...collections.values()])};
  if(document.startsWith('query MappedCollectionMembers'))return {collection:{...collections.get(variables.id),updatedAt:'unchanged',products:page(members.map(id=>({id})))}};
  if(document.startsWith('query StoreCloneCollectionMembers'))return {nodes:variables.ids.map(id=>products.get(id)??collections.get(id)??null)};
  if(document.startsWith('query ReadAppField'))return {currentAppInstallation:{id:gid('AppInstallation',1),metafield:lock}};
  if(document.startsWith('mutation WriteAppField')){
   const {value,compareDigest}=variables.fields[0];
   assert.equal(compareDigest,lock?.compareDigest??null);
   if(JSON.parse(value).pending){claims.push(JSON.parse(value).pending);m.onClaim?.();}
   lock={value,compareDigest:String(++digest)};
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(document.startsWith('mutation MergeCollectionMembers')){
   const collection=variables.collection;
   assert.deepEqual(Object.keys(collection),['id','sourcesToCreate']);
   assert.equal(collection.id,brandId);
   const added=collection.sourcesToCreate.flatMap(({source})=>source.inclusion.selections.map(row=>row.productId));
   writes.push(added);
   members.push(...added);
   m.afterWrite?.();
   return {collectionUpdate:{collection:{id:brandId},job:null,userErrors:[]}};
  }
  assert.fail('Unexpected Shopify operation '+document.split(/[({]/)[0]);
 };
 return Object.assign(m,{
  scan:(selection=options)=>scanAdditional(conn,{entity:'collection_merge',authorized:true,options:selection},query,fetcher),
  execute:(plan,confirmed=true)=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed}),
  clearExpiredClaim:()=>{
   const value=JSON.parse(lock.value);
   value.pending.started=Date.now()-16*60*1000;
   lock={...lock,value:JSON.stringify(value)};
   return clearHistoryLock(query,true);
  },
 });
}

test('verified brand membership resolves the exact Woo term and adds only the confirmed Shopify members',async()=>{
 const m=fixture(),plan=await m.scan(),[record]=plan.records;
 assert.deepEqual(m.requests,[
  {path:'products/brands',params:{per_page:'100',page:'1',orderby:'id',order:'asc',slug:'differin'},cache:'no-store'},
  {path:'products',params:{per_page:'100',page:'1',orderby:'id',order:'asc',brand:'17',status:'publish',_fields:'id,slug,status,brands'},cache:'no-store'},
 ]);
 assert.deepEqual(record.payload.row,{sourceId:'woo:brand:17',existingId:brandId,handle:'brand-differin'});
 assert.deepEqual(record.collectionMembers.map(({sourceId,shopifyId,state})=>[sourceId,shopifyId,state]),[
  [1,present,'present'],[2,addition,'add'],[3,null,'unmapped'],
 ]);
 await assert.rejects(m.execute(plan,false),/confirmation/i);
 assert.deepEqual(m.writes,[]);
 assert.deepEqual(await m.execute(plan),[{position:1,status:'created',id:brandId}]);
 assert.deepEqual(await m.execute(plan),[{position:1,status:'skipped'}]);
 assert.deepEqual(m.members,[present,extra,addition]);
 assert.deepEqual(m.writes,[[addition]]);
});

test('explicit category selection preserves existing category previews',async()=>{
 const m=fixture();
 const plan=await m.scan({...options,collectionTermType:undefined});
 assert.equal(plan.records[0].payload.row.sourceId,'woo:category:8');
 assert.deepEqual(await m.scan({...options,collectionTermType:'category'}),{...plan,options:{...plan.options,collectionTermType:'category'}});
});

test('a completed collection confirmation cannot restore a removed member',async()=>{
 const m=fixture(),original=await m.scan(),otherTab=await m.scan();
 assert.deepEqual(await m.execute(original),[{position:1,status:'created',id:brandId}]);
 assert.deepEqual(await m.execute(original),[{position:1,status:'skipped'}]);

 m.members.splice(m.members.indexOf(addition),1);
 for(const plan of [structuredClone(original),otherTab])await assert.rejects(m.execute(plan),/fresh preview/i);
 assert.deepEqual(m.members,[present,extra]);
 assert.deepEqual(m.writes,[[addition]]);
 assert.equal(m.claims.length,1);

 const fresh=await m.scan();
 assert.deepEqual(await m.execute(fresh),[{position:1,status:'created',id:brandId}]);
 assert.deepEqual(m.members,[present,extra,addition]);
 assert.deepEqual(m.writes,[[addition],[addition]]);
});

test('a collection write with an uncertain response requires recovery and fresh confirmation before another write',async()=>{
 const m=fixture(),original=await m.scan();
 m.afterWrite=()=>{throw Error('Lost Shopify response');};
 assert.deepEqual(await m.execute(original),[{position:1,status:'review'}]);
 await assert.rejects(m.execute(await m.scan()),/requires reconciliation/);
 await m.clearExpiredClaim();
 assert.deepEqual(await m.execute(original),[{position:1,status:'skipped'}]);

 m.members.splice(m.members.indexOf(addition),1);
 await assert.rejects(m.execute(original),/fresh preview/i);
 assert.deepEqual(m.writes,[[addition]]);
 assert.equal(m.claims.length,1);
 m.afterWrite=null;
 assert.deepEqual(await m.execute(await m.scan()),[{position:1,status:'created',id:brandId}]);
 assert.deepEqual(m.members,[present,extra,addition]);
});

test('unsupported collection terms and brand options without verified mode fail before any service reads',async()=>{
 const read=()=>assert.fail('Unexpected service read');
 const request={entity:'collection_merge',authorized:true};
 const execution={confirmed:true,query:read,fetcher:read,sourceConnection:conn};
 for(const selection of [{...options,collectionTermType:'tag'},{...options,linkedCollectionMembers:false}]){
  await assert.rejects(scanAdditional(conn,{...request,options:selection},read,read),/source mapping or members missing/i);
  await assert.rejects(executeAdditional({...request,options:selection},execution),/source mapping or members missing/i);
 }
});

test('verified brand membership rejects a Woo response without exact published membership',async t=>{
 for(const [label,change] of [
  ['wrong term slug',s=>{s.terms=[{...brand,slug:'differin-other'}];}],
  ['ambiguous term',s=>{s.terms=[brand,{...brand,id:18}];}],
  ['invalid term id',s=>{s.terms=[{...brand,id:0}];}],
  ['nonmember',s=>{s.rows[2].brands=[{id:19}];}],
  ['unpublished product',s=>{s.rows[2].status='private';}],
  ['invalid product id',s=>{s.rows[2].id='3';}],
  ['duplicate product id',s=>{s.rows[2].id=s.rows[1].id;}],
  ['duplicate direct term',s=>{s.rows[2].brands=[brand,brand];}],
  ['incorrect page count',s=>{s.headers.products={'x-wp-total':'103','x-wp-totalpages':'2'};}],
  ['duplicate across pages',s=>{s.rows=[...Array.from({length:100},(_,i)=>sourceProduct(i+1)),sourceProduct(100)];}],
 ])await t.test(label,async()=>{
  const m=fixture();
  change(m.source);
  await assert.rejects(m.scan());
  assert.deepEqual(m.writes,[]);
 });
});

test('verified brand membership requires a unique brand owner and rechecks membership before writing',async()=>{
 const m=fixture(),owner=m.collections.get(brandId);
 m.collections.delete(brandId);
 assert.ok((await m.scan()).records[0].issue,'same-slug category cannot own a brand');
 m.collections.set(brandId,owner);
 const category=m.collections.get(categoryId),categoryMarker=category.metafield;
 category.metafield=owner.metafield;
 assert.ok((await m.scan()).records[0].issue,'conflicting brand owners cannot be selected');
 category.metafield=categoryMarker;
 const plan=await m.scan();
 m.onClaim=()=>{m.source.rows[1].brands=[{id:18}];};
 assert.equal((await m.execute(plan))[0].status,'review');
 assert.deepEqual(m.writes,[]);
});
