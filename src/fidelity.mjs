import {createHash} from 'node:crypto';
import {load} from 'cheerio';
import {pages,checked} from './shopify.mjs';

export const VARIANT_FIELDS=['price','compareAtPrice','sku','barcode','shipping'];
export const metafieldKey=m=>m.namespace+'.'+m.key;
const scalarTypes=new Set(['single_line_text_field','multi_line_text_field','number_integer','number_decimal','boolean','date','date_time','color','url','rating','dimension','weight','volume','json','rich_text_field','money','link']);
const referenceTypes=new Set(['product_reference','list.product_reference']);
export function portableMetafield(m){
  if(!m||!/^([a-zA-Z0-9_-]{3,255})$/.test(m.namespace)||!/^([a-zA-Z0-9_-]{2,64})$/.test(m.key)||['shopify','global'].includes(m.namespace)||m.namespace.startsWith('app--')||typeof m.value!=='string'||m.value.length>100000)return false;
  if(referenceTypes.has(m.type))return true;
  const type=m.type?.replace(/^list\./,'');
  // Structured values may embed store-specific identifiers; never silently copy them.
  return scalarTypes.has(type)&&!m.value.includes('gid://shopify/');
}
export async function readMetafields(api,shop,id){
  const q='query Metafields($id:ID!,$after:String){node(id:$id){... on Product{metafields(first:100,after:$after){nodes{namespace key type value compareDigest} pageInfo{hasNextPage endCursor}}} ... on ProductVariant{metafields(first:100,after:$after){nodes{namespace key type value compareDigest} pageInfo{hasNextPage endCursor}}} ... on Collection{metafields(first:100,after:$after){nodes{namespace key type value compareDigest} pageInfo{hasNextPage endCursor}}}}}';
  return pages(async after=>(await api.gql(shop,q,{id,after})).node.metafields,5000);
}
export function planMetafields(source,destination,mode,warnings,label){
  const dest=new Map((destination||[]).map(m=>[metafieldKey(m),m])),out=[];
  for(const m of source||[]){
    if(!portableMetafield(m)){warnings.push('Unsupported metafield '+metafieldKey(m)+' on '+label+'; not copied');continue}
    const prior=dest.get(metafieldKey(m));
    if(prior&&prior.type!==m.type){warnings.push('Metafield type conflict '+metafieldKey(m)+' on '+label);continue}
    if(prior&&(mode==='merge'||prior.value===m.value))continue;
    if(prior&&typeof prior.compareDigest!=='string'){warnings.push('Missing compare digest '+metafieldKey(m)+' on '+label);continue}
    out.push({namespace:m.namespace,key:m.key,type:m.type,value:m.value,compareDigest:prior?.compareDigest??null,before:prior?.value??null});
  }
  return out;
}
export function resolveMetafield(m,ids){
  let value=m.value;
  if(referenceTypes.has(m.type)){
    const sourceIds=m.type.startsWith('list.')?JSON.parse(value):[value];
    if(!Array.isArray(sourceIds)||sourceIds.some(x=>typeof x!=='string'||!/^gid:\/\/shopify\/Product\/\d+$/.test(x)||!/^gid:\/\/shopify\/Product\/\d+$/.test(ids.get(x)||'')))throw Error('Unmapped product reference '+metafieldKey(m));
    const resolved=sourceIds.map(x=>ids.get(x));value=m.type.startsWith('list.')?JSON.stringify(resolved):resolved[0];
  }
  const {before,...input}=m;return {...input,value};
}
export async function writeMetafields(api,shop,ownerId,fields,ids){
  const input=fields.map(m=>({...resolveMetafield(m,ids),ownerId}));
  for(let i=0;i<input.length;i+=25)checked(await api.gql(shop,'mutation SetMetafields($metafields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$metafields){metafields{namespace key value compareDigest} userErrors{field message}}}',{metafields:input.slice(i,i+25)}),'metafieldsSet');
  const actual=new Map((await readMetafields(api,shop,ownerId)).map(m=>[metafieldKey(m),m]));
  return input.every(m=>actual.get(metafieldKey(m))?.value===m.value);
}
export function quantityUpdates(source,target,locations,locationMap){
  const used=new Set(),out=[];
  if(source.tracked!==true)return out;
  if(!target.inventoryItem?.tracked)throw Error('Destination variant inventory is not tracked; enable tracking before import');
  for(const l of source.inventory||[]){
    const dest=Object.hasOwn(locationMap,l.location)?locationMap[l.location]:null;
    const current=target.inventoryItem.inventoryLevels?.nodes?.find(x=>x.location.id===dest)?.quantities?.find(q=>q.name==='available')?.quantity;
    if(!locations.some(x=>x.id===dest)||!Number.isInteger(l.quantity)||!Number.isInteger(current)||used.has(dest))throw Error('Map each stock level to a distinct, stocked destination location');
    used.add(dest);
    if(current!==l.quantity)out.push({inventoryItemId:target.inventoryItem.id,locationId:dest,quantity:l.quantity,changeFromQuantity:current});
  }
  return out;
}
export async function setQuantities(api,shop,quantities,operationKey){
  for(let i=0;i<quantities.length;i+=100){
    const batch=quantities.slice(i,i+100),key=createHash('sha256').update(operationKey+':'+i+':'+JSON.stringify(batch)).digest('hex');
    checked(await api.gql(shop,'mutation Inventory($input:InventorySetQuantitiesInput!,$key:String!){inventorySetQuantities(input:$input) @idempotent(key:$key){inventoryAdjustmentGroup{changes{name delta quantityAfterChange}} userErrors{field message code}}}',{input:{name:'available',reason:'correction',referenceDocumentUri:'gid://storeclone/Import/'+key,quantities:batch},key}),'inventorySetQuantities');
  }
}
export const scalarKeys=['title','descriptionHtml','vendor','productType','tags','category','seo','status','handle'];
export function snapshotFields(product,input){
  const out={};for(const k of scalarKeys)if(Object.hasOwn(input,k))out[k]=k==='category'?product.category?.id??null:k==='seo'?{title:product.seo?.title??null,description:product.seo?.description??null}:product[k]??null;
  return out;
}
const equalValue=(a,b,k)=>{
  if(k==='descriptionHtml'&&a!==b)return load(a??'',{},false).html()===load(b??'',{},false).html();
  if(k==='tags')return JSON.stringify([...(a||[])].sort())===JSON.stringify([...(b||[])].sort());
  if(k==='price'||k==='compareAtPrice'||k==='cost')return a==null||b==null?a==null&&b==null:Number(a)===Number(b);
  if(k==='measurement')return JSON.stringify(a)===JSON.stringify(b);
  if(k==='seo')return (a?.title||'')===(b?.title||'')&&(a?.description||'')===(b?.description||'');
  return (a??null)===(b??null);
};
export function matchesFields(actual,expected){
  return Object.entries(expected).every(([k,v])=>equalValue(actual[k],v,k));
}
export function variantSnapshot(v,update){
  const out={id:v.id};
  for(const k of ['price','compareAtPrice','barcode','taxable','inventoryPolicy'])if(Object.hasOwn(update,k))out[k]=v[k]??null;
  if(update.inventoryItem){
    const inventoryItem={};
    for(const k of Object.keys(update.inventoryItem))inventoryItem[k]=k==='cost'?v.inventoryItem?.unitCost?.amount??null:k==='measurement'?v.inventoryItem?.measurement??null:v.inventoryItem?.[k]??null;
    out.inventoryItem=inventoryItem;
  }
  return out;
}
export function matchesVariant(actual,expected){
  const {inventoryItem,...scalar}=expected;
  return !!actual&&matchesFields(actual,scalar)&&(!inventoryItem||Object.entries(inventoryItem).every(([k,v])=>{
    const observed=k==='cost'?actual.inventoryItem?.unitCost?.amount:actual.inventoryItem?.[k];
    return k==='measurement'?JSON.stringify(observed)===JSON.stringify(v):equalValue(observed,v,k);
  }));
}
export const VARIANT_STATE='id sku barcode price compareAtPrice taxable inventoryPolicy selectedOptions{name value} inventoryItem{id sku tracked requiresShipping countryCodeOfOrigin harmonizedSystemCode measurement{weight{unit value}} unitCost{amount currencyCode} inventoryLevels(first:10){nodes{location{id} quantities(names:["available"]){name quantity}} pageInfo{hasNextPage endCursor}}}';
export const PRODUCT_STATE='id handle title updatedAt descriptionHtml vendor productType tags category{id} seo{title description} status';
export async function readVariants(api,shop,id){
  const variants=await pages(async after=>(await api.gql(shop,'query VariantState($id:ID!,$after:String){product(id:$id){variants(first:15,after:$after){nodes{'+VARIANT_STATE+'} pageInfo{hasNextPage endCursor}}}}',{id,after})).product.variants,2048);
  for(const v of variants){
    const levels=v.inventoryItem.inventoryLevels;
    let next=levels.pageInfo;
    while(next.hasNextPage){
      const previous=next.endCursor;
      const p=(await api.gql(shop,'query Levels($id:ID!,$after:String){inventoryItem(id:$id){inventoryLevels(first:50,after:$after){nodes{location{id} quantities(names:["available"]){name quantity}} pageInfo{hasNextPage endCursor}}}}',{id:v.inventoryItem.id,after:previous})).inventoryItem.inventoryLevels;
      if(!previous||p.pageInfo.endCursor===previous||levels.nodes.length+p.nodes.length>1000)throw Error('Inventory pagination exceeded safe bounds');
      levels.nodes.push(...p.nodes);next=p.pageInfo;
    }
    v.optionValues=v.selectedOptions.map(o=>({optionName:o.name,name:o.value}));
  }
  return variants;
}
export async function readProductState(api,shop,id){
  const {product}=await api.gql(shop,'query State($id:ID!){product(id:$id){'+PRODUCT_STATE+'}}',{id});
  if(!product)throw Error('Destination product not found');
  product.variants=await readVariants(api,shop,id);return product;
}
export function verifyProductState(actual,op){
  const scalars=snapshotFields(actual,op.input||{});
  const expected=Object.fromEntries(Object.entries(op.input||{}).filter(([k])=>scalarKeys.includes(k)));
  if(!matchesFields(scalars,expected))return false;
  const byId=new Map(actual.variants.map(v=>[v.id,v]));
  if(!(op.variantUpdates||[]).every(v=>matchesVariant(byId.get(v.id),v)))return false;
  const stock=new Map(actual.variants.flatMap(v=>(v.inventoryItem.inventoryLevels?.nodes||[]).map(l=>[v.inventoryItem.id+':'+l.location.id,l.quantities.find(q=>q.name==='available')?.quantity])));
  if(!(op.quantityUpdates||[]).every(q=>stock.get(q.inventoryItemId+':'+q.locationId)===q.quantity))return false;
  if(op.action==='create'&&op.input.variants){
    const key=v=>JSON.stringify(v.optionValues.map(x=>[x.optionName,x.name]).sort((a,b)=>a[0].localeCompare(b[0])));
    const actualByOptions=new Map(actual.variants.map(v=>[key(v),v]));
    if(actual.variants.length!==op.input.variants.length)return false;
    for(const v of op.input.variants){
      const observed=actualByOptions.get(key(v));
      if(!observed)return false;
      const expected={...Object.fromEntries(Object.entries(v).filter(([k])=>['price','compareAtPrice','barcode','taxable','inventoryPolicy','inventoryItem'].includes(k))),id:observed.id};
      if(v.sku!==undefined)expected.inventoryItem={...expected.inventoryItem,sku:v.sku};
      if(!matchesVariant(observed,expected))return false;
      if((v.inventoryQuantities||[]).some(q=>stock.get(observed.inventoryItem.id+':'+q.locationId)!==q.quantity))return false;
    }
  }
  return true;
}
export function collectionSources(ruleSet){
  if(!ruleSet?.rules?.length)return null;
  const fields={TAG:'productTag',TITLE:'productTitle',TYPE:'productType',VENDOR:'productVendor'};
  const relations={EQUALS:'EQUALS',NOT_EQUALS:'NOT_EQUALS',CONTAINS:'CONTAINS',NOT_CONTAINS:'DOES_NOT_CONTAIN',STARTS_WITH:'STARTS_WITH',ENDS_WITH:'ENDS_WITH'};
  const conditions=[];
  for(const r of ruleSet.rules){
    const field=fields[r.column];if(!field||typeof r.condition!=='string'||!r.condition||r.condition.includes('gid://'))return null;
    const relation=r.column==='TAG'?(r.relation==='EQUALS'?'TAGGED_WITH':r.relation==='NOT_EQUALS'?'NOT_TAGGED_WITH':null):relations[r.relation];
    if(!relation||(['TYPE','VENDOR'].includes(r.column)&&!['EQUALS','NOT_EQUALS'].includes(relation)))return null;
    conditions.push({[field]:{relation,matchType:'ANY',values:[r.condition]}});
  }
  return [{source:{title:'Imported collection rules',targetType:'PRODUCTS',inclusion:{matchType:ruleSet.appliedDisjunctively?'ANY':'ALL',conditions}}}];
}
