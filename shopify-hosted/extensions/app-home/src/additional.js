import {fingerprint,readRunLedger} from './run-ledger.js';
import {wooRead,wooPages} from './woo.js';
import {reviewExtras,orderArchive,cutoverWindow,assertWindow,categoryMenu,publicMedia} from './fidelity.js';
import {sourceConfiguration} from './configuration.js';
import {previewMappedProduct,mappedProductAction,previewCustomerMerge,customerMergeAction} from './mapped-updates.js';
import {adminQuery,readDestination} from './admin.js';
import {descriptionHtml,publicHttps} from './catalog.js';
import {normalizeCustomer,normalizeOrder,normalizeCoupon,cents,reviewExport,refundExport,exportCsv} from './history-normalize.js';

export const modules={customers:'Customers and addresses',orders:'Historical orders',reviews:'Product reviews (CSV)',refund_archive:'Refund archive (CSV)',coupons:'Discount coupons',pages:'WordPress pages',posts:'WordPress posts',redirects:'Product URL redirects',product_updates:'Update explicitly mapped products',customer_merge:'Fill missing customer details',orders_audit:'Order financial reconciliation (CSV)',category_menu:'Category hierarchy menu',media:'WordPress media files',configuration:'Shipping and tax configuration (CSV)'};
const access={customers:['write_customers'],orders:['write_customers','write_orders','read_all_orders'],coupons:['write_discounts'],pages:['write_content'],posts:['write_content'],redirects:['write_online_store_navigation','read_products'],reviews:['read_products'],refund_archive:[],product_updates:['write_products'],customer_merge:['write_customers'],orders_audit:['read_orders','read_all_orders'],category_menu:['write_online_store_navigation','read_products'],media:['read_files','write_files'],configuration:[],draft_archive:['write_products']};
export const exportOnly=k=>['reviews','refund_archive','orders_audit','configuration'].includes(k);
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
export async function sourcePage(conn,entity,page,fetcher,params={},perPage=100){
 const path={refund_archive:'orders',orders_audit:'orders',reviews:'products/reviews',redirects:'products',product_updates:'products',customer_merge:'customers',category_menu:'products/categories'}[entity]||entity;
 if(['pages','posts','media'].includes(entity)){
  const u=new URL(conn.url+'/wp-json/wp/v2/'+entity);
  for(const [k,v] of Object.entries({page,per_page:perPage,orderby:'id',order:'asc',...(entity==='media'?{media_type:'image',_fields:'id,media_type,mime_type,source_url,alt_text'}:{status:'publish',_fields:'id,slug,status,title,content,excerpt,link'})}))u.searchParams.set(k,String(v));
  const r=await fetcher(u.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error('WordPress public REST content unavailable.');
  return {body:await r.json(),total:r.headers.get('x-wp-total'),pages:r.headers.get('x-wp-totalpages')};
 }
 return wooRead(conn,fetcher)(path,{page,per_page:perPage,orderby:'id',order:'asc',...params});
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
export async function scanAdditional(conn,{entity,page=1,blogHandle='',demo=false,authorized=false,expectedTotal,previousLastId,mappedProducts,options={}},query=adminQuery,fetcher=fetch){
 if(!authorized)throw Error('Confirm authorization to read source data.');
 if(!Number.isSafeInteger(page)||page<1||page>2000)throw Error('Select a source page from 1 to 2,000.');
 const shop=await verifyAccess(query,entity);
 const params=cutoverWindow(options.modifiedAfter,options.modifiedBefore);
 if(params.modified_after&&!['orders','orders_audit','product_updates'].includes(entity))throw Error('UTC change windows are supported for orders and mapped products.');
 const read=wooRead(conn,fetcher);
 if(entity==='configuration'){
  if(page!==1)throw Error('Configuration is a single source snapshot.');
  const config=await sourceConfiguration(conn,fetcher);
  return {entity,shop,origin:conn.url,page:1,total:config.length,pages:1,demo,options,records:config.map((payload,i)=>({position:i+1,token:String(i),payload}))};
 }
 if(entity==='category_menu'){
  if(page!==1)throw Error('Category menu uses a single complete hierarchy.');
  const categories=await wooPages(read,'products/categories',{cap:250});
  const {collectionMappings}=await readDestination(query);
  const menu=categoryMenu(categories,collectionMappings,conn.url);
  const token=await digest(JSON.stringify([conn.url,entity]));
  return {entity,shop,origin:conn.url,page:1,total:1,pages:1,demo,options,records:[{position:1,token,...(menu.issues.length||!menu.items.length?{issue:'Category hierarchy has '+menu.issues.length+' missing/deep/unmapped terms or no eligible links. Import collections and resolve hierarchy first.'}:{payload:{handle:'storeclone-woo-'+token.slice(0,16),title:'Imported WooCommerce categories',items:menu.items}})}]};
 }
 const response=await sourcePage(conn,entity,page,fetcher,params),counts=pageCheck(response,page);
 assertWindow(response.body,params);
 if(expectedTotal!=null&&expectedTotal!==counts.total)throw Error('Source record count changed. Restart with a frozen source.');
 if(previousLastId!=null&&response.body.length&&response.body[0].id<=previousLastId)throw Error('Source records overlapped across pages. Restart with a frozen source.');
 const catalog=['coupons'].includes(entity)?await readDestination(query):null;
 const mapping=['orders','reviews','redirects','product_updates','coupons'].includes(entity)?(mappedProducts??catalog?.productMappings??(await readDestination(query)).productMappings):null;
 const sourceCurrency=['coupons','product_updates'].includes(entity)?(await read('settings/general/woocommerce_currency')).body.value:null;
 if(entity==='product_updates'&&sourceCurrency!==shop.currencyCode)throw Error('Mapped updates require identical source and destination currencies.');
 const blogId=entity==='posts'?await resolveBlog(query,blogHandle):null;
 const records=[];
 for(const r of demo?response.body.slice(0,5):response.body){
  // No source identifiers or personal fields are retained in persistent app storage.
  const baseToken=await digest(JSON.stringify([conn.url,entity==='orders_audit'?'orders':entity,r.id]));
  const token=options.modifiedAfter||['product_updates','customer_merge'].includes(entity)?await digest(JSON.stringify([baseToken,r.date_modified_gmt||'',options])):baseToken,tag='scwoo-'+baseToken.slice(0,48);
  const record={token,position:records.length+1,revision:await digest(JSON.stringify([r.id,r.date_modified_gmt||'',r.date_created_gmt||'',r.modified_gmt||'']))};
  try{
   if(entity==='customers')record.payload=normalizeCustomer(r,tag);
   else if(entity==='orders')record.payload=await normalizeHistorical(r,tag,shop.currencyCode,read,options);
   else if(entity==='coupons')record.payload=normalizeCoupon(r,shop.currencyCode,sourceCurrency,{productIds:list(r.product_ids).map(id=>mappedProduct(mapping,conn.url,id).id),collectionIds:list(r.product_categories).map(id=>{const c=catalog?.collectionMappings?.get(JSON.stringify([conn.url,'woo:category:'+id]));if(!c?.id)throw Error('Coupon category mapping missing.');return c.id})});
   else if(entity==='reviews')record.payload={...reviewExport(r,mappedProduct(mapping,conn.url,r.product_id).handle),...reviewExtras(r,conn.url,options)};
   else if(entity==='refund_archive'){if(!list(r.refunds).length){record.skip=true}else record.payload=refundExport(r)}
   else if(entity==='customer_merge'){
    const p=normalizeCustomer(r,'scwoo-'+(await digest(JSON.stringify([conn.url,'customers',r.id]))).slice(0,48)),id=await exactCustomer(query,p.input.email);
    if(!id)record.issue='No existing customer with this exact email; run customer import first.';
    else record.payload=await previewCustomerMerge(p,id,query);
   }
   else if(entity==='product_updates')record.payload=await previewMappedProduct(r,conn.url,mappedProduct(mapping,conn.url,r.id),read,query,{location:options.location||'',fields:options.updateFields});
   else if(entity==='orders_audit'){
    let normalized,reason='';
    try{normalized=await normalizeHistorical(r,tag,shop.currencyCode,read,options)}catch(e){reason=e.message}
    const matches=await readOrderAudit(query,tag);
    const a=matches.length===1?matches[0]:null;
    const expected=normalized&&a&&orderMatches(normalized,a);
    record.payload={...orderArchive(r,reason||(!a?'Destination order missing':expected?'Matched financial totals/status':'Destination differs; inspect before adjustment')),destination_order_id:a?.id||'',destination_total:a?.totalPriceSet?.shopMoney?.amount||'',destination_tax:a?.totalTaxSet?.shopMoney?.amount||'',destination_financial_status:a?.displayFinancialStatus||'',destination_fulfillment_status:a?.displayFulfillmentStatus||'',match:expected?'matched':matches.length>1?'ambiguous':'review'};
   }
   else if(entity==='media')record.payload={...publicMedia(r,conn.url),filename:'storeclone-'+token.slice(0,32)+'.'+new URL(r.source_url).pathname.split('.').at(-1).toLowerCase(),duplicateResolutionMode:'RAISE_ERROR'};
   else if(entity==='pages'||entity==='posts')record.payload={input:contentInput(r,entity,blogId)};
   else if(entity==='redirects'){
    const m=mappedProduct(mapping,conn.url,r.id);
    record.payload={id:m.id,input:{path:oldPath(r.permalink,conn.url),target:'/products/'+m.handle}};
   }
  }catch(e){record.issue=e.message}
  records.push(record);
 }
 return {entity,shop,origin:conn.url,page,...counts,records,mapping,demo,options,lastSourceId:response.body.at(-1)?.id??null};
}
async function normalizeHistorical(r,tag,currency,read,options){
 const terminal=options.terminalOrders===true;
 const refundDetails=terminal&&list(r.refunds).length?await wooPages(read,'orders/'+r.id+'/refunds',{cap:250}):[];
 return normalizeOrder(r,tag,currency,{terminal,refundDetails});
}
async function orderMoneyCheck(query,id){
 const {order}=await query('query ImportedOrderMoney($id:ID!){order(id:$id){id cancelledAt displayFinancialStatus totalReceivedSet{shopMoney{amount}} totalRefundedSet{shopMoney{amount}} netPaymentSet{shopMoney{amount}} transactions{kind status}}}',{id});
 if(!order||order.id!==id)throw Error('Created order could not be reconciled.');
 return order;
}
async function cancelImportedUnpaid(query,id){
 // Only called for a freshly created, unpaid order with zero Shopify
 // transactions. Never cancel an existing order or release an authorization.
 const current=await orderMoneyCheck(query,id);
 if(current.cancelledAt||current.transactions.length||cents(current.totalReceivedSet.shopMoney.amount)!==0||cents(current.totalRefundedSet.shopMoney.amount)!==0||current.displayFinancialStatus!=='PENDING')throw Error('Imported unpaid order unexpectedly has payment or cancellation history.');
 const {orderCancel:r}=await query('mutation ImportUnpaidCancellation($id:ID!){orderCancel(orderId:$id,reason:OTHER,refundMethod:{originalPaymentMethodsRefund:false},restock:false,notifyCustomer:false,staffNote:"Imported unpaid WooCommerce cancellation; original date in order attributes."){job{id done} orderCancelUserErrors{code field}}}',{id});
 if(r?.orderCancelUserErrors?.length||!r?.job?.id)throw Error('Cancellation was not confirmed; inspect created order.');
 for(let i=0;i<20;i++){
  const a=await orderMoneyCheck(query,id);
  if(a.cancelledAt){if(cents(a.totalReceivedSet.shopMoney.amount)!==0||cents(a.totalRefundedSet.shopMoney.amount)!==0)throw Error('Unexpected payment activity during cancellation.');return a;}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 throw Error('Cancellation is still unconfirmed; inspect the destination before resuming.');
}
async function readOrderAudit(query,tag){
 const {orders}=await query('query CutoverOrderAudit($q:String!){orders(first:3,query:$q){nodes{id tags totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus processedAt cancelledAt totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}}} pageInfo{hasNextPage}}}',{q:'tag:'+quote(tag)});
 const matches=orders.nodes.filter(o=>o.tags.includes(tag));
 if(orders.pageInfo.hasNextPage||matches.length!==orders.nodes.length)throw Error('Order lookup is ambiguous or access is incomplete.');
 return matches;
}
function orderMatches(p,a){
 try{return cents(a.totalPriceSet.shopMoney.amount)===p.expectedTotal&&cents(a.totalTaxSet.shopMoney.amount)===p.expectedTax&&a.totalPriceSet.shopMoney.currencyCode===p.input.currency&&(p.cancellation?['VOIDED','PENDING','EXPIRED'].includes(a.displayFinancialStatus):a.displayFinancialStatus===p.financialStatus)&&new Date(a.processedAt).getTime()===new Date(p.input.processedAt).getTime()&&(!p.input.fulfillmentStatus||a.displayFulfillmentStatus===p.input.fulfillmentStatus)&&(!p.cancellation||!!a.cancelledAt)&&(!p.expectedRefund||cents(a.totalRefundedSet.shopMoney.amount)===p.expectedRefund&&cents(a.netPaymentSet.shopMoney.amount)===p.expectedTotal-p.expectedRefund)}catch{return false}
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
 const m=a.metafield;let pending=null,recent=[],cursor=null;
 if(!/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(a?.id||'')||m&&typeof m.compareDigest!=='string')throw Error('Shopify checkpoint unavailable.');
 if(m){const v=JSON.parse(m.value);if(v.pending!==null&&(!/^[a-f0-9]{64}$/.test(v.pending?.token||'')||!Object.hasOwn(access,v.pending?.entity)))throw Error('Migration lock is invalid.');pending=v.pending;recent=v.recent||[];cursor=v.cursor||null;if(cursor&&(!/^[a-f0-9]{64}$/.test(cursor.key)||!/^[a-f0-9]{64}$/.test(cursor.fingerprint)||typeof cursor.outcomes!=='string'||!/^[csr]{0,100}$/.test(cursor.outcomes)))throw Error('Stored record cursor invalid.');if(!Array.isArray(recent)||recent.length>500||recent.some(t=>! /^[a-f0-9]{64}$/.test(t)))throw Error('Migration history checkpoint is invalid.');}
 return {ownerId:a.id,compareDigest:m?.compareDigest??null,pending,recent,cursor};
}
async function writeLock(query,lock,pending,recent=lock.recent,cursor=lock.cursor){
 const {metafieldsSet:r}=await query('mutation HistoryCheckpoint($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code}}}',{fields:[{ownerId:lock.ownerId,namespace:'storeclone',key:LOCK,type:'json',value:JSON.stringify({pending,recent,cursor}),compareDigest:lock.compareDigest}]});
 if(r?.userErrors?.length||!r?.metafields?.[0]?.compareDigest)throw Error('Another migration session changed the checkpoint. Reopen the app.');
 return {...lock,compareDigest:r.metafields[0].compareDigest,pending,recent,cursor};
}
export async function clearHistoryLock(query=adminQuery,confirmed=false){
 if(!confirmed)throw Error('Inspect the prior write in Shopify before clearing the checkpoint.');
 const lock=await readHistoryLock(query);if(lock.pending){if(Date.now()-(lock.pending.started||0)<15*60*1000)throw Error('A write may still be active. Reconcile it after closing all other sessions and after 15 minutes.');await writeLock(query,lock,null);}
}
// Preview only current run's own still-draft products; never delete records.
const runMarker=(p,id,origin)=>{try{return p?.run?.value===id&&JSON.parse(p.source?.value)?.[0]===origin}catch{return false}};
export async function scanRunDrafts(query=adminQuery){
 const {value:run}=await readRunLedger(query);
 if(!run||run.lease||!['complete','review'].includes(run.report.state))throw Error('Close or finish the full migration first.');
 const shop=await verifyAccess(query,'draft_archive'),records=[];let after=null,pages=0;
 do{
  const {products}=await query('query RunDraftPreview($after:String){products(first:250,after:$after,query:"status:draft"){nodes{id handle status updatedAt run:metafield(namespace:"$app",key:"storeclone_run_id"){value} source:metafield(namespace:"$app",key:"storeclone_source_identity"){value}} pageInfo{hasNextPage endCursor}}}',{after});
  for(const p of products.nodes){if(runMarker(p,run.id,run.report.origin)&&p.status==='DRAFT')records.push({position:records.length+1,token:await fingerprint([run.id,p.id,'archive']),handle:p.handle,payload:{id:p.id,runId:run.id,origin:run.report.origin,updatedAt:p.updatedAt}});if(records.length===100)break}
  const next=products.pageInfo.hasNextPage?products.pageInfo.endCursor:null;if(next&&next===after||++pages>1000)throw Error('Draft scan pagination limit.');after=next;
 }while(after&&records.length<100);
 return {entity:'draft_archive',shop,records};
}
async function archiveRunDraft(p,query){
 const {value:run}=await readRunLedger(query);if(!run||run.lease||run.id!==p.runId||!['complete','review'].includes(run.report.state))throw Error('Migration changed after rollback preview.');
 const {product}=await query('query RunDraftCheck($id:ID!){product(id:$id){id status updatedAt run:metafield(namespace:"$app",key:"storeclone_run_id"){value} source:metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}',{id:p.id});
 if(product?.status==='ARCHIVED'&&runMarker(product,p.runId,p.origin))return null;
 if(!runMarker(product,p.runId,p.origin)||product.status!=='DRAFT'||product.updatedAt!==p.updatedAt)throw Error('Draft changed since rollback preview.');
 return async()=>{const {productUpdate:r}=await query('mutation RunDraftArchive($product:ProductUpdateInput!){productUpdate(product:$product){product{id status} userErrors{field}}}',{product:{id:p.id,status:'ARCHIVED'}});if(r?.userErrors?.length||r?.product?.id!==p.id||r.product.status!=='ARCHIVED')throw Error('Archive outcome uncertain.');return r.product};
}
async function action(plan,row,query){
 const {entity}=plan,p=row.payload;
 if(entity==='draft_archive')return archiveRunDraft(p,query);
 if(entity==='product_updates')return mappedProductAction(p,query);
 if(entity==='customer_merge')return customerMergeAction(p,query);
 if(entity==='category_menu'){
  const {menus}=await query('query WooCategoryMenu{menus(first:250){nodes{id handle} pageInfo{hasNextPage}}}');
  if(menus.nodes.some(m=>m.handle===p.handle))return null;
  if(menus.pageInfo.hasNextPage)throw Error('Menu list exceeds safe lookup limit.');
  return async()=>{const r=checked(await query('mutation WooCategoryMenuCreate($title:String!,$handle:String!,$items:[MenuItemCreateInput!]!){menuCreate(title:$title,handle:$handle,items:$items){menu{id handle} userErrors{field}}}',p),'menuCreate','menu');if(r.handle!==p.handle)throw Error('Menu handle not verified.');return r;};
 }
 if(entity==='media'){
  const {files}=await query('query WooMediaLookup($q:String!){files(first:5,query:$q){nodes{id fileStatus} pageInfo{hasNextPage}}}',{q:'filename:'+quote(p.filename)});
  if(files.nodes.length===1&&!files.pageInfo.hasNextPage){if(files.nodes[0].fileStatus==='FAILED')throw Error('Prior media processing failed.');return null;}
  if(files.nodes.length||files.pageInfo.hasNextPage)throw Error('Media filename match ambiguous.');
  return async()=>{const {fileCreate:r}=await query('mutation WooMediaCreate($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{field}}}',{files:[p]});if(r?.userErrors?.length||r?.files?.length!==1||!r.files[0].id||r.files[0].fileStatus==='FAILED')throw Error('Media submission not confirmed.');return r.files[0];};
 }
 if(entity==='customers'){
  if(await exactCustomer(query,p.input.email))return null;
  return async()=>checked(await query('mutation HistoryCustomerCreate($input:CustomerInput!){customerCreate(input:$input){customer{id} userErrors{field}}}',{input:{...p.input,addresses:p.addresses}}),'customerCreate','customer');
 }
 if(entity==='orders'){
  const tag=p.input.tags[0],{orders}=await query('query HistoryOrder($q:String!){orders(first:2,query:$q){nodes{id tags} pageInfo{hasNextPage}}}',{q:'tag:'+quote(tag)});
  const matches=orders.nodes.filter(o=>o.tags.includes(tag));
  if(matches.length===1&&orders.nodes.length===1&&!orders.pageInfo.hasNextPage){if(plan.options?.modifiedAfter||plan.options?.auditExisting||p.cancellation||p.expectedRefund){const actual=await readOrderAudit(query,tag);if(actual.length!==1||!orderMatches(p,actual[0]))throw Error('Existing order differs from source; reconcile instead of rewriting financial history.');}return null;}
  if(orders.nodes.length||orders.pageInfo.hasNextPage)throw Error('Order duplicate lookup ambiguous.');
  let customer=await exactCustomer(query,p.mail);
  if(p.sourceCustomerId){const customerTag='scwoo-'+(await digest(JSON.stringify([plan.origin,'customers',p.sourceCustomerId]))).slice(0,48);const {customers}=await query('query HistoryMappedCustomer($q:String!){customers(first:3,query:$q){nodes{id tags} pageInfo{hasNextPage}}}',{q:'tag:'+quote(customerTag)});const matches=customers.nodes.filter(c=>c.tags.includes(customerTag));if(customers.pageInfo.hasNextPage||matches.length!==customers.nodes.length||matches.length>1||matches[0]&&customer&&matches[0].id!==customer)throw Error('Customer source mapping conflicts with order email.');customer=matches[0]?.id||customer;}
  const order={...p.input,lineItems:await historicalLines(plan,p.lineItems,query)};
  if(p.sourceCustomerId&&!customer)throw Error('Registered customer not mapped by exact email. Migrate customers first.');
  if(customer)order.customer={toAssociate:{id:customer}};
  return async()=>{
   const result=checked(await query('mutation HistoryOrderCreate($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus} userErrors{field}}}',{order,options:{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false}}),'orderCreate','order');
   if(cents(result.totalPriceSet.shopMoney.amount)!==p.expectedTotal||cents(result.totalTaxSet.shopMoney.amount)!==p.expectedTax||result.totalPriceSet.shopMoney.currencyCode!==order.currency||result.displayFinancialStatus!==p.financialStatus||order.fulfillmentStatus==='FULFILLED'&&result.displayFulfillmentStatus!=='FULFILLED')throw Error('Order totals or statuses require reconciliation.');
   if(p.expectedRefund){const actual=await orderMoneyCheck(query,result.id);if(cents(actual.totalRefundedSet.shopMoney.amount)!==p.expectedRefund||cents(actual.netPaymentSet.shopMoney.amount)!==p.expectedTotal-p.expectedRefund||actual.displayFinancialStatus!==p.financialStatus)throw Error('Recorded refund ledger could not be reconciled.');}
   if(p.cancellation)await cancelImportedUnpaid(query,result.id);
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
export async function executeAdditional(plan,{query=adminQuery,confirmed=false,stop=()=>false,progress=()=>{},resumeKey}={}){
 if(!confirmed||exportOnly(plan.entity))throw Error('Explicit write confirmation is required.');
 const shop=await verifyAccess(query,plan.entity);
 if(shop.myshopifyDomain!==plan.shop.myshopifyDomain||shop.currencyCode!==plan.shop.currencyCode)throw Error('Destination changed. Rescan.');
 let lock=await readHistoryLock(query);if(lock.pending)throw Error('An earlier write requires reconciliation before continuing.');
 let cursor=null;
 if(resumeKey){
  if(plan.records.length>100||!/^[a-f0-9]{64}$/.test(resumeKey))throw Error('Invalid resumable page.');
  const signature=await fingerprint(plan.records.map(r=>[r.position,r.token,r.revision||'']));
  if(lock.cursor?.key===resumeKey){
   if(lock.cursor.fingerprint!==signature||lock.cursor.outcomes.length>plan.records.length)throw Error('Source page changed since checkpoint; do not resume.');
   cursor=lock.cursor;
  }else{
   cursor={key:resumeKey,fingerprint:signature,outcomes:''};
   lock=await writeLock(query,lock,null,lock.recent,cursor);
  }
 }
 const decode={c:'created',s:'skipped',r:'review'};
 const results=cursor?[...cursor.outcomes].map((code,i)=>({position:plan.records[i].position,status:decode[code]})):[];
 const advance=status=>cursor?{...cursor,outcomes:cursor.outcomes+({created:'c',skipped:'s',review:'r'}[status])}:lock.cursor;
 for(const row of plan.records.slice(results.length)){
  if(stop())break;
  let status='review';
  if(row.skip||(!['product_updates','customer_merge','collection_merge','draft_archive'].includes(plan.entity)&&!plan.options?.modifiedAfter&&!plan.options?.auditExisting&&lock.recent.includes(row.token)))status='skipped';
  else if(!row.issue){
   // Atomically claim before duplicate lookup or mutation.
   try{lock=await writeLock(query,lock,{entity:plan.entity,token:row.token,started:Date.now()})}
   catch{throw Error('Migration checkpoint changed. Reconnect before continuing.')}
   let write;
   try{write=await action(plan,row,query)}catch{
    const next=advance('review');lock=await writeLock(query,lock,null,lock.recent,next);if(cursor)cursor=next;
    results.push({position:row.position,status:'review'});progress([...results]);continue;
   }
   try{
    if(write)await write();
    status=write?'created':'skipped';
    const next=advance(status);
    lock=await writeLock(query,lock,null,[...lock.recent.filter(t=>t!==row.token),row.token].slice(-500),next);if(cursor)cursor=next;
   }catch{
    // Preserve pending claim, do not advance durable cursor or retry.
    results.push({position:row.position,status:'review'});progress([...results]);break;
   }
   results.push({position:row.position,status});progress([...results]);continue;
  }
  if(cursor){const next=advance(status);lock=await writeLock(query,lock,null,lock.recent,next);cursor=next}
  results.push({position:row.position,status});progress([...results]);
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
 const summary={entity:first.entity,origin:first.origin,destination:first.shop.myshopifyDomain,total:first.total,pages:first.pages,options:first.options||{},startPage:first.page,nextPage:first.page,processed:0,created:0,skipped:0,review:0,exceptions:[],omittedExceptions:0,state:'running'};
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
    plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle,authorized:true,expectedTotal:first.total,previousLastId:plan.lastSourceId,mappedProducts:first.mapping,options:first.options||{}},query,fetcher);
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
