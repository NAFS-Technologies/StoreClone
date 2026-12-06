import {adminQuery,readOrderCatalog} from '../../app-home/src/admin.js';
import {readHistoryLock} from '../../app-home/src/additional.js';
import {plainDescription} from '../../app-home/src/fidelity.js';
import {positiveId,sameJson} from '../../app-home/src/values.js';
import {connection,wooProductKey,wooRead} from '../../app-home/src/woo.js';
import {parseProductLinkIds} from './targeted-product-links.js';

const scopeQuery=`query StoreCloneShortDescriptionScope {
 shop { id myshopifyDomain } currentAppInstallation { id accessScopes { handle } }
}`;
const targetsQuery=`query StoreCloneShortDescriptionTargets($ids:[ID!]!) {
 nodes(ids:$ids) { ... on Product {
  id handle status
  metafield(namespace:"$app",key:"storeclone_source_identity") { value }
  shortDescription:metafield(namespace:"woocommerce",key:"short_description") { type value }
 } }
}`;
const saveMutation=`mutation StoreCloneSaveShortDescriptions($fields:[MetafieldsSetInput!]!) {
 metafieldsSet(metafields:$fields) {
  metafields { owner { ... on Product { id } } namespace key type value } userErrors { code }
 }
}`;
const field={namespace:'woocommerce',key:'short_description',type:'multi_line_text_field'};
const productStatuses=new Set(['ACTIVE','DRAFT','UNLISTED','ARCHIVED']);
const approvals=new WeakMap();
const changed='The source or Shopify product changed. Run a fresh preview.';
const unverified='Shopify could not verify the selected short descriptions. Run a fresh preview to check the outcome.';
const held=(sourceId,reason)=>({sourceId,status:'held',reason});

function exactIds(ids){
 if(!Array.isArray(ids)||ids.length>25||!ids.every(positiveId))throw Error('Enter up to 25 different WooCommerce product IDs.');
 return parseProductLinkIds(ids.join(','));
}

function checkStop(stop){
 if(stop())throw Error('Short description check stopped.');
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

async function readScope(query){
 const {shop,currentAppInstallation:app}=await query(scopeQuery);
 if(!gid(shop?.id,'Shop')||!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop.myshopifyDomain)||!gid(app?.id,'AppInstallation'))throw Error(changed);
 if(!app.accessScopes?.some(({handle})=>handle==='write_products'))throw Error('StoreClone needs its approved Shopify product permission.');
 return {shop:{id:shop.id,myshopifyDomain:shop.myshopifyDomain},installation:app.id};
}

async function readSource(conn,ids,fetcher){
 const read=wooRead(conn,async(...args)=>{
  const response=await fetcher(...args);
  return response.ok&&(response.status!==200||response.headers.get('content-range')!==null)?{ok:false,status:400}:response;
 });
 // WooCommerce applies storefront formatting to short descriptions in view context.
 const {body,total,pages}=await read('products',{include:ids.join(','),page:1,per_page:25,orderby:'id',order:'asc',status:'publish',context:'edit',
  _fields:'id,status,date_modified_gmt,short_description'});
 if(!Array.isArray(body)||total!==String(body.length)||pages!==(body.length?'1':'0')||
    body.some((row,i)=>!ids.includes(row?.id)||i>0&&row.id<=body[i-1].id))throw Error('WooCommerce did not return a complete exact product selection.');
 return new Map(body.map(row=>[row.id,row]));
}

async function readTargets(ids,query){
 if(!ids.length)return new Map();
 const {nodes}=await query(targetsQuery,{ids});
 if(!Array.isArray(nodes)||nodes.length!==ids.length||nodes.some((row,index)=>row!==null&&
    (row?.id!==ids[index]||typeof row.handle!=='string'||!row.handle||!productStatuses.has(row.status)||
     !Object.hasOwn(row,'metafield')||!Object.hasOwn(row,'shortDescription'))))throw Error(changed);
 return new Map(nodes.filter(Boolean).map(row=>[row.id,row]));
}

function hasExactValue(metafield,value){
 return metafield?.type===field.type&&metafield.value===value;
}

async function inspect(conn,sourceIds,{query,fetcher,stop}){
 checkStop(stop);
 const scope=await readScope(query);
 const {productMappings}=await readOrderCatalog(async(...args)=>{
  checkStop(stop);
  const data=await query(...args),{nodes,pageInfo}=data?.products??{};
  if(!Array.isArray(nodes)||typeof pageInfo?.hasNextPage!=='boolean'||pageInfo.hasNextPage&&!nodes.length||
     nodes.some(row=>!gid(row?.id,'Product')||typeof row.handle!=='string'||!row.handle||
      row.metafield!==null&&typeof row.metafield?.value!=='string'))throw Error(changed);
  return data;
 });
 checkStop(stop);
 const source=await readSource(conn,sourceIds,fetcher);
 const targets=await readTargets([...new Set(sourceIds.map(id=>productMappings.get(wooProductKey(conn.url,id))?.id).filter(Boolean))],query);
 if(!sameJson(scope,await readScope(query)))throw Error(changed);
 checkStop(stop);
 const rows=sourceIds.map(sourceId=>{
  const product=source.get(sourceId);
  if(product?.status!=='publish'||typeof product.short_description!=='string'||product.short_description.length>1000000||
     !validRevision(product.date_modified_gmt))return held(sourceId,'WooCommerce did not verify the published product and its revision.');
  const marker=wooProductKey(conn.url,sourceId), mapping=productMappings.get(marker), target=targets.get(mapping?.id);
  if(!target||target.handle!==mapping.handle||target.metafield?.value!==marker)return held(sourceId,'A unique Shopify source link is required.');
  const identity={sourceId,shopifyProductId:target.id,handle:target.handle,targetStatus:target.status};
  const value=plainDescription(product.short_description,20000);
  const revision=product.date_modified_gmt;
  if(!value)return {...identity,status:'empty'};
  if(hasExactValue(target.shortDescription,value))return {...identity,revision,value,status:'present'};
  if(target.shortDescription!==null)return {...identity,status:'held',reason:'An existing short description differs from WooCommerce.'};
  return {...identity,revision,value,status:'ready'};
 });
 return {scope,rows};
}

function canonicalConnection(conn){
 return connection(conn?.url,conn?.key,conn?.secret);
}

function sameTarget(target,origin,row){
 return target?.metafield?.value===wooProductKey(origin,row.sourceId)&&target.handle===row.handle&&target.status===row.targetStatus;
}

export async function previewShortDescriptions(conn,{sourceIds,query=adminQuery,fetcher=fetch,stop=()=>false}={}){
 const source=canonicalConnection(conn);
 const {scope,rows}=await inspect(source,exactIds(sourceIds),{query,fetcher,stop});
 const preview={shop:{...scope.shop},rows:rows.map(({revision,value,targetStatus,...row})=>row.status==='ready'?{...row,value}:row)};
 approvals.set(preview,{origin:source.url,scope,ready:new Map(rows.filter(row=>row.status==='ready').map(row=>[row.sourceId,row]))});
 return preview;
}

export async function applyShortDescriptions(preview,conn,{sourceIds,confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false}={}){
 const approval=approvals.get(preview),source=canonicalConnection(conn),ids=exactIds(sourceIds);
 if(confirmed!==true||!approval||approval.origin!==source.url||ids.some(id=>!approval.ready.has(id)))throw Error('Confirm the selected products from the current preview.');
 approvals.delete(preview);
 const {scope,rows}=await inspect(source,ids,{query,fetcher,stop});
 if(!sameJson(scope,approval.scope)||rows.some(row=>!['ready','present'].includes(row.status)||
    !sameJson({...row,status:'ready'},approval.ready.get(row.sourceId))))throw Error(changed);
 const writes=rows.filter(row=>row.status==='ready');
 if(writes.length){
  const lock=await readHistoryLock(query);
  if(lock.ownerId!==scope.installation||lock.pending)throw Error('Reconcile the pending StoreClone write before filling short descriptions.');
  const targetIds=rows.map(row=>row.shopifyProductId);
  const latest=await readTargets(targetIds,query);
  if(rows.some(row=>{
   const target=latest.get(row.shopifyProductId);
   return !sameTarget(target,source.url,row)||(row.status==='ready'?target.shortDescription!==null:!hasExactValue(target.shortDescription,row.value));
  }))throw Error(changed);
  checkStop(stop);
  const fields=writes.map(row=>({...field,ownerId:row.shopifyProductId,value:row.value,compareDigest:null}));
  try {
   const {metafieldsSet:receipt}=await query(saveMutation,{fields},{retryThrottles:false});
   if(receipt?.userErrors?.length!==0||receipt.metafields?.length!==fields.length||fields.some(input=>!receipt.metafields.some(row=>
      row?.owner?.id===input.ownerId&&row.namespace===field.namespace&&row.key===field.key&&hasExactValue(row,input.value))))throw Error(unverified);
   const targets=await readTargets(targetIds,query);
   if(!sameJson(scope,await readScope(query))||rows.some(row=>{
    const target=targets.get(row.shopifyProductId);
    return !sameTarget(target,source.url,row)||!hasExactValue(target.shortDescription,row.value);
   }))throw Error(unverified);
  } catch {throw Error(unverified);}
 }
 return {shop:scope.shop,rows:rows.map(({sourceId,shopifyProductId,status})=>({sourceId,shopifyProductId,status:status==='ready'?'saved':'present'}))};
}
