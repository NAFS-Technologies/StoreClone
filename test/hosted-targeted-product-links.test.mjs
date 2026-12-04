import test from 'node:test';
import assert from 'node:assert/strict';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {applyProductLinks,parseProductLinkIds,parseProductLinkPage,previewProductLinks} from '../shopify-hosted/extensions/targeted-product-links/src/targeted-product-links.js';

const origin='https://link-fixture.example.com';
const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'link-fixture.myshopify.com',currencyCode:'BDT'};
const appId='gid://shopify/AppInstallation/1';
const gid=(kind,id)=>`gid://shopify/${kind}/${id}`;
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const marker=id=>JSON.stringify([origin,'woo:'+id]);
const selectedStatuses=report=>report.results.map(({sourceId,status})=>[sourceId,status]);

function fixture({more=0}={}){
 const simple=id=>({id,type:'simple',status:'publish',slug:'fixture-'+id,name:'Product '+id,sku:'LINK-'+id});
 const variation={id:111,sku:'LINK-11',global_unique_id:'036000291452',attributes:[{id:1,name:'Color',option:'Rose'}]};
 const variations=[variation];
 const parents=[{...simple(11),sku:'PARENT-11',type:'variable',variations:[111],attributes:[{id:1,name:'Color',variation:true}]},simple(22),
  {...simple(77),type:'grouped'},...Array.from({length:more},(_,i)=>simple(i+100))];
 const destinations=parents.filter(source=>source.type!=='grouped').map(source=>({
  id:gid('Product',source.id),handle:source.slug,title:source.name,updatedAt:'before',status:'DRAFT',metafield:null,
  options:[{id:gid('ProductOption',source.id),name:source.id===11?'Color':'Title'}],
  variants:page([{id:gid('ProductVariant',source.id),sku:source.id===11?variation.sku:source.sku,price:'8.00',barcode:source.id===11?variation.global_unique_id:null,
   selectedOptions:[source.id===11?{name:'Color',value:'Rose'}:{name:'Title',value:'Default Title'}]}]),
 }));
 const [first,second]=destinations;
 const owner=({id,handle,status})=>({id,handle,status});
 const variantsWithOwners=()=>destinations.flatMap(row=>row.variants.nodes.map(variant=>({...variant,product:owner(row)})));
 const state={shop:{...shop},scopes:['write_products'],unsolicited:false,skuCollision:false,wooSkuRows:rows=>rows};
 const includes=[],pagesRead=[],mutations=[],links=[],reads=[],wooSkuReads=[],renamedReads=[];
 let lock=null,revision=0;
 const fetcher=async(input,options)=>{
  const url=new URL(input),params=url.searchParams;
  assert.equal(url.origin,origin);
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.equal(options.credentials,'omit');
  const requestedPage=Number(params.get('page'));
  let rows,total;
  if(url.pathname==='/wp-json/wc/v3/products'){
   assert.equal(params.get('per_page'),'100');
   assert.equal(params.get('orderby'),'id');
   assert.equal(params.get('order'),'asc');
   const include=params.get('include');
   const sku=params.get('sku');
   if(sku!==null){
    assert.equal(requestedPage,1);
    assert.equal(include,null);
    assert.equal(params.get('_fields'),'id,parent_id,sku');
    const skus=sku.split(',');
    wooSkuReads.push(skus);
    const matches=[...parents.map(({id,sku})=>({id,parent_id:0,sku})),...variations.map(({id,sku})=>({id,parent_id:11,sku}))]
     .filter(row=>skus.includes(row.sku)).sort((a,b)=>a.id-b.id);
    rows=state.wooSkuRows(matches,wooSkuReads.length);
   }else if(include===null){
    pagesRead.push(requestedPage);
    const offset=(requestedPage-1)*100;
    rows=parents.slice(offset,offset+100);
    total=parents.length;
   }else{
    assert.equal(requestedPage,1);
    assert.match(include,/^\d+(?:,\d+)*$/);
    const ids=include.split(',').map(Number);
    includes.push(ids);
    rows=parents.filter(row=>ids.includes(row.id));
    if(state.unsolicited)rows.push(simple(88));
   }
  }else{
   assert.equal(requestedPage,1);
   assert.equal(url.pathname,'/wp-json/wc/v3/products/11/variations');
   rows=variations;
  }
  total??=rows.length;
  return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':String(Math.ceil(total/100))}});
 };
 const query=async(document,variables)=>{
  if(document.startsWith('mutation '))mutations.push(document.match(/^mutation (\w+)/)[1]);
  if(document.startsWith('query HistoryPermissions'))return {shop:{...state.shop},currentAppInstallation:{accessScopes:state.scopes.map(handle=>({handle}))}};
  if(document.startsWith('query ProductHandles'))return {products:page(structuredClone(destinations))};
  if(document.startsWith('query ExistingProduct'))return {productByIdentifier:state.lateHandle??destinations.find(row=>row.handle===variables.handle)??null};
  if(document.startsWith('query CutoverProduct')){
   if(state.productError)throw Error(state.productError);
   const product=destinations.find(row=>row.id===variables.id);
   reads.push([variables.id,product?.metafield?.value??null]);
   return {product:structuredClone(product??null)};
  }
  if(document.startsWith('query StoreCloneLinkSkus')){
   const variants=variantsWithOwners().filter(row=>variables.q==='sku:'+JSON.stringify(row.sku));
   if(state.skuCollision&&variants[0]?.sku==='LINK-11')variants.push({...variants[0],id:gid('ProductVariant',991),product:owner(second)});
   return {productVariants:page(state.skuOmitted?[]:state.skuRows?.(variants)??variants)};
  }
  if(document.startsWith('query StoreCloneRenamedProduct')){
   renamedReads.push(variables.q);
   const variants=variantsWithOwners().filter(row=>variables.q==='sku:'+JSON.stringify(row.sku));
   if(state.renamedConflict&&variants.length)variants.push({...variants[0],id:gid('ProductVariant',991),product:owner(second)});
   return {productVariants:page(variants)};
  }
  const barcodes=row=>[row.barcode,...row.extraBarcodes??[]].filter(Boolean);
  if(document.startsWith('query StoreCloneVariantIdentifiers')){
   assert.equal(variables.q,'barcode:"036000291452"');
   return {productVariants:page(destinations.flatMap(row=>row.variants.nodes).filter(row=>barcodes(row).includes('036000291452')))};
  }
  if(document.startsWith('query StoreCloneVariantBarcodes'))return {nodes:variables.ids.map(id=>{
   const row=destinations.flatMap(product=>product.variants.nodes).find(variant=>variant.id===id);
   return row&&{id,barcodes:page(barcodes(row).map(value=>({value})))};
  })};
  if(document.startsWith('query ReadAppField')&&variables.key==='history_pending_v1')
   return {currentAppInstallation:{id:appId,metafield:lock}};
  if(document.startsWith('mutation WriteAppField')&&variables.fields[0].key==='history_pending_v1'){
   const [field]=variables.fields;
   assert.equal(field.ownerId,appId);
   assert.equal(field.compareDigest,lock?.compareDigest??null);
   lock={value:field.value,compareDigest:String(++revision)};
   if(JSON.parse(field.value).pending)state.onClaim?.();
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(document.startsWith('mutation StoreCloneLinkSource')){
   const [field]=variables.fields;
   const product=destinations.find(row=>row.id===field.ownerId);
   assert.equal(product.metafield,null);
   const sourceId=Number(product.id.split('/').at(-1));
   assert.deepEqual(variables.fields,[{ownerId:product.id,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:marker(sourceId)}]);
   assert.equal(JSON.parse(lock.value).pending?.entity,'product_links');
   product.metafield={value:field.value};
   product.updatedAt='after';
   links.push(field);
   return {metafieldsSet:{metafields:[product.metafield],userErrors:[]}};
  }
  assert.fail('Unexpected Shopify operation '+document);
 };
 const preview=(productIds=[11,22,77,99],options={})=>previewProductLinks(conn,{productIds,fetcher,query,...options});
 const previewPage=(page,options={})=>previewProductLinks(conn,{page,fetcher,query,...options});
 const apply=(plan,sourceIds=[11],options={})=>applyProductLinks(plan,conn,{sourceIds,confirmed:true,fetcher,query,...options});
 return {preview,previewPage,apply,state,parents,variation,variations,first,second,includes,pagesRead,mutations,links,reads,wooSkuReads,renamedReads};
}

test('product-link IDs accept a bounded unique set of positive ASCII safe integers',()=>{
 assert.deepEqual(parseProductLinkIds(' 22, 77\n11 99 '),[11,22,77,99]);
 assert.deepEqual(parseProductLinkIds('9007199254740991'),[Number.MAX_SAFE_INTEGER]);
 const boundary=Array.from({length:25},(_,i)=>i+1);
 assert.deepEqual(parseProductLinkIds(boundary.toReversed().join(',')),boundary);
 for(const invalid of ['', ' ', '0', '-1', '+1', '1.5', '1e2', '১', '9007199254740992','11 11', [...boundary,26].join(' ')])
  assert.throws(()=>parseProductLinkIds(invalid),undefined,JSON.stringify(invalid));
});

test('selected product linking uses exact Woo IDs and verifies a single conditional marker write',async()=>{
 const {preview,apply,first,second,includes,mutations,links,reads}=fixture();
 const plan=await preview();
 assert.deepEqual(plan.rows.map(({sourceId,status})=>[sourceId,status]),[[11,'ready'],[22,'ready'],[77,'review'],[99,'review']]);
 assert.match(plan.rows[0].label,/Product 11/);
 assert.deepEqual(plan.rows.slice(2).map(row=>row.reason),['source_unsupported','source_unavailable']);
 assert.deepEqual(includes,[[11,22,77,99]]);
 assert.deepEqual(mutations,[]);
 await assert.rejects(apply(plan,[11],{confirmed:false}));
 for(const invalid of [[],[77],[99],[111],[11,11]])await assert.rejects(apply(plan,invalid));
 assert.deepEqual(await apply(plan,[11],{stop:()=>true}),{results:[],stopped:true});
 assert.deepEqual(mutations,[]);

 const result=await apply(plan);
 assert.deepEqual(selectedStatuses(result),[[11,'linked']]);
 assert.equal(result.stopped,false);
 assert.equal(first.metafield?.value,marker(11));
 assert.equal(first.variants.nodes[0].price,'8.00');
 assert.equal(first.status,'DRAFT');
 assert.equal(second.metafield,null);
 assert.deepEqual(reads.at(-1),[first.id,marker(11)]);
 assert.ok(includes.every(ids=>ids.length===4&&ids.join(',')==='11,22,77,99'));
 assert.ok(includes.length>1);

 assert.deepEqual(selectedStatuses(await apply(plan)),[[11,'already_linked']]);
 assert.equal(links.length,1);
 assert.equal((await preview()).rows[0].status,'linked');
 assert.equal(links.length,1);
});

test('unexpected Woo products reject preview before any mutation',async()=>{
 const {preview,state,mutations}=fixture();
 state.unsolicited=true;
 await assert.rejects(preview([11,22]));
 assert.deepEqual(mutations,[]);
});

test('product linking holds a competing Woo owner observed after the history claim',async()=>{
 const f=fixture();
 const plan=await f.preview([11]);
 assert.equal(plan.rows[0].status,'ready');
 f.state.onClaim=()=>{f.second.metafield={value:marker(11)};};
 assert.deepEqual(selectedStatuses(await f.apply(plan)),[[11,'review']]);
 assert.equal(f.first.metafield,null);
 assert.equal(f.second.metafield.value,marker(11));
 assert.deepEqual(f.links,[]);
});

test('stale Woo parents, variations, Shopify destination, scope, or catalog mapping reject apply',async()=>{
 const cases=[
  ['Woo parent',f=>{f.parents[0].name='Changed after preview'}],
  ['Woo variation',f=>{f.variation.attributes[0].option='Other color'}],
  ['Shopify destination',f=>{f.state.shop.myshopifyDomain='changed.myshopify.com'}],
  ['Shopify scope',f=>{f.state.scopes=['read_products']}],
  ['Shopify catalog mapping',f=>{f.second.metafield={value:marker(11)}}],
 ];
 for(const [description,change] of cases){
  const f=fixture();
  const plan=await f.preview();
  change(f);
  await assert.rejects(f.apply(plan),undefined,description);
  assert.deepEqual(f.mutations,[],description);
  assert.equal(f.first.metafield,null,description);
 }
});

test('conflicting existing marker and SKU ownership are held without modifying products',async()=>{
 const f=fixture();
 f.state.skuCollision=true;
 const conflict=(await f.preview()).rows[0];
 assert.equal(conflict.reason,'shopify_sku_owner_conflict');
 assert.deepEqual(conflict.skuOwners,{sku:'LINK-11',matchCount:2,expectedVariant:'11',owners:[
  {product:'11',variant:'11',sku:'LINK-11',handle:'fixture-11',status:'DRAFT'},
  {product:'22',variant:'991',sku:'LINK-11',handle:'fixture-22',status:'DRAFT'},
 ]});
 assert.deepEqual(f.mutations,[]);
 f.state.skuCollision=false;
 const plan=await f.preview();
 f.first.metafield={value:marker(333)};
 assert.deepEqual(selectedStatuses(await f.apply(plan)),[[11,'review']]);
 assert.equal(f.first.metafield.value,marker(333));
 assert.equal(f.second.metafield,null);
 assert.deepEqual(f.links,[]);
 assert.equal((await f.preview()).rows[0].reason,'source_identity_conflict');
});

test('SKU review identifies one different owner and limits displayed matches without enabling writes',async()=>{
 const f=fixture();
 const owners=(row,count)=>Array.from({length:count},(_,i)=>({...row,id:gid('ProductVariant',991+i)}));
 f.state.skuRows=([row])=>owners(row,1);
 const [different]=(await f.preview([11])).rows;
 assert.equal(different.reason,'shopify_sku_owner_conflict');
 assert.equal(different.skuOwners.matchCount,1);
 assert.equal(different.skuOwners.expectedVariant,'11');
 assert.equal(different.skuOwners.owners[0].variant,'991');
 f.state.skuRows=([row])=>owners(row,7);
 const many=await f.preview([11]);
 assert.equal(many.rows[0].skuOwners.matchCount,7);
 assert.equal(many.rows[0].skuOwners.owners.length,5);
 await assert.rejects(f.apply(many),/Choose verified products/);
 assert.deepEqual(f.mutations,[]);
});

test('renamed handles require exact ID opt-in and exact ownership before one marker write',async()=>{
 const f=fixture();
 f.first.handle='shopify-11';
 f.second.handle='shopify-22';
 const baseline=structuredClone(f.first);
 await assert.rejects(f.previewPage(1,{checkRenamedHandles:true}),/exact product IDs/);
 const ordinary=await f.preview([11]);
 assert.equal(ordinary.rows[0].reason,'shopify_product_missing');
 assert.deepEqual(f.renamedReads,[]);
 assert.deepEqual(f.wooSkuReads,[]);

 const plan=await f.preview([22,11],{checkRenamedHandles:true});
 assert.deepEqual(plan.rows.map(({sourceId,status,sourceHandle,targetHandle})=>[sourceId,status,sourceHandle,targetHandle]),[
  [11,'ready','fixture-11','shopify-11'],[22,'ready','fixture-22','shopify-22'],
 ]);
 assert.deepEqual(f.renamedReads,['sku:"LINK-11"','sku:"LINK-22"']);
 assert.deepEqual(f.wooSkuReads,[['LINK-11'],['LINK-22']]);
 assert.deepEqual(f.pagesRead,[]);
 assert.deepEqual(f.mutations,[]);
 await assert.rejects(f.apply(plan,[11],{confirmed:false}),/Confirm/);
 assert.deepEqual(f.mutations,[]);

 assert.deepEqual(selectedStatuses(await f.apply(plan)),[[11,'linked']]);
 assert.deepEqual(f.links,[{ownerId:f.first.id,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:marker(11)}]);
 assert.deepEqual(f.mutations,['WriteAppField','StoreCloneLinkSource','WriteAppField']);
 assert.deepEqual(f.first,{...baseline,metafield:{value:marker(11)},updatedAt:'after'});
 assert.equal(f.second.metafield,null);
 assert.deepEqual(f.reads.at(-1),[f.first.id,marker(11)]);

 assert.deepEqual(selectedStatuses(await f.apply(plan)),[[11,'already_linked']]);
 assert.equal(f.links.length,1);
 assert.equal((await f.preview([11])).rows[0].status,'linked');
});

test('renamed product linking holds ambiguous source or Shopify ownership and nonmatching variants',async()=>{
 const cases=[
  ['woo_sku_ownership_unverified',f=>{f.state.wooSkuRows=rows=>[...rows,{id:222,parent_id:22,sku:'LINK-11'}]}],
  ['woo_sku_ownership_unverified',f=>{f.state.wooSkuRows=rows=>rows.map(row=>({...row,parent_id:22}))}],
  ['shopify_sku_owner_conflict',f=>{f.state.renamedConflict=true}],
  ['source_identity_conflict',f=>{f.first.metafield={value:marker(333)}}],
  ['variant_options_mismatch',f=>{f.first.variants.nodes[0].selectedOptions[0].value='Peach'}],
  ['renamed_variant_barcode_mismatch',f=>{f.first.variants.nodes[0].barcode='040000291452'}],
 ];
 for(const [reason,change] of cases){
  const f=fixture();
  f.first.handle='shopify-11';
  change(f);
  const plan=await f.preview([11],{checkRenamedHandles:true});
  assert.deepEqual([plan.rows[0].status,plan.rows[0].reason],['review',reason]);
  if(reason==='shopify_sku_owner_conflict'){
   assert.equal(plan.rows[0].skuOwners.sku,'LINK-11');
   assert.equal(plan.rows[0].skuOwners.expectedVariant,undefined);
   assert.deepEqual(plan.rows[0].skuOwners.owners.map(row=>[row.product,row.variant,row.handle]),[['11','11','shopify-11'],['22','991','fixture-22']]);
  }
  await assert.rejects(f.apply(plan),/Choose verified products/,reason);
  assert.deepEqual(f.mutations,[],reason);
 }
});

test('renamed product linking rechecks handle occupancy and Woo SKU ownership at confirmation',async()=>{
 const changedHandle=fixture();
 changedHandle.first.handle='shopify-11';
 const earlier=await changedHandle.preview([11],{checkRenamedHandles:true});
 changedHandle.second.handle='fixture-11';
 await assert.rejects(changedHandle.apply(earlier),/Source page changed/);
 assert.deepEqual(changedHandle.mutations,[]);

 const changedSku=fixture();
 changedSku.first.handle='shopify-11';
 const reviewed=await changedSku.preview([11],{checkRenamedHandles:true});
 changedSku.state.wooSkuRows=(rows,reads)=>reads<=2?rows:[...rows,{id:222,parent_id:22,sku:'LINK-11'}];
 assert.deepEqual(selectedStatuses(await changedSku.apply(reviewed)),[[11,'review']]);
 assert.deepEqual(changedSku.wooSkuReads,[['LINK-11'],['LINK-11'],['LINK-11']]);
 assert.equal(changedSku.first.metafield,null);
 assert.deepEqual(changedSku.links,[]);

 const lateHandle=fixture();
 lateHandle.first.handle='shopify-11';
 const preview=await lateHandle.preview([11],{checkRenamedHandles:true});
 lateHandle.state.lateHandle={id:lateHandle.second.id};
 assert.deepEqual(selectedStatuses(await lateHandle.apply(preview)),[[11,'review']]);
 assert.deepEqual(lateHandle.links,[]);
});

test('product link preview exposes verified blockers and sanitizes ambiguous or unknown failures',async()=>{
 const cases=[
  ['shopify_product_missing',f=>{f.parents[0].slug='unmapped-handle'}],
  ['shopify_variant_limit',f=>{f.first.variants.pageInfo.hasNextPage=true}],
  ['variant_structure_mismatch',f=>{f.parents[0].variations=[111,112]}],
  ['variant_options_mismatch',f=>{f.variation.attributes[0].option='Other color'}],
  ['variant_sku_unverified',f=>{f.first.variants.nodes[0].sku='OTHER'}],
  ['source_sku_duplicate',f=>{
   f.parents[0].variations.push(112);
   f.variations.push({...f.variation,id:112});
   f.first.variants.nodes.push({...f.first.variants.nodes[0],id:gid('ProductVariant',12),sku:'OTHER'});
  }],
  ['source_variant_unsupported',f=>{f.variation.downloadable=true}],
  ['source_option_unverified',f=>{f.variation.attributes[0].option=''}],
  ['product_title_mismatch',f=>{f.first.title='Different title'}],
  ['source_not_published',f=>{f.parents[0].status='draft'}],
  ['source_sku_missing',f=>{f.variation.sku=''}],
  ['shopify_sku_ownership_unverified',f=>{f.state.skuOmitted=true}],
  ['shopify_barcode_owner_conflict',f=>{f.second.variants.nodes[0].barcode=f.variation.global_unique_id}],
  ['variant_barcode_conflict',f=>{f.first.variants.nodes[0].barcode='040000291452'}],
  ['source_identity_duplicate',f=>{f.first.metafield=f.second.metafield={value:marker(11)}}],
  ['match_unverified',f=>{f.state.productError='private-backend-detail'}],
 ];
 for(const [reason,change] of cases){
  const f=fixture();
  change(f);
  const preview=await f.preview([11]);
  assert.deepEqual([preview.rows[0].status,preview.rows[0].reason],['review',reason]);
  assert.doesNotMatch(JSON.stringify(preview),/private-backend-detail/);
  assert.deepEqual(f.mutations,[]);
 }
});

test('exact product linking uses all Shopify barcodes and holds a secondary barcode owned by another variant',async()=>{
 const f=fixture();
 const variant=f.first.variants.nodes[0];
 variant.barcode='0987654321098';
 variant.extraBarcodes=[f.variation.global_unique_id];
 const [{status,reason}]=(await f.preview([11])).rows;
 assert.deepEqual([status,reason],['ready',undefined]);
 f.second.variants.nodes[0].extraBarcodes=[f.variation.global_unique_id];
 assert.equal((await f.preview([11])).rows[0].reason,'shopify_barcode_owner_conflict');
 assert.deepEqual(f.links,[]);
});

test('new same-handle links hold conflicting barcodes after the claim without invalidating existing ownership',async()=>{
 const f=fixture();
 f.first.variants.nodes[0].barcode=null;
 const plan=await f.preview([11]);
 assert.equal(plan.rows[0].status,'ready');
 f.state.onClaim=()=>{f.first.variants.nodes[0].barcode='040000291452'};
 assert.deepEqual(selectedStatuses(await f.apply(plan)),[[11,'review']]);
 assert.deepEqual(f.links,[]);
 assert.equal(f.first.metafield,null);
 f.first.metafield={value:marker(11)};
 assert.equal((await f.preview([11])).rows[0].status,'linked');
});

test('product link preview reports when multiple WooCommerce products resolve to one Shopify target',async()=>{
 const f=fixture();
 f.parents.push({...f.parents[1],id:44});
 const preview=await f.preview([22,44]);
 assert.deepEqual(preview.rows.map(row=>[row.sourceId,row.status,row.reason]),
  [[22,'review','target_conflict'],[44,'review','target_conflict']]);
 await assert.rejects(f.apply(preview,[22]),/Choose verified products/);
 assert.deepEqual(f.mutations,[]);
});

test('source-page product linking requires an exact page and confirms only selected ready products',async()=>{
 for(const value of [' 1 ',10000])assert.equal(parseProductLinkPage(value),Number(value));
 for(const value of [0,'0',10001,'1e2','10.5','১',''])assert.throws(()=>parseProductLinkPage(value),/source page/);
 const f=fixture({more:125});
 await assert.rejects(f.preview([11],{page:1}),/Choose WooCommerce product IDs or a source page/);
 const preview=await f.previewPage(2);
 const ids=preview.rows.map(({sourceId})=>sourceId);
 assert.deepEqual([preview.sourcePage,preview.pages,ids.length],[2,2,28]);
 assert.deepEqual([ids[0],ids.at(-1)],[197,224]);
 assert.deepEqual(f.pagesRead,[2]);
 assert.deepEqual(f.includes,[]);
 assert.ok(preview.rows.every(row=>row.status==='ready'));
 await assert.rejects(f.apply(preview,[ids[0]],{confirmed:false}),/Confirm/);
 await assert.rejects(f.apply(preview,[11]),/Choose verified products/);
 assert.deepEqual(f.mutations,[]);

 const selected=ids.slice(0,26);
 assert.deepEqual(selectedStatuses(await f.apply(preview,selected)),selected.map(id=>[id,'linked']));
 assert.deepEqual(f.links.map(link=>link.value),selected.map(marker));
 assert.deepEqual(f.pagesRead,[2,2]);
 assert.deepEqual(f.includes,[]);
});

test('a five-product source-page sample still verifies the whole page and Shopify destination',async()=>{
 const f=fixture({more:102});
 const full=await f.previewPage(1);
 const sample=await f.previewPage(1,{sample:true});
 assert.equal(full.rows.length,100);
 assert.deepEqual(sample.rows.map(row=>row.sourceId),[11,22,77,100,101]);
 assert.deepEqual(sample.rows.map(row=>row.status),['ready','ready','review','ready','ready']);
 await assert.rejects(f.apply(sample,[102]),/Choose verified products/);

 f.state.shop={...shop,myshopifyDomain:'other-shop.myshopify.com'};
 await assert.rejects(f.apply(sample,[11]),/changed since preview/);
 f.state.shop={...shop};
 f.parents[5].name='Changed beyond the sample';
 await assert.rejects(f.apply(sample,[11]),/Source page changed/);
 assert.deepEqual(f.pagesRead,[1,1,1]);
 assert.deepEqual(f.includes,[]);
 assert.deepEqual(f.mutations,[]);
});
