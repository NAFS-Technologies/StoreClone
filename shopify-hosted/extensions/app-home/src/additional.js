import {batches,list,positiveId,reviewError as review,sameJson,sleep,sourceIdentity,sourceMetafield,text} from './values.js';
import {readCollection} from './catalog-audit.js';
import {translate} from './i18n.js';
import {readAppField,writeAppField} from './app-storage.js';
import {fingerprint,customerSourceTag,deltaEntities} from './run-ledger.js';
import {developmentRepairs,lifecycleAction} from './order-lifecycle.js';
import {orderSourceMatch,reconcileHistoricalOrder} from './order-reconcile.js';
import {historicalLineProperties,orderAmountsMatch,orderMetadataChecks,orderMoneyMatches,orderRefundsMatch,orderTransactionsMatch} from './order-amounts.js';
import {archivedOrderLineIdentity,readArchivedLinkedVariant,readArchivedOrderReceipts} from './order-archive-receipts.js';
import {createReadyMedia,imageFilename,mediaFiles,readyMedia,stageMedia,wordPressMediaFiles} from './media.js';
import {contentFieldsMatch,contentMatch,readContentIndex,wordpressTitle} from './content-reconcile.js';
import {couponAction,couponOwnerTags,sameScopedItems,valueEqual} from './coupon-sync.js';
import {reviewRevision} from './review-delta.js';
import {wooRead,wooPages,wooProductKey} from './woo.js';
import {wooApiOrigin} from './woo-origin.js';
import {reviewExtras,orderArchive,cutoverWindow,categoryMenu,mediaInput} from './fidelity.js';
import {originalImageMatches,readImageProof,unchangedImage} from './image-proof.js';
import {readWooWindow,readWooWindowPage} from './woo-window.js';
import {sourceConfiguration} from './configuration.js';
import {verifiedHistoricalAddressBuyer} from './historical-address-buyer.js';
import {previewMappedProduct,mappedProductAction,productLinkAction,productLinkError,previewCustomerMerge,customerMergeAction,customerProfileMatches,readCustomerProfile,customerFieldChecks,auditFieldsMatch,addressKey,normalizedProductTitle,verifyUniqueVariantSkus,readVariantBarcodes} from './mapped-updates.js';
import {adminQuery,readDestination,readOrderCatalog,readMappedCollectionMembers,collectionMembershipAction,checkMappingTargets,CREATE_COLLECTION,collectionSources,wooDuplicateMatch} from './admin.js';
import {descriptionHtml,normalizedCatalogTitle,publicHttps,wooUploadSource} from './catalog.js';
import {normalizeCustomer,normalizeCustomerForImport,unmappedCustomerAuditFields,normalizeOrder,orderContactLoss,normalizeCoupon,normalizedPhone,cents,reviewExport,refundExport,exportCsv,customerSourceTags,orderAddressName,unsupportedCustomerAddress} from './history-normalize.js';
import {customerDistrictProjection,districtInput,customerDistrictAudit,emptyDistrictChecks,reviewDistrictChecks,validBangladeshDistrict} from './customer-districts.js';
import {confirmRenamedProduct,findRenamedProduct} from './renamed-product-link.js';
import {createShopifyOrderMarkerGuard} from './shopify-order-markers.js';
import {createCustomerWitness,observeCustomerOwner} from './customer-resume-witness.js';

// Standalone preview and collection selection belong to the Admin actions.
const customerWitnessTarget=typeof STORECLONE_SINGLE_PAGE==='undefined'||STORECLONE_SINGLE_PAGE;
const orderAuditTarget=typeof STORECLONE_ORDER_AUDIT==='undefined'||STORECLONE_ORDER_AUDIT;
const mutationHeld=issue=>Object.assign(Error(translate(issue)),{code:'STORECLONE_MUTATION_HELD'});
const standaloneAdditional=typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME;
const productLinkScope=typeof STORECLONE_TARGETED_PRODUCT_LINKS==='undefined'||STORECLONE_TARGETED_PRODUCT_LINKS;
export const modules={customers:translate('r2'),orders:translate('r3'),reviews:translate('r4'),refund_archive:translate('r5'),coupons:translate('r6'),pages:translate('r7'),posts:translate('r8'),redirects:translate('r9'),product_updates:translate('ra'),collection_merge:translate('z33'),customer_merge:translate('rb'),orders_audit:translate('rc'),category_menu:translate('rd'),media:translate('re'),configuration:translate('rf'),...(productLinkScope?{product_links:translate('z62a')}:{})};
const access={customers:['write_customers'],orders:['write_customers','write_orders','read_all_orders'],coupons:['write_discounts'],pages:['write_content'],posts:['write_content'],redirects:['write_online_store_navigation','read_products'],reviews:['read_products'],refund_archive:[],product_updates:['write_products'],customer_merge:['write_customers'],orders_audit:['read_orders','read_all_orders'],category_menu:['write_online_store_navigation','read_products'],media:['read_files','write_files'],configuration:[],...(standaloneAdditional?{customers_audit:['read_customers'],collection_merge:['write_products']}:{}),...(productLinkScope?{product_links:['write_products']}:{})};
export const exportOnly=k=>['reviews','refund_archive','orders_audit','customers_audit','configuration'].includes(k);
const quote=s=>'"'+String(s).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
const CUSTOMER_REVIEW=translate('z0');
const ORDER_VARIANT_REVIEW=translate('zc');
const productLinkOnly=typeof STORECLONE_TARGETED_PRODUCT_LINKS!=='undefined'&&STORECLONE_TARGETED_PRODUCT_LINKS;
const orderDistrict=a=>a?.countryCode==='BD'&&validBangladeshDistrict(a.provinceCode?.toUpperCase())?a.provinceCode:undefined;
const nativeOrderAddress=({provinceCode,...address})=>address;
function projectOrderDistricts(order){
 const {billingAddress,shippingAddress}=order;
 const billing=orderDistrict(billingAddress),shipping=orderDistrict(shippingAddress);
 if(!billing&&!shipping)return order;
 // Shopify discards these subdivisions on order addresses. Keep the source roles on the order.
 const district={namespace:'$app',key:'woo_order_address_districts',type:'json',value:JSON.stringify({version:1,addresses:{billing,shipping}})};
 return {...order,billingAddress:billing?nativeOrderAddress(billingAddress):billingAddress,
  shippingAddress:shipping?nativeOrderAddress(shippingAddress):shippingAddress,metafields:[...(order.metafields||[]),district]};
}
const orderAddressStatus=(expected,actual)=>expected?actual?(addressKey(expected)===addressKey(actual)?'matched':'review'):'missing':'';
const orderDetailChecks=(input,actual)=>({
 billing_address_match:actual?orderAddressStatus(input?.billingAddress,actual.billingAddress):'',
 shipping_address_match:actual?orderAddressStatus(input?.shippingAddress,actual.shippingAddress):'',
 ...orderMetadataChecks(input,actual)
});
const matchIssue={customers:'zz',orders:'zx',coupons:'y3a',pages:'z1i',posts:'z1i',media:'z1c',redirects:'z4a',...(productLinkScope?{product_links:'z62'}:{})};
function checked(data,key,record){
 const result=data?.[key];if(!result||result.userErrors?.length||!result[record]?.id)throw Error(translate('z1'));
 return result[record];
}
const missingScope=scopes=>Error(translate('tt')+scopes+translate('z3'));
export async function verifyAccess(query,entity,withInventory=false){
 if(!Object.hasOwn(access,entity))throw Error(translate('z2'));
 const {currentAppInstallation,shop}=await query('query HistoryPermissions{currentAppInstallation{id accessScopes{handle}} shop{myshopifyDomain currencyCode plan{partnerDevelopment displayName}}}');
 const granted=new Set(currentAppInstallation.accessScopes.map(s=>s.handle));
 const missing=access[entity].filter(s=>!granted.has(s)&&!(s.startsWith('read_')&&granted.has('write_'+s.slice(5))));
 if(missing.length)throw missingScope(missing.join(', '));
 return withInventory?[shop,granted.has('write_inventory')]:shop;
}
function writesMappedInventory(payload){
 return payload?.quantities?.some(row=>row.quantity!==row.changeFromQuantity);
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
const sourcePath=entity=>({refund_archive:'orders',orders_audit:'orders',reviews:'products/reviews',redirects:'products',product_updates:'products',customer_merge:'customers',category_menu:'products/categories',...(productLinkScope?{product_links:'products'}:{})}[entity]||entity);
export function sourceWindow(conn,entity,fetcher,bounds,stop,onPage){
 const path=sourcePath(entity),read=wooRead(conn,path==='orders'?freshFullWooFetch(fetcher):fetcher);
 return readWooWindow(read,path,bounds,pageCheck,stop,onPage);
}
export async function sourcePage(conn,entity,page,fetcher,params={},perPage=100,windowProof){
 if(['pages','posts','media'].includes(entity)){
  const u=new URL(wooApiOrigin(conn)+'/wp-json/wp/v2/'+entity);
  for(const [k,v] of Object.entries({page,per_page:perPage,orderby:'id',order:'asc',...(entity==='media'?{_fields:'id,media_type,mime_type,source_url,alt_text',...params}:{status:'publish',_fields:'id,slug,status,title,content,excerpt,link'})}))u.searchParams.set(k,String(v));
  const r=await fetcher(u.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw Error(translate('z5'));
  return {body:await r.json(),total:r.headers.get('x-wp-total'),pages:r.headers.get('x-wp-totalpages')};
 }
 const path=sourcePath(entity),read=wooRead(conn,path==='orders'&&params.modified_after?freshFullWooFetch(fetcher):fetcher);
 if(params.modified_after)return readWooWindowPage(read,path,windowProof??await sourceWindow(conn,entity,fetcher,params),page,pageCheck);
 return read(path,{page,per_page:perPage,orderby:'id',order:'asc',...params});
}
function readDependencies(conn,fetcher){
 const woo=wooRead(conn,fetcher);
 return (path,params)=>path==='media'?sourcePage(conn,path,1,fetcher,params):woo(path,params);
}
export function sourcePageFingerprint(entity, rows) {
  // WooCommerce can return different product recommendations on each read.
  if (productLinkScope&&entity==='product_links'||entity==='redirects'||entity==='product_updates') {
    return fingerprint(rows.map(({related_ids, ...product}) => product));
  }
  return fingerprint(rows);
}
export function pageCheck(r,page,perPage=100){
 if(!Array.isArray(r.body)||r.body.length>perPage||r.body.some((x,i)=>!positiveId(x?.id)||i&&r.body[i-1].id>=x.id))throw Error(translate('z6'));
 if(r.total==null||r.pages==null)throw Error(translate('z7'));
 const total=Number(r.total),pages=Number(r.pages);
 if(!Number.isSafeInteger(total)||total<0||total>1000000||pages!==Math.ceil(total/perPage)||r.body.length!==Math.min(perPage,Math.max(0,total-(page-1)*perPage))||page>Math.max(1,pages))throw Error(translate('z8'));
 return {total,pages};
}
export function wooMenuCategories(read,stop){
 return wooPages(async(path,params)=>{
  const result=await read(path,params);
  pageCheck(result,params.page,params.per_page);
  return result;
 },'products/categories',{cap:250,stop});
}
const escapeAttribute=s=>s.replace(/&/g,'&amp;').replace(/"/g,'&quot;');
const decodeAmp=s=>s.trim().replace(/&(?:amp|#0*38|#x0*26);/gi,'&');
const imageSnapshot=file=>[file.id,file.updatedAt,file.image?.url,file.fileStatus,file.alt];
export async function previewContent(record,r,entity,blogId,conn,query,fetcher,read=readDependencies(conn,fetcher)){
 const origin=conn.url;
 if(r.status!=='publish'||r.content?.protected||! /^[a-z0-9][a-z0-9_-]{0,254}$/.test(r.slug||''))throw Error(translate('z9'));
 const title=wordpressTitle(r.title?.rendered);
 record.label=title;
 const base=publicHttps(r.link||origin+'/',origin);
 const post=entity==='posts';
 if(base.origin!==new URL(origin).origin||functionalWordPressShortcode.test(r.content?.rendered)||!post&&(/^(cart|checkout|my-account|shop)$/.test(r.slug)||r.link&&base.href===origin+'/'))throw Error(translate('z9'));
 let unresolvedMedia=0;
 const images=[];
 const format=html=>descriptionHtml(html,tag=>{
  const image=/^<img\b/i.test(tag);
  if(/^<(audio|video|iframe|embed|object)\b/i.test(tag))unresolvedMedia++;
  if(/^<\/a\s*>$/i.test(tag))return '</a>';
  if(!image&&!/^<a(?=[\s>])/i.test(tag))return '';
  const attributes=new Map();
  for(const [,name,double,single,bare] of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)){
   const key=name.toLowerCase();
   attributes.set(key,attributes.has(key)?'':decodeAmp(double??single??bare));
  }
  if(image){
   try{
    const url=publicHttps(attributes.get('src')||'',base),matches=[...(attributes.get('class')||'').matchAll(/(?:^|\s)wp-image-(\d+)(?=\s|$)/g)];
    const id=Number(matches[0]?.[1]);
    if(!attributes.get('src')||matches.length!==1||!positiveId(id)||url.origin!==base.origin||url.search||url.hash)throw Error();
    const index=images.push({id,url:url.href,alt:attributes.get('alt')||''})-1;
    return '<img data-storeclone="'+index+'">';
   }catch{unresolvedMedia++;return '';}
  }
  const href=attributes.get('href');
  if(!href)return '<a>';
  try{
   const url=publicHttps(href,base);
   const target=href.startsWith('#')?url.hash||'#':url.href;
   return '<a href="'+escapeAttribute(target)+'">';
  }catch{return '<a>'}
 });
 let body=format(r.content?.rendered);
 let summary=post?format(r.excerpt?.rendered):'',inlineFiles;
 if(images.length){
  const ids=[...new Set(images.map(image=>image.id))];
  const files=new Map();
  if(ids.length<=100){
   const source=await read('media',{include:ids.join(',')});
   pageCheck(source,1);
   const inputs=await Promise.all(source.body.filter(row=>ids.includes(row.id)&&row.media_type==='image').map(async row=>[row.id,await mediaInput(row,origin,undefined,conn)]));
   if(inputs.length){
    const native=await wordPressMediaFiles(query,inputs.map(([,input])=>input));
    for(const [i,[id,input]] of inputs.entries()){
     const {filename,nodes}=native[i],file=nodes[0];
     if(nodes.length!==1||!readyMedia(file,input,filename)||!file.updatedAt||publicHttps(file.image.url).hostname!=='cdn.shopify.com')continue;
     const hash=(await readImageProof(input.originalSource,fetcher))?.hash;
     if(await originalImageMatches(hash,file.imageOriginalSource,fetcher))files.set(id,[...imageSnapshot(file),input.originalSource,hash]);
    }
   }
  }
  const resolved=images.map(({id,url,alt})=>{
   const match=files.get(id);
   if(match?.[5]!==wooUploadSource(new URL(url),conn)){unresolvedMedia++;return ''}
   return '<img src="'+escapeAttribute(match[2])+'" alt="'+escapeAttribute(alt)+'">';
  });
  const replace=html=>html.replace(/<img data-storeclone="(\d+)">/g,(_,index)=>resolved[index]);
  body=replace(body);summary=replace(summary);
  inlineFiles=[...files.values()];
 }
 if(unresolvedMedia){record.issue=translate('z9')+' · '+unresolvedMedia+' unresolved inline media references';return;}
 if(!title||!body||body.length>500000)throw Error(translate('za'));
 record.payload={inlineFiles,input:{title,handle:r.slug,body,isPublished:false,...(post?{blogId,author:{name:'Imported WordPress author'},summary}:{})}};
}
export function oldPath(url,origin){
 const u=publicHttps(url);if(u.origin!==new URL(origin).origin||u.search||u.hash||u.pathname==='/'||u.pathname.includes('//')||/^\/(?:admin|apps|cart|checkout|orders|services|shop|account|policies|tools|community|products|collections|pages|blogs)(?:\/|$)/i.test(u.pathname)||!/^\/[a-zA-Z0-9._~%/-]+$/.test(u.pathname))throw Error(translate('zb'));
 return u.pathname.replace(/\/+$/,'');
}
function mappedProduct(mapping,origin,id){
 const result=mapping?.get(wooProductKey(origin,id));if(!result?.id)throw Error(translate('zc'));
 return result;
}
function exactSourceSelection(entity,page,demo,options,windowProof){
 const customers=options?.exactCustomerIds!==undefined,coupons=options?.exactCouponIds!==undefined;
 const ids=customers?options.exactCustomerIds:coupons?options.exactCouponIds:options?.exactProductIds;
 if(ids===undefined)return null;
 const max=customers?50:25;
 if((coupons?entity!=='coupons'||Object.keys(options).some(key=>key!=='exactCouponIds'&&(key!=='updateCoupons'||options.updateCoupons!==false)):
     customers?entity!=='customers'||options.exactProductIds!==undefined||options.pairedCustomers:!['product_updates','redirects'].includes(entity))||
    page!==1||demo||options.modifiedAfter||options.modifiedBefore||windowProof||
    !Array.isArray(ids)||!ids.length||ids.length>max||![...ids].every(positiveId)||new Set(ids).size!==ids.length){
  throw Error('Enter 1 to '+max+' distinct WooCommerce '+(coupons?'coupon':customers?'customer':'product')+' IDs for an exact preview.');
 }
 return [...ids].sort((a,b)=>a-b);
}
function freshFullWooFetch(fetcher=fetch){
 return async(url,options)=>{
  const response=await fetcher(url,options);
  return response.ok&&(response.status!==200||response.headers?.get('content-range')!=null)?{ok:false,status:400}:response;
 };
}
async function exactSourceFingerprint(entity,response,total,ids){
 if(total!==ids.length||response.body.length!==ids.length||response.body.some((row,i)=>row.id!==ids[i])||
    ['customers','coupons'].includes(entity)&&(response.total!==String(ids.length)||response.pages!=='1'))throw Error(translate('z4k'));
 return fingerprint([ids,await sourcePageFingerprint(entity,response.body)]);
}
const approvedCoupons=customerWitnessTarget&&new WeakMap();
const discountGid=/^gid:\/\/shopify\/DiscountCodeNode\/[1-9]\d*$/;
function safeCouponPreview(plan){
 const {entity,shop,origin,apiUrl,page,total,pages,options,records}=plan;
 Object.freeze(options.exactCouponIds);
 Object.freeze(options);
 approvedCoupons.set(options,plan);
 return {entity,shop:{...shop},origin,...apiUrl&&{apiUrl},page,total,pages,options,records:records.map(({payload,...row})=>
  payload?{...row,payload:true}:row)};
}
function bindCouponPreview(plan){
 const saved=approvedCoupons.get(plan.options);
 if(!saved||plan.entity!==saved.entity||plan.origin!==saved.origin||plan.apiUrl!==saved.apiUrl||!Array.isArray(plan.records)||!plan.records.length||
    new Set(plan.records.map(row=>row.position)).size!==plan.records.length)throw Error(translate('z4k'));
 const records=plan.records.map(row=>{
  const approved=saved.records[row.position-1];
  if(!approved||row.position!==approved.position||row.sourceId!==approved.sourceId||row.token!==approved.token)throw Error(translate('z4k'));
  return approved;
 });
 return {...saved,records,beforeAdditionalMutation:plan.beforeAdditionalMutation};
}
function duplicatedCouponCodes(rows){
 const seen=new Set(),duplicates=new Set();
 for(const row of rows){
  const code=text(row.code).slice(0,100).toLowerCase();
  if(seen.has(code))duplicates.add(code);
  seen.add(code);
 }
 return duplicates;
}
function couponCount(value){
 if(value==null||value==='')return 0;
 const count=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
 return Number.isInteger(count)&&count>=0&&count<2147483648?count:NaN;
}
const noCouponSpend=value=>value==null||value===''||value===0||typeof value==='string'&&/^0+(?:\.0+)?$/.test(value);
const couponExpired=p=>p.originalEndsAt&&Date.parse(p.originalEndsAt)<=Date.now();
const exactCouponExpiryPrefix='storeclone-woo-expiry-ms-';
const exactCouponExpiryTags=tags=>list(tags).filter(tag=>typeof tag==='string'&&tag.startsWith(exactCouponExpiryPrefix)).sort();
function claimedCouponQuery(query,lock,row,stop){
 return async(document,variables,options)=>{
  if(document.startsWith('mutation')){
   const current=await readHistoryLock(query).catch(()=>null);
   if(current?.ownerId!==lock.ownerId||current.compareDigest!==lock.compareDigest||
      current.pending?.entity!=='coupons'||current.pending.token!==row.token)throw Error(translate('z1t'));
   if(stop())throw mutationHeld('y1t');
   if(couponExpired(row.payload))throw mutationHeld('z5s');
  }
  return query(document,variables,options);
 };
}
async function exactCouponAction(p,query){
 const checkedQuery=async(document,variables)=>{
  const mutation=document.startsWith('mutation');
  if(mutation&&couponExpired(p))throw mutationHeld('z5s');
  const result=await query(document,variables,mutation?{retryThrottles:false}:undefined);
  if('code' in variables){
   const byCode=result?.codeDiscountNodeByCode;
   if(byCode!==null&&!discountGid.test(byCode?.id??''))throw review(translate('y3a'));
  }
  if(variables.q){
   const {nodes,pageInfo}=result?.codeDiscountNodes??{};
   if(!Array.isArray(nodes)||pageInfo?.hasNextPage!==false||nodes.some(node=>!discountGid.test(node?.id??'')||
      !sameJson(exactCouponExpiryTags(node.codeDiscount?.tags),exactCouponExpiryTags(p.input.tags))))throw review(translate('y3a'));
  }
  if(mutation&&result?.discountCodeBasicCreate?.userErrors?.length!==0)throw review(translate('y3a'));
  return result;
 };
 const create=await couponAction(p,checkedQuery,false);
 if(!create)return null;
 return async()=>{
  const {id}=await create();
  if(!discountGid.test(id))throw review(translate('y3a'));
  const {codeDiscountNode:node}=await query('query ExactCouponReadback($id:ID!){codeDiscountNode(id:$id){id codeDiscount{__typename ... on DiscountCodeBasic{tags startsAt endsAt status asyncUsageCount usageLimit appliesOncePerCustomer codes(first:2){nodes{code} pageInfo{hasNextPage}} minimumRequirement{__typename} context{__typename} combinesWith{orderDiscounts productDiscounts shippingDiscounts} customerGets{items{__typename} value{__typename ... on DiscountPercentage{percentage} ... on DiscountAmount{amount{amount currencyCode} appliesOnEachItem}}}}}}}',{id});
  const v=node?.codeDiscount,{input}=p,items=input.customerGets.items;
  const expiry=tags=>list(tags).filter(tag=>tag.startsWith('storeclone-original-expiry-')).sort();
  if(node?.id!==id||v?.__typename!=='DiscountCodeBasic'||v.status!=='SCHEDULED'||
     Date.parse(v.startsAt)!==Date.parse(input.startsAt)||v.endsAt!==null||v.asyncUsageCount!==0||
     v.minimumRequirement!==null||v.context?.__typename!=='DiscountBuyerSelectionAll'||
     !['orderDiscounts','productDiscounts','shippingDiscounts'].every(key=>v.combinesWith?.[key]===false)||
     !sameJson(couponOwnerTags(v.tags),[p.sourceTag])||!sameJson(expiry(v.tags),expiry(input.tags))||
     !sameJson(exactCouponExpiryTags(v.tags),exactCouponExpiryTags(input.tags))||
     v.codes?.pageInfo?.hasNextPage!==false||v.codes.nodes?.length!==1||
     text(v.codes.nodes[0].code).toLowerCase()!==input.code.toLowerCase()||
     v.usageLimit!==(input.usageLimit??null)||v.appliesOncePerCustomer!==input.appliesOncePerCustomer||
     !valueEqual(v.customerGets?.value,input.customerGets.value,p.currency)||
     (items.all?v.customerGets.items?.__typename!=='AllDiscountItems':!await sameScopedItems(id,items,query)))throw review(translate('y3a'));
  return {id};
 };
}

function duplicateCustomerContacts(rows){
 const owners=new Map(),conflicts=new Set();
 for(const {id,email,billing} of rows){
  const contacts=[typeof email==='string'&&email.trim().toLowerCase(),normalizedPhone(billing?.phone,billing?.country)];
  for(const contact of contacts.filter(Boolean)){
   if(owners.has(contact)){
    conflicts.add(owners.get(contact));
    conflicts.add(id);
   }else owners.set(contact,id);
  }
 }
 return conflicts;
}
async function verifyExactCustomerRecords(plan,rows){
 const conflicts=duplicateCustomerContacts(rows),positions=new Set();
 for(const record of plan.records){
  const {position,sourceId}=record,source=rows[position-1];
  if(!positiveId(position)||source?.id!==sourceId||!positiveId(sourceId)||positions.has(position))throw Error(translate('z4k'));
  positions.add(position);
  if(record.issue)continue;
  const token=await fingerprint([plan.origin,'customers',sourceId]);
  if(record.token!==token||conflicts.has(sourceId))throw Error(translate('z4k'));
  const customer=normalizeCustomerForImport(source,'scwoo-'+token.slice(0,48));
  const expected=plan.options.preserveCustomerDistricts===true?await customerDistrictProjection(customer):customer;
  if(!sameJson(record.payload,expected))throw Error(translate('z4k'));
 }
}
async function exactProductMappings(query){
 const cursors=new Set();
 const {productMappings}=await readOrderCatalog(async(...args)=>{
  const result=await query(...args),{nodes,pageInfo}=result?.products??{};
  if(!Array.isArray(nodes)||nodes.length>250||typeof pageInfo?.hasNextPage!=='boolean'||
     nodes.some(row=>!/^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(row?.id??'')||typeof row.handle!=='string'||!row.handle||
      row.metafield!==null&&typeof row.metafield?.value!=='string'))throw Error(translate('z4e'));
  if(pageInfo.hasNextPage){
   const cursor=pageInfo.endCursor;
   if(!nodes.length||typeof cursor!=='string'||!cursor||cursors.has(cursor))throw Error(translate('z4e'));
   cursors.add(cursor);
  }
  return result;
 });
 return productMappings;
}
export async function resolveBlog(query,handle){
 if(!/^[a-z0-9][a-z0-9-]{0,254}$/.test(handle||''))throw Error(translate('zd'));
 const {blogs}=await query('query ImportBlogs{blogs(first:100){nodes{id handle} pageInfo{hasNextPage}}}');
 const found=blogs.nodes.filter(b=>b.handle===handle);
 if(found.length!==1||blogs.pageInfo.hasNextPage)throw Error(translate('ze'));
 return found[0].id;
}
function checkCollectionTerm(entity,options){
 const type=options?.collectionTermType;
 if(type!==undefined&&type!=='category'&&(type!=='brand'||entity!=='collection_merge'||options.linkedCollectionMembers!==true))throw Error(translate('z4h'));
 if(options?.createMissingUnpublished===true&&(entity!=='collection_merge'||options.linkedCollectionMembers!==true||
   type!==undefined&&type!=='category'||!positiveId(options.categoryId)))throw Error(translate('z4h'));
}
async function collectionMemberSource(options,read,stop,linkedMode){
 const type=options.collectionTermType??'category',membership=type==='brand'?'brands':'categories';
 const slug=options.categorySlug?.trim().toLowerCase();
 if(!/^[a-z0-9][a-z0-9-]{0,254}$/.test(slug||''))throw Error(translate('z331'));
 if(linkedMode){
  const get=read;
  read=async(path,params)=>{
   const response=await get(path,params);
   if(!/^(0|[1-9]\d*)$/.test(response.total??'')||!/^(0|[1-9]\d*)$/.test(response.pages??''))throw Error(translate('z4h'));
   pageCheck(response,params.page);
   return response;
  };
 }
 const terms=await wooPages(read,'products/'+membership,{cap:100,params:{slug},stop});
 const [term]=terms;
 if(terms.length!==1||term.slug!==slug)throw Error(translate('z4h'));
 const creating=customerWitnessTarget&&options.createMissingUnpublished===true;
 if(creating&&(term.id!==options.categoryId||slug.length>230||!text(term.name)||text(term.name).length>255))throw Error(translate('z4h'));
 const rows=await wooPages(read,'products',{cap:2500,params:{[type]:term.id,status:'publish',_fields:(linkedMode?'id,slug,status,':'id,status,')+membership},stop});
 if(rows.some(row=>typeof row.status!=='string'||!Array.isArray(row[membership])))throw Error(translate('z4h'));
 const products=rows.filter(row=>row.status==='publish'&&row[membership].some(member=>member?.id===term.id));
 if(linkedMode&&(products.length!==rows.length||products.some(row=>{
  const ids=row[membership].map(member=>member?.id);
  return !ids.every(positiveId)||new Set(ids).size!==ids.length;
 })))throw Error(translate('z4h'));
 if(creating&&products.some(row=>!text(row.slug)))throw Error(translate('z4h'));
 const sourceId='woo:'+type+':'+term.id,title=normalizedCatalogTitle(term.name);
 const input=creating?{handle:slug,title:text(term.name),descriptionHtml:descriptionHtml(term.description)}:null;
 const sourceFingerprint=await fingerprint(creating?['create unpublished',sourceId,input,products.map(p=>[p.id,p.slug])]:
  linkedMode?['linked',sourceId,slug,title,products.map(p=>[p.id,text(p.slug)])]:[sourceId,slug,title,products.map(p=>p.id)]);
 return {sourceId,slug,title,term,products,sourceFingerprint,input};
}
async function linkedCollectionCatalog(query,shop,collectTitles=false){
 const cursors={products:new Set(),collections:new Set()};
 const catalog=await readDestination(async(...args)=>{
  const result=await query(...args);
  for(const kind of ['products','collections'])if(Object.hasOwn(result??{},kind)){
   const {nodes,pageInfo}=result[kind]??{},type=kind==='products'?'Product':'Collection';
   const idPattern=new RegExp('^gid://shopify/'+type+'/[1-9]\\d*$');
   if(!Array.isArray(nodes)||nodes.length>250||typeof pageInfo?.hasNextPage!=='boolean'||nodes.some(row=>!idPattern.test(row?.id??'')||
      typeof row.handle!=='string'||!row.handle||collectTitles&&kind==='collections'&&!text(row.title)||
      row.metafield!==null&&typeof row.metafield?.value!=='string'))throw Error(translate('z4e'));
   if(pageInfo.hasNextPage){
    const cursor=pageInfo.endCursor;
    if(!nodes.length||typeof cursor!=='string'||!cursor||cursors[kind].has(cursor))throw Error(translate('z4e'));
    cursors[kind].add(cursor);
   }
  }
  return result;
 },{wooDuplicates:collectTitles?'collections':false});
 if(catalog.domain!==shop.myshopifyDomain||catalog.currency!==shop.currencyCode)throw Error(translate('z6h'));
 return catalog;
}
async function verifyLinkedCollectionMembers(payload,origin,query,shop,verifyCatalog){
 const {row,ids,scopeKeys}=payload,key=sourceIdentity(origin,row.sourceId);
 if(verifyCatalog){
  const catalog=await linkedCollectionCatalog(query,shop).catch(()=>null);
  const target=catalog?.collectionMappings.get(key);
  if(target?.id!==row.existingId||target.handle!==row.handle||ids.some((id,i)=>catalog.productMappings.get(scopeKeys[i])?.id!==id))throw review(translate('z4e'));
 }
 await verifyCollectionTargets([row.existingId,...ids],[key,...scopeKeys],query);
}
async function verifyCollectionTargets(ids,scopeKeys,query){
 await verifyMappingTargets(ids,scopeKeys,async(document,variables)=>{
  const result=await query(document,variables),requested=variables.ids;
  if(!Array.isArray(result?.nodes)||result.nodes.length!==requested.length||result.nodes.some(node=>!requested.includes(node?.id))||
     new Set(result.nodes.map(node=>node.id)).size!==requested.length)throw review(translate('z4e'));
  return result;
 });
}
function withCategoryPublicationAccess(query){
 return async(...args)=>{
  const result=await query(...args);
  const scopes=result?.currentAppInstallation?.accessScopes;
  if(!Array.isArray(scopes)||!scopes.some(scope=>scope?.handle==='read_publications'))throw review(missingScope('read_publications').message);
  return result;
 };
}
async function verifyCategoryWriteAccess(query,expected){
 const shop=await verifyAccess(withCategoryPublicationAccess(query),'collection_merge');
 if(shop?.myshopifyDomain!==expected.myshopifyDomain||shop.currencyCode!==expected.currencyCode)throw review(translate('z6h'));
}
async function verifyUnpublishedCategory(id,p,origin,query,shop){
 const key=sourceIdentity(origin,p.row.sourceId);
 const {actual,members}=await readCollection(id,query,2500,row=>{
  const connection=row.products;
  if(!row.updatedAt||row.handle!==p.input.handle||row.title!==p.input.title||
    row.descriptionHtml!==p.input.descriptionHtml||row.metafield?.value!==key||
    !Array.isArray(connection?.nodes)||typeof connection?.pageInfo?.hasNextPage!=='boolean')throw review(translate('y2c'));
 });
 if(members.size!==p.ids.length||p.ids.some(member=>!members.has(member))||
   !/^gid:\/\/shopify\/Collection\/[1-9]\d*$/.test(id))throw review(translate('y2c'));
 const {shop:observed,collection}=await query('query ExactCategoryUnpublished($id:ID!){shop{myshopifyDomain currencyCode} collection(id:$id){id updatedAt resourcePublicationsCount(onlyPublished:false){count precision}}}',{id});
 if(observed?.myshopifyDomain!==shop.myshopifyDomain||observed.currencyCode!==shop.currencyCode||
   collection?.id!==id||collection.updatedAt!==actual.updatedAt||
   collection.resourcePublicationsCount?.precision!=='EXACT'||collection.resourcePublicationsCount.count!==0)throw review(translate('y2c'));
}
async function previewExactCategory(origin,shop,source,record,query){
 const {sourceId,slug,products,input}=source;
 const catalog=await linkedCollectionCatalog(query,shop,true);
 const key=sourceIdentity(origin,sourceId),mapped=catalog.collectionMappings.get(key);
 const scopeKeys=products.map(p=>wooProductKey(origin,p.id));
 const ids=scopeKeys.map(scope=>catalog.productMappings.get(scope)?.id);
 if(!ids.length||ids.some(id=>!id)||new Set(ids).size!==ids.length||
   (mapped?mapped.handle!==slug||catalog.collections.get(slug)!==mapped.id:
     catalog.collectionMappings.has(key)||catalog.collections.has(slug)||wooDuplicateMatch(catalog.wooDuplicates,'collection',input))){
  return {...record,issue:translate('z4e')};
 }
 const payload={row:{sourceId,handle:slug,...(mapped?{existingId:mapped.id}:{})},
  input,ids,scopeKeys,missing:mapped?[]:ids};
 try{
  await verifyCollectionTargets(ids,scopeKeys,query);
  if(mapped)await verifyUnpublishedCategory(mapped.id,payload,origin,query,shop);
 }catch{return {...record,issue:translate('y2c')};}
 const collectionMembers=products.map((p,i)=>({sourceId:p.id,shopifyId:ids[i],
  handle:catalog.productMappings.get(scopeKeys[i]).handle,state:mapped?'present':'add'}));
 return {...record,categoryId:source.term.id,collectionMembers,payload,skip:!!mapped};
}
async function previewCollectionMembers(origin,shop,options,read,query,stop){
 const linkedMode=customerWitnessTarget&&options.linkedCollectionMembers===true;
 const source=await collectionMemberSource(options,read,stop,linkedMode);
 const {sourceId,slug,title,term,products,sourceFingerprint}=source;
 const token=await fingerprint([origin,'collection_merge',sourceId]),key=sourceIdentity(origin,sourceId);
 const result={entity:'collection_merge',shop,origin,options,page:1,total:1,pages:1,sourceFingerprint};
 const record={position:1,token,label:term.name||slug};
 if(customerWitnessTarget&&options.createMissingUnpublished===true){
  return {...result,records:[await previewExactCategory(origin,shop,source,record,query)]};
 }
 const {collections,collectionMappings,productMappings}=await (linkedMode?linkedCollectionCatalog(query,shop):readDestination(query));
 const mapped=collectionMappings.get(key);
 const legacyId=!linkedMode&&!collectionMappings.has(key)&&title&&collections.get(slug);
 if(!mapped?.id&&!legacyId)return {...result,records:[{...record,issue:translate('z4e')}]};
 const row={sourceId,existingId:mapped?.id||legacyId,handle:mapped?.handle||slug,...(legacyId?{legacyTitle:title}:{})};
 const current=await readMappedCollectionMembers(row,origin,query).catch(()=>null);
 if(!current)return {...result,records:[{...record,issue:translate('y2c')}]};
 const {members,linked}=current;
 const scopeKeys=products.map(p=>wooProductKey(origin,p.id));
 const ids=scopeKeys.map(key=>productMappings.get(key)?.id).filter(Boolean);
 const wanted=new Set(ids),missing=ids.filter(id=>!members.has(id)),unmapped=products.length-ids.length;
 const extra=[...members].filter(id=>!wanted.has(id)).length;
 record.label+=' · '+(ids.length-missing.length)+' present · '+missing.length+' to add · '+unmapped+' unmapped · '+extra+' unmatched';
 if(linkedMode){
  record.collectionMembers=products.map((p,i)=>{
   const owner=productMappings.get(scopeKeys[i]),shopifyId=owner?.id??null;
   return {sourceId:p.id,shopifyId,handle:owner?.handle||text(p.slug),state:shopifyId?(members.has(shopifyId)?'present':'add'):'unmapped'};
  });
  const payload={row,ids,missing,scopeKeys:scopeKeys.filter(key=>productMappings.get(key)?.id)};
  if(!linked||wanted.size!==ids.length)return {...result,records:[{...record,issue:translate('z4h')}]};
  try{await verifyLinkedCollectionMembers(payload,origin,query,shop,false);}
  catch{return {...result,records:[{...record,issue:translate('z4e')}]};}
  Object.assign(record,{payload,skip:missing.length===0});
 }else if(unmapped||wanted.size!==ids.length||!linked&&(!members.size||extra))record.issue=translate('z4h');
 else {
  if(!linked)record.label+=' · '+translate('link_collection');
  Object.assign(record,{payload:{row,ids,missing,scopeKeys},skip:linked&&!missing.length});
 }
 return {...result,records:[record]};
}
export async function scanAdditional(conn,{entity,page=1,blogHandle='',demo=false,authorized=false,crossCheck:standaloneCrossCheck=false,stop=()=>false,expectedTotal,previousLastId,mappedProducts,windowProof,orderGuard,options={}},query=adminQuery,fetcher=fetch){
 if(!authorized)throw Error(translate('zf'));
 if(!positiveId(page)||page>10000)throw Error(translate('zg'));
 const apiUrl=conn.apiUrl&&wooApiOrigin(conn);
 if(customerWitnessTarget)checkCollectionTerm(entity,options);
 const exactIds=customerWitnessTarget&&exactSourceSelection(entity,page,demo,options,windowProof);
 const exactCustomers=customerWitnessTarget&&exactIds&&entity==='customers';
 const exactCoupons=customerWitnessTarget&&exactIds&&entity==='coupons';
 if(customerWitnessTarget&&exactIds){
  options={...options,[exactCustomers?'exactCustomerIds':exactCoupons?'exactCouponIds':'exactProductIds']:exactIds};
  fetcher=freshFullWooFetch(fetcher);
 }
 if(customerWitnessTarget&&entity==='collection_merge'&&options.linkedCollectionMembers===true){
  if(page!==1||demo||options.modifiedAfter||options.modifiedBefore||windowProof)throw Error(translate('z4h'));
  fetcher=freshFullWooFetch(fetcher);
 }
 const [shop,inventoryWrite]=await verifyAccess(
  customerWitnessTarget&&options?.createMissingUnpublished===true?withCategoryPublicationAccess(query):query,entity,true);
 const params=cutoverWindow(options.modifiedAfter,options.modifiedBefore);
 if(customerWitnessTarget&&exactIds)params.include=exactIds.join(',');
 if(productLinkScope&&entity==='product_links'&&options.productIds)params.include=options.productIds.join(',');
 if(params.modified_after&&!deltaEntities.includes(entity))throw Error(translate('zh'));
 const crossCheck=standaloneAdditional&&(standaloneCrossCheck||customerWitnessTarget&&(exactCustomers||exactCoupons));
 const checkSettledOrder=!standaloneAdditional&&standaloneCrossCheck&&entity==='orders';
 // Keep dependency digests in the targeted preview, including variants and refunds.
 const orderRecords=entity==='orders'||entity==='orders_audit';
 const request=readDependencies(conn,fetcher),sourceChecks=crossCheck||orderRecords||options.pairedCustomers||['coupons','pages','posts','media'].includes(entity)||entity.startsWith('product_')?[]:undefined;
 const read=sourceChecks?async(...args)=>{
  const response=await request(...args);
  sourceChecks.push([args,await fingerprint(response)]);
  return response;
 }:request;
 if(standaloneAdditional&&entity==='collection_merge'){
  const approval=customerWitnessTarget&&options.linkedCollectionMembers===true?await readHistoryLock(query):null;
  const preview=await previewCollectionMembers(conn.url,shop,options,request,query,stop);
  if(apiUrl)preview.apiUrl=apiUrl;
  if(approval)preview.collectionApproval=[approval.ownerId,approval.compareDigest];
  return preview;
 }
 if(entity==='configuration'){
  if(page!==1)throw Error(translate('zi'));
  const config=await sourceConfiguration(conn,fetcher);
  return {entity,shop,origin:conn.url,page:1,total:config.length,pages:1,demo,options,sourceFingerprint:await fingerprint(config),records:config.map((payload,i)=>({position:i+1,token:String(i),payload}))};
 }
 if(entity==='category_menu'){
  if(page!==1)throw Error(translate('zj'));
  const categories=await wooMenuCategories(request,stop);
  const {collectionMappings}=await readDestination(query);
  const menu=categoryMenu(categories,collectionMappings,conn.url);
  const token=await fingerprint([conn.url,entity]);
  const row={position:1,token};
  if(menu.issues.length||!menu.items.length)row.issue=translate('tu')+menu.issues.length+translate('zk');
  else{
   row.payload={
    input:{handle:'storeclone-woo-'+token.slice(0,16),title:'Imported WooCommerce categories',items:menu.items},
    scopeKeys:menu.scopeKeys,
   };
   if(standaloneCrossCheck){
    try{row.skip=!await action({entity},row,query);}
    catch(e){row.issue=e.reviewReason||translate('z1a');}
   }
  }
  return {entity,shop,origin:conn.url,...apiUrl&&{apiUrl},page:1,total:1,pages:1,demo,options,sourceFingerprint:await fingerprint(categories),records:[row]};
 }
 if(params.modified_after&&!windowProof)windowProof=await sourceWindow(conn,entity,fetcher,params,stop);
 const response=await sourcePage(conn,entity,page,fetcher,params,100,windowProof),counts=pageCheck(response,page);
 const exactFingerprint=customerWitnessTarget&&exactIds?await exactSourceFingerprint(entity,response,counts.total,exactIds):null;
 if(expectedTotal!=null&&expectedTotal!==counts.total)throw Error(translate('zl'));
 if(previousLastId!=null&&response.body.length&&response.body[0].id<=previousLastId)throw Error(translate('zm'));
 const sourceRecords=demo?response.body.slice(0,5):response.body;
 const customerConflicts=customerWitnessTarget&&exactCustomers?duplicateCustomerContacts(sourceRecords):null;
 const couponConflicts=customerWitnessTarget&&exactCoupons?duplicatedCouponCodes(sourceRecords):null;
 const catalog=orderRecords||productLinkScope&&entity==='product_links'?await readOrderCatalog(query):entity==='coupons'?await readDestination(query):null;
 const mapping=customerWitnessTarget&&exactIds&&!exactCustomers&&!exactCoupons?await exactProductMappings(query):orderRecords?await orderProductMappings(conn.url,sourceRecords,catalog,read,stop):['reviews','redirects','product_updates','coupons'].includes(entity)?(mappedProducts??catalog?.productMappings??(await readDestination(query)).productMappings):null;
 const sourceCurrency=['coupons','product_updates'].includes(entity)?(await read('settings/general/woocommerce_currency')).body.value:null;
 if(entity==='product_updates'&&sourceCurrency!==shop.currencyCode)throw Error(translate('zn'));
 const blogId=entity==='posts'?await resolveBlog(query,blogHandle):null;
 const records=[],reviewTarget=entity==='reviews'?await fingerprint(shop.myshopifyDomain):null;
 const contentIndex=crossCheck&&['pages','posts'].includes(entity)?await readContentIndex(query,entity,blogId):null;
 const guard=orderRecords&&(crossCheck||checkSettledOrder||entity==='orders_audit')
  ? orderGuard??createShopifyOrderMarkerGuard({query,shop,stop,verifyAtStart:entity==='orders'})
  : undefined;
 const destinationPlan={entity,origin:conn.url,mapping,options,markerOwner:guard?.lookup};
 for(const r of sourceRecords){
  if(stop())throw Error(translate('y1t'));
  // No source identifiers or personal fields are retained in persistent app storage.
  const baseToken=await fingerprint([conn.url,entity.replace(/_audit$/,''),r.id]);
  const token=options.modifiedAfter||['product_updates','customer_merge'].includes(entity)?await fingerprint([baseToken,r.date_modified_gmt||'',options]):baseToken,tag='scwoo-'+baseToken.slice(0,48);
  const record={token,position:records.length+1,revision:await fingerprint([r.id,r.date_modified_gmt||'',r.date_created_gmt||'',r.modified_gmt||''])};
  if(customerWitnessTarget&&exactIds&&!exactCustomers)record.label='WooCommerce '+(exactCoupons?'coupon':'product')+' '+r.id;
  try{
   if(entity==='customers'){
    if(customerWitnessTarget&&positiveId(r.id))record.label='WooCommerce customer '+r.id;
    if(customerWitnessTarget&&exactCustomers){
     record.sourceId=r.id;
     if(customerConflicts.has(r.id))throw review(translate('zz'));
    }
    const customer=normalizeCustomerForImport(r,tag);
    record.payload=options.preserveCustomerDistricts===true?await customerDistrictProjection(customer):customer;
   }
   else if(entity==='orders'){record.payload=await normalizeHistorical(r,tag,shop.currencyCode,read,options.terminalOrders===true);record.sourceId=r.id;}
   else if(entity==='coupons'){
    let coupon=r;
    if(customerWitnessTarget&&exactCoupons){
     record.sourceId=r.id;
     const code=text(r.code),usageLimit=couponCount(r.usage_limit);
     if(code.length>100||couponConflicts.has(code.toLowerCase())||!Number.isInteger(usageLimit)||
        ![0,1].includes(couponCount(r.usage_limit_per_user))||couponCount(r.usage_count)!==0||
        couponCount(r.limit_usage_to_x_items)!==0||!noCouponSpend(r.minimum_amount)||!noCouponSpend(r.maximum_amount)||
        ['free_shipping','individual_use','exclude_sale_items'].some(key=>r[key]!=null&&typeof r[key]!=='boolean')||
        ['product_ids','product_categories','excluded_product_ids','excluded_product_categories','email_restrictions']
         .some(key=>r[key]!=null&&!Array.isArray(r[key]))||
        !/^[A-Z]{3}$/.test(sourceCurrency??''))throw review(translate('y3a'));
     coupon={...r,usage_limit:usageLimit};
    }
    const scopeKeys=[];
    const ids=(values,targets,prefix)=>[...new Set(list(values).map(id=>{
     const key=sourceIdentity(conn.url,prefix+id);
     scopeKeys.push(key);
     return targets.get(key)?.id;
    }).filter(Boolean))];
    const payload=normalizeCoupon(coupon,shop.currencyCode,sourceCurrency,{productIds:ids(r.product_ids,mapping,'woo:'),collectionIds:ids(r.product_categories,catalog.collectionMappings,'woo:category:')});
    if(customerWitnessTarget&&exactCoupons&&payload.originalEndsAt){
     payload.input.tags=[...list(payload.input.tags),exactCouponExpiryPrefix+Date.parse(payload.originalEndsAt)];
    }
    payload.input.tags=[...(payload.input.tags||[]),tag];
    record.payload=Object.assign(payload,{sourceTag:tag,currency:shop.currencyCode,scopeKeys});
   }
   else if(entity==='reviews'){
    record.payload={...reviewExport(r,mappedProduct(mapping,conn.url,r.product_id).handle),...reviewExtras(r,conn.url,options),source_review_id:baseToken};
    record.payload.source_review_revision=await reviewRevision(record.payload,reviewTarget);record.payload.source_review_target=reviewTarget;
    const previous=options.reviewBaseline?.[baseToken];if(previous){if(previous===record.payload.source_review_revision)record.skip=true;else record.issue=translate('y34')}
   }
   else if(entity==='refund_archive'){if(!list(r.refunds).length){record.skip=true}else record.payload=refundExport(r)}
   else if(entity==='customer_merge'){
    const p=normalizeCustomerForImport(r,await customerSourceTag(conn.url,r.id));
    const {email:mail,phone,tags:[sourceTag]}=p.input,id=await exactCustomer(query,mail,sourceTag,phone);
    if(id&&mail)record.payload=await previewCustomerMerge(p,id,query);
    else if(options.pairedCustomers){
     record.payload={id,mail,phone,sourceTag};
     record.skip=true;
    }else record.issue=translate(id?'zq':'zp');
   }
   else if(entity==='product_updates'){
    const payload=await previewMappedProduct(r,conn.url,mappedProduct(mapping,conn.url,r.id),read,query,{location:options.location||'',fields:options.updateFields,sourceConnection:conn});
    if(!inventoryWrite&&writesMappedInventory(payload))throw missingScope('write_inventory');
    record.payload=payload;
   }
   else if(productLinkScope&&entity==='product_links'){
    record.sourceId=r.id;
    record.label=r.name;
    const key=wooProductKey(conn.url,r.id),owned=catalog.productMappings.get(key);
    if(!owned&&catalog.productMappings.has(key))throw productLinkError('source_identity_duplicate');
    const id=owned?.id??catalog.products.get(r.slug);
    const renamed=!id&&options.productIds&&options.checkRenamedHandles===true?await findRenamedProduct(r,read,query,stop):null;
    record.payload=await previewMappedProduct(r,conn.url,renamed??{id},read,query,{fields:{},linkExisting:true,sourceConnection:conn});
    if(renamed)Object.assign(record.payload,{sourceHandle:r.slug,sourceSkuOwners:renamed.owners});
    if(!renamed)record.label=r.name+' · '+record.payload.handle;
   }
   else if(entity==='orders_audit')record.payload=await archiveHistoricalOrderAudit(r,tag,shop,read,query,destinationPlan);
   else if(entity==='media'){
    const input=await mediaInput(r,conn.url,token,conn);
    if(input.contentType==='IMAGE'){
     const proof=await readImageProof(input.originalSource,fetcher);
     if(!proof)throw Error(translate('z1b'));
     input.mimeType=r.mime_type;input.imageHash=proof.hash;
    }
    record.payload=input;
   }
   else if(entity==='pages'||entity==='posts')await previewContent(record,r,entity,blogId,conn,query,fetcher,read);
   else if(entity==='redirects'){
    const m=mappedProduct(mapping,conn.url,r.id);
    record.payload={id:m.id,sourceId:r.id,input:{path:oldPath(r.permalink,conn.url),target:'/products/'+m.handle}};
   }
  }catch(e){
   record.issue=productLinkScope&&entity==='product_links'&&e.linkReviewReason||e.message;
   if(productLinkScope&&entity==='product_links'&&e.linkSkuOwners)record.skuOwners=e.linkSkuOwners;
  }
  if(record.payload&&!record.issue&&(checkSettledOrder||crossCheck&&Object.hasOwn(matchIssue,entity))){
   try{
    if(contentIndex){
     const match=await contentMatch(contentIndex,record.payload.input,query,record.token);
     if(match==='review')throw Error(translate('z1i'));
     if(match==='existing')record.skip=true;
    }else if(!await action(destinationPlan,record,query,fetcher,true))record.skip=true;
   }catch(e){
    record.issue=productLinkScope&&entity==='product_links'&&e.linkReviewReason||e.reviewReason||translate(standaloneAdditional?matchIssue[entity]:'zx');
    if(productLinkScope&&entity==='product_links'&&e.linkSkuOwners)record.skuOwners=e.linkSkuOwners;
   }
  }
  records.push(record);
 }
 if(entity==='orders_audit'&&!orderGuard)await guard.verify();
 const plan={entity,shop,origin:conn.url,...apiUrl&&{apiUrl},page,...counts,records,mapping,demo,options,sourceChecks,windowFingerprint:windowProof?.fingerprint,sourceFingerprint:(customerWitnessTarget&&exactFingerprint)||await sourcePageFingerprint(entity,response.body),lastSourceId:response.body.at(-1)?.id??null};
 return customerWitnessTarget&&exactCoupons?safeCouponPreview(plan):plan;
}
async function historicalOrderAudit(r,tag,shop,read,query,plan){
 let normalized,reason='';
 const checks={
  order_summary_match:'',payment_ledger_match:'',refund_record_match:'',closed_at_match:'',
  catalog_mapping_match:'',catalog_source_link_match:'',line_items_match:'',line_amounts_match:'',line_source_identity_match:'',
  shipping_lines_match:'',discount_codes_match:'',customer_link_match:'',customer_source_link_match:''
 };
 try{normalized=normalizeOrder(r,tag,shop.currencyCode,{terminal:true,refundDetails:await historicalRefundDetails(r,read,true)})}
 catch(e){reason=e.message}
 const contact=normalized&&orderContactLoss(r,normalized.input);
 // An incomplete contact projection cannot supply legacy identity hints.
 const match=await reconcileHistoricalOrder(query,normalized&&!contact?orderMatchInput(normalized,r.id,plan.origin):{tag},plan.markerOwner).catch(()=>({status:'review'}));
 const candidate=match.status==='matched'?await orderMoneyCheck(query,match.id,orderAuditTarget&&!!plan.archivedProofs):null;
 const a=contact&&candidate&&!orderSourceMatch(candidate,tag)?null:candidate;
 const details=orderDetailChecks(normalized?.input,a);
 if(contact){
  if(contact.buyerEmail)details.buyer_email_match='review';
  if(contact.buyerPhone)details.buyer_phone_match='review';
  if(contact.billingAddress)details.billing_address_match='review';
  if(contact.shippingAddress)details.shipping_address_match='review';
 }
 if(!reason)reason=!a?translate(match.status==='review'?'zx':'tv'):await auditOrderDifference(plan,normalized,a,tag,query,checks,details,contact,
  orderAuditTarget?{raw:r,read}:undefined);
 return {actual:a,reason,identity:match.status,normalized,contact,
  fields:{...details,...checks,match:!reason?'matched':match.status==='review'?'ambiguous':'review'}};
}
async function archiveHistoricalOrderAudit(r,tag,shop,read,query,plan){
 const {actual:a,reason,fields}=await historicalOrderAudit(r,tag,shop,read,query,plan);
 const catalogLines=list(r.line_items).filter(line=>line.product_id).length;
 const linkedLines=a?.lineItems?.pageInfo.hasNextPage===false?list(a.lineItems.nodes).filter(line=>line.variant?.id).length:'';
 const money=key=>a?.[key]?.shopMoney?.amount||'';
 return {
  ...orderArchive(r,reason||translate('tw')),
  destination_order_id:a?.id||'',
  destination_total:money('totalPriceSet'),destination_tax:money('totalTaxSet'),
  destination_current_total:money('currentTotalPriceSet'),destination_current_tax:money('currentTotalTaxSet'),
  destination_financial_status:a?.displayFinancialStatus||'',destination_fulfillment_status:a?.displayFulfillmentStatus||'',
  destination_order_closed:a?.closed??'',destination_closed_utc:a?.closedAt||'',destination_merchant_editable:a?.merchantEditable??'',
  destination_received:money('totalReceivedSet'),destination_refunded:money('totalRefundedSet'),destination_net_payment:money('netPaymentSet'),
  source_catalog_lines:catalogLines,destination_variant_links:linkedLines,destination_customer_link:a?.customer?.id?'yes':'',
  ...fields
 };
}

export function createHistoricalOrderReviewer(query){
 let catalog;
 return async({rows,origin,shop,read,stop})=>{
  if(!catalog)catalog=await readOrderCatalog(query);
  const mapping=await orderProductMappings(origin,rows,catalog,read,stop);
  const plan={origin,mapping,...(orderAuditTarget?{archivedProofs:new Map()}:{})};
  const verdicts=[];
  for(const row of rows){
   if(stop())throw Error(translate('y1t'));
   const tag='scwoo-'+(await fingerprint([origin,'orders',row.id])).slice(0,48);
   try{
    const {actual,identity,normalized,fields,contact}=await historicalOrderAudit(row,tag,shop,read,query,plan);
    const summary=fields.order_summary_match?orderSummaryFields(normalized,actual):{};
    const match=!normalized||contact&&!actual?'review':!actual&&identity!=='review'?'missing':fields.match==='matched'&&!auditFieldsMatch(summary)?'review':fields.match;
    verdicts.push({id:row.id,destinationId:actual&&orderSourceMatch(actual,tag)?actual.id:undefined,...fields,...summary,match,...(!normalized||contact?{reason:'invalid_source'}:{})});
   }catch{
    if(stop())throw Error(translate('y1t'));
    verdicts.push({id:row.id,match:'review',reason:'destination_unavailable'});
   }
  }
  if(orderAuditTarget&&plan.archivedProofs.size){
   catalog=await readOrderCatalog(query).catch(()=>undefined);
   return verdicts.map(row=>{
    const proof=plan.archivedProofs.get(row.id);
    if(!proof||row.match!=='matched')return row;
    const current=catalog?.productMappings;
    const same=current&&[...proof].every(([key,expected])=>expected?current.get(key)?.id===expected:!current.has(key));
    return same?row:{id:row.id,destinationId:row.destinationId,match:'review',reason:'destination_catalog_changed'};
   });
  }
  return verdicts;
 };
}

const ORDER_NORMALIZATION_REASONS={
 z54:'unsupported_money_precision',z55:'money_out_of_range',z56:'unsupported_address_country',z1g:'invalid_order_address',
 z58:'currency_mismatch',z59:'unsupported_status_or_refunds',z5b:'unsupported_order_fees',z5c:'missing_order_date',
 z5d:'invalid_order_dates',z5e:'missing_completed_payment_date',z5f:'tax_on_zero_net_line',z5g:'invalid_order_line',
 z5h:'unrepresentable_line_amount',z5i:'unsupported_line_count',z5j:'unreconciled_order_totals',
};
export const isOrderNormalizationReason=reason=>reason==='unclassified'||Object.values(ORDER_NORMALIZATION_REASONS).includes(reason);
function orderNormalizationReason(error){
 try{
  const matches=Object.entries(ORDER_NORMALIZATION_REASONS).filter(([key])=>translate(key)===error?.message);
  if(matches.length===1)return matches[0][1];
 }catch{}
 return 'unclassified';
}

export async function preflightMissingHistoricalOrders({rows,origin,shop,read,query,stop}){
 const checkStop=()=>{if(stop())throw Error(translate('y1t'));};
 const attempt=async work=>{
  checkStop();
  try{return await work();}catch{checkStop();return undefined;}
 };
 const prepared=[];
 for(const row of rows){
  checkStop();
  const tag='scwoo-'+(await fingerprint([origin,'orders',row.id])).slice(0,48);
  // Use the ordinary historical import settings, with experimental terminal handling disabled.
  let payload,reason,discrepancies;
  try{payload=await normalizeHistorical(row,tag,shop.currencyCode,read,false);}
  catch(error){
   checkStop();reason=orderNormalizationReason(error);
   if(reason==='unreconciled_order_totals')discrepancies=error.orderTotalDiscrepancies;
  }
  prepared.push({row,payload,reason,discrepancies,catalog:payload?.lineItems.some(line=>line.sourceProductId||line.sourceVariationId)});
 }
 const catalogRows=prepared.filter(item=>item.catalog).map(({row})=>row);
 const mapping=catalogRows.length?await attempt(async()=>orderProductMappings(origin,catalogRows,await readOrderCatalog(query),read,stop)):undefined;
 const verdicts=[];
 for(const {row,payload,reason,discrepancies,catalog} of prepared){
  checkStop();
  const verdict={id:row.id,source_normalization_preflight:payload?'passed':'review'};
  if(reason)verdict.source_normalization_reason=reason;
  if(discrepancies)verdict.source_total_discrepancies=discrepancies;
  if(row.status==='refunded'||list(row.refunds).length)verdict.refund_preflight='review';
  if(payload){
   verdict.refund_preflight=payload.expectedRefund?'review':'passed';
   verdict.discount_preflight=(payload.expectedDiscount||payload.couponCodes?.length)&&!payload.input.discountCode?'review':'passed';
   const customer=await attempt(()=>orderAuditTarget&&positiveId(payload.sourceCustomerId)?
    historicalPilotCustomer(payload,origin,query,verdict):historicalCustomer(payload,origin,query));
   verdict.customer_link_preflight=customer?customer.id?'passed':'guest':'review';
   if(customer&&orderAuditTarget)delete verdict.customer_link_issue;
   if(orderAuditTarget&&!customer&&positiveId(payload.sourceCustomerId)){
    verdict.customer_link_issue??='lookup_unverified';
    verdict.source_customer_id=payload.sourceCustomerId;
   }
   if(!catalog)verdict.catalog_link_preflight='not_applicable';
   else if(mapping){
    const lines=await attempt(()=>historicalLines({origin,mapping},payload.lineItems,query,verdict));
    verdict.catalog_link_preflight=lines?'passed':'review';
   }
  }
  verdicts.push(verdict);
 }
 return verdicts;
}
const historicalRefundDetails=(r,read,terminal)=>terminal&&list(r.refunds).length?wooPages(read,'orders/'+r.id+'/refunds',{cap:250}):[];
async function normalizeHistorical(r,tag,currency,read,terminal){
 return normalizeOrder(r,tag,currency,{terminal,refundDetails:await historicalRefundDetails(r,read,terminal),completeContact:true});
}
async function restoreOrderDistricts(order,query){
 if(order.billingAddress?.countryCodeV2!=='BD'&&order.shippingAddress?.countryCodeV2!=='BD')return order;
 const {order:district}=await query('query ImportedOrderDistricts($id:ID!){order(id:$id){id updatedAt wooAddressDistricts:metafield(namespace:"$app",key:"woo_order_address_districts"){type jsonValue}}}',{id:order.id});
 if(district?.id!==order.id||district.updatedAt!==order.updatedAt)throw Error(translate('zs'));
 return orderWithDistricts(order,district.wooAddressDistricts);
}
function orderWithDistricts(order,field){
 if(field?.type!=='json'||field.jsonValue?.version!==1)return order;
 const restored={...order};
 for(const role of ['billing','shipping']){
  const key=role+'Address',address=order[key],code=field.jsonValue.addresses?.[role];
  if(address?.countryCodeV2==='BD'&&!address.provinceCode&&!address.province&&typeof code==='string'&&validBangladeshDistrict(code.toUpperCase())){
   restored[key]={...address,provinceCode:code};
  }
 }
 return restored;
}
const ORDER_MONEY='query ImportedOrderMoney($id:ID!){order(id:$id){id updatedAt tags sourceIdentifier processedAt currencyCode presentmentCurrencyCode cancelledAt closed closedAt merchantEditable displayFinancialStatus displayFulfillmentStatus totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} currentTotalPriceSet{shopMoney{amount currencyCode}} currentTotalTaxSet{shopMoney{amount currencyCode}} totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}} transactionsCount{count precision} transactions(first:250){id kind status gateway manualPaymentGateway processedAt parentTransaction{id} amountSet{shopMoney{amount currencyCode}}} refunds{processedAt totalRefundedSet{shopMoney{amount currencyCode}} transactions(first:2){nodes{id} pageInfo{hasNextPage}}} email phone note customAttributes{key value} shipmentHistory:metafield(namespace:"storeclone_history",key:"shipments"){jsonValue} customer{id} billingAddress{firstName lastName company address1 address2 city countryCodeV2 provinceCode province zip phone} shippingAddress{firstName lastName company address1 address2 city countryCodeV2 provinceCode province zip phone} lineItems(first:250){nodes{variant{id}} pageInfo{hasNextPage}}}}';
const AUDIT_ORDER_FIELDS='parentReceiptType:metafield(namespace:"$app",key:"woo_order_parent_only_items"){type} retiredReceiptType:metafield(namespace:"$app",key:"woo_order_retired_items"){type} wooAddressDistricts:metafield(namespace:"$app",key:"woo_order_address_districts"){type jsonValue} ';
async function orderMoneyCheck(query,id,auditReceipts){
 const audit=orderAuditTarget&&auditReceipts;
 const document=audit?ORDER_MONEY.replace('order(id:$id){','order(id:$id){'+AUDIT_ORDER_FIELDS):ORDER_MONEY;
 const {order}=await query(document,{id});
 if(!order||order.id!==id)throw Error(translate('zs'));
 if(audit)return orderWithDistricts(order,order.wooAddressDistricts);
 if(customerWitnessTarget)return restoreOrderDistricts(order,query);
 return order;
}
async function cancelImportedUnpaid(query,id){
 // The development lifecycle guard first verifies an existing imported order.
 const current=await orderMoneyCheck(query,id);
 if(current.cancelledAt||!noCancellationPayments(current)||current.displayFinancialStatus!=='PENDING')throw Error(translate('zt'));
 const {orderCancel:r}=await query('mutation ImportUnpaidCancellation($id:ID!){orderCancel(orderId:$id,reason:OTHER,refundMethod:{originalPaymentMethodsRefund:false},restock:false,notifyCustomer:false,staffNote:"Imported unpaid WooCommerce cancellation; original date in order attributes."){job{id done} orderCancelUserErrors{code field}}}',{id});
 if(r?.orderCancelUserErrors?.length||!r?.job?.id)throw Error(translate('zu'));
 for(let i=0;i<20;i++){
  const a=await orderMoneyCheck(query,id);
  if(a.cancelledAt){if(!noCancellationPayments(a))throw Error(translate('zv'));return a;}
  await sleep(500);
 }
 throw Error(translate('zw'));
}
const noCancellationPayments=order=>!order.transactions.length&&!order.refunds.length&&
 cents(order.totalReceivedSet.shopMoney.amount)===0&&cents(order.totalRefundedSet.shopMoney.amount)===0;
function orderMatchInput(p,sourceId,origin){
 const {input}=p;
 return {tag:input.sourceIdentifier||input.tags[0],sourceId,origin,orderNumber:input.customAttributes?.find(a=>a.key==='WooCommerce order number')?.value,processedAt:input.processedAt,expectedTotal:p.expectedTotal,currency:input.currency,email:p.mail,phone:input.phone||input.shippingAddress?.phone};
}
async function auditOrderDifference(plan,p,actual,tag,query,checks,details,contact,source){
 if(!orderSourceMatch(actual,tag))return translate('zx');
 let difference='';
 // Exports record independent checks. Imports stop at the first difference.
 const check=(key,matched,reason)=>{
  if(checks&&key)checks[key]=matched?'matched':'review';
  if(!matched)difference||=reason||translate('z1g');
  return !checks&&!matched;
 };
 if(check('order_summary_match',orderMatches(p,actual),translate('zr')))return difference;
 if(check('payment_ledger_match',orderTransactionsMatch(p.input,actual,true),translate('z1h')))return difference;
 if((p.expectedRefund||actual.refunds?.length)&&check('refund_record_match',orderRefundsMatch(p.input,actual),translate('z5l')))return difference;
 if(p.input.closedAt&&check('closed_at_match',Date.parse(p.input.closedAt)===Date.parse(actual.closedAt)))return difference;
 let lines=await historicalLines(plan,p.lineItems,query,checks).catch(e=>e?.reviewReason||ORDER_VARIANT_REVIEW),archived;
 if(orderAuditTarget&&checks&&source&&plan.archivedProofs&&(actual.parentReceiptType||actual.retiredReceiptType)){
  if(Array.isArray(lines))lines=ORDER_VARIANT_REVIEW;
  archived=await readArchivedOrderReceipts({...source,actual,tag,origin:plan.origin,mapping:plan.mapping,query},p.lineItems).catch(()=>null);
  if(archived){
   archived.linkedChecks=[];
   archived.identities=new Map(archived.archive);
   for(const [index,link] of archived.linked){
    const line=p.lineItems[index],mapping=plan.mapping?.get(wooProductKey(plan.origin,line.sourceProductId));
    if(line.sourceVariationId&&!mapping?.orderVariants?.has(line.sourceVariationId)){
     const recorded=await readArchivedLinkedVariant(link,line,plan.origin,source.read,query).catch(()=>null);
     if(recorded){
      archived.resolved.set(index,recorded.line);
      archived.identities.set(String(link.sourceOrderItemId),recorded.proof);
      archived.linkedChecks.push(recorded.verify);
     }
    }
   }
   const ordinary=p.lineItems.filter((_,index)=>!archived.resolved.has(index));
   const resolved=await historicalLines(plan,ordinary,query,checks).catch(()=>null);
   let next=0;
   const combined=resolved&&p.lineItems.map((_,index)=>archived.resolved.get(index)??resolved[next++]);
   if(combined&&[...archived.linked].every(([index,link])=>combined[index]?.variantId===link.variant)){
    lines=combined;
    checks.catalog_source_link_match||='matched';
    delete checks.catalog_mapping_issue;
    delete checks.catalog_source_product_id;
    delete checks.catalog_source_variation_id;
   }else archived=null;
  }
 }
 const mapped=Array.isArray(lines);
 if(check('catalog_mapping_match',mapped,lines))return difference;
 if(checks?.catalog_source_link_match==='missing')difference||=ORDER_VARIANT_REVIEW;
 if(check('',auditFieldsMatch(details??orderDetailChecks(p.input,actual))))return difference;
 const comparable=mapped?lines:p.lineItems.map(line=>({...line,properties:historicalLineProperties(line)}));
 let amountsMatch=await orderAmountsMatch(actual,p.input,comparable,query,p.couponCodes,checks,p.lineNetTotals,
  orderAuditTarget&&archived?(line,native)=>archivedOrderLineIdentity(line,native?line.customAttributes:line.properties,native?'key':'name',archived.identities,native):undefined).catch(()=>false);
 if(orderAuditTarget&&archived){
  if(amountsMatch)amountsMatch=await archived.verify().catch(()=>false);
  if(amountsMatch)for(const verify of archived.linkedChecks)if(!await verify().catch(()=>false)){amountsMatch=false;break;}
  if(amountsMatch)plan.archivedProofs.set(source.raw.id,archived.catalog);
  else checks.catalog_source_link_match='review';
 }
 if(mapped&&check('line_items_match',amountsMatch))return difference;
 const guestContactUnverified=!p.sourceCustomerId&&contact&&(contact.buyerEmail||contact.buyerPhone||contact.shippingPhone);
 const guestPilot=customerWitnessTarget&&plan.options?.exactOrderPilot&&p.sourceCustomerId===null&&
  (actual.tags?.includes(detachedGuestTag)||actual.customer===null&&hasGuestPostalContact(p.input));
 // A verified archived guest order has no buyer link even when a separate profile uses its checkout contacts.
 const archivedGuest=orderAuditTarget&&archived&&amountsMatch&&source.raw.customer_id===0&&!contact&&actual.customer===null;
 let customer=archivedGuest?{id:null}:guestContactUnverified?null:await (guestPilot?historicalGuestContact(p,query).then(proof=>proof?{id:null}:null):
  (customerWitnessTarget&&plan.options?.exactOrderPilot&&!contact?historicalPilotCustomerMatch:historicalCustomerMatch)(p,plan.origin,query,actual.customer?.id,contact)).catch(()=>null);
 if(orderAuditTarget&&checks&&p.sourceCustomerId&&!contact&&actual.sourceIdentifier===tag&&actual.tags?.includes(tag)&&customer?.proof!=='matched')
  customer=await savedHistoricalBuyer(p,plan.origin,query,Error(CUSTOMER_REVIEW)).catch(()=>null);
 const linked=Object.hasOwn(actual,'customer')&&(actual.customer?.id??null)===customer?.id;
 check('customer_link_match',linked,translate('z11'));
 if(p.sourceCustomerId){
  const proof=linked?customer.proof:'review';
  if(checks)checks.customer_source_link_match=proof;
  if(proof!=='matched')difference||=translate('z10');
 }
 return difference;
}
function orderTotalsMatch(p,a){
 const {currency}=p.input;
 // WooCommerce supplies one currency for both native currency fields.
 if(a.currencyCode!==currency||a.presentmentCurrencyCode!==currency)return false;
 const {expectedTotal,expectedTax,expectedReceived,expectedRefund}=p;
 const amounts=[['totalPriceSet',expectedTotal],['totalTaxSet',expectedTax],['totalReceivedSet',expectedReceived],
  ['totalRefundedSet',expectedRefund],['netPaymentSet',expectedReceived-expectedRefund]];
 if(!expectedRefund&&!a.cancelledAt)amounts.push(['currentTotalPriceSet',expectedTotal],['currentTotalTaxSet',expectedTax]);
 return amounts.every(([key,n])=>orderMoneyMatches(a[key],n,currency));
}
function orderMatches(p,a){
 try{return orderTotalsMatch(p,a)&&(p.cancellation?['VOIDED','PENDING','EXPIRED'].includes(a.displayFinancialStatus):a.displayFinancialStatus===p.financialStatus)&&new Date(a.processedAt).getTime()===new Date(p.input.processedAt).getTime()&&(p.input.fulfillmentStatus?a.displayFulfillmentStatus===p.input.fulfillmentStatus:p.cancellation||p.expectedRefund>0||a.displayFulfillmentStatus==='UNFULFILLED')&&p.cancellation===!!a.cancelledAt}catch{return false}
}
function orderSummaryFields(p,a){
 const {currency,presentmentCurrency,processedAt,fulfillmentStatus}=p.input;
 const {expectedTotal,expectedTax,expectedReceived,expectedRefund,cancellation}=p;
 const verdict=(value,match)=>value==null||value===''?'missing':match?'matched':'review';
 const amount=(key,n)=>{
  const native=a[key]?.shopMoney;
  if(native?.amount==null||native.currencyCode==null)return 'missing';
  try{return verdict(native.amount,orderMoneyMatches(a[key],n,currency));}catch{return 'review';}
 };
 const cancelled=a.cancelledAt===null?false:typeof a.cancelledAt==='string'&&Number.isFinite(Date.parse(a.cancelledAt))?true:undefined;
 const refunded=amount('totalRefundedSet',expectedRefund);
 // Woo retains original totals after refunds and cancellations, without a Shopify-style current tax total.
 const comparableCurrent=!expectedRefund&&!cancellation&&cancelled===false&&refunded==='matched';
 const fulfillment=fulfillmentStatus||(!cancellation&&!expectedRefund?'UNFULFILLED':'');
 return {
  processed_at_match:verdict(a.processedAt,Date.parse(a.processedAt)===Date.parse(processedAt)),
  currency_match:verdict(a.currencyCode,a.currencyCode===currency),
  presentment_currency_match:verdict(a.presentmentCurrencyCode,a.presentmentCurrencyCode===presentmentCurrency),
  grand_total_match:amount('totalPriceSet',expectedTotal),tax_total_match:amount('totalTaxSet',expectedTax),
  current_total_match:comparableCurrent?amount('currentTotalPriceSet',expectedTotal):'',
  current_tax_total_match:comparableCurrent?amount('currentTotalTaxSet',expectedTax):'',
  total_received_match:amount('totalReceivedSet',expectedReceived),total_refunded_match:refunded,
  net_payment_match:amount('netPaymentSet',expectedReceived-expectedRefund),
  financial_status_match:verdict(a.displayFinancialStatus,cancellation?['VOIDED','PENDING','EXPIRED'].includes(a.displayFinancialStatus):a.displayFinancialStatus===p.financialStatus),
  fulfillment_status_match:fulfillment?verdict(a.displayFulfillmentStatus,a.displayFulfillmentStatus===fulfillment):'',
  cancellation_match:a.cancelledAt===undefined?'missing':cancelled===cancellation?'matched':'review',
 };
}
function customerProof(customer,mail,tag,checks){
 const tags=customerSourceTags(customer.tags);
 if(tag&&tags.some(t=>t!==tag)){
  if(orderAuditTarget&&checks)checks.customer_link_issue='owner_conflict';
  throw Error(translate('zz'));
 }
 return tag&&tags.length?'matched':mail&&customer.defaultEmailAddress?.emailAddress?.trim().toLowerCase()===mail?'missing':'';
}
async function findCustomer(query,mail,tag,phone,knownGuest,checks){
 if(!mail&&!tag&&!phone)return null;
 const {customers}=await query('query HistoryCustomer($q:String!){customers(first:10,query:$q){nodes{id tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber}} pageInfo{hasNextPage}}}',{q:[mail&&'email:'+quote(mail),phone&&'phone:'+quote(phone),tag&&'tag:'+quote(tag)].filter(Boolean).join(' OR ')});
 const [match]=customers.nodes;
 if(customers.pageInfo.hasNextPage||customers.nodes.length>1){
  if(orderAuditTarget&&checks&&Array.isArray(customers.nodes)&&(customers.nodes.length>1||match&&customers.pageInfo.hasNextPage===true))
   checks.customer_link_issue='owner_conflict';
  throw Error(translate('zz'));
 }
 if(!match){
  if(orderAuditTarget&&checks&&Array.isArray(customers.nodes)&&customers.nodes.length===0&&customers.pageInfo.hasNextPage===false)
   checks.customer_link_issue='owner_missing';
  return null;
 }
 const proof=customerProof(match,mail,tag,checks);
 const samePhone=phone&&normalizedPhone(match.defaultPhoneNumber?.phoneNumber)===phone;
 if(orderAuditTarget&&checks&&Array.isArray(match.tags)&&(proof==='missing'||samePhone&&!proof))
  checks.customer_link_issue='source_marker_missing';
 if(proof||samePhone&&match.id===knownGuest)return {id:match.id,proof};
 if(samePhone)throw Error(translate('zq'));
 throw Error(translate('zz'));
}
async function exactCustomer(...args){return (await findCustomer(...args))?.id??null;}
async function verifiedExactCustomer(query,{email,phone,tags}){
 try{
  return await exactCustomer(async(...args)=>{
   const result=await query(...args),{nodes,pageInfo}=result?.customers??{};
   if(!Array.isArray(nodes)||pageInfo?.hasNextPage!==false||
      nodes.some(row=>!/^gid:\/\/shopify\/Customer\/[1-9]\d*$/.test(row?.id??'')||!Array.isArray(row.tags)))throw Error(translate('zz'));
   return result;
  },email,tags?.[0],phone);
 }catch{throw review(translate('zz'));}
}
export async function readCustomerResumeOwner(plan,row,kind,{query=adminQuery,stop=()=>false,customerRow}={}){
 if(!customerWitnessTarget||!row||![1,2,3].includes(kind))throw Error(translate('z4k'));
 if(stop())throw Error(translate('y1t'));
 const p=row.payload;
 if(plan.entity==='customer_merge'){
  if(kind===1){
   // A provisionally deferred merge can now have an owner created by the paired customer pass.
   const input=customerRow?.payload?.input;
   if(!p&&!input)throw Error(translate('z4k'));
   const id=await (p?exactCustomer(query,p.mail,p.sourceTag,p.phone):exactCustomer(query,input.email,input.tags?.[0],input.phone));
   return {proven:true,ownerId:id};
  }
  if(row.issue||!p?.id)throw Error(translate('z4k'));
  const current=await findCustomer(query,p.mail,p.sourceTag,p.phone);
  return {proven:true,ownerId:current?.id??null,inSync:current?.id===p.id&&current.proof==='matched'&&
   (!p.mail||!await customerMergeAction(p,query))};
 }
 if(plan.entity!=='customers'||!p?.input||kind===2&&row.issue)throw Error(translate('z4k'));
 const id=await exactCustomer(query,p.input.email,p.input.tags?.[0],p.input.phone),created=kind!==2;
 return {proven:true,ownerId:id,inSync:!!id&&await customerProfileMatches(p,id,query,created,created||plan.options?.pairedCustomers)};
}
export async function customerAudit(row,hash,tag,query){
 let match='review',source_link_match='',fields,unmapped,districts=emptyDistrictChecks;
 try{
  const p=normalizeCustomer(row,tag),{email,phone}=p.input;
  unmapped=unmappedCustomerAuditFields(row,p);
  districts=reviewDistrictChecks(...p.roles);
  const id=await exactCustomer(query,email,tag,phone);
  if(!id){if(auditFieldsMatch(unmapped))match='missing';districts=emptyDistrictChecks;}
  else {
   const c=await readCustomerProfile(id,query),proof=c?.id===id&&customerProof(c,email,tag);
   if(proof){
    source_link_match=proof;
    // Shopify customer addresses are untyped. Check each source role's address book membership.
    fields={...customerFieldChecks(p,c,...p.roles),...unmapped};
    districts=await customerDistrictAudit(p,c,fields,proof==='matched',unmapped);
    if(proof==='matched'&&auditFieldsMatch(fields))match='matched';
   }
  }
 }catch{}
 return {source_customer_hash:hash,match,source_link_match,...(fields||customerFieldChecks()),...unmapped,...districts};
}
async function historicalCustomerMatch(p,origin,query,knownGuest,contact,checks){
 const tag=p.sourceCustomerId?await customerSourceTag(origin,p.sourceCustomerId):undefined;
 const phone=(!contact?.buyerPhone&&p.input.phone)||(tag&&!contact?.shippingPhone?p.input.shippingAddress?.phone:undefined);
 const customer=await findCustomer(query,contact?.buyerEmail?undefined:p.mail,tag,phone,tag?undefined:knownGuest,checks);
 if(p.sourceCustomerId&&!customer)throw Error(translate('z10'));
 return {id:customer?.id??null,tag,proof:customer?.proof};
}
async function savedHistoricalBuyer(p,origin,query,error){
 if(p.sourceCustomerId){
  const buyerTag=await customerSourceTag(origin,p.sourceCustomerId);
  const saved=await verifiedHistoricalAddressBuyer(p,buyerTag,query).catch(()=>null);
  if(saved)return {id:saved.profile.id,proof:'matched',state:savedBuyerState(saved,buyerTag)};
 }
 throw error;
}
async function historicalPilotCustomerMatch(p,origin,query,knownGuest,contact){
 if(!p.sourceCustomerId)return historicalCustomerMatch(p,origin,query,knownGuest,contact);
 const {id}=await historicalPilotCustomer(p,origin,query);
 return {id,proof:'matched'};
}
const detachedGuestTag='storeclone-guest-detached';
const hasGuestPostalContact=({email,phone,billingAddress,shippingAddress})=>!!((email||phone)&&(billingAddress||shippingAddress));
async function historicalGuestContact(p,query){
 if(!hasGuestPostalContact(p.input))return null;
 const {email,phone}=p.input;
 const matches=row=>email&&row?.defaultEmailAddress?.emailAddress?.trim().toLowerCase()===email||
  phone&&normalizedPhone(row?.defaultPhoneNumber?.phoneNumber)===phone;
 const {customers}=await query('query HistoryCustomer($q:String!){customers(first:10,query:$q){nodes{id tags defaultEmailAddress{emailAddress} defaultPhoneNumber{phoneNumber}} pageInfo{hasNextPage}}}',
  {q:[email&&'email:'+quote(email),phone&&'phone:'+quote(phone)].filter(Boolean).join(' OR ')});
 const {nodes,pageInfo}=customers??{};
 if(!Array.isArray(nodes)||pageInfo?.hasNextPage!==false||nodes.length>1)throw review(CUSTOMER_REVIEW);
 const [holder]=nodes;
 const id=holder?.id??null;
 if(nodes.length&&(!/^gid:\/\/shopify\/Customer\/[1-9]\d*$/.test(id??'')||!matches(holder)))throw review(CUSTOMER_REVIEW);
 const {emailOwner,phoneOwner}=await query('query ExactHistoricalGuestContacts($email:String!,$phone:String!,$hasEmail:Boolean!,$hasPhone:Boolean!){emailOwner:customerByIdentifier(identifier:{emailAddress:$email}) @include(if:$hasEmail){id} phoneOwner:customerByIdentifier(identifier:{phoneNumber:$phone}) @include(if:$hasPhone){id}}',
  {email:email||'',phone:phone||'',hasEmail:!!email,hasPhone:!!phone});
 const consistent=(contact,owner)=>!contact||owner===null||id!==null&&owner?.id===id;
 if(!consistent(email,emailOwner)||!consistent(phone,phoneOwner)||id&&
  !(email&&emailOwner?.id===id||phone&&phoneOwner?.id===id))throw review(CUSTOMER_REVIEW);
 if(!id)return {id};
 const profile=await readCustomerProfile(id,query),state=orderCustomerState(profile);
 if(profile?.id!==id||!state||!matches(profile))throw review(CUSTOMER_REVIEW);
 return {id,state};
}
async function historicalCustomer(p,origin,query,checks){
 const {id,tag,proof}=await historicalCustomerMatch(p,origin,query,undefined,undefined,checks);
 if(tag&&proof!=='matched')throw review(translate('z10'));
 const addresses=[p.input.billingAddress,p.input.shippingAddress].filter(Boolean);
 if(!id||!addresses.length)return {id};
 const profile=await readCustomerProfile(id,query),state=orderCustomerState(profile);
 if(profile?.id!==id||!state||tag&&customerProof(profile,null,tag,checks)!=='matched'){
  if(orderAuditTarget&&checks)checks.customer_link_issue='profile_unverified';
  throw review(CUSTOMER_REVIEW);
 }
 const name=value=>String(value??'').trim().toLowerCase();
 if(addresses.some(address=>{
  const current=tag&&!address.firstName?orderAddressName(profile):profile;
  return ['firstName','lastName'].some(k=>current[k]&&name(current[k])!==name(address[k]));
 })&&!(tag&&p.mail&&p.input.phone&&name(profile.defaultEmailAddress?.emailAddress)===p.mail&&
  normalizedPhone(profile.defaultPhoneNumber?.phoneNumber)===p.input.phone)){
  if(orderAuditTarget&&checks)checks.customer_link_issue='profile_unverified';
  throw review(CUSTOMER_REVIEW);
 }
 return {id,state};
}
function historicalPilotCustomer(p,origin,query,checks){
 return historicalCustomer(p,origin,query,checks).catch(error=>savedHistoricalBuyer(p,origin,query,error));
}
function orderCustomerState(profile){
 if(profile?.addressesV2?.pageInfo?.hasNextPage!==false)return null;
 return JSON.stringify([profile.id,customerSourceTags(profile.tags).sort(),profile.firstName,profile.lastName,profile.defaultAddress?.id,profile.defaultEmailAddress,profile.defaultPhoneNumber,
  profile.addressesV2.nodes.map(a=>[a.id,addressKey(a)]).sort()]);
}
function savedBuyerState(buyer,tag){
 return buyer&&{profile:orderCustomerState(buyer.profile),roles:buyer.roles,tag};
}
async function verifySavedBuyerState(p,query,expected){
 const {tag}=expected;
 if(!sameJson(savedBuyerState(await verifiedHistoricalAddressBuyer(p,tag,query),tag),expected))throw Error(CUSTOMER_REVIEW);
}
async function attachHistoricalCustomer(id,customer,{email,phone},query){
 const link=checked(await query('mutation LinkImportedOrderCustomer($id:ID!,$customer:ID!){orderCustomerSet(orderId:$id,customerId:$customer){order{id customer{id} email phone} userErrors{field}}}',{id,customer}),'orderCustomerSet','order');
 if(link.id!==id||link.customer?.id!==customer)throw Error(translate('z11'));
 if(email&&email!==link.email||phone&&phone!==link.phone){
  const updated=checked(await query('mutation RestoreImportedOrderContact($input:OrderInput!){orderUpdate(input:$input){order{id} userErrors{field}}}',{input:{id,email,phone}}),'orderUpdate','order');
  if(updated.id!==id)throw Error(translate('z11'));
 }
}
export async function orderProductMappings(origin,orders,catalog,read,stop){
 const mappings=new Map(catalog.productMappings),key=id=>wooProductKey(origin,id);
 const products=new Set(),requested=new Map();
 for(const order of orders)for(const {product_id,variation_id} of list(order.line_items)){
  if(!positiveId(product_id))continue;
  if(!variation_id||!mappings.has(key(product_id)))products.add(product_id);
  if(!positiveId(variation_id))continue;
  if(!requested.has(product_id))requested.set(product_id,new Set());
  requested.get(product_id).add(variation_id);
 }
 const ids=[...products];
 for(const group of batches(ids,100)){
  if(stop())throw Error(translate('y1t'));
  try{
   const rows=await wooPages(read,'products',{cap:100,params:{include:group.join(','),_fields:'id,name,slug,sku,type,virtual,global_unique_id'},stop});
   for(const p of rows){
    if(!group.includes(p.id))continue;
    const identity=key(p.id),mapped=mappings.get(identity);
    const id=catalog.products.get(p.slug),legacyTitle=normalizedProductTitle(p.name);
    const orderParent=p.type==='simple'&&typeof p.virtual==='boolean'?{sku:text(p.sku),virtual:p.virtual,barcode:text(p.global_unique_id)}:null;
    if(mapped||!mappings.has(identity)&&id&&legacyTitle)
     mappings.set(identity,{...(mapped||{id,handle:p.slug,legacyTitle}),orderParent});
   }
  }catch{if(stop())throw Error(translate('y1t'));}
 }
 for(const [productId,ids] of requested){
  const identity=key(productId),mapped=mappings.get(identity);
  if(!mapped?.id)continue;
  try{
   // An order only names one variation. Its siblings can make that link ambiguous.
   const rows=await wooPages(read,'products/'+productId+'/variations',{cap:251,params:{_fields:'id,sku,attributes,virtual,global_unique_id'},stop});
   if(rows.length>250)continue;
   const variants=new Map();
   let optionNames;
   for(const row of rows){
    const options=new Map(list(row.attributes).map(a=>[text(a?.name),text(a?.option)]));
    const names=[...options.keys()].sort(),shape=JSON.stringify(names);
    if(!options.size||options.size>3||options.size!==row.attributes.length||
       names.some(name=>!name||!options.get(name))||optionNames&&optionNames!==shape)throw review(ORDER_VARIANT_REVIEW);
    optionNames=shape;
    const tuple=JSON.stringify(names.map(name=>options.get(name)));
    const sku=text(row.sku);
    const unique=!variants.has(tuple)&&ids.has(row.id)&&sku&&typeof row.virtual==='boolean';
    variants.set(tuple,unique?[row.id,{sku,options:[...options],virtual:row.virtual,barcode:text(row.global_unique_id)}]:null);
   }
   mappings.set(identity,{...mapped,orderVariants:new Map([...variants.values()].filter(Boolean))});
  }catch{if(stop())throw Error(translate('y1t'));}
 }
 return mappings;
}
export async function historicalLines(plan,lines,query,checks){
 const cache=new Map(),unlinked=new Map(),legacyBarcodes=[],out=[];
 const hold=(issue,line,message)=>{
  if(checks)Object.assign(checks,{catalog_mapping_issue:issue,catalog_source_product_id:line?.sourceProductId,
   catalog_source_variation_id:line?.sourceVariationId});
  throw review(message??ORDER_VARIANT_REVIEW);
 };
 for(const line of lines){
  const {sourceProductId,sourceVariationId,originalSubtotal,...input}=line;
  const identity=wooProductKey(plan.origin,sourceProductId),map=plan.mapping?.get(identity);
  if(sourceVariationId&&!sourceProductId)hold('source_product_unverified',line);
  if(sourceProductId){
   const source=sourceVariationId?map?.orderVariants?.get(sourceVariationId):map?.orderParent;
   const sku=input.sku||'';
   if(!map?.id)hold(map===null?'duplicate_product_marker':'product_mapping_unavailable',line);
   if(!source)hold(sourceVariationId?'source_variant_unverified':'source_product_unverified',line);
   if(source.sku!==sku||!sku&&map.legacyTitle)hold('source_sku_conflict',line);
   if(!cache.has(map.id)){
    try{
     const {product}=await query('query HistoryVariants($id:ID!){product(id:$id){id handle title hasOnlyDefaultVariant metafield(namespace:"$app",key:"storeclone_source_identity"){value} variants(first:250){nodes{id sku selectedOptions{name value} inventoryItem{requiresShipping}} pageInfo{hasNextPage}}}}',{id:map.id});
     cache.set(map.id,product);
    }catch{hold('shopify_product_unavailable',line);}
   }
   const product=cache.get(map.id),marker=product?.metafield?.value;
   if(product?.id!==map.id)hold('shopify_product_unavailable',line);
   if((!map.legacyTitle||marker!=null)&&marker!==identity||
      map.legacyTitle&&(product.handle!==map.handle||normalizedProductTitle(product.title)!==map.legacyTitle))hold('shopify_product_provenance',line);
   if(product.variants?.pageInfo?.hasNextPage!==false||!Array.isArray(product.variants.nodes)||!sourceVariationId&&product.hasOnlyDefaultVariant!==true)hold('shopify_variant_unverified',line);
   const matches=product.variants.nodes.filter(v=>(v.sku||'')===sku);
   if(matches.length!==1)hold(matches.length?'shopify_variant_sku_conflict':'shopify_variant_missing',line);
   if(typeof matches[0].inventoryItem?.requiresShipping!=='boolean')hold('shopify_variant_unverified',line);
   const options=list(matches[0].selectedOptions);
   if(sourceVariationId&&(options.length!==source.options.length||
      !source.options.every(([name,value])=>options.some(o=>o.name===name&&o.value===value))))hold('variant_options_conflict',line);
   input.requiresShipping=matches[0].inventoryItem.requiresShipping;
   if(input.requiresShipping===source.virtual)hold('shipping_requirement_conflict',line,translate('q21'));
   input.variantId=matches[0].id;
   if(!marker){
    unlinked.set(input.variantId,matches[0]);
    if(source.barcode)legacyBarcodes.push([input.variantId,source.barcode,line]);
   }
  }
  input.properties=historicalLineProperties({sourceProductId,sourceVariationId,originalSubtotal});
  out.push(input);
 }
 if(unlinked.size)await verifyUniqueVariantSkus([...unlinked.values()],query).catch(()=>hold('legacy_sku_unverified',null,translate('z62')));
 if(legacyBarcodes.length){
  const values=await readVariantBarcodes([...new Set(legacyBarcodes.map(([id])=>id))],query).catch(()=>hold('legacy_barcode_unverified',null));
  for(const [id,barcode,line] of legacyBarcodes)if(values.get(id).length&&!values.get(id).includes(barcode))hold('legacy_barcode_conflict',line);
 }
 if(checks&&lines.some(line=>line.sourceProductId))checks.catalog_source_link_match=unlinked.size?'missing':'matched';
 return out;
}
// A shop-scoped compare-and-set lock persists only a hashed record token, no PII.
// Any uncertain mutation leaves the lock in place; a merchant must reconcile before continuing.
const LOCK='history_pending_v1';
export async function readHistoryLock(query=adminQuery){
 const a=await readAppField(query,LOCK,'z12');
 const m=a.metafield;let pending=null,recent=[],cursor=null,orderAt=0;
 if(m){const v=JSON.parse(m.value);if(v.pending!==null&&(!/^[a-f0-9]{64}$/.test(v.pending?.token||'')||!Object.hasOwn(access,v.pending?.entity)))throw Error(translate('z13'));pending=v.pending;recent=v.recent||[];cursor=v.cursor||null;orderAt=v.orderAt??0;if(!Number.isSafeInteger(orderAt)||orderAt<0)throw Error(translate('z13'));if(cursor&&(!/^[a-f0-9]{64}$/.test(cursor.key)||!/^[a-f0-9]{64}$/.test(cursor.fingerprint)||typeof cursor.outcomes!=='string'||!/^[csr]{0,100}$/.test(cursor.outcomes)))throw Error(translate('z14'));if(!Array.isArray(recent)||recent.length>500||recent.some(t=>! /^[a-f0-9]{64}$/.test(t)))throw Error(translate('z4u'));}
 return {ownerId:a.id,compareDigest:m?.compareDigest??null,pending,recent,cursor,orderAt};
}
async function writeLock(query,lock,pending,recent=lock.recent,cursor=lock.cursor,orderAt=lock.orderAt){
 const value=JSON.stringify({pending,recent,cursor,...(orderAt?{orderAt}:{})});
 const compareDigest=await writeAppField(query,LOCK,lock.ownerId,lock.compareDigest,value,'z16');
 if(!compareDigest)throw Error(translate('z16'));
 return {...lock,compareDigest,pending,recent,cursor,orderAt};
}
export {writeLock as writeHistoryLock};
export async function clearHistoryLock(query=adminQuery,confirmed=false){
 if(!confirmed)throw Error(translate('z17'));
 const lock=await readHistoryLock(query);if(lock.pending){if(Date.now()-(lock.pending.started||0)<15*60*1000)throw Error(translate('z18'));await writeLock(query,lock,null);}
}
async function verifyMappingTargets(ids,scopeKeys,query){
 if(await checkMappingTargets(ids,query,(record,i)=>record?.metafield?.value!==scopeKeys[i]))throw review(translate('z4e'));
}
function menuItemsMatch(expected,actual){
 return expected.length===actual.length&&expected.every(({title,type,resourceId,items},i)=>{
  const item=actual[i];
  return item.title===title&&item.type===type&&item.resourceId===resourceId&&item.tags.length===0&&menuItemsMatch(items,item.items);
 });
}
async function verifyMenu(id,input,query){
 const {menu}=await query('query WooCategoryMenuDetail($id:ID!){menu(id:$id){id handle title items{...MenuFields items{...MenuFields items{...MenuFields items{id}}}}}} fragment MenuFields on MenuItem{title type resourceId tags}',{id});
 if(menu?.id!==id||menu.handle!==input.handle||menu.title!==input.title||!menuItemsMatch(input.items,menu.items))throw review(translate('z1a'));
}
async function exactCategoryAction(plan,p,query){
 const key=sourceIdentity(plan.origin,p.row.sourceId);
 const catalog=await linkedCollectionCatalog(query,plan.shop,true);
 if(catalog.collectionMappings.has(key)||catalog.collections.has(p.input.handle)||
   wooDuplicateMatch(catalog.wooDuplicates,'collection',p.input)||
   p.ids.some((id,index)=>catalog.productMappings.get(p.scopeKeys[index])?.id!==id))throw review(translate('z4e'));
 await verifyCollectionTargets(p.ids,p.scopeKeys,query);
 await verifyCategoryWriteAccess(query,plan.shop);
 return async()=>{
  const {collectionCreate}=await query(CREATE_COLLECTION,{collection:{...p.input,
   metafields:[sourceMetafield(key)],sources:collectionSources(p.ids,'Imported products',true)}});
  const {id,handle}=collectionCreate?.collection??{};
  if(collectionCreate?.userErrors?.length!==0||!/^gid:\/\/shopify\/Collection\/[1-9]\d*$/.test(id??'')||
    handle!==p.input.handle)throw review(translate('y2c'));
  await verifyUnpublishedCategory(id,p,plan.origin,query,plan.shop);
  return {id,handle};
 };
}
// Preview only current run's own still-draft products; never delete records.
async function action(plan,row,query,fetcher,preview){
 const {entity}=plan,p=row.payload;
 if(productLinkOnly){
  if(entity!=='product_links')throw Error(translate('z2'));
  return productLinkAction(p,query,preview);
 }
 if(customerWitnessTarget&&entity==='collection_merge'&&plan.options?.createMissingUnpublished===true){
  return exactCategoryAction(plan,p,query);
 }
 if(standaloneAdditional&&entity==='collection_merge')return collectionMembershipAction(p.row,plan.origin,p.ids,query,p.missing,
  customerWitnessTarget&&plan.options.linkedCollectionMembers===true?()=>verifyLinkedCollectionMembers(p,plan.origin,query,plan.shop,true):()=>verifyMappingTargets(p.ids,p.scopeKeys,query));
 if(productLinkScope&&entity==='product_links')return productLinkAction(p,query,preview);
 if(entity==='product_updates')return mappedProductAction(p,query);
 if(entity==='customer_merge'){
  const id=await exactCustomer(query,p.mail,p.sourceTag,p.phone).catch(e=>{throw review(e.message)});
  if(id!==p.id)throw review(translate('zz'));
  if(customerWitnessTarget)observeCustomerOwner(plan,id??'deferred');
  return id&&p.mail?customerMergeAction(p,query):null;
 }
 if(entity==='category_menu'){
  const {input,scopeKeys}=p;
  for(const chunk of batches(scopeKeys,50)){
   const filter='published_status:published ('+chunk.map(([id])=>'id:'+id.split('/').at(-1)).join(' OR ')+')';
   const {collections}=await query('query WooMenuPublishedCollections($first:Int!,$filter:String!){collections(first:$first,query:$filter){nodes{id metafield(namespace:"$app",key:"storeclone_source_identity"){value}} pageInfo{hasNextPage}}}',{first:chunk.length,filter});
   if(collections.nodes.length!==chunk.length||collections.pageInfo.hasNextPage!==false)throw review(translate('z1j'));
   const identities=new Map(collections.nodes.map(node=>[node.id,node.metafield?.value]));
   if(chunk.some(([id,marker])=>identities.get(id)!==marker))throw review(translate('z4e'));
  }
  const {menus}=await query('query WooCategoryMenuList{menus(first:250){nodes{id handle} pageInfo{hasNextPage}}}');
  if(menus.pageInfo.hasNextPage!==false)throw review(translate('z19'));
  const matches=menus.nodes.filter(m=>m.handle===input.handle);
  if(matches.length>1)throw review(translate('z1a'));
  if(matches.length){
   await verifyMenu(matches[0].id,input,query);
   return null;
  }
  return async()=>{
   const r=checked(await query('mutation WooCategoryMenuCreate($title:String!,$handle:String!,$items:[MenuItemCreateInput!]!){menuCreate(title:$title,handle:$handle,items:$items){menu{id handle} userErrors{field}}}',input),'menuCreate','menu');
   await verifyMenu(r.id,input,query);
   return r;
  };
 }
 if(entity==='media'){
  const [{filename,nodes}]=await wordPressMediaFiles(query,[p]);
  if(nodes.length===1){
   const [file]=nodes,original=file.imageOriginalSource;
   if(readyMedia(file,p,filename)&&(p.contentType==='VIDEO'||(standaloneAdditional&&preview
    ? await originalImageMatches(p.imageHash,original,fetcher)
    : await unchangedImage(p.originalSource,p.imageHash,original,fetcher))))return null;
   throw review(translate('z1b'));
  }
  if(nodes.length)throw Error(translate('z1c'));
  return stagedUrl=>createReadyMedia(p,query,stagedUrl,fetcher);
 }
 if(entity==='customers'){
  const owners=customerWitnessTarget&&plan.pairedCustomerOwners;
  if(owners&&owners.get(row.position)==='review')throw review(translate('z73'));
  const districtReview=p.districts&&translate('bd2');
  const exact=customerWitnessTarget&&plan.options?.exactCustomerIds!==undefined;
  const id=await (customerWitnessTarget&&exact?verifiedExactCustomer(query,p.input):exactCustomer(query,p.input.email,p.input.tags?.[0],p.input.phone));
  if(owners&&owners.get(row.position)!==id)throw mutationHeld('z4k');
  if(customerWitnessTarget&&exact&&row.customerOwner&&row.customerOwner!==id)throw review(translate('zz'));
  if(id){
   if(await customerProfileMatches(p,id,query,false,customerWitnessTarget&&exact?true:plan.options?.pairedCustomers).catch(()=>false)){
    if(districtReview)throw review(districtReview);
    if(customerWitnessTarget&&exact&&preview)row.customerOwner=id;
    if(customerWitnessTarget)observeCustomerOwner(plan,id);
    return null;
   }
   throw review(translate('z73'));
  }
  if(p.addresses.some(unsupportedCustomerAddress))throw review(translate('z73'));
  if(customerWitnessTarget&&exact)return async()=>{
   const input={...p.input,addresses:p.addresses,...(p.districts?{metafields:[districtInput(p.districts)]}:{})};
   const data=await query('mutation HistoryCustomerCreate($input:CustomerInput!){customerCreate(input:$input){customer{id} userErrors{field}}}',{input},{retryThrottles:false});
   const result=data?.customerCreate;
   if(!result||Object.keys(data).length!==1||Object.keys(result).length!==2||!Array.isArray(result.userErrors))throw Error(translate('z73'));
   const {customer,userErrors}=result;
   if(input.phone&&customer===null&&userErrors.length&&[...userErrors].every(error=>
    Array.isArray(error?.field)&&Object.keys(error).length===1&&error.field.length===1&&error.field[0]==='phone')){
    // A validation error never clears a claim if a Shopify owner has appeared.
    if(await verifiedExactCustomer(query,p.input)!==null)throw Error(translate('z73'));
    return {reviewReason:'Shopify rejected the WooCommerce customer phone.'};
   }
   const created=checked(data,'customerCreate','customer');
   if(!/^gid:\/\/shopify\/Customer\/[1-9]\d*$/.test(created.id)||Object.keys(created).length!==1||
      !await customerProfileMatches(p,created.id,query,true))throw Error(translate('z73'));
   return districtReview?{...created,reviewReason:districtReview}:created;
  };
  return async()=>{
   const input={...p.input,addresses:p.addresses,...(p.districts?{metafields:[districtInput(p.districts)]}:{})};
   const created=checked(await query('mutation HistoryCustomerCreate($input:CustomerInput!){customerCreate(input:$input){customer{id} userErrors{field}}}',{input}),'customerCreate','customer');
   if(!await customerProfileMatches(p,created.id,query,true))throw Error(translate('z73'));
   return districtReview?{...created,reviewReason:districtReview}:created;
  };
 }
 if(entity==='orders'){
  const hints=orderMatchInput(p,row.sourceId,plan.origin),tag=hints.tag,match=await reconcileHistoricalOrder(query,hints,plan.markerOwner);
  if(match.status==='matched'){
   const actual=await orderMoneyCheck(query,match.id),difference=await auditOrderDifference(plan,p,actual,tag,query);
   if(!difference)return null;
   if(developmentRepairs&&difference===translate('zr')&&(plan.options?.recordManualPayments||plan.options?.recordLifecycle)){const action=await lifecycleAction(p,actual,query,orderMatches,cancelImportedUnpaid,{manual:plan.options.recordManualPayments,terminal:!!plan.options.recordLifecycle});if(action)return action}
   throw review(difference);
  }
  if(match.status==='review')throw review(translate('z1f'));
  // Shopify cannot recreate the original cancellation date and may add an empty refund.
  if(p.cancellation)throw review(translate('z59'));
  // orderCreate dates the Refund at import time even with backdated transactions.
  if(p.expectedRefund)throw review(translate('z5l'));
  if((p.expectedDiscount||p.couponCodes?.length)&&!p.input.discountCode)throw review(translate('z1e'));
  const guest=customerWitnessTarget&&plan.options?.exactOrderPilot&&p.sourceCustomerId===null?await historicalGuestContact(p,query):null;
  const {id:customer,state:customerState}=customerWitnessTarget&&guest?{id:null}:
   await (customerWitnessTarget&&plan.options?.exactOrderPilot?historicalPilotCustomer:historicalCustomer)(p,plan.origin,query);
  const savedRoles=customerWitnessTarget&&typeof customerState==='object';
  // Shopify can drop a lone billing address without a city, and cannot update it later.
  if(savedRoles&&!p.input.shippingAddress&&!p.input.billingAddress?.city)throw review(translate('z1g'));
  if(customerWitnessTarget&&plan.options?.exactOrderPilot){
   const proof=await fingerprint([customer,customerState??guest?.state??null]);
   if(preview){
    row.orderCustomerProof=proof;
    row.orderGuestContact=!customer&&!guest?.id&&!!(p.input.email||p.input.phone||p.input.billingAddress?.phone||p.input.shippingAddress?.phone);
   }else if(row.orderCustomerProof!==proof)throw review(CUSTOMER_REVIEW);
  }
  const lines=await historicalLines(plan,p.lineItems,query);
  if(standaloneAdditional&&(preview||row.orderVariantIds)){
   const ids=lines.map(line=>line.variantId??null);
   if(preview)row.orderVariantIds=ids;
   else if(!sameJson(row.orderVariantIds,ids))throw review(translate('y2h'));
  }
  const order={...p.input,lineItems:p.input.discountCode?lines.map((line,i)=>({...line,priceSet:{shopMoney:{amount:(Number(p.lineItems[i].originalSubtotal)/line.quantity).toFixed(2),currencyCode:p.input.currency}}})):lines};
  if(customer&&!customerState)order.customer={toAssociate:{id:customer}};
  // Attaching an address-bearing order during creation can change the customer's default address.
  const submitted=customerState||customerWitnessTarget&&guest?.id?{...order,email:undefined,phone:undefined}:order;
  if(customerWitnessTarget&&guest?.id)submitted.tags=[...submitted.tags,detachedGuestTag];
  return async()=>{
   const result=checked(await query('mutation HistoryOrderCreate($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id sourceIdentifier customer{id}} userErrors{field}}}',{order:customerWitnessTarget?projectOrderDistricts(submitted):submitted,options:{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false}}),'orderCreate','order');
   if(customerState){
    if(result.customer!==null||result.sourceIdentifier!==tag)throw Error(translate('z11'));
    if(savedRoles){
     const detached=await orderMoneyCheck(query,result.id);
     if(detached.customer!==null||!auditFieldsMatch(orderDetailChecks(submitted,detached)))throw Error(translate('z1g'));
     await verifySavedBuyerState(p,query,customerState);
    }
    await attachHistoricalCustomer(result.id,customer,order,query);
    if(savedRoles){
     await verifySavedBuyerState(p,query,customerState);
    }else if(orderCustomerState(await readCustomerProfile(customer,query))!==customerState)throw Error(CUSTOMER_REVIEW);
   }
   if(customerWitnessTarget&&guest?.id){
    if(result.customer!==null||result.sourceIdentifier!==tag)throw Error(translate('z11'));
    const {email,phone}=order;
    const updated=checked(await query('mutation RestoreImportedOrderContact($input:OrderInput!){orderUpdate(input:$input){order{id} userErrors{field}}}',
     {input:{id:result.id,email,phone}}),'orderUpdate','order');
    if(updated.id!==result.id||orderCustomerState(await readCustomerProfile(guest.id,query))!==guest.state)throw Error(CUSTOMER_REVIEW);
   }
   const actual=await orderMoneyCheck(query,result.id);
   if(customerWitnessTarget&&guest?.id&&(actual.customer!==null||!actual.tags?.includes(detachedGuestTag)))throw Error(translate('z11'));
   if(customerWitnessTarget&&plan.options?.exactOrderPilot&&
      (actual.sourceIdentifier!==tag||!actual.tags?.includes(tag)||!orderSourceMatch(actual,tag)))throw Error(translate('zx'));
   if(!orderMatches(p,actual)||order.closedAt&&Date.parse(order.closedAt)!==Date.parse(actual.closedAt))throw Error(translate('z1g'));
   if(!orderTransactionsMatch(order,actual))throw Error(translate('z1h'));
   if(!auditFieldsMatch(orderDetailChecks(order,actual)))throw Error(translate('z1g'));
   const linked=actual.customer?.id??null;
   // Shopify can generate a profile for a guest order's contact details.
   const expectedCustomer=!customer&&linked?(await historicalCustomerMatch(p,plan.origin,query,linked)).id:customer;
   if(linked!==expectedCustomer)throw Error(translate('z1g'));
   if(!await orderAmountsMatch(actual,p.input,lines,query,p.couponCodes,undefined,p.lineNetTotals))throw Error(translate('z1g'));
   return result;
  };
 }
 if(entity==='coupons'){
  const items=p.input.customerGets.items;
  await verifyMappingTargets(items.products?.productsToAdd||items.collections?.add||[],p.scopeKeys,query);
  return customerWitnessTarget&&plan.options?.exactCouponIds?exactCouponAction(p,query):couponAction(p,query,plan.options?.updateCoupons===true);
 }
 if(entity==='pages'||entity==='posts'){
  if(p.inlineFiles?.length){
   const files=await mediaFiles(query,p.inlineFiles.map(([, ,url])=>imageFilename(url)));
   for(const proof of p.inlineFiles){
    const nodes=files.get(imageFilename(proof[2]));
    if(nodes?.length!==1||!sameJson(imageSnapshot(nodes[0]),proof.slice(0,5))||
      !await unchangedImage(proof[5],proof[6],nodes[0].imageOriginalSource,fetcher))throw review(translate('z1b'));
   }
  }
  const post=entity==='posts',field=post?'article':'page',type=post?'Article':'Page';
  const match=await contentMatch(await readContentIndex(query,entity,p.input.blogId),p.input,query,row.token);
  if(match==='existing')return null;
  if(match==='review')throw Error(translate('z1i'));
  return async()=>{
   const marker=JSON.stringify(row.token);
   const input={...p.input,metafields:[sourceMetafield(marker)]};
   const r=checked(await query('mutation HistoryContentCreate($input:'+type+'CreateInput!){'+field+'Create('+field+':$input){'+field+'{id isPublished} userErrors{field}}}',{input}),field+'Create',field);
   if(r.isPublished!==false)throw Error(translate('z1j'));
   if(!await contentFieldsMatch(r.id,input,query,true,marker))throw Error(translate('z1i'));
   return r;
  };
 }
 if(entity==='redirects'){
  const {products}=await query('query HistoryRedirectProduct($q:String!){products(first:1,query:$q){nodes{id handle status metafield(namespace:"$app",key:"storeclone_source_identity"){value}} pageInfo{hasNextPage}}}',{q:'id:'+p.id.split('/').at(-1)+' published_status:published'});
  const [product]=products.nodes;
  if(products.pageInfo.hasNextPage!==false||product?.id!==p.id||product.status!=='ACTIVE')throw review(translate('z4a'));
  if('/products/'+product.handle!==p.input.target||product.metafield?.value!==wooProductKey(plan.origin,p.sourceId))throw review(translate('z4e'));
  const {urlRedirects}=await query('query HistoryRedirect($q:String!){urlRedirects(first:10,query:$q){nodes{id path target} pageInfo{hasNextPage}}}',{q:'path:'+quote(p.input.path)});
  const matches=urlRedirects.nodes.filter(x=>x.path===p.input.path);
  const [match]=matches;
  if(urlRedirects.pageInfo.hasNextPage!==false||matches.length>1||match&&match.target!==p.input.target)throw review(translate('z1l'));
  if(match)return null;
  return async()=>{const r=checked(await query('mutation HistoryRedirectCreate($input:UrlRedirectInput!){urlRedirectCreate(urlRedirect:$input){urlRedirect{id path target} userErrors{field}}}',{input:p.input}),'urlRedirectCreate','urlRedirect');if(r.path!==p.input.path||r.target!==p.input.target)throw Error(translate('z1m'));return r;};
 }
 throw Error(translate('z1n'));
}
export async function verifyAdditionalSource(plan,sourceConnection,fetcher,windowProof,stop){
 if(sourceConnection?.url!==plan.origin||sourceConnection?.apiUrl!==plan.apiUrl)throw Error(translate('z4k'));
 if(plan.entity==='category_menu'){
  const rows=await wooMenuCategories(wooRead(sourceConnection,fetcher),stop);
  if(await fingerprint(rows)!==plan.sourceFingerprint)throw Error(translate('z4k'));
  return;
 }
 const exactIds=customerWitnessTarget&&exactSourceSelection(plan.entity,plan.page,plan.demo,plan.options,windowProof);
 if(customerWitnessTarget&&exactIds)fetcher=freshFullWooFetch(fetcher);
 const window=cutoverWindow(plan.options.modifiedAfter,plan.options.modifiedBefore);
 if(customerWitnessTarget&&exactIds)window.include=exactIds.join(',');
 if(productLinkScope&&plan.entity==='product_links'&&plan.options.productIds)window.include=plan.options.productIds.join(',');
 if(window.modified_after&&!windowProof)windowProof=await sourceWindow(sourceConnection,plan.entity,fetcher,window,stop);
 if(windowProof?.fingerprint!==plan.windowFingerprint)throw Error(translate('z4k'));
 const current=await sourcePage(sourceConnection,plan.entity,plan.page,fetcher,window,100,windowProof);
 if(pageCheck(current,plan.page).total!==plan.total||(customerWitnessTarget&&exactIds?await exactSourceFingerprint(plan.entity,current,plan.total,exactIds):await sourcePageFingerprint(plan.entity,current.body))!==plan.sourceFingerprint)throw Error(translate('z4k'));
 if(customerWitnessTarget&&exactIds&&plan.entity==='customers')await verifyExactCustomerRecords(plan,current.body);
 if(customerWitnessTarget&&exactIds&&plan.entity==='coupons'&&plan.records.some(row=>!row.issue&&!row.skip&&couponExpired(row.payload)))throw Error(translate('z5s'));
 const read=readDependencies(sourceConnection,fetcher);
 for(const [args,digest] of plan.sourceChecks||[]){
  if(stop())throw Error(translate('y1t'));
  if(await fingerprint(await read(...args))!==digest)throw Error(translate('z4k'));
 }
}
export async function executeAdditional(plan,{query=adminQuery,fetcher=fetch,sourceConnection,confirmed=false,stop=()=>false,progress=()=>{},resumeKey,windowProof,orderGuard}={}){
 if(!confirmed||exportOnly(plan.entity))throw Error(translate('z1o'));
 if(plan.apiUrl!==sourceConnection?.apiUrl)throw Error(translate('z4k'));
 if(customerWitnessTarget)checkCollectionTerm(plan.entity,plan.options);
 const exactCustomers=customerWitnessTarget&&plan.options?.exactCustomerIds!==undefined;
 const exactCoupons=customerWitnessTarget&&plan.options?.exactCouponIds!==undefined;
 const exactRecords=customerWitnessTarget&&(exactCustomers||exactCoupons);
 if(customerWitnessTarget&&exactRecords&&(resumeKey||plan.settledCustomerWitness||plan.pairedCustomerOwners))throw Error(translate('z4k'));
 if(customerWitnessTarget&&exactCoupons)plan=bindCouponPreview(plan);
 const [shop,inventoryWrite]=await verifyAccess(
  customerWitnessTarget&&plan.options?.createMissingUnpublished===true?withCategoryPublicationAccess(query):query,plan.entity,true);
 if(shop.myshopifyDomain!==plan.shop.myshopifyDomain||shop.currencyCode!==plan.shop.currencyCode)throw Error(translate('z6h'));
 if(plan.entity==='product_updates'&&!inventoryWrite&&plan.records.some(row=>!row.issue&&!row.skip&&writesMappedInventory(row.payload)))throw missingScope('write_inventory');
 const guard=plan.entity==='orders'?orderGuard??createShopifyOrderMarkerGuard({query,shop,stop}):undefined;
 const witness=customerWitnessTarget&&plan.settledCustomerWitness?await createCustomerWitness(plan,resumeKey):null;
 const destinationPlan=guard?{...plan,markerOwner:guard.lookup}:customerWitnessTarget&&witness?witness.plan:plan;
 let linkedCollectionWrite;
 if(standaloneAdditional&&plan.entity==='collection_merge'&&plan.records.some(r=>r.payload)){
  if(sourceConnection?.url!==plan.origin)throw Error(translate('z4k'));
  const linkedMode=customerWitnessTarget&&plan.options.linkedCollectionMembers===true;
  const createCategory=customerWitnessTarget&&plan.options.createMissingUnpublished===true;
  if(linkedMode&&(plan.page!==1||plan.demo||plan.options.modifiedAfter||plan.options.modifiedBefore||windowProof||resumeKey))throw Error(translate('z4k'));
  const current=await previewCollectionMembers(plan.origin,shop,plan.options,wooRead(sourceConnection,linkedMode?freshFullWooFetch(fetcher):fetcher),query,stop);
  const [record]=plan.records,[actual]=current.records;
  const latest=actual.payload,expected=record.payload;
  if(current.sourceFingerprint!==plan.sourceFingerprint||!latest||!expected||latest.row.handle!==expected.row.handle||
     !sameJson(latest.ids,expected.ids))throw Error(translate('z4k'));
  if(createCategory){
   if(plan.records.length!==1||record.categoryId!==actual.categoryId||record.token!==actual.token||record.position!==actual.position||
     latest.row.sourceId!==expected.row.sourceId||!sameJson(latest.input,expected.input)||!sameJson(latest.scopeKeys,expected.scopeKeys)||
     expected.row.existingId&&latest.row.existingId!==expected.row.existingId||
     !actual.skip&&(record.skip||record.issue||!sameJson(latest,expected)))throw Error(translate('z4k'));
  }else if(latest.row.existingId!==expected.row.existingId||latest.row.legacyTitle&&latest.row.legacyTitle!==expected.row.legacyTitle||
    linkedMode&&(!sameJson(latest.row,expected.row)||!sameJson(latest.scopeKeys,expected.scopeKeys)||
    latest.missing.some(id=>!expected.missing.includes(id))))throw Error(translate('z4k'));
  if(linkedMode)linkedCollectionWrite=latest.missing.length>0;
 }else if(customerWitnessTarget&&(witness||plan.options?.exactProductIds||exactRecords)||plan.sourceChecks||['redirects','category_menu'].includes(plan.entity)||sourceConnection&&plan.windowFingerprint){
  await verifyAdditionalSource(plan,sourceConnection,fetcher,windowProof,stop);
  if(productLinkScope&&plan.entity==='product_links'){
   const {products,productMappings}=await readOrderCatalog(query);
   for(const {issue,payload} of plan.records){
    if(issue||!payload)continue;
    const key=wooProductKey(plan.origin,payload.sourceId);
    const hasMarker=productMappings.has(key);
    const id=hasMarker?productMappings.get(key)?.id:products.get(payload.sourceHandle||payload.handle);
    if(id!==payload.id&&(hasMarker||id||!payload.sourceHandle))throw Error(translate('z4k'));
   }
  }
 }
 const paceOrders=plan.entity==='orders'&&(shop.plan?.partnerDevelopment||/trial/i.test(shop.plan?.displayName||''));
 let lock=await readHistoryLock(query);if(lock.pending)throw Error(translate('z1q'));
 const orderPilot=customerWitnessTarget&&plan.options?.exactOrderPilot;
 const beforeWrite=async(...args)=>{
  try{await plan.beforeAdditionalMutation(...args)}
  catch{throw mutationHeld('z4z')}
 };
 if(standaloneAdditional&&customerWitnessTarget&&linkedCollectionWrite!==undefined){
  if(!linkedCollectionWrite){
   if(stop())return [];
   const result=[{position:plan.records[0].position,status:'skipped'}];
   progress([...result]);
   return result;
  }
  // An intervening write consumes confirmations captured before its claim.
  if(!sameJson(plan.collectionApproval,[lock.ownerId,lock.compareDigest]))throw Error(translate('q1q'));
  if(plan.options.createMissingUnpublished===true)await verifyCategoryWriteAccess(query,shop);
 }
 let cursor=null;
 if(resumeKey){
  if(plan.records.length>100||!/^[a-f0-9]{64}$/.test(resumeKey))throw Error(translate('z1r'));
  const signature=await fingerprint(plan.records.map(r=>[r.position,r.token,r.revision||'']));
  if(lock.cursor?.key===resumeKey){
   if(lock.cursor.fingerprint!==signature||lock.cursor.outcomes.length>plan.records.length)throw Error(translate('z4k'));
   cursor=lock.cursor;
  }else{
   if(customerWitnessTarget&&witness?.requireExistingCursor)throw Error(translate('z4k'));
   cursor={key:resumeKey,fingerprint:signature,outcomes:''};
   if(customerWitnessTarget&&witness)cursor=witness.start(cursor);
   lock=await writeLock(query,lock,null,lock.recent,cursor);
  }
 }
 const decode={c:'created',s:'skipped',r:'review'};
 const results=cursor?[...cursor.outcomes].map((code,i)=>({position:plan.records[i].position,status:decode[code]})):[];
 const emit=result=>{results.push(result);progress([...results])};
 const advance=status=>cursor?{...cursor,outcomes:cursor.outcomes+({created:'c',skipped:'s',review:'r'}[status])}:lock.cursor;
 const collectionMerge=standaloneAdditional&&plan.entity==='collection_merge';
 const recheck=collectionMerge?'z4h':{orders:'zx',pages:'z1i',posts:'z1i',customers:'z73',media:'z1b',redirects:'z1l',category_menu:'z1a',...(productLinkScope?{product_links:'z62'}:{})}[plan.entity];
 const merging=plan.entity==='customer_merge';
 if(customerWitnessTarget&&witness)await witness.verify(cursor,(row,_entity,kind)=>readCustomerResumeOwner(destinationPlan,row,kind,{query,stop}));
 else if(recheck||merging)for(const [index,{status}] of results.entries()){
  if(stop())throw Error(translate('y1t'));
  const row=plan.records[index];
  if(status!=='review'&&(row.issue||!row.payload||merging&&status==='created'&&!row.payload.id||await action(destinationPlan,row,query,fetcher)))throw Error(translate('z4k'));
 }
 for(const row of plan.records.slice(results.length)){
  if(stop())break;
  let status='review';
  if(customerWitnessTarget&&witness)witness.reset();
  const remembered=lock.recent.includes(row.token);
  if(customerWitnessTarget&&exactRecords&&!row.issue&&(row.skip||remembered)){
   const verified=await action(destinationPlan,row,query,fetcher).then(write=>!write).catch(()=>false);
   emit({position:row.position,...(verified?{status:'skipped'}:{status:'review',reason:translate(exactCoupons?'y3a':'z73')})});
   continue;
  }
  if(!recheck&&(row.skip||!['product_updates','customer_merge','coupons'].includes(plan.entity)&&!plan.options?.modifiedAfter&&!plan.options?.auditExisting&&remembered))status='skipped';
  else if(!row.issue){
   // Atomically claim before duplicate lookup or mutation.
   try{lock=await writeLock(query,lock,{entity:plan.entity,token:row.token,started:Date.now()})}
   catch{throw Error(translate('z1t'))}
   let created,reason,attempted=false;
   try{
    try{
     if(productLinkScope&&plan.entity==='product_links'&&row.payload?.sourceHandle)
      await confirmRenamedProduct(row.payload,wooRead(sourceConnection,fetcher),query,stop);
     const exactWrite=customerWitnessTarget&&plan.options?.exactProductIds&&row.payload?.changeCount;
     const linkedWrite=customerWitnessTarget&&collectionMerge&&plan.options?.linkedCollectionMembers===true&&row.payload?.missing?.length;
     if(customerWitnessTarget&&(exactWrite||linkedWrite||exactRecords)){
      if(exactRecords&&stop())throw mutationHeld('y1t');
      if(plan.beforeAdditionalMutation)await beforeWrite();
     }
     if(customerWitnessTarget&&exactWrite){
      const {id,sourceId,origin}=row.payload;
      const mapping=await exactProductMappings(query).catch(()=>null);
      if(origin!==plan.origin||plan.options.exactProductIds[row.position-1]!==sourceId||mapping?.get(wooProductKey(origin,sourceId))?.id!==id)throw review(translate('z4e'));
     }
     if(customerWitnessTarget&&linkedWrite){
      const latest=await collectionMemberSource(plan.options,wooRead(sourceConnection,freshFullWooFetch(fetcher)),stop,true).catch(()=>null);
      if(latest?.sourceFingerprint!==plan.sourceFingerprint)throw review(translate('z4h'));
     }
     if(customerWitnessTarget&&exactRecords){
      if(stop())throw mutationHeld('y1t');
      try{await verifyAdditionalSource({...plan,records:[row]},sourceConnection,fetcher,windowProof,stop);}
      catch{throw mutationHeld(stop()?'y1t':'z4k');}
      if(stop())throw mutationHeld('y1t');
     }
     const write=await action(destinationPlan,row,customerWitnessTarget&&exactCoupons?claimedCouponQuery(query,lock,row,stop):query,fetcher);
     if(customerWitnessTarget&&exactRecords&&stop())throw mutationHeld('y1t');
     if(recheck&&(row.skip||remembered&&!collectionMerge)&&write)throw review(translate(recheck));
     if(write){
      if(customerWitnessTarget&&!orderPilot&&!exactWrite&&!linkedWrite&&!exactRecords&&plan.beforeAdditionalMutation)await beforeWrite();
      if(customerWitnessTarget&&(exactWrite||linkedWrite)&&stop())throw mutationHeld('y1t');
      let stagedUrl;
      if(!productLinkOnly&&plan.entity==='media'){
       try{stagedUrl=await stageMedia(row.payload,query,fetcher)}
       catch{throw review(translate(row.payload.contentType==='VIDEO'?'z1d':'z1b'))}
      }
      // Shopify limits order creation to five per minute on development and trial stores.
      if(paceOrders&&lock.orderAt){const wait=12500-Math.max(0,Date.now()-lock.orderAt);if(wait>0)await sleep(wait);}
      if(customerWitnessTarget&&orderPilot&&plan.beforeAdditionalMutation)await beforeWrite(lock);
      attempted=true;
      created=await write(stagedUrl);
     }
     reason=created?.reviewReason;
     status=reason?'review':write?'created':'skipped';
    }catch(e){
     if(customerWitnessTarget&&exactCoupons&&e?.code==='STORECLONE_MUTATION_HELD')attempted=false;
     if(customerWitnessTarget&&!attempted&&(e?.code==='STORECLONE_MUTATION_HELD'||exactRecords&&stop())){
      await writeLock(query,lock,null);
      throw e?.code==='STORECLONE_MUTATION_HELD'?e:mutationHeld('y1t');
     }
     if(attempted)throw e;
     reason=e.reviewReason;
    }
    const next=customerWitnessTarget&&witness?await witness.advance(advance(status),row,status,created?.id):advance(status);
    const recent=status==='review'&&!created?.id?lock.recent:[...lock.recent.filter(t=>t!==row.token),row.token].slice(-500);
    lock=await writeLock(query,lock,null,recent,next,created&&paceOrders?Date.now():lock.orderAt);if(cursor)cursor=next;
   }catch(e){
    if(!attempted&&status==='review')throw e;
    // Preserve pending claim, do not advance durable cursor or retry.
    emit({position:row.position,status:'review'});break;
   }
   emit({position:row.position,status,...(created?.id?{id:created.id}:{}),...(reason?{reason}:{})});continue;
  }
  if(cursor){
   if(customerWitnessTarget&&witness&&status==='skipped'&&(row.issue||!row.payload||await action(destinationPlan,row,query,fetcher)))throw Error(translate('z4k'));
   const next=customerWitnessTarget&&witness?await witness.advance(advance(status),row,status):advance(status);
   lock=await writeLock(query,lock,null,lock.recent,next);cursor=next;
  }
  emit({position:row.position,status,...([CUSTOMER_REVIEW,translate('z73'),translate('bd2')].includes(row.issue)?{reason:row.issue}:{})});
 }
 return results;
}
export function additionalCsv(plan,confirmed=false){
 if(!confirmed||!exportOnly(plan.entity))throw Error(translate('z1u'));
 const payloads=plan.records.filter(r=>r.payload&&!r.issue&&!r.skip).map(r=>r.payload);
 if(plan.entity!=='reviews')return exportCsv(payloads);
 return exportCsv(payloads.map(({source_review_id,source_review_revision,source_review_target,...review})=>review));
}


// Foreground-only series: one immutable first-page preview, explicit permission
// to process all subsequent pages, and bounded memory/report state. The source
// must be frozen; count and cross-page monotonic ID checks fail closed.
export async function executeAdditionalSeries(first,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},checkpoint=()=>{},blogHandle=''}={}){
 if(!confirmed||first.demo||exportOnly(first.entity)||first.origin!==conn.url||first.apiUrl!==conn.apiUrl)throw Error(translate('z1v'));
 let plan=first;
 const orderGuard=first.entity==='orders'?createShopifyOrderMarkerGuard({query,shop:first.shop,stop}):undefined;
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
  const window=cutoverWindow(first.options?.modifiedAfter,first.options?.modifiedBefore);
  const windowProof=window.modified_after?await sourceWindow(conn,first.entity,fetcher,window,stop):undefined;
  if(windowProof?.fingerprint!==first.windowFingerprint)return await finish('interrupted');
  for(let page=first.page;page<=Math.max(1,first.pages);page++){
   summary.nextPage=page;
   if(stop())return await finish('paused');
   if(page!==first.page){
    plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle,authorized:true,expectedTotal:first.total,previousLastId:plan.lastSourceId,mappedProducts:first.mapping,windowProof,options:first.options||{}},query,fetcher);
    if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error(translate('z6h'));
   }
   // Persist the current source page before sending writes. On reload the
   // merchant must preview it again; a started mutation still has its CAS lock.
   await checkpoint(snapshot());
   const results=await executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,stop,windowProof,orderGuard,progress:r=>progress({...snapshot(),page,pageProcessed:r.length,pageTotal:plan.records.length})});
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

export const functionalWordPressShortcode=/\[(?:woocommerce_(?:cart|checkout|my_account)|product_page|automatewoo_communication_preferences)(?:\s|])/i;
