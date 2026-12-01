import {descriptionHtml,publicHttps,storefrontRequests,toProduct} from '../../app-home/src/catalog.js';
import {list,sameJson,text} from '../../app-home/src/values.js';

const UNKNOWN='unverified';
const NA='not_applicable';
const PAGE_SIZE=250,MAX_PAGES=200;
const SOURCE_HANDLE=/^(?!\.{1,2}$)[^/\\?#%\s\p{Cc}\p{Cs}]{1,255}$/u;
const checked=condition=>condition?'matched':'different';
const field=(expected,actual)=>expected===undefined||actual===undefined?UNKNOWN:checked(expected===actual);
const sorted=items=>[...items].sort();
const bool=value=>typeof value==='boolean'?value:undefined;
const observed=(object,key)=>typeof object?.[key]==='string'?object[key]:undefined;
const checkStop=stop=>{if(stop())throw Error('Storefront catalog audit stopped.');};

function publicId(id){
 const digits=typeof id==='number'&&Number.isSafeInteger(id)?String(id):id;
 return typeof digits==='string'&&/^[1-9]\d{0,19}$/.test(digits)?digits:null;
}

export async function readStorefrontCatalogAudit(source,{fetcher=fetch,sourceCurrency='',stop=()=>false,onProgress=()=>{}}={}){
 const url=publicHttps(text(source));
 if(url.pathname!=='/'||url.search||url.hash)throw Error('Enter the public Shopify storefront root URL.');
 if(sourceCurrency&&!/^[A-Z]{3}$/.test(sourceCurrency))throw Error('Enter the currency of the public storefront prices.');
 let nextStart=0,pages=0,status;
 const products=[],handles=new Set(),ids=new Set();
 const result=(complete,details={})=>({
  origin:url.origin,currency:sourceCurrency,products,counts:{products:products.length,publicPages:pages},
  coverage:{complete,mode:'offset',...details},
 });
 const partial=(reason,error)=>{
  checkStop(stop);
  if(!pages)throw error;
  return result(false,{reason,...(status>=400?{terminalStatus:status}:{})});
 };
 const request=storefrontRequests(async(raw,options)=>{
  checkStop(stop);
  const delay=nextStart-Date.now();
  if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
  checkStop(stop);
  nextStart=Date.now()+1000;
  status=undefined;
  const response=await fetcher(raw,{...options,redirect:'error'});
  status=response.status;
  return response;
 });
 for(let page=1;page<=MAX_PAGES;page++){
  checkStop(stop);
  const listing=new URL('/products.json',url.origin);
  listing.searchParams.set('limit',PAGE_SIZE);
  listing.searchParams.set('page',page);
  let response;
  try{response=await request(listing.href);}
  catch(error){return partial(status===429?'source_http':'source_network',error);}
  checkStop(stop);
  if(!response.ok){
   void response.body?.cancel().catch(()=>{});
   return partial('source_http',Error(`Source ${listing.pathname} returned HTTP ${response.status}.`));
  }
  let rows;
  try{rows=(await response.json())?.products;}
  catch(error){return partial('invalid_page',error);}
  checkStop(stop);
  if(!Array.isArray(rows)||rows.length>PAGE_SIZE)return partial('invalid_page',Error('The source did not return a public products list.'));
  for(const row of rows){
   if(typeof row?.handle!=='string'||!SOURCE_HANDLE.test(row.handle)||typeof row.title!=='string'||!row.title.trim())
    return partial('invalid_page',Error('The source returned an invalid products record.'));
   const id=row.id==null?'':String(row.id);
   if(handles.has(row.handle)||id&&ids.has(id))
    return partial('repeated_record',Error('The source repeated a product during pagination.'));
   handles.add(row.handle);
   if(id)ids.add(id);
  }
  products.push(...rows);
  onProgress({phase:'source',kind:'storefront-page',done:++pages});
  // A valid short page ends the public listing. Hidden products are outside this census.
  if(rows.length<PAGE_SIZE)return result(true);
 }
 return result(false,{reason:'page_limit'});
}

function index(rows,key){
 const values=new Map();
 for(const row of rows){
  const value=key(row);
  if(!value)continue;
  if(!values.has(value))values.set(value,[]);
  values.get(value).push(row);
 }
 return values;
}

function marker(row){
 const value=row.metafield?.value;
 if(value==null)return {state:'none'};
 try{
  const parts=JSON.parse(value);
  if(Array.isArray(parts)&&parts.length===2&&parts.every(part=>typeof part==='string'&&part))
   return {state:'marked',origin:parts[0],sourceId:parts[1]};
 }catch{}
 return {state:'invalid'};
}

function sourceIdentity(product){
 return product.id==null?product.handle:publicId(product.id);
}

function optionTuple(values,key,value){
 if(!Array.isArray(values)||!values.length||values.some(option=>!text(option?.[key])||!text(option?.[value]))||
  new Set(values.map(option=>option[key])).size!==values.length)return null;
 return JSON.stringify(sorted(values.map(option=>JSON.stringify([option[key],option[value]]))));
}

function sourceVariantOptions(product,variant,projected){
 if(projected)return projected.optionValues;
 if(!Array.isArray(product.options))return undefined;
 if(!product.options.length&&product.variants?.length===1)return [{optionName:'Title',name:'Default Title'}];
 return product.options.map((option,i)=>({optionName:option?.name,name:variant['option'+(i+1)]}));
}

function storefrontVariants(product){
 const variants=product.variants;
 if(!Array.isArray(variants)||variants.some(row=>!row||typeof row!=='object'||Array.isArray(row)))return null;
 const ids=variants.map(row=>publicId(row.id)).filter(Boolean);
 return new Set(ids).size===ids.length?variants:null;
}

function variantPairs(source,native){
 const sourceOptions=index(source,row=>row.tuple),sourceSkus=index(source,row=>text(row.raw.sku));
 const nativeOptions=index(native,row=>optionTuple(row.selectedOptions,'name','value')),nativeSkus=index(native,row=>text(row.sku));
 const proposed=[],claims=new Map();
 for(const row of source){
  const sku=text(row.raw.sku),optionHits=nativeOptions.get(row.tuple)||[],skuHits=nativeSkus.get(sku)||[];
  const options=sourceOptions.get(row.tuple)?.length===1&&optionHits.length===1?optionHits[0]:null;
  const skuMatch=sourceSkus.get(sku)?.length===1&&skuHits.length===1?skuHits[0]:null;
  const candidate=options||skuMatch;
  const matches=candidate&&(!optionHits.length||optionHits.includes(candidate))&&(!skuHits.length||skuHits.includes(candidate));
  const possible=[...new Set([...optionHits,...skuHits])].map(target=>target.id);
  const result={row,candidate:matches?candidate:null,possible,
   pairing:matches?options&&skuMatch?'options_and_sku':options?'options':'sku':possible.length?'ambiguous':'missing'};
  proposed.push(result);
  if(matches)claims.set(candidate.id,(claims.get(candidate.id)||0)+1);
 }
 return proposed.map(pair=>pair.candidate&&claims.get(pair.candidate.id)>1?
  {...pair,candidate:null,pairing:'ambiguous'}:pair);
}

function imageFields(expected,actual){
 const unknown={image_count_match:UNKNOWN,image_ready_match:UNKNOWN,image_url_match:UNKNOWN,
  ordered_image_alt_values_match:UNKNOWN,image_byte_identity_match:UNKNOWN};
 if(!expected||actual?.pageInfo?.hasNextPage!==false||!Array.isArray(actual.nodes))return unknown;
 const images=actual.nodes.filter(row=>row.mediaContentType==='IMAGE');
 const sameLength=expected.length===images.length;
 return {...unknown,
  image_count_match:checked(sameLength),
  image_ready_match:images.length<expected.length?'missing':checked(images.every(row=>row.status==='READY')),
  image_url_match:sameLength&&expected.length?(expected.every((image,i)=>image.originalSource===images[i].image?.url)?'matched':UNKNOWN):sameLength?NA:UNKNOWN,
  ordered_image_alt_values_match:sameLength&&images.every(row=>row.alt===null||typeof row.alt==='string')?
   checked(expected.every((image,i)=>(image.alt||'')===(images[i].alt||''))):UNKNOWN,
 };
}

function normalizeOptions(options,key){
 if(!Array.isArray(options)||options.some(row=>!Array.isArray(row[key])))return undefined;
 return options.map(row=>[row.position,row.name,row[key].map(value=>value.name)]).sort((a,b)=>a[0]-b[0]);
}

function publication(source,target){
 // An Admin publication timestamp and ACTIVE state do not prove anonymous storefront access.
 if(typeof source.published_at!=='string'||!Number.isFinite(Date.parse(source.published_at)))return UNKNOWN;
 if(target.status==='DRAFT'||target.status==='ARCHIVED')return 'different';
 return target.status==='ACTIVE'&&typeof target.onlineStoreUrl==='string'&&target.onlineStoreUrl?'matched':UNKNOWN;
}

function productFields(raw,expected,target,shop){
 const left=normalizeOptions(expected?.productOptions,'values'),right=normalizeOptions(target.options,'optionValues');
 const nativeTags=Array.isArray(target.tags)?target.tags:undefined;
 const sourceTags=typeof raw.tags==='string'?raw.tags.split(',').map(text).filter(Boolean):
  Array.isArray(raw.tags)&&raw.tags.every(tag=>typeof tag==='string')?raw.tags.map(text).filter(Boolean):undefined;
 const body=observed(raw,'body_html');
 const vendor=raw.vendor===''&&target.vendor===shop.name?'':target.vendor;
 return {
  title_match:field(raw.title,target.title),handle_match:field(raw.handle,target.handle),
  raw_description_match:field(body,target.descriptionHtml),
  import_description_match:field(body===undefined?undefined:descriptionHtml(body),target.descriptionHtml),
  vendor_match:field(observed(raw,'vendor'),vendor),product_type_match:field(observed(raw,'product_type'),target.productType),
  tags_match:sourceTags&&nativeTags?checked(sameJson(sorted(sourceTags),sorted(nativeTags))):UNKNOWN,
  options_match:left&&right?checked(sameJson(left,right)):UNKNOWN,
  variant_count_match:field(storefrontVariants(raw)?.length,target.variants?.length),
  online_store_publication_match:publication(raw,target),
  ...imageFields(Array.isArray(raw.images)&&expected?expected.files||[]:null,target.media),
  video_parity_match:UNKNOWN,public_destination_access_match:UNKNOWN,
 };
}

function money(value){
 if(value===null)return null;
 const raw=typeof value==='number'&&Number.isFinite(value)?String(value):value;
 if(typeof raw!=='string'||!/^\d+(?:\.\d{1,4})?$/.test(raw))return undefined;
 const [whole,fraction='']=raw.split('.');
 return whole.replace(/^0+(?=\d)/,'')+'.'+fraction.padEnd(4,'0');
}

function variantFields(row,actual,sameCurrency){
 const raw=row.raw,price=money(raw.price);
 const compareAt=money(raw.compare_at_price);
 const barcode=typeof raw.barcode==='string'?raw.barcode:raw.barcode===null?'':undefined;
 const sku=typeof raw.sku==='string'?raw.sku:raw.sku===null?'':undefined;
 const media=row.expected?.file?[row.expected.file]:raw.featured_image===null?[]:null;
 const nativeTuple=optionTuple(actual.selectedOptions,'name','value');
 return {
  sku_match:field(sku,actual.sku===null?'':actual.sku),barcode_match:field(barcode,actual.barcode===null?'':actual.barcode),
  options_match:row.tuple&&nativeTuple?checked(row.tuple===nativeTuple):UNKNOWN,
  price_match:sameCurrency&&price!==null?field(price,money(actual.price)):UNKNOWN,
  compare_at_match:sameCurrency?field(compareAt,money(actual.compareAtPrice)):UNKNOWN,
  taxable_match:field(bool(raw.taxable),bool(actual.taxable)),
  shipping_match:field(bool(raw.requires_shipping),bool(actual.inventoryItem?.requiresShipping)),
  observed_sellability_match:field(bool(raw.available),bool(actual.availableForSale)),
  import_tracking_policy_match:field(false,bool(actual.inventoryItem?.tracked)),
  source_inventory_tracking_match:UNKNOWN,source_stock_quantity_match:UNKNOWN,source_backorder_policy_match:UNKNOWN,
  ...imageFields(media,actual.media)
 };
}

// A field mismatch is useful even when other columns lack public evidence.
function compareVerdict(fields,omit){
 const verdicts=Object.entries(fields).filter(([key])=>!omit.has(key)).map(([,value])=>value);
 return ['different','missing',UNKNOWN].find(value=>verdicts.includes(value))||'matched';
}
const PRODUCT_UNKNOWN=new Set(['raw_description_match','image_byte_identity_match','video_parity_match','public_destination_access_match']);
const VARIANT_UNKNOWN=new Set(['image_byte_identity_match','source_inventory_tracking_match','source_stock_quantity_match','source_backorder_policy_match']);

export function compareStorefrontCatalogAudit(source,destination,{stop=()=>false}={}){
 const {shop,products}=destination,rows=[];
 if(source.origin==='https://'+shop.myshopifyDomain)throw Error('Select a storefront other than the destination.');
 const sourceIds=index(source.products,sourceIdentity),sourceHandles=index(source.products,row=>row.handle);
 const nativeHandles=index(products,row=>row.handle);
 const markers=new Map(products.map(row=>[row.id,marker(row)]));
 const nativeOwners=index(products,row=>{
  const entry=markers.get(row.id);
  return entry?.origin===source.origin?entry.sourceId:null;
 });
 const linked=new Set(),referenced=new Set();
 const partialSource=source.coverage?.complete===false;
 const counts={source:source.products.length,destination:products.length,sourceOutsideFootprint:0,
  sourceUnresolved:0,owned:0,legacy:0,ambiguous:0,destinationOnly:0,matched:0,variants:0,
  ...(partialSource?{unobserved:0}:{}),
  destinationVariants:products.reduce((count,row)=>count+list(row.variants).length,0)};
 const sameCurrency=/^[A-Z]{3}$/.test(source.currency)&&shop.currencyCode===source.currency;
 for(const target of products){
  checkStop(stop);
  const entry=markers.get(target.id);
  const exact=entry.origin===source.origin?sourceIds.get(entry.sourceId)||[]:[];
  const handles=sourceHandles.get(target.handle)||[];
  for(const row of [...exact,...handles])referenced.add(row);
  const legacyCandidate=handles.length===1?handles[0]:null;
  let candidate,ownership;
  if(entry.origin===source.origin&&exact.length===1&&nativeOwners.get(entry.sourceId)?.length===1){
   candidate=exact[0];ownership=candidate.id==null?'handle_marker':'source_marker';counts.owned++;
  }else if(entry.state==='none'&&legacyCandidate&&nativeHandles.get(target.handle)?.length===1&&!nativeOwners.has(sourceIdentity(legacyCandidate))){
   candidate=legacyCandidate;ownership='legacy_handle';counts.legacy++;
  }else if(partialSource&&(entry.origin===source.origin&&!exact.length&&nativeOwners.get(entry.sourceId)?.length===1||
    entry.state==='none'&&!handles.length)){
   ownership='source_unobserved';counts.unobserved++;
  }else if(entry.state==='invalid'||exact.length||handles.length||entry.origin===source.origin){
   ownership='ambiguous';counts.ambiguous++;
  }else {
   ownership=entry.state==='marked'?'other_source':'destination_only';counts.destinationOnly++;
  }
  const productBase={record:'product',ownership,source_product_id:candidate?publicId(candidate.id)||'':'',source_handle:candidate?.handle||'',
   shopify_product_id:target.id,shopify_handle:target.handle,shopify_status:target.status||'',shopify_published_at:target.publishedAt||'',
   shopify_video_count:list(target.media?.nodes).filter(row=>['VIDEO','EXTERNAL_VIDEO'].includes(row.mediaContentType)).length,
   public_price_currency:source.currency||'',shopify_currency:shop.currencyCode,source_currency_evidence:source.currency?'supplied':'unverified'};
  if(!candidate){
   const match=ownership==='source_unobserved'?UNKNOWN:ownership==='ambiguous'?'ambiguous':'destination_only';
   rows.push({...productBase,match});
   for(const variant of list(target.variants)){
    counts.variants++;
    rows.push({record:'variant',ownership,match,shopify_product_id:target.id,shopify_variant_id:variant.id});
   }
   continue;
  }
  linked.add(candidate);
  let expected;
  try{expected=toProduct(candidate,source.origin);}catch{/* Unsupported current public projection remains visible. */}
  const productChecks=productFields(candidate,expected,target,shop);
  const sourceVariants=storefrontVariants(candidate);
  const desired=list(sourceVariants).map((raw,index)=>{
   const variant=expected?.variants?.[index],options=sourceVariantOptions(candidate,raw,variant);
   return {raw,expected:variant,tuple:optionTuple(options,'optionName','name')};
  });
  const pairs=variantPairs(desired,list(target.variants)),used=new Set(),possiblyPaired=new Set();
  const variantRows=[];
  for(const {row,candidate:actual,possible,pairing} of pairs){
   checkStop(stop);
   for(const id of possible)possiblyPaired.add(id);
   if(actual)used.add(actual.id);
   const checks=actual?variantFields(row,actual,sameCurrency):{};
   const verdict=actual?compareVerdict(checks,VARIANT_UNKNOWN):pairing;
   variantRows.push({record:'variant',ownership,source_product_id:productBase.source_product_id,shopify_product_id:target.id,
    source_variant_id:publicId(row.raw.id)||'',shopify_variant_id:actual?.id||'',pairing,paired_candidates:possible.join(' '),
    match:ownership==='legacy_handle'&&verdict==='matched'?UNKNOWN:verdict,...checks});
  }
  for(const variant of list(target.variants)){
   if(!used.has(variant.id))variantRows.push({record:'variant',ownership,shopify_product_id:target.id,shopify_variant_id:variant.id,
    match:possiblyPaired.has(variant.id)?'ambiguous':sourceVariants?'destination_only':UNKNOWN});
  }
  const productVerdict=compareVerdict(productChecks,PRODUCT_UNKNOWN);
  const variantVerdicts=variantRows.map(row=>row.match);
  const verdicts=[productVerdict,...variantVerdicts];
  const match=['ambiguous','different','missing','destination_only'].find(verdict=>verdicts.includes(verdict))||
   (ownership!=='source_marker'||!expected||productVerdict===UNKNOWN||variantVerdicts.includes(UNKNOWN)?UNKNOWN:'matched');
  if(match==='matched')counts.matched++;
  rows.push({...productBase,match,public_projection:expected?'supported':'unverified',...productChecks},...variantRows);
  counts.variants+=variantRows.length;
 }
 counts.sourceOutsideFootprint=source.products.length-referenced.size;
 counts.sourceUnresolved=referenced.size-linked.size;
 return {rows,counts};
}
