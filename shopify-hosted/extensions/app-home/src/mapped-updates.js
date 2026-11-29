import {descriptionHtml} from './catalog.js';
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
const PRODUCT='query CutoverProduct($id:ID!){product(id:$id){id handle updatedAt title descriptionHtml vendor productType seo{title description} metafield(namespace:"$app",key:"storeclone_source_identity"){value} variants(first:250){nodes{id sku price compareAtPrice inventoryItem{id tracked unitCost{amount}}} pageInfo{hasNextPage}}}}';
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
 if(!raw.length||raw.length!==dest.variants.nodes.length||source.type==='variable'&&Array.isArray(source.variations)&&(source.variations.length!==raw.length||source.variations.some(id=>!raw.some(v=>v.id===id))))throw Error('Source and destination variant structures differ; manual mapping required.');
 const scalar={},desired=scalarPatch(source),before={};
 for(const k of ['title','descriptionHtml','vendor','productType','seo']){
  if(!fields[k]||desired[k]===undefined)continue;
  const next=desired[k];const old=k==='seo'?Object.fromEntries(Object.keys(next).map(key=>[key,dest.seo?.[key]??''])):dest[k];
  if(!same(old,next)){scalar[k]=next;before[k]=old}
 }
 const patches=[],quantities=[],used=new Set(),variantBefore=[];
 for(const v of raw){
  if(v.downloadable||source.type==='variable'&&v.status&&v.status!=='publish')throw Error('Disabled or downloadable variant.');
  const sku=text(v.sku),matches=sku?dest.variants.nodes.filter(x=>x.sku===sku):source.type==='simple'&&dest.variants.nodes.length===1&&!dest.variants.nodes[0].sku?dest.variants.nodes:[];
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
 return {id:dest.id,origin,sourceId:source.id,handle:dest.handle,updatedAt:dest.updatedAt,scalar,before,patches,variantBefore,quantities,variantIds:dest.variants.nodes.map(v=>v.id),changeCount:Object.keys(scalar).length+patches.length+quantities.length};
}
export async function mappedProductAction(payload,query){
 const {product:p}=await query(PRODUCT,{id:payload.id});verifyIdentity(p,payload.origin,payload.sourceId);
 if(p.updatedAt!==payload.updatedAt||p.handle!==payload.handle||p.variants.pageInfo.hasNextPage||!same(p.variants.nodes.map(v=>v.id),payload.variantIds))throw Error('Destination changed since preview. Rescan.');
 for(const q of payload.quantities)if(await inventoryQuantity(query,q.inventoryItemId,q.locationId)!==q.changeFromQuantity)throw Error('Destination stock changed since preview. Rescan.');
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
  for(const q of payload.quantities)if(await inventoryQuantity(query,q.inventoryItemId,q.locationId)!==q.quantity)throw Error('Inventory reconciliation failed.');
  return actual;
 };
}
export async function previewCustomerMerge(p,id,query){
 if(!id)return null;
 const {customer:c}=await query('query MergeCustomer($id:ID!){customer(id:$id){id updatedAt firstName lastName defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber}}}',{id});
 if(!c||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.input.email)throw Error('Exact customer email could not be verified.');
 const patch={};
 for(const k of ['firstName','lastName'])if(!c[k]&&p.input[k])patch[k]=p.input[k];
 if(!c.defaultPhoneNumber?.phoneNumber&&p.input.phone)patch.phone=p.input.phone;
 return {id,updatedAt:c.updatedAt,mail:p.input.email,patch};
}
export async function customerMergeAction(p,query){
 if(!p||!Object.keys(p.patch).length)return null;
 const {customer:c}=await query('query MergeCustomer($id:ID!){customer(id:$id){id updatedAt firstName lastName defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber}}}',{id:p.id});
 if(!c||c.updatedAt!==p.updatedAt||c.defaultEmailAddress?.emailAddress?.toLowerCase()!==p.mail)throw Error('Customer changed after preview. Rescan.');
 for(const k of Object.keys(p.patch))if(k==='phone'?c.defaultPhoneNumber?.phoneNumber:c[k])throw Error('Destination customer field is no longer empty.');
 return async()=>{
  const {customerUpdate:r}=await query('mutation MergeCustomerUpdate($input:CustomerInput!){customerUpdate(input:$input){customer{id firstName lastName defaultPhoneNumber{phoneNumber}} userErrors{field}}}',{input:{id:p.id,...p.patch}});
  if(r?.userErrors?.length||r?.customer?.id!==p.id||Object.entries(p.patch).some(([k,v])=>(k==='phone'?r.customer.defaultPhoneNumber?.phoneNumber:r.customer[k])!==v))throw Error('Customer update not verified.');
  return r.customer;
 };
}
