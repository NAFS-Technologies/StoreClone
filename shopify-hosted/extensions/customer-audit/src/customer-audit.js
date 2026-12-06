import {adminQuery} from '../../app-home/src/admin.js';
import {customerAudit,pageCheck,sourcePage,sourcePageFingerprint,verifyAccess} from '../../app-home/src/additional.js';
import {checkStop,customerCohort,customerIndex,emailKey,IDENTITIES,incomplete,MAX_BYTES,phoneKey,tagKey} from '../../app-home/src/customer-bulk.js';
import {customerSourceTags,normalizeCustomer,unmappedCustomerAuditFields} from '../../app-home/src/history-normalize.js';
import {addressKey,customerAddressIndex,customerDistrictAudit,emptyDistrictChecks,reviewDistrictChecks} from '../../app-home/src/customer-districts.js';
import {translate} from '../../app-home/src/i18n.js';
import {auditFieldsMatch,customerFieldChecks} from '../../app-home/src/mapped-updates.js';
import {fingerprint,sameJson,utf8} from '../../app-home/src/values.js';
import {prepareShopifyOwnershipCsv,shopifyOwnershipIdentity,verifyShopifyOwnershipSnapshot} from './shopify-ownership-audit.js';

const AUDIT_IDENTITIES='query WooBulkCustomerIdentities($q:String){customers(first:250,sortKey:ID,query:$q){nodes{id updatedAt tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{phone countryCodeV2}} pageInfo{hasNextPage}}}';
const PROFILES='query WooCustomerAuditProfiles($ids:[ID!]!,$ownership:Boolean=false){nodes(ids:$ids){... on Customer{id updatedAt firstName lastName tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{id} addressesV2(first:5){nodes{id firstName lastName company address1 address2 city provinceCode province countryCodeV2 zip phone} pageInfo{hasNextPage}} wooDistricts:metafield(namespace:"$app",key:"woo_address_districts"){jsonValue} defaultAddress @include(if:$ownership){phone countryCodeV2}}}}';
const EMPTY_BACKFILL={billing_district_address_match:'',shipping_district_address_match:'',district_metadata_backfill:''};
const EMPTY_FIELDS={...customerFieldChecks(),...emptyDistrictChecks};
const ROLES=['billing','shipping'];
const ADDRESS_FIELDS={first_name:'firstName',last_name:'lastName',company:'company',line_1:'address1',line_2:'address2',city:'city',province:'provinceCode',country:'countryCode',postcode:'zip',phone:'phone'};
const ADDRESS_COLUMNS=ROLES.flatMap(role=>[`${role}_default_address`,...Object.keys(ADDRESS_FIELDS).map(key=>`${role}_address_${key}_match`)]);
const HEADER=['source_customer_hash','match','source_link_match',...Object.keys(EMPTY_FIELDS),...Object.keys(EMPTY_BACKFILL),...ADDRESS_COLUMNS].join(',')+'\r\n';

function uniqueMailingAddress(profile,id){
  return typeof id==='string'&&id.startsWith('gid://shopify/MailingAddress/')&&profile.addressesV2.nodes.filter(address=>address.id===id).length===1;
}

export function districtAddressEvidence(profile,entry,role,index){
  const source=entry.payload.roles[role==='billing'?0:1];
  if(!source||!index||entry.unmapped[`${role}_address_match`])return {status:'review'};
  const {provinceCode,...native}=source;
  const key=addressKey(native),id=index.get(key);
  if(!index.has(key))return {status:'missing'};
  if(uniqueMailingAddress(profile,id))return {status:'matched',id};
  return {status:'review'};
}

function customerAddressAudit(row,profile,detailedPage){
  const fields={},index=customerAddressIndex(profile),defaultId=profile.defaultAddress?.id;
  for(const [i,role] of ROLES.entries()){
    const address=row.payload.roles[i];
    if(!address)continue;
    const defaultKey=`${role}_default_address`;
    fields[defaultKey]='review';
    if(!index||row.unmapped[`${role}_address_match`])continue;
    const projected=row.checks[`${role}_district_metadata_match`]==='matched'||
      detailedPage&&row.backfill[`${role}_district_address_match`]==='matched';
    const id=projected?districtAddressEvidence(profile,row,role,index).id:index.get(addressKey(address));
    if(!uniqueMailingAddress(profile,id))continue;
    if(profile.defaultAddress===null)fields[defaultKey]='missing';
    else if(id===defaultId)fields[defaultKey]='matched';
    else if(uniqueMailingAddress(profile,defaultId))fields[defaultKey]='different';
    for(const [key,property] of Object.entries(ADDRESS_FIELDS)){
      if(address[property])fields[`${role}_address_${key}_match`]=projected&&key==='province'?'review':'matched';
    }
  }
  return fields;
}

function districtBackfillEvidence(entry,profile,checks){
  const missing=ROLES.filter(role=>{
    const metadata=checks[`${role}_district_metadata_match`];
    return metadata==='missing'||metadata==='review'&&profile.wooDistricts===null&&entry.unmapped[`${role}_address_match`];
  });
  if(!missing.length)return EMPTY_BACKFILL;
  const fields={...EMPTY_BACKFILL};
  const index=customerAddressIndex(profile);
  const results=missing.map(role=>{
    const {status}=districtAddressEvidence(profile,entry,role,index);
    fields[`${role}_district_address_match`]=status;
    return status;
  });
  if(profile.wooDistricts===undefined)fields.district_metadata_backfill='metadata_unverified';
  else if(profile.wooDistricts!==null)fields.district_metadata_backfill='metadata_present';
  else if(results.includes('review'))fields.district_metadata_backfill='address_review';
  else if(results.includes('missing'))fields.district_metadata_backfill='address_missing';
  else fields.district_metadata_backfill='eligible';
  return fields;
}

function checkPageNumber(page){
  if(!Number.isSafeInteger(page)||page<1||page>10000)throw Error(translate('zg'));
}

export async function readCustomerAuditPage(conn,{page=1,demo=false,query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false}={}){
  checkPageNumber(page);
  checkStop(stop);
  const shop=await verifyAccess(query,'customers_audit');
  const response=await sourcePage(conn,'customers',page,fetcher);
  const counts=pageCheck(response,page);
  const rows=demo?response.body.slice(0,5):response.body,records=[];
  for(const row of rows){
    checkStop(stop);
    const hash=await fingerprint([conn.url,'customers',row.id]);
    records.push(await customerAudit(row,hash,'scwoo-'+hash.slice(0,48),query));
    progress(records.length,rows.length);
  }
  checkStop(stop);
  const current=await verifyAccess(query,'customers_audit');
  if(current.myshopifyDomain!==shop.myshopifyDomain)throw Error(translate('z6h'));
  checkStop(stop);
  return {shop,page,...counts,records};
}

export async function readCustomerAuditProfiles(query,ids,ownership=false){
  const {nodes}=await query(PROFILES,ownership?{ids,ownership}:{ids});
  if(!Array.isArray(nodes)||nodes.length!==ids.length||nodes.some((profile,i)=>profile!==null&&profile?.id!==ids[i]))throw incomplete();
  return nodes;
}

async function readProfiles(rows,revisions,query,stop,progress,includeBackfillData,detailedPage,ownership){
  const pending=rows.filter(row=>row.target&&row.payload);
  for(let offset=0;offset<pending.length;offset+=25){
    checkStop(stop);
    const batch=pending.slice(offset,offset+25),ids=batch.map(row=>row.target.id);
    const nodes=await readCustomerAuditProfiles(query,ids,!!ownership);
    for(const [i,row] of batch.entries()){
      const c=nodes[i];
      const revision=revisions.get(row.target.id);
      if(!revision||revision!==c?.updatedAt||!Array.isArray(c.tags)){
        if(detailedPage||ownership)throw incomplete();
        continue;
      }
      const sourceTags=customerSourceTags(c.tags);
      if(detailedPage&&(sourceTags.length!==row.target.tags.length||sourceTags.some(tag=>!row.target.tags.includes(tag))))throw incomplete();
      if(ownership&&!sameJson(ownership.get(c.id),shopifyOwnershipIdentity(c)))throw incomplete();
      const tags=sourceTags.map(tagKey);
      if(tags.length&&tags.every(tag=>tag===row.stableTag))row.proof='matched';
      else if(!tags.length&&row.email&&emailKey(c.defaultEmailAddress?.emailAddress)===row.email)row.proof='missing';
      else if(detailedPage)throw incomplete();
      if(row.proof){
        row.checks={...customerFieldChecks(row.payload,c,...row.payload.roles),...row.unmapped};
        Object.assign(row.checks,await customerDistrictAudit(row.payload,c,row.checks,row.proof==='matched',row.unmapped));
        row.backfill=districtBackfillEvidence(row,c,row.checks);
        if(includeBackfillData&&row.backfill.district_metadata_backfill==='eligible')row.profile=c;
        if(detailedPage&&row.backfill.district_metadata_backfill==='eligible'){
          row.backfill.district_metadata_backfill=row.proof==='matched'?'binding_verified':'';
        }
        if(!includeBackfillData&&row.proof==='matched'&&row.payload.addresses.length)row.addressAudit=customerAddressAudit(row,c,detailedPage);
        if(c.addressesV2?.pageInfo?.hasNextPage!==false)row.checks.addresses_match='review';
      }
    }
    progress(rows.length-pending.length+offset+batch.length,rows.length);
  }
  if(!pending.length)progress(rows.length,rows.length);
}

export async function sourceCustomerAuditIdentity(origin,row){
  const hash=await fingerprint([origin,'customers',row.id]),tag='scwoo-'+hash.slice(0,48);
  const email=emailKey(row.email),stableTag=tagKey(tag);
  const ids=[...new Set([email,stableTag,emailKey(row.billing?.email),phoneKey(row.billing?.phone,row.billing?.country),phoneKey(row.shipping?.phone,row.shipping?.country)].filter(Boolean))];
  let payload;
  try{payload=normalizeCustomer(row,tag)}catch{/* Invalid contact data remains on hold. */}
  return {sourceId:row.id,ids,email,stableTag,hash,payload,unmapped:payload?unmappedCustomerAuditFields(row,payload):{}};
}

export function customerAuditOwner(row,keys){
  const matches=new Set(row.ids.filter(id=>keys.has(id)).map(id=>keys.get(id)));
  if(!matches.size)return undefined;
  const [match]=matches;
  return matches.size===1&&match&&match.tags.every(tag=>tagKey(tag)===row.stableTag)&&(keys.has(row.email)||keys.has(row.stableTag))?match:null;
}

async function readDetailedSourcePage(conn,page,fetcher){
  const response=await sourcePage(conn,'customers',page,(url,options)=>fetcher(url,{...options,cache:'no-store'}));
  const {total,pages}=pageCheck(response,page);
  return {page,pages,sourcePopulation:total,rows:response.body,fingerprint:await sourcePageFingerprint('customers',response.body)};
}

export function readCustomerAuditCohort(conn,options={}){
  return readAudit(conn,options);
}

async function readAuditCustomerIndex(query,stop,includeOwnership){
  const revisions=new Map(),ownership=includeOwnership?new Map():null;
  const {count,keys}=await customerIndex(async(document,variables)=>{
    if(document!==IDENTITIES)return query(document,variables);
    const response=await query(AUDIT_IDENTITIES,variables);
    for(const row of response.customers?.nodes||[]){
      revisions.set(row.id,row.updatedAt);
      if(ownership)ownership.set(row.id,shopifyOwnershipIdentity(row));
    }
    return response;
  },stop,includeOwnership);
  return {count,keys,revisions,ownership};
}

async function readAudit(conn,{query=adminQuery,fetcher=fetch,progress=()=>{},sourceProgress=()=>{},stop=()=>false,includeBackfillData=false,includeShopifyOwnership=false},page){
  if(page!==undefined)checkPageNumber(page);
  checkStop(stop);
  const shop=await verifyAccess(query,'customers_audit');
  const reverse=includeShopifyOwnership&&page===undefined;
  await customerIndex(query,stop,reverse);
  checkStop(stop);
  const first=page===undefined?null:await readDetailedSourcePage(conn,page,fetcher);
  const source=first?[{rows:first.rows,total:first.rows.length}]:customerCohort(conn,fetcher,stop);
  const candidates=[],frequency=new Map();
  for await(const {rows,total} of source){
    for(const row of rows){
      const entry=await sourceCustomerAuditIdentity(conn.url,row);
      for(const id of entry.ids)frequency.set(id,(frequency.get(id)||0)+1);
      candidates.push(entry);
    }
    sourceProgress(candidates.length,total);
  }
  const {count,keys,revisions,ownership}=await readAuditCustomerIndex(query,stop,reverse);
  for(const row of candidates){
    const target=row.ids.some(id=>frequency.get(id)>1)?null:customerAuditOwner(row,keys);
    row.target=first&&target?.tags.length>1?null:target;
  }
  await readProfiles(candidates,revisions,query,stop,progress,includeBackfillData,!!first,ownership);
  if(ownership){
    const latest=await readAuditCustomerIndex(query,stop,true);
    verifyShopifyOwnershipSnapshot(ownership,latest.ownership);
  }
  let scope;
  if(first){
    checkStop(stop);
    const current=await readDetailedSourcePage(conn,page,fetcher);
    if(current.sourcePopulation!==first.sourcePopulation||current.pages!==first.pages||current.fingerprint!==first.fingerprint)throw Error(translate('z4k'));
    scope={page,pages:first.pages,sourcePopulation:first.sourcePopulation,sourceDuplicateEvidence:'page_only'};
  }
  const latestShop=await verifyAccess(query,'customers_audit');
  if(latestShop.myshopifyDomain!==shop.myshopifyDomain)throw Error(translate('z6h'));
  checkStop(stop);
  return {shop,count,candidates,...(scope?{scope}:{}),...(ownership?{ownership}:{})};
}

export async function prepareCustomerAuditCsv(conn,{maxBytes=MAX_BYTES,stop=()=>false,page,...options}={}){
  const headerBytes=utf8(HEADER).length;
  if(!Number.isSafeInteger(maxBytes)||maxBytes<=headerBytes||maxBytes>MAX_BYTES)throw incomplete();
  const {shop,count,candidates,scope,ownership}=await readAudit(conn,{...options,stop,includeBackfillData:false},page);
  const shopifyOwnership=ownership?await prepareShopifyOwnershipCsv(shop,ownership,candidates,maxBytes,stop):null;
  const counts={source:candidates.length,destination:count,matched:0,missing:0,review:0};
  const districtBackfill={eligible:0,address_missing:0,address_review:0,metadata_present:0,metadata_unverified:0};
  if(scope)districtBackfill.binding_verified=0;
  const files=[];
  let lines=[],bytes=headerBytes;
  const flush=()=>{
    if(!lines.length)return;
    const prefix=scope?`storeclone-customer-audit-page-${scope.page}`:'storeclone-customer-audit';
    files.push({name:`${prefix}-${files.length+1}.csv`,rows:lines.length,bytes,csv:HEADER+lines.join('')});
    lines=[];bytes=headerBytes;
  };
  for(const row of candidates){
    checkStop(stop);
    const match=!shopifyOwnership?.unidentifiedProfiles&&row.target===undefined&&row.payload&&auditFieldsMatch(row.unmapped)?'missing':row.proof==='matched'&&auditFieldsMatch(row.checks)?'matched':'review';
    counts[match]++;
    const checks=row.checks||(match==='review'&&row.payload?{...EMPTY_FIELDS,...row.unmapped,...reviewDistrictChecks(...row.payload.roles)}:EMPTY_FIELDS);
    const backfill=row.backfill||EMPTY_BACKFILL;
    const status=backfill.district_metadata_backfill;
    if(status)districtBackfill[status]++;
    const addressStatuses=ADDRESS_COLUMNS.map(column=>row.addressAudit?.[column]);
    const line=[row.hash,match,row.proof,...Object.values(checks),...Object.values(backfill),...addressStatuses].map(value=>'"'+(value||'')+'"').join(',')+'\r\n';
    const size=utf8(line).length;
    if(headerBytes+size>maxBytes)throw incomplete();
    if(bytes+size>maxBytes)flush();
    lines.push(line);bytes+=size;
  }
  checkStop(stop);
  flush();
  return {shop,counts,districtBackfill,files,...(scope?{scope}:{}),...(shopifyOwnership?{shopifyOwnership}:{})};
}
