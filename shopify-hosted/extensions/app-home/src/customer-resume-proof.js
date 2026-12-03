import {fingerprint,utf8} from './values.js';

export const PROOF_KEY='customer_resume_v1';
const limit=128*1024, pageSize=100;
const ownerId=/^gid:\/\/shopify\/Customer\/\d+$/;
const compactHash=/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/;
const stageIndex={customer_merge:0,customers:1};
// Merge can defer; customer creation can record a successful write that still needs review.
const code={review:0,deferred:1,createdReview:1,bound:2,created:3};
function need(condition){if(!condition)throw Error('Saved customer evidence did not match current records');}
function scope(runId,entity,page){return [runId,entity,page];}
function compact(hex){return btoa(hex.match(/../g).map(byte=>String.fromCharCode(parseInt(byte,16))).join('')).slice(0,-1);}
function shortHash(value){return fingerprint(value).then(compact);}
function pack(kinds){
 const bytes=new Uint8Array(Math.ceil(kinds.length/4));
 for(let i=0;i<kinds.length;i++)bytes[i>>2]|=Number(kinds[i])<<((i%4)*2);
 return btoa(String.fromCharCode(...bytes));
}
function unpack(mask,length){
 const raw=atob(mask);
 need(raw.length===Math.ceil(length/4));
 let kinds='';
 for(let i=0;i<length;i++){
  const kind=(raw.charCodeAt(i>>2)>>((i%4)*2))&3;
  kinds+=kind;
 }
 need(pack(kinds)===mask);
 return kinds;
}
export function newCustomerProof(runId){return {version:1,runId,stages:[[],[]]};}
export function validateCustomerProof(data,runId){
 need(data?.version===1&&data.runId===runId&&Array.isArray(data.stages)&&data.stages.length===2);
 for(const pages of data.stages){
  need(Array.isArray(pages)&&pages.length<=10000);
  for(const entry of pages){
   need(Array.isArray(entry)&&entry.length===4);
   const [length,source,mask,root]=entry;
   need(Number.isInteger(length)&&length>=0&&length<=pageSize&&compactHash.test(source)&&compactHash.test(root));
   unpack(mask,length);
  }
 }
 const raw=JSON.stringify(data);
 need(utf8(raw).byteLength<=limit);
 return raw;
}
export async function verifyCustomerCoverage(data,runId,report,cursor){
 if(data)validateCustomerProof(data,runId);
 for(const [entity,index] of Object.entries(stageIndex)){
  const summary=report.modules.find(row=>row.entity===entity);
  if(!summary)continue;
  const pages=data?.stages[index]||[];
  need(pages.length===Math.max(0,(summary.nextPage||1)-1)&&
   pages.reduce((rows,[length])=>rows+length,0)===(summary.processed||0));
  // Partial outcome counters live in the History cursor, not the report.
  if(cursor?.outcomes&&cursor.key===await fingerprint(scope(runId,entity,summary.nextPage||1)))need(cursor.customerProof);
 }
}
export async function startCustomerProof(runId,entity,page,sourceFingerprint){
 const src=compact(sourceFingerprint);
 return {source:src,kinds:'',root:await shortHash([...scope(runId,entity,page),src])};
}
export async function appendCustomerProof(proof,position,kind,id){
 need(position===proof.kinds.length+1&&position<=pageSize&&Object.hasOwn(code,kind));
 const binds=kind!=='review'&&kind!=='deferred';
 need(binds?ownerId.test(id||''):id==null);
 return {...proof,kinds:proof.kinds+code[kind],root:binds?await shortHash([proof.root,position,kind,id]):proof.root};
}
export function commitCustomerProof(data,entity,page,proof,total){
 need(proof.kinds.length===total);
 const index=stageIndex[entity],pages=data.stages[index];
 need(page===pages.length+1);
 const entry=[total,proof.source,pack(proof.kinds),proof.root];
 const next={...data,stages:data.stages.map((rows,i)=>i===index?[...rows,entry]:rows)};
 validateCustomerProof(next,data.runId);
 return next;
}
async function verifyPage(runId,entity,page,{sourceFingerprint,records},proof,resolve,claimed){
 const current=await startCustomerProof(runId,entity,page,sourceFingerprint);
 need(current.source===proof.source&&records.length>=proof.kinds.length);
 let rebuilt=current;
 const merging=entity==='customer_merge',owners=new Map();
 for(let i=0;i<proof.kinds.length;i++){
  const kind=Number(proof.kinds[i]),position=i+1;
  if(kind===code.review){
   // Keep the original review verdict. This verifier never authorizes writes for it.
   rebuilt=await appendCustomerProof(rebuilt,position,'review');
   if(merging)owners.set(position,'review');
   continue;
  }
  const actual=await resolve(records[i],entity,kind);
  if(merging&&kind===code.deferred){
   need(actual?.proven===true&&
    (actual.ownerId==null||actual.ownerId===claimed?.get(position)));
   rebuilt=await appendCustomerProof(rebuilt,position,'deferred');
   owners.set(position,null);
  }else{
   need(actual?.proven===true&&actual.inSync===true&&ownerId.test(actual.ownerId||''));
   const name=kind===code.created?'created':kind===code.createdReview?'createdReview':'bound';
   rebuilt=await appendCustomerProof(rebuilt,position,name,actual.ownerId);
   if(merging||name!=='bound')owners.set(position,actual.ownerId);
  }
 }
 need(rebuilt.root===proof.root);
 return owners;
}
export async function verifyPartialCustomerProof(runId,entity,page,source,cursor,resolve,claimed){
 const proof=cursor.customerProof;
 const outcomes=entity==='customer_merge'?'rssc':'rrsc';
 need(proof&&cursor.outcomes===[...proof.kinds].map(kind=>outcomes[kind]).join('')&&/^[0-3]{0,100}$/.test(proof.kinds));
 return verifyPage(runId,entity,page,source,proof,resolve,claimed);
}
export async function verifyCommittedCustomerProof(data,page,source,resolve,partial){
 const claimed=partial&&await verifyPartialCustomerProof(data.runId,'customers',page,source,partial,resolve);
 let owners=claimed;
 for(const entity of ['customers','customer_merge']){
  const entry=data.stages[stageIndex[entity]][page-1];
  if(!entry)continue;
  const [length,sourceHash,mask,root]=entry;
  need(length===source.records.length);
  const verified=await verifyPage(data.runId,entity,page,source,{source:sourceHash,kinds:unpack(mask,length),root},resolve,owners);
  if(entity==='customer_merge')return verified;
  owners=verified;
 }
}
