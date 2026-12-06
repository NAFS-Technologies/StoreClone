import {checkStop,emailKey,incomplete,phoneKey,tagKey} from '../../app-home/src/customer-bulk.js';
import {customerSourceTags} from '../../app-home/src/history-normalize.js';
import {fingerprint,sameJson,utf8} from '../../app-home/src/values.js';

const HEADER='shopify_customer_hash,ownership_status,source_customer_hash,source_candidates,source_tag_count\r\n';
const countKey={source_link:'sourceLink',registration_email:'registrationEmail',review:'review',no_source_match:'noSourceMatch'};

export function shopifyOwnershipIdentity(row){
 if(typeof row.updatedAt!=='string'||!Number.isFinite(Date.parse(row.updatedAt)))throw incomplete();
 const country=row.defaultAddress?.countryCodeV2;
 const tags=customerSourceTags(row.tags).sort();
 const email=emailKey(row.defaultEmailAddress?.emailAddress);
 const phone=phoneKey(row.defaultPhoneNumber?.phoneNumber,country);
 const addressPhone=phoneKey(row.defaultAddress?.phone,country);
 const keys=[email,phone,addressPhone,...tags.map(tagKey)].filter(Boolean);
 return {revision:row.updatedAt,email,phone,addressPhone,tagCount:tags.length,keys:[...new Set(keys)].sort()};
}

export function verifyShopifyOwnershipSnapshot(before,after){
 if(before.size!==after.size)throw incomplete();
 for(const [id,row] of before){
  if(!sameJson(row,after.get(id)))throw incomplete();
 }
}

export async function prepareShopifyOwnershipCsv(shop,profiles,candidates,maxBytes,stop){
 const headerBytes=utf8(HEADER).length;
 if(maxBytes<=headerBytes)throw incomplete();
 const sourceByKey=new Map();
 for(const {keys} of profiles.values()){
  for(const key of keys)if(!sourceByKey.has(key))sourceByKey.set(key,[]);
 }
 for(const row of candidates){
  checkStop(stop);
  for(const key of row.ids)sourceByKey.get(key)?.push(row);
 }
 const counts={sourceLink:0,registrationEmail:0,review:0,noSourceMatch:0};
 const files=[];
 let lines=[],bytes=headerBytes,unidentifiedProfiles=0;
 function flush(){
  if(!lines.length)return;
  files.push({name:`storeclone-shopify-customer-ownership-${files.length+1}.csv`,rows:lines.length,bytes,csv:HEADER+lines.join('')});
  lines=[];
  bytes=headerBytes;
 }
 for(const [id,record] of profiles){
  checkStop(stop);
  if(!record.keys.length)unidentifiedProfiles++;
  const related=new Set();
  for(const key of record.keys){
   for(const source of sourceByKey.get(key))related.add(source);
  }
  const [only]=related;
  const proven=related.size===1&&only.target?.id===id;
  let status='review',sourceHash='';
  if(proven&&only.proof==='matched')status='source_link';
  else if(proven&&only.proof==='missing')status='registration_email';
  else if(!related.size&&!record.tagCount&&record.keys.length)status='no_source_match';
  if(status==='source_link'||status==='registration_email')sourceHash=only.hash;
  counts[countKey[status]]++;
  const hash=await fingerprint([shop.myshopifyDomain,'shopify-customers',id]);
  const line=`"${hash}","${status}","${sourceHash}","${related.size}","${record.tagCount}"\r\n`;
  const size=utf8(line).length;
  if(headerBytes+size>maxBytes)throw incomplete();
  if(bytes+size>maxBytes)flush();
  lines.push(line);
  bytes+=size;
 }
 checkStop(stop);
 flush();
 return {counts,files,unidentifiedProfiles};
}
