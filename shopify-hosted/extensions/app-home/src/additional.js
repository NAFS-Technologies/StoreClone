import {translate} from './i18n.js';
import {fingerprint} from './run-ledger.js';
import {lifecycleAction} from './order-lifecycle.js';
import {reconcileHistoricalOrder} from './order-reconcile.js';
import {contentMatch,readContentIndex} from './content-reconcile.js';
import {couponAction} from './coupon-sync.js';
import {reviewRevision} from './review-delta.js';
import {wooRead,wooPages} from './woo.js';
import {reviewExtras,orderArchive,cutoverWindow,assertWindow,categoryMenu,publicMedia} from './fidelity.js';
import {sourceConfiguration} from './configuration.js';
import {previewMappedProduct,mappedProductAction,previewCustomerMerge,customerMergeAction} from './mapped-updates.js';
import {adminQuery,readDestination} from './admin.js';
import {descriptionHtml,normalizedCatalogTitle,publicHttps} from './catalog.js';
import {normalizeCustomer,normalizeOrder,normalizeCoupon,normalizedPhone,cents,reviewExport,refundExport,exportCsv} from './history-normalize.js';

export const modules={customers:translate('r2'),orders:translate('r3'),reviews:translate('r4'),refund_archive:translate('r5'),coupons:translate('r6'),pages:translate('r7'),posts:translate('r8'),redirects:translate('r9'),product_updates:translate('ra'),customer_merge:translate('rb'),orders_audit:translate('rc'),category_menu:translate('rd'),media:translate('re'),configuration:translate('rf')};
const access={customers:['write_customers'],orders:['write_customers','write_orders','read_all_orders'],coupons:['write_discounts'],pages:['write_content'],posts:['write_content'],redirects:['write_online_store_navigation','read_products'],reviews:['read_products'],refund_archive:[],product_updates:['write_products'],customer_merge:['write_customers'],orders_audit:['read_orders','read_all_orders'],category_menu:['write_online_store_navigation','read_products'],media:['read_files','write_files'],configuration:[]};
export const exportOnly=k=>['reviews','refund_archive','orders_audit','configuration'].includes(k);
const quote=s=>'"'+String(s).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
const list=x=>Array.isArray(x)?x:[];
const CUSTOMER_REVIEW=translate('z0');
const ORDER_VARIANT_REVIEW=translate('zc');
const matchIssue={customers:'zz',orders:'zx',coupons:'y3a',pages:'z1i',posts:'z1i',media:'z1c'};
function checked(data,key,record){
 const result=data?.[key];if(!result||result.userErrors?.length||!result[record]?.id)throw Error(translate('z1'));
 return result[record];
}
export async function verifyAccess(query,entity){
 if(!Object.hasOwn(access,entity))throw Error(translate('z2'));
 const {currentAppInstallation,shop}=await query('query HistoryPermissions{currentAppInstallation{id accessScopes{handle}} shop{myshopifyDomain currencyCode plan{partnerDevelopment displayName}}}');
 const granted=new Set(currentAppInstallation.accessScopes.map(s=>s.handle));
 const missing=access[entity].filter(s=>!granted.has(s)&&!(s.startsWith('read_')&&granted.has('write_'+s.slice(5))));
 if(missing.length)throw Error(translate('tt')+missing.join(', ')+translate('z3'));
 return shop;
}
export async function checkHistoricalOrders(query = adminQuery) {
  await verifyAccess(query, 'orders_audit');
  const cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000;
  const {orders} = await query('query HistoricalOrderAccess($q:String!){orders(first:1,sortKey:CREATED_AT,query:$q){nodes{createdAt}}}', {
    q: `created_at:<'${new Date(cutoff).toISOString()}'`,
  });
  const [order] = orders.nodes;
  if (order && !(Date.parse(order.createdAt) < cutoff)) throw Error(translate('z4'));
  return Boolean(order);
}
export async function sourcePage(conn,entity,page,fetcher,params={},perPage=100){
 const path={refund_archive:'orders',orders_audit:'orders',reviews:'products/reviews',redirects:'products',product_updates:'products',customer_merge:'customers',category_menu:'products/categories'}[entity]||entity;
 if(['pages','posts','media'].includes(entity)){
  const u=new URL(conn.url+'/wp-json/wp/v2/'+entity);
  for(const [k,v] of Object.entries({page,per_page:perPage,orderby:'id',order:'asc',...(entity==='media'?{media_type:'image',_fields:'id,media_type,mime_type,source_url,alt_text'}:{status:'publish',_fields:'id,slug,status,title,content,excerpt,link'})}))u.searchParams.set(k,String(v));
  const r=await fetcher(u.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error(translate('z5'));
  return {body:await r.json(),total:r.headers.get('x-wp-total'),pages:r.headers.get('x-wp-totalpages')};
 }
 return wooRead(conn,fetcher)(path,{page,per_page:perPage,orderby:'id',order:'asc',...params});
}
export function sourcePageFingerprint(entity, rows) {
  // WooCommerce can return different product recommendations on each read.
  if (entity === 'redirects' || entity === 'product_updates') {
    return fingerprint(rows.map(({related_ids, ...product}) => product));
  }
  return fingerprint(rows);
}
function pageCheck(r,page){
 if(!Array.isArray(r.body)||r.body.length>100||r.body.some((x,i)=>!Number.isSafeInteger(x.id)||x.id<=0||i&&r.body[i-1].id>=x.id))throw Error(translate('z6'));
 if(r.total==null||r.pages==null)throw Error(translate('z7'));
 const total=Number(r.total),pages=Number(r.pages);
 if(!Number.isSafeInteger(total)||total<0||total>1000000||pages!==Math.ceil(total/100)||r.body.length!==Math.min(100,Math.max(0,total-(page-1)*100))||page>Math.max(1,pages))throw Error(translate('z8'));
 return {total,pages};
}
function contentInput(r,entity,blogId){
 if(r.status!=='publish'||r.content?.protected||! /^[a-z0-9][a-z0-9-]{0,254}$/.test(r.slug||''))throw Error(translate('z9'));
 const title=String(r.title?.rendered||'').replace(/<[^>]*>/g,'').trim().slice(0,255),body=descriptionHtml(r.content?.rendered);
 if(!title||!body||body.length>500000)throw Error(translate('za'));
 return {title,handle:r.slug,body,isPublished:false,...(entity==='posts'?{blogId,author:{name:'Imported WordPress author'},summary:descriptionHtml(r.excerpt?.rendered)}:{})};
}
function oldPath(url,origin){
 const u=publicHttps(url);if(u.origin!==new URL(origin).origin||u.search||u.hash||u.pathname==='/'||u.pathname.includes('//')||/^\/(?:admin|apps|cart|checkout|orders|services|shop|account|policies|tools|community|products|collections|pages|blogs)(?:\/|$)/i.test(u.pathname)||!/^\/[a-zA-Z0-9._~%/-]+$/.test(u.pathname))throw Error(translate('zb'));
 return u.pathname.replace(/\/+$/,'');
}
function mappedProduct(mapping,origin,id){
 const result=mapping?.get(JSON.stringify([origin,'woo:'+id]));if(!result?.id)throw Error(translate('zc'));
 return result;
}
async function resolveBlog(query,handle){
 if(!/^[a-z0-9][a-z0-9-]{0,254}$/.test(handle||''))throw Error(translate('zd'));
 const {blogs}=await query('query ImportBlogs{blogs(first:100){nodes{id handle} pageInfo{hasNextPage}}}');
 const found=blogs.nodes.filter(b=>b.handle===handle);
 if(found.length!==1||blogs.pageInfo.hasNextPage)throw Error(translate('ze'));
 return found[0].id;
}
export async function scanAdditional(conn,{entity,page=1,blogHandle='',demo=false,authorized=false,crossCheck=false,stop=()=>false,expectedTotal,previousLastId,mappedProducts,options={}},query=adminQuery,fetcher=fetch){
 if(!authorized)throw Error(translate('zf'));
 if(!Number.isSafeInteger(page)||page<1||page>10000)throw Error(translate('zg'));
 const shop=await verifyAccess(query,entity);
 const params=cutoverWindow(options.modifiedAfter,options.modifiedBefore);
 if(params.modified_after&&!['orders','orders_audit','product_updates'].includes(entity))throw Error(translate('zh'));
 const read=wooRead(conn,fetcher);
 if(entity==='configuration'){
  if(page!==1)throw Error(translate('zi'));
  const config=await sourceConfiguration(conn,fetcher);
  return {entity,shop,origin:conn.url,page:1,total:config.length,pages:1,demo,options,sourceFingerprint:await fingerprint(config),records:config.map((payload,i)=>({position:i+1,token:String(i),payload}))};
 }
 if(entity==='category_menu'){
  if(page!==1)throw Error(translate('zj'));
  const categories=await wooPages(read,'products/categories',{cap:250});
  const {collectionMappings}=await readDestination(query);
  const menu=categoryMenu(categories,collectionMappings,conn.url);
  const token=await fingerprint([conn.url,entity]);
  return {entity,shop,origin:conn.url,page:1,total:1,pages:1,demo,options,sourceFingerprint:await fingerprint(categories),records:[{position:1,token,...(menu.issues.length||!menu.items.length?{issue:translate('tu')+menu.issues.length+translate('zk')}:{payload:{handle:'storeclone-woo-'+token.slice(0,16),title:'Imported WooCommerce categories',items:menu.items}})}]};
 }
 const response=await sourcePage(conn,entity,page,fetcher,params),counts=pageCheck(response,page);
 assertWindow(response.body,params);
 if(expectedTotal!=null&&expectedTotal!==counts.total)throw Error(translate('zl'));
 if(previousLastId!=null&&response.body.length&&response.body[0].id<=previousLastId)throw Error(translate('zm'));
 const catalog=['coupons','orders'].includes(entity)?await readDestination(query):null;
 const mapping=entity==='orders'?await orderProductMappings(conn.url,response.body,catalog,read,stop):['reviews','redirects','product_updates','coupons'].includes(entity)?(mappedProducts??catalog?.productMappings??(await readDestination(query)).productMappings):null;
 const sourceCurrency=['coupons','product_updates'].includes(entity)?(await read('settings/general/woocommerce_currency')).body.value:null;
 if(entity==='product_updates'&&sourceCurrency!==shop.currencyCode)throw Error(translate('zn'));
 const blogId=entity==='posts'?await resolveBlog(query,blogHandle):null;
 const records=[],reviewTarget=entity==='reviews'?await fingerprint(shop.myshopifyDomain):null;
 const contentIndex=crossCheck&&['pages','posts'].includes(entity)?await readContentIndex(query,entity,blogId):null;
 const destinationPlan={entity,origin:conn.url,mapping,options};
 for(const r of demo?response.body.slice(0,5):response.body){
  if(stop())throw Error(translate('y1t'));
  // No source identifiers or personal fields are retained in persistent app storage.
  const baseToken=await fingerprint([conn.url,entity==='orders_audit'?'orders':entity,r.id]);
  const token=options.modifiedAfter||['product_updates','customer_merge'].includes(entity)?await fingerprint([baseToken,r.date_modified_gmt||'',options]):baseToken,tag='scwoo-'+baseToken.slice(0,48);
  const record={token,position:records.length+1,revision:await fingerprint([r.id,r.date_modified_gmt||'',r.date_created_gmt||'',r.modified_gmt||''])};
  try{
   if(entity==='customers')record.payload=normalizeCustomer(r,tag);
   else if(entity==='orders'){record.payload=await normalizeHistorical(r,tag,shop.currencyCode,read,options);record.sourceId=r.id;}
   else if(entity==='coupons'){record.payload=normalizeCoupon(r,shop.currencyCode,sourceCurrency,{productIds:list(r.product_ids).map(id=>mappedProduct(mapping,conn.url,id).id),collectionIds:list(r.product_categories).map(id=>{const c=catalog?.collectionMappings?.get(JSON.stringify([conn.url,'woo:category:'+id]));if(!c?.id)throw Error(translate('zo'));return c.id})});record.payload.input.tags=[...(record.payload.input.tags||[]),tag];record.payload.sourceTag=tag;record.payload.currency=shop.currencyCode;}
   else if(entity==='reviews'){
    record.payload={...reviewExport(r,mappedProduct(mapping,conn.url,r.product_id).handle),...reviewExtras(r,conn.url,options),source_review_id:baseToken};
    record.payload.source_review_revision=await reviewRevision(record.payload,reviewTarget);record.payload.source_review_target=reviewTarget;
    const previous=options.reviewBaseline?.[baseToken];if(previous){if(previous===record.payload.source_review_revision)record.skip=true;else record.issue=translate('y34')}
   }
   else if(entity==='refund_archive'){if(!list(r.refunds).length){record.skip=true}else record.payload=refundExport(r)}
   else if(entity==='customer_merge'){
    const p=normalizeCustomer(r,'scwoo-'+(await fingerprint([conn.url,'customers',r.id])).slice(0,48)),id=await exactCustomer(query,p.input.email,p.input.tags[0]);
    if(!id)record.issue=translate('zp');
    else if(!p.input.email)record.issue=translate('zq');
    else record.payload=await previewCustomerMerge(p,id,query);
   }
   else if(entity==='product_updates')record.payload=await previewMappedProduct(r,conn.url,mappedProduct(mapping,conn.url,r.id),read,query,{location:options.location||'',fields:options.updateFields});
   else if(entity==='orders_audit'){
    let normalized,reason='';
    try{normalized=await normalizeHistorical(r,tag,shop.currencyCode,read,options)}catch(e){reason=e.message}
    const matches=await readOrderAudit(query,tag);
    const a=matches.length===1?matches[0]:null;
    const expected=normalized&&a&&orderMatches(normalized,a);
    const catalogLines=list(r.line_items).filter(line=>line.product_id).length;
    const linkedLines=a?.lineItems?.pageInfo.hasNextPage?'':list(a?.lineItems?.nodes).filter(line=>line.variant?.id).length;
    const catalogMatch=linkedLines===catalogLines;
    record.payload={...orderArchive(r,reason||(!a?translate('tv'):expected?(catalogMatch?translate('tw'):ORDER_VARIANT_REVIEW):translate('zr'))),destination_order_id:a?.id||'',destination_total:a?.totalPriceSet?.shopMoney?.amount||'',destination_tax:a?.totalTaxSet?.shopMoney?.amount||'',destination_financial_status:a?.displayFinancialStatus||'',destination_fulfillment_status:a?.displayFulfillmentStatus||'',destination_received:a?.totalReceivedSet?.shopMoney?.amount||'',destination_refunded:a?.totalRefundedSet?.shopMoney?.amount||'',destination_net_payment:a?.netPaymentSet?.shopMoney?.amount||'',source_catalog_lines:catalogLines,destination_variant_links:a?linkedLines:'',destination_customer_link:a?.customer?.id?'yes':'',match:expected&&catalogMatch?'matched':matches.length>1?'ambiguous':'review'};
   }
   else if(entity==='media')record.payload={...publicMedia(r,conn.url),filename:'storeclone-'+token.slice(0,32)+'.'+new URL(r.source_url).pathname.split('.').at(-1).toLowerCase(),duplicateResolutionMode:'RAISE_ERROR'};
   else if(entity==='pages'||entity==='posts'){record.payload={input:contentInput(r,entity,blogId)};record.label=record.payload.input.title;}
   else if(entity==='redirects'){
    const m=mappedProduct(mapping,conn.url,r.id);
    record.payload={id:m.id,input:{path:oldPath(r.permalink,conn.url),target:'/products/'+m.handle}};
   }
  }catch(e){record.issue=e.message}
  if(crossCheck&&record.payload&&!record.issue&&Object.hasOwn(matchIssue,entity)){
   try{
    if(contentIndex){
     const match=contentMatch(contentIndex,record.payload.input);
     if(match==='review')throw Error(translate('z1i'));
     if(match==='existing')record.skip=true;
    }else if(!await action(destinationPlan,record,query))record.skip=true;
   }catch(e){record.issue=e.reviewReason||translate(matchIssue[entity]);}
  }
  records.push(record);
 }
 return {entity,shop,origin:conn.url,page,...counts,records,mapping,demo,options,sourceFingerprint:await sourcePageFingerprint(entity,response.body),lastSourceId:response.body.at(-1)?.id??null};
}
async function normalizeHistorical(r,tag,currency,read,options){
 const terminal=options.terminalOrders===true;
 const refundDetails=terminal&&list(r.refunds).length?await wooPages(read,'orders/'+r.id+'/refunds',{cap:250}):[];
 return normalizeOrder(r,tag,currency,{terminal,refundDetails});
}
async function orderMoneyCheck(query,id){
 const {order}=await query('query ImportedOrderMoney($id:ID!){order(id:$id){id cancelledAt displayFinancialStatus totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}} transactions{kind status} customer{id} lineItems(first:250){nodes{quantity requiresShipping variant{id}} pageInfo{hasNextPage}}}}',{id});
 if(!order||order.id!==id)throw Error(translate('zs'));
 return order;
}
async function cancelImportedUnpaid(query,id){
 // Only called for a newly created unpaid order, or after the development-store
 // lifecycle guard verifies a matched imported order. Never void an authorization.
 const current=await orderMoneyCheck(query,id);
 if(current.cancelledAt||current.transactions.length||cents(current.totalReceivedSet.shopMoney.amount)!==0||cents(current.totalRefundedSet.shopMoney.amount)!==0||current.displayFinancialStatus!=='PENDING')throw Error(translate('zt'));
 const {orderCancel:r}=await query('mutation ImportUnpaidCancellation($id:ID!){orderCancel(orderId:$id,reason:OTHER,refundMethod:{originalPaymentMethodsRefund:false},restock:false,notifyCustomer:false,staffNote:"Imported unpaid WooCommerce cancellation; original date in order attributes."){job{id done} orderCancelUserErrors{code field}}}',{id});
 if(r?.orderCancelUserErrors?.length||!r?.job?.id)throw Error(translate('zu'));
 for(let i=0;i<20;i++){
  const a=await orderMoneyCheck(query,id);
  if(a.cancelledAt){if(cents(a.totalReceivedSet.shopMoney.amount)!==0||cents(a.totalRefundedSet.shopMoney.amount)!==0)throw Error(translate('zv'));return a;}
  await new Promise(resolve=>setTimeout(resolve,500));
 }
 throw Error(translate('zw'));
}
async function readOrderAudit(query,tag){
 const {orders}=await query('query CutoverOrderAudit($q:String!){orders(first:3,query:$q){nodes{id tags totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus processedAt cancelledAt totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}} customer{id}} pageInfo{hasNextPage}}}',{q:'tag:'+quote(tag)});
 const matches=orders.nodes.filter(o=>o.tags.includes(tag));
 if(orders.pageInfo.hasNextPage||matches.length!==orders.nodes.length)throw Error(translate('zx'));
 if(matches.length!==1)return matches;
 return [{...matches[0],lineItems:(await orderMoneyCheck(query,matches[0].id)).lineItems}];
}
async function readMatchedOrder(query,id){
 const {order}=await query('query CutoverMatchedOrder($id:ID!){order(id:$id){id tags sourceIdentifier totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus processedAt cancelledAt totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}}}}',{id});
 return order?.id===id?order:null;
}
function paymentsMatch(p,a){
 return [['totalReceivedSet',p.expectedReceived],['totalRefundedSet',p.expectedRefund],['netPaymentSet',p.expectedReceived-p.expectedRefund]].every(([key,n])=>a[key]?.shopMoney?.currencyCode===p.input.currency&&cents(a[key].shopMoney.amount)===n);
}
function orderMatches(p,a){
 try{return cents(a.totalPriceSet.shopMoney.amount)===p.expectedTotal&&cents(a.totalTaxSet.shopMoney.amount)===p.expectedTax&&a.totalPriceSet.shopMoney.currencyCode===p.input.currency&&a.totalTaxSet.shopMoney.currencyCode===p.input.currency&&(p.cancellation?['VOIDED','PENDING','EXPIRED'].includes(a.displayFinancialStatus):a.displayFinancialStatus===p.financialStatus)&&new Date(a.processedAt).getTime()===new Date(p.input.processedAt).getTime()&&(p.input.fulfillmentStatus?a.displayFulfillmentStatus===p.input.fulfillmentStatus:p.cancellation||p.expectedRefund>0||a.displayFulfillmentStatus==='UNFULFILLED')&&p.cancellation===!!a.cancelledAt&&paymentsMatch(p,a)}catch{return false}
}
async function exactCustomer(query,mail,tag,phone){
 if(!mail&&!tag&&!phone)return null;
 const {customers}=await query('query HistoryCustomer($q:String!){customers(first:10,query:$q){nodes{id tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber}} pageInfo{hasNextPage}}}',{q:[mail&&'email:'+quote(mail),phone&&'phone:'+quote(phone),tag&&'tag:'+quote(tag)].filter(Boolean).join(' OR ')});
 const [match]=customers.nodes;
 if(customers.pageInfo.hasNextPage||customers.nodes.length>1)throw Error(translate('zz'));
 if(!match)return null;
 if(tag&&list(match.tags).includes(tag)||mail&&match.defaultEmailAddress?.emailAddress?.trim().toLowerCase()===mail)return match.id;
 if(phone&&normalizedPhone(match.defaultPhoneNumber?.phoneNumber)===phone)throw Error(translate('zq'));
 throw Error(translate('zz'));
}
async function historicalCustomer(p,origin,query){
 const tag=p.sourceCustomerId?'scwoo-'+(await fingerprint([origin,'customers',p.sourceCustomerId])).slice(0,48):undefined,id=await exactCustomer(query,p.mail,tag,p.sourceCustomerId?(p.input.billingAddress?.phone||p.input.shippingAddress?.phone):undefined);
 if(p.sourceCustomerId&&!id)throw Error(translate('z10'));
 const address=p.input.shippingAddress||p.input.billingAddress;
 if(id&&address){
  const {customer:c}=await query('query HistoryCustomerProfile($id:ID!){customer(id:$id){id firstName lastName defaultAddress{firstName lastName company address1 address2 city countryCodeV2 provinceCode zip phone}}}',{id});
  if(!c||c.id!==id)throw Error(translate('z11'));
  const same=(a,b)=>String(a??'').trim().toLowerCase()===String(b??'').trim().toLowerCase(),d=c.defaultAddress;
  if(['firstName','lastName'].some(k=>[p.input.billingAddress,p.input.shippingAddress].some(a=>c[k]&&a?.[k]&&!same(c[k],a[k])))||d&&['firstName','lastName','company','address1','address2','city','countryCode','provinceCode','zip','phone'].some(k=>!same(address[k],d[k==='countryCode'?'countryCodeV2':k])))throw Object.assign(Error(CUSTOMER_REVIEW),{reviewReason:CUSTOMER_REVIEW});
 }
 return id;
}
async function orderProductMappings(origin,orders,catalog,read,stop){
 const mappings=new Map(catalog.productMappings),key=id=>JSON.stringify([origin,'woo:'+id]);
 const ids=[...new Set(orders.flatMap(order=>list(order.line_items).map(line=>line.product_id)).filter(id=>Number.isSafeInteger(id)&&id>0&&!mappings.has(key(id))))].slice(0,1000);
 for(let i=0;i<ids.length;i+=100){
  if(stop())throw Error(translate('y1t'));
  const group=ids.slice(i,i+100);
  try{
   const products=await wooPages(read,'products',{cap:100,params:{include:group.join(',')},stop});
   for(const p of products){
    if(!group.includes(p.id)||!normalizedCatalogTitle(p.name))continue;
    const id=catalog.products.get(p.slug);
    if(id)mappings.set(key(p.id),{id,handle:p.slug,legacyTitle:normalizedCatalogTitle(p.name),sku:p.sku,variations:list(p.variations)});
   }
  }catch{if(stop())throw Error(translate('y1t'));}
 }
 return mappings;
}
async function historicalLines(plan,lines,query){
 const cache=new Map(),out=[];
 for(const line of lines){
  const {sourceProductId,sourceVariationId,originalSubtotal,...input}=line;
  const map=plan.mapping?.get(JSON.stringify([plan.origin,'woo:'+sourceProductId]));
  if(sourceProductId){
   const unresolved=()=>Object.assign(Error(ORDER_VARIANT_REVIEW),{reviewReason:ORDER_VARIANT_REVIEW});
   if(!map?.id||map.legacyTitle&&(!input.sku||(sourceVariationId?!map.variations.includes(sourceVariationId):input.sku!==map.sku)))throw unresolved();
   if(!cache.has(map.id)){
    const {product}=await query('query HistoryVariants($id:ID!){product(id:$id){id handle title variants(first:250){nodes{id sku inventoryItem{requiresShipping}} pageInfo{hasNextPage}}}}',{id:map.id});
    if(map.legacyTitle&&(product?.id!==map.id||product.handle!==map.handle||normalizedCatalogTitle(product.title)!==map.legacyTitle))throw unresolved();
    cache.set(map.id,product?.variants&&!product.variants.pageInfo.hasNextPage?product.variants.nodes:[]);
   }
   const vars=cache.get(map.id),matches=input.sku?vars.filter(v=>v.sku===input.sku):!sourceVariationId&&vars.length===1?vars:[];
   if(matches.length!==1||typeof matches[0].inventoryItem?.requiresShipping!=='boolean')throw unresolved();
   input.variantId=matches[0].id;
   input.requiresShipping=matches[0].inventoryItem.requiresShipping;
  }
  input.properties=[{name:'WooCommerce product ID',value:String(sourceProductId||'')},{name:'WooCommerce variation ID',value:String(sourceVariationId||'')},{name:'Original subtotal',value:originalSubtotal}];
  out.push(input);
 }
 return out;
}
function orderLineLinksMatch(input,actual){
 const expected=input.filter(line=>line.variantId);
 if(!expected.length)return true;
 if(!actual||actual.pageInfo.hasNextPage)return false;
 const keys=(lines,id)=>lines.map(line=>JSON.stringify([id(line),line.quantity,line.requiresShipping])).sort().join();
 return keys(expected,line=>line.variantId)===keys(actual.nodes.filter(line=>line.variant?.id),line=>line.variant.id);
}
// A shop-scoped compare-and-set lock persists only a hashed record token, no PII.
// Any uncertain mutation leaves the lock in place; a merchant must reconcile before continuing.
const LOCK='history_pending_v1';
export async function readHistoryLock(query=adminQuery){
 const {currentAppInstallation:a}=await query('query HistoryLock{currentAppInstallation{id metafield(namespace:"storeclone",key:"history_pending_v1"){value compareDigest}}}');
 const m=a.metafield;let pending=null,recent=[],cursor=null,orderAt=0;
 if(!/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(a?.id||'')||m&&typeof m.compareDigest!=='string')throw Error(translate('z12'));
 if(m){const v=JSON.parse(m.value);if(v.pending!==null&&(!/^[a-f0-9]{64}$/.test(v.pending?.token||'')||!Object.hasOwn(access,v.pending?.entity)))throw Error(translate('z13'));pending=v.pending;recent=v.recent||[];cursor=v.cursor||null;orderAt=v.orderAt??0;if(!Number.isSafeInteger(orderAt)||orderAt<0)throw Error(translate('z13'));if(cursor&&(!/^[a-f0-9]{64}$/.test(cursor.key)||!/^[a-f0-9]{64}$/.test(cursor.fingerprint)||typeof cursor.outcomes!=='string'||!/^[csr]{0,100}$/.test(cursor.outcomes)))throw Error(translate('z14'));if(!Array.isArray(recent)||recent.length>500||recent.some(t=>! /^[a-f0-9]{64}$/.test(t)))throw Error(translate('z4u'));}
 return {ownerId:a.id,compareDigest:m?.compareDigest??null,pending,recent,cursor,orderAt};
}
async function writeLock(query,lock,pending,recent=lock.recent,cursor=lock.cursor,orderAt=lock.orderAt){
 const {metafieldsSet:r}=await query('mutation HistoryCheckpoint($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code}}}',{fields:[{ownerId:lock.ownerId,namespace:'storeclone',key:LOCK,type:'json',value:JSON.stringify({pending,recent,cursor,...(orderAt?{orderAt}:{})}),compareDigest:lock.compareDigest}]});
 if(r?.userErrors?.length||!r?.metafields?.[0]?.compareDigest)throw Error(translate('z16'));
 return {...lock,compareDigest:r.metafields[0].compareDigest,pending,recent,cursor,orderAt};
}
export async function clearHistoryLock(query=adminQuery,confirmed=false){
 if(!confirmed)throw Error(translate('z17'));
 const lock=await readHistoryLock(query);if(lock.pending){if(Date.now()-(lock.pending.started||0)<15*60*1000)throw Error(translate('z18'));await writeLock(query,lock,null);}
}
// Preview only current run's own still-draft products; never delete records.
async function action(plan,row,query){
 const {entity}=plan,p=row.payload;
 if(entity==='product_updates')return mappedProductAction(p,query);
 if(entity==='customer_merge')return customerMergeAction(p,query);
 if(entity==='category_menu'){
  const {menus}=await query('query WooCategoryMenu{menus(first:250){nodes{id handle} pageInfo{hasNextPage}}}');
  if(menus.nodes.some(m=>m.handle===p.handle))return null;
  if(menus.pageInfo.hasNextPage)throw Error(translate('z19'));
  return async()=>{const r=checked(await query('mutation WooCategoryMenuCreate($title:String!,$handle:String!,$items:[MenuItemCreateInput!]!){menuCreate(title:$title,handle:$handle,items:$items){menu{id handle} userErrors{field}}}',p),'menuCreate','menu');if(r.handle!==p.handle)throw Error(translate('z1a'));return r;};
 }
 if(entity==='media'){
  const {files}=await query('query WooMediaLookup($q:String!){files(first:5,query:$q){nodes{id fileStatus} pageInfo{hasNextPage}}}',{q:'filename:'+quote(p.filename)});
  if(files.nodes.length===1&&!files.pageInfo.hasNextPage){if(files.nodes[0].fileStatus==='FAILED')throw Error(translate('z1b'));return null;}
  if(files.nodes.length||files.pageInfo.hasNextPage)throw Error(translate('z1c'));
  return async()=>{const {fileCreate:r}=await query('mutation WooMediaCreate($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{field}}}',{files:[p]});if(r?.userErrors?.length||r?.files?.length!==1||!r.files[0].id||r.files[0].fileStatus==='FAILED')throw Error(translate('z1d'));return r.files[0];};
 }
 if(entity==='customers'){
  if(await exactCustomer(query,p.input.email,p.input.tags?.[0],p.input.phone))return null;
  return async()=>checked(await query('mutation HistoryCustomerCreate($input:CustomerInput!){customerCreate(input:$input){customer{id} userErrors{field}}}',{input:{...p.input,addresses:p.addresses}}),'customerCreate','customer');
 }
 if(entity==='orders'){
  const tag=p.input.sourceIdentifier||p.input.tags[0],match=await reconcileHistoricalOrder(query,{tag,sourceId:row.sourceId,orderNumber:p.input.customAttributes?.find(a=>a.key==='WooCommerce order number')?.value,processedAt:p.input.processedAt,expectedTotal:p.expectedTotal,currency:p.input.currency,email:p.mail,phone:p.input.billingAddress?.phone||p.input.shippingAddress?.phone});
  if(match.status==='matched'){const actual=await readMatchedOrder(query,match.id);if(actual&&(actual.sourceIdentifier===tag||list(actual.tags).includes(tag))){
   if(orderMatches(p,actual)){
    const lines=await historicalLines(plan,p.lineItems,query);
    if(orderLineLinksMatch(lines,lines.some(line=>line.variantId)?(await orderMoneyCheck(query,actual.id)).lineItems:null))return null;
    throw Object.assign(Error(ORDER_VARIANT_REVIEW),{reviewReason:ORDER_VARIANT_REVIEW});
   }
   if(plan.options?.recordManualPayments||plan.options?.recordLifecycle){const action=await lifecycleAction(p,actual,query,orderMatches,cancelImportedUnpaid,{manual:plan.options.recordManualPayments,terminal:!!plan.options.recordLifecycle});if(action)return action}
  }throw Object.assign(Error(translate('z1e')),{reviewReason:translate('z1e')});}
  if(match.status==='review')throw Object.assign(Error(translate('z1f')),{reviewReason:translate('z1f')});
  const customer=await historicalCustomer(p,plan.origin,query);
  const order={...p.input,lineItems:await historicalLines(plan,p.lineItems,query)};
  if(customer)order.customer={toAssociate:{id:customer}};
  return async()=>{
   const result=checked(await query('mutation HistoryOrderCreate($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus} userErrors{field}}}',{order,options:{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false}}),'orderCreate','order');
   if(cents(result.totalPriceSet.shopMoney.amount)!==p.expectedTotal||cents(result.totalTaxSet.shopMoney.amount)!==p.expectedTax||result.totalPriceSet.shopMoney.currencyCode!==order.currency||result.displayFinancialStatus!==p.financialStatus||order.fulfillmentStatus==='FULFILLED'&&result.displayFulfillmentStatus!=='FULFILLED')throw Error(translate('z1g'));
   const actual=await orderMoneyCheck(query,result.id);if(!paymentsMatch(p,actual)||actual.displayFinancialStatus!==p.financialStatus||actual.cancelledAt)throw Error(translate('z1h'));
   if(customer&&actual.customer?.id!==customer)throw Error(translate('z1g'));
   if(!orderLineLinksMatch(order.lineItems,actual.lineItems))throw Error(ORDER_VARIANT_REVIEW);
   if(p.cancellation)await cancelImportedUnpaid(query,result.id);
   return result;
  };
 }
 if(entity==='coupons')return couponAction(p,query,plan.options?.updateCoupons===true);
 if(entity==='pages'||entity==='posts'){
  const post=entity==='posts',field=post?'article':'page',type=post?'Article':'Page';
  const match=contentMatch(await readContentIndex(query,entity,p.input.blogId),p.input);
  if(match==='existing')return null;
  if(match==='review')throw Error(translate('z1i'));
  return async()=>{const r=checked(await query('mutation HistoryContentCreate($input:'+type+'CreateInput!){'+field+'Create('+field+':$input){'+field+'{id isPublished} userErrors{field}}}',{input:p.input}),field+'Create',field);if(r.isPublished!==false)throw Error(translate('z1j'));return r;};
 }
 if(entity==='redirects'){
  const {product}=await query('query HistoryRedirectProduct($id:ID!){product(id:$id){id handle status}}',{id:p.id});
  if(!product||product.status!=='ACTIVE'||'/products/'+product.handle!==p.input.target)throw Error(translate('z4a'));
  const {urlRedirects}=await query('query HistoryRedirect($q:String!){urlRedirects(first:10,query:$q){nodes{id path target} pageInfo{hasNextPage}}}',{q:'path:'+quote(p.input.path)});
  const match=urlRedirects.nodes.find(x=>x.path===p.input.path);
  if(match?.target===p.input.target)return null;
  if(match||urlRedirects.pageInfo.hasNextPage)throw Error(translate('z1l'));
  return async()=>{const r=checked(await query('mutation HistoryRedirectCreate($input:UrlRedirectInput!){urlRedirectCreate(urlRedirect:$input){urlRedirect{id path target} userErrors{field}}}',{input:p.input}),'urlRedirectCreate','urlRedirect');if(r.path!==p.input.path||r.target!==p.input.target)throw Error(translate('z1m'));return r;};
 }
 throw Error(translate('z1n'));
}
export async function executeAdditional(plan,{query=adminQuery,confirmed=false,stop=()=>false,progress=()=>{},resumeKey}={}){
 if(!confirmed||exportOnly(plan.entity))throw Error(translate('z1o'));
 const shop=await verifyAccess(query,plan.entity);
 if(shop.myshopifyDomain!==plan.shop.myshopifyDomain||shop.currencyCode!==plan.shop.currencyCode)throw Error(translate('z6h'));
 const paceOrders=plan.entity==='orders'&&(shop.plan?.partnerDevelopment||/trial/i.test(shop.plan?.displayName||''));
 let lock=await readHistoryLock(query);if(lock.pending)throw Error(translate('z1q'));
 let cursor=null;
 if(resumeKey){
  if(plan.records.length>100||!/^[a-f0-9]{64}$/.test(resumeKey))throw Error(translate('z1r'));
  const signature=await fingerprint(plan.records.map(r=>[r.position,r.token,r.revision||'']));
  if(lock.cursor?.key===resumeKey){
   if(lock.cursor.fingerprint!==signature||lock.cursor.outcomes.length>plan.records.length)throw Error(translate('z4k'));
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
  if(row.skip||(!['orders','product_updates','customer_merge','collection_merge','coupons'].includes(plan.entity)&&!plan.options?.modifiedAfter&&!plan.options?.auditExisting&&lock.recent.includes(row.token)))status='skipped';
  else if(!row.issue){
   // Atomically claim before duplicate lookup or mutation.
   try{lock=await writeLock(query,lock,{entity:plan.entity,token:row.token,started:Date.now()})}
   catch{throw Error(translate('z1t'))}
   let write;
   try{write=await action(plan,row,query)}catch(e){
    const next=advance('review');lock=await writeLock(query,lock,null,lock.recent,next);if(cursor)cursor=next;
    results.push({position:row.position,status:'review',...(e.reviewReason?{reason:e.reviewReason}:{})});progress([...results]);continue;
   }
   let created;
   try{
    // Shopify limits order creation to five per minute on development and trial stores.
    if(write&&paceOrders&&lock.orderAt){const wait=12500-Math.max(0,Date.now()-lock.orderAt);if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));}
    created=write?await write():null;
    status=write?'created':'skipped';
    const next=advance(status);
    lock=await writeLock(query,lock,null,[...lock.recent.filter(t=>t!==row.token),row.token].slice(-500),next,created&&paceOrders?Date.now():lock.orderAt);if(cursor)cursor=next;
   }catch{
    // Preserve pending claim, do not advance durable cursor or retry.
    results.push({position:row.position,status:'review'});progress([...results]);break;
   }
   results.push({position:row.position,status,...(created?.id?{id:created.id}:{})});progress([...results]);continue;
  }
  if(cursor){const next=advance(status);lock=await writeLock(query,lock,null,lock.recent,next);cursor=next}
  results.push({position:row.position,status,...(row.issue===CUSTOMER_REVIEW?{reason:CUSTOMER_REVIEW}:{})});progress([...results]);
 }
 return results;
}
export function additionalCsv(plan,confirmed=false){
 if(!confirmed||!exportOnly(plan.entity))throw Error(translate('z1u'));
 return exportCsv(plan.records.filter(r=>r.payload&&!r.issue&&!r.skip).map(r=>r.payload));
}


// Foreground-only series: one immutable first-page preview, explicit permission
// to process all subsequent pages, and bounded memory/report state. The source
// must be frozen; count and cross-page monotonic ID checks fail closed.
export async function executeAdditionalSeries(first,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},checkpoint=()=>{},blogHandle=''}={}){
 if(!confirmed||first.demo||exportOnly(first.entity)||first.origin!==conn.url)throw Error(translate('z1v'));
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
    if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error(translate('z6h'));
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
