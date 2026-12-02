import {translate} from './i18n.js';
import {publicHttps} from './catalog.js';
import {originalImageMatches,readImageProof} from './image-proof.js';
import {sleep} from './values.js';

const sameVideo=(file,input)=>/^gid:\/\/shopify\/Video\/\d+$/.test(file.id)&&file.filename===input.filename;
export const imageFilename=url=>new URL(url).pathname.split('/').at(-1);
const fileName=file=>file.filename||imageFilename(file.image?.url||file.url);
export function readyMedia(file,input,filename=input.filename){
 if(file?.fileStatus!=='READY'||(file.alt||'')!==(input.alt||''))return false;
 if(input.contentType==='VIDEO')return sameVideo(file,input)&&file.status==='READY'&&
  file.originalSource?.mimeType===input.mimeType&&file.sources?.some(source=>source.mimeType==='video/mp4');
 return /^gid:\/\/shopify\/MediaImage\/\d+$/.test(file.id)&&
  (!filename||file.image?.url&&new URL(file.image.url).pathname.endsWith('/'+filename));
}

export async function mediaFiles(query,names){
 const unique=[...new Set(names)],groups=new Map(),ids=new Set();
 for(let i=0;i<unique.length;i+=50){
  const batch=unique.slice(i,i+50),first=Math.max(5,batch.length+1);
  const {files}=await query('query WooMediaLookup($q:String!,$first:Int!){files(first:$first,query:$q){nodes{id fileStatus alt updatedAt ... on MediaImage{image{url} imageOriginalSource:originalSource{url fileSize}} ... on GenericFile{url} ... on Model3d{filename} ... on Video{filename status originalSource{mimeType} sources{mimeType}}} pageInfo{hasNextPage}}}',{
   q:batch.map(name=>'filename:'+JSON.stringify(name)).join(' OR '),first
  });
  if(!Array.isArray(files?.nodes)||files.nodes.length>first||files.pageInfo?.hasNextPage!==false)throw Error(translate('z1c'));
  for(const file of files.nodes){
   if(!/^gid:\/\/shopify\/(MediaImage|Video|GenericFile|Model3d)\/[1-9]\d*$/.test(file?.id||'')||ids.has(file.id))throw Error(translate('z1c'));
   const name=fileName(file);
   if(!batch.includes(name))throw Error(translate('z1c'));
   ids.add(file.id);
   if(!groups.has(name))groups.set(name,[]);
   groups.get(name).push(file);
  }
 }
 return groups;
}

export async function wordPressMediaFiles(query,inputs){
 const names=new Set(inputs.map(input=>input.filename));
 const primary=await mediaFiles(query,names);
 const candidates=inputs.map(input=>{
  if(primary.has(input.filename)||input.contentType!=='IMAGE')return input.filename;
  return imageFilename(input.originalSource);
 });
 const fallback=await mediaFiles(query,candidates.filter(name=>!names.has(name)));
 return candidates.map(filename=>({filename,nodes:primary.get(filename)||fallback.get(filename)||[]}));
}

export async function stageMedia(input,query,fetcher){
 const error=()=>Error(translate('z1d'));
 let file;
 if(input.contentType==='IMAGE'){
  const proof=input.imageHash&&await readImageProof(input.originalSource,fetcher);
  if(!proof||proof.hash!==input.imageHash)throw error();
  file=proof.blob.slice(0,proof.blob.size,input.mimeType);
 }else{
  const response=await fetcher(input.originalSource,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});
  const size=Number(response.headers.get('content-length'));
  const mime=response.headers.get('content-type')?.split(';')[0].trim();
  if(response.status!==200||mime!==input.mimeType||!Number.isSafeInteger(size)||size<1||size>1e9){
   await response.body?.cancel();
   throw error();
  }
  file=await response.blob();
  if(file.size!==size)throw error();
 }
 const {stagedUploadsCreate:staging}=await query('mutation StoreCloneStageVideo($input:[StagedUploadInput!]!){stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}} userErrors{field}}}',{
  input:[{filename:input.filename,mimeType:input.mimeType,fileSize:String(file.size),resource:input.contentType,httpMethod:'POST'}]
 });
 if(staging?.userErrors?.length||staging?.stagedTargets?.length!==1)throw error();
 const target=staging.stagedTargets[0],resource=publicHttps(target.resourceUrl);
 const form=new FormData();
 for(const {name,value} of target.parameters)form.append(name,value);
 form.append('file',file,input.filename);
 const upload=await fetcher(publicHttps(target.url).href,{method:'POST',body:form,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});
 if(!upload.ok)throw error();
 return resource.href;
}

export async function createReadyMedia(input,query,stagedUrl,fetcher=fetch){
 const {mimeType,imageHash,...fileInput}=input;
 if(mimeType){
  if(!stagedUrl)throw Error(translate('z1d'));
  fileInput.originalSource=stagedUrl;
 }
 const {fileCreate:r}=await query('mutation StoreCloneSharedImage($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus alt ... on MediaImage{image{url}} ... on Video{filename status originalSource{mimeType} sources{mimeType}}} userErrors{field}}}',{files:[fileInput]});
 if(r?.userErrors?.length||r?.files?.length!==1||!r.files[0].id)throw Error(translate('fileUpload'));
 let file=r.files[0];const id=file.id;
 const read=async()=>{
  const {node}=await query('query StoreCloneSharedImageStatus($id:ID!){node(id:$id){... on File{id fileStatus alt} ... on MediaImage{image{url} imageOriginalSource:originalSource{url fileSize}} ... on Video{filename status originalSource{mimeType} sources{mimeType}}}}',{id});
  if(node?.id!==id)throw Error(translate('q2d'));
  return node;
 };
 for(let i=0;i<8&&(file.fileStatus==='UPLOADED'||file.fileStatus==='PROCESSING'||file.status==='PROCESSING'||file.status==='UPLOADED');i++){
  await sleep(Math.min(500*2**i,4000));
  file=await read();
 }
 // Shopify confirmed this specific upload stopped. Other incomplete results remain uncertain.
 if(input.contentType==='VIDEO'&&sameVideo(file,input)&&file.fileStatus==='FAILED'&&file.status==='FAILED')
  return {reviewReason:translate('videoRejected')};
 if(!readyMedia(file,input))throw Error(translate('fileWait'));
 if(imageHash){
  try {
   const current=file.imageOriginalSource?file:await read();
   if(readyMedia(current,input)&&await originalImageMatches(imageHash,current.imageOriginalSource,fetcher))return {id};
  }catch{}
  return {id,reviewReason:translate('z1b')};
 }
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
