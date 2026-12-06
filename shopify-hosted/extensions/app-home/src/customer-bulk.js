import {adminQuery} from './admin.js';
import {pageCheck,sourcePage,verifyAccess} from './additional.js';
import {customerDistrictProjection} from './customer-districts.js';
import {normalizeCustomerForImport,normalizedPhone,customerSourceTags,unsupportedCustomerAddress} from './history-normalize.js';
import {customerSourceTag} from './run-ledger.js';
import {translate} from './i18n.js';
import {text,utf8} from './values.js';

export const MAX_CUSTOMERS=100000,MAX_BYTES=4*1024*1024;
const LATEST='query WooBulkCustomerLatest{customers(first:1,sortKey:ID,reverse:true){nodes{id}}}';
const COUNT='query WooBulkCustomerCount($q:String!){customersCount(limit:null,query:$q){count precision}}';
export const IDENTITIES='query WooBulkCustomerIdentities($q:String){customers(first:250,sortKey:ID,query:$q){nodes{id tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{phone countryCodeV2}} pageInfo{hasNextPage}}}';
const HEADER='First Name,Last Name,Email,Phone,Accepts Email Marketing,Accepts SMS Marketing,Default Address Company,Default Address Address1,Default Address Address2,Default Address City,Default Address Province Code,Default Address Country Code,Default Address Zip,Default Address Phone,Tags\r\n';
const key=(kind,value)=>value?kind+':'+value:null;
export const emailKey=value=>key('email',text(value).toLowerCase());
export const phoneKey=(value,country)=>key('phone',normalizedPhone(value,country));
export const tagKey=value=>'tag:'+value;
export const incomplete=()=>Error(translate('z7k'));
export const checkStop=stop=>{if(stop())throw Error(translate('y1t'))};
const customerId=value=>/^gid:\/\/shopify\/Customer\/([1-9]\d*)$/.exec(value||'')?.[1];
const after=(id,bound)=>id.length>bound.length||id.length===bound.length&&id>bound;
const ownershipAudit=typeof STORECLONE_CUSTOMER_OWNERSHIP_AUDIT==='undefined'||STORECLONE_CUSTOMER_OWNERSHIP_AUDIT;

export async function customerIndex(query,stop,allowUnkeyed=false){
  const latest=(await query(LATEST)).customers?.nodes;
  if(!Array.isArray(latest)||latest.length>1)throw incomplete();
  const upper=latest.length?customerId(latest[0]?.id):'0';
  if(!upper)throw incomplete();
  const scope=`id:<=${upper}`;
  const {customersCount}=await query(COUNT,{q:scope});
  const count=customersCount?.count;
  if(customersCount?.precision!=='EXACT'||!Number.isSafeInteger(count)||count<0||count>MAX_CUSTOMERS)throw incomplete();
  const keys=new Map();
  let seen=0,last='0',more;
  do{
    checkStop(stop);
    const {customers}=await query(IDENTITIES,{q:seen?`${scope} id:>${last}`:scope});
    if(!Array.isArray(customers?.nodes)||customers.nodes.length>250||typeof customers.pageInfo?.hasNextPage!=='boolean')throw incomplete();
    more=customers.pageInfo.hasNextPage;
    if(more&&!customers.nodes.length)throw incomplete();
    for(const row of customers.nodes){
      const id=customerId(row?.id);
      if(!id||!after(id,last)||after(id,upper)||!Array.isArray(row.tags)||++seen>count)throw incomplete();
      last=id;
      const country=row.defaultAddress?.countryCodeV2;
      const match={id:row.id,tags:customerSourceTags(row.tags)};
      const identities=[emailKey(row.defaultEmailAddress?.emailAddress),phoneKey(row.defaultPhoneNumber?.phoneNumber,country),phoneKey(row.defaultAddress?.phone,country),
        ...match.tags.map(tagKey)].filter(Boolean);
      if(!identities.length&&!(ownershipAudit&&allowUnkeyed))throw incomplete();
      for(const identity of identities){
        if(!keys.has(identity))keys.set(identity,match);
        else if(keys.get(identity)?.id!==match.id)keys.set(identity,null);
      }
    }
  }while(more);
  if(seen!==count||last!==upper)throw incomplete();
  return {count,keys};
}

export async function* customerCohort(conn,fetcher,stop,fields){
  checkStop(stop);
  // WooCommerce sorts customers by numeric ID. Newer IDs go in the next scan.
  const newest=await sourcePage(conn,'customers',1,fetcher,{order:'desc',_fields:'id'},1);
  const {total}=pageCheck(newest,1,1),upper=newest.body[0]?.id??0;
  if(total>MAX_CUSTOMERS||upper<total)throw incomplete();
  const pages=Math.ceil(total/100);
  const projection=fields?{_fields:fields}:{};
  let seen=0,last=0;
  for(let page=1;page<=pages;page+=4){
    checkStop(stop);
    // Drain the current batch before exposing errors or allowing another scan.
    const batch=await Promise.allSettled(Array.from({length:Math.min(4,pages-page+1)},(_,i)=>sourcePage(conn,'customers',page+i,fetcher,projection)));
    for(const [i,result] of batch.entries()){
      checkStop(stop);
      if(result.status==='rejected')throw result.reason;
      const response=result.value;
      if(pageCheck(response,page+i).total<total)throw incomplete();
      const rows=[];
      for(const row of response.body){
        if(row.id<=last)throw incomplete();
        if(row.id>upper)break;
        if(++seen>total)throw incomplete();
        last=row.id;
        rows.push(row);
      }
      yield {rows,total};
    }
  }
  checkStop(stop);
  if(seen!==total||last!==upper)throw incomplete();
}

function customerCsvRow(input,address={}){
  const {firstName,lastName,email,phone,tags}=input;
  const {company,address1,address2,city,provinceCode,countryCode,zip,phone:addressPhone}=address;
  // Shopify copies the profile name to the default address, including blank names.
  if(address1&&(address.firstName!==firstName||address.lastName!==lastName))return {csvHold:'addressRecipient'};
  if([firstName,lastName].some(name=>/https?:\/\/|www\./i.test(name)))return {csvHold:'urlNames'};
  const fields=[firstName,lastName,email,phone,'no','no',company,address1,address2,city,provinceCode,countryCode,zip,addressPhone,tags.join(',')];
  // This is an import file. Preserve valid E.164 values and hold formula-like text without rewriting it.
  if(fields.some((v,i)=>/^[\s\uFEFF]*[=+\-@]/u.test(v||'')&&!([3,13].includes(i)&&/^\+[1-9]\d{6,14}$/.test(v))))return {csvHold:'formulaText'};
  return {line:fields.map(v=>'"'+(v||'').replace(/"/g,'""')+'"').join(',')+'\r\n'};
}

export async function prepareMissingCustomerCsv(conn,{query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false,maxBytes=MAX_BYTES}={}){
  const headerBytes=utf8(HEADER).length;
  if(!Number.isSafeInteger(maxBytes)||maxBytes<=headerBytes||maxBytes>MAX_BYTES)throw incomplete();
  checkStop(stop);
  const shop=await verifyAccess(query,'customers');
  await customerIndex(query,stop);
  const candidates=[];
  const frequency=new Map();
  for await(const {rows,total} of customerCohort(conn,fetcher,stop)){
    for(const row of rows){
      const tag=await customerSourceTag(conn.url,row.id);
      const email=emailKey(row.email),stableTag=tagKey(tag);
      const ids=[...new Set([email,stableTag,emailKey(row.billing?.email),phoneKey(row.billing?.phone,row.billing?.country),phoneKey(row.shipping?.phone,row.shipping?.country)].filter(Boolean))];
      for(const id of ids)frequency.set(id,(frequency.get(id)||0)+1);
      let payload;
      try{payload=normalizeCustomerForImport(row,tag)}catch{/* Invalid contact or address data remains on hold. */}
      const multiple=(payload?.addresses.length||0)>1;
      const nativeHold=!payload?'normalizationHold':payload.addresses.some(unsupportedCustomerAddress)?'districtHold':null;
      const districtMetadataEligible=nativeHold==='districtHold'&&!!(await customerDistrictProjection(payload).catch(()=>null))?.districts;
      const csv=!nativeHold&&!multiple&&customerCsvRow(payload.input,payload.addresses[0]);
      candidates.push({ids,email,stableTag,multiple,nativeHold,districtMetadataEligible,...csv});
    }
    progress(candidates.length,total);
  }
  // Refresh destination identities after the source scan, which may take several minutes.
  const destination=await customerIndex(query,stop);
  const latestShop=await verifyAccess(query,'customers');
  if(latestShop.myshopifyDomain!==shop.myshopifyDomain)throw Error(translate('z6h'));
  const counts={source:candidates.length,destination:destination.count,existing:0,conflicts:0,multipleAddresses:0,invalid:0,eligible:0};
  const eligibility={nativeEligible:0,normalizationHold:0,districtHold:0,districtMetadataEligible:0,csvOnly:{multipleAddresses:0,addressRecipient:0,urlNames:0,formulaText:0}};
  const files=[];
  let lines=[],size=headerBytes;
  const flush=()=>{
    if(!lines.length)return;
    files.push({name:`storeclone-customers-${files.length+1}.csv`,rows:lines.length,bytes:size,csv:HEADER+lines.join('')});
    lines=[];size=headerBytes;
  };
  for(const row of candidates){
    if(row.ids.some(id=>frequency.get(id)>1)){counts.conflicts++;continue}
    const matches=new Set(row.ids.filter(id=>destination.keys.has(id)).map(id=>destination.keys.get(id)));
    if(matches.size){
      const [match]=matches;
      if(matches.size===1&&match&&match.tags.every(tag=>tagKey(tag)===row.stableTag)&&(destination.keys.has(row.email)||destination.keys.has(row.stableTag)))counts.existing++;
      else counts.conflicts++;
      continue;
    }
    if(row.nativeHold){
      eligibility[row.nativeHold]++;
      if(row.districtMetadataEligible)eligibility.districtMetadataEligible++;
    }
    else{
      eligibility.nativeEligible++;
      if(row.multiple)eligibility.csvOnly.multipleAddresses++;
      else if(row.csvHold)eligibility.csvOnly[row.csvHold]++;
    }
    if(row.multiple){counts.multipleAddresses++;continue}
    if(!row.line){counts.invalid++;continue}
    const sizeOfLine=utf8(row.line).length;
    if(headerBytes+sizeOfLine>maxBytes)throw incomplete();
    if(size+sizeOfLine>maxBytes)flush();
    lines.push(row.line);size+=sizeOfLine;counts.eligible++;
  }
  checkStop(stop);
  flush();
  return {shop,counts,files,eligibility};
}
