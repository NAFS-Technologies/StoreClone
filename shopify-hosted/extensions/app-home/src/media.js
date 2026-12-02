import {translate} from './i18n.js';
import {publicHttps} from './catalog.js';
import {sleep} from './values.js';

const sameVideo=(file,input)=>/^gid:\/\/shopify\/Video\/\d+$/.test(file.id)&&file.filename===input.filename;
export function readyMedia(file,input){
 if(file?.fileStatus!=='READY'||(file.alt||'')!==(input.alt||''))return false;
 if(input.contentType==='VIDEO')return sameVideo(file,input)&&file.status==='READY'&&
  file.originalSource?.mimeType===input.mimeType&&file.sources?.some(source=>source.mimeType==='video/mp4');
 return /^gid:\/\/shopify\/MediaImage\/\d+$/.test(file.id)&&
  (!input.filename||file.image?.url&&new URL(file.image.url).pathname.endsWith('/'+input.filename));
}

export async function mediaFiles(query,names){
 const {files}=await query('query WooMediaLookup($q:String!,$first:Int!){files(first:$first,query:$q){nodes{id fileStatus alt updatedAt ... on MediaImage{image{url} imageOriginalSource:originalSource{url fileSize}} ... on Video{filename status originalSource{mimeType} sources{mimeType}}} pageInfo{hasNextPage}}}',{
  q:names.map(name=>'filename:'+JSON.stringify(name)).join(' OR '),first:Math.max(5,names.length+1)
 });
 if(!Array.isArray(files?.nodes)||files.pageInfo?.hasNextPage!==false)throw Error(translate('z1c'));
 return files.nodes;
}

export async function stageVideo(input,query,fetcher){
 const error=()=>Error(translate('z1d'));
 const response=await fetcher(input.originalSource,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});
 const size=Number(response.headers.get('content-length'));
 const mime=response.headers.get('content-type')?.split(';')[0].trim();
 if(response.status!==200||mime!==input.mimeType||!Number.isSafeInteger(size)||size<1||size>1e9){
  await response.body?.cancel();
  throw error();
 }
 const video=await response.blob();
 if(video.size!==size)throw error();
 const {stagedUploadsCreate:staging}=await query('mutation StoreCloneStageVideo($input:[StagedUploadInput!]!){stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}} userErrors{field}}}',{
  input:[{filename:input.filename,mimeType:mime,fileSize:String(size),resource:'VIDEO',httpMethod:'POST'}]
 });
 if(staging?.userErrors?.length||staging?.stagedTargets?.length!==1)throw error();
 const target=staging.stagedTargets[0],resource=publicHttps(target.resourceUrl);
 const form=new FormData();
 for(const {name,value} of target.parameters)form.append(name,value);
 form.append('file',video,input.filename);
 const upload=await fetcher(publicHttps(target.url).href,{method:'POST',body:form,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});
 if(!upload.ok)throw error();
 return resource.href;
}

export async function createReadyMedia(input,query,stagedUrl){
 const {mimeType,...fileInput}=input;
 if(mimeType){
  if(!stagedUrl)throw Error(translate('z1d'));
  fileInput.originalSource=stagedUrl;
 }
 const {fileCreate:r}=await query('mutation StoreCloneSharedImage($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus alt ... on MediaImage{image{url}} ... on Video{filename status originalSource{mimeType} sources{mimeType}}} userErrors{field}}}',{files:[fileInput]});
 if(r?.userErrors?.length||r?.files?.length!==1||!r.files[0].id)throw Error(translate('fileUpload'));
 let file=r.files[0];const id=file.id;
 for(let i=0;i<8&&(file.fileStatus==='UPLOADED'||file.fileStatus==='PROCESSING'||file.status==='PROCESSING'||file.status==='UPLOADED');i++){
  await sleep(Math.min(500*2**i,4000));
  const result=await query('query StoreCloneSharedImageStatus($id:ID!){node(id:$id){... on File{id fileStatus alt} ... on MediaImage{image{url}} ... on Video{filename status originalSource{mimeType} sources{mimeType}}}}',{id});file=result.node;
  if(file?.id!==id)throw Error(translate('q2d'));
 }
 // Shopify confirmed this specific upload stopped. Other incomplete results remain uncertain.
 if(input.contentType==='VIDEO'&&sameVideo(file,input)&&file.fileStatus==='FAILED'&&file.status==='FAILED')
  return {reviewReason:translate('videoRejected')};
 if(!readyMedia(file,input))throw Error(translate('fileWait'));
 return {id};
}

// Same public URL AND alt text only. Never match by filename, replace merchant
// files, or claim byte-identical content when a browser cannot read the bytes.
export function sharedImages(plan,query){
 const key=f=>f?.originalSource?JSON.stringify([f.originalSource,f.alt||'']):null;
 const counts=new Map(),cache=new Map();
 for(const {input} of plan.products){
  for(const f of input?.files||[]){const k=key(f);if(k)counts.set(k,(counts.get(k)||0)+1)}
  for(const {file} of input?.variants||[]){const k=key(file);if(k)counts.set(k,2)}
 }
 async function file(f){
   const k=key(f);if(!k||counts.get(k)<2)return f;
   if(!cache.has(k))cache.set(k,createReadyMedia({originalSource:f.originalSource,alt:f.alt||'',contentType:'IMAGE'},query));
   return cache.get(k);
 }
 return async input=>{
   const out={...input};
   if(input.files){
    out.files=[];
    for(const f of input.files)out.files.push(await file(f));
   }
   if(input.variants){
    out.variants=[];
    for(const v of input.variants)out.variants.push(v.file?{...v,file:await file(v.file)}:v);
   }
   return out;
 };
}
