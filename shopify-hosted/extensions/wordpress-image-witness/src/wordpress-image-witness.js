import {readHistoryLock,verifyAccess,writeHistoryLock} from '../../app-home/src/additional.js';
import {adminQuery} from '../../app-home/src/admin.js';
import {publicHttps} from '../../app-home/src/catalog.js';
import {mediaInput} from '../../app-home/src/fidelity.js';
import {readOriginalImageProof} from '../../app-home/src/image-proof.js';
import {createReadyMedia,imageFilename,mediaFiles,readyMedia,stageMedia} from '../../app-home/src/media.js';
import {readRunLedger} from '../../app-home/src/run-ledger.js';
import {readState,unfinished} from '../../app-home/src/state.js';
import {fingerprint,positiveId,sameJson,sha256} from '../../app-home/src/values.js';
import {readCustomerMigration} from '../../additional-data-action/src/customer-migration.js';

const MAX_ROWS=25, MAX_BYTES=20_000_000;
const aliasCoverage='StoreClone checks the generated filename and the current WordPress filename. Renamed copies outside those names can exist.';
const SOURCE='The public WordPress attachment or its witness changed or could not be verified.';
const DESTINATION='The Shopify filename or original bytes could not be uniquely verified.';
const LOCAL='Attach the local image that matches the approved size and SHA-256.';
const STAGING='Shopify could not stage the approved local image.';
const UNCERTAIN='Shopify did not verify this upload. Reconcile the pending media claim before retrying.';
const PREVIEW='Confirm the current WordPress image preview first.';
const IMPORTING='Finish or close the active migration before importing WordPress images.';
const csvError=()=>Error('Enter 1 to 25 distinct image witnesses with the CSV header id,url,bytes,sha256.');
const approvals=new WeakMap();
const digits=/^[1-9]\d*$/;
const imageId=/^gid:\/\/shopify\/MediaImage\/[1-9]\d*$/;
const column='("(?:[^"]|"")*"|[^",]*)';
const csvLine=new RegExp('^'+Array(4).fill(column).join(',')+'$');
const unquote=field=>field.startsWith('"')?field.slice(1,-1).replaceAll('""','"'):field.trim();

export function parseWordPressImageWitnessCsv(csv){
 if(typeof csv!=='string'||csv.length>60_000)throw csvError();
 const [header,...lines]=csv.trim().split(/\r?\n/), rows=[], ids=new Set(), paths=new Set(), hashes=new Set();
 if(header!=='id,url,bytes,sha256'||!lines.length||lines.length>MAX_ROWS)throw csvError();
 for(const line of lines){
  const columns=csvLine.exec(line)?.slice(1).map(unquote);
  if(!columns)throw csvError();
  const [idText,source,sizeText,digest]=columns,id=Number(idText),bytes=Number(sizeText),sha256=digest.toLowerCase();
  if(!digits.test(idText)||!digits.test(sizeText)||!positiveId(id)||!positiveId(bytes)||bytes>MAX_BYTES||
     !/^[a-f0-9]{64}$/.test(sha256)||!source||source.length>2048)throw csvError();
  let url,path;
  try{
   url=publicHttps(source);
   path=decodeURIComponent(url.pathname);
  }catch{throw csvError();}
  if(url.search||url.hash||ids.has(id)||paths.has(path)||hashes.has(sha256))throw csvError();
  ids.add(id);paths.add(path);hashes.add(sha256);
  rows.push({id,url:url.href,bytes,sha256});
 }
 return rows;
}

function checkedOrigin(source){
 const url=publicHttps(source);
 if(url.search||url.hash)throw Error(SOURCE);
 return url.href.replace(/\/+$/,'');
}
function validModified(value){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ?$/.test(value))return false;
 const date=new Date(value.endsWith('Z')?value:value+'Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19)===value.slice(0,19);
}
const aliasName=path=>typeof path==='string'?path.split('/').at(-1):'';

async function readAttachment(origin,witness,fetcher){
 try{
  const endpoint=new URL(origin+'/wp-json/wp/v2/media/'+witness.id);
  endpoint.searchParams.set('context','view');
  endpoint.searchParams.set('_fields','id,status,media_type,mime_type,source_url,alt_text,modified_gmt,media_details');
  const response=await fetcher(endpoint.href,{method:'GET',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(30_000)});
  if(response.status!==200||response.redirected||response.headers?.has('content-range'))throw Error();
  const row=await response.json(), size=row?.media_details?.filesize;
  if(row?.id!==witness.id||!['inherit','publish'].includes(row.status)||row.media_type!=='image'||!validModified(row.modified_gmt)||
     typeof row.alt_text!=='string'||size!==undefined&&size!==witness.bytes&&size!==String(witness.bytes))throw Error();
  const token=await fingerprint([origin,'media',witness.id]);
  const input=await mediaInput(row,origin,token);
  if(input.contentType!=='IMAGE'||input.originalSource!==witness.url)throw Error();
  const names=[input.filename,imageFilename(input.originalSource)];
  const aliases=[...new Set([aliasName(row.media_details?.file),aliasName(row.media_details?.original_image)])]
   .filter(name=>name&&!names.includes(name));
  return {input,names,aliases,token,mimeType:row.mime_type,
   proof:await fingerprint([witness,row.status,row.modified_gmt,row.mime_type,row.alt_text,size,input,aliases])};
 }catch{throw Error(SOURCE);}
}

async function matchingLocalImages(files,witnesses,stop){
 if(!Array.isArray(files)||files.length>MAX_ROWS||files.some(file=>!(file instanceof Blob)))throw Error(LOCAL);
 const sizes=new Set(witnesses.map(witness=>witness.bytes)),matches=new Map();
 for(const file of files){
  if(stop())throw Error(PREVIEW);
  if(!sizes.has(file.size))continue;
  try{
   const blob=Blob.prototype.slice.call(file,0,file.size);
   matches.set(await sha256(await blob.arrayBuffer()),blob);
  }catch{}
 }
 return matches;
}

function revision(file){
 const locator=publicHttps(file?.imageOriginalSource?.url);
 if(locator.hash||locator.pathname==='/')throw Error();
 return [file.id,file.updatedAt,file.fileStatus,file.alt,file.image?.url,file.imageOriginalSource.fileSize,
  locator.origin+locator.pathname];
}
const nativeImage=async(query,id)=>(await query('query WordPressImageWitnessOriginal($id:ID!){node(id:$id){... on MediaImage{id updatedAt fileStatus alt image{url} imageOriginalSource:originalSource{url fileSize}}}}',{id})).node;
async function lookupImages(attachment,query){
 const groups=await mediaFiles(query,[...attachment.names,...attachment.aliases]);
 return [...groups.values()].flat();
}
async function verifyOriginal(file,witness,fetcher){
 if(new URL(file.imageOriginalSource.url).origin===new URL(witness.url).origin)throw Error();
 const proof=await readOriginalImageProof(file.imageOriginalSource,fetcher);
 if(proof?.hash!==witness.sha256||proof.blob.size!==witness.bytes)throw Error();
}

async function inspectDestination(attachment,witness,query,fetcher,expectedId){
 try{
  const files=await lookupImages(attachment,query);
  if(!files.length&&!expectedId)return {status:'ready'};
  const [file]=files;
  const name=imageFilename(file?.image?.url);
  if(files.length!==1||!attachment.names.includes(name)||
     expectedId&&(name!==attachment.input.filename||file.id!==expectedId)||
     !readyMedia(file,attachment.input,name)||!imageId.test(file.id)||
     !Number.isFinite(Date.parse(file.updatedAt))||file.imageOriginalSource?.fileSize!==witness.bytes)throw Error();
  const expected=revision(file),node=await nativeImage(query,file.id);
  if(!sameJson(expected,revision(node)))throw Error();
  await verifyOriginal(node,witness,fetcher);
  const finalNode=await nativeImage(query,file.id);
  if(!sameJson(expected,revision(finalNode)))throw Error();
  if(finalNode.imageOriginalSource.url!==node.imageOriginalSource.url)await verifyOriginal(finalNode,witness,fetcher);
  const visible=await lookupImages(attachment,query);
  if(visible.length!==1||!sameJson(expected,revision(visible[0])))throw Error();
  if(visible[0].imageOriginalSource.url!==finalNode.imageOriginalSource.url)await verifyOriginal(visible[0],witness,fetcher);
  return {status:'already_present',shopifyId:file.id};
 }catch{throw Error(DESTINATION);}
}

async function stageLocalImage(attachment,witness,blob,query,fetcher){
 const {input,mimeType}=attachment,sourceOrigin=new URL(input.originalSource).origin;
 try{
  const staged=await stageMedia({...input,mimeType,imageHash:witness.sha256},query,(url,options)=>{
   // Supply only the preview-bound Blob to the shared reader. The only network request is the signed upload.
   if(options.method==='GET'&&url===input.originalSource)return new Response(blob);
   if(options.method==='POST'&&new URL(url).origin!==sourceOrigin)return fetcher(url,options);
   throw Error();
  });
  if(new URL(staged).origin===sourceOrigin)throw Error();
  return staged;
 }catch{throw Error(STAGING);}
}

const shopIdentity=shop=>[shop?.myshopifyDomain,shop?.currencyCode];

async function ensureWritable(query,saved){
 const [shop,run,catalog,customers]=await Promise.all([verifyAccess(query,'media'),readRunLedger(query),readState(query),readCustomerMigration(query)])
  .catch(()=>{throw Error(PREVIEW);});
 if(!sameJson(shopIdentity(shop),shopIdentity(saved.shop))||run.ownerId!==saved.ownerId||catalog.ownerId!==saved.ownerId)throw Error(PREVIEW);
 if(customers||['running','paused','interrupted'].includes(run.value?.report.state)||unfinished(catalog.value.active))throw Error(IMPORTING);
}

export async function previewWordPressImageWitness(sourceUrl,csv,{files=[],query=adminQuery,fetcher=fetch,stop=()=>false}={}){
 const origin=checkedOrigin(sourceUrl),witnesses=parseWordPressImageWitnessCsv(csv);
 if(witnesses.some(({url})=>new URL(url).origin!==new URL(origin).origin))throw Error(SOURCE);
 const [shop,lock,localImages]=await Promise.all([verifyAccess(query,'media'),readHistoryLock(query),matchingLocalImages(files,witnesses,stop)]);
 if(!shop?.myshopifyDomain||!shop.currencyCode)throw Error(PREVIEW);
 const rows=[],ready=new Map(),counts={ready:0,alreadyPresent:0,held:0};
 for(const witness of witnesses){
  if(stop())throw Error(PREVIEW);
  try{
   const attachment=await readAttachment(origin,witness,fetcher);
   const result=await inspectDestination(attachment,witness,query,fetcher);
   if(result.status==='ready'){
    const blob=localImages.get(witness.sha256);
    if(blob?.size!==witness.bytes)throw Error(LOCAL);
    ready.set(witness.id,{witness,attachment,blob});
    counts.ready++;
   }else counts.alreadyPresent++;
   rows.push({...witness,...result});
  }catch(error){
   rows.push({...witness,status:'held',reason:error.message});
   counts.held++;
  }
 }
 if(stop())throw Error(PREVIEW);
 const preview={origin,shop:{...shop},rows,counts,aliasCoverage};
 approvals.set(preview,{shop,origin,ready,ownerId:lock.ownerId});
 return preview;
}

export async function applyWordPressImageWitness(preview,{
 ids,confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},
}={}){
 const saved=approvals.get(preview);
 if(confirmed!==true||!saved)throw Error(PREVIEW);
 if(!Array.isArray(ids)||!ids.length||ids.length>MAX_ROWS)throw Error('Choose ready images from the current preview.');
 const selected=[...ids];
 if(new Set(selected).size!==selected.length||selected.some(id=>!saved.ready.has(id)))throw Error('Choose ready images from the current preview.');
 approvals.delete(preview);
 await ensureWritable(query,saved);
 let lock=await readHistoryLock(query);
 if(lock.ownerId!==saved.ownerId)throw Error(PREVIEW);
 if(lock.pending)throw Error('Reconcile the previous pending write before importing images.');
 const results=[];
 for(const id of selected){
  if(stop())break;
  const {witness,attachment,blob}=saved.ready.get(id);
  let dispatched=false,lostClaim=false,result;
  try{
   lock=await writeHistoryLock(query,lock,{entity:'media',token:attachment.token,started:Date.now()});
  }catch{
   results.push({id,status:'held',reason:UNCERTAIN});
   break;
  }
  try{
   const recheck=async()=>{
    const latest=await readAttachment(saved.origin,witness,fetcher);
    if(latest.proof!==attachment.proof)throw Error(SOURCE);
    await ensureWritable(query,saved);
    const current=await inspectDestination(attachment,witness,query,fetcher);
    if(stop())throw Error(PREVIEW);
    return current;
   };
   let current=await recheck();
   if(current.status==='already_present')result={id,...current};
   else{
    if(lock.recent.includes(attachment.token))throw Error(DESTINATION);
    const staged=await stageLocalImage(attachment,witness,blob,query,fetcher);
    current=await recheck();
    if(current.status==='already_present')result={id,...current};
    else{
     await ensureWritable(query,saved);
     const liveLock=await readHistoryLock(query).catch(()=>null);
     if(liveLock?.ownerId!==lock.ownerId||liveLock.compareDigest!==lock.compareDigest||
        liveLock.pending?.entity!=='media'||liveLock.pending.token!==attachment.token){
      lostClaim=true;
      throw Error(UNCERTAIN);
     }
     if(stop())throw Error(PREVIEW);
     dispatched=true;
     const once=(document,variables)=>query(document,variables,{retryThrottles:false});
     const created=await createReadyMedia({...attachment.input,mimeType:attachment.mimeType},once,staged);
     if(!imageId.test(created.id))throw Error(UNCERTAIN);
     await inspectDestination(attachment,witness,query,fetcher,created.id);
     result={id,status:'created',shopifyId:created.id};
    }
   }
  }catch(error){
   result={id,status:'held',reason:dispatched?UNCERTAIN:error.message};
  }
  const stopBatch=lostClaim||dispatched&&result.status==='held';
  if(!stopBatch){
   const recent=result.status==='held'?lock.recent:[...lock.recent.filter(token=>token!==attachment.token),attachment.token].slice(-500);
   try{lock=await writeHistoryLock(query,lock,null,recent);}
   catch{results.push({id,status:'held',reason:UNCERTAIN});break;}
  }
  results.push(result);
  progress(results.length,selected.length);
  if(stopBatch)break;
 }
 for(const id of selected.slice(results.length))results.push({id,status:'not_attempted'});
 const counts={created:0,alreadyPresent:0,held:0,notAttempted:0};
 for(const {status} of results)counts[{already_present:'alreadyPresent',not_attempted:'notAttempted'}[status]??status]++;
 return {shop:{...saved.shop},results,counts};
}
