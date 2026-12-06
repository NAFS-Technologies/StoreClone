import {positiveId,sameJson} from '../../app-home/src/values.js';

const PAGE_SIZE=25, MAX_CANDIDATES=100;
const IMAGE=/^gid:\/\/shopify\/MediaImage\/([1-9]\d*)$/;
const SIZE_FILES='query WordPressImageWitnessSizeFiles($first:Int!,$after:String,$filter:String!){shop{myshopifyDomain} files(first:$first,after:$after,sortKey:ID,query:$filter){nodes{__typename id updatedAt fileStatus alt ... on MediaImage{image{url} imageOriginalSource:originalSource{url fileSize}}} pageInfo{hasNextPage endCursor}}}';
const incomplete=()=>Object.assign(Error('Shopify could not verify the exact-size Files search.'),{code:'STORECLONE_SIZE_SEARCH_UNVERIFIED'});
const unavailable=()=>Object.assign(Error('Shopify did not return the exact-size Files search diagnostics.'),{code:'STORECLONE_SIZE_DIAGNOSTICS_UNAVAILABLE'});

export async function searchWordPressImageSizes(document,variables){
 let response;
 try{
  response=await fetch('shopify:admin/api/2026-10/graphql.json',{
   method:'POST',headers:{'Content-Type':'application/json','Shopify-Search-Query-Debug':'1'},signal:AbortSignal.timeout(30000),
   body:JSON.stringify({query:document,variables}),
  });
 }catch{throw unavailable();}
 if(response.status!==200||response.redirected)throw unavailable();
 try{return await response.json();}
 catch{throw incomplete();}
}

export async function readSizeFiles(bytes,shop,search,stop,{allowMissingDiagnostics=false}={}){
 if(!positiveId(bytes))throw incomplete();
 const filter='original_upload_size:'+bytes, files=[], cursors=new Set();
 let after=null,lastId=0n;
 for(;;){
  if(stop())throw incomplete();
  const firstLookup=allowMissingDiagnostics&&after===null;
  const response=await search(SIZE_FILES,{first:PAGE_SIZE,after,filter}).catch(error=>{
   if(firstLookup&&error.code==='STORECLONE_SIZE_DIAGNOSTICS_UNAVAILABLE')throw error;
   throw incomplete();
  });
  if(response?.errors!==undefined&&(!Array.isArray(response.errors)||response.errors.length)||
     response?.data?.shop?.myshopifyDomain!==shop.myshopifyDomain)throw incomplete();
  const diagnostics=response.extensions?.search;
  if(diagnostics===undefined)throw firstLookup?unavailable():incomplete();
  if(!Array.isArray(diagnostics)||diagnostics.length!==1)throw incomplete();
  const [report]=diagnostics;
  const parsed=report?.parsed;
  if(!sameJson(report?.path,['files'])||report.query!==filter||
     report.warnings!==undefined&&(!Array.isArray(report.warnings)||report.warnings.length)||
     Object.keys(parsed??{}).length!==2||parsed.field!=='original_upload_size'||parsed.match_all!==String(bytes))throw incomplete();

  const {nodes,pageInfo}=response.data.files??{};
  if(!Array.isArray(nodes)||nodes.length>PAGE_SIZE||typeof pageInfo?.hasNextPage!=='boolean'||
     after!==null&&!nodes.length||pageInfo.hasNextPage&&nodes.length!==PAGE_SIZE)throw incomplete();
  for(const file of nodes){
   const digits=IMAGE.exec(file?.id??'')?.[1];
   if(!digits||file.__typename!=='MediaImage'||file.fileStatus!=='READY'||typeof file.updatedAt!=='string'||
      !Number.isFinite(Date.parse(file.updatedAt))||file.imageOriginalSource?.fileSize!==bytes||
      typeof file.imageOriginalSource.url!=='string'||files.length===MAX_CANDIDATES)throw incomplete();
   const id=BigInt(digits);
   if(id<=lastId)throw incomplete();
   lastId=id;
   files.push(file);
  }
  if(!pageInfo.hasNextPage)return files;
  after=pageInfo.endCursor;
  if(typeof after!=='string'||!after||cursors.has(after)||files.length===MAX_CANDIDATES)throw incomplete();
  cursors.add(after);
 }
}
