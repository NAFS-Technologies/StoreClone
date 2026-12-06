import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyProductMetadata,previewProductMetadata} from '../shopify-hosted/extensions/targeted-product-links/src/product-metadata-repair.js';

const conn=connection('https://short-description.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const shop={id:gid('Shop',1),myshopifyDomain:'short-description.myshopify.com'};
const ownerId=gid('AppInstallation',2);
const type='multi_line_text_field';
const plain=id=>`Approved short description ${id}`;
const value=text=>({type,value:text});
const json=data=>({type:'json',value:JSON.stringify(data)});
const fieldProperties={
 short_description:{target:'shortDescription',source:'short_description',type},
 attributes:{target:'attributes',source:'attributes',type:'json'},
 google_product_attributes:{target:'googleProductAttributes',source:'meta_data',type:'json'},
};
const productId=id=>gid('Product',1000+id);
const marker=id=>({value:JSON.stringify([conn.url,`woo:${id}`])});
const date='2026-12-06T01:00:00';
const page=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});

function fixture(fieldKey='short_description'){
 const metadata=fieldProperties[fieldKey];
 const sourceIds=[81,82,83,84,85];
 const source=sourceIds.map(id=>({
  id,status:'publish',date_modified_gmt:date,short_description:id===85?'':'<p>'+plain(id)+'</p>',
  attributes:[],meta_data:[],
 }));
 const targets=sourceIds.map(id=>({
  id:productId(id),handle:'fixture-'+id,status:'ACTIVE',metafield:marker(id),
  shortDescription:id===82?value(plain(id)):id===83?value('Existing merchant text'):null,
  attributes:null,googleProductAttributes:null,barcode:'Shopify barcode '+id,
 }));
 const calls=[],reads=[],writes=[];
 const model={source,targets,calls,reads,writes};
 const query=async(document,variables,options)=>{
  const operation=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='StoreCloneProductMetadataScope'){
   return {shop,currentAppInstallation:{id:ownerId,accessScopes:[{handle:'write_products'}]}};
  }
  if(operation==='ProductHandles'){
   model.onCatalogRead?.();
   return {products:page(targets.map(({id,handle,metafield})=>({id,handle,metafield})))};
  }
  if(operation==='StoreCloneProductMetadataTargets'){
   assert.ok(Array.isArray(variables.ids)&&variables.ids.length);
   assert.equal(variables.key,fieldKey);
   return {nodes:structuredClone(variables.ids.map(id=>{
    const row=targets.find(item=>item.id===id);
    return row?{id:row.id,handle:row.handle,status:row.status,metafield:row.metafield,productMetadata:row[metadata.target]}:null;
   }))};
  }
  if(operation==='ReadAppField'){
   assert.equal(variables.key,'history_pending_v1');
   model.onLockRead?.();
   return {currentAppInstallation:{id:ownerId,metafield:model.history??null}};
  }
  if(operation==='StoreCloneSaveProductMetadata'){
   assert.equal(options?.retryThrottles,false);
   const {fields}=variables;
   writes.push(structuredClone(fields));
   const output=fields.map(field=>{
    const row=targets.find(target=>target.id===field.ownerId);
    assert.equal(row[metadata.target],null);
    assert.equal(field.compareDigest,null);
    assert.equal(field.namespace,'woocommerce');
    assert.equal(field.key,fieldKey);
    assert.equal(field.type,metadata.type);
    row[metadata.target]={type:field.type,value:field.value};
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
  const context=target.searchParams.get('context');
  if(!model.formatView)assert.equal(context,'edit');
  assert.deepEqual(target.searchParams.get('_fields')?.split(',').sort(),['date_modified_gmt','id',metadata.source,'status'].sort());
  const include=(target.searchParams.get('include')??'').split(',').map(Number);
  assert.ok(include.length&&include.every(id=>sourceIds.includes(id)));
  reads.push(include);
  const rows=source.filter(row=>include.includes(row.id)).map(({id,status,date_modified_gmt,...row})=>({
   id,status,date_modified_gmt,[metadata.source]:context!=='edit'&&model.formatView
    ?model.formatView(row[metadata.source]):row[metadata.source],
  }));
  return model.sourceReply?.(rows)??Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
 };
 const selection=fieldKey==='short_description'?{}:{fieldKey};
 return Object.assign(model,{
  preview:(ids=sourceIds,options={})=>previewProductMetadata(conn,{sourceIds:ids,...selection,query,fetcher,...options}),
  apply:(preview,ids,options={})=>applyProductMetadata(preview,conn,{sourceIds:ids,...selection,confirmed:true,query,fetcher,...options}),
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

const attributeRows=[
 {id:2,name:'Finish',variation:false,options:['Soft','Pearl']},
 {id:3,name:'Size',variation:true,options:['Large','Small']},
 {id:4,name:'Scent',variation:false,options:['Fresh','Woody']},
];
const attributeProjection=[
 {name:'Finish',values:['Soft','Pearl']},
 {name:'Scent',values:['Fresh','Woody']},
];
const equivalentAttributes={
 type:'json',value:'[ { "values": ["Soft","Pearl"], "name": "Finish" }, {"values":["Fresh","Woody"],"name":"Scent"} ]',
};

test('attribute repair saves only ordered non-variation attributes and leaves equivalent JSON and conflicts untouched',async()=>{
 const m=fixture('attributes');
 for(const row of m.source.slice(0,4))row.attributes=structuredClone(attributeRows);
 m.targets[0].shortDescription=value('Existing merchant text');
 m.targets[0].googleProductAttributes=json({mpn:'already present'});
 m.targets[1].attributes=equivalentAttributes;
 m.targets[2].attributes=json([...attributeProjection].reverse());
 m.targets[3].attributes={type,value:JSON.stringify(attributeProjection)};
 const before=structuredClone(m.targets);
 const preview=await m.preview();
 assert.deepEqual(preview.rows.map(row=>row.status),['ready','present','held','held','empty']);
 assert.deepEqual(JSON.parse(preview.rows[0].value),attributeProjection);
 const result=await m.apply(preview,[81]);
 assert.deepEqual(result.rows,[{sourceId:81,shopifyProductId:productId(81),status:'saved'}]);
 assert.deepEqual(m.writes,[[{
  ownerId:productId(81),namespace:'woocommerce',key:'attributes',type:'json',
  value:JSON.stringify(attributeProjection),compareDigest:null,
 }]]);
 assert.deepEqual(m.targets,before.map((row,index)=>index===0?{...row,attributes:json(attributeProjection)}:row));
});

test('a semantically equivalent JSON value that appears after preview is present with zero writes',async()=>{
 const m=fixture('attributes');
 m.source[0].attributes=attributeRows;
 const preview=await m.preview([81]);
 assert.equal(preview.rows[0].status,'ready');
 m.targets[0].attributes=equivalentAttributes;
 const result=await m.apply(preview,[81]);
 assert.deepEqual(result.rows,[{sourceId:81,shopifyProductId:productId(81),status:'present'}]);
 assert.deepEqual(m.writes,[]);
});

test('Google metadata repair writes only the existing Woo attribute allowlist, including MPN without changing the native barcode',async()=>{
 const m=fixture('google_product_attributes');
 const expected={brand:'Fixture Brand',mpn:'PART-8',gtin:'0012345678905',color:'Blue',material:'Linen',pattern:'Dot',size:'M'};
 m.source[0].meta_data=[
  ...Object.entries(expected).map(([key,value])=>({key:'_wc_gla_'+key,value})),
  {key:'_wc_gla_sync_status',value:'private state'},
  {key:'_wc_gla_extra',value:'private plugin value'},
  {key:'_yoast_wpseo_title',value:'Unrelated title'},
 ];
 m.targets[0].attributes=json(attributeProjection);
 const before=structuredClone(m.targets[0]);
 const preview=await m.preview([81]);
 assert.equal(preview.rows[0].status,'ready');
 assert.deepEqual(JSON.parse(preview.rows[0].value),expected);
 await m.apply(preview,[81]);
 assert.equal(m.writes.length,1);
 assert.equal(m.writes[0].length,1);
 const [{value:writtenValue,...field}]=m.writes[0];
 assert.deepEqual(field,{
  ownerId:productId(81),namespace:'woocommerce',key:'google_product_attributes',type:'json',compareDigest:null,
 });
 assert.deepEqual(JSON.parse(writtenValue),expected);
 assert.deepEqual(m.targets[0],{...before,googleProductAttributes:{type:'json',value:writtenValue}});
});

test('a metadata approval cannot be used for another field, and unsupported fields are rejected before reads',async()=>{
 const m=fixture('attributes');
 m.source[0].attributes=attributeRows;
 await assert.rejects(m.preview([81],{fieldKey:'barcode'}));
 assert.deepEqual(m.calls,[]);
 assert.deepEqual(m.reads,[]);
 const preview=await m.preview([81]);
 const callCount=m.calls.length,readCount=m.reads.length;
 for(const fieldKey of ['google_product_attributes','barcode']){
  await assert.rejects(m.apply(preview,[81],{fieldKey}));
 }
 assert.equal(m.calls.length,callCount);
 assert.equal(m.reads.length,readCount);
 assert.deepEqual(m.writes,[]);
});
