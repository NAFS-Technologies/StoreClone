import {translate} from './i18n.js';
import {collectionDescriptionForAudit} from './catalog.js';
import {batches,sameJson as equal} from './values.js';
const money=(a,b)=>a==null||b==null?a==null&&b==null:Number(a)===Number(b);
const sorted=a=>[...(a||[])].sort();
const options=(arr,name,value)=>JSON.stringify(arr.map(x=>[x[name],x[value]]).sort((a,b)=>a[0].localeCompare(b[0])));
const PRODUCT='query FullProductAudit($id:ID!,$after:String,$checkMedia:Boolean!,$keys:[String!]!){shop{name currencyCode} product(id:$id){id handle updatedAt title descriptionHtml vendor productType tags seo{title description} status options{name position optionValues{name}} ...AuditMetadata variants(first:50,after:$after){nodes{id sku barcode price compareAtPrice taxable inventoryPolicy selectedOptions{name value} inventoryItem{id tracked requiresShipping unitCost{amount currencyCode} measurement{weight{unit value}}} ...AuditMetadata media(first:2) @include(if:$checkMedia){nodes{id status mediaContentType ... on MediaImage{image{url}}} pageInfo{hasNextPage}}} pageInfo{hasNextPage endCursor}}}} fragment AuditMetadata on HasMetafields{metafields(first:6,keys:$keys){nodes{key type value} pageInfo{hasNextPage}}}';
const MEDIA='query FullProductMediaAudit($id:ID!){product(id:$id){id updatedAt media(first:250){nodes{id status mediaContentType alt ... on MediaImage{image{url}}} pageInfo{hasNextPage}}}}';
const STOCK='query CutoverStock($ids:[ID!]!,$location:ID!){nodes(ids:$ids){... on InventoryItem{id tracked inventoryLevel(locationId:$location){quantities(names:["available"]){name quantity}}}}}';
const COLLECTION='query MappedCollectionMembers($id:ID!,$after:String){collection(id:$id){id handle updatedAt title descriptionHtml seo{title description} image{id url altText} metafield(namespace:"$app",key:"storeclone_source_identity"){value} products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}';
const expectedHandle=(row,input)=>row.destinationHandle||input.handle||row.handle;
const optionDefinitions=(rows,values)=>rows.map(o=>[o.position,o.name,o[values].map(v=>v.name)]).sort((a,b)=>a[0]-b[0]);
const images=c=>c&&!c.pageInfo.hasNextPage?c.nodes.filter(m=>m.mediaContentType==='IMAGE'):null;
const sameImage=(f,m)=>f.id?f.id===m.id:!!f.originalSource&&f.originalSource===m.image?.url;
const metadataKey=field=>field.namespace+'.'+field.key;
export const canonicalJson=text=>JSON.stringify(JSON.parse(text),(_key,value)=>
 value&&typeof value==='object'&&!Array.isArray(value)?
  Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);
function auditMetadata(expected,actual,owner,issues){
 const fields=actual?.pageInfo?.hasNextPage===false?actual.nodes||[]:[];
 for(const field of expected||[]){
  const matches=fields.filter(node=>node.key===metadataKey(field));
  const match=matches[0];
  if(matches.length===1&&match.type===field.type){
   try{
    if(match.value===field.value||field.type==='json'&&canonicalJson(match.value)===canonicalJson(field.value))continue;
   }catch{}
  }
  issues.push(owner+' metafield '+field.key+' differs');
 }
}
export async function inventoryQuantities(query,rows,required=true){
 const quantities=[];
 for(const batch of batches(rows,50)){
  const ids=batch.map(row=>row.inventoryItemId);
  const {nodes}=await query(STOCK,{ids,location:batch[0].locationId});
  for(const [index,id] of ids.entries()){
   const item=nodes?.[index];
   const quantity=item?.tracked&&item.id===id?item.inventoryLevel?.quantities?.find(x=>x.name==='available')?.quantity:undefined;
   if(required&&!Number.isSafeInteger(quantity))throw Error(translate('z61'));
   quantities.push(quantity);
  }
 }
 return quantities;
}
export async function auditProduct(row,id,query){
 const expected=row.input||row.expectedInput;
 if(!expected)return {identityOnly:true};
 const all=[],issues=[],cursors=new Set();let cursor=null,actual,currency,shopName;
 const variants=expected.variants||[],checkMedia=variants.some(v=>v.file);
 const keys=[...new Set([expected,...variants].flatMap(record=>(record.metafields||[]).map(metadataKey)))];
 do{
  const {product,shop}=await query(PRODUCT,{id,after:cursor,checkMedia,keys});
  if(!product||product.id!==id)throw Error(translate('q1t'));
  if(actual&&(actual.updatedAt!==product.updatedAt||currency!==shop?.currencyCode||shopName!==shop?.name))throw Error(translate('q1u'));
  actual=product;currency=shop?.currencyCode;shopName=shop?.name;
  all.push(...product.variants.nodes);
  const next=product.variants.pageInfo.hasNextPage?product.variants.pageInfo.endCursor:null;
  if(product.variants.pageInfo.hasNextPage&&(!next||cursors.has(next))||all.length>250)throw Error(translate('variantPage'));
  cursors.add(next);
  cursor=next;
 }while(cursor);
 const handle=expectedHandle(row,expected);
 if(handle&&handle!==actual.handle)issues.push('product handle differs');
 for(const key of ['title','descriptionHtml','vendor','productType','status']){
  // Shopify productSet uses the shop name when a new product has a blank vendor.
  if(key==='vendor'&&expected.vendor===''&&shopName&&actual.vendor===shopName)continue;
  if(Object.hasOwn(expected,key)&&expected[key]!==actual[key])issues.push(key+' differs');
 }
 if(expected.tags&&!equal(sorted(expected.tags),sorted(actual.tags)))issues.push('tags differ');
 if(expected.seo&&Object.entries(expected.seo).some(([k,v])=>v!==actual.seo?.[k]))issues.push('SEO differs');
 auditMetadata(expected.metafields,actual.metafields,'product',issues);
 if(expected.productOptions&&(!actual.options||!equal(optionDefinitions(expected.productOptions,'values'),optionDefinitions(actual.options,'optionValues'))))issues.push('product options differ');
 if(all.length!==variants.length)issues.push(translate('q1v'));
 const byOptions=new Map(),variantIds=new Set(),stock=new Map();
 for(const v of all){
  const k=options(v.selectedOptions,'name','value');
  if(byOptions.has(k)||v.id&&variantIds.has(v.id))issues.push(translate('q1w'));
  byOptions.set(k,v);variantIds.add(v.id);
 }
 for(const v of variants){
  const a=byOptions.get(options(v.optionValues,'optionName','name'));
  if(!a){issues.push(translate('q1x'));continue}
  auditMetadata(v.metafields,a.metafields,'variant',issues);
  if(!money(v.price,a.price)||!money(v.compareAtPrice,a.compareAtPrice))issues.push(translate('q1y'));
  if(Object.hasOwn(v,'barcode')&&v.barcode!==a.barcode)issues.push(translate('q1z'));
  for(const k of ['taxable','inventoryPolicy'])if(Object.hasOwn(v,k)&&v[k]!==a[k])issues.push(k+' differs');
  const item=v.inventoryItem||{};
  if(v.inventoryItem&&(item.sku||'')!==(a.sku||''))issues.push('SKU differs');
  if(Object.hasOwn(item,'tracked')&&item.tracked!==a.inventoryItem?.tracked)issues.push(translate('q20'));
  if(Object.hasOwn(item,'requiresShipping')&&item.requiresShipping!==a.inventoryItem?.requiresShipping)issues.push(translate('q21'));
  if(item.cost!=null&&(!currency||a.inventoryItem?.unitCost?.currencyCode!==currency||!money(item.cost,a.inventoryItem.unitCost.amount)))issues.push(translate('q22'));
  if(item.measurement?.weight&&(!money(item.measurement.weight.value,a.inventoryItem?.measurement?.weight?.value)||item.measurement.weight.unit!==a.inventoryItem?.measurement?.weight?.unit))issues.push(translate('q23'));
  for(const q of v.inventoryQuantities||[]){
   const inventoryItemId=a.inventoryItem?.id;
   if(!inventoryItemId||q.name!=='available'){issues.push(translate('q24'));continue}
   if(!stock.has(q.locationId))stock.set(q.locationId,[]);
   stock.get(q.locationId).push({...q,inventoryItemId});
  }
  if(v.file){
   const linked=images(a.media);
   if(!linked||linked.length!==1||linked[0].status!=='READY')issues.push(translate('variantImageLink'));
   else if(!sameImage(v.file,linked[0]))issues.push(v.file.id?translate('variantImageLink'):'variant image identity unverified');
  }
 }
 for(const rows of stock.values()){
  const quantities=await inventoryQuantities(query,rows,false);
  if(rows.some((row,index)=>quantities[index]===undefined||quantities[index]!==row.quantity))issues.push(translate('q24'));
 }
 if(expected.files?.length){
  const {product}=await query(MEDIA,{id}),gallery=images(product?.media);
  if(actual.updatedAt&&(product?.id!==id||product.updatedAt!==actual.updatedAt))throw Error(translate('q1u'));
  if(!gallery||gallery.length<expected.files.length||gallery.some(m=>m.status!=='READY'))issues.push(translate('q25'));
  else if(gallery.length!==expected.files.length)issues.push(translate('imageCount'));
  else for(const [i,f] of expected.files.entries()){
   const m=gallery[i];
   if(!sameImage(f,m))issues.push(f.id?translate('imageOrder'):'product image identity unverified');
   if(Object.hasOwn(f,'alt')&&(f.alt||'')!==(m.alt||''))issues.push('product image alt text differs');
  }
 }
 return {issues:[...new Set(issues)]};
}
export async function readCollection(id,query,limit,verify){
 const members=new Set(),cursors=new Set();let cursor=null,actual;
 do{
  const {collection}=await query(COLLECTION,{id,after:cursor});
  if(!collection||collection.id!==id)throw Error(translate('q26'));
  if(actual&&actual.updatedAt!==collection.updatedAt)throw Error(translate('q27'));
  verify?.(collection,actual);
  actual=collection;
  for(const p of collection.products.nodes){
   if(!p?.id||members.has(p.id))throw Error(translate('memberPage'));
   members.add(p.id);
  }
  const next=collection.products.pageInfo.hasNextPage?collection.products.pageInfo.endCursor:null;
  if(collection.products.pageInfo.hasNextPage&&(!collection.products.nodes.length||!next||cursors.has(next))||members.size>limit)throw Error(translate('memberPage'));
  cursors.add(next);
  cursor=next;
 }while(cursor);
 return {actual,members};
}
export async function auditCollection(row,id,memberIds,query,exactMembers=false){
 const expected=row.input||row.expectedInput;
 if(!expected)return {identityOnly:true};
 const issues=[];
 const {actual,members}=await readCollection(id,query,row.mergeMembers?10000:2500);
 const handle=expectedHandle(row,expected);
 if(handle&&handle!==actual.handle)issues.push('collection handle differs');
 if(Object.hasOwn(expected,'title')&&expected.title!==actual.title)issues.push('title differs');
 if(Object.hasOwn(expected,'descriptionHtml')&&collectionDescriptionForAudit(expected.descriptionHtml)!==collectionDescriptionForAudit(actual.descriptionHtml))issues.push('descriptionHtml differs');
 if(expected.seo&&Object.entries(expected.seo).some(([k,v])=>v!==actual.seo?.[k]))issues.push(translate('q28'));
 if(expected.image){
  if(!actual.image?.url)issues.push(translate('q29'));
  else{
   if(!sameImage({id:expected.image.id,originalSource:expected.image.src},{id:actual.image.id,image:actual.image}))issues.push(expected.image.id?'collection image identity differs':'collection image identity unverified');
   if(Object.hasOwn(expected.image,'altText')&&(expected.image.altText||'')!==(actual.image.altText||''))issues.push(translate('collectionAlt'));
  }
 }
 const wanted=new Set(memberIds),extraMembers=[...members].filter(id=>!wanted.has(id)).length;
 if(memberIds.some(id=>!id||!members.has(id))||extraMembers&&(exactMembers||!row.mergeMembers))issues.push(translate('q2a'));
 return {issues,extraMembers};
}
