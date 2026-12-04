import {batches,decodeTitleEntities,list,text,sameJson as same} from './values.js';
import {translate} from './i18n.js';
import {publicHttps,descriptionHtml,normalizedCatalogTitle} from './catalog.js';
import {sourceSeo,metadata} from './fidelity.js';
import {wooInventoryPolicy,wooPages,wooProductKey} from './woo.js';
import {linkSourceIdentity,readOrderCatalog} from './admin.js';
import {customerSourceTags,customerSourceConflict,unsupportedCustomerAddress} from './history-normalize.js';
import {addressKey,customerAddressIndex,customerDistrictsMatch} from './customer-districts.js';
export {addressKey};
const money=x=>typeof x==='string'&&/^\d+(\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x))&&Number(x)<=999999999?Number(x).toFixed(2):null;
const sameMoney=(a,b)=>a==null||b==null?a===b:Number(a)===Number(b);
const scalarValue=(p,k,value)=>k==='seo'?Object.fromEntries(Object.keys(value).map(key=>[key,p.seo?.[key]??''])):p[k];
const idempotency=()=>crypto.randomUUID();
const targetedProductLinks=typeof STORECLONE_TARGETED_PRODUCT_LINKS==='undefined'||STORECLONE_TARGETED_PRODUCT_LINKS;
export function productLinkError(reason,skuOwners){
 const error=Error(translate('z62'));
 if(targetedProductLinks){
  error.linkReviewReason=reason;
  if(skuOwners)error.linkSkuOwners=skuOwners;
 }
 return error;
}
export function skuOwnerConflict(sku,matches,expectedId){
 const variantId=value=>/^gid:\/\/shopify\/ProductVariant\/(\d+)$/.exec(value)?.[1];
 const owners=matches.slice(0,5).flatMap(row=>{
  const product=/^gid:\/\/shopify\/Product\/(\d+)$/.exec(row.product?.id)?.[1],variant=variantId(row.id);
  return product&&variant?[{product,variant,sku:text(row.sku),handle:text(row.product.handle),status:text(row.product.status)}]:[];
 });
 return productLinkError('shopify_sku_owner_conflict',{sku,matchCount:matches.length,owners,expectedVariant:variantId(expectedId)});
}
export const normalizedProductTitle=value=>normalizedCatalogTitle(value).replace(/[–—]/g,'-');
export function scalarPatch(p){
 const seo=sourceSeo(p);
 return {title:p.name,descriptionHtml:descriptionHtml(p.description||p.short_description),vendor:decodeTitleEntities(text(list(p.brands)[0]?.name)),productType:text(list(p.categories)[0]?.name),...(seo?{seo}:{})};
}
const PRODUCT='query CutoverProduct($id:ID!){product(id:$id){id handle status updatedAt title descriptionHtml vendor productType options{id name} media(first:1){nodes{id}} seo{title description} metafield(namespace:"$app",key:"storeclone_source_identity"){value} variants(first:250){nodes{id sku barcode price compareAtPrice inventoryPolicy selectedOptions{name value} inventoryItem{id tracked requiresShipping unitCost{amount}}} pageInfo{hasNextPage}}}}';
const LEVEL='query CutoverStock($ids:[ID!]!,$location:ID!){nodes(ids:$ids){... on InventoryItem{id tracked inventoryLevel(locationId:$location){quantities(names:["available"]){name quantity}}}}}';
function verifyIdentity(p,origin,sourceId){
 let marker;try{marker=JSON.parse(p?.metafield?.value)}catch{}
 if(!p?.id||!same(marker,[origin,'woo:'+sourceId]))throw Error(translate('z60'));
}
async function inventoryQuantities(query,rows){
 const quantities=[];
 for(const batch of batches(rows,50)){
  const ids=batch.map(row=>row.inventoryItemId);
  const {nodes}=await query(LEVEL,{ids,location:batch[0].locationId});
  for(const [index,id] of ids.entries()){
   const item=nodes?.[index],q=item?.inventoryLevel?.quantities?.find(x=>x.name==='available')?.quantity;
   if(!item?.tracked||item.id!==id||!Number.isSafeInteger(q))throw Error(translate('z61'));
   quantities.push(q);
  }
 }
 return quantities;
}
const stockChanges=rows=>rows.filter(q=>q.quantity!==q.changeFromQuantity);
function variantMatches(v,a){
 return a&&v.sku===a.sku&&(!v.selectedOptions||same(v.selectedOptions,a.selectedOptions))&&
  (!v.inventoryItemId||v.inventoryItemId===a.inventoryItem?.id)&&
  (!('price' in v)||sameMoney(v.price,a.price))&&(!('compareAtPrice' in v)||sameMoney(v.compareAtPrice,a.compareAtPrice??null))&&
  (!('inventoryPolicy' in v)||v.inventoryPolicy===a.inventoryPolicy)&&
  (!('cost' in v)||sameMoney(v.cost,a.inventoryItem?.unitCost?.amount??null))&&
  (!('requiresShipping' in v)||v.requiresShipping===a.inventoryItem?.requiresShipping);
}
export async function previewMappedProduct(source,origin,mapping,read,query,{location='',fields={title:true,descriptionHtml:true,vendor:true,productType:true,seo:true,prices:true,cost:true},linkExisting:allowLink=false}={}){
 const linkExisting=(typeof STORECLONE_TARGETED_PRODUCT_LINKS==='undefined'||STORECLONE_TARGETED_PRODUCT_LINKS)&&allowLink;
 if(!['simple','variable'].includes(source.type)||source.downloadable||!text(source.name))throw Error(translate('z7l'));
 if(!mapping?.id)throw Error(translate('z63'));
 const {product:dest}=await query(PRODUCT,{id:mapping.id});
 if(dest?.id!==mapping.id)throw Error(translate('z63'));
 if(linkExisting&&!dest?.metafield){
  if(source.status!=='publish')throw productLinkError('source_not_published');
  if(dest.handle!==source.slug&&!mapping.sourceVariants)throw productLinkError('shopify_handle_changed');
  if(normalizedProductTitle(dest.title)!==normalizedProductTitle(source.name))throw productLinkError('product_title_mismatch');
 }else verifyIdentity(dest,origin,source.id);
 if(dest.variants.pageInfo.hasNextPage)throw Error(translate('z64'));
 const raw=linkExisting&&mapping.sourceVariants||(source.type==='variable'?await wooPages(read,'products/'+source.id+'/variations',{cap:250}):[source]);
 if(!raw.length||!fields.addVariants&&raw.length!==dest.variants.nodes.length||source.type==='variable'&&Array.isArray(source.variations)&&(source.variations.length!==raw.length||source.variations.some(id=>!raw.some(v=>v.id===id))))throw Error(translate('z65'));
 const scalar={},desired=scalarPatch(source),before={};
 for(const k of ['title','descriptionHtml','vendor','productType','seo']){
  if(!fields[k]||desired[k]===undefined)continue;
  const next=desired[k],old=scalarValue(dest,k,next);
  before[k]=old;
  if(!same(old,next))scalar[k]=next;
 }
 const patches=[],quantities=[],used=new Set(),variantBefore=[],additions=[],sourceSkus=new Set(),combos=new Set();
 const variable=source.type==='variable',attrs=list(source.attributes).filter(a=>a.variation===true),opts=list(dest.options);
 if(variable&&(!opts.length||attrs.length!==opts.length||attrs.some(a=>!opts.some(o=>o.name===a.name))))throw Error(translate('z6b'));
 const images=[];if(fields.fillImages&&dest.status==='DRAFT'&&dest.media?.nodes?.length===0){for(const i of list(source.images)){try{const url=publicHttps(i.src);if(url.origin===new URL(origin).origin&&!url.search&&!url.hash&&/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)&&!images.some(x=>x.originalSource===url.href))images.push({originalSource:url.href,mediaContentType:'IMAGE',alt:text(i.alt).slice(0,255)})}catch{}}if(images.length>250)throw Error(translate('z66'));}
 for(const v of raw){
  if(v.downloadable||source.type==='variable'&&v.status&&v.status!=='publish')throw Error(translate('z7o'));
  const tracked=location&&v.manage_stock===true,quantity=v.stock_quantity,signed=tracked&&quantity<0;
  if(location){
   if(source.type==='variable'&&(v.manage_stock==='parent'||source.manage_stock===true&&v.manage_stock!==true))throw Error(translate('z68'));
   if(tracked&&(!Number.isSafeInteger(quantity)||Math.abs(quantity)>1e9))throw Error(translate('z69'));
  }
  const sku=text(v.sku);if(sku&&sourceSkus.has(sku))throw Error(translate('z6a'));if(sku)sourceSkus.add(sku);
  if(linkExisting&&!sku)throw productLinkError('source_sku_missing');
  const optionValues=variable?opts.map(o=>{
   const attr=attrs.find(a=>a.name===o.name),values=list(v.attributes).filter(b=>attr.id?b.id===attr.id:b.name===attr.name);
   if(values.length!==1||!text(values[0].option))throw Error(translate('ty'));
   return {optionId:o.id,name:text(values[0].option)};
  }):[];
  const matches=sku?dest.variants.nodes.filter(x=>x.sku===sku):source.type==='simple'&&dest.variants.nodes.length===1&&!dest.variants.nodes[0].sku?dest.variants.nodes:[];
  if(!matches.length&&fields.addVariants&&variable&&dest.status==='DRAFT'&&sku){
   if(signed)throw Error(translate('z69'));
   const tuple=JSON.stringify(optionValues.map(o=>o.name));
   if(combos.has(tuple)||dest.variants.nodes.some(d=>JSON.stringify(opts.map(o=>d.selectedOptions?.find(x=>x.name===o.name)?.value))===tuple))throw Error(translate('z7q'));
   combos.add(tuple);
   const price=money(v.price),regular=money(v.regular_price);if(price===null||regular===null)throw Error(translate('z6f'));
   const inventoryItem={sku,tracked:true,requiresShipping:v.virtual!==true},addition={optionValues,price,inventoryItem,inventoryPolicy:'DENY',published:false};
   if(Number(regular)>Number(price))addition.compareAtPrice=regular;
   if(v.global_unique_id)addition.barcode=v.global_unique_id;
   if(tracked)addition.inventoryQuantities=[{locationId:location,availableQuantity:quantity}];
   additions.push(addition);continue;
  }
  if(matches.length!==1||used.has(matches[0].id))throw Error(translate('z6e'));
  const d=matches[0];used.add(d.id);
  const patch={id:d.id};
  const prev={id:d.id,sku:d.sku};
  const sourceBarcode=text(v.global_unique_id);
  if(linkExisting&&sourceBarcode)prev.sourceBarcode=sourceBarcode;
  if(variable){
   if(d.selectedOptions?.length!==opts.length||optionValues.some(({name},i)=>!d.selectedOptions.some(o=>o.name===opts[i].name&&o.value===name)))throw Error(translate('z6b'));
   prev.selectedOptions=d.selectedOptions;
  }else if(linkExisting){
   if(!same(d.selectedOptions,[{name:'Title',value:'Default Title'}]))throw Error(translate('z6b'));
   prev.selectedOptions=d.selectedOptions;
  }
  if(fields.prices){
   const price=money(v.price),regular=money(v.regular_price);if(price===null||regular===null)throw Error(translate('z6f'));
   const compare=Number(regular)>Number(price)?regular:null;
   prev.price=d.price;prev.compareAtPrice=d.compareAtPrice??null;
   if(!sameMoney(price,prev.price))patch.price=price;
   if(!sameMoney(compare,prev.compareAtPrice))patch.compareAtPrice=compare;
  }
  const m=metadata(v),cost=money(m.get('_wc_cog_cost')||m.get('_alg_wc_cog_cost'));
  if(fields.cost&&cost!==null){prev.cost=d.inventoryItem?.unitCost?.amount??null;if(!sameMoney(cost,prev.cost))patch.inventoryItem={cost};}
  if(fields.requiresShipping){
   const requiresShipping=d.inventoryItem?.requiresShipping;
   if(typeof v.virtual!=='boolean'||typeof requiresShipping!=='boolean')throw Error(translate('z65'));
   prev.requiresShipping=requiresShipping;
   if(requiresShipping===v.virtual)(patch.inventoryItem??={}).requiresShipping=!v.virtual;
  }
  if(fields.inventoryPolicy||signed){
   const policy=wooInventoryPolicy(v.backorders??source.backorders);
   const nativePolicy=d.inventoryPolicy;
   if(!policy||(signed
    ? policy!==nativePolicy||v.stock_status!==(policy==='DENY'?'outofstock':'onbackorder')
    : nativePolicy!=='DENY'&&nativePolicy!=='CONTINUE'))throw Error(translate(signed?'z69':'z65'));
   prev.inventoryPolicy=nativePolicy;
   if(policy!==nativePolicy)patch.inventoryPolicy=policy;
  }
  variantBefore.push(prev);if(Object.keys(patch).length>1)patches.push(patch);
  if(tracked){
   prev.inventoryItemId=d.inventoryItem.id;
   quantities.push({inventoryItemId:prev.inventoryItemId,locationId:location,quantity});
  }
 }
 if(used.size!==dest.variants.nodes.length||dest.variants.nodes.length+additions.length>250)throw Error(translate('z6g'));
 if(linkExisting)return {id:dest.id,origin,sourceId:source.id,handle:dest.handle,title:dest.title,updatedAt:dest.updatedAt,variantBefore};
 await verifyAvailableVariantIdentifiers(additions,query);
 const current=await inventoryQuantities(query,quantities);
 quantities.forEach((q,i)=>{q.changeFromQuantity=current[i]});
 return {id:dest.id,origin,sourceId:source.id,handle:dest.handle,updatedAt:dest.updatedAt,scalar,before,patches,variantBefore,quantities,additions,images,variantIds:dest.variants.nodes.map(v=>v.id),changeCount:Object.keys(scalar).length+patches.length+stockChanges(quantities).length+additions.length+images.length};
}
const LINK_SKUS='query StoreCloneLinkSkus($q:String!){productVariants(first:100,query:$q){nodes{id sku} pageInfo{hasNextPage}}}';
const LINK_SKU_OWNERS='query StoreCloneLinkSkusWithOwners($q:String!){productVariants(first:100,query:$q){nodes{id sku product{id handle status}} pageInfo{hasNextPage}}}';
export async function verifyUniqueVariantSkus(variants,query,preview=false){
 const showOwners=targetedProductLinks&&preview;
 const skus=new Map(variants.map(v=>[v.sku.toLowerCase(),v]));
 if(!skus.size||skus.size!==variants.length)throw productLinkError('shopify_sku_ownership_unverified');
 const keys=[...skus.keys()];
 for(const batch of batches(keys,25)){
  const seen=new Set();
  const q=batch.map(sku=>'sku:'+JSON.stringify(skus.get(sku).sku)).join(' OR ');
  const {productVariants}=await query(showOwners?LINK_SKU_OWNERS:LINK_SKUS,{q});
  if(productVariants?.pageInfo?.hasNextPage!==false||!Array.isArray(productVariants.nodes))throw productLinkError('shopify_sku_ownership_unverified');
  for(const v of productVariants.nodes){
   const sku=text(v.sku).toLowerCase();
   if(!batch.includes(sku))continue;
   const expected=skus.get(sku);
   if(seen.has(sku)||v.id!==expected.id){
    if(showOwners)throw skuOwnerConflict(expected.sku,productVariants.nodes.filter(row=>text(row.sku).toLowerCase()===sku),expected.id);
    throw productLinkError('shopify_sku_owner_conflict');
   }
   seen.add(sku);
  }
  if(seen.size!==batch.length)throw productLinkError('shopify_sku_ownership_unverified');
 }
}

export async function readVariantBarcodes(ids,query){
 const values=new Map();
 for(const batch of batches(ids,25)){
  const {nodes}=await query('query StoreCloneVariantBarcodes($ids:[ID!]!){nodes(ids:$ids){... on ProductVariant{id barcodes(first:20){nodes{value} pageInfo{hasNextPage}}}}}',{ids:batch});
  if(!Array.isArray(nodes)||nodes.length!==batch.length)throw productLinkError('shopify_barcode_ownership_unverified');
  for(const [index,id] of batch.entries()){
   const row=nodes[index],barcodes=row?.barcodes;
   if(row?.id!==id||barcodes?.pageInfo?.hasNextPage!==false||!Array.isArray(barcodes.nodes)||barcodes.nodes.length>20||barcodes.nodes.some(row=>!text(row?.value)))throw productLinkError('shopify_barcode_ownership_unverified');
   values.set(id,barcodes.nodes.map(row=>row.value));
  }
 }
 return values;
}

export async function verifyVariantIdentifierOwners(rows,query){
 const key=(field,value)=>field+':'+(field==='sku'?value.toLowerCase():value);
 const owners=new Map();
 for(const row of rows)for(const field of ['sku','barcode']){
  const value=text(row[field]);
  if(!value)continue;
  const identifier=key(field,value);
  if(owners.has(identifier))throw productLinkError('source_barcode_duplicate');
  owners.set(identifier,{field,value,id:row.id});
 }
 const claims=[...owners.values()];
 for(const batch of batches(claims,25)){
  const q=batch.map(({field,value})=>field+':'+JSON.stringify(value)).join(' OR ');
  const {productVariants}=await query('query StoreCloneVariantIdentifiers($q:String!){productVariants(first:100,query:$q){nodes{id sku barcode} pageInfo{hasNextPage}}}',{q});
  if(productVariants?.pageInfo?.hasNextPage!==false||!Array.isArray(productVariants.nodes))throw productLinkError('shopify_barcode_ownership_unverified');
  const nodes=productVariants.nodes;
  const barcodes=await readVariantBarcodes(batch.some(v=>v.field==='barcode')?nodes.map(v=>v.id):[],query);
  for(const {id,sku} of nodes){
   const keys=[key('sku',text(sku)),...list(barcodes.get(id)).map(value=>key('barcode',value))];
   if(keys.some(key=>owners.has(key)&&owners.get(key).id!==id))throw productLinkError('shopify_barcode_owner_conflict');
  }
 }
}

function verifyAvailableVariantIdentifiers(additions,query){
 return verifyVariantIdentifierOwners((additions||[]).map(v=>({sku:v.inventoryItem.sku,barcode:v.barcode})),query);
}

export async function productLinkAction(payload,query,preview){
 const {id,origin,sourceId,handle,title,updatedAt,variantBefore,sourceHandle}=payload;
 const value=wooProductKey(origin,sourceId);
 await verifyUniqueVariantSkus(variantBefore,query,preview);
 await verifyVariantIdentifierOwners(variantBefore.map(v=>({id:v.id,barcode:v.sourceBarcode})),query);
 const check=async(required)=>{
  const {product:p}=await query(PRODUCT,{id});
  if(p?.id!==id||p.handle!==handle||p.title!==title||p.variants?.pageInfo?.hasNextPage!==false||
     p.variants.nodes.length!==variantBefore.length)throw productLinkError('shopify_product_changed');
  const claims=sourceHandle||!p.metafield?variantBefore.filter(v=>v.sourceBarcode):[];
  const barcodes=await readVariantBarcodes(claims.map(v=>v.id),query);
  for(const variant of variantBefore){
   if(!variantMatches(variant,p.variants.nodes.find(row=>row.id===variant.id)))throw productLinkError('shopify_product_changed');
   const values=barcodes.get(variant.id);
   if(values&&(sourceHandle||values.length)&&!values.includes(variant.sourceBarcode))throw productLinkError(sourceHandle?'renamed_variant_barcode_mismatch':'variant_barcode_conflict');
  }
  if(p.metafield?.value===value)return true;
  if(p.metafield)throw productLinkError('source_identity_conflict');
  if(required||p.updatedAt!==updatedAt)throw productLinkError('shopify_product_changed');
  return false;
 };
 if(!preview){
  const {productMappings}=await readOrderCatalog(query);
  if(productMappings.has(value)&&productMappings.get(value)?.id!==id)throw productLinkError('source_identity_duplicate');
 }
 if(await check(false))return null;
 return async()=>{
  if(!await linkSourceIdentity(query,id,value))throw Error(translate('z62'));
  await check(true);
  return {id};
 };
}
export async function mappedProductAction(payload,query){
 const {product:p}=await query(PRODUCT,{id:payload.id});verifyIdentity(p,payload.origin,payload.sourceId);
 if(payload.changeCount&&p.updatedAt!==payload.updatedAt||p.handle!==payload.handle||p.variants.pageInfo.hasNextPage||!same(p.variants.nodes.map(v=>v.id),payload.variantIds))throw Error(translate('z6h'));
 for(const [k,v] of Object.entries(payload.before))if(!same(v,scalarValue(p,k,v)))throw Error(translate('z6h'));
 for(const v of payload.variantBefore){
  if(!variantMatches(v,p.variants.nodes.find(a=>a.id===v.id)))throw Error(translate('z6h'));
 }
 const current=await inventoryQuantities(query,payload.quantities);
 if(payload.quantities.some((q,i)=>current[i]!==q.changeFromQuantity))throw Error(translate('z6k'));
 if(payload.images?.length&&(p.status!=='DRAFT'||p.media?.nodes?.length!==0))throw Error(translate('z6l'));
 if(payload.additions?.length&&p.status!=='DRAFT')throw Error(translate('z6m'));
 if(!payload.changeCount)return null;
 await verifyAvailableVariantIdentifiers(payload.additions,query);
 return async()=>{
  if(Object.keys(payload.scalar).length){
   const {productUpdate:r}=await query('mutation CutoverScalars($product:ProductUpdateInput!){productUpdate(product:$product){product{id} userErrors{field}}}',{product:{id:payload.id,...payload.scalar}});
   if(r?.userErrors?.length||r?.product?.id!==payload.id)throw Error(translate('z6n'));
  }
  if(payload.patches.length){
   const {productVariantsBulkUpdate:r}=await query('mutation CutoverPrices($id:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkUpdate(productId:$id,variants:$variants,allowPartialUpdates:false){productVariants{id} userErrors{field}}}',{id:payload.id,variants:payload.patches});
   if(r?.userErrors?.length||r?.productVariants?.length!==payload.patches.length)throw Error(translate('z6o'));
  }
  if(payload.images?.length){const {productUpdate:r}=await query('mutation FillMappedGallery($product:ProductUpdateInput!,$media:[CreateMediaInput!]!){productUpdate(product:$product,media:$media){product{id} userErrors{field}}}',{product:{id:payload.id},media:payload.images});if(r?.userErrors?.length||r?.product?.id!==payload.id)throw Error(translate('z6p'));}
  if(payload.additions?.length){
   const {productVariantsBulkCreate:r}=await query('mutation AddMappedVariants($id:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkCreate(productId:$id,variants:$variants){productVariants{id sku} userErrors{field}}}',{id:payload.id,variants:payload.additions});
   if(r?.userErrors?.length||r?.productVariants?.length!==payload.additions.length||payload.additions.some(v=>!r.productVariants.some(a=>a.sku===v.inventoryItem.sku)))throw Error(translate('z6q'));
  }
  const changes=stockChanges(payload.quantities);
  if(changes.length){
   const {inventorySetQuantities:r}=await query('mutation CutoverInventory($input:InventorySetQuantitiesInput!,$key:String!){inventorySetQuantities(input:$input) @idempotent(key:$key){inventoryAdjustmentGroup{__typename} userErrors{field}}}',{input:{name:'available',reason:'correction',quantities:changes},key:idempotency()});
   if(r?.userErrors?.length||!r?.inventoryAdjustmentGroup)throw Error(translate('z6r'));
  }
  const {product:actual}=await query(PRODUCT,{id:payload.id});verifyIdentity(actual,payload.origin,payload.sourceId);
  if(actual.variants.pageInfo.hasNextPage||actual.variants.nodes.length!==payload.variantIds.length+payload.additions.length)throw Error(translate('z6t'));
  for(const [k,v] of Object.entries({...payload.before,...payload.scalar})){
   if(!same(scalarValue(actual,k,v),v))throw Error(translate('z6s'));
  }
  for(const v of payload.variantBefore){
   const patch=payload.patches.find(x=>x.id===v.id),expected={...v,...patch,...patch?.inventoryItem};
   if(!variantMatches(expected,actual.variants.nodes.find(a=>a.id===v.id)))throw Error(translate('z6t'));
  }
  if(payload.images?.length&&!actual.media?.nodes?.length)throw Error(translate('tz'));
  const quantities=[...payload.quantities];
  for(const addition of payload.additions){
   const matches=actual.variants.nodes.filter(row=>row.sku===addition.inventoryItem.sku);
   const [variant]=matches;
   const selectedOptions=addition.optionValues.map(({optionId,name})=>({name:actual.options.find(o=>o.id===optionId)?.name,value:name}));
   const expected={sku:addition.inventoryItem.sku,price:addition.price,compareAtPrice:addition.compareAtPrice??null,
    selectedOptions,inventoryPolicy:addition.inventoryPolicy,requiresShipping:addition.inventoryItem.requiresShipping};
   if(matches.length!==1||!variantMatches(expected,variant)||variant.inventoryItem?.tracked!==addition.inventoryItem.tracked||
      text(variant.barcode)!==text(addition.barcode))throw Error(translate('z6u'));
   for(const {locationId,availableQuantity} of addition.inventoryQuantities||[]){
    quantities.push({inventoryItemId:variant.inventoryItem.id,locationId,quantity:availableQuantity});
   }
  }
  const next=await inventoryQuantities(query,quantities);
  if(quantities.some((q,i)=>next[i]!==q.quantity))throw Error(translate('z6v'));
  return actual;
 };
}
const CUSTOMER='query MergeCustomer($id:ID!){customer(id:$id){id updatedAt firstName lastName tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{id} addressesV2(first:100){nodes{id firstName lastName company address1 address2 city provinceCode province countryCodeV2 zip phone} pageInfo{hasNextPage}} wooDistricts:metafield(namespace:"$app",key:"woo_address_districts"){jsonValue}}}';
export async function readCustomerProfile(id,query){return (await query(CUSTOMER,{id})).customer;}
function missingAddresses(p,c){
 if(!p?.length)return [];
 const known=customerAddressIndex(c);
 if(!known)throw Error(translate('z6w'));
 return p.filter(a=>{
  const k=addressKey(a);
  if(known.has(k))return false;
  if(unsupportedCustomerAddress(a))throw Error(translate('z73'));
  known.set(k,null);
  return true;
 });
}
export function customerFieldChecks({input={},addresses=[]}={},c={},billing,shipping){
 const status=(expected,actual)=>!expected?'':!actual?'missing':expected===actual?'matched':'review';
 const known=addresses.length&&customerAddressIndex(c);
 const addressStatus=expected=>!expected.length?'':!known?'review':expected.every(a=>known.has(addressKey(a)))?'matched':
  known.size||expected.some(unsupportedCustomerAddress)?'review':'missing';
 return {
  first_name_match:status(input.firstName,text(c.firstName)),last_name_match:status(input.lastName,text(c.lastName)),
  email_match:status(input.email,text(c.defaultEmailAddress?.emailAddress).toLowerCase()),
  phone_match:status(input.phone,text(c.defaultPhoneNumber?.phoneNumber)),addresses_match:addressStatus(addresses),
  billing_address_match:billing?addressStatus([billing]):'',shipping_address_match:shipping?addressStatus([shipping]):''
 };
}
export const auditFieldsMatch=checks=>Object.values(checks).every(value=>!value||value==='matched');
export async function customerProfileMatches(p,id,query,created=false,requireTag=created){
 const c=await readCustomerProfile(id,query);
 const {firstName,lastName,email,phone,tags}=p.input,tag=tags?.[0];
 if(c?.id!==id||customerSourceConflict(c.tags,tag)||(requireTag||!email||p.districts)&&!customerSourceTags(c.tags).includes(tag))return false;
 const known=p.addresses?.length?customerAddressIndex(c):null;
 return (!firstName||firstName===text(c.firstName))&&(!lastName||lastName===text(c.lastName))&&
  (!email||email===text(c.defaultEmailAddress?.emailAddress).toLowerCase())&&(!phone||phone===text(c.defaultPhoneNumber?.phoneNumber))&&
  (p.districts?customerDistrictsMatch(p,c,known,created):!p.addresses?.length||p.addresses.every(a=>known?.has(addressKey(a))));
}
export async function previewCustomerMerge(p,id,query){
 if(!id)return null;
 const c=await readCustomerProfile(id,query);
 if(!c||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.input.email)throw Error(translate('z6x'));
 const sourceTag=customerSourceTags(p.input.tags)[0];
 if(customerSourceConflict(c.tags,sourceTag))throw Error(translate('zz'));
 const patch={};
 for(const k of ['firstName','lastName'])if(!c[k]&&p.input[k])patch[k]=p.input[k];
 if(!c.defaultPhoneNumber?.phoneNumber&&p.input.phone)patch.phone=p.input.phone;
 const tags=sourceTag&&!customerSourceTags(c.tags).includes(sourceTag)?[sourceTag]:[];
 return {id,updatedAt:c.updatedAt,mail:p.input.email,phone:p.input.phone,patch,addresses:missingAddresses(p.addresses,c),defaultId:c.defaultAddress?.id,tags,sourceTag};
}
export async function customerMergeAction(p,query){
 if(!p)return null;
 const c=await readCustomerProfile(p.id,query);
 if(!c||c.updatedAt!==p.updatedAt||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.mail)throw Error(translate('z6h'));
 if(customerSourceConflict(c.tags,p.sourceTag))throw Error(translate('zz'));
 for(const k of Object.keys(p.patch))if(k==='phone'?c.defaultPhoneNumber?.phoneNumber:c[k])throw Error(translate('z6z'));
 const addresses=missingAddresses(p.addresses,c);
 if(!Object.keys(p.patch).length&&!addresses.length&&!p.tags?.length)return null;
 return async()=>{
  if(Object.keys(p.patch).length){
   const {customerUpdate:r}=await query('mutation MergeCustomerUpdate($input:CustomerInput!){customerUpdate(input:$input){customer{id firstName lastName defaultPhoneNumber{phoneNumber}} userErrors{field}}}',{input:{id:p.id,...p.patch}});
   if(r?.userErrors?.length||r?.customer?.id!==p.id||Object.entries(p.patch).some(([k,v])=>(k==='phone'?r.customer.defaultPhoneNumber?.phoneNumber:r.customer[k])!==v))throw Error(translate('z70'));
  }
  for(const address of addresses){
   const {customerAddressCreate:r}=await query('mutation MergeCustomerAddress($id:ID!,$address:MailingAddressInput!){customerAddressCreate(customerId:$id,address:$address,setAsDefault:false){address{id} userErrors{field}}}',{id:p.id,address});
   if(r?.userErrors?.length||!r?.address?.id)throw Error(translate('z71'));
  }
  if(p.tags?.length){
   const {tagsAdd:r}=await query('mutation MergeCustomerIdentity($id:ID!,$tags:[String!]!){tagsAdd(id:$id,tags:$tags){node{id} userErrors{field}}}',{id:p.id,tags:p.tags});
   if(r?.userErrors?.length||r?.node?.id!==p.id)throw Error(translate('z72'));
  }
  if(addresses.length||p.tags?.length){
   const actual=await readCustomerProfile(p.id,query);
   if(!actual||customerSourceConflict(actual.tags,p.sourceTag)||p.defaultId&&actual.defaultAddress?.id!==p.defaultId||missingAddresses(addresses,actual).length||p.tags?.some(t=>!actual.tags?.includes(t)))throw Error(translate('z73'));
  }
  return {id:p.id};
 };
}

export function mappedGroups(p){
 return Object.keys(p.scalar).concat('prices','cost','stock','additions','images',
  p.patches.some(v=>typeof v.inventoryItem?.requiresShipping==='boolean')?['requiresShipping']:[],
  p.patches.some(v=>v.inventoryPolicy)?['inventoryPolicy']:[]);
}
export function selectMappedGroups(p,accept,acceptStockItem){
 const selected=(fields,test=accept)=>Object.fromEntries(Object.entries(fields??{}).filter(([k])=>test(k)));
 const q={...p,scalar:selected(p.scalar),before:selected(p.before)};
 q.patches=p.patches.flatMap(({id,inventoryItem,inventoryPolicy,...prices})=>{
  const variant=accept('prices')?{id,...prices}:{id};
  if(inventoryPolicy&&accept('inventoryPolicy'))variant.inventoryPolicy=inventoryPolicy;
  const inventory=selected(inventoryItem);
  if(Object.keys(inventory).length)variant.inventoryItem=inventory;
  return Object.keys(variant).length>1?[variant]:[];
 });
 for(const k of ['quantities','additions','images'])q[k]=accept(k==='quantities'?'stock':k)?p[k]||[]:[];
 if(acceptStockItem)q.quantities=q.quantities.filter(q=>acceptStockItem(q.inventoryItemId));
 const signedItems=new Set(q.quantities.filter(q=>q.quantity<0).map(q=>q.inventoryItemId));
 q.variantBefore=p.variantBefore.map(v=>selected(v,k=>
  k==='inventoryPolicy'?accept(k)||signedItems.has(v.inventoryItemId):
  ['cost','requiresShipping'].includes(k)?accept(k):k==='price'||k==='compareAtPrice'?accept('prices'):k!=='inventoryItemId'||accept('stock')));
 q.changeCount=Object.keys(q.scalar).length+q.patches.length+stockChanges(q.quantities).length+q.additions.length+q.images.length;
 return q;
}

export function selectExactMappedGroups(p,accept,acceptStockItem,acceptVariant){
 const variantBefore=p.variantBefore.filter(v=>acceptVariant(v.id));
 const items=new Set(variantBefore.map(v=>v.inventoryItemId));
 const selected=selectMappedGroups({...p,variantBefore,patches:p.patches.filter(v=>acceptVariant(v.id)),
  quantities:stockChanges(p.quantities).filter(q=>items.has(q.inventoryItemId))},accept,acceptStockItem);
 const patches=new Map(selected.patches.map(v=>[v.id,v]));
 const quantities=new Map(selected.quantities.map(q=>[q.inventoryItemId,q]));
 selected.variantBefore=selected.variantBefore.flatMap(v=>{
  const patch=patches.get(v.id),quantity=quantities.get(v.inventoryItemId);
  if(!patch&&!quantity)return [];
  return [Object.fromEntries(Object.entries(v).filter(([key])=>['id','sku','selectedOptions'].includes(key)||
   Object.hasOwn(patch??{},key)||Object.hasOwn(patch?.inventoryItem??{},key)||
   quantity&&(key==='inventoryItemId'||key==='inventoryPolicy'&&quantity.quantity<0)))];
 });
 return selected;
}
