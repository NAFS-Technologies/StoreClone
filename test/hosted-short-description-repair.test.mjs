import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyShortDescriptions,previewShortDescriptions} from '../shopify-hosted/extensions/targeted-product-links/src/short-description-repair.js';

const conn=connection('https://short-description.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const shop={id:gid('Shop',1),myshopifyDomain:'short-description.myshopify.com'};
const ownerId=gid('AppInstallation',2);
const type='multi_line_text_field';
const plain=id=>`Approved short description ${id}`;
const value=text=>({type,value:text});
const productId=id=>gid('Product',1000+id);
const marker=id=>({value:JSON.stringify([conn.url,`woo:${id}`])});
const date='2026-12-06T01:00:00';
const page=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});

function fixture(){
 const sourceIds=[81,82,83,84,85];
 const source=sourceIds.map(id=>({
  id,status:'publish',date_modified_gmt:date,short_description:id===85?'':'<p>'+plain(id)+'</p>',
 }));
 const targets=sourceIds.map(id=>({
  id:productId(id),handle:'fixture-'+id,status:'ACTIVE',metafield:marker(id),
  shortDescription:id===82?value(plain(id)):id===83?value('Existing merchant text'):null,
 }));
 const calls=[],reads=[],writes=[];
 const model={source,targets,calls,reads,writes};
 const query=async(document,variables,options)=>{
  const operation=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='StoreCloneShortDescriptionScope'){
   return {shop,currentAppInstallation:{id:ownerId,accessScopes:[{handle:'write_products'}]}};
  }
  if(operation==='ProductHandles'){
   model.onCatalogRead?.();
   return {products:page(targets.map(({id,handle,metafield})=>({id,handle,metafield})))};
  }
  if(operation==='StoreCloneShortDescriptionTargets'){
   assert.ok(Array.isArray(variables.ids)&&variables.ids.length);
   return {nodes:structuredClone(variables.ids.map(id=>targets.find(row=>row.id===id)??null))};
  }
  if(operation==='ReadAppField'){
   assert.equal(variables.key,'history_pending_v1');
   model.onLockRead?.();
   return {currentAppInstallation:{id:ownerId,metafield:model.history??null}};
  }
  if(operation==='StoreCloneSaveShortDescriptions'){
   assert.equal(options?.retryThrottles,false);
   const {fields}=variables;
   writes.push(structuredClone(fields));
   const output=fields.map(field=>{
    const row=targets.find(target=>target.id===field.ownerId);
    assert.equal(row.shortDescription,null);
    assert.equal(field.compareDigest,null);
    assert.equal(field.namespace,'woocommerce');
    assert.equal(field.key,'short_description');
    assert.equal(field.type,type);
    row.shortDescription=value(field.value);
    return {owner:{id:row.id},namespace:field.namespace,key:field.key,type:field.type,value:field.value};
   });
   if(model.lostResponse)throw Error('Transport lost the reply after accepting the mutation');
   return {metafieldsSet:{metafields:output,userErrors:[]}};
  }
  assert.fail('Unexpected Shopify operation '+operation);
 };
 const fetcher=async(url,init)=>{
  const target=new URL(url);
  assert.equal(target.origin,conn.url);
  assert.equal(target.pathname,'/wp-json/wc/v3/products');
  assert.equal(init.method,'GET');
  assert.equal(init.cache,'no-store');
  assert.equal(init.redirect,'error');
  assert.equal(target.searchParams.get('page'),'1');
  assert.equal(target.searchParams.get('per_page'),'25');
  assert.equal(target.searchParams.get('orderby'),'id');
  assert.equal(target.searchParams.get('order'),'asc');
  const include=(target.searchParams.get('include')??'').split(',').map(Number);
  assert.ok(include.length&&include.every(id=>sourceIds.includes(id)));
  reads.push(include);
  const rows=source.filter(row=>include.includes(row.id)).map(row=>target.searchParams.get('context')!=='edit'&&model.formatView
   ?{...row,short_description:model.formatView(row.short_description)}:row);
  return model.sourceReply?.(rows)??Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
 };
 return Object.assign(model,{
  preview:(ids=sourceIds)=>previewShortDescriptions(conn,{sourceIds:ids,query,fetcher}),
  apply:(preview,ids,options={})=>applyShortDescriptions(preview,conn,{sourceIds:ids,confirmed:true,query,fetcher,...options}),
 });
}

test('short-description preview distinguishes absent, exact, conflicting, and empty fields without writes',async()=>{
 const m=fixture();
 const preview=await m.preview([85,83,81,82,84]);
 assert.equal(preview.shop.myshopifyDomain,shop.myshopifyDomain);
 assert.deepEqual(preview.rows.map(({status})=>status),['ready','present','held','ready','empty']);
 assert.deepEqual(preview.rows.filter(row=>row.status==='ready').map(row=>row.value),[plain(81),plain(84)]);
 assert.deepEqual(m.reads,[[81,82,83,84,85]]);
 assert.equal(m.writes.length,0);
});

test('short-description preview requests stored text before WooCommerce applies storefront typography',async()=>{
 const m=fixture();
 m.source[0].short_description='A - B & C';
 m.formatView=value=>value.replace(' - ',' &#8211; ').replace(' & ',' &amp; ');
 const preview=await m.preview([81]);
 assert.equal(preview.rows[0].value,'A - B & C');
 assert.deepEqual(m.writes,[]);
});

test('short-description apply writes only selected missing fields with compareDigest null and replay writes nothing',async()=>{
 const m=fixture();
 const preview=await m.preview();
 const before=structuredClone(m.targets);
 const result=await m.apply(preview,[84]);
 assert.deepEqual(result.rows,[{sourceId:84,shopifyProductId:productId(84),status:'saved'}]);
 assert.deepEqual(m.writes,[[{
  ownerId:productId(84),namespace:'woocommerce',key:'short_description',type,value:plain(84),compareDigest:null,
 }]]);
 assert.deepEqual(m.targets,before.map(row=>row.id===productId(84)?{...row,shortDescription:value(plain(84))}:row));
 const replay=await m.preview([84]);
 assert.equal(replay.rows[0].status,'present');
 await assert.rejects(m.apply(replay,[84]),/current preview/i);
 assert.equal(m.writes.length,1);
});

test('short-description apply rejects missing confirmation and substituted approval without a mutation',async()=>{
 const m=fixture(),preview=await m.preview([81]);
 await assert.rejects(m.apply(preview,[81],{confirmed:false}));
 await assert.rejects(m.apply(structuredClone(preview),[81]));
 assert.equal(m.writes.length,0);
});

test('short-description preview rejects partial source replies and inconsistent Woo counts',async t=>{
 for(const [name,reply] of [
  ['partial response',rows=>Response.json(rows,{status:206,headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}})],
  ['content range',rows=>Response.json(rows,{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1','Content-Range':'items 0-0/1'}})],
  ['inconsistent count',rows=>Response.json(rows,{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}})],
 ])await t.test(name,async()=>{
  const m=fixture();
  m.sourceReply=reply;
  await assert.rejects(m.preview([81]));
  assert.equal(m.writes.length,0);
 });
});

test('short-description apply never overwrites changed source, a late target value, or a duplicate owner',async t=>{
 for(const [name,change] of [
  ['changed source',m=>{m.source[0].short_description='<p>Unapproved change</p>';m.source[0].date_modified_gmt='2026-12-06T01:01:00';}],
  ['late destination value',m=>{m.targets[0].shortDescription=value('Later merchant change');}],
  ['late duplicate Shopify owner',m=>{m.targets.push({...m.targets[0],id:gid('Product',9999),handle:'duplicate'});}],
  ['existing migration claim',m=>{m.history={compareDigest:'pending',value:JSON.stringify({
   pending:{entity:'orders',token:'b'.repeat(64),started:Date.parse(date+'Z')},
  })};}],
 ])await t.test(name,async()=>{
  const m=fixture(),preview=await m.preview([81]);
  change(m);
  await assert.rejects(m.apply(preview,[81]));
  assert.equal(m.writes.length,0);
 });
});

test('a lost short-description response never resubmits the mutation and a fresh exact read reconciles it',async()=>{
 const m=fixture(),preview=await m.preview([81]);
 m.lostResponse=true;
 await assert.rejects(m.apply(preview,[81]),/could not verify.*fresh preview/i);
 assert.equal(m.writes.length,1);
 assert.deepEqual(m.targets[0].shortDescription,value(plain(81)));
 await assert.rejects(m.apply(preview,[81]),/current preview/i);
 assert.equal(m.writes.length,1);
 const fresh=await m.preview([81]);
 assert.equal(fresh.rows[0].status,'present');
 assert.equal(m.writes.length,1);
});

test('short-description apply rechecks source after the catalog scan and ownership after the history check',async t=>{
 await t.test('source changed during the catalog scan',async()=>{
  const m=fixture(),preview=await m.preview([81]);
  m.onCatalogRead=()=>{m.source[0].short_description='New short description';};
  await assert.rejects(m.apply(preview,[81]));
  assert.equal(m.writes.length,0);
 });
 await t.test('ownership changed during the history check',async()=>{
  const m=fixture(),preview=await m.preview([81]);
  m.onLockRead=()=>{m.targets[0].metafield=marker(99);};
  await assert.rejects(m.apply(preview,[81]));
  assert.equal(m.writes.length,0);
 });
});
