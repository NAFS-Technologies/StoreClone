import {readHistoryLock,verifyAccess,writeHistoryLock} from '../../app-home/src/additional.js';
import {adminQuery} from '../../app-home/src/admin.js';
import {publicHttps} from '../../app-home/src/catalog.js';
import {mediaInput} from '../../app-home/src/fidelity.js';
import {readOriginalImageProof} from '../../app-home/src/image-proof.js';
import {createReadyMedia,imageFilename,mediaFiles,readyMedia,stageMedia} from '../../app-home/src/media.js';
import {readRunLedger} from '../../app-home/src/run-ledger.js';
import {readWooConnection} from '../../app-home/src/saved-woo.js';
import {readState,unfinished} from '../../app-home/src/state.js';
import {fingerprint,positiveId,sameJson,sha256,sleep} from '../../app-home/src/values.js';
import {routeWooConnection,wooApiOrigin} from '../../app-home/src/woo-origin.js';
import {readCustomerMigration} from '../../additional-data-action/src/customer-migration.js';
import {nativeMediaKind,nativeOriginal,readSizeFiles,searchWordPressImageSizes} from './wordpress-image-size-search.js';

const MAX_ROWS=25, MAX_BYTES=20_000_000;
const aliasCoverage='Before uploading, StoreClone checks known filenames and the matching upload size in Shopify’s Files index for identical original bytes.';
const SOURCE='The public WordPress attachment or its witness changed or could not be verified.';
const DESTINATION='The Shopify filename or original bytes could not be uniquely verified.';
const DUPLICATE='The same bytes already exist in Shopify under a different name or in multiple files.';
const LOCAL='Attach the local file that matches the approved size and SHA-256.';
const STAGING='Shopify could not stage the approved local file.';
const UNCERTAIN='Shopify did not verify this upload. Reconcile the pending media claim before retrying.';
const PREVIEW='Confirm the current WordPress media preview first.';
const IMPORTING='Finish or close the active migration before importing WordPress media.';
const csvError=()=>Error('Enter 1 to 25 distinct media witnesses with the CSV header id,url,bytes,sha256.');
const approvals=new WeakMap();
const digits=/^[1-9]\d*$/;
const destinationKind=input=>input.contentType==='VIDEO'?'Video':'MediaImage';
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

async function readAttachment(origin,api,witness,fetcher){
 try{
  const endpoint=new URL(api+'/wp-json/wp/v2/media/'+witness.id);
  endpoint.searchParams.set('context','view');
  endpoint.searchParams.set('_fields','id,status,media_type,mime_type,source_url,alt_text,modified_gmt,media_details');
  const response=await fetcher(endpoint.href,{method:'GET',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(30_000)});
  if(response.status!==200||response.redirected||response.headers?.has('content-range'))throw Error();
  const row=await response.json(), size=row?.media_details?.filesize;
  if(row?.id!==witness.id||!['inherit','publish'].includes(row.status)||!validModified(row.modified_gmt)||
     row.media_type!=='image'&&(row.media_type!=='file'||row.mime_type!=='video/mp4')||
     typeof row.alt_text!=='string'||size!==undefined&&size!==witness.bytes&&size!==String(witness.bytes))throw Error();
  const token=await fingerprint([origin,'media',witness.id]);
  const input=await mediaInput(row,origin,token);
  if(input.originalSource!==witness.url)throw Error();
  const names=[input.filename,imageFilename(input.originalSource)];
  const aliases=[...new Set([aliasName(row.media_details?.file),aliasName(row.media_details?.original_image)])]
   .filter(name=>name&&!names.includes(name));
  return {input,names,aliases,token,mimeType:row.mime_type,
   proof:await fingerprint([witness,row.status,row.modified_gmt,row.mime_type,row.alt_text,size,input,aliases])};
 }catch{throw Error(SOURCE);}
}

async function matchingLocalFiles(files,witnesses,stop){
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

function locator(value){
 const url=publicHttps(value);
 if(url.hash||url.pathname==='/')throw Error();
 return url.origin+url.pathname;
}
function videoMetadata(file){
 return [file?.id,file?.updatedAt,file?.fileStatus,file?.alt,file?.filename,file?.status,file?.originalSource?.mimeType,
  file?.sources?.map(source=>source.mimeType).sort()];
}
function revision(file){
 const kind=nativeMediaKind(file),source=nativeOriginal(file);
 if(!kind)throw Error();
 const native=kind==='Video'?[
  videoMetadata(file),file.sources.map(rendition=>[rendition.mimeType,locator(rendition.url)]).sort(),
 ]:[file.id,file.updatedAt,file.fileStatus,file.alt,file.image?.url];
 return [native,source?.fileSize,locator(source?.url)];
}
const nativeFile=async(query,id)=>(await query(`query WordPressImageWitnessOriginal($id:ID!){
 node(id:$id){__typename id ... on File{updatedAt fileStatus alt}
  ... on MediaImage{image{url} imageOriginalSource:originalSource{url fileSize}}
  ... on Video{filename status originalSource{url fileSize mimeType} sources{url mimeType}}}
}`,{id})).node;

async function lookupFiles(attachment,query){
 const groups=await mediaFiles(query,[...attachment.names,...attachment.aliases]);
 return Promise.all([...groups.values()].flat().map(async file=>{
  if(nativeMediaKind(file)!=='Video')return file;
  // The shared filename projection exposes rendition MIME types but no video original URL or size.
  const current=await nativeFile(query,file.id);
  if(!sameJson(videoMetadata(file),videoMetadata(current)))throw Error();
  return current;
 }));
}
async function originalDigest(file,witness,{fetcher,api}){
 const source=nativeOriginal(file);
 const origin=new URL(source.url).origin;
 if(origin===new URL(witness.url).origin||origin===new URL(api).origin)throw Error();
 const proof=await readOriginalImageProof(source,fetcher);
 if(proof?.blob.size!==witness.bytes)throw Error();
 return proof.hash;
}

async function verifyStableOriginal(file,witness,access){
 const {query}=access;
 const expected=revision(file),node=await nativeFile(query,file.id);
 if(!sameJson(expected,revision(node)))throw Error();
 const hash=await originalDigest(node,witness,access);
 const finalNode=await nativeFile(query,file.id);
 if(!sameJson(expected,revision(finalNode)))throw Error();
 const url=nativeOriginal(finalNode).url;
 if(url!==nativeOriginal(node).url&&await originalDigest(finalNode,witness,access)!==hash)throw Error();
 return {hash,url};
}

async function inspectSizeFiles(witness,access,expectedId){
 const scan=(allowMissingDiagnostics=false)=>readSizeFiles(
  witness.bytes,access.shop,access.search,expectedId?()=>false:access.stop,{allowMissingDiagnostics,calibration:access.calibration},
 );
 let files=await scan(true);
 // A successful create can take a moment to appear in the Files search index.
 for(const delay of [200,400,800]){
  if(!expectedId||files.some(file=>file.id===expectedId))break;
  await sleep(delay);
  files=await scan();
 }
 if(expectedId&&!files.some(file=>file.id===expectedId))throw Error();
 const proofs=[];
 for(const file of files){
  if(!expectedId&&access.stop())throw Error();
  proofs.push(await verifyStableOriginal(file,witness,access));
 }
 const visible=await scan();
 if(!sameJson(files.map(revision),visible.map(revision)))throw Error();
 for(const [index,file] of visible.entries()){
  const {url,hash}=proofs[index];
  if(nativeOriginal(file).url!==url&&await originalDigest(file,witness,access)!==hash)throw Error();
 }
 return visible.filter((_,index)=>proofs[index].hash===witness.sha256);
}

async function inspectDestination(attachment,witness,access,expectedId){
 const {query}=access;
 const named=async()=>{
  const files=await lookupFiles(attachment,query), [file]=files;
  if(files.length>1)throw Error();
  if(file){
   const kind=nativeMediaKind(file),name=kind==='Video'?file.filename:imageFilename(file.image?.url);
   if(!attachment.names.includes(name)||expectedId&&(name!==attachment.input.filename||file.id!==expectedId)||
      kind!==destinationKind(attachment.input)||!readyMedia(file,{...attachment.input,filename:name},name)||
      !Number.isFinite(Date.parse(file.updatedAt))||nativeOriginal(file)?.fileSize!==witness.bytes)throw Error();
  }
  return files;
 };
 try{
  let files=await named(), [file]=files, matches;
  try{matches=await inspectSizeFiles(witness,access,expectedId);}
  catch(error){
   if(!file||!access.preview||error.code!=='STORECLONE_SIZE_DIAGNOSTICS_UNAVAILABLE')throw error;
   const proof=await verifyStableOriginal(file,witness,access);
   const visible=await lookupFiles(attachment,query);
   if(proof.hash!==witness.sha256||visible.length!==1||!sameJson(revision(file),revision(visible[0]))||
      nativeOriginal(visible[0]).url!==proof.url&&await originalDigest(visible[0],witness,access)!==proof.hash)throw Error();
   return {status:'already_present',shopifyId:file.id,reason:'The named original matches. The upload-size index could not be verified.'};
  }
  if(expectedId&&!file){
   files=await named();
   [file]=files;
   if(!file)throw Error();
  }
  if(matches.some(candidate=>candidate.id!==file?.id))throw Error(DUPLICATE);
  if(file&&(matches.length!==1||!sameJson(revision(file),revision(matches[0]))))throw Error();
  const visible=await lookupFiles(attachment,query);
  if(!sameJson(files.map(revision),visible.map(revision))||
     file&&nativeOriginal(visible[0]).url!==nativeOriginal(matches[0]).url&&
     await originalDigest(visible[0],witness,access)!==witness.sha256)throw Error();
  return file?{status:'already_present',shopifyId:file.id}:{status:'ready'};
 }catch(error){
  if(error.code==='STORECLONE_SIZE_DIAGNOSTICS_UNAVAILABLE'||error.code==='STORECLONE_SIZE_SEARCH_UNVERIFIED')throw error;
  throw Error(error.message===DUPLICATE?DUPLICATE:DESTINATION);
 }
}

async function stageLocalFile(attachment,witness,blob,query,fetcher,api){
 const {input,mimeType}=attachment,sourceOrigin=new URL(input.originalSource).origin,apiOrigin=new URL(api).origin;
 try{
  let local=blob;
  if(input.contentType==='VIDEO'){
   const bytes=await blob.arrayBuffer();
   if(bytes.byteLength!==witness.bytes||await sha256(bytes)!==witness.sha256)throw Error();
   local=new Blob([bytes],{type:mimeType});
  }
  const staged=await stageMedia({...input,mimeType,imageHash:witness.sha256},query,(url,options)=>{
   // Supply only approved local bytes. The only network request is the signed upload.
   if((options.method??'GET')==='GET'&&url===input.originalSource){
    return new Response(local,{headers:{'Content-Type':mimeType,'Content-Length':String(local.size)}});
   }
   if(options.method==='POST'&&![sourceOrigin,apiOrigin].includes(new URL(url).origin))return fetcher(url,options);
   throw Error();
  });
  if(new URL(staged).origin===sourceOrigin)throw Error();
  return staged;
 }catch{throw Error(STAGING);}
}

const shopIdentity=shop=>[shop?.myshopifyDomain,shop?.currencyCode];
const attachmentApi=(origin,route)=>wooApiOrigin(routeWooConnection({url:origin},route));

async function ensureWritable(query,saved){
 const [shop,run,catalog,customers,connection]=await Promise.all([
  verifyAccess(query,'media'),readRunLedger(query),readState(query),readCustomerMigration(query),readWooConnection(query),
 ])
  .catch(()=>{throw Error(PREVIEW);});
 if(!sameJson(shopIdentity(shop),shopIdentity(saved.shop))||run.ownerId!==saved.ownerId||catalog.ownerId!==saved.ownerId||
    connection.ownerId!==saved.ownerId||attachmentApi(saved.origin,connection.route)!==saved.api)throw Error(PREVIEW);
 if(customers||['running','paused','interrupted'].includes(run.value?.report.state)||unfinished(catalog.value.active))throw Error(IMPORTING);
}

export async function previewWordPressImageWitness(sourceUrl,csv,{
 files=[],query=adminQuery,fetcher=fetch,search=searchWordPressImageSizes,stop=()=>false,
}={}){
 const origin=checkedOrigin(sourceUrl),witnesses=parseWordPressImageWitnessCsv(csv);
 if(witnesses.some(({url})=>new URL(url).origin!==new URL(origin).origin))throw Error(SOURCE);
 const [shop,lock,localImages,connection]=await Promise.all([
  verifyAccess(query,'media'),readHistoryLock(query),matchingLocalFiles(files,witnesses,stop),readWooConnection(query),
 ]);
 if(!shop?.myshopifyDomain||!shop.currencyCode||connection.ownerId!==lock.ownerId)throw Error(PREVIEW);
 const api=attachmentApi(origin,connection.route);
 const access={query,fetcher,search,shop,stop,api,preview:true,calibration:{}};
 const rows=[],ready=new Map(),counts={ready:0,alreadyPresent:0,held:0};
 for(const witness of witnesses){
  if(stop())throw Error(PREVIEW);
  try{
   const attachment=await readAttachment(origin,api,witness,fetcher);
   const result=await inspectDestination(attachment,witness,access);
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
 approvals.set(preview,{shop,origin,api,ready,ownerId:lock.ownerId});
 return preview;
}

export async function applyWordPressImageWitness(preview,{
 ids,confirmed=false,query=adminQuery,fetcher=fetch,search=searchWordPressImageSizes,stop=()=>false,progress=()=>{},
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
 const results=[],access={query,fetcher,search,shop:saved.shop,stop,api:saved.api,calibration:{}};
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
    await ensureWritable(query,saved);
    const latest=await readAttachment(saved.origin,saved.api,witness,fetcher);
    if(latest.proof!==attachment.proof)throw Error(SOURCE);
    const current=await inspectDestination(attachment,witness,access);
    if(stop())throw Error(PREVIEW);
    return current;
   };
   let current=await recheck();
   if(current.status==='already_present')result={id,...current};
   else{
    if(lock.recent.includes(attachment.token))throw Error(DESTINATION);
    const staged=await stageLocalFile(attachment,witness,blob,query,fetcher,saved.api);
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
     if(nativeMediaKind(created)!==destinationKind(attachment.input))throw Error(UNCERTAIN);
     access.calibration={};
     await inspectDestination(attachment,witness,access,created.id);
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
