import {translate} from './i18n.js';
const money=(a,b)=>a==null||b==null?a==null&&b==null:Number(a)===Number(b);
const sorted=a=>[...(a||[])].sort();
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const options=(arr,name,value)=>JSON.stringify(arr.map(x=>[x[name],x[value]]).sort((a,b)=>a[0].localeCompare(b[0])));
const PRODUCT='query FullProductAudit($id:ID!,$after:String){product(id:$id){id updatedAt title descriptionHtml vendor productType tags seo{title description} status variants(first:50,after:$after){nodes{id sku barcode price compareAtPrice taxable inventoryPolicy selectedOptions{name value} inventoryItem{id tracked requiresShipping unitCost{amount} measurement{weight{unit value}}}} pageInfo{hasNextPage endCursor}}}}';
const MEDIA='query FullProductMediaAudit($id:ID!){product(id:$id){media(first:250){nodes{status mediaContentType} pageInfo{hasNextPage}}}}';
const STOCK='query FullProductStockAudit($id:ID!,$location:ID!){inventoryItem(id:$id){tracked inventoryLevel(locationId:$location){quantities(names:["available"]){name quantity}}}}';
const COLLECTION='query FullCollectionAudit($id:ID!,$after:String){collection(id:$id){id updatedAt title descriptionHtml seo{title description} image{url} products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}';
export async function auditProduct(row,id,query){
 if(!row.input&&!row.expectedInput)return {identityOnly:true};
 const expected=row.input||row.expectedInput,all=[],issues=[];let cursor=null,actual;
 do{
  const {product}=await query(PRODUCT,{id,after:cursor});
  if(!product||product.id!==id)throw Error('Mapped product disappeared.');
  if(actual&&actual.updatedAt!==product.updatedAt)throw Error('Product changed during audit.');
  actual=product;
  all.push(...product.variants.nodes);
  const next=product.variants.pageInfo.hasNextPage?product.variants.pageInfo.endCursor:null;
  if(product.variants.pageInfo.hasNextPage&&(!next||next===cursor)||all.length>250)throw Error(translate('variant_audit_pagination'));
  cursor=next;
 }while(cursor);
 for(const key of ['title','descriptionHtml','vendor','productType','status'])if(Object.hasOwn(expected,key)&&expected[key]!==actual[key])issues.push(key+' differs');
 if(expected.tags&&!equal(sorted(expected.tags),sorted(actual.tags)))issues.push('tags differ');
 if(expected.seo&&Object.entries(expected.seo).some(([k,v])=>v!==actual.seo?.[k]))issues.push('SEO differs');
 if(all.length!==(expected.variants||[]).length)issues.push('variant count differs');
 const byOptions=new Map();
 for(const v of all){const k=options(v.selectedOptions,'name','value');if(byOptions.has(k))issues.push('ambiguous destination variant');byOptions.set(k,v)}
 for(const v of expected.variants||[]){
  const a=byOptions.get(options(v.optionValues,'optionName','name'));
  if(!a){issues.push('variant options missing');continue}
  if(!money(v.price,a.price)||!money(v.compareAtPrice,a.compareAtPrice))issues.push('variant price differs');
  if(Object.hasOwn(v,'barcode')&&v.barcode!==a.barcode)issues.push('barcode differs');
  for(const k of ['taxable','inventoryPolicy'])if(Object.hasOwn(v,k)&&v[k]!==a[k])issues.push(k+' differs');
  const item=v.inventoryItem||{};
  if(item.sku&&item.sku!==a.sku)issues.push('SKU differs');
  if(Object.hasOwn(item,'tracked')&&item.tracked!==a.inventoryItem?.tracked)issues.push('stock tracking differs');
  if(Object.hasOwn(item,'requiresShipping')&&item.requiresShipping!==a.inventoryItem?.requiresShipping)issues.push('shipping requirement differs');
  if(item.cost!=null&&!money(item.cost,a.inventoryItem?.unitCost?.amount))issues.push('cost differs');
  if(item.measurement?.weight&&(!money(item.measurement.weight.value,a.inventoryItem?.measurement?.weight?.value)||item.measurement.weight.unit!==a.inventoryItem?.measurement?.weight?.unit))issues.push('weight differs');
  for(const q of v.inventoryQuantities||[]){
   const {inventoryItem:current}=await query(STOCK,{id:a.inventoryItem.id,location:q.locationId});
   if(!current?.tracked||current.inventoryLevel?.quantities?.find(x=>x.name===q.name)?.quantity!==q.quantity)issues.push('inventory quantity differs');
  }
 }
 if(expected.files?.length){
  const {product}=await query(MEDIA,{id}),media=product?.media;
  if(!media||media.pageInfo.hasNextPage||media.nodes.filter(m=>m.mediaContentType==='IMAGE'&&m.status==='READY').length<expected.files.length)issues.push('product media not all ready');
 }
 return {issues:[...new Set(issues)]};
}
export async function auditCollection(row,id,memberIds,query){
 if(!row.input&&!row.expectedInput)return {identityOnly:true};
 const expected=row.input||row.expectedInput;
 const issues=[],members=[];let cursor=null,actual;
 do{
  const {collection}=await query(COLLECTION,{id,after:cursor});
  if(!collection||collection.id!==id)throw Error('Mapped collection disappeared.');
  if(actual&&actual.updatedAt!==collection.updatedAt)throw Error('Collection changed during audit.');
  actual=collection;members.push(...collection.products.nodes.map(p=>p.id));
  const next=collection.products.pageInfo.hasNextPage?collection.products.pageInfo.endCursor:null;
  if(collection.products.pageInfo.hasNextPage&&(!next||next===cursor)||members.length>2500)throw Error(translate('collection_audit_pagination'));
  cursor=next;
 }while(cursor);
 for(const k of ['title','descriptionHtml'])if(expected[k]!==actual[k])issues.push(k+' differs');
 if(expected.seo&&Object.entries(expected.seo).some(([k,v])=>v!==actual.seo?.[k]))issues.push('collection SEO differs');
 if(expected.image&&!actual.image?.url)issues.push('collection image not ready');
 if(memberIds.some(x=>!x)||!equal(sorted(memberIds),sorted(members)))issues.push('collection membership differs');
 return {issues};
}
