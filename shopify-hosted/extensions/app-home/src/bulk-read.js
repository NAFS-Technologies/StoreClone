// Optional read-only Shopify Bulk API acceleration. The returned signed URL
// is never retained or logged. No customer/order data and no bulk writes.
const docs={
 products:'query BulkCatalogProducts{products{edges{node{id handle vendor productType metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}}}',
 collections:'query BulkCatalogCollections{collections{edges{node{id handle metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}}}'
};
const MAX=250000,MAX_BYTES=64*1024*1024;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function bulkResultUrl(raw){
 const u=new URL(raw);
 if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash||!['storage.googleapis.com','shopify-bulk-operations.storage.googleapis.com'].includes(u.hostname))throw Error('Unexpected Shopify bulk export host. Use ordinary pagination.');
 return u.href;
}
export async function readBulkRows(response,consume,{expected,maxRows=MAX,maxBytes=MAX_BYTES,stop=()=>false}={}){
 if(!response.ok||!response.body?.getReader)throw Error('Bulk result cannot be streamed in this hosted runtime.');
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let buffer='',count=0,bytes=0;
 function line(l){if(!l.trim())return;if(l.length>32768)throw Error('Unexpected oversized bulk row.');const value=JSON.parse(l);if(value.__parentId||!value.id||++count>maxRows)throw Error('Invalid or oversized bulk catalog result.');consume(value)}
 try{
  while(true){
   if(stop())throw Error('Scan stopped.');
   const {done,value}=await reader.read();if(done)break;
   bytes+=value.byteLength;if(bytes>maxBytes)throw Error('Bulk export exceeds memory-safe limits.');
   buffer+=decoder.decode(value,{stream:true});let end;
   while((end=buffer.indexOf('\n'))>=0){line(buffer.slice(0,end));buffer=buffer.slice(end+1)}
   if(buffer.length>32768)throw Error('Bulk row exceeds safe limit.');
  }
  buffer+=decoder.decode();line(buffer);
  if(count!==expected)throw Error('Bulk result count does not reconcile.');
  return count;
 }finally{await reader.cancel().catch(()=>{});}
}
export async function bulkCatalog(kind,query,{fetcher=fetch,stop=()=>false,progress=()=>{},delay=sleep,polls=120}={}){
 if(!Object.hasOwn(docs,kind))throw Error('Unsupported bulk resource.');
 if(stop())throw Error('Scan stopped.');
 const {bulkOperationRunQuery:r}=await query('mutation CatalogBulkRead($document:String!){bulkOperationRunQuery(query:$document){bulkOperation{id status} userErrors{field code}}}',{document:docs[kind]});
 const id=r?.bulkOperation?.id;if(r?.userErrors?.length||!/^gid:\/\/shopify\/BulkOperation\/\d+$/.test(id||''))throw Error('Shopify bulk read unavailable.');
 let op;
 for(let i=0;i<polls;i++){
  if(stop())throw Error('Scan stopped; the read-only Shopify export may finish independently.');
  const data=await query('query CatalogBulkStatus($id:ID!){bulkOperation(id:$id){id status objectCount rootObjectCount url}}',{id});
  op=data.bulkOperation;if(!op||op.id!==id)throw Error('Shopify bulk operation unavailable.');
  progress(kind,Number(op.rootObjectCount||0));
  if(op.status==='COMPLETED')break;
  if(!['CREATED','RUNNING'].includes(op.status))throw Error('Shopify bulk read did not complete.');
  await delay(1500);
 }
 const count=Number(op?.rootObjectCount),objects=Number(op?.objectCount);
 if(op?.status!=='COMPLETED'||!Number.isSafeInteger(count)||count<0||count>MAX||objects!==count)throw Error('Bulk result size or status is unsupported.');
 const handles=new Map(),identities=new Map(),vendors=new Set(),types=new Set();
 const consume=row=>{
  if(!new RegExp('^gid://shopify/'+(kind==='products'?'Product':'Collection')+'/\\d+$').test(row.id)||typeof row.handle!=='string'||!row.handle||handles.has(row.handle))throw Error('Duplicate or invalid bulk resource identity.');
  handles.set(row.handle,row.id);if(row.vendor)vendors.add(row.vendor);if(row.productType)types.add(row.productType);
  let marker;try{const value=JSON.parse(row.metafield?.value);if(Array.isArray(value)&&value.length===2)marker=JSON.stringify(value)}catch{}
  if(marker)identities.set(marker,identities.has(marker)?null:{id:row.id,handle:row.handle});
 };
 if(count){
  const url=bulkResultUrl(op.url);
  const res=await fetcher(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});
  await readBulkRows(res,consume,{expected:count,stop});
 }
 return {handles,identities,vendors:[...vendors],types:[...types]};
}
