import {publicHttps,descriptionHtml} from './catalog.js';
import {sourceSeo,metadata} from './fidelity.js';
import {wooPages} from './woo.js';
const list=x=>Array.isArray(x)?x:[];
const text=x=>typeof x==='string'?x.trim():'';
const money=x=>typeof x==='string'&&/^\d+(\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x))&&Number(x)<=999999999?Number(x).toFixed(2):null;
const sameMoney=(a,b)=>a==null||b==null?a===b:Number(a)===Number(b);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const idempotency=()=>crypto.randomUUID();
export function scalarPatch(p){
 const seo=sourceSeo(p);
 return {title:p.name,descriptionHtml:descriptionHtml(p.description||p.short_description),vendor:text(list(p.brands)[0]?.name),productType:text(list(p.categories)[0]?.name),...(seo?{seo}:{})};
}
const PRODUCT='query CutoverProduct($id:ID!){product(id:$id){id handle status updatedAt title descriptionHtml vendor productType options{id name} media(first:1){nodes{id}} seo{title description} metafield(namespace:"$app",key:"storeclone_source_identity"){value} variants(first:250){nodes{id sku price compareAtPrice selectedOptions{name value} inventoryItem{id tracked unitCost{amount}}} pageInfo{hasNextPage}}}}';
const LEVEL='query CutoverStock($id:ID!,$location:ID!){inventoryItem(id:$id){id tracked inventoryLevel(locationId:$location){quantities(names:["available"]){name quantity}}}}';
function verifyIdentity(p,origin,sourceId){
 let marker;try{marker=JSON.parse(p?.metafield?.value)}catch{}
 if(!p?.id||!same(marker,[origin,'woo:'+sourceId]))throw Error('Destination product is not explicitly mapped to this source.');
}
async function inventoryQuantity(query,id,location){
 const {inventoryItem:item}=await query(LEVEL,{id,location});
 const q=item?.inventoryLevel?.quantities?.find(x=>x.name==='available')?.quantity;
 if(!item?.tracked||!Number.isSafeInteger(q))throw Error('Destination stock is not tracked at the chosen location.');
 return q;
}
export async function previewMappedProduct(source,origin,mapping,read,query,{location='',fields={title:true,descriptionHtml:true,vendor:true,productType:true,seo:true,prices:true,cost:true}}={}){
 if(!['simple','variable'].includes(source.type)||source.downloadable||!text(source.name))throw Error('Unsupported source product type.');
 if(!mapping?.id)throw Error('No explicit product mapping. Import missing products using the catalog migration.');
 const {product:dest}=await query(PRODUCT,{id:mapping.id});
 verifyIdentity(dest,origin,source.id);
 if(dest.variants.pageInfo.hasNextPage)throw Error('Destination has more than 250 variants.');
 const raw=source.type==='variable'?await wooPages(read,'products/'+source.id+'/variations',{cap:250}):[source];
 if(!raw.length||!fields.addVariants&&raw.length!==dest.variants.nodes.length||source.type==='variable'&&Array.isArray(source.variations)&&(source.variations.length!==raw.length||source.variations.some(id=>!raw.some(v=>v.id===id))))throw Error('Source and destination variant structures differ; manual mapping required.');
 const scalar={},desired=scalarPatch(source),before={};
 for(const k of ['title','descriptionHtml','vendor','productType','seo']){
  if(!fields[k]||desired[k]===undefined)continue;
  const next=desired[k];const old=k==='seo'?Object.fromEntries(Object.keys(next).map(key=>[key,dest.seo?.[key]??''])):dest[k];
  if(!same(old,next)){scalar[k]=next;before[k]=old}
 }
 const patches=[],quantities=[],used=new Set(),variantBefore=[],additions=[],sourceSkus=new Set(),combos=new Set();
 const images=[];if(fields.fillImages&&dest.status==='DRAFT'&&dest.media?.nodes?.length===0){for(const i of list(source.images)){try{const url=publicHttps(i.src);if(url.origin===new URL(origin).origin&&!url.search&&!url.hash&&/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)&&!images.some(x=>x.originalSource===url.href))images.push({originalSource:url.href,mediaContentType:'IMAGE',alt:text(i.alt).slice(0,255)})}catch{}}if(images.length>250)throw Error('Too many source images.');}
 for(const v of raw){
  if(v.downloadable||source.type==='variable'&&v.status&&v.status!=='publish')throw Error('Disabled or downloadable variant.');
  const sku=text(v.sku);if(sku&&sourceSkus.has(sku))throw Error('Duplicate source SKU.');if(sku)sourceSkus.add(sku);
  const matches=sku?dest.variants.nodes.filter(x=>x.sku===sku):source.type==='simple'&&dest.variants.nodes.length===1&&!dest.variants.nodes[0].sku?dest.variants.nodes:[];
  if(!matches.length&&fields.addVariants&&source.type==='variable'&&dest.status==='DRAFT'&&sku){
   const attrs=list(source.attributes).filter(a=>a.variation===true),opts=dest.options||[];
   if(attrs.length!==opts.length||attrs.some(a=>!opts.some(o=>o.name===a.name)))throw Error('New variants must use existing option names.');
   const optionValues=opts.map(o=>{const a=attrs.find(a=>a.name===o.name),values=list(v.attributes).filter(b=>a.id?b.id===a.id:b.name===a.name);if(values.length!==1||!text(values[0].option))throw Error('Wildcard variant.');return {optionId:o.id,name:text(values[0].option)}});
   const tuple=JSON.stringify(optionValues.map(o=>o.name));
   if(combos.has(tuple)||dest.variants.nodes.some(d=>JSON.stringify(opts.map(o=>d.selectedOptions?.find(x=>x.name===o.name)?.value))===tuple))throw Error('Variant option combination already exists.');
   combos.add(tuple);
   const price=money(v.price),regular=money(v.regular_price);if(price===null||regular===null)throw Error('Variant price unavailable.');
   const inventoryItem={sku,tracked:true,requiresShipping:v.virtual!==true},addition={optionValues,price,inventoryItem,inventoryPolicy:'DENY',published:false};
   if(Number(regular)>Number(price))addition.compareAtPrice=regular;
   if(v.global_unique_id)addition.barcode=v.global_unique_id;
   if(location&&v.manage_stock===true&&Number.isSafeInteger(v.stock_quantity))addition.inventoryQuantities=[{locationId:location,availableQuantity:v.stock_quantity}];
   additions.push(addition);continue;
  }
  if(matches.length!==1||used.has(matches[0].id))throw Error('SKU mapping is ambiguous; no variant changes are allowed.');
  const d=matches[0];used.add(d.id);
  const patch={id:d.id};
  const prev={id:d.id,sku:d.sku};
  if(fields.prices){
   const price=money(v.price),regular=money(v.regular_price);if(price===null||regular===null)throw Error('Source price unavailable.');
   const compare=Number(regular)>Number(price)?regular:null;
   if(!sameMoney(price,d.price)){patch.price=price;prev.price=d.price}
   if(!sameMoney(compare,d.compareAtPrice)){patch.compareAtPrice=compare;prev.compareAtPrice=d.compareAtPrice??null}
  }
  const m=metadata(v),cost=money(m.get('_wc_cog_cost')||m.get('_alg_wc_cog_cost'));
  if(fields.cost&&cost!==null&&!sameMoney(cost,d.inventoryItem?.unitCost?.amount)){patch.inventoryItem={cost};prev.cost=d.inventoryItem?.unitCost?.amount??null}
  if(Object.keys(patch).length>1){patches.push(patch);variantBefore.push(prev)}
  if(location){
   if(source.type==='variable'&&(v.manage_stock==='parent'||source.manage_stock===true&&v.manage_stock!==true))throw Error('Shared parent stock needs manual allocation.');
   if(v.manage_stock===true){
    if(!Number.isSafeInteger(v.stock_quantity))throw Error('Source stock is unknown.');
    const old=await inventoryQuantity(query,d.inventoryItem.id,location);
    if(old!==v.stock_quantity)quantities.push({inventoryItemId:d.inventoryItem.id,locationId:location,quantity:v.stock_quantity,changeFromQuantity:old});
   }
  }
 }
 if(used.size!==dest.variants.nodes.length||dest.variants.nodes.length+additions.length>250)throw Error('Existing variants differ or the variant limit is exceeded.');
 return {id:dest.id,origin,sourceId:source.id,handle:dest.handle,updatedAt:dest.updatedAt,scalar,before,patches,variantBefore,quantities,additions,images,variantIds:dest.variants.nodes.map(v=>v.id),changeCount:Object.keys(scalar).length+patches.length+quantities.length+additions.length+images.length};
}
export async function mappedProductAction(payload,query){
 const {product:p}=await query(PRODUCT,{id:payload.id});verifyIdentity(p,payload.origin,payload.sourceId);
 if(p.updatedAt!==payload.updatedAt||p.handle!==payload.handle||p.variants.pageInfo.hasNextPage||!same(p.variants.nodes.map(v=>v.id),payload.variantIds))throw Error('Destination changed since preview. Rescan.');
 for(const q of payload.quantities)if(await inventoryQuantity(query,q.inventoryItemId,q.locationId)!==q.changeFromQuantity)throw Error('Destination stock changed since preview. Rescan.');
 if(payload.images?.length&&(p.status!=='DRAFT'||p.media?.nodes?.length!==0))throw Error('Gallery changed since preview.');
 if(payload.additions?.length&&p.status!=='DRAFT')throw Error('New variants can only be added to a draft.');
 if(!payload.changeCount)return null;
 return async()=>{
  if(Object.keys(payload.scalar).length){
   const {productUpdate:r}=await query('mutation CutoverScalars($product:ProductUpdateInput!){productUpdate(product:$product){product{id} userErrors{field}}}',{product:{id:payload.id,...payload.scalar}});
   if(r?.userErrors?.length||r?.product?.id!==payload.id)throw Error('Product update not verified.');
  }
  if(payload.patches.length){
   const {productVariantsBulkUpdate:r}=await query('mutation CutoverPrices($id:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkUpdate(productId:$id,variants:$variants,allowPartialUpdates:false){productVariants{id} userErrors{field}}}',{id:payload.id,variants:payload.patches});
   if(r?.userErrors?.length||r?.productVariants?.length!==payload.patches.length)throw Error('Variant update not verified.');
  }
  if(payload.images?.length){const {productUpdate:r}=await query('mutation FillMappedGallery($product:ProductUpdateInput!,$media:[CreateMediaInput!]!){productUpdate(product:$product,media:$media){product{id} userErrors{field}}}',{product:{id:payload.id},media:payload.images});if(r?.userErrors?.length||r?.product?.id!==payload.id)throw Error('Media submission requires reconciliation.');}
  if(payload.additions?.length){
   const {productVariantsBulkCreate:r}=await query('mutation AddMappedVariants($id:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkCreate(productId:$id,variants:$variants){productVariants{id sku} userErrors{field}}}',{id:payload.id,variants:payload.additions});
   if(r?.userErrors?.length||r?.productVariants?.length!==payload.additions.length||payload.additions.some(v=>!r.productVariants.some(a=>a.sku===v.inventoryItem.sku)))throw Error('New variants require reconciliation.');
  }
  if(payload.quantities.length){
   const {inventorySetQuantities:r}=await query('mutation CutoverInventory($input:InventorySetQuantitiesInput!,$key:String!){inventorySetQuantities(input:$input) @idempotent(key:$key){inventoryAdjustmentGroup{changes{name quantityAfterChange}} userErrors{code field}}}',{input:{name:'available',reason:'correction',quantities:payload.quantities},key:idempotency()});
   if(r?.userErrors?.length||!r?.inventoryAdjustmentGroup)throw Error('Inventory update not verified.');
  }
  const {product:actual}=await query(PRODUCT,{id:payload.id});verifyIdentity(actual,payload.origin,payload.sourceId);
  for(const [k,v] of Object.entries(payload.scalar)){
   const observed=k==='seo'?Object.fromEntries(Object.keys(v).map(key=>[key,actual.seo?.[key]??''])):actual[k];if(!same(observed,v))throw Error('Product scalar reconciliation failed.');
  }
  for(const v of payload.patches){
   const a=actual.variants.nodes.find(x=>x.id===v.id);if(!a||'price' in v&&!sameMoney(v.price,a.price)||'compareAtPrice' in v&&!sameMoney(v.compareAtPrice,a.compareAtPrice)||v.inventoryItem&&!sameMoney(v.inventoryItem.cost,a.inventoryItem?.unitCost?.amount))throw Error('Variant reconciliation failed.');
  }
  if(payload.images?.length&&!actual.media?.nodes?.length)throw Error('Gallery submission not observed.');
  if(payload.additions?.some(v=>actual.variants.nodes.filter(a=>a.sku===v.inventoryItem.sku&&sameMoney(a.price,v.price)).length!==1))throw Error('New variant reconciliation failed.');
  for(const q of payload.quantities)if(await inventoryQuantity(query,q.inventoryItemId,q.locationId)!==q.quantity)throw Error('Inventory reconciliation failed.');
  return actual;
 };
}
const CUSTOMER='query MergeCustomer($id:ID!){customer(id:$id){id updatedAt firstName lastName tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{id} addressesV2(first:100){nodes{id firstName lastName company address1 address2 city provinceCode countryCodeV2 zip phone} pageInfo{hasNextPage}}}}';
const addressKey=a=>JSON.stringify(['firstName','lastName','company','address1','address2','city','provinceCode','countryCode','zip','phone'].map(k=>text(k==='countryCode'?a.countryCode||a.countryCodeV2:a[k]).replace(/\s+/g,' ').toLowerCase()));
function missingAddresses(p,c){
 if(!p?.length)return [];
 if(!c.addressesV2||c.addressesV2.pageInfo.hasNextPage)throw Error('Customer addresses cannot be fully reconciled.');
 const known=new Set(c.addressesV2.nodes.map(addressKey));
 return p.filter(a=>{const k=addressKey(a);if(known.has(k))return false;known.add(k);return true});
}
export async function previewCustomerMerge(p,id,query){
 if(!id)return null;
 const {customer:c}=await query(CUSTOMER,{id});
 if(!c||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.input.email)throw Error('Exact customer email could not be verified.');
 const patch={};
 for(const k of ['firstName','lastName'])if(!c[k]&&p.input[k])patch[k]=p.input[k];
 if(!c.defaultPhoneNumber?.phoneNumber&&p.input.phone)patch.phone=p.input.phone;
 const tags=(p.input.tags||[]).filter(t=>/^scwoo-[a-f0-9]{48}$/.test(t)&&!(c.tags||[]).includes(t));
 return {id,updatedAt:c.updatedAt,mail:p.input.email,patch,addresses:missingAddresses(p.addresses,c),defaultId:c.defaultAddress?.id,tags};
}
export async function customerMergeAction(p,query){
 if(!p||!Object.keys(p.patch).length&&!p.addresses?.length&&!p.tags?.length)return null;
 const {customer:c}=await query(CUSTOMER,{id:p.id});
 if(!c||c.updatedAt!==p.updatedAt||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.mail)throw Error('Customer changed after preview. Rescan.');
 for(const k of Object.keys(p.patch))if(k==='phone'?c.defaultPhoneNumber?.phoneNumber:c[k])throw Error('Destination customer field is no longer empty.');
 const addresses=missingAddresses(p.addresses,c);
 return async()=>{
  if(Object.keys(p.patch).length){
   const {customerUpdate:r}=await query('mutation MergeCustomerUpdate($input:CustomerInput!){customerUpdate(input:$input){customer{id firstName lastName defaultPhoneNumber{phoneNumber}} userErrors{field}}}',{input:{id:p.id,...p.patch}});
   if(r?.userErrors?.length||r?.customer?.id!==p.id||Object.entries(p.patch).some(([k,v])=>(k==='phone'?r.customer.defaultPhoneNumber?.phoneNumber:r.customer[k])!==v))throw Error('Customer update not verified.');
  }
  for(const address of addresses){
   const {customerAddressCreate:r}=await query('mutation MergeCustomerAddress($id:ID!,$address:MailingAddressInput!){customerAddressCreate(customerId:$id,address:$address,setAsDefault:false){address{id} userErrors{field}}}',{id:p.id,address});
   if(r?.userErrors?.length||!r?.address?.id)throw Error('Address creation not verified.');
  }
  if(p.tags?.length){
   const {tagsAdd:r}=await query('mutation MergeCustomerIdentity($id:ID!,$tags:[String!]!){tagsAdd(id:$id,tags:$tags){node{id} userErrors{field}}}',{id:p.id,tags:p.tags});
   if(r?.userErrors?.length||r?.node?.id!==p.id)throw Error('Customer identity not verified.');
  }
  if(addresses.length||p.tags?.length){
   const {customer:actual}=await query(CUSTOMER,{id:p.id});
   if(!actual||p.defaultId&&actual.defaultAddress?.id!==p.defaultId||missingAddresses(addresses,actual).length||p.tags?.some(t=>!actual.tags?.includes(t)))throw Error('Customer merge reconciliation failed.');
  }
  return {id:p.id};
 };
}
