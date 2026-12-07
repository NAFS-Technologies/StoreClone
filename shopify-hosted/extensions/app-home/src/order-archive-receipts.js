import {positiveId,sameJson} from './values.js';
import {wooProductKey} from './woo.js';
import {orderSourceMatch} from './order-reconcile.js';
import {historicalLineProperties} from './order-amounts.js';
import {cents} from './history-normalize.js';

const ORDER_RECEIPTS=`query ArchiveOrderReceipts($id:ID!){order(id:$id){id updatedAt tags sourceIdentifier
 parentReceipt:metafield(namespace:"$app",key:"woo_order_parent_only_items"){type jsonValue}
 retiredReceipt:metafield(namespace:"$app",key:"woo_order_retired_items"){type jsonValue}
}}`;
const rawItemField='WooCommerce source order item ID';
const itemIdentity=item=>[item.id,item.name,item.sku??'',item.quantity,
 ...['subtotal','subtotal_tax','total','total_tax'].map(key=>cents(item[key]))];
const productId=/^gid:\/\/shopify\/Product\/[1-9]\d*$/;
const variantId=/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/;

function receiptItems(metafield,key,versioned){
 if(metafield===null)return [];
 const receipt=metafield?.jsonValue,items=receipt?.[key];
 if(metafield?.type!=='json'||!Array.isArray(items)||versioned&&receipt.version!==1)throw Error();
 return items;
}

async function currentWooProduct(read,id){
 const {body,total,pages}=await read('products',{include:String(id),per_page:1,page:1,_fields:'id,type,virtual'});
 if(!Array.isArray(body)||body.length>1||total!==String(body.length)||pages!==(body.length?'1':'0')||
    body.some(product=>product?.id!==id))throw Error();
 return body[0]??null;
}

export function archivedOrderLineIdentity(line,attributes,key,archive,native){
 const ids=attributes?.filter(attribute=>attribute[key]===rawItemField)??[];
 if(ids.length>1)throw Error();
 const id=ids[0]?.value,proof=archive.get(id);
 if(!proof)return null;
 if(!native)return id;
 if(line.variant!==null||line.requiresShipping!==proof.requiresShipping)throw Error();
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
  // Woo REST clears both IDs for some retired parents. The signed item ID and receipt retain the original pair.
  if(!sameIds&&(isParent||item.product_id!==0||item.variation_id!==0))return null;
  const sourceKey=wooProductKey(origin,saved.product_id),mapped=mapping?.get(sourceKey);
  if(!sourceProducts.has(sourceKey))sourceProducts.set(sourceKey,await currentWooProduct(read,saved.product_id));
  const current=sourceProducts.get(sourceKey);
  let nativeProduct=null,requiresShipping=false;
  if(isParent){
   nativeProduct=entry.native_product_id;
   if(item.variation_id!==0||entry.native_variant_id!==null||!productId.test(nativeProduct)||mapped?.id!==nativeProduct||
      mapped.legacyTitle||current?.type!=='variable'||typeof current.virtual!=='boolean'||
      entry.source_parent_identity!==undefined&&entry.source_parent_identity!==sourceKey||
      entry.source_current_parent_virtual!==undefined&&entry.source_current_parent_virtual!==current.virtual)return null;
   requiresShipping=!current.virtual;
  }else if(entry.source_catalog_evidence!=='parent_wp_post_absent'||current!==null||mapping?.has(sourceKey))return null;
  catalog.set(sourceKey,nativeProduct);
  archive.set(String(item.id),{sourceKey,productId:nativeProduct,requiresShipping});
  const line=projected[index];
  const properties=historicalLineProperties({...line,sourceProductId:saved.product_id,sourceVariationId:saved.variation_id});
  resolved.set(index,{...line,properties:[...properties,{name:rawItemField,value:String(item.id)}]});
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
   linked.set(index,link.variant);
   return true;
  });
 if(!checkLinks(retiredMeta?.native_catalog_links,false)||!checkLinks(retiredMeta?.native_parent_only_links,true))return null;
 const verify=async()=>sameJson(order,(await query(ORDER_RECEIPTS,{id:actual.id})).order);
 return {archive,resolved,catalog,linked,verify};
}
