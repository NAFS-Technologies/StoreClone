import {positiveId,sameJson,text} from './values.js';
import {wooProductKey} from './woo.js';
import {orderSourceMatch} from './order-reconcile.js';
import {historicalLineProperties} from './order-amounts.js';
import {cents} from './history-normalize.js';

const ORDER_RECEIPTS=`query ArchiveOrderReceipts($id:ID!){order(id:$id){id updatedAt tags sourceIdentifier
 parentReceipt:metafield(namespace:"$app",key:"woo_order_parent_only_items"){type jsonValue}
 retiredReceipt:metafield(namespace:"$app",key:"woo_order_retired_items"){type jsonValue}
}}`;
const RECEIPT_VARIANT=`query ArchivedReceiptVariant($id:ID!){productVariant(id:$id){id sku
 product{id metafield(namespace:"$app",key:"storeclone_source_identity"){value}}
 selectedOptions{name value} inventoryItem{requiresShipping}
}}`;
const rawItemField='WooCommerce source order item ID';
const itemIdentity=item=>[item.id,item.name,item.quantity,
 ...['subtotal','subtotal_tax','total','total_tax'].map(key=>cents(item[key]))];
const productId=/^gid:\/\/shopify\/Product\/[1-9]\d*$/;
const variantId=/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/;
export const ARCHIVE_WOO_PRODUCT_FIELDS='id,type,virtual,sku,variations';
const variationStatuses='publish,private,draft,pending,future,trash';

function receiptItems(metafield,key,versioned){
 if(metafield===null)return [];
 const receipt=metafield?.jsonValue,items=receipt?.[key];
 if(metafield?.type!=='json'||!Array.isArray(items)||versioned&&receipt.version!==1)throw Error();
 return items;
}

async function currentWooProduct(read,id){
 const {body,total,pages}=await read('products',{include:String(id),per_page:1,page:1,_fields:ARCHIVE_WOO_PRODUCT_FIELDS});
 if(!Array.isArray(body)||body.length>1||total!==String(body.length)||pages!==(body.length?'1':'0')||
    body.some(product=>product?.id!==id))throw Error();
 return body[0]??null;
}

async function retiredUnderOriginalParent(read,parent,id){
 const siblings=parent?.variations;
 if(!Array.isArray(siblings)||!siblings.length||siblings.some(value=>!positiveId(value))||
    new Set(siblings).size!==siblings.length||siblings.includes(id))return false;
 const sibling=siblings[0];
 const {body,total,pages}=await read('products/'+parent.id+'/variations',{
  orderby:'id',order:'asc',page:1,per_page:2,include:`${id},${sibling}`,include_status:variationStatuses,_fields:'id,parent_id,status'
 });
 return total==='1'&&pages==='1'&&Array.isArray(body)&&body.length===1&&body[0]?.id===sibling&&
  body[0].parent_id===parent.id&&variationStatuses.split(',').includes(body[0].status);
}

export async function readArchivedLinkedVariant(link,line,origin,read,query){
 const {sourceProductId,sourceVariationId,sku}=line;
 if(!link||!positiveId(sourceProductId)||!positiveId(sourceVariationId)||!sku||
    link.wooProductId!==undefined&&sourceProductId!==link.wooProductId||
    link.wooVariantId!==undefined&&sourceVariationId!==link.wooVariantId||link.sku!==undefined&&sku!==link.sku)return null;
 const {body,total,pages}=await read('products/'+sourceProductId+'/variations',{
  page:1,per_page:1,include:String(sourceVariationId),_fields:'id,parent_id,sku,virtual,attributes'
 });
 if(total!=='1'||pages!=='1'||!Array.isArray(body)||body.length!==1)return null;
 const [source]=body;
 if(source?.id!==sourceVariationId||source.parent_id!==sourceProductId||source.sku!==sku||
    typeof source.virtual!=='boolean'||!Array.isArray(source.attributes)||!source.attributes.length||source.attributes.length>3)return null;
 const options=new Map(source.attributes.map(attribute=>[text(attribute?.name),text(attribute?.option)]));
 if(options.size!==source.attributes.length||[...options].some(([name,value])=>!name||!value))return null;
 const variables={id:link.variant};
 const {productVariant:variant}=await query(RECEIPT_VARIANT,variables);
 if(variant?.id!==link.variant||variant.sku!==sku||variant.product?.id!==link.product||
    variant.product.metafield?.value!==wooProductKey(origin,sourceProductId)||
    variant.inventoryItem?.requiresShipping!==!source.virtual||!Array.isArray(variant.selectedOptions)||
    variant.selectedOptions.length!==options.size||[...options].some(([name,value])=>
     variant.selectedOptions.filter(option=>option.name===name&&option.value===value).length!==1))return null;
 const sourceKey=wooProductKey(origin,sourceProductId),requiresShipping=!source.virtual;
 const properties=[...historicalLineProperties(line),{name:rawItemField,value:String(link.sourceOrderItemId)}];
 return {
  line:{...line,variantId:variant.id,requiresShipping,properties},
  proof:{productId:link.product,variantId:variant.id,sourceKey,requiresShipping,wooProductId:sourceProductId,wooVariantId:sourceVariationId,wooSku:sku},
  verify:async()=>sameJson(variant,(await query(RECEIPT_VARIANT,variables)).productVariant),
 };
}

export function archivedOrderItemId(attributes,key){
 const ids=attributes?.filter(attribute=>attribute[key]===rawItemField)??[];
 if(ids.length>1)throw Error();
 return ids[0]?.value;
}

export function archivedOrderLineIdentity(line,attributes,key,archive,native){
 const id=archivedOrderItemId(attributes,key),proof=archive.get(id);
 if(!proof)return null;
 if(!native)return id;
 if(line.requiresShipping!==proof.requiresShipping)throw Error();
 if(proof.variantId){
  const sourceAttributes=[['WooCommerce product ID',proof.wooProductId],['WooCommerce variation ID',proof.wooVariantId]];
  if(line.variant?.id!==proof.variantId||line.product?.id!==proof.productId||line.product.metafield?.value!==proof.sourceKey||
     line.sku!==proof.wooSku||!sourceAttributes.every(([name,value])=>{
      const matches=attributes.filter(attribute=>attribute[key]===name);
      return matches.length===1&&matches[0].value===String(value);
     }))throw Error();
  return id;
 }
 if(line.variant!==null)throw Error();
 if(!proof.productId){
  if(line.product!==null)throw Error();
  return id;
 }
 const variation=attributes.filter(attribute=>attribute[key]==='WooCommerce variation ID');
 if(line.product?.id!==proof.productId||line.product.metafield?.value!==proof.sourceKey||
    variation.length!==1||variation[0].value!=='0')throw Error();
 return id;
}

export async function readArchivedOrderReceipts({raw,actual,tag,origin,mapping,read,query},projected){
 if(raw?.status!=='completed'||actual.sourceIdentifier!==tag||!actual.tags?.includes(tag))return null;
 const {order}=await query(ORDER_RECEIPTS,{id:actual.id});
 if(order?.id!==actual.id||!actual.updatedAt||order.updatedAt!==actual.updatedAt||order.sourceIdentifier!==tag||
    !order.tags?.includes(tag)||!orderSourceMatch(order,tag))return null;
 const parents=receiptItems(order.parentReceipt,'parent_only_items',true);
 const retired=receiptItems(order.retiredReceipt,'retired_items',false);
 const items=raw.line_items;
 if(!parents.length&&!retired.length||!Array.isArray(items)||items.length!==projected.length||
    parents.length+retired.length>items.length||items.some(item=>!positiveId(item?.id)))return null;
 const indexes=new Map(items.map((item,index)=>[item.id,index]));
 if(indexes.size!==items.length)return null;
 const archive=new Map(),resolved=new Map(),catalog=new Map(),sourceProducts=new Map();
 for(const [isParent,entries] of [[true,parents],[false,retired]])for(const entry of entries){
  const saved=entry?.woo_line,index=indexes.get(saved?.id),item=items[index];
  if(!item||archive.has(String(item.id))||!sameJson(itemIdentity(saved),itemIdentity(item))||!positiveId(saved.product_id)||
     saved.variation_id!==0&&!positiveId(saved.variation_id))return null;
  const sameIds=item.product_id===saved.product_id&&item.variation_id===saved.variation_id;
  const sameSku=(item.sku??'')===(saved.sku??'');
  const sourceKey=wooProductKey(origin,saved.product_id),mapped=mapping?.get(sourceKey);
  if(!sourceProducts.has(sourceKey))sourceProducts.set(sourceKey,await currentWooProduct(read,saved.product_id));
  const current=sourceProducts.get(sourceKey);
  let nativeProduct=null,currentOwner=null,requiresShipping=false;
  if(isParent){
   nativeProduct=entry.native_product_id;
   if(!sameIds||!sameSku||item.variation_id!==0||entry.native_variant_id!==null||!productId.test(nativeProduct)||mapped?.id!==nativeProduct||
      mapped.legacyTitle||current?.type!=='variable'||typeof current.virtual!=='boolean'||
      entry.source_parent_identity!==undefined&&entry.source_parent_identity!==sourceKey||
      entry.source_current_parent_virtual!==undefined&&entry.source_current_parent_virtual!==current.virtual)return null;
   currentOwner=nativeProduct;
   requiresShipping=!current.virtual;
  }else if(entry.source_catalog_evidence==='parent_wp_post_absent'){
   // Woo REST can clear both IDs after deleting the parent. The receipt retains the original pair.
   if(!sameSku||!sameIds&&(item.product_id!==0||item.variation_id!==0)||current!==null||mapping?.has(sourceKey))return null;
  }else if(entry.source_catalog_evidence==='variant_wp_post_absent'){
   // When only the variation is retired, Woo REST can expose the surviving parent's SKU instead.
   const parentAlias=item.product_id===saved.product_id&&item.variation_id===0&&!saved.sku&&
    typeof current?.sku==='string'&&current.sku!==''&&item.sku===current.sku;
   if(!positiveId(saved.variation_id)||!(sameIds&&sameSku||parentAlias)||current?.type!=='variable'||
      !productId.test(mapped?.id)||mapped.legacyTitle||!await retiredUnderOriginalParent(read,current,saved.variation_id))return null;
   currentOwner=mapped.id;
  }else return null;
  catalog.set(sourceKey,currentOwner);
  archive.set(String(item.id),{sourceKey,productId:nativeProduct,requiresShipping,
   wooProductId:saved.product_id,wooVariantId:saved.variation_id,wooSku:saved.sku??''});
  const line=projected[index];
  const properties=historicalLineProperties({...line,sourceProductId:saved.product_id,sourceVariationId:saved.variation_id});
  resolved.set(index,{...line,sku:saved.sku??'',properties:[...properties,{name:rawItemField,value:String(item.id)}]});
 }
 const retiredMeta=order.retiredReceipt?.jsonValue;
 const linked=new Map();
 const checkLinks=(links,parentOnly)=>links===undefined||Array.isArray(links)&&links.length<=items.length&&
  new Set(links.map(link=>link?.sourceOrderItemId)).size===links.length&&links.every(link=>{
   const index=indexes.get(link?.sourceOrderItemId),item=items[index];
   if(!item)return false;
   const saved=archive.get(String(link.sourceOrderItemId));
   if(parentOnly)return saved?.productId&&saved.productId===link.product&&link.variant===null;
   const product=mapping?.get(wooProductKey(origin,item.product_id));
   if(saved||!productId.test(link.product)||!variantId.test(link.variant)||product?.id!==link.product)return false;
   linked.set(index,link);
   return true;
  });
 if(!checkLinks(retiredMeta?.native_catalog_links,false)||!checkLinks(retiredMeta?.native_parent_only_links,true))return null;
 const verify=async()=>sameJson(order,(await query(ORDER_RECEIPTS,{id:actual.id})).order);
 return {archive,resolved,catalog,linked,verify};
}
