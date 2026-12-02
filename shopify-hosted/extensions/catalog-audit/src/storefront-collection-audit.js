import {descriptionHtml,publicHttps,publicPages} from '../../app-home/src/catalog.js';
import {list} from '../../app-home/src/values.js';
import {compareStorefrontCatalogAudit} from './storefront-catalog-audit.js';

const UNKNOWN='unverified';
const field=(left,right)=>left===undefined||right===undefined?UNKNOWN:left===right?'matched':'different';
const checkStop=stop=>{if(stop())throw Error('Storefront collection audit stopped.');};
const PRODUCT=/^gid:\/\/shopify\/Product\/[1-9]\d*$/;

export function canAuditStorefrontCollections(coverage){
 return coverage?.complete!==false||coverage.reason==='page_limit'||
  (coverage.reason==='source_http'&&coverage.terminalStatus===400);
}

function idOf(id){
 const value=typeof id==='number'&&Number.isSafeInteger(id)?String(id):id;
 return typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value)?value:null;
}
const sourceId=row=>row.id==null?row.handle:idOf(row.id);

function marker(row){
 const value=row.metafield?.value;
 if(value==null)return null;
 try{
  const parts=JSON.parse(value);
  if(Array.isArray(parts)&&parts.length===2&&parts.every(value=>typeof value==='string'&&value))return parts;
 }catch{}
 return [];
}

function index(rows,key){
 const map=new Map();
 for(const row of rows){
  const value=key(row);
  if(!value)continue;
  if(!map.has(value))map.set(value,[]);
  map.get(value).push(row);
 }
 return map;
}

function readSource(origin,fetcher,stop){
 let nextStart=0,blocked;
 const request=async url=>{
  checkStop(stop);
  const delay=nextStart-Date.now();
  if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
  checkStop(stop);
  nextStart=Date.now()+1000;
  let response;
  try{
   response=await fetcher(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
  }catch(error){
   if(error instanceof TypeError||['AbortError','TimeoutError'].includes(error?.name))blocked=error;
   throw error;
  }
  checkStop(stop);
  if(response.status===403||response.status===429){
   void response.body?.cancel().catch(()=>{});
   blocked=Object.assign(Error(`Collection source returned HTTP ${response.status}.`),{status:response.status});
   throw blocked;
  }
  return response;
 };
 return {
  get blocked(){return blocked;},
  collections:()=>publicPages(origin,'/collections.json','collections',request),
  async members(handle){
   checkStop(stop);
   if(blocked)return {rows:null,evidence:'source_blocked'};
   try {
    const rows=await publicPages(origin,'/collections/'+encodeURIComponent(handle)+'/products.json','products',request);
    return {rows,evidence:'observed'};
  }catch{
    checkStop(stop);
    return {rows:null,evidence:blocked?'source_blocked':'source_unavailable'};
   }
  }
 };
}

function nativeMembers(collection){
 const page=collection.products,count=collection.productsCount;
 if(page?.pageInfo?.hasNextPage!==false||!Array.isArray(page.nodes)||count?.precision!=='EXACT'||
    page.nodes.length!==count.count)return null;
 const ids=page.nodes.map(node=>node?.id);
 return ids.every(id=>PRODUCT.test(id))&&new Set(ids).size===ids.length?new Set(ids):null;
}

function publicImage(value,origin){
 if(value===null)return null;
 const raw=value?.src||value?.url;
 if(typeof raw!=='string'||!raw)return undefined;
 try{
  const url=publicHttps(raw,origin);
  url.hash='';
  return url.href;
 }catch{return undefined;}
}

function collectionFields(source,target,origin,scoped){
 const left=publicImage(source.image,origin);
 const right=target.image===null?null:target.image?.url;
 const sourceAlt=source.image?.alt??source.image?.altText??'';
 const nativeAlt=target.image?.altText===null?'':target.image?.altText;
 const body=typeof source.body_html==='string'?source.body_html:undefined;
 const isPublic=typeof source.published_at==='string'&&Number.isFinite(Date.parse(source.published_at));
 return {
  handle_match:field(source.handle,target.handle),
  title_match:field(source.title,target.title),
  raw_description_match:field(body,target.descriptionHtml),
  import_description_match:field(body===undefined?undefined:descriptionHtml(body),target.descriptionHtml),
  online_store_publication_match:!scoped&&isPublic?field(true,target.publishedOnlineStore):UNKNOWN,
  public_destination_access_match:UNKNOWN,
  image_presence_match:left===undefined||right===undefined?UNKNOWN:field(left!==null,right!==null),
  image_url_match:left&&right&&left===right?'matched':left===null&&right===null?'not_applicable':UNKNOWN,
  image_alt_match:left&&right?field(sourceAlt,nativeAlt):left===null&&right===null?'not_applicable':UNKNOWN,
  image_byte_identity_match:UNKNOWN,
  import_type_match:target.membershipType==='manual'?'matched':target.membershipType==='automated'?'different':UNKNOWN
 };
}

function productLinks(source,native,report){
 const sourceByHandle=new Map(source.products.map(row=>[row.handle,row]));
 const nativeById=new Map(native.products.map(row=>[row.id,row]));
 const references=new Set();
 const sourceById=index(source.products,sourceId);
 const ownerCounts=new Map(),nativeHandles=index(native.products,row=>row.handle);
 for(const target of native.products){
  if(sourceByHandle.has(target.handle))references.add(target.handle);
  const entry=marker(target);
  if(entry?.[0]===source.origin){
   ownerCounts.set(entry[1],(ownerCounts.get(entry[1])||0)+1);
   for(const row of sourceById.get(entry[1])||[])references.add(row.handle);
  }
 }
 const byHandle=new Map(),byId=new Map();
 for(const row of report){
  if(row.record!=='product'||!['source_marker','handle_marker','legacy_handle'].includes(row.ownership))continue;
  const product=sourceByHandle.get(row.source_handle),target=nativeById.get(row.shopify_product_id);
  if(!product||!target||byHandle.has(product.handle)||byId.has(target.id))
   throw Error('The storefront product audit does not match the collection snapshots.');
  const nativeMarker=marker(target);
  const key=sourceId(product);
  if(row.source_product_id!==(idOf(product.id)||'')||
    (row.ownership==='legacy_handle'?nativeMarker!==null||product.handle!==target.handle||
     nativeHandles.get(target.handle)?.length!==1||ownerCounts.has(key):
     nativeMarker?.[0]!==source.origin||nativeMarker?.[1]!==key||ownerCounts.get(key)!==1||
     row.ownership!==(product.id==null?'handle_marker':'source_marker')))
   throw Error('The storefront product audit contains an invalid source link.');
  const link={product,target,ownership:row.ownership};
  byHandle.set(product.handle,link);
  byId.set(target.id,link);
 }
 return {sourceByHandle,sourceById,references,byHandle,byId};
}

function memberCounts(sourceMembers,actual,scoped){
 return {...(!scoped?{source_member_count:sourceMembers.length,shopify_member_count:actual.size,outside_footprint_count:0}:{}),
  in_footprint_count:0,observed_in_scope_present:0,observed_in_scope_absent:0,observed_in_scope_extra:0,
  matched_member_count:0,missing_member_count:0,extra_member_count:0,
  legacy_observed_diff_count:0,unverified_member_count:0};
}

function memberRow(base,source,target,ownership,match,observed){
 return {record:'collection_member',source_collection_id:base.source_collection_id,shopify_collection_id:base.shopify_collection_id,
  source_product_id:idOf(source?.id)||'',source_handle:source?.handle||'',shopify_product_id:target?.id||'',
  product_ownership:ownership,match,membership_scope:base.membership_scope,observed_membership:observed};
}

function compareMembers(base,sourceMembers,actual,links,stop,scoped){
 const counts=memberCounts(sourceMembers,actual,scoped),rows=[],seen=new Set(),assigned=new Set();
 let inconsistent=false,legacy=false;
 for(const member of sourceMembers){
  checkStop(stop);
  const known=links.sourceByHandle.get(member.handle);
  const link=links.byHandle.get(member.handle);
  if(scoped&&!link){
   const aliases=links.sourceById.get(sourceId(member))||[];
   if(aliases.some(row=>links.byHandle.has(row.handle)))inconsistent=true;
   continue;
  }
  const consistent=known&&(known.id==null?member.id==null:idOf(known.id)!==null&&idOf(known.id)===idOf(member.id))&&!seen.has(member.handle);
  if(!consistent){
   inconsistent=true;
   counts.unverified_member_count++;
   rows.push(memberRow(base,scoped?known:member,scoped?link.target:null,'unverified',UNKNOWN,UNKNOWN));
   continue;
  }
  seen.add(member.handle);
  if(!link){
   if(links.references.has(member.handle)){
    counts.unverified_member_count++;
    rows.push(memberRow(base,known,null,'ambiguous',UNKNOWN,UNKNOWN));
   }else counts.outside_footprint_count++;
   continue;
  }
  counts.in_footprint_count++;
  assigned.add(link.target.id);
  const observed=actual.has(link.target.id)?'present':'absent';
  counts[observed==='present'?'observed_in_scope_present':'observed_in_scope_absent']++;
  const exact=!scoped&&base.ownership==='source_marker'&&link.ownership==='source_marker';
  if(exact)counts[observed==='present'?'matched_member_count':'missing_member_count']++;
  else{
   legacy=true;
   if(observed==='absent')counts.legacy_observed_diff_count++;
  }
  rows.push(memberRow(base,known,link.target,link.ownership,exact?(observed==='present'?'matched':'missing'):UNKNOWN,observed));
 }
 for(const id of actual){
  checkStop(stop);
  if(assigned.has(id))continue;
  const link=links.byId.get(id);
  if(scoped&&!link)continue;
  if(link&&!inconsistent)counts.observed_in_scope_extra++;
  const exact=!scoped&&!inconsistent&&base.ownership==='source_marker'&&link?.ownership==='source_marker';
  if(exact)counts.extra_member_count++;
  else {
   if(link&&!inconsistent)counts.legacy_observed_diff_count++;
   counts.unverified_member_count++;
  }
  rows.push(memberRow(base,link?.product,link?.target||{id},link?.ownership||'unverified',exact?'extra':UNKNOWN,
   link&&!inconsistent?'extra':UNKNOWN));
 }
 const verdict=scoped?UNKNOWN:counts.missing_member_count||counts.extra_member_count?'different':
  counts.unverified_member_count||legacy||base.ownership!=='source_marker'?UNKNOWN:'matched';
 return {counts,rows,verdict};
}

export async function readStorefrontCollectionAudit(source,native,destination,{productRows,fetcher=fetch,stop=()=>false,onProgress=()=>{}}={}){
 const origin=publicHttps(source.origin);
 if(origin.href!==source.origin+'/'||!native.shop?.id||native.shop.id!==destination.shop?.id||
   native.shop.myshopifyDomain!==destination.shop.myshopifyDomain||native.shop.currencyCode!==destination.shop.currencyCode||
   origin.origin==='https://'+native.shop.myshopifyDomain)throw Error('The collection audit snapshots use different stores.');
 const scoped=source.coverage?.complete===false;
 if(!canAuditStorefrontCollections(source.coverage))
  throw Error('Collection reads require an accessible source product listing.');
 const productScope=scoped?'observed_product_links':'catalog';
 const links=productLinks(source,native,productRows??compareStorefrontCatalogAudit(source,native,{stop}).rows);
 const read=readSource(origin.origin,fetcher,stop);
 checkStop(stop);
 const collections=await read.collections();
 const byIdentity=index(collections,sourceId),byHandle=index(collections,row=>row.handle);
 const handles=index(destination.collections,row=>row.handle);
 const owners=index(destination.collections,row=>{
  const entry=marker(row);
  return entry?.[0]===origin.origin?entry[1]:null;
 });
 const rows=[],referenced=new Set(),linked=new Set();
 const counts={source:collections.length,destination:destination.collections.length,owned:0,legacy:0,ambiguous:0,
  destinationOnly:0,sourceOutsideFootprint:0,sourceUnresolved:0,matched:0,missingMembers:0,extraMembers:0,
  ...(!scoped?{outsideFootprintMembers:0}:{}),membershipChecked:0,observedInScopePresent:0,observedInScopeAbsent:0,observedInScopeExtra:0};
 let done=0;
 for(const target of destination.collections){
  checkStop(stop);
  const entry=marker(target),marked=entry?.[0]===origin.origin?byIdentity.get(entry[1])||[]:[];
  const candidates=byHandle.get(target.handle)||[];
  for(const row of [...marked,...candidates])referenced.add(row);
  let candidate,ownership;
  if(marked.length===1&&owners.get(entry[1])?.length===1){
   candidate=marked[0];ownership=candidate.id==null?'handle_marker':'source_marker';counts.owned++;
  }else if(entry===null&&candidates.length===1&&handles.get(target.handle)?.length===1&&!owners.has(sourceId(candidates[0]))){
   candidate=candidates[0];ownership='legacy_handle';counts.legacy++;
  }else if(entry?.[0]===origin.origin||entry?.length===0||candidates.length){
   ownership='ambiguous';counts.ambiguous++;
  }else{
   ownership=entry?'other_source':'destination_only';counts.destinationOnly++;
  }
  const base={record:'collection',ownership,source_collection_id:idOf(candidate?.id)||'',source_handle:candidate?.handle||'',
   shopify_collection_id:target.id,shopify_handle:target.handle,shopify_collection_type:target.membershipType||'',
   membership_scope:productScope,shopify_online_store_published:scoped?'':target.publishedOnlineStore??''};
  if(!candidate){
   rows.push({...base,match:ownership==='ambiguous'?'ambiguous':'destination_only',membership_match:UNKNOWN});
  }else{
   linked.add(candidate);
   const fields=collectionFields(candidate,target,origin.origin,scoped);
   const current=nativeMembers(target);
   const {rows:members,evidence}=current&&(!scoped||links.byId.size)?await read.members(candidate.handle):{rows:null,evidence:UNKNOWN};
   const report=members&&current?compareMembers(base,members,current,links,stop,scoped):null;
   const comparableFields=['handle_match','title_match','import_description_match','online_store_publication_match','image_presence_match','image_alt_match','import_type_match'];
   const results=comparableFields.map(key=>fields[key]).concat(report?.verdict??UNKNOWN);
   const match=results.includes('different')?'different':
    ownership==='source_marker'&&results.every(value=>value==='matched'||value==='not_applicable')?'matched':UNKNOWN;
   if(match==='matched')counts.matched++;
   if(report){
    counts.membershipChecked++;
    counts.missingMembers+=report.counts.missing_member_count;
    counts.extraMembers+=report.counts.extra_member_count;
    if(!scoped)counts.outsideFootprintMembers+=report.counts.outside_footprint_count;
    counts.observedInScopePresent+=report.counts.observed_in_scope_present;
    counts.observedInScopeAbsent+=report.counts.observed_in_scope_absent;
    counts.observedInScopeExtra+=report.counts.observed_in_scope_extra;
   }
   rows.push({...base,match,membership_evidence:evidence,native_membership_evidence:current?'exact_count':UNKNOWN,
    membership_match:report?.verdict??UNKNOWN,...fields,...report?.counts});
   for(const row of report?.rows||[])rows.push(row);
  }
  onProgress({phase:'storefront-collections',done:++done,total:destination.collections.length});
 }
 checkStop(stop);
 counts.sourceOutsideFootprint=collections.length-referenced.size;
 counts.sourceUnresolved=referenced.size-linked.size;
 return {rows,counts,coverage:{productScope,
  sourceAccessStopped:!!read.blocked,...(read.blocked?.status?{terminalStatus:read.blocked.status}:{})}};
}
