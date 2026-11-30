import {translate} from './i18n.js';
import {publicHttps,descriptionHtml} from './catalog.js';
import {sourceSeo,metadata} from './fidelity.js';
import {wooPages} from './woo.js';
const list=x=>Array.isArray(x)?x:[];
const text=x=>typeof x==='string'?x.trim():'';
const money=x=>typeof x==='string'&&/^\d+(\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x))&&Number(x)<=999999999?Number(x).toFixed(2):null;
const sameMoney=(a,b)=>a==null||b==null?a===b:Number(a)===Number(b);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const scalarValue=(p,k,value)=>k==='seo'?Object.fromEntries(Object.keys(value).map(key=>[key,p.seo?.[key]??''])):p[k];
const idempotency=()=>crypto.randomUUID();
export function scalarPatch(p){
 const seo=sourceSeo(p);
 return {title:p.name,descriptionHtml:descriptionHtml(p.description||p.short_description),vendor:text(list(p.brands)[0]?.name),productType:text(list(p.categories)[0]?.name),...(seo?{seo}:{})};
}
const PRODUCT='query CutoverProduct($id:ID!){product(id:$id){id handle status updatedAt title descriptionHtml vendor productType options{id name} media(first:1){nodes{id}} seo{title description} metafield(namespace:"$app",key:"storeclone_source_identity"){value} variants(first:250){nodes{id sku price compareAtPrice selectedOptions{name value} inventoryItem{id tracked unitCost{amount}}} pageInfo{hasNextPage}}}}';
const LEVEL='query CutoverStock($id:ID!,$location:ID!){inventoryItem(id:$id){id tracked inventoryLevel(locationId:$location){quantities(names:["available"]){name quantity}}}}';
function verifyIdentity(p,origin,sourceId){
 let marker;try{marker=JSON.parse(p?.metafield?.value)}catch{}
 if(!p?.id||!same(marker,[origin,'woo:'+sourceId]))throw Error(translate('z60'));
}
async function inventoryQuantity(query,id,location){
 const {inventoryItem:item}=await query(LEVEL,{id,location});
 const q=item?.inventoryLevel?.quantities?.find(x=>x.name==='available')?.quantity;
 if(!item?.tracked||!Number.isSafeInteger(q))throw Error(translate('z61'));
 return q;
}
export async function previewMappedProduct(source,origin,mapping,read,query,{location='',fields={title:true,descriptionHtml:true,vendor:true,productType:true,seo:true,prices:true,cost:true}}={}){
 if(!['simple','variable'].includes(source.type)||source.downloadable||!text(source.name))throw Error(translate('z62'));
 if(!mapping?.id)throw Error(translate('z63'));
 const {product:dest}=await query(PRODUCT,{id:mapping.id});
 verifyIdentity(dest,origin,source.id);
 if(dest.variants.pageInfo.hasNextPage)throw Error(translate('z64'));
 const raw=source.type==='variable'?await wooPages(read,'products/'+source.id+'/variations',{cap:250}):[source];
 if(!raw.length||!fields.addVariants&&raw.length!==dest.variants.nodes.length||source.type==='variable'&&Array.isArray(source.variations)&&(source.variations.length!==raw.length||source.variations.some(id=>!raw.some(v=>v.id===id))))throw Error(translate('z65'));
 const scalar={},desired=scalarPatch(source),before={};
 for(const k of ['title','descriptionHtml','vendor','productType','seo']){
  if(!fields[k]||desired[k]===undefined)continue;
  const next=desired[k],old=scalarValue(dest,k,next);
  if(!same(old,next)){scalar[k]=next;before[k]=old}
 }
 const patches=[],quantities=[],used=new Set(),variantBefore=[],additions=[],sourceSkus=new Set(),combos=new Set();
 const images=[];if(fields.fillImages&&dest.status==='DRAFT'&&dest.media?.nodes?.length===0){for(const i of list(source.images)){try{const url=publicHttps(i.src);if(url.origin===new URL(origin).origin&&!url.search&&!url.hash&&/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)&&!images.some(x=>x.originalSource===url.href))images.push({originalSource:url.href,mediaContentType:'IMAGE',alt:text(i.alt).slice(0,255)})}catch{}}if(images.length>250)throw Error(translate('z66'));}
 for(const v of raw){
  if(v.downloadable||source.type==='variable'&&v.status&&v.status!=='publish')throw Error(translate('z67'));
  if(location){
   if(source.type==='variable'&&(v.manage_stock==='parent'||source.manage_stock===true&&v.manage_stock!==true))throw Error(translate('z68'));
   if(v.manage_stock===true&&!Number.isSafeInteger(v.stock_quantity))throw Error(translate('z69'));
  }
  const sku=text(v.sku);if(sku&&sourceSkus.has(sku))throw Error(translate('z6a'));if(sku)sourceSkus.add(sku);
  const matches=sku?dest.variants.nodes.filter(x=>x.sku===sku):source.type==='simple'&&dest.variants.nodes.length===1&&!dest.variants.nodes[0].sku?dest.variants.nodes:[];
  if(!matches.length&&fields.addVariants&&source.type==='variable'&&dest.status==='DRAFT'&&sku){
   const attrs=list(source.attributes).filter(a=>a.variation===true),opts=dest.options||[];
   if(attrs.length!==opts.length||attrs.some(a=>!opts.some(o=>o.name===a.name)))throw Error(translate('z6b'));
   const optionValues=opts.map(o=>{const a=attrs.find(a=>a.name===o.name),values=list(v.attributes).filter(b=>a.id?b.id===a.id:b.name===a.name);if(values.length!==1||!text(values[0].option))throw Error('Wildcard variant.');return {optionId:o.id,name:text(values[0].option)}});
   const tuple=JSON.stringify(optionValues.map(o=>o.name));
   if(combos.has(tuple)||dest.variants.nodes.some(d=>JSON.stringify(opts.map(o=>d.selectedOptions?.find(x=>x.name===o.name)?.value))===tuple))throw Error(translate('z6c'));
   combos.add(tuple);
   const price=money(v.price),regular=money(v.regular_price);if(price===null||regular===null)throw Error(translate('z6d'));
   const inventoryItem={sku,tracked:true,requiresShipping:v.virtual!==true},addition={optionValues,price,inventoryItem,inventoryPolicy:'DENY',published:false};
   if(Number(regular)>Number(price))addition.compareAtPrice=regular;
   if(v.global_unique_id)addition.barcode=v.global_unique_id;
   if(location&&v.manage_stock===true&&Number.isSafeInteger(v.stock_quantity))addition.inventoryQuantities=[{locationId:location,availableQuantity:v.stock_quantity}];
   additions.push(addition);continue;
  }
  if(matches.length!==1||used.has(matches[0].id))throw Error(translate('z6e'));
  const d=matches[0];used.add(d.id);
  const patch={id:d.id};
  const prev={id:d.id,sku:d.sku};
  if(fields.prices){
   const price=money(v.price),regular=money(v.regular_price);if(price===null||regular===null)throw Error(translate('z6f'));
   const compare=Number(regular)>Number(price)?regular:null;
   if(!sameMoney(price,d.price)){patch.price=price;prev.price=d.price}
   if(!sameMoney(compare,d.compareAtPrice)){patch.compareAtPrice=compare;prev.compareAtPrice=d.compareAtPrice??null}
  }
  const m=metadata(v),cost=money(m.get('_wc_cog_cost')||m.get('_alg_wc_cog_cost'));
  if(fields.cost&&cost!==null&&!sameMoney(cost,d.inventoryItem?.unitCost?.amount)){patch.inventoryItem={cost};prev.cost=d.inventoryItem?.unitCost?.amount??null}
  variantBefore.push(prev);if(Object.keys(patch).length>1)patches.push(patch);
  if(location){
   if(v.manage_stock===true){
    const old=await inventoryQuantity(query,d.inventoryItem.id,location);
    if(old!==v.stock_quantity)quantities.push({inventoryItemId:d.inventoryItem.id,locationId:location,quantity:v.stock_quantity,changeFromQuantity:old});
   }
  }
 }
 if(used.size!==dest.variants.nodes.length||dest.variants.nodes.length+additions.length>250)throw Error(translate('z6g'));
 return {id:dest.id,origin,sourceId:source.id,handle:dest.handle,updatedAt:dest.updatedAt,scalar,before,patches,variantBefore,quantities,additions,images,variantIds:dest.variants.nodes.map(v=>v.id),changeCount:Object.keys(scalar).length+patches.length+quantities.length+additions.length+images.length};
}
export async function mappedProductAction(payload,query){
 const {product:p}=await query(PRODUCT,{id:payload.id});verifyIdentity(p,payload.origin,payload.sourceId);
 if(p.updatedAt!==payload.updatedAt||p.handle!==payload.handle||p.variants.pageInfo.hasNextPage||!same(p.variants.nodes.map(v=>v.id),payload.variantIds))throw Error(translate('z6h'));
 for(const [k,v] of Object.entries(payload.before))if(!same(v,scalarValue(p,k,v)))throw Error(translate('z6i'));
 for(const v of payload.variantBefore){
  const a=p.variants.nodes.find(a=>a.id===v.id);
  if(!a||v.sku!==a.sku||'price' in v&&!sameMoney(v.price,a.price)||'compareAtPrice' in v&&!sameMoney(v.compareAtPrice,a.compareAtPrice??null)||'cost' in v&&!sameMoney(v.cost,a.inventoryItem?.unitCost?.amount??null))throw Error(translate('z6j'));
 }
 for(const q of payload.quantities)if(await inventoryQuantity(query,q.inventoryItemId,q.locationId)!==q.changeFromQuantity)throw Error(translate('z6k'));
 if(payload.images?.length&&(p.status!=='DRAFT'||p.media?.nodes?.length!==0))throw Error(translate('z6l'));
 if(payload.additions?.length&&p.status!=='DRAFT')throw Error(translate('z6m'));
 if(!payload.changeCount)return null;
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
  if(payload.quantities.length){
   const {inventorySetQuantities:r}=await query('mutation CutoverInventory($input:InventorySetQuantitiesInput!,$key:String!){inventorySetQuantities(input:$input) @idempotent(key:$key){inventoryAdjustmentGroup{changes{name quantityAfterChange}} userErrors{code field}}}',{input:{name:'available',reason:'correction',quantities:payload.quantities},key:idempotency()});
   if(r?.userErrors?.length||!r?.inventoryAdjustmentGroup)throw Error(translate('z6r'));
  }
  const {product:actual}=await query(PRODUCT,{id:payload.id});verifyIdentity(actual,payload.origin,payload.sourceId);
  for(const [k,v] of Object.entries(payload.scalar)){
   if(!same(scalarValue(actual,k,v),v))throw Error(translate('z6s'));
  }
  for(const v of payload.patches){
   const a=actual.variants.nodes.find(x=>x.id===v.id);if(!a||'price' in v&&!sameMoney(v.price,a.price)||'compareAtPrice' in v&&!sameMoney(v.compareAtPrice,a.compareAtPrice)||v.inventoryItem&&!sameMoney(v.inventoryItem.cost,a.inventoryItem?.unitCost?.amount))throw Error(translate('z6t'));
  }
  if(payload.images?.length&&!actual.media?.nodes?.length)throw Error('Review gallery.');
  if(payload.additions?.some(v=>actual.variants.nodes.filter(a=>a.sku===v.inventoryItem.sku&&sameMoney(a.price,v.price)).length!==1))throw Error(translate('z6u'));
  for(const q of payload.quantities)if(await inventoryQuantity(query,q.inventoryItemId,q.locationId)!==q.quantity)throw Error(translate('z6v'));
  return actual;
 };
}
const CUSTOMER='query MergeCustomer($id:ID!){customer(id:$id){id updatedAt firstName lastName tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{id} addressesV2(first:100){nodes{id firstName lastName company address1 address2 city provinceCode countryCodeV2 zip phone} pageInfo{hasNextPage}}}}';
const addressKey=a=>JSON.stringify(['firstName','lastName','company','address1','address2','city','provinceCode','countryCode','zip','phone'].map(k=>text(k==='countryCode'?a.countryCode||a.countryCodeV2:a[k]).replace(/\s+/g,' ').toLowerCase()));
function missingAddresses(p,c){
 if(!p?.length)return [];
 if(!c.addressesV2||c.addressesV2.pageInfo.hasNextPage)throw Error(translate('z6w'));
 const known=new Set(c.addressesV2.nodes.map(addressKey));
 return p.filter(a=>{const k=addressKey(a);if(known.has(k))return false;known.add(k);return true});
}
export async function previewCustomerMerge(p,id,query){
 if(!id)return null;
 const {customer:c}=await query(CUSTOMER,{id});
 if(!c||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.input.email)throw Error(translate('z6x'));
 const patch={};
 for(const k of ['firstName','lastName'])if(!c[k]&&p.input[k])patch[k]=p.input[k];
 if(!c.defaultPhoneNumber?.phoneNumber&&p.input.phone)patch.phone=p.input.phone;
 const tags=(p.input.tags||[]).filter(t=>/^scwoo-[a-f0-9]{48}$/.test(t)&&!(c.tags||[]).includes(t));
 return {id,updatedAt:c.updatedAt,mail:p.input.email,patch,addresses:missingAddresses(p.addresses,c),defaultId:c.defaultAddress?.id,tags};
}
export async function customerMergeAction(p,query){
 if(!p||!Object.keys(p.patch).length&&!p.addresses?.length&&!p.tags?.length)return null;
 const {customer:c}=await query(CUSTOMER,{id:p.id});
 if(!c||c.updatedAt!==p.updatedAt||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.mail)throw Error(translate('z6y'));
 for(const k of Object.keys(p.patch))if(k==='phone'?c.defaultPhoneNumber?.phoneNumber:c[k])throw Error(translate('z6z'));
 const addresses=missingAddresses(p.addresses,c);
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
   const {customer:actual}=await query(CUSTOMER,{id:p.id});
   if(!actual||p.defaultId&&actual.defaultAddress?.id!==p.defaultId||missingAddresses(addresses,actual).length||p.tags?.some(t=>!actual.tags?.includes(t)))throw Error(translate('z73'));
  }
  return {id:p.id};
 };
}

export function mappedGroups(p){
 return [...Object.keys(p.scalar),...['prices','cost','stock','additions','images'].filter(k=>k==='prices'?p.patches.some(v=>'price' in v||'compareAtPrice' in v):k==='cost'?p.patches.some(v=>v.inventoryItem):k==='stock'?p.quantities.length:p[k]?.length)];
}
export function selectMappedGroups(p,accept){
 const scalar=Object.fromEntries(Object.entries(p.scalar).filter(([k])=>accept(k)));
 const patches=p.patches.map(({id,inventoryItem,...prices})=>({id,...(accept('prices')?prices:{}),...(inventoryItem&&accept('cost')?{inventoryItem}:{})})).filter(v=>Object.keys(v).length>1);
 const quantities=accept('stock')?p.quantities:[],additions=accept('additions')?p.additions||[]:[],images=accept('images')?p.images||[]:[];
 return {...p,scalar,patches,quantities,additions,images,changeCount:Object.keys(scalar).length+patches.length+quantities.length+additions.length+images.length};
}
