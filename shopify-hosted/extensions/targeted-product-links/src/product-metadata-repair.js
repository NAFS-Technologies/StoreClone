import {adminQuery,readOrderCatalog,variantBarcodeValues} from '../../app-home/src/admin.js';
import {readHistoryLock,writeHistoryLock} from '../../app-home/src/additional.js';
import {verifyWooSkuOwners} from '../../app-home/src/renamed-product-link.js';
import {canonicalJson} from '../../app-home/src/catalog-audit.js';
import {metadata,plainDescription,shippingMetadata} from '../../app-home/src/fidelity.js';
import {batches,fingerprint,positiveId,sameJson} from '../../app-home/src/values.js';
import {wooApiConnection,wooApiOrigin,googleAttributes,productAttributeValues,wooProductKey,wooRead} from '../../app-home/src/woo.js';
import {shopifyVariantOptionKey,sourceVariantOptionKey} from '../../catalog-audit/src/compare-catalog-audit.js';
import {parseProductLinkIds} from './targeted-product-links.js';

const scopeQuery=`query StoreCloneProductMetadataScope {
 shop { id myshopifyDomain } currentAppInstallation { id accessScopes { handle } }
}`;
const targetsQuery=`query StoreCloneProductMetadataTargets($ids:[ID!]!,$key:String!) {
 nodes(ids:$ids) { ... on Product {
  id handle status
  metafield(namespace:"$app",key:"storeclone_source_identity") { value }
  productMetadata:metafield(namespace:"woocommerce",key:$key) { type value }
 } }
}`;
const variantOwnersQuery=`query StoreCloneVariantMetadataOwners($q:String!) {
 productVariants(first:100,query:$q) { nodes { id sku product { id } } pageInfo { hasNextPage } }
}`;
const variantTargetsQuery=`query StoreCloneVariantMetadataTargets($ids:[ID!]!,$key:String!) {
 nodes(ids:$ids) { ... on ProductVariant {
  id sku selectedOptions { name value }
  product { id handle status metafield(namespace:"$app",key:"storeclone_source_identity") { value } }
  productMetadata:metafield(namespace:"woocommerce",key:$key) { type value }
 } }
}`;
const weightTargetsQuery=`query StoreCloneVariantWeightTargets($ids:[ID!]!) {
 nodes(ids:$ids) { ... on ProductVariant {
  id sku price compareAtPrice inventoryPolicy inventoryQuantity selectedOptions { name value }
  barcodes(first:20) { nodes { value } pageInfo { hasNextPage } }
  product { id handle status metafield(namespace:"$app",key:"storeclone_source_identity") { value } }
  inventoryItem { id tracked requiresShipping measurement { weight { value unit } }
   variants(first:2) { nodes { id } pageInfo { hasNextPage } }
  }
 } }
}`;
const weightMutation=`mutation StoreCloneFillVariantWeights($productId:ID!,$variants:[ProductVariantsBulkInput!]!) {
 productVariantsBulkUpdate(productId:$productId,variants:$variants,allowPartialUpdates:false) {
  productVariants { id } userErrors { field }
 }
}`;
const saveMutation=`mutation StoreCloneSaveProductMetadata($fields:[MetafieldsSetInput!]!) {
 metafieldsSet(metafields:$fields) {
  metafields { owner { ... on Product { id } ... on ProductVariant { id } } namespace key type value } userErrors { code }
 }
}`;
const googleField={type:'json',source:'meta_data',project:p=>Array.isArray(p.meta_data)?googleAttributes(metadata(p))[0]?.value??'':null};
const variantFieldKey='google_variant_attributes';
const weightFieldKey='shipping_weight';
const isVariantField=key=>key===variantFieldKey||key===weightFieldKey;
const weightToGrams={GRAMS:1,KILOGRAMS:1000,POUNDS:453.59237,OUNCES:28.349523125};
const weightUnits=new Set(['g','kg','lbs','oz']);
const fieldTypes={
 short_description:{type:'multi_line_text_field',source:'short_description',project:p=>
  typeof p.short_description==='string'&&p.short_description.length<=1000000?plainDescription(p.short_description,20000):null},
 attributes:{type:'json',source:'attributes',project:p=>{
  if(!Array.isArray(p.attributes)||p.attributes.some(row=>typeof row?.name!=='string'||typeof row.variation!=='boolean'||
    !Array.isArray(row.options)||row.options.some(option=>typeof option!=='string')))return null;
  const attrs=productAttributeValues(p),value=JSON.stringify(attrs);
  return attrs.length?value.length<=32000?value:null:'';
 }},
 google_product_attributes:googleField,
 [variantFieldKey]:googleField,
};
const namespace='woocommerce';
const productStatuses=new Set(['ACTIVE','DRAFT','UNLISTED','ARCHIVED']);
const approvals=new WeakMap();
const changed='The source or Shopify product changed. Run a fresh preview.';
const unverified='Shopify could not verify the selected product fields. Run a fresh preview to check the outcome.';
const held=(sourceId,reason)=>({sourceId,status:'held',reason});
const invalidVariantIds='Enter up to 25 different WooCommerce parent and variation ID pairs.';

function exactIds(ids){
 if(!Array.isArray(ids)||ids.length>25||!ids.every(positiveId))throw Error('Enter up to 25 different WooCommerce product IDs.');
 return parseProductLinkIds(ids.join(','));
}

function exactVariantIds(ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>25)throw Error(invalidVariantIds);
 const variants=new Set();
 for(const id of ids){
  if(typeof id!=='string'||!/^([1-9]\d*):([1-9]\d*)$/.test(id))throw Error(invalidVariantIds);
  const [parent,variant]=id.split(':').map(Number);
  if(!positiveId(parent)||!positiveId(variant)||parent===variant||variants.has(variant))throw Error(invalidVariantIds);
  variants.add(variant);
 }
 return [...ids];
}

export function parseWooVariantMetadataIds(input){
 return exactVariantIds(typeof input==='string'&&input.length<=1024?input.trim().split(/[,\s]+/):null);
}

function checkStop(stop){
 if(stop())throw Error('Product metadata check stopped.');
}

function gid(id,type){
 const prefix='gid://shopify/'+type+'/';
 return typeof id==='string'&&id.startsWith(prefix)&&/^[1-9]\d*$/.test(id.slice(prefix.length));
}

function validRevision(value){
 if(typeof value!=='string')return false;
 const time=Date.parse(value.endsWith('Z')?value:value+'Z');
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,19)===value.slice(0,19);
}

async function readScope(query,weightMode=false){
 const {shop,currentAppInstallation:app}=await query(scopeQuery);
 if(!gid(shop?.id,'Shop')||!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop.myshopifyDomain)||!gid(app?.id,'AppInstallation'))throw Error(changed);
 if(!app.accessScopes?.some(({handle})=>handle==='write_products'))throw Error('StoreClone needs its approved Shopify product permission.');
 if(weightMode&&!app.accessScopes.some(({handle})=>handle==='write_inventory'))throw Error('StoreClone needs its approved Shopify inventory permission.');
 return {shop:{id:shop.id,myshopifyDomain:shop.myshopifyDomain},installation:app.id};
}

function exactWooReader(conn,fetcher){
 return wooRead(conn,async(...args)=>{
  const response=await fetcher(...args);
  return response.ok&&(response.status!==200||response.headers.get('content-range')!==null)?{ok:false,status:400}:response;
 });
}

async function readSourceRows(read,path,ids,fields){
 // Edit context exposes stored metadata without storefront formatting or fallbacks.
 const {body,total,pages}=await read(path,{include:ids.join(','),page:1,per_page:25,orderby:'id',order:'asc',status:'publish',context:'edit',
  _fields:'id,status,date_modified_gmt,'+fields});
 if(!Array.isArray(body)||total!==String(body.length)||pages!==(body.length?'1':'0')||
    body.some((row,i)=>!ids.includes(row?.id)||i>0&&row.id<=body[i-1].id))throw Error('WooCommerce did not return a complete exact product selection.');
 return new Map(body.map(row=>[row.id,row]));
}

function validOwner(row){
 return gid(row?.id,'Product')&&typeof row.handle==='string'&&!!row.handle&&productStatuses.has(row.status)&&
  Object.hasOwn(row,'metafield');
}

async function readTargets(ids,query,fieldKey,variantMode=false){
 if(!ids.length)return new Map();
 const weightMode=fieldKey===weightFieldKey;
 const {nodes}=await (weightMode?query(weightTargetsQuery,{ids}):query(variantMode?variantTargetsQuery:targetsQuery,{ids,key:fieldKey}));
 if(!Array.isArray(nodes)||nodes.length!==ids.length||nodes.some((row,index)=>row!==null&&
    (row?.id!==ids[index]||!validOwner(variantMode?row.product:row)||!Object.hasOwn(row,weightMode?'inventoryItem':'productMetadata'))))throw Error(changed);
 return new Map(nodes.filter(Boolean).map(row=>[row.id,row]));
}

function hasExactValue(metafield,value,field){
 if(metafield?.type!==field.type)return false;
 if(metafield.value===value)return true;
 if(field.type!=='json')return false;
 try{return canonicalJson(metafield.value)===canonicalJson(value);}catch{return false;}
}

function sourceOptionKey(parent,variant){
 if(!Array.isArray(parent.attributes)||!Array.isArray(variant.attributes))return null;
 const attributes=parent.attributes.filter(attribute=>attribute?.variation===true);
 if(attributes.length!==variant.attributes.length)return null;
 const optionValues=[];
 for(const attribute of attributes){
  const matches=variant.attributes.filter(row=>attribute.id?row?.id===attribute.id:row?.name===attribute.name);
  if(matches.length!==1||!Array.isArray(attribute.options)||!attribute.options.includes(matches[0].option))return null;
  optionValues.push({optionName:attribute.name,name:matches[0].option});
 }
 return sourceVariantOptionKey({expected:{optionValues}});
}

function variantSource(parent,variant,weightUnit){
 if(variant.status!=='publish'||!validRevision(variant.date_modified_gmt)||
    variant.parent_id!=null&&variant.parent_id!==parent.id)return null;
 const sku=variant.sku,optionKey=sourceOptionKey(parent,variant);
 if(!optionKey||typeof sku!=='string'||!sku||sku==='0'||sku!==sku.trim()||sku.length>100||/[,\p{Cc}\p{Cs}]/u.test(sku))return null;
 if(weightUnit){
  if(variant.virtual!==false||variant.downloadable!==false||typeof variant.weight!=='string'||typeof parent.weight!=='string')return null;
  const weight=shippingMetadata(parent,variant,{weight:weightUnit}).inventoryItem.measurement?.weight;
  return {sku,optionKey,revision:variant.date_modified_gmt,parentRevision:parent.date_modified_gmt,value:weight?.value>0?weight:null};
 }
 if(!Array.isArray(variant.meta_data))return null;
 const googleKeys=variant.meta_data.filter(row=>typeof row?.key==='string'&&row.key.startsWith('_wc_gla_')).map(row=>row.key);
 if(new Set(googleKeys).size!==googleKeys.length)return null;
 return {sku,optionKey,revision:variant.date_modified_gmt,parentRevision:parent.date_modified_gmt,value:googleField.project(variant)};
}

async function readVariantSources(read,sourceIds,stop,weightUnit){
 const groups=new Map(),sources=new Map();
 for(const sourceId of sourceIds){
  const [parentId,variantId]=sourceId.split(':').map(Number);
  if(!groups.has(parentId))groups.set(parentId,[]);
  groups.get(parentId).push(variantId);
 }
 const parents=await readSourceRows(read,'products',[...groups.keys()],weightUnit?'type,attributes,variations,weight':'type,attributes,variations');
 for(const batch of batches([...parents.values()],4)){
  checkStop(stop);
  await Promise.all(batch.map(async parent=>{
   const {id,variations}=parent;
   if(parent.status!=='publish'||parent.type!=='variable'||!validRevision(parent.date_modified_gmt)||
      !Array.isArray(variations)||!variations.every(positiveId)||new Set(variations).size!==variations.length)return;
   const requested=groups.get(id).filter(variantId=>variations.includes(variantId));
   if(!requested.length)return;
   const variants=await readSourceRows(read,`products/${id}/variations`,requested,weightUnit?'parent_id,sku,attributes,weight,virtual,downloadable':'parent_id,sku,attributes,meta_data');
   for(const row of variants.values()){
    const source=variantSource(parent,row,weightUnit);
    if(source)sources.set(`${id}:${row.id}`,{...source,parentId:id,variantId:row.id});
   }
  }));
 }
 return sources;
}

async function readVariantOwners(query,skus){
 const index=new Map();
 if(!skus.length)return index;
 const requested=new Set(skus.map(sku=>sku.toLowerCase()));
 const q=[...new Set(skus)].map(sku=>'sku:'+JSON.stringify(sku)).join(' OR ');
 const {productVariants}=await query(variantOwnersQuery,{q});
 const nodes=productVariants?.nodes;
 if(productVariants?.pageInfo?.hasNextPage!==false||!Array.isArray(nodes)||nodes.length>100||
    nodes.some(row=>!gid(row?.id,'ProductVariant')||!gid(row.product?.id,'Product')||row.sku!==null&&typeof row.sku!=='string')||
    new Set(nodes.map(row=>row.id)).size!==nodes.length)throw Error(changed);
 for(const row of nodes){
  const key=row.sku?.trim().toLowerCase();
  if(!requested.has(key))continue;
  index.set(key,index.has(key)?null:row);
 }
 return index;
}

function validWeight(weight){
 return weight===null||weight&&Object.hasOwn(weightToGrams,weight.unit)&&Number.isFinite(weight.value)&&weight.value>=0&&weight.value<=1e9;
}

function sameWeight(left,right){
 if(!left||!right||!validWeight(left)||!validWeight(right))return false;
 const a=left.value*weightToGrams[left.unit],b=right.value*weightToGrams[right.unit];
 return Math.abs(a-b)<=Math.max(a,b)*Number.EPSILON*4;
}

function weightTarget(target){
 const item=target.inventoryItem,weight=item?.measurement?.weight,barcodes=variantBarcodeValues(target.barcodes);
 if(!gid(item?.id,'InventoryItem')||typeof item.tracked!=='boolean'||typeof item.requiresShipping!=='boolean'||
    !validWeight(weight)||item.variants?.pageInfo?.hasNextPage!==false||
    !Array.isArray(item.variants.nodes)||item.variants.nodes.length!==1||item.variants.nodes[0]?.id!==target.id||
    typeof target.price!=='string'||(target.compareAtPrice!==null&&typeof target.compareAtPrice!=='string')||
    !barcodes||!['DENY','CONTINUE'].includes(target.inventoryPolicy)||
    target.inventoryQuantity!==null&&!Number.isSafeInteger(target.inventoryQuantity))return null;
 return {id:item.id,tracked:item.tracked,requiresShipping:item.requiresShipping,price:target.price,
  compareAtPrice:target.compareAtPrice,barcodes,inventoryPolicy:target.inventoryPolicy,inventoryQuantity:target.inventoryQuantity};
}

async function inspectVariants(conn,sourceIds,mappings,{query,fetcher,stop},weightMode){
 const read=exactWooReader(conn,fetcher);
 let weightUnit;
 if(weightMode){
  const {body}=await read('settings/products/woocommerce_weight_unit');
  if(body.id!=='woocommerce_weight_unit'||!weightUnits.has(body.value))throw Error('WooCommerce did not verify its configured weight unit.');
  weightUnit=body.value;
 }
 const sources=await readVariantSources(read,sourceIds,stop,weightUnit);
 const candidates=[...sources.values()].filter(row=>row.value);
 const verifiedWoo=new Set();
 for(const batch of batches(candidates,4)){
  await Promise.all(batch.map(async ({parentId,variantId,sku})=>{
   checkStop(stop);
   try{
    await verifyWooSkuOwners(read,[{id:variantId,parent_id:parentId,sku}],stop,{allStatuses:true});
    verifiedWoo.add(variantId);
   }catch(error){
    if(error?.linkReviewReason!=='woo_sku_ownership_unverified')throw error;
   }
  }));
 }
 checkStop(stop);
 const owners=await readVariantOwners(query,candidates.map(row=>row.sku));
 const targets=await readTargets([...new Set([...owners.values()].filter(Boolean).map(row=>row.id))],query,weightMode?weightFieldKey:'google_product_attributes',true);
 return sourceIds.map(sourceId=>{
  const source=sources.get(sourceId);
  if(!source)return held(sourceId,'WooCommerce did not verify the published variation and its options.');
  if(!source.value)return {sourceId,status:'empty'};
  if(!verifiedWoo.has(source.variantId))return held(sourceId,'The variation SKU is not unique in WooCommerce.');
  const owner=owners.get(source.sku.toLowerCase()),target=targets.get(owner?.id);
  const marker=wooProductKey(conn.url,source.parentId),mapping=mappings.get(marker);
  if(!target||owner.sku!==source.sku||owner.product.id!==mapping?.id||target.product.id!==mapping.id||
     target.product.handle!==mapping.handle||target.product.metafield?.value!==marker||target.sku!==source.sku||
     shopifyVariantOptionKey(target)!==source.optionKey){
   return held(sourceId,'A unique Shopify source link, SKU and matching variant options are required.');
  }
  const identity={sourceId,shopifyProductId:target.product.id,shopifyVariantId:target.id,handle:target.product.handle,
   targetStatus:target.product.status,sku:source.sku,optionKey:source.optionKey,parentRevision:source.parentRevision,
   revision:source.revision,value:source.value};
  if(weightMode){
   const inventory=weightTarget(target);
   if(!inventory||target.product.status==='ARCHIVED')return held(sourceId,'Shopify could not verify the variant and its single inventory owner.');
   if(!inventory.requiresShipping)return held(sourceId,'The Shopify variant must require shipping before its weight can be filled.');
   const currentWeight=target.inventoryItem.measurement.weight;
   if(sameWeight(currentWeight,source.value))return {...identity,inventory,currentWeight,status:'present'};
   if(currentWeight&&currentWeight.value!==0)return held(sourceId,'The existing Shopify weight differs from WooCommerce.');
   return {...identity,inventory,currentWeight,status:'ready'};
  }
  if(hasExactValue(target.productMetadata,source.value,googleField))return {...identity,status:'present'};
  if(target.productMetadata!==null)return held(sourceId,'The existing Shopify field differs from WooCommerce.');
  return {...identity,status:'ready'};
 });
}

async function readMappings(query,stop){
 const cursors=new Set();
 const {productMappings}=await readOrderCatalog(async(...args)=>{
  checkStop(stop);
  const data=await query(...args),{nodes,pageInfo}=data?.products??{};
  if(!Array.isArray(nodes)||typeof pageInfo?.hasNextPage!=='boolean'||pageInfo.hasNextPage&&!nodes.length||
     nodes.some(row=>!gid(row?.id,'Product')||typeof row.handle!=='string'||!row.handle||
      row.metafield!==null&&typeof row.metafield?.value!=='string'))throw Error(changed);
  if(pageInfo.hasNextPage){
   const cursor=pageInfo.endCursor;
   if(typeof cursor!=='string'||!cursor||cursors.has(cursor))throw Error(changed);
   cursors.add(cursor);
  }
  return data;
 });
 return productMappings;
}

async function inspect(conn,sourceIds,fieldKey,{query,fetcher,stop}){
 checkStop(stop);
 const field=fieldTypes[fieldKey];
 const weightMode=fieldKey===weightFieldKey;
 const scope=await readScope(query,weightMode);
 const productMappings=await readMappings(query,stop);
 checkStop(stop);
 if(isVariantField(fieldKey)){
  const rows=await inspectVariants(conn,sourceIds,productMappings,{query,fetcher,stop},weightMode);
  if(!sameJson(scope,await readScope(query,weightMode)))throw Error(changed);
  checkStop(stop);
  return {scope,rows};
 }
 const source=await readSourceRows(exactWooReader(conn,fetcher),'products',sourceIds,field.source);
 const targets=await readTargets([...new Set(sourceIds.map(id=>productMappings.get(wooProductKey(conn.url,id))?.id).filter(Boolean))],query,fieldKey);
 if(!sameJson(scope,await readScope(query)))throw Error(changed);
 checkStop(stop);
 const rows=sourceIds.map(sourceId=>{
  const product=source.get(sourceId);
  if(product?.status!=='publish'||!validRevision(product.date_modified_gmt))return held(sourceId,'WooCommerce did not verify the published product and its revision.');
  const value=field.project(product);
  if(value===null)return held(sourceId,'WooCommerce did not return a supported value for this field.');
  const marker=wooProductKey(conn.url,sourceId), mapping=productMappings.get(marker), target=targets.get(mapping?.id);
  if(!target||target.handle!==mapping.handle||target.metafield?.value!==marker)return held(sourceId,'A unique Shopify source link is required.');
  const identity={sourceId,shopifyProductId:target.id,handle:target.handle,targetStatus:target.status};
  const revision=product.date_modified_gmt;
  if(!value)return {...identity,status:'empty'};
  if(hasExactValue(target.productMetadata,value,field))return {...identity,revision,value,status:'present'};
  if(target.productMetadata!==null)return {...identity,status:'held',reason:'The existing Shopify field differs from WooCommerce.'};
  return {...identity,revision,value,status:'ready'};
 });
 return {scope,rows};
}

function canonicalConnection(conn){
 return wooApiConnection(conn);
}

function sameTarget(target,origin,row){
 const owner=row.shopifyVariantId?target?.product:target;
 const sourceId=row.shopifyVariantId?Number(row.sourceId.split(':')[0]):row.sourceId;
 return owner?.id===row.shopifyProductId&&owner.metafield?.value===wooProductKey(origin,sourceId)&&
  owner.handle===row.handle&&owner.status===row.targetStatus&&(!row.shopifyVariantId||
   target.id===row.shopifyVariantId&&target.sku===row.sku&&shopifyVariantOptionKey(target)===row.optionKey);
}

async function applyVariantWeights(conn,ids,approval,{query,fetcher,stop}){
 checkStop(stop);
 const initial=await readHistoryLock(query);
 if(initial.ownerId!==approval.scope.installation||initial.pending)throw Error('Reconcile the pending StoreClone write before filling variant weights.');
 const groups=new Map();
 for(const id of ids){
  const productId=approval.ready.get(id).shopifyProductId;
  if(!groups.has(productId))groups.set(productId,[]);
  groups.get(productId).push(id);
 }
 const inventoryIds=ids.map(id=>approval.ready.get(id).inventory.id);
 if(new Set(inventoryIds).size!==ids.length)throw Error(changed);
 const token=await fingerprint([conn.url,weightFieldKey,ids,inventoryIds]);
 const lock=await writeHistoryLock(query,initial,{entity:'product_updates',token,started:Date.now()});
 const owns=async()=>{
  const current=await readHistoryLock(query);
  return current.ownerId===lock.ownerId&&current.compareDigest===lock.compareDigest&&sameJson(current.pending,lock.pending);
 };
 const results=[];
 let uncertain=false;
 try {
  for(const [productId,sourceIds] of groups){
   const {scope,rows}=await inspect(conn,sourceIds,weightFieldKey,{query,fetcher,stop});
   if(!sameJson(scope,approval.scope)||rows.some(row=>{
    const prior=approval.ready.get(row.sourceId);
    return !['ready','present'].includes(row.status)||!sameJson({...row,status:'ready',
     currentWeight:row.status==='present'?prior.currentWeight:row.currentWeight},prior);
   }))throw Error(changed);
   const writes=rows.filter(row=>row.status==='ready');
   if(writes.length){
    const variants=writes.map(row=>({id:row.shopifyVariantId,inventoryItem:{measurement:{weight:row.value}}}));
    const targetIds=rows.map(row=>row.shopifyVariantId);
    if(!await owns()||Date.now()-lock.pending.started>=15*60*1000)throw Error('The StoreClone write claim changed. Run a fresh preview.');
    checkStop(stop);
    uncertain=true;
    let rejected=false;
    try {
     const {productVariantsBulkUpdate:receipt}=await query(weightMutation,{productId,variants},{retryThrottles:false});
     rejected=receipt?.userErrors?.length>0&&(!receipt.productVariants||receipt.productVariants.length===0);
    } catch { /* Read back before settling an ambiguous response. */ }
    const targets=await readTargets(targetIds,query,weightFieldKey,true).catch(()=>null);
    const matches=targets&&sameJson(scope,await readScope(query,true).catch(()=>null))&&rows.every(row=>{
     const target=targets.get(row.shopifyVariantId);
     return sameTarget(target,conn.url,row)&&sameJson(weightTarget(target),row.inventory);
    });
    const readWeight=row=>targets.get(row.shopifyVariantId).inventoryItem.measurement.weight;
    if(matches&&rows.every(row=>sameWeight(readWeight(row),row.value)))uncertain=false;
    else if(matches&&rejected&&rows.every(row=>sameJson(readWeight(row),row.currentWeight))){
     uncertain=false;
     throw Error('Shopify rejected the variant weights. Run a fresh preview.');
    }else throw Error(unverified);
   }
   for(const {sourceId,shopifyProductId,shopifyVariantId,status} of rows){
    results.push({sourceId,shopifyProductId,shopifyVariantId,status:status==='ready'?'saved':'present'});
   }
  }
 } finally {
  if(!uncertain&&await owns())await writeHistoryLock(query,lock,null);
 }
 return {shop:approval.scope.shop,rows:results};
}

export async function previewProductMetadata(conn,{fieldKey='short_description',sourceIds,query=adminQuery,fetcher=fetch,stop=()=>false}={}){
 if(fieldKey!==weightFieldKey&&!Object.hasOwn(fieldTypes,fieldKey))throw Error('Choose a supported WooCommerce product field.');
 const source=canonicalConnection(conn);
 const ids=isVariantField(fieldKey)?exactVariantIds(sourceIds):exactIds(sourceIds);
 const {scope,rows}=await inspect(source,ids,fieldKey,{query,fetcher,stop});
 const preview={shop:{...scope.shop},rows:rows.map(({revision,parentRevision,value,targetStatus,sku,optionKey,inventory,...row})=>row.status==='ready'?{...row,value}:row)};
 approvals.set(preview,{origin:source.url,apiOrigin:wooApiOrigin(source),scope,fieldKey,ready:new Map(rows.filter(row=>row.status==='ready').map(row=>[row.sourceId,row]))});
 return preview;
}

export async function applyProductMetadata(preview,conn,{fieldKey,sourceIds,confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false}={}){
 const approval=approvals.get(preview),source=canonicalConnection(conn),variantMode=isVariantField(approval?.fieldKey);
 if(confirmed!==true||!approval||fieldKey!==undefined&&approval.fieldKey!==fieldKey||approval.origin!==source.url||approval.apiOrigin!==wooApiOrigin(source)){
  throw Error('Confirm the selected products from the current preview.');
 }
 const ids=variantMode?exactVariantIds(sourceIds):exactIds(sourceIds);
 if(ids.some(id=>!approval.ready.has(id)))throw Error('Confirm the selected products from the current preview.');
 approvals.delete(preview);
 if(approval.fieldKey===weightFieldKey)return applyVariantWeights(source,ids,approval,{query,fetcher,stop});
 const {fieldKey:approvedField}=approval,field=fieldTypes[approvedField],key=variantMode?'google_product_attributes':approvedField;
 const {scope,rows}=await inspect(source,ids,approvedField,{query,fetcher,stop});
 if(!sameJson(scope,approval.scope)||rows.some(row=>!['ready','present'].includes(row.status)||
    !sameJson({...row,status:'ready'},approval.ready.get(row.sourceId))))throw Error(changed);
 const writes=rows.filter(row=>row.status==='ready');
 if(writes.length){
  const lock=await readHistoryLock(query);
  if(lock.ownerId!==scope.installation||lock.pending)throw Error('Reconcile the pending StoreClone write before filling product fields.');
  const ownerId=row=>row.shopifyVariantId??row.shopifyProductId;
  const targetIds=rows.map(ownerId);
  const latest=await readTargets(targetIds,query,key,variantMode);
  if(rows.some(row=>{
   const target=latest.get(ownerId(row));
   return !sameTarget(target,source.url,row)||(row.status==='ready'?target.productMetadata!==null:!hasExactValue(target.productMetadata,row.value,field));
  }))throw Error(changed);
  if(variantMode){
   const owners=await readVariantOwners(query,rows.map(row=>row.sku));
   if(rows.some(row=>{
    const owner=owners.get(row.sku.toLowerCase());
    return owner?.id!==row.shopifyVariantId||owner.sku!==row.sku||owner.product.id!==row.shopifyProductId;
   }))throw Error(changed);
  }
  checkStop(stop);
  const fields=writes.map(row=>({namespace,key,type:field.type,ownerId:ownerId(row),value:row.value,compareDigest:null}));
  try {
   const {metafieldsSet:receipt}=await query(saveMutation,{fields},{retryThrottles:false});
   if(receipt?.userErrors?.length!==0||receipt.metafields?.length!==fields.length||fields.some(input=>!receipt.metafields.some(row=>
      row?.owner?.id===input.ownerId&&row.namespace===namespace&&row.key===key&&hasExactValue(row,input.value,field))))throw Error(unverified);
   const targets=await readTargets(targetIds,query,key,variantMode);
   if(!sameJson(scope,await readScope(query))||rows.some(row=>{
    const target=targets.get(ownerId(row));
    return !sameTarget(target,source.url,row)||!hasExactValue(target.productMetadata,row.value,field);
   }))throw Error(unverified);
  } catch {throw Error(unverified);}
 }
 return {shop:scope.shop,rows:rows.map(({sourceId,shopifyProductId,shopifyVariantId,status})=>
  ({sourceId,shopifyProductId,...shopifyVariantId&&{shopifyVariantId},status:status==='ready'?'saved':'present'}))};
}
