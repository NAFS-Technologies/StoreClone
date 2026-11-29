import {wooRead} from './woo.js';
import {adminQuery,readDestination} from './admin.js';
import {descriptionHtml,publicHttps} from './catalog.js';
import {normalizeCustomer,normalizeOrder,normalizeCoupon,cents,reviewExport,refundExport,exportCsv} from './history-normalize.js';

export const modules={customers:'Customers and addresses',orders:'Historical orders',reviews:'Product reviews (CSV)',refund_archive:'Refund archive (CSV)',coupons:'Discount coupons',pages:'WordPress pages',posts:'WordPress posts',redirects:'Product URL redirects'};
const access={customers:['write_customers'],orders:['write_customers','write_orders','read_all_orders'],coupons:['write_discounts'],pages:['write_content'],posts:['write_content'],redirects:['write_online_store_navigation','read_products'],reviews:['read_products'],refund_archive:[]};
const exportOnly=k=>k==='reviews'||k==='refund_archive';
const quote=s=>'"'+String(s).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),x=>x.toString(16).padStart(2,'0')).join('');
const list=x=>Array.isArray(x)?x:[];
function checked(data,key,record){
 const result=data?.[key];if(!result||result.userErrors?.length||!result[record]?.id)throw Error('Shopify write was not confirmed. Inspect the destination.');
 return result[record];
}
export async function verifyAccess(query,entity){
 if(!Object.hasOwn(access,entity))throw Error('Choose supported data.');
 const {currentAppInstallation,shop}=await query('query HistoryPermissions{currentAppInstallation{id accessScopes{handle}} shop{myshopifyDomain currencyCode}}');
 const granted=new Set(currentAppInstallation.accessScopes.map(s=>s.handle));
 const missing=access[entity].filter(s=>!granted.has(s)&&!(s.startsWith('read_')&&granted.has('write_'+s.slice(5))));
 if(missing.length)throw Error('Missing Shopify permissions: '+missing.join(', ')+'. Update the app registration and reauthorize.');
 return shop;
}
async function sourcePage(conn,entity,page,fetcher){
 const path={refund_archive:'orders',reviews:'products/reviews',redirects:'products'}[entity]||entity;
 if(entity==='pages'||entity==='posts'){
  const u=new URL(conn.url+'/wp-json/wp/v2/'+entity);
  for(const [k,v] of Object.entries({page,per_page:100,orderby:'id',order:'asc',status:'publish',_fields:'id,slug,status,title,content,excerpt,link'}))u.searchParams.set(k,String(v));
  const r=await fetcher(u.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error('WordPress public REST content unavailable.');
  return {body:await r.json(),total:r.headers.get('x-wp-total'),pages:r.headers.get('x-wp-totalpages')};
 }
 return wooRead(conn,fetcher)(path,{page,per_page:100,orderby:'id',order:'asc'});
}
function pageCheck(r,page){
 if(!Array.isArray(r.body)||r.body.length>100||r.body.some((x,i)=>!Number.isSafeInteger(x.id)||x.id<=0||i&&r.body[i-1].id>=x.id))throw Error('Source pagination is invalid.');
 if(r.total==null||r.pages==null)throw Error('Expose X-WP-Total and X-WP-TotalPages in WooCommerce CORS headers to reconcile complete migration.');
 const total=Number(r.total),pages=Number(r.pages);
 if(!Number.isSafeInteger(total)||total<0||total>200000||pages!==Math.ceil(total/100)||r.body.length!==Math.min(100,Math.max(0,total-(page-1)*100))||page>Math.max(1,pages))throw Error('Source page count changed or exceeds 200,000 records. Freeze source writes and rescan.');
 return {total,pages};
}
function contentInput(r,entity,blogId){
 if(r.status!=='publish'||r.content?.protected||! /^[a-z0-9][a-z0-9-]{0,254}$/.test(r.slug||''))throw Error('Unsupported content');
 const title=String(r.title?.rendered||'').replace(/<[^>]*>/g,'').trim().slice(0,255),body=descriptionHtml(r.content?.rendered);
 if(!title||!body||body.length>500000)throw Error('Missing or oversized content');
 return {title,handle:r.slug,body,isPublished:false,...(entity==='posts'?{blogId,author:{name:'Imported WordPress author'},summary:descriptionHtml(r.excerpt?.rendered)}:{})};
}
function oldPath(url,origin){
 const u=publicHttps(url);if(u.origin!==new URL(origin).origin||u.search||u.hash||u.pathname==='/'||u.pathname.includes('//')||/^\/(?:admin|apps|cart|checkout|orders|services|shop|account|policies|tools|community|products|collections|pages|blogs)(?:\/|$)/i.test(u.pathname)||!/^\/[a-zA-Z0-9._~%/-]+$/.test(u.pathname))throw Error('Unsafe source redirect path');
 return u.pathname.replace(/\/+$/,'');
}
function mappedProduct(mapping,origin,id){
 const result=mapping?.get(JSON.stringify([origin,'woo:'+id]));if(!result?.id)throw Error('Product mapping missing or ambiguous. Import catalog first.');
 return result;
}
async function resolveBlog(query,handle){
 if(!/^[a-z0-9][a-z0-9-]{0,254}$/.test(handle||''))throw Error('Enter an existing Shopify blog handle.');
 const {blogs}=await query('query ImportBlogs{blogs(first:100){nodes{id handle} pageInfo{hasNextPage}}}');
 const found=blogs.nodes.filter(b=>b.handle===handle);
 if(found.length!==1||blogs.pageInfo.hasNextPage)throw Error('Choose a unique existing Shopify blog.');
 return found[0].id;
}
export async function scanAdditional(conn,{entity,page=1,blogHandle='',demo=false,authorized=false,expectedTotal,previousLastId,mappedProducts},query=adminQuery,fetcher=fetch){
 if(!authorized)throw Error('Confirm authorization to read source data.');
 if(!Number.isSafeInteger(page)||page<1||page>2000)throw Error('Select a source page from 1 to 2,000.');
 const shop=await verifyAccess(query,entity);
 const response=await sourcePage(conn,entity,page,fetcher),counts=pageCheck(response,page);
 if(expectedTotal!=null&&expectedTotal!==counts.total)throw Error('Source record count changed. Restart with a frozen source.');
 if(previousLastId!=null&&response.body.length&&response.body[0].id<=previousLastId)throw Error('Source records overlapped across pages. Restart with a frozen source.');
 const mapping=['orders','reviews','redirects'].includes(entity)?(mappedProducts??(await readDestination(query)).productMappings):null;
 const sourceCurrency=entity==='coupons'?(await wooRead(conn,fetcher)('settings/general/woocommerce_currency')).body.value:null;
 const blogId=entity==='posts'?await resolveBlog(query,blogHandle):null;
 const records=[];
 for(const r of demo?response.body.slice(0,5):response.body){
  // No source identifiers or personal fields are retained in persistent app storage.
  const token=await digest(JSON.stringify([conn.url,entity,r.id])),tag='scwoo-'+token.slice(0,48);
  const record={token,position:records.length+1};
  try{
   if(entity==='customers')record.payload=normalizeCustomer(r,tag);
   else if(entity==='orders')record.payload=normalizeOrder(r,tag,shop.currencyCode);
   else if(entity==='coupons')record.payload=normalizeCoupon(r,shop.currencyCode,sourceCurrency);
   else if(entity==='reviews')record.payload=reviewExport(r,mappedProduct(mapping,conn.url,r.product_id).handle);
   else if(entity==='refund_archive'){if(!list(r.refunds).length){record.skip=true}else record.payload=refundExport(r)}
   else if(entity==='pages'||entity==='posts')record.payload={input:contentInput(r,entity,blogId)};
   else if(entity==='redirects'){
    const m=mappedProduct(mapping,conn.url,r.id);
    record.payload={id:m.id,input:{path:oldPath(r.permalink,conn.url),target:'/products/'+m.handle}};
   }
  }catch(e){record.issue=e.message}
  records.push(record);
 }
 return {entity,shop,origin:conn.url,page,...counts,records,mapping,demo,lastSourceId:response.body.at(-1)?.id??null};
}
async function exactCustomer(query,mail){
 if(!mail)return null;
 const {customers}=await query('query HistoryCustomer($q:String!){customers(first:10,query:$q){nodes{id defaultEmailAddress{emailAddress}} pageInfo{hasNextPage}}}',{q:'email:'+quote(mail)});
 const matches=customers.nodes.filter(c=>c.defaultEmailAddress?.emailAddress?.toLowerCase()===mail);
 if(matches.length>1||customers.pageInfo.hasNextPage||customers.nodes.length&&matches.length!==customers.nodes.length)throw Error('Customer match is ambiguous or protected fields are unavailable.');
 return matches[0]?.id||null;
}
async function historicalLines(plan,lines,query){
 const cache=new Map(),out=[];
 for(const line of lines){
  const {sourceProductId,sourceVariationId,originalSubtotal,...input}=line;
  const map=plan.mapping?.get(JSON.stringify([plan.origin,'woo:'+sourceProductId]));
  if(map?.id){
   if(!cache.has(map.id)){
    const {product}=await query('query HistoryVariants($id:ID!){product(id:$id){variants(first:250){nodes{id sku} pageInfo{hasNextPage}}}}',{id:map.id});
    cache.set(map.id,product?.variants&&!product.variants.pageInfo.hasNextPage?product.variants.nodes:[]);
   }
   const vars=cache.get(map.id),matches=input.sku?vars.filter(v=>v.sku===input.sku):!sourceVariationId&&vars.length===1?vars:[];
   if(matches.length===1)input.variantId=matches[0].id;
  }
  input.properties=[{name:'WooCommerce product ID',value:String(sourceProductId||'')},{name:'WooCommerce variation ID',value:String(sourceVariationId||'')},{name:'Original subtotal',value:originalSubtotal}];
  out.push(input);
 }
 return out;
}
// A shop-scoped compare-and-set lock persists only a hashed record token, no PII.
// Any uncertain mutation leaves the lock in place; a merchant must reconcile before continuing.
const LOCK='history_pending_v1';
export async function readHistoryLock(query=adminQuery){
 const {currentAppInstallation:a}=await query('query HistoryLock{currentAppInstallation{id metafield(namespace:"storeclone",key:"history_pending_v1"){value compareDigest}}}');
 const m=a.metafield;let pending=null,recent=[];
 if(!/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(a?.id||'')||m&&typeof m.compareDigest!=='string')throw Error('Shopify checkpoint unavailable.');
 if(m){const v=JSON.parse(m.value);if(v.pending!==null&&(!/^[a-f0-9]{64}$/.test(v.pending?.token||'')||!Object.hasOwn(modules,v.pending?.entity)))throw Error('Migration lock is invalid.');pending=v.pending;recent=v.recent||[];if(!Array.isArray(recent)||recent.length>500||recent.some(t=>! /^[a-f0-9]{64}$/.test(t)))throw Error('Migration history checkpoint is invalid.');}
 return {ownerId:a.id,compareDigest:m?.compareDigest??null,pending,recent};
}
async function writeLock(query,lock,pending,recent=lock.recent){
 const {metafieldsSet:r}=await query('mutation HistoryCheckpoint($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code}}}',{fields:[{ownerId:lock.ownerId,namespace:'storeclone',key:LOCK,type:'json',value:JSON.stringify({pending,recent}),compareDigest:lock.compareDigest}]});
 if(r?.userErrors?.length||!r?.metafields?.[0]?.compareDigest)throw Error('Another migration session changed the checkpoint. Reopen the app.');
 return {...lock,compareDigest:r.metafields[0].compareDigest,pending,recent};
}
export async function clearHistoryLock(query=adminQuery,confirmed=false){
 if(!confirmed)throw Error('Inspect the prior write in Shopify before clearing the checkpoint.');
 const lock=await readHistoryLock(query);if(lock.pending){if(Date.now()-(lock.pending.started||0)<15*60*1000)throw Error('A write may still be active. Reconcile it after closing all other sessions and after 15 minutes.');await writeLock(query,lock,null);}
}
async function action(plan,row,query){
 const {entity}=plan,p=row.payload;
 if(entity==='customers'){
  if(await exactCustomer(query,p.input.email))return null;
  return async()=>checked(await query('mutation HistoryCustomerCreate($input:CustomerInput!){customerCreate(input:$input){customer{id} userErrors{field}}}',{input:{...p.input,addresses:p.addresses}}),'customerCreate','customer');
 }
 if(entity==='orders'){
  const tag=p.input.tags[0],{orders}=await query('query HistoryOrder($q:String!){orders(first:2,query:$q){nodes{id tags} pageInfo{hasNextPage}}}',{q:'tag:'+quote(tag)});
  const matches=orders.nodes.filter(o=>o.tags.includes(tag));
  if(matches.length===1&&orders.nodes.length===1&&!orders.pageInfo.hasNextPage)return null;
  if(orders.nodes.length||orders.pageInfo.hasNextPage)throw Error('Order duplicate lookup ambiguous.');
  const customer=await exactCustomer(query,p.mail),order={...p.input,lineItems:await historicalLines(plan,p.lineItems,query)};
  if(p.sourceCustomerId&&!customer)throw Error('Registered customer not mapped by exact email. Migrate customers first.');
  if(customer)order.customer={toAssociate:{id:customer}};
  return async()=>{
   const result=checked(await query('mutation HistoryOrderCreate($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus} userErrors{field}}}',{order,options:{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false}}),'orderCreate','order');
   if(cents(result.totalPriceSet.shopMoney.amount)!==p.expectedTotal||cents(result.totalTaxSet.shopMoney.amount)!==p.expectedTax||result.totalPriceSet.shopMoney.currencyCode!==order.currency||result.displayFinancialStatus!==p.financialStatus||order.fulfillmentStatus==='FULFILLED'&&result.displayFulfillmentStatus!=='FULFILLED')throw Error('Order totals or statuses require reconciliation.');
   return result;
  };
 }
 if(entity==='coupons'){
  const {codeDiscountNodeByCode}=await query('query HistoryCoupon($code:String!){codeDiscountNodeByCode(code:$code){id}}',{code:p.input.code});
  if(codeDiscountNodeByCode)return null;
  return async()=>checked(await query('mutation HistoryCouponCreate($input:DiscountCodeBasicInput!){discountCodeBasicCreate(basicCodeDiscount:$input){codeDiscountNode{id} userErrors{field}}}',{input:p.input}),'discountCodeBasicCreate','codeDiscountNode');
 }
 if(entity==='pages'||entity==='posts'){
  const post=entity==='posts',resource=post?'articles':'pages',field=post?'article':'page',type=post?'Article':'Page';
  const data=await query('query HistoryContent($q:String!){'+resource+'(first:10,query:$q){nodes{id handle '+(post?'blog{id}':'')+'} pageInfo{hasNextPage}}}',{q:'handle:'+quote(p.input.handle)+(post?' blog_id:'+p.input.blogId.split('/').at(-1):'')});
  const found=data[resource];if(found.nodes.some(x=>x.handle===p.input.handle&&(!post||x.blog.id===p.input.blogId)))return null;
  if(found.nodes.length||found.pageInfo.hasNextPage)throw Error('Content handle ambiguous.');
  return async()=>{const r=checked(await query('mutation HistoryContentCreate($input:'+type+'CreateInput!){'+field+'Create('+field+':$input){'+field+'{id isPublished} userErrors{field}}}',{input:p.input}),field+'Create',field);if(r.isPublished!==false)throw Error('Publication status not verified.');return r;};
 }
 if(entity==='redirects'){
  const {product}=await query('query HistoryRedirectProduct($id:ID!){product(id:$id){id handle status}}',{id:p.id});
  if(!product||product.status!=='ACTIVE'||'/products/'+product.handle!==p.input.target)throw Error('Publish mapped product before redirect creation.');
  const {urlRedirects}=await query('query HistoryRedirect($q:String!){urlRedirects(first:10,query:$q){nodes{id path target} pageInfo{hasNextPage}}}',{q:'path:'+quote(p.input.path)});
  const match=urlRedirects.nodes.find(x=>x.path===p.input.path);
  if(match?.target===p.input.target)return null;
  if(match||urlRedirects.pageInfo.hasNextPage)throw Error('Existing redirect conflict.');
  return async()=>{const r=checked(await query('mutation HistoryRedirectCreate($input:UrlRedirectInput!){urlRedirectCreate(urlRedirect:$input){urlRedirect{id path target} userErrors{field}}}',{input:p.input}),'urlRedirectCreate','urlRedirect');if(r.path!==p.input.path||r.target!==p.input.target)throw Error('Redirect target not verified.');return r;};
 }
 throw Error('Unsupported write module.');
}
export async function executeAdditional(plan,{query=adminQuery,confirmed=false,stop=()=>false,progress=()=>{}}={}){
 if(!confirmed||exportOnly(plan.entity))throw Error('Explicit write confirmation is required.');
 const shop=await verifyAccess(query,plan.entity);
 if(shop.myshopifyDomain!==plan.shop.myshopifyDomain||shop.currencyCode!==plan.shop.currencyCode)throw Error('Destination changed. Rescan.');
 let lock=await readHistoryLock(query);if(lock.pending)throw Error('An earlier write requires reconciliation before continuing.');
 const results=[];
 for(const row of plan.records){
  if(stop())break;
  let status='review';
  if(row.skip||lock.recent.includes(row.token))status='skipped';
  else if(!row.issue){
   // Claim first, then look for duplicates under the lock. No concurrent
   // import may perform a duplicate lookup before obtaining its claim.
   try{lock=await writeLock(query,lock,{entity:plan.entity,token:row.token,started:Date.now()})}
   catch{throw Error('Migration checkpoint changed. Reconnect before continuing.')}
   let write;
   try{write=await action(plan,row,query)}catch{
    // Pre-write exception: release the claim, retain only a generic exception.
    lock=await writeLock(query,lock,null);
    results.push({position:row.position,status:'review'});progress(results);continue;
   }
   try{
    if(write)await write();
    lock=await writeLock(query,lock,null,[...lock.recent.filter(t=>t!==row.token),row.token].slice(-500));
    status=write?'created':'skipped';
   }catch{
    // The write or its checkpoint may be uncertain. Keep the claim, stop and
    // never automatically retry. Raw API messages can contain personal data.
    results.push({position:row.position,status:'review'});progress(results);break;
   }
  }
  results.push({position:row.position,status});progress(results);
 }
 return results;
}
export function additionalCsv(plan,confirmed=false){
 if(!confirmed||!exportOnly(plan.entity))throw Error('Explicit export confirmation is required.');
 return exportCsv(plan.records.filter(r=>r.payload&&!r.issue).map(r=>r.payload));
}


// Foreground-only series: one immutable first-page preview, explicit permission
// to process all subsequent pages, and bounded memory/report state. The source
// must be frozen; count and cross-page monotonic ID checks fail closed.
export async function executeAdditionalSeries(first,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},checkpoint=()=>{},blogHandle=''}={}){
 if(!confirmed||first.demo||exportOnly(first.entity)||first.origin!==conn.url)throw Error('A confirmed non-demo native migration preview is required.');
 let plan=first;
 const summary={entity:first.entity,origin:first.origin,destination:first.shop.myshopifyDomain,total:first.total,pages:first.pages,startPage:first.page,nextPage:first.page,processed:0,created:0,skipped:0,review:0,exceptions:[],omittedExceptions:0,state:'running'};
 const snapshot=()=>({...summary,exceptions:[...summary.exceptions]});
 function report(page,rows){
  for(const row of rows){
   summary.processed++;
   if(row.status==='created')summary.created++;
   else if(row.status==='skipped')summary.skipped++;
   else{
    summary.review++;
    if(summary.exceptions.length<1000)summary.exceptions.push({page,position:row.position});
    else summary.omittedExceptions++;
   }
  }
 }
 const finish=async state=>{summary.state=state;await checkpoint(snapshot());return snapshot()};
 try{
  for(let page=first.page;page<=Math.max(1,first.pages);page++){
   summary.nextPage=page;
   if(stop())return await finish('paused');
   if(page!==first.page){
    plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle,authorized:true,expectedTotal:first.total,previousLastId:plan.lastSourceId,mappedProducts:first.mapping},query,fetcher);
    if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error('Destination changed during migration.');
   }
   // Persist the current source page before sending writes. On reload the
   // merchant must preview it again; a started mutation still has its CAS lock.
   await checkpoint(snapshot());
   const results=await executeAdditional(plan,{query,confirmed:true,stop,progress:r=>progress({...snapshot(),page,pageProcessed:r.length,pageTotal:plan.records.length})});
   report(page,results);
   const lock=await readHistoryLock(query);
   if(lock.pending||results.length<plan.records.length)return await finish(lock.pending?'review':'paused');
   summary.nextPage=page+1;
   await checkpoint(snapshot());
   progress({...snapshot(),page,pageProcessed:results.length,pageTotal:plan.records.length});
   if(stop())return await finish(summary.nextPage>first.pages?(summary.review?'review':'complete'):'paused');
  }
  return await finish(summary.review?'review':'complete');
 }catch{
  // Never retry a source or destination failure unattended. Resume from this
  // source page after a fresh authorization/preview and lock reconciliation.
  return await finish('interrupted');
 }
}
