import {publicHttps} from '../../app-home/src/catalog.js';
import {positiveId,sameJson} from '../../app-home/src/values.js';

const PAGE_SIZE=25, MAX_CANDIDATES=100;
const MEDIA=/^gid:\/\/shopify\/(MediaImage|Video)\/([1-9]\d*)$/;
const FILE=/^gid:\/\/shopify\/([A-Za-z][A-Za-z0-9]*)\/[1-9]\d*$/;
const SIZE_FILES=`query WordPressImageWitnessSizeFiles($first:Int!,$after:String,$filter:String,$reverse:Boolean!){
 shop{myshopifyDomain}
 files(first:$first,after:$after,sortKey:ID,query:$filter,reverse:$reverse){
  nodes{__typename id ... on File{updatedAt fileStatus alt}
   ... on MediaImage{image{url} imageOriginalSource:originalSource{url fileSize}}
   ... on Video{filename status originalSource{url fileSize mimeType} sources{url mimeType}}}
  pageInfo{hasNextPage endCursor}
 }
}`;
export const nativeMediaKind=file=>MEDIA.exec(file?.id??'')?.[1];
export const nativeOriginal=file=>nativeMediaKind(file)==='Video'?file.originalSource:file?.imageOriginalSource;
const incomplete=()=>Object.assign(Error('Shopify could not verify the exact-size Files search.'),{code:'STORECLONE_SIZE_SEARCH_UNVERIFIED'});
const unavailable=()=>Object.assign(Error('Shopify’s exact-size Files search could not be calibrated.'),{code:'STORECLONE_SIZE_DIAGNOSTICS_UNAVAILABLE'});

export async function searchWordPressImageSizes(document,variables){
 let response;
 try{
  response=await fetch('shopify:admin/api/2026-10/graphql.json',{
   method:'POST',signal:AbortSignal.timeout(30000),body:JSON.stringify({query:document,variables}),
  });
 }catch{throw unavailable();}
 if(response.status!==200||response.redirected)throw unavailable();
 try{return await response.json();}
 catch{throw incomplete();}
}

function exactTerm(term,field,value){
 return Object.keys(term??{}).length===2&&term.field===field&&term.match_all===String(value);
}

function validDiagnostics(diagnostics,filter,bytes,id){
 if(diagnostics===undefined)return false;
 if(!Array.isArray(diagnostics))throw incomplete();
 if(filter===null){
  if(diagnostics.length)throw incomplete();
  return false;
 }
 const [report]=diagnostics;
 if(diagnostics.length!==1||!sameJson(report?.path,['files'])||report.query!==filter||
    report.warnings!==undefined&&(!Array.isArray(report.warnings)||report.warnings.length))throw incomplete();
 const parsed=report.parsed;
 if(id===undefined){
  if(!exactTerm(parsed,'original_upload_size',bytes))throw incomplete();
 }else{
  const terms=parsed?.and;
  if(Object.keys(parsed??{}).length!==1||!Array.isArray(terms)||terms.length!==2||
     !terms.some(term=>exactTerm(term,'original_upload_size',bytes))||
     !terms.some(term=>exactTerm(term,'id',id)))throw incomplete();
 }
 return true;
}

async function readPage(shop,search,stop,{bytes=null,id,after=null,first=PAGE_SIZE}={}){
 if(stop())throw incomplete();
 const filter=bytes===null?null:'original_upload_size:'+bytes+(id?' AND id:'+id:'');
 const response=await search(SIZE_FILES,{first,after,filter,reverse:bytes===null});
 if(response?.errors!==undefined&&(!Array.isArray(response.errors)||response.errors.length)||
    response?.data?.shop?.myshopifyDomain!==shop.myshopifyDomain)throw incomplete();
 const diagnostics=validDiagnostics(response.extensions?.search,filter,bytes,id);
 const {nodes,pageInfo}=response.data.files??{};
 if(!Array.isArray(nodes)||nodes.length>first||typeof pageInfo?.hasNextPage!=='boolean'||
    after!==null&&!nodes.length||pageInfo.hasNextPage&&nodes.length!==first)throw incomplete();
 if(nodes.length?typeof pageInfo.endCursor!=='string'||!pageInfo.endCursor:pageInfo.endCursor!=null)throw incomplete();
 return {nodes,pageInfo,diagnostics};
}

function nextCursor(pageInfo,cursors){
 const cursor=pageInfo.endCursor;
 if(typeof cursor!=='string'||!cursor||cursors.has(cursor))throw incomplete();
 cursors.add(cursor);
 return cursor;
}

function readyFile(file,bytes){
 const kind=nativeMediaKind(file),source=nativeOriginal(file);
 return !!kind&&file.__typename===kind&&file.fileStatus==='READY'&&
  typeof file.updatedAt==='string'&&Number.isFinite(Date.parse(file.updatedAt))&&
  source?.fileSize===bytes&&typeof source.url==='string'&&
  (kind==='MediaImage'||file.status==='READY'&&typeof file.filename==='string'&&!!file.filename&&
   /^video\/[\w.+-]+$/.test(source.mimeType)&&Array.isArray(file.sources)&&
   file.sources.some(rendition=>rendition?.mimeType==='video/mp4'&&typeof rendition.url==='string'));
}

function originalLocator(file){
 try{
  const url=publicHttps(nativeOriginal(file).url);
  return url.hash||url.pathname==='/'?null:url.origin+url.pathname;
 }catch{return null;}
}

async function calibrationFile(shop,search,stop){
 const cursors=new Set(),seen=new Set();
 let after=null;
 for(;;){
  const {nodes,pageInfo}=await readPage(shop,search,stop,{after});
  if(!nodes.length)return null;
  for(const file of nodes){
   const type=FILE.exec(file?.id??'')?.[1];
   if(!type||file.__typename!==type||seen.has(file.id)||seen.size===MAX_CANDIDATES)throw incomplete();
   seen.add(file.id);
  }
  const control=nodes.find(file=>{
   const size=nativeOriginal(file)?.fileSize;
   return positiveId(size)&&size>1&&size<2147483647&&readyFile(file,size)&&originalLocator(file);
  });
  if(control)return control;
  if(!pageInfo.hasNextPage||seen.size===MAX_CANDIDATES)throw unavailable();
  after=nextCursor(pageInfo,cursors);
 }
}

async function calibrate(shop,search,stop){
 const control=await calibrationFile(shop,search,stop);
 if(!control)return false;
 const bytes=nativeOriginal(control).fileSize,id=MEDIA.exec(control.id)[2];
 const [positive,smaller,larger]=await Promise.all([bytes,bytes-1,bytes+1]
  .map(size=>readPage(shop,search,stop,{bytes:size,id,first:2})));
 const [observed]=positive.nodes;
 if(positive.pageInfo.hasNextPage||positive.nodes.length!==1||
    !readyFile(observed,bytes)||observed.id!==control.id||observed.updatedAt!==control.updatedAt||
    originalLocator(observed)!==originalLocator(control)||
    [smaller,larger].some(result=>result.pageInfo.hasNextPage||result.nodes.length))throw incomplete();
 // The exact ID can succeed even if Shopify fails to find the same file in the unqualified bucket.
 const bucket=await readSizeFiles(bytes,shop,search,stop,{calibration:{verified:true}});
 const direct=bucket.find(file=>file.id===control.id);
 if(!direct||direct.updatedAt!==control.updatedAt||originalLocator(direct)!==originalLocator(control))throw incomplete();
 return true;
}

export async function readSizeFiles(bytes,shop,search,stop,{allowMissingDiagnostics=false,calibration={}}={}){
 if(!positiveId(bytes))throw incomplete();
 const files=[],cursors=new Set(),ids=new Set();
 let after=null,lastId=0n;
 for(;;){
  let page;
  try{
   page=await readPage(shop,search,stop,{bytes,after});
   if(!page.diagnostics&&!calibration.verified){
    if(await calibrate(shop,search,stop))calibration.verified=true;
    else if(after!==null||page.nodes.length||page.pageInfo.hasNextPage)throw incomplete();
   }
  }catch(error){
   if(allowMissingDiagnostics&&after===null&&error.code==='STORECLONE_SIZE_DIAGNOSTICS_UNAVAILABLE')throw error;
   throw incomplete();
  }
  for(const file of page.nodes){
   if(!readyFile(file,bytes)||files.length===MAX_CANDIDATES||ids.has(file.id))throw incomplete();
   const id=BigInt(MEDIA.exec(file.id)[2]);
   if(id<lastId)throw incomplete();
   ids.add(file.id);
   lastId=id;
   files.push(file);
  }
  if(!page.pageInfo.hasNextPage)return files;
  if(files.length===MAX_CANDIDATES)throw incomplete();
  after=nextCursor(page.pageInfo,cursors);
 }
}
