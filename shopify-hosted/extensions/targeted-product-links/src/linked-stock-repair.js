import {adminQuery, readOrderCatalog} from '../../app-home/src/admin.js';
import {readHistoryLock, writeHistoryLock} from '../../app-home/src/additional.js';
import {verifyWooSkuOwners} from '../../app-home/src/renamed-product-link.js';
import {fingerprint, positiveId, sameJson} from '../../app-home/src/values.js';
import {wooApiConnection, wooApiOrigin, wooPages, wooProductKey, wooRead} from '../../app-home/src/woo.js';
import {catalogSourceMarker, shopifyVariantOptionKey, sourceVariantOptionKey} from '../../catalog-audit/src/compare-catalog-audit.js';
import {readStockTrackingEvidence} from '../../catalog-audit/src/stock-tracking-evidence.js';
import {readWooCatalogAudit} from '../../catalog-audit/src/woo-catalog-audit.js';

const SCOPE=`query StoreCloneLinkedStockScope($id:ID!){shop{id myshopifyDomain} currentAppInstallation{id accessScopes{handle}} location(id:$id){id name isActive}}`;
const OWNERS=`query StoreCloneDuplicateTrackingOwners($q:String!) {
  shop{id myshopifyDomain}
  currentAppInstallation{id}
  productVariants(first:20,query:$q){nodes{id sku product{id}} pageInfo{hasNextPage}}
}`;
const VARIANT_LINK=`query StoreCloneLinkedVariantSource($id:ID!) {
  shop{id myshopifyDomain}
  currentAppInstallation{id}
  productVariant(id:$id){id sku product{id}
    metafield(namespace:"$app",key:"storeclone_source_identity"){type value compareDigest}}
}`;
const ENABLE=`mutation StoreCloneEnableDuplicateTracking($id:ID!,$input:InventoryItemInput!) {
  inventoryItemUpdate(id:$id,input:$input){inventoryItem{id tracked} userErrors{field}}
}`;
const ACTIVATE=`mutation StoreCloneActivateLinkedLevel($id:ID!,$location:ID!,$key:String!){inventoryActivate(inventoryItemId:$id,locationId:$location,available:0) @idempotent(key:$key){inventoryLevel{id} userErrors{field}}}`;
const SET=`mutation StoreCloneSetLinkedQuantity($input:InventorySetQuantitiesInput!,$key:String!){inventorySetQuantities(input:$input) @idempotent(key:$key){inventoryAdjustmentGroup{__typename} userErrors{field}}}`;
const phases=new Set(['tracking','activation','quantity']);
const stockStatuses=new Set(['ACTIVE','UNLISTED','DRAFT']);
const digest=/^[a-f0-9]{64}$/;
const numeric=/^[1-9]\d{0,19}$/;
const approval=new WeakMap();
const changed='The exact WooCommerce ownership or Shopify stock could not be verified. Preview again.';
const uncertain='A stock step could not be verified. Reopen the exact preview to reconcile the saved step.';
const busy='Reconcile the pending StoreClone write before repairing this variant.';
const stopped='Stock repair stopped. Preview the current state before continuing.';
const rejected='Shopify rejected this stock step. Run a fresh preview before continuing.';
const known=new Set([changed,uncertain,busy,stopped,rejected,'Select an active Shopify inventory location.',
  'The selected Shopify inventory level is inactive. Review it before repairing this variant.',
  'StoreClone needs its approved Shopify inventory permission.']);
const reason=error=>known.has(error?.message)?error.message:changed;

function checkStop(stop){if(stop())throw Error(stopped);}
function gid(value,type){
  const prefix='gid://shopify/'+type+'/';
  return typeof value==='string'&&value.startsWith(prefix)&&numeric.test(value.slice(prefix.length));
}
function parse({wooProductId,shopifyVariantId,locationId}={}){
  const id=String(wooProductId??'').trim(), raw=typeof shopifyVariantId==='string'?shopifyVariantId.trim():'';
  const variant=numeric.test(raw)?'gid://shopify/ProductVariant/'+raw:raw;
  if(!numeric.test(id)||!positiveId(Number(id))||!gid(variant,'ProductVariant')||!gid(locationId,'Location')){
    throw Error('Enter one WooCommerce product ID, one Shopify variant ID, and an inventory location.');
  }
  return {wooProductId:Number(id),shopifyVariantId:variant,locationId};
}

async function scopeFor(query,id){
  const {shop,currentAppInstallation:app,location}=await query(SCOPE,{id});
  if(!gid(shop?.id,'Shop')||!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop?.myshopifyDomain??'')||!gid(app?.id,'AppInstallation'))throw Error(changed);
  if(!app.accessScopes?.some(scope=>scope.handle==='write_inventory'))throw Error('StoreClone needs its approved Shopify inventory permission.');
  if(location?.id!==id||location.isActive!==true||typeof location.name!=='string'||!location.name.trim())throw Error('Select an active Shopify inventory location.');
  return {shop:{id:shop.id,myshopifyDomain:shop.myshopifyDomain},installation:app.id,location:{id,name:location.name}};
}

async function duplicateVariantSource(conn,scope,parent,variant,matches,{query,read,stop}){
  if(parent.raw.type!=='variable')throw Error(changed);
  const {shop,currentAppInstallation,productVariant}=await query(VARIANT_LINK,{id:variant.id});
  const binding=productVariant?.metafield;
  if(!sameJson(shop,scope.shop)||currentAppInstallation?.id!==scope.installation||
     productVariant?.id!==variant.id||productVariant.sku!==variant.sku||productVariant.product?.id!==variant.product.id||
     binding?.type!=='json'||typeof binding.value!=='string'||!digest.test(binding.compareDigest??''))throw Error(changed);
  const identity=JSON.parse(binding.value);
  if(!Array.isArray(identity)||identity.length!==3||identity[0]!==conn.url||identity[1]!=='woo:'+parent.id)throw Error(changed);
  const row=matches.find(({id})=>identity[2]==='woo:'+id);
  if(!row)throw Error(changed);
  const owners=await wooPages(async(path,params)=>{
    const page=await read(path,params);
    const expectedRows=Math.min(params.per_page,matches.length-(params.page-1)*params.per_page);
    if(page.total!==String(matches.length)||page.pages!==String(Math.ceil(matches.length/params.per_page))||
       page.body?.length!==expectedRows)throw Error(changed);
    return page;
  },'products',{cap:matches.length,stop,params:{sku:variant.sku,status:'any',context:'edit',_fields:'id,parent_id,sku'}});
  const ids=new Set(matches.map(({id})=>id));
  if(owners.length!==ids.size||owners.some(owner=>owner.parent_id!==parent.id||
    owner.sku!==variant.sku||!ids.has(owner.id)))throw Error(changed);
  return {row,binding:{digest:binding.compareDigest,owners:owners.map(({id})=>id)}};
}

async function sourceFor(conn,input,variant,scope,{query,fetcher,stop}){
  const audit=await readWooCatalogAudit(conn,{productIds:[input.wooProductId],fetcher,stop});
  const [parent]=audit.products, sku=variant.sku;
  if(!sku||sku.trim()!==sku||sku==='0'||sku.length>100||/[,\p{Cc}\p{Cs}]/u.test(sku)||
     audit.products.length!==1||parent?.id!==input.wooProductId||parent.raw.status!=='publish'||parent.variationEvidence!=='verified')throw Error(changed);
  const matches=parent.variants.filter(row=>typeof row.raw.sku==='string'&&row.raw.sku.trim().toLowerCase()===sku.toLowerCase());
  const read=wooRead(conn,fetcher);
  const duplicate=matches.length>1?await duplicateVariantSource(conn,scope,parent,variant,matches,{query,read,stop}):null;
  const row=duplicate?.row??matches[0],raw=row?.raw,stock=row?.stock;
  const quantity=stock?.quantity;
  if(!positiveId(row?.id)||raw.sku!==sku||raw.status!=='publish'||raw.virtual!==false||raw.downloadable===true||
     raw.manage_stock!==true||stock.tracked!==true||!Number.isSafeInteger(quantity)||Math.abs(quantity)>1e9)throw Error(changed);
  const stocked=quantity>0;
  if(stocked ? stock.status!=='instock'||!stock.policy :
     stock.status!=='outofstock'||stock.policy!=='DENY'||(raw.backorders??parent.raw.backorders)!=='no')throw Error(changed);
  const optionKey=sourceVariantOptionKey(row);
  if(!optionKey||shopifyVariantOptionKey(variant)!==optionKey)throw Error(changed);
  if(!duplicate)await verifyWooSkuOwners(read,[{id:row.id,parent_id:parent.raw.type==='variable'?parent.id:0,sku}],stop,{allStatuses:true});
  // Retain the saved identity for pending sold-out repairs.
  return {id:row.id,sku,quantity:quantity===0?0:quantity,optionKey,
    revision:raw.date_modified_gmt??parent.raw.date_modified_gmt??null,...(stocked?{policy:stock.policy}:{}),
    ...(duplicate?{variantBinding:duplicate.binding}:{})};
}

async function verifyLink(conn,scope,variant,sourceId,expectedPolicy,query){
  const {sku,product,inventoryItem}=variant;
  const marker=wooProductKey(conn.url,sourceId);
  if(!stockStatuses.has(product.status)||variant.inventoryPolicy!==expectedPolicy||catalogSourceMarker(product)!==marker||
    !inventoryItem.requiresShipping||inventoryItem.trackedEditable.locked||inventoryItem.sku!==sku)throw Error(changed);
  const {shop,currentAppInstallation,productVariants}=await query(OWNERS,{q:'sku:"'+sku.replace(/[\\":()*]/g,char=>'\\'+char)+'"'});
  if(!sameJson(shop,scope.shop)||currentAppInstallation?.id!==scope.installation||productVariants?.pageInfo?.hasNextPage!==false||
     !Array.isArray(productVariants.nodes)||productVariants.nodes.length>20||productVariants.nodes.some(row=>!gid(row?.id,'ProductVariant')||
     !gid(row.product?.id,'Product')||row.sku!==null&&typeof row.sku!=='string')||
     new Set(productVariants.nodes.map(row=>row.id)).size!==productVariants.nodes.length)throw Error(changed);
  const owners=productVariants.nodes.filter(row=>row.sku?.trim().toLowerCase()===sku.toLowerCase());
  if(owners.length!==1||owners[0].sku!==sku||owners[0].id!==variant.id||owners[0].product.id!==product.id)throw Error(changed);
  const cursors=new Set();
  const {productMappings}=await readOrderCatalog(async(...args)=>{
    const data=await query(...args),{nodes,pageInfo}=data?.products??{};
    if(!Array.isArray(nodes)||nodes.length>250||typeof pageInfo?.hasNextPage!=='boolean'||nodes.some(row=>!gid(row?.id,'Product')||
      typeof row.handle!=='string'||!row.handle||row.metafield!==null&&typeof row.metafield?.value!=='string'))throw Error(changed);
    if(pageInfo.hasNextPage){
      const cursor=pageInfo.endCursor;
      if(!nodes.length||typeof cursor!=='string'||!cursor||cursors.has(cursor))throw Error(changed);
      cursors.add(cursor);
    }
    return data;
  });
  if(productMappings.get(marker)?.id!==product.id)throw Error(changed);
}

function stockState(native,location,quantity){
  const {inventoryItem:item,inventoryQuantity,availableForSale}=native;
  const selected=item.levels.find(level=>level.location.id===location.id);
  if(selected&&!(selected.isActive&&selected.location.isActive))throw Error('The selected Shopify inventory level is inactive. Review it before repairing this variant.');
  const available=selected?.quantities.find(row=>row.name==='available')?.quantity??null;
  const otherLevels=item.levels.filter(level=>level!==selected);
  if(otherLevels.some(level=>level.quantities.some(row=>row.quantity!==0)))throw Error(changed);
  if(selected?.quantities.some(row=>row.quantity!==(['available','on_hand'].includes(row.name)?available:0)))throw Error(changed);
  if(quantity>0&&(!item.tracked||!(available>0)||!availableForSale))throw Error(changed);
  if(!item.tracked){
    if(available!==null&&available!==0||inventoryQuantity!==null&&inventoryQuantity!==0)throw Error(changed);
    return {phase:'tracking',available,selected,otherLevels};
  }
  if(inventoryQuantity!==(available??0)||availableForSale&&!(available>0)||
     available!==null&&available<0&&available!==quantity)throw Error(changed);
  const phase=!selected?'activation':available===quantity?'complete':'quantity';
  return {phase,available,selected,otherLevels};
}

async function observe(conn,input,{query,fetcher,stop}){
  checkStop(stop);
  const scope=await scopeFor(query,input.locationId);
  const variants=()=>readStockTrackingEvidence(scope.shop,[input.shopifyVariantId],{query,stop});
  const native=(await variants()).get(input.shopifyVariantId);
  const source=await sourceFor(conn,input,native,scope,{query,fetcher,stop});
  await verifyLink(conn,scope,native,input.wooProductId,source.policy??'DENY',query);
  const latest=(await variants()).get(input.shopifyVariantId);
  if(!sameJson(native,latest)||!sameJson(scope,await scopeFor(query,input.locationId)))throw Error(changed);
  const {phase,available,selected,otherLevels}=stockState(native,scope.location,source.quantity);
  if(source.variantBinding&&phase!=='quantity'&&phase!=='complete')throw Error(changed);
  const item=native.inventoryItem.id;
  const token=await fingerprint([conn.url,input,scope,source,native.product,item]);
  const other=await fingerprint(otherLevels);
  const level=selected?.id??null;
  checkStop(stop);
  return {scope,source,item,token,other,level,phase,available,tracked:native.inventoryItem.tracked};
}

function verifiedPending(lock,current){
  if(lock.ownerId!==current.scope.installation)throw Error(changed);
  if(!lock.pending)return false;
  const {token,entity,linkedStock}=lock.pending;
  if(entity!=='product_updates'||token!==current.token||linkedStock?.version!==1||!phases.has(linkedStock.phase)||
     !digest.test(linkedStock.other??'')||linkedStock.other!==current.other||
     !(linkedStock.level===null||typeof linkedStock.level==='string'))throw Error(busy);
  const {phase,level}=linkedStock;
  const zero=current.available===0;
  const reached=phase==='tracking'?current.tracked&&(current.available===null||zero)&&(!level||level===current.level):
    phase==='activation'?current.tracked&&current.level&&zero:
    current.phase==='complete'&&current.level===level;
  if(!reached)throw Error(uncertain);
  return true;
}

function wireOptions(query,fetcher,stop){return {query,fetcher:(url,options)=>fetcher(url,{...options,cache:'no-store'}),stop};}

export async function previewLinkedStockRepair(conn,request,{query=adminQuery,fetcher=fetch,stop=()=>false}={}){
  const input=parse(request), source=wooApiConnection(conn);
  let current;
  try {
    current=await observe(source,input,wireOptions(query,fetcher,stop));
    const lock=await readHistoryLock(query), recovering=verifiedPending(lock,current);
    const state=current.phase==='complete'&&!recovering?'already_corrected':'ready';
    const preview=describe(input,current,state);
    if(state==='ready')approval.set(preview,{origin:source.url,apiOrigin:wooApiOrigin(source),input,current,pending:lock.pending});
    return preview;
  } catch(error) {
    return {...describe(input,current,'held'),reason:reason(error)};
  }
}

function describe(input,current,state){
  return {state,shop:current?.scope.shop??null,wooProductId:input.wooProductId,wooVariantId:current?.source.id??null,
    shopifyVariantId:input.shopifyVariantId,sku:current?.source.sku??'',quantity:current?.source.quantity??null,
    available:current?.available??null,tracked:current?.tracked??null,location:current?.scope.location??{id:input.locationId,name:''},
    willActivate:Boolean(current&&!current.level)};
}

async function dispatch(query,current,key){
  const options={retryThrottles:false};
  if(current.phase==='tracking')return (await query(ENABLE,{id:current.item,input:{tracked:true}},options)).inventoryItemUpdate;
  if(current.phase==='activation')return (await query(ACTIVATE,{id:current.item,location:current.scope.location.id,key},options)).inventoryActivate;
  const quantity={inventoryItemId:current.item,locationId:current.scope.location.id,quantity:current.source.quantity,changeFromQuantity:current.available};
  return (await query(SET,{input:{name:'available',reason:'correction',quantities:[quantity]},key},options)).inventorySetQuantities;
}

export async function applyLinkedStockRepair(preview,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false}={}){
  const saved=approval.get(preview);
  if(confirmed!==true||!saved||saved.origin!==conn?.url||saved.apiOrigin!==wooApiOrigin(conn))throw Error('Confirm the current linked stock repair preview first.');
  approval.delete(preview);
  const source=wooApiConnection(conn), options=wireOptions(query,fetcher,stop);
  try {
    let current=await observe(source,saved.input,options), lock=await readHistoryLock(query);
    if(!sameJson(current,saved.current)||!sameJson(lock.pending,saved.pending))throw Error(changed);
    let repaired=verifiedPending(lock,current);
    for(let steps=0;steps<3&&current.phase!=='complete';steps++){
      checkStop(stop);
      const key=crypto.randomUUID();
      const pending={entity:'product_updates',token:current.token,started:Date.now(),
        linkedStock:{version:1,phase:current.phase,other:current.other,level:current.level,key}};
      lock=await writeHistoryLock(query,lock,pending);
      try {
        if(!sameJson(current,await observe(source,saved.input,options)))throw Error(changed);
        const live=await readHistoryLock(query);
        if(live.ownerId!==lock.ownerId||live.compareDigest!==lock.compareDigest||!sameJson(live.pending,pending)||
           Date.now()-pending.started>=15*60_000)throw Error(changed);
        checkStop(stop);
      } catch(error) {
        await writeHistoryLock(query,lock,null);
        throw error;
      }
      let response;
      try { response=await dispatch(query,current,key); }
      catch { /* Resolve lost responses through exact readback, without sending a second mutation. */ }
      const before=current;
      try {
        current=await observe(source,saved.input,{...options,stop:()=>false});
      } catch { throw Error(uncertain); }
      if(Array.isArray(response?.userErrors)&&response.userErrors.length&&sameJson(before,current)){
        await writeHistoryLock(query,lock,null);
        throw Error(rejected);
      }
      if(!verifiedPending(lock,current))throw Error(uncertain);
      repaired=true;
    }
    if(current.phase!=='complete')throw Error(uncertain);
    if(lock.pending)await writeHistoryLock(query,lock,null);
    return {status:repaired?'corrected':'already_corrected'};
  } catch(error) {
    return {status:'held',reason:reason(error)};
  }
}
