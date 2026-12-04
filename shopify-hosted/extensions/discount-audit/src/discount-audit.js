import {adminQuery,readDiscountCatalog} from '../../app-home/src/admin.js';
import {couponOwnerTags,sameScopedItems,valueEqual} from '../../app-home/src/coupon-sync.js';
import {cents,exportCsv,normalizeCoupon} from '../../app-home/src/history-normalize.js';
import {fingerprint,list,positiveId,sameJson,text,utf8} from '../../app-home/src/values.js';
import {wooPages,wooProductKey,wooRead} from '../../app-home/src/woo.js';

const SHOP='query DiscountAuditShop{shop{id myshopifyDomain currencyCode} currentAppInstallation{accessScopes{handle}}}';
const NATIVE='query DiscountAuditDestination($after:String){discountNodes(first:40,sortKey:ID,after:$after){nodes{id discount{__typename ... on DiscountCodeBasic{tags status startsAt endsAt asyncUsageCount usageLimit appliesOncePerCustomer codes(first:2){nodes{code} pageInfo{hasNextPage}} minimumRequirement{__typename ... on DiscountMinimumSubtotal{greaterThanOrEqualToSubtotal{amount currencyCode}}} context{__typename} combinesWith{orderDiscounts productDiscounts shippingDiscounts} customerGets{items{__typename} value{__typename ... on DiscountPercentage{percentage} ... on DiscountAmount{amount{amount currencyCode} appliesOnEachItem}}}} ... on DiscountCodeApp{tags codes(first:2){nodes{code} pageInfo{hasNextPage}}} ... on DiscountCodeBxgy{tags codes(first:2){nodes{code} pageInfo{hasNextPage}}} ... on DiscountCodeFreeShipping{tags codes(first:2){nodes{code} pageInfo{hasNextPage}}}}} pageInfo{hasNextPage endCursor}}}';
const SOURCE_FIELDS='id,code,discount_type,amount,date_expires_gmt,usage_count,individual_use,product_ids,excluded_product_ids,usage_limit,usage_limit_per_user,limit_usage_to_x_items,free_shipping,product_categories,excluded_product_categories,exclude_sale_items,minimum_amount,maximum_amount,email_restrictions';
const CODE_BATCH=25;
const NATIVE_CODES=`query DiscountAuditCodes($c0:String!,$c1:String!,$c2:String!,$c3:String!,$c4:String!,$c5:String!,$c6:String!,$c7:String!,$c8:String!,$c9:String!,$c10:String!,$c11:String!,$c12:String!,$c13:String!,$c14:String!,$c15:String!,$c16:String!,$c17:String!,$c18:String!,$c19:String!,$c20:String!,$c21:String!,$c22:String!,$c23:String!,$c24:String!){
 c0:codeDiscountNodeByCode(code:$c0){id}
 c1:codeDiscountNodeByCode(code:$c1){id}
 c2:codeDiscountNodeByCode(code:$c2){id}
 c3:codeDiscountNodeByCode(code:$c3){id}
 c4:codeDiscountNodeByCode(code:$c4){id}
 c5:codeDiscountNodeByCode(code:$c5){id}
 c6:codeDiscountNodeByCode(code:$c6){id}
 c7:codeDiscountNodeByCode(code:$c7){id}
 c8:codeDiscountNodeByCode(code:$c8){id}
 c9:codeDiscountNodeByCode(code:$c9){id}
 c10:codeDiscountNodeByCode(code:$c10){id}
 c11:codeDiscountNodeByCode(code:$c11){id}
 c12:codeDiscountNodeByCode(code:$c12){id}
 c13:codeDiscountNodeByCode(code:$c13){id}
 c14:codeDiscountNodeByCode(code:$c14){id}
 c15:codeDiscountNodeByCode(code:$c15){id}
 c16:codeDiscountNodeByCode(code:$c16){id}
 c17:codeDiscountNodeByCode(code:$c17){id}
 c18:codeDiscountNodeByCode(code:$c18){id}
 c19:codeDiscountNodeByCode(code:$c19){id}
 c20:codeDiscountNodeByCode(code:$c20){id}
 c21:codeDiscountNodeByCode(code:$c21){id}
 c22:codeDiscountNodeByCode(code:$c22){id}
 c23:codeDiscountNodeByCode(code:$c23){id}
 c24:codeDiscountNodeByCode(code:$c24){id}
}`;
const MAX_DISCOUNTS=50000;
const MAX_EXACT_COUPONS=25;
const SOURCE_TAG=/^scwoo-[a-f0-9]{48}$/;
const CODE_ID=/^gid:\/\/shopify\/DiscountCodeNode\/\d+$/;
const NODE_ID=/^gid:\/\/shopify\/Discount(?:Code|Automatic)Node\/\d+$/;
const EXPIRY_PREFIX='storeclone-original-expiry-';
const TIME_ZONE=/(?:Z|[+-]\d\d:\d\d)$/;
const START=Date.parse('2099-01-01T00:00:00.000Z');
const EMPTY_FIELDS={
 amount_match:'',scope_match:'',buyer_match:'',minimum_match:'',combinations_match:'',
 usage_limit_match:'',per_buyer_limit_match:'',recorded_usage_match:'',schedule_match:'',original_expiry_match:'',native_expiry_match:''
};
const incomplete=()=>Error('The discount census could not be verified.');
const checkStop=stop=>{if(stop())throw Error('The discount audit was stopped.');};
const codeKey=code=>text(code).toLowerCase();
const verdict=ok=>ok?'matched':'review';

function exactCouponIds(ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>MAX_EXACT_COUPONS||
   ![...ids].every(positiveId)||new Set(ids).size!==ids.length){
  throw Error(`Enter up to ${MAX_EXACT_COUPONS} different WooCommerce coupon IDs.`);
 }
 return [...ids].sort((a,b)=>a-b);
}

export function parseCouponAuditIds(value){
 const input=text(value);
 const ids=input.length<=500&&/^[1-9]\d*(?:(?:\s*,\s*|\s+)[1-9]\d*)*$/.test(input)?input.split(/[\s,]+/).map(Number):[];
 return exactCouponIds(ids);
}

export function parseShopifyDiscountAuditId(value){
 const id=/^(?:gid:\/\/shopify\/DiscountCodeNode\/)?([1-9]\d{0,19})$/.exec(text(value))?.[1];
 if(!id)throw Error('Enter one Shopify discount ID.');
 return 'gid://shopify/DiscountCodeNode/'+id;
}

async function verifiedShop(query){
 const {shop,currentAppInstallation}=await query(SHOP);
 if(!/^gid:\/\/shopify\/Shop\/\d+$/.test(shop?.id||'')||!shop.myshopifyDomain||
   !/^[A-Z]{3}$/.test(shop.currencyCode)||!currentAppInstallation?.accessScopes?.some(({handle})=>
    handle==='read_discounts'||handle==='write_discounts'))throw incomplete();
 return shop;
}

async function readSource(read,stop,onProgress){
 return wooPages(async(path,variables)=>{
  const page=await read(path,variables);
  const total=Number(page.total),remaining=total-(variables.page-1)*variables.per_page;
  if(!/^\d+$/.test(page.total)||!/^\d+$/.test(page.pages)||
    !Array.isArray(page.body)||page.body.length!==Math.min(variables.per_page,remaining))throw incomplete();
  return page;
 },'coupons',{cap:MAX_DISCOUNTS,params:{_fields:SOURCE_FIELDS},stop,
  onPage:(done,total)=>onProgress({phase:'source',done,total})});
}

function fullCouponFetch(fetcher){
 return async(url,options)=>{
  const response=await fetcher(url,options);
  return response.ok&&(response.status!==200||response.headers?.get('content-range')!=null)?{ok:false,status:400}:response;
 };
}

async function readExactSource(read,ids,stop){
 checkStop(stop);
 const {body,total,pages}=await read('coupons',{
  include:ids.join(','),page:1,per_page:ids.length,orderby:'id',order:'asc',_fields:SOURCE_FIELDS,
 });
 checkStop(stop);
 const expected=new Set(ids);
 if(total!==String(ids.length)||pages!=='1'||!Array.isArray(body)||body.length!==ids.length||
   !body.every(row=>expected.delete(row?.id))){
  throw Error('WooCommerce coupon selection could not be verified. Check the IDs and try again.');
 }
 return body.sort((a,b)=>a.id-b.id);
}

async function readSourceForDiscount(read,native,id,stop){
 checkStop(stop);
 const discount=native.rows.get(id),code=codeKey(discount?.codes?.nodes[0]?.code);
 if(discount?.__typename!=='DiscountCodeBasic'||discount.codes.nodes.length!==1||
   discount.codes.pageInfo.hasNextPage||!code||native.codes.get(code)!==id){
  throw Error('The Shopify discount must have a single, uniquely owned redeem code.');
 }
 const fail=()=>Error('The WooCommerce coupon for this Shopify discount could not be verified.');
 const {body,total,pages}=await read('coupons',{
  code,page:1,per_page:1,orderby:'id',order:'asc',_fields:SOURCE_FIELDS,
 }).catch(()=>{throw fail();});
 checkStop(stop);
 if(total!=='1'||pages!=='1'||!Array.isArray(body)||body.length!==1||
   !positiveId(body[0]?.id)||codeKey(body[0].code)!==code)throw fail();
 return body;
}

function recordKey(index,key,id){
 if(!index.has(key))index.set(key,id);
 else if(index.get(key)!==id)index.set(key,null);
}

async function readNative(query,stop,onProgress){
 const rows=new Map(),tags=new Map(),codes=new Map(),cursors=new Set(),noncanonicalOwners=new Set();
 let after=null,moreCodes=false;
 do{
  checkStop(stop);
  const {discountNodes:page}=await query(NATIVE,{after});
  if(!Array.isArray(page?.nodes)||page.nodes.length>40||typeof page.pageInfo?.hasNextPage!=='boolean')throw incomplete();
  for(const {id,discount} of page.nodes){
   if(!NODE_ID.test(id)||rows.has(id)||!discount?.__typename||rows.size>=MAX_DISCOUNTS)throw incomplete();
   rows.set(id,discount);
   if(!CODE_ID.test(id))continue;
   const connection=discount.codes;
   if(!Array.isArray(discount.tags)||!Array.isArray(connection?.nodes)||connection.nodes.length>2||
     typeof connection.pageInfo?.hasNextPage!=='boolean')throw incomplete();
   moreCodes||=connection.pageInfo.hasNextPage;
   for(const tag of couponOwnerTags(discount.tags)){
    const canonical=tag.toLowerCase();
    if(SOURCE_TAG.test(tag))recordKey(tags,tag,id);
    else if(SOURCE_TAG.test(canonical))noncanonicalOwners.add(canonical);
   }
   for(const {code} of connection.nodes){
    const key=codeKey(code);
    if(!key)throw incomplete();
    recordKey(codes,key,id);
   }
  }
  onProgress({phase:'shopify',done:rows.size});
  after=page.pageInfo.hasNextPage?page.pageInfo.endCursor:null;
  if(page.pageInfo.hasNextPage&&(!after||cursors.has(after)||!page.nodes.length))throw incomplete();
  if(after)cursors.add(after);
 }while(after);
 return {rows,tags,codes,moreCodes,noncanonicalOwners};
}

async function resolveRemainingCodes(source,native,query,stop){
 if(!native.moreCodes)return;
 const unknown=[...new Set(source.map(row=>codeKey(row.code)).filter(code=>code&&!native.codes.has(code)))];
 for(let offset=0;offset<unknown.length;offset+=CODE_BATCH){
  checkStop(stop);
  const batch=unknown.slice(offset,offset+CODE_BATCH);
  const variables=Object.fromEntries(Array.from({length:CODE_BATCH},(_,i)=>['c'+i,batch[i]??batch.at(-1)]));
  // Keep code values out of errors returned for a failed lookup.
  const data=await query(NATIVE_CODES,variables)
   .catch(()=>{throw incomplete();});
  for(const [i,code] of batch.entries()){
   const node=data?.['c'+i];
   if(node===null)continue;
   if(!CODE_ID.test(node?.id)||!native.rows.has(node.id))throw incomplete();
   native.codes.set(code,node.id);
  }
 }
}

function sourceExpiry(raw){
 if(raw===undefined)return undefined;
 if(raw===null||raw==='')return null;
 if(typeof raw!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)?$/.test(raw))return NaN;
 const time=Date.parse(TIME_ZONE.test(raw)?raw:raw+'Z');
 const calendar=new Date(raw.slice(0,19)+'Z');
 return Number.isFinite(time)&&Number.isFinite(calendar.getTime())&&calendar.toISOString().slice(0,19)===raw.slice(0,19)?time:NaN;
}

function nativeTimestamp(raw){
 if(raw==null)return raw;
 if(typeof raw!=='string'||!TIME_ZONE.test(raw))return NaN;
 return sourceExpiry(raw);
}

function expiryState(time){
 if(time===undefined)return 'unverified';
 if(time===null)return 'none';
 return Number.isFinite(time)?'set':'malformed';
}
const utcTimestamp=time=>Number.isFinite(time)?new Date(time).toISOString():'';

function scheduleEvidence(expiry,id,discount){
 const schedule=discount?.__typename==='DiscountCodeBasic'?discount:null;
 const endsAt=nativeTimestamp(schedule?.endsAt);
 return {
  source_expiry_state:expiryState(expiry),
  source_original_expiry_utc:utcTimestamp(expiry),
  shopify_discount_gid:id,
  shopify_starts_at_utc:utcTimestamp(nativeTimestamp(schedule?.startsAt)),
  shopify_ends_at_state:expiryState(endsAt),
  shopify_ends_at_utc:utcTimestamp(endsAt)
 };
}

function expectedScope(row,mapping,origin){
 if(row.exclude_sale_items===true||list(row.excluded_product_ids).length||list(row.excluded_product_categories).length||
   Number(row.limit_usage_to_x_items)>0)return {status:'unsupported'};
 if(!Array.isArray(row.product_ids)||!Array.isArray(row.product_categories)||
   !Array.isArray(row.excluded_product_ids)||!Array.isArray(row.excluded_product_categories)||
   typeof row.exclude_sale_items!=='boolean')return {status:'unverified'};
 const products=row.product_ids,collections=row.product_categories;
 if(!products.length&&!collections.length)return {status:'mapped',items:{all:true}};
 if(products.length&&collections.length)return {status:'unsupported'};
 const ids=products.length?products:collections;
 if(ids.length>250)return {status:'unsupported'};
 if(ids.some(id=>!positiveId(id))||new Set(ids).size!==ids.length)return {status:'unverified'};
 const mapped=ids.map(id=>products.length?mapping?.productMappings.get(wooProductKey(origin,id))?.id:
  mapping?.collectionMappings.get(JSON.stringify([origin,'woo:category:'+id]))?.id);
 const idPattern=products.length?/^gid:\/\/shopify\/Product\/[1-9]\d*$/:/^gid:\/\/shopify\/Collection\/[1-9]\d*$/;
 if(mapped.some(id=>typeof id!=='string'||!idPattern.test(id))||new Set(mapped).size!==mapped.length)return {status:'unmapped'};
 return {status:'mapped',items:products.length?{products:{productsToAdd:mapped}}:{collections:{add:mapped}}};
}

function sourceSupport(row,currency,sourceCurrency){
 try{
  normalizeCoupon(row,currency,sourceCurrency,{productIds:list(row.product_ids),collectionIds:list(row.product_categories)});
  return 'supported';
 }catch{return 'unsupported';}
}

function amountMatch(source,actual,currency,sourceCurrency){
 try{
  const amount=cents(source.amount);
  if(!amount||!['percent','fixed_cart','fixed_product'].includes(source.discount_type))return 'unsupported';
  if(source.discount_type==='percent')return amount<=10000?verdict(valueEqual(actual,{percentage:amount/10000},currency)):'unsupported';
  if(sourceCurrency!==currency)return 'unsupported';
  return verdict(valueEqual(actual,{discountAmount:{amount:source.amount,appliesOnEachItem:source.discount_type==='fixed_product'}},currency));
 }catch{return 'unverified';}
}

function minimumMatch(source,actual,currency,sourceCurrency){
 try{
  const amount=cents(source.minimum_amount);
  if(!amount)return verdict(actual===null);
  if(sourceCurrency!==currency)return 'unsupported';
  const money=actual?.greaterThanOrEqualToSubtotal;
  // The Woo checkout threshold can include tax, even when the stored amount agrees.
  return actual?.__typename==='DiscountMinimumSubtotal'&&money?.currencyCode===currency&&cents(money.amount)===amount?'unverified':'review';
 }catch{return 'unverified';}
}

function identityFor(key,tag,native,uniqueCode){
 const tagged=native.tags.get(tag),coded=native.codes.get(key);
 if(tagged===null||coded===null||!uniqueCode||native.noncanonicalOwners.has(tag))return {identity:'conflict',id:null};
 if(tagged){
  const discount=native.rows.get(tagged);
  const ownerTags=couponOwnerTags(discount.tags);
  if(tagged!==coded||ownerTags.length!==1||discount.codes.pageInfo.hasNextPage||discount.codes.nodes.length!==1)
   return {identity:'conflict',id:null};
  return {identity:'matched',id:tagged};
 }
 if(coded){
  const discount=native.rows.get(coded);
  return couponOwnerTags(discount.tags).length?{identity:'conflict',id:null}:{identity:'legacy',id:coded};
 }
 return {identity:key?'unmapped':'unverified',id:null};
}

function destinationOwnershipRows(native,sourceOwners,codeCounts,sourceCodeIds,linked){
 const rows=[];
 for(const [id,discount] of native.rows){
  if(!CODE_ID.test(id)||linked.has(id))continue;
  const owners=couponOwnerTags(discount.tags);
  if(!owners.length)continue;
  const [tag]=owners,sourceCode=sourceOwners.get(tag);
  const manyCodes=discount.codes.nodes.length>1||discount.codes.pageInfo.hasNextPage;
  let reason;
  if(owners.length!==1)reason='owner_marker_ambiguous';
  else if(!SOURCE_TAG.test(tag))reason='owner_marker_noncanonical';
  else if(native.tags.get(tag)===null||native.noncanonicalOwners.has(tag)||sourceCode===null)reason='owner_marker_ambiguous';
  else if(!sourceOwners.has(tag)){
   const ambiguous=manyCodes||discount.codes.nodes.some(({code})=>{
    const key=codeKey(code);
    return codeCounts.has(key)&&(codeCounts.get(key)>1||native.codes.get(key)===null);
   });
   reason=ambiguous?'code_ambiguous':sourceCodeIds.has(id)?'owner_marker_mismatch':'source_absent';
  }else if(!sourceCode)reason='source_code_unverified';
  else if(codeCounts.get(sourceCode)>1||native.codes.get(sourceCode)===null||manyCodes)reason='code_ambiguous';
  else reason='code_mismatch';
  rows.push({shopify_discount_gid:id,reason});
 }
 return rows;
}

function csvFiles(rows,name){
 const files=[];
 for(let offset=0;offset<rows.length;offset+=2000){
  const page=rows.slice(offset,offset+2000),csv=exportCsv(page);
  files.push({name:name+'-'+(files.length+1)+'.csv',rows:page.length,bytes:utf8(csv).length,csv});
 }
 return files;
}

async function compare(row,id,d,scope,currency,sourceCurrency,query,expiry){
 if(d?.__typename!=='DiscountCodeBasic')return {...EMPTY_FIELDS};
 const {items,status}=scope;
 const expiryTags=d.tags.filter(tag=>tag.startsWith(EXPIRY_PREFIX));
 const expiryTag=Number.isFinite(expiry)?EXPIRY_PREFIX+new Date(expiry).toISOString().slice(0,10):null;
 const expiryUnknown=expiry!==null&&!Number.isFinite(expiry);
 const expiryMatch=expiryUnknown?'unverified':verdict(expiryTag?expiryTags.length===1&&expiryTags[0]===expiryTag:!expiryTags.length);
 const nativeExpiry=expiryUnknown?'unverified':expiry===null?verdict(d.endsAt===null):
  d.endsAt===null&&expiryMatch==='matched'?'metadata_only':verdict(Date.parse(d.endsAt)===expiry);
 const limit=Number.isSafeInteger(row.usage_limit)&&row.usage_limit>0?row.usage_limit:null;
 const perBuyer=Number(row.usage_limit_per_user??0);
 return {
  amount_match:amountMatch(row,d.customerGets?.value,currency,sourceCurrency),
  scope_match:items?verdict(items.all?d.customerGets?.items?.__typename==='AllDiscountItems':await sameScopedItems(id,items,query)):status,
  buyer_match:Array.isArray(row.email_restrictions)?row.email_restrictions.length?'unsupported':verdict(d.context?.__typename==='DiscountBuyerSelectionAll'):'unverified',
  minimum_match:minimumMatch(row,d.minimumRequirement,currency,sourceCurrency),
  combinations_match:row.individual_use===true?verdict(d.combinesWith?.orderDiscounts===false&&d.combinesWith?.productDiscounts===false&&d.combinesWith?.shippingDiscounts===false):'unsupported',
  usage_limit_match:row.usage_limit==null||Number.isSafeInteger(row.usage_limit)?verdict(d.usageLimit===limit):'unverified',
  per_buyer_limit_match:perBuyer===0||perBuyer===1?verdict(d.appliesOncePerCustomer===(perBuyer===1)):'unsupported',
  recorded_usage_match:Number.isSafeInteger(row.usage_count)&&row.usage_count>=0?verdict(d.asyncUsageCount===row.usage_count):'unverified',
  schedule_match:verdict(d.status==='SCHEDULED'&&Date.parse(d.startsAt)===START&&d.endsAt===null),
  original_expiry_match:expiryMatch,native_expiry_match:nativeExpiry
 };
}

export async function prepareDiscountAuditCsv(conn,{couponIds,shopifyDiscountId,query=adminQuery,fetcher=fetch,stop=()=>false,onProgress=()=>{}}={}){
 checkStop(stop);
 let selected=couponIds===undefined?undefined:exactCouponIds(couponIds);
 const shopifyId=shopifyDiscountId===undefined?undefined:parseShopifyDiscountAuditId(shopifyDiscountId);
 if(selected&&shopifyId)throw Error('Choose one discount audit scope.');
 const shop=await verifiedShop(query),read=wooRead(conn,selected||shopifyId?fullCouponFetch(fetcher):fetcher);
 let native=shopifyId?await readNative(query,stop,onProgress):undefined;
 const source=shopifyId?await readSourceForDiscount(read,native,shopifyId,stop):
  selected?await readExactSource(read,selected,stop):await readSource(read,stop,onProgress);
 if(shopifyId)selected=[source[0].id];
 if(selected)onProgress({phase:'source',done:source.length,total:selected.length});
 const sourceCurrency=(await read('settings/general/woocommerce_currency')).body?.value;
 if(!/^[A-Z]{3}$/.test(sourceCurrency||''))throw incomplete();
 native??=await readNative(query,stop,onProgress);
 await resolveRemainingCodes(source,native,query,stop);
 const mapping=source.some(row=>list(row.product_ids).length||list(row.product_categories).length)?await readDiscountCatalog(query):null;
 if(mapping&&mapping.domain!==shop.myshopifyDomain)throw incomplete();
 const codeCounts=new Map();
 for(const row of source){
  const code=codeKey(row.code);
  if(code)codeCounts.set(code,(codeCounts.get(code)||0)+1);
 }
 const counts={source:source.length,destination:native.rows.size,matched:0,missing:0,review:0,legacy:0,conflict:0,unsupported:0,missingScheduledCandidates:0};
 const rows=[],sourceOwners=new Map(),sourceCodeIds=new Set(),linked=new Set();
 for(const row of source){
  checkStop(stop);
  const hash=await fingerprint([conn.url,'coupons',row.id]),tag='scwoo-'+hash.slice(0,48);
  const code=codeKey(row.code),uniqueCode=(codeCounts.get(code)||0)<=1,coded=native.codes.get(code);
  sourceOwners.set(tag,sourceOwners.has(tag)?null:code);
  if(uniqueCode&&coded)sourceCodeIds.add(coded);
  const {identity,id}=identityFor(code,tag,native,uniqueCode);
  if(shopifyId&&(identity!=='matched'||id!==shopifyId)){
   throw Error('The Shopify discount and WooCommerce coupon do not have a verified source link.');
  }
  if(identity==='matched')linked.add(id);
  const support=sourceSupport(row,shop.currencyCode,sourceCurrency);
  const scope=expectedScope(row,mapping,conn.url);
  const expiry=sourceExpiry(row.date_expires_gmt),discount=native.rows.get(id);
  const fields=await compare(row,id,discount,scope,shop.currencyCode,sourceCurrency,query,expiry);
  const match=identity==='unmapped'?'missing':identity==='matched'&&support==='supported'&&
   Object.values(fields).every(status=>status==='matched'||status==='metadata_only')?'matched':'review';
  counts[match]++;
  if(match==='missing'&&support==='supported'&&scope.status==='mapped')counts.missingScheduledCandidates++;
  if(identity==='legacy'||identity==='conflict')counts[identity]++;
  if(support==='unsupported')counts.unsupported++;
  const ownerHash=await fingerprint([shop.myshopifyDomain,hash]);
  const owned=identity==='matched'&&typeof id==='string';
  rows.push({source_coupon_hash:ownerHash,match,identity_match:identity,source_support:support,source_scope_mapping:scope.status,
   ...fields,...scheduleEvidence(expiry,owned?id:'',owned?discount:null),source_coupon_id:row.id});
  onProgress({phase:'compare',done:rows.length,total:source.length});
 }
 checkStop(stop);
 if(selected){
  const confirmed=await readExactSource(read,selected,stop);
  if(!sameJson(source,confirmed)||(await read('settings/general/woocommerce_currency')).body?.value!==sourceCurrency){
   throw Error('WooCommerce coupon selection changed during the audit. Run it again.');
  }
 }
 const current=await verifiedShop(query);
 if(current.id!==shop.id||current.myshopifyDomain!==shop.myshopifyDomain||current.currencyCode!==shop.currencyCode)throw incomplete();
 checkStop(stop);
 if(selected)return {shop,counts,files:csvFiles(rows,'storeclone-discount-audit-exact')};
 const ownership=destinationOwnershipRows(native,sourceOwners,codeCounts,sourceCodeIds,linked);
 return {shop,counts,files:csvFiles(rows,'storeclone-discount-audit'),
  destinationOwnership:{unmatched:ownership.length,files:csvFiles(ownership,'storeclone-discount-ownership')}};
}
