import {adminQuery} from '../../app-home/src/admin.js';
import {pageCheck,sourcePage,verifyAccess} from '../../app-home/src/additional.js';
import {addressKey,customerAddressIndex,customerDistrictProjection,districtInput} from '../../app-home/src/customer-districts.js';
import {checkStop,customerIndex,incomplete,tagKey} from '../../app-home/src/customer-bulk.js';
import {customerSourceTags} from '../../app-home/src/history-normalize.js';
import {fingerprint,sameJson} from '../../app-home/src/values.js';
import {customerAuditOwner,districtAddressEvidence,readCustomerAuditCohort,readCustomerAuditProfiles,sourceCustomerAuditIdentity} from '../../customer-audit/src/customer-audit.js';

const ROLES=['billing','shipping'];
const BATCH_SIZE=25;
const METAFIELDS_SET='mutation StoreCloneDistrictBackfill($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code}}}';
const validRoles=roles=>Array.isArray(roles)&&roles.length>0&&roles.length<=ROLES.length&&
  roles.every(role=>ROLES.includes(role))&&new Set(roles).size===roles.length;
const sameMetadata=(field,value)=>field?.jsonValue?.version===1&&sameJson(field.jsonValue.addresses,value.addresses);
const review=(sourceId,reason)=>({sourceId,status:'review',reason});

async function checkDestination(query,domain){
  const shop=await verifyAccess(query,'customers');
  if(!shop?.myshopifyDomain||domain&&shop.myshopifyDomain!==domain)throw Error('The Shopify destination changed. Preview again.');
  return shop;
}

function hasSourceLink(profile,stableTag){
  const tags=customerSourceTags(profile?.tags);
  return tags.length===1&&tagKey(tags[0])===stableTag;
}

async function districtProof(entry,profile,roles){
  if(!entry?.payload||!profile||!validRoles(roles)||!hasSourceLink(profile,entry.stableTag))return null;
  const normalized=await customerDistrictProjection(entry.payload).catch(()=>null);
  if(!normalized?.districts)return null;
  const index=customerAddressIndex(profile);
  if(!index)return null;
  const addresses=[],nativeIds=[];
  for(const role of roles){
    const binding=normalized.districts.addresses.find(([name])=>name===role);
    const evidence=districtAddressEvidence(profile,entry.payload.roles[ROLES.indexOf(role)],index);
    if(!binding||evidence.status!=='matched')return null;
    addresses.push(binding);
    nativeIds.push(evidence.id);
  }
  const value={version:1,addresses};
  const nativeAddresses=profile.addressesV2.nodes.map(address=>[address.id,addressKey(address)]).sort();
  const proof=await fingerprint([entry.sourceId,entry.ids,entry.payload.input,profile.id,value,nativeIds,nativeAddresses,profile.defaultAddress?.id??null]);
  return {proof,value};
}

export async function previewDistrictBackfill(conn,{query=adminQuery,fetcher=fetch,progress=()=>{},sourceProgress=()=>{},stop=()=>false}={}){
  checkStop(stop);
  const destination=await checkDestination(query);
  const {shop,candidates}=await readCustomerAuditCohort(conn,{query,fetcher,progress,sourceProgress,stop,includeBackfillData:true});
  if(shop.myshopifyDomain!==destination.myshopifyDomain)throw Error('The Shopify destination changed. Preview again.');
  const eligible=[];
  let held=0;
  for(const entry of candidates){
    checkStop(stop);
    const status=entry.backfill?.district_metadata_backfill;
    if(!status)continue;
    if(status==='eligible'){
      const roles=ROLES.filter(role=>entry.backfill[`${role}_district_address_match`]==='matched');
      const matched=await districtProof(entry,entry.profile,roles);
      if(matched){
        eligible.push({sourceId:entry.sourceId,customerId:entry.profile.id,roles,proof:matched.proof,updatedAt:entry.profile.updatedAt});
        continue;
      }
    }
    held++;
  }
  await checkDestination(query,shop.myshopifyDomain);
  checkStop(stop);
  return {shop,origin:conn.url,counts:{eligible:eligible.length,held},eligible};
}

async function readSelectedCustomers(conn,sourceIds,fetcher){
  const response=await sourcePage(conn,'customers',1,fetcher,{include:sourceIds.join(',')},sourceIds.length);
  const {total}=pageCheck(response,1,sourceIds.length);
  if(total!==response.body.length||response.body.some(row=>!sourceIds.includes(row.id)))throw incomplete();
  const entries=await Promise.all(response.body.map(row=>sourceCustomerAuditIdentity(conn.url,row)));
  return new Map(entries.map(row=>[row.sourceId,row]));
}

export async function executeDistrictBackfill(plan,conn,{sourceIds,confirmed=false,query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false}={}){
  if(confirmed!==true)throw Error('Confirm the selected customers before saving.');
  if(!plan?.shop?.myshopifyDomain||plan.origin!==conn?.url||!Array.isArray(plan.eligible))throw Error('The source or destination changed. Preview again.');
  const candidates=new Map(plan.eligible.map(row=>[row.sourceId,row]));
  if(!Array.isArray(sourceIds)||!sourceIds.length||!sourceIds.every(id=>Number.isSafeInteger(id)&&id>0&&candidates.has(id))||
    new Set(sourceIds).size!==sourceIds.length)throw Error('Select customers from the current preview.');
  const selected=sourceIds.map(id=>candidates.get(id));
  if(new Set(selected.map(row=>row.customerId)).size!==selected.length)throw Error('Review the duplicate customer links.');
  checkStop(stop);
  await checkDestination(query,plan.shop.myshopifyDomain);
  const {keys}=await customerIndex(query,stop);
  const results=[];
  for(let offset=0;offset<selected.length&&!stop();offset+=BATCH_SIZE){
    const batch=selected.slice(offset,offset+BATCH_SIZE);
    const [source,profiles]=await Promise.all([
      readSelectedCustomers(conn,batch.map(row=>row.sourceId),fetcher),
      readCustomerAuditProfiles(query,batch.map(row=>row.customerId)),
    ]);
    const outcomes=new Map(),pending=[];
    for(const [index,candidate] of batch.entries()){
      const {sourceId,customerId,roles}=candidate,entry=source.get(sourceId),profile=profiles[index];
      if(!entry?.payload){outcomes.set(sourceId,review(sourceId,'source_changed'));continue;}
      if(customerAuditOwner(entry,keys)?.id!==customerId||!hasSourceLink(profile,entry.stableTag)){
        outcomes.set(sourceId,review(sourceId,'owner_changed'));continue;
      }
      const matched=await districtProof(entry,profile,roles);
      if(!matched||matched.proof!==candidate.proof){outcomes.set(sourceId,review(sourceId,'profile_changed'));continue;}
      if(sameMetadata(profile.wooDistricts,matched.value)){
        outcomes.set(sourceId,{sourceId,status:'already_verified'});continue;
      }
      if(profile.wooDistricts!==null){outcomes.set(sourceId,review(sourceId,'metadata_conflict'));continue;}
      if(profile.updatedAt!==candidate.updatedAt){outcomes.set(sourceId,review(sourceId,'profile_changed'));continue;}
      pending.push({candidate,entry,value:matched.value});
    }
    if(stop())break;
    if(pending.length){
      await checkDestination(query,plan.shop.myshopifyDomain);
      if(stop())break;
      const fields=pending.map(({candidate,value})=>({...districtInput(value),ownerId:candidate.customerId,compareDigest:null}));
      try{await query(METAFIELDS_SET,{fields});}catch{/* A lost reply can still correspond to a committed batch. */}
      const after=await readCustomerAuditProfiles(query,pending.map(({candidate})=>candidate.customerId)).catch(()=>[]);
      for(const [index,{candidate,entry,value}] of pending.entries()){
        const profile=after[index],matched=await districtProof(entry,profile,candidate.roles).catch(()=>null);
        const verified=matched?.proof===candidate.proof&&sameMetadata(profile?.wooDistricts,value);
        outcomes.set(candidate.sourceId,verified?{sourceId:candidate.sourceId,status:'verified'}:review(candidate.sourceId,'write_unverified'));
      }
    }
    for(const {sourceId} of batch)results.push(outcomes.get(sourceId));
    progress(results.length,selected.length);
  }
  return {results,stopped:results.length<selected.length};
}
