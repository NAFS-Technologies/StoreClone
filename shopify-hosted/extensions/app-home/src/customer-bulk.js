import {adminQuery} from './admin.js';
import {sourcePage,verifyAccess} from './additional.js';
import {normalizeCustomer,normalizedPhone} from './history-normalize.js';
import {fingerprint} from './run-ledger.js';
import {translate} from './i18n.js';

const MAX_CUSTOMERS=100000,MAX_BYTES=4*1024*1024;
const COUNT='query WooBulkCustomerCount{customersCount(limit:null){count precision}}';
const IDENTITIES='query WooBulkCustomerIdentities($q:String){customers(first:250,sortKey:ID,query:$q){nodes{id tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber} defaultAddress{phone countryCodeV2}} pageInfo{hasNextPage}}}';
const HEADER='First Name,Last Name,Email,Phone,Accepts Email Marketing,Accepts SMS Marketing,Default Address Company,Default Address Address1,Default Address Address2,Default Address City,Default Address Province Code,Default Address Country Code,Default Address Zip,Default Address Phone,Tags\r\n';
const bytes=new TextEncoder();
const text=value=>typeof value==='string'?value.trim():'';
const key=(kind,value)=>value?kind+':'+value:null;
const emailKey=value=>key('email',text(value).toLowerCase());
const phoneKey=(value,country)=>key('phone',normalizedPhone(value,country));
const tagKey=value=>key('tag',text(value).toLowerCase());
const incomplete=()=>Error(translate('z7k'));
const checkStop=stop=>{if(stop())throw Error(translate('y1t'))};

async function customerIndex(query,stop){
  const {customersCount}=await query(COUNT);
  const count=customersCount?.count;
  if(customersCount?.precision!=='EXACT'||!Number.isSafeInteger(count)||count<0||count>MAX_CUSTOMERS)throw incomplete();
  const keys=new Map();
  let seen=0,last='',more;
  do{
    checkStop(stop);
    const {customers}=await query(IDENTITIES,{q:last?`id:>${last}`:null});
    if(!Array.isArray(customers?.nodes)||customers.nodes.length>250||typeof customers.pageInfo?.hasNextPage!=='boolean')throw incomplete();
    more=customers.pageInfo.hasNextPage;
    if(more&&!customers.nodes.length)throw incomplete();
    for(const row of customers.nodes){
      const id=/^gid:\/\/shopify\/Customer\/([1-9]\d*)$/.exec(row.id||'')?.[1];
      if(!id||id.length<last.length||id.length===last.length&&id<=last||!Array.isArray(row.tags)||++seen>count)throw incomplete();
      last=id;
      const country=row.defaultAddress?.countryCodeV2;
      const identities=[emailKey(row.defaultEmailAddress?.emailAddress),phoneKey(row.defaultPhoneNumber?.phoneNumber,country),phoneKey(row.defaultAddress?.phone,country),
        ...row.tags.filter(tag=>/^scwoo-[a-f0-9]{48}$/i.test(tag)).map(tagKey)].filter(Boolean);
      if(!identities.length)throw incomplete();
      for(const identity of identities){
        if(!keys.has(identity))keys.set(identity,row.id);
        else if(keys.get(identity)!==row.id)keys.set(identity,null);
      }
    }
  }while(more);
  if(seen!==count)throw incomplete();
  return {count,keys};
}

function csvLine(input,address={}){
  const {firstName,lastName,email,phone,tags}=input;
  const {company,address1,address2,city,provinceCode,countryCode,zip,phone:addressPhone}=address;
  // Shopify's native customer importer rejects profiles with either name missing.
  if(!firstName||!lastName||[firstName,lastName].some(name=>/https?:\/\/|www\./i.test(name)))return null;
  const fields=[firstName,lastName,email,phone,'no','no',company,address1,address2,city,provinceCode,countryCode,zip,addressPhone,tags.join(',')];
  // This is an import file. Preserve valid E.164 values and hold formula-like text without rewriting it.
  if(fields.some((v,i)=>/^[\s\uFEFF]*[=+\-@]/u.test(v||'')&&!([3,13].includes(i)&&/^\+[1-9]\d{6,14}$/.test(v))))return null;
  return fields.map(v=>'"'+String(v||'').replace(/"/g,'""')+'"').join(',')+'\r\n';
}

export async function prepareMissingCustomerCsv(conn,{query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false,maxBytes=MAX_BYTES}={}){
  const headerBytes=bytes.encode(HEADER).length;
  if(!Number.isSafeInteger(maxBytes)||maxBytes<=headerBytes||maxBytes>MAX_BYTES)throw incomplete();
  checkStop(stop);
  const shop=await verifyAccess(query,'customers');
  await customerIndex(query,stop);
  const candidates=[],counts={source:0,destination:0,existing:0,conflicts:0,multipleAddresses:0,invalid:0,eligible:0};
  const frequency=new Map();
  let last=0,sourceTotal=null,pages;
  for(let page=1;page<=Math.max(1,pages||0);page++){
    checkStop(stop);
    const response=await sourcePage(conn,'customers',page,fetcher);
    const total=Number(response.total),pageCount=Number(response.pages);
    if(response.total==null||response.pages==null||!Number.isSafeInteger(total)||total<0||total>MAX_CUSTOMERS||
      pageCount!==Math.ceil(total/100)||sourceTotal!==null&&total!==sourceTotal||!Array.isArray(response.body)||
      response.body.length!==Math.min(100,Math.max(0,total-(page-1)*100)))throw incomplete();
    sourceTotal=total;pages=pageCount;
    for(const row of response.body){
      if(!Number.isSafeInteger(row?.id)||row.id<=last)throw incomplete();
      last=row.id;
      const tag='scwoo-'+(await fingerprint([conn.url,'customers',row.id])).slice(0,48);
      const email=emailKey(row.email),stableTag=tagKey(tag);
      const ids=[...new Set([email,stableTag,emailKey(row.billing?.email),phoneKey(row.billing?.phone,row.billing?.country),phoneKey(row.shipping?.phone,row.shipping?.country)].filter(Boolean))];
      for(const id of ids)frequency.set(id,(frequency.get(id)||0)+1);
      let payload;
      try{payload=normalizeCustomer(row,tag)}catch{/* Invalid contact data remains on hold. */}
      const multiple=(payload?.addresses.length||0)>1;
      const line=payload&&!multiple&&csvLine(payload.input,payload.addresses[0]);
      candidates.push({ids,email,stableTag,multiple,line});
    }
    progress(candidates.length,total);
  }
  if(candidates.length!==sourceTotal)throw incomplete();
  counts.source=sourceTotal;
  // Refresh destination identities after the source scan, which may take several minutes.
  const destination=await customerIndex(query,stop);
  const latestShop=await verifyAccess(query,'customers');
  if(latestShop.myshopifyDomain!==shop.myshopifyDomain)throw Error(translate('z6h'));
  counts.destination=destination.count;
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
      if(matches.size===1&&!matches.has(null)&&(destination.keys.has(row.email)||destination.keys.has(row.stableTag)))counts.existing++;
      else counts.conflicts++;
      continue;
    }
    if(row.multiple){counts.multipleAddresses++;continue}
    if(!row.line){counts.invalid++;continue}
    const sizeOfLine=bytes.encode(row.line).length;
    if(headerBytes+sizeOfLine>maxBytes)throw incomplete();
    if(size+sizeOfLine>maxBytes)flush();
    lines.push(row.line);size+=sizeOfLine;counts.eligible++;
  }
  checkStop(stop);
  flush();
  return {shop,counts,files};
}
