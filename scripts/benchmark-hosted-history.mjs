import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {previewFullStore,executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

// Deterministic fixture-only benchmark. No network or real customer data.
// Generate one page at a time, run production normalization, validate every
// source ID boundary and prove the bounded persisted export checkpoint resumes.
const conn=connection('https://fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={name:'Synthetic',myshopifyDomain:'fixture.myshopify.com',currencyCode:'BDT'};
const scopes=['write_customers','write_orders','read_all_orders'].map(handle=>({handle}));
const date='2020-01-01T00:00:00';
const customer=id=>({id,email:'fixture-'+id+'@example.invalid',first_name:'Synthetic',last_name:String(id),billing:{country:'BD',address_1:'Fixture address'},date_modified_gmt:date});
const order=id=>({id,number:String(id),customer_id:id,currency:'BDT',status:'completed',date_created_gmt:date,date_modified_gmt:date,date_paid_gmt:date,date_completed_gmt:date,total:'100.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',line_items:[{product_id:1,variation_id:2,name:'Historical item',sku:'SYNTHETIC',quantity:1,subtotal:'100.00',total:'100.00',total_tax:'0.00'}],shipping_lines:[],refunds:[]});
const refund=id=>({id,number:String(id),currency:'BDT',status:'refunded',total:'100.00',refunds:[{id:id+1000000,total:'-100.00'}]});
const pageSize=100;
function source(total,make,entity){
 let reads=0;
 const fetcher=async(url,request)=>{
  const u=new URL(url);
  assert.equal(u.origin,conn.url);assert.equal(request.method,'GET');assert.equal(request.redirect,'error');
  assert.equal(u.searchParams.has('consumer_secret'),false);
  reads++;
  if(u.pathname.endsWith('woocommerce_currency'))return {ok:true,status:200,json:async()=>({value:'BDT'})};
  if(entity==='orders'&&u.pathname.endsWith('/products/1/variations')){
   assert.equal(u.searchParams.get('include'),null);
   assert.equal(u.searchParams.get('_fields'),'id,sku,attributes,virtual,global_unique_id');
   const siblings=[
    {id:2,sku:'SYNTHETIC',attributes:[{name:'Color',option:'Rose'}],virtual:false,global_unique_id:'0123456789012'},
    {id:3,sku:'SYNTHETIC-PEACH',attributes:[{name:'Color',option:'Peach'}],virtual:false},
   ];
   return new Response(JSON.stringify(siblings),{headers:{'X-WP-Total':String(siblings.length),'X-WP-TotalPages':'1'}});
  }
  assert.ok(u.pathname.endsWith('/'+entity));
  const per=Number(u.searchParams.get('per_page')),page=Number(u.searchParams.get('page'));
  assert.ok([1,pageSize].includes(per));assert.ok(page>=1);
  const start=(page-1)*per;
  return {ok:true,status:200,headers:{get:k=>k.toLowerCase()==='x-wp-total'?String(total):String(Math.ceil(total/per))},json:async()=>Array.from({length:Math.min(per,Math.max(0,total-start))},(_,i)=>make(start+i+1))};
 };
 return {fetcher,reads:()=>reads};
}
function metrics(label,start,records,reads,peak){
 const seconds=(performance.now()-start)/1000;
 console.log(JSON.stringify({fixture:label,records,sourceReads:reads,seconds:Number(seconds.toFixed(2)),recordsPerSecond:Math.round(records/seconds),peakRetainedHeapMiB:Number((peak/1048576).toFixed(1))}));
}
function memory(){global.gc?.();return process.memoryUsage().heapUsed}
const baseHeap=memory(),maxGrowth=128*1048576;
async function scan(entity,total,make){
 const src=source(total,make,entity),start=performance.now(),identity=JSON.stringify([conn.url,'woo:1']);
 const pageInfo={hasNextPage:false};
 const query=async q=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:scopes}};
  if(q.startsWith('query Destination'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[{id:'gid://shopify/Product/1',handle:'sample',metafield:{value:identity}}],pageInfo}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo}};
  throw Error('Unexpected synthetic scan operation');
 };
 let count=0,lastId,peak=baseHeap;
 for(let page=1;page<=Math.ceil(total/pageSize);page++){
  const result=await scanAdditional(conn,{entity,page,authorized:true,expectedTotal:total,previousLastId:lastId,mappedProducts:new Map()},query,src.fetcher);
  assert.equal(result.total,total);assert.equal(result.records.length,Math.min(pageSize,total-count));
  assert.ok(result.records.every(r=>r.payload&&!r.issue&&!r.skip));
  if(entity==='orders'){
   assert.ok(result.records.every(r=>r.payload.expectedTotal===10000&&r.payload.lineItems.length===1));
   const variants=result.mapping.get(identity)?.orderVariants;
   assert.equal(variants?.size,1);
   assert.deepEqual(variants.get(2),{sku:'SYNTHETIC',options:[['Color','Rose']],virtual:false,barcode:'0123456789012'});
  }
  count+=result.records.length;lastId=result.lastSourceId;assert.equal(lastId,count);
  if(page%100===0)peak=Math.max(peak,memory());
 }
 peak=Math.max(peak,memory());assert.equal(count,total);assert.ok(peak-baseHeap<maxGrowth,'retained heap growth exceeded 128 MiB');
 assert.equal(src.reads(),Math.ceil(total/pageSize)*(entity==='orders'?2:1));
 metrics(entity,start,count,src.reads(),peak);
}
async function resumableArchive(total){
 const src=source(total,refund,'orders'),start=performance.now(),saved=new Map();let revision=0,nextPage=1,exported=0,paused=false,peak=memory(),maxCheckpoint=0;
 const query=async(q,v)=>{
  if(q.startsWith('query Destination')||q.startsWith('query FullStoreIdentity'))return {shop};
  if(q.startsWith('query ProductHandles'))return {products:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:scopes}};
  const key=q.startsWith('query ReadAppField')?v.key:null;
  if(key)return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:saved.get(key)||null}};
  if((q.startsWith('mutation WriteAppField')&&v.fields[0].key==='full_run_v2')){
   const f=v.fields[0];assert.equal(f.compareDigest,saved.get(f.key)?.compareDigest??null);
   maxCheckpoint=Math.max(maxCheckpoint,Buffer.byteLength(f.value));
   const compareDigest=String(++revision);saved.set(f.key,{value:f.value,compareDigest});
   return {metafieldsSet:{metafields:[{compareDigest}],userErrors:[]}};
  }
  throw Error('Unexpected synthetic operation');
 };
 const onExport=async part=>{assert.equal(part.page,nextPage++);assert.equal(part.records,Math.min(pageSize,total-exported));assert.ok(part.csv.includes('source_order_id'));exported+=part.records;if(nextPage%100===0)peak=Math.max(peak,memory());return true};
 const preview=()=>previewFullStore(conn,{selected:['refund_archive']},{query,fetcher:src.fetcher,authorized:true});
 const args={query,fetcher:src.fetcher,confirmed:true,onExport,stop:()=>paused,checkpoint:r=>{if(r.modules[0].nextPage===Math.floor(total/pageSize/2)+1)paused=true}};
 const first=await executeFullStore(await preview(),conn,args);
 assert.equal(first.state,'paused');assert.ok(exported>0&&exported<total);
 paused=false;
 const second=await executeFullStore(await preview(),conn,{...args,resume:true,checkpoint:()=>{}});
 assert.equal(second.state,'complete');assert.equal(second.modules[0].processed,total);assert.equal(second.modules[0].exported,total);assert.equal(exported,total);assert.ok(maxCheckpoint<=95000);
 peak=Math.max(peak,memory());assert.ok(peak-baseHeap<maxGrowth,'retained heap growth exceeded 128 MiB');
 metrics('refund_archive pause/resume',start,total,src.reads(),peak);
 console.log(JSON.stringify({maxCheckpointBytes:maxCheckpoint,resumeCompleted:true,liveApiCalls:0}));
}
await scan('customers',132000,customer);
await scan('orders',198000,order);
await resumableArchive(100001);
console.log('PASS: 330,000 normalized synthetic customer/order records; 100,001 resumable archive rows. Mock source and Shopify checkpoint API only.');
