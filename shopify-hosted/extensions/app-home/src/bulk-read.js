import {translate} from './i18n.js';
import {sleep} from './values.js';
import {normalizedCatalogTitle} from './catalog.js';
// Optional read-only Shopify Bulk API acceleration. The returned signed URL
// is never retained or logged. No customer/order data and no bulk writes.
const docs={
 products:'query BulkCatalogProducts{products{edges{node{id handle title vendor productType metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}}}',
 collections:'query BulkCatalogCollections{collections{edges{node{id handle title metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}}}'
};
const MAX=250000,MAX_BYTES=64*1024*1024;
export function createCatalogIndex(collectTitles){
 const handles=new Map(),identities=new Map(),vendors=new Set(),types=new Set(),titles=new Set();
 return {
  add({id,handle,title,vendor,productType,metafield}){
   if(handles.has(handle))return false;
   handles.set(handle,id);
   if(vendor)vendors.add(vendor);
   if(productType)types.add(productType);
   if(collectTitles&&title)titles.add(normalizedCatalogTitle(title));
   let marker;
   try{const value=JSON.parse(metafield?.value);if(Array.isArray(value)&&value.length===2)marker=JSON.stringify(value)}catch{}
   if(marker)identities.set(marker,identities.has(marker)?null:{id,handle});
   return true;
  },
  result:()=>({handles,identities,vendors:[...vendors],types:[...types],titles}),
 };
}
export function bulkResultUrl(raw){
 const u=new URL(raw);
 if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||!['storage.googleapis.com','shopify-bulk-operations.storage.googleapis.com'].includes(u.hostname))throw Error(translate('bulkHost'));
 return u.href;
}
export async function readBulkRows(response,consume,{expected,maxRows=MAX,maxBytes=MAX_BYTES,stop=()=>false}={}){
 if(!response.ok||!response.body?.getReader)throw Error(translate('bulkStream'));
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let buffer='',count=0,bytes=0;
 function line(l){if(!l.trim())return;if(l.length>32768)throw Error(translate('e_bulk_81'));const value=JSON.parse(l);if(value.__parentId||!value.id||++count>maxRows)throw Error(translate('bulkRow'));consume(value)}
 try{
  while(true){
   if(stop())throw Error(translate('q2b'));
   const {done,value}=await reader.read();if(done)break;
   bytes+=value.byteLength;if(bytes>maxBytes)throw Error(translate('bulkLimit'));
   buffer+=decoder.decode(value,{stream:true});let end;
   while((end=buffer.indexOf('\n'))>=0){line(buffer.slice(0,end));buffer=buffer.slice(end+1)}
   if(buffer.length>32768)throw Error(translate('e_bulk_82'));
  }
  buffer+=decoder.decode();line(buffer);
  if(count!==expected)throw Error(translate('e_bulk_83'));
  return count;
 }finally{await reader.cancel().catch(()=>{});}
}
export async function bulkCatalog(kind,query,{fetcher=fetch,stop=()=>false,progress=()=>{},delay=sleep,polls=120,collectTitles=false}={}){
 if(typeof STORECLONE_TARGETED_PRODUCT_LINKS!=='undefined'&&STORECLONE_TARGETED_PRODUCT_LINKS)throw Error('This action uses targeted catalog reads.');
 if(!Object.hasOwn(docs,kind))throw Error(translate('e_bulk_84'));
 if(stop())throw Error(translate('q2b'));
 const {bulkOperationRunQuery:r}=await query('mutation CatalogBulkRead($document:String!){bulkOperationRunQuery(query:$document){bulkOperation{id status} userErrors{field code}}}',{document:docs[kind]});
 const id=r?.bulkOperation?.id;if(r?.userErrors?.length||!/^gid:\/\/shopify\/BulkOperation\/\d+$/.test(id||''))throw Error(translate('e_bulk_86'));
 let op;
 for(let i=0;i<polls;i++){
  if(stop())throw Error(translate('bulkStop'));
  const data=await query('query CatalogBulkStatus($id:ID!){bulkOperation(id:$id){id status objectCount rootObjectCount url}}',{id});
  op=data.bulkOperation;if(!op||op.id!==id)throw Error(translate('e_bulk_86'));
  progress(kind,Number(op.rootObjectCount||0));
  if(op.status==='COMPLETED')break;
  if(!['CREATED','RUNNING'].includes(op.status))throw Error(translate('e_bulk_87'));
  await delay(1500);
 }
 const count=Number(op?.rootObjectCount),objects=Number(op?.objectCount);
 if(op?.status!=='COMPLETED'||!Number.isSafeInteger(count)||count<0||count>MAX||objects!==count)throw Error(translate('bulkSize'));
 const index=createCatalogIndex(collectTitles);
 if(count){
  const gid=new RegExp('^gid://shopify/'+(kind==='products'?'Product':'Collection')+'/\\d+$');
  const url=bulkResultUrl(op.url);
  const res=await fetcher(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});
  await readBulkRows(res,row=>{
   if(!gid.test(row.id)||typeof row.handle!=='string'||!row.handle||!index.add(row))throw Error(translate('bulkId'));
  },{expected:count,stop});
 }
 return index.result();
}
