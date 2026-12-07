import {adminQuery} from '../../app-home/src/admin.js';
import {executeAdditional, readHistoryLock, scanAdditional, verifyAccess, verifyAdditionalSource} from '../../app-home/src/additional.js';
import {validBangladeshDistrict} from '../../app-home/src/customer-districts.js';
import {readRunLedger} from '../../app-home/src/run-ledger.js';
import {createShopifyOrderMarkerGuard} from '../../app-home/src/shopify-order-markers.js';
import {readState, unfinished} from '../../app-home/src/state.js';
import {positiveId, sameJson} from '../../app-home/src/values.js';
import {connection} from '../../app-home/src/woo.js';

const MAX_IDS=5;
const variantGid=/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/;
const approvals=new WeakMap();
const activeRun=new Set(['running','paused','interrupted']);
const selectError=()=>Error('Enter 1 to 5 distinct numeric WooCommerce order IDs.');
const changed=()=>Error('The selected WooCommerce orders or Shopify evidence could not be verified. Run a fresh preview.');
const held='This order could not be verified for import. Use the exact order audit for details.';
const caveat='Shopify may create a customer profile when importing a guest order with an email address or phone number.';
const readEvidence=promise=>promise.catch(()=>{throw changed();});

function checkedConnection(conn) {
  try { return connection(conn?.url,conn?.key,conn?.secret); }
  catch { throw Error('Connect the authorized WooCommerce source again.'); }
}

function exactIds(ids) {
  if(!Array.isArray(ids)||!ids.length||ids.length>MAX_IDS||![...ids].every(positiveId)||new Set(ids).size!==ids.length) throw selectError();
  return [...ids].sort((a,b)=>a-b);
}

export function parseHistoricalOrderIds(input) {
  const parts=typeof input==='string'&&input.length<=512 ? input.trim().split(/[\s,]+/).filter(Boolean) : [];
  if(parts.some(part=>!/^[1-9]\d*$/.test(part))) throw selectError();
  return exactIds(parts.map(Number));
}

function checkStop(stop) {
  if(stop()) throw Error('The exact order import stopped.');
}

function bindInstallation(query, ownerId) {
  return async(...args)=>{
    const result=await query(...args);
    if(Object.hasOwn(result??{},'currentAppInstallation')&&result.currentAppInstallation?.id!==ownerId)throw changed();
    return result;
  };
}

function validRevision(value) {
  const parts=typeof value==='string'&&/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z?$/.exec(value);
  if(!parts)return false;
  const iso=parts[1]+'.'+(parts[2]??'').padEnd(3,'0')+'Z', time=Date.parse(iso);
  return Number.isFinite(time)&&new Date(time).toISOString()===iso;
}

function scopedFetcher(conn, ids, fetcher, stop) {
  const endpoint=new URL(conn.url+'/wp-json/wc/v3/orders');
  const authorization='Basic '+btoa(conn.key+':'+conn.secret);
  return async(url,init)=>{
    checkStop(stop);
    const target=new URL(url);
    if(target.origin!==endpoint.origin||target.username||target.password||target.hash||init?.method!=='GET'||
       init.credentials!=='omit'||init.redirect!=='error'||new Headers(init.headers).get('authorization')!==authorization) throw changed();
    const exact=target.pathname===endpoint.pathname;
    if(exact){
      const params=target.searchParams;
      if(params.size!==4||params.get('page')!=='1'||params.get('per_page')!=='100'||
         params.get('orderby')!=='id'||params.get('order')!=='asc') throw changed();
      params.set('include',ids.join(','));
    }
    const response=await fetcher(target.href,{...init,cache:'no-store'});
    if(!exact||!response.ok)return response;
    if(response.status!==200||response.headers?.get('content-range')!==null||
       response.headers.get('x-wp-total')!==String(ids.length)||response.headers.get('x-wp-totalpages')!=='1'){
      return {ok:false,status:400};
    }
    return {ok:true,status:200,headers:response.headers,async json(){
      const rows=await response.json();
      return Array.isArray(rows)&&rows.length===ids.length&&ids.every((id,i)=>rows[i]?.id===id&&validRevision(rows[i].date_modified_gmt))
        ? rows : {code:'storeclone_order_selection_unverified'};
    }};
  };
}

async function scan(conn, ids, {query,fetcher,stop,orderGuard}) {
  checkStop(stop);
  try {
    const plan=await scanAdditional(conn,{entity:'orders',authorized:true,crossCheck:true,expectedTotal:ids.length,stop,orderGuard,
      options:{exactOrderPilot:true}},query,fetcher);
    if(plan.records.length!==ids.length||plan.records.some((row,i)=>row.position!==i+1||row.payload&&row.sourceId!==ids[i])) throw changed();
    return plan;
  } catch {
    checkStop(stop);
    throw changed();
  }
}

const previewStatus=row=>row.issue||!row.payload?'held':row.skip?'already_present':'ready';
function shopOf(shop) {
  const {myshopifyDomain,currencyCode}=shop??{};
  if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(myshopifyDomain??'')||!/^[A-Z]{3}$/.test(currencyCode??''))throw changed();
  return {myshopifyDomain,currencyCode};
}
const destinationProof=row=>[row.orderVariantIds,row.orderCustomerProof];

function previewAddressEvidence(address) {
  if(!address) return null;
  let bangladeshDistrict=null;
  if(address.countryCode==='BD'){
    bangladeshDistrict=address.provinceCode?'other':'absent';
    if(validBangladeshDistrict(address.provinceCode)) bangladeshDistrict='code';
  }
  return {phone:!!address.phone,bangladeshDistrict};
}

function previewLineEvidence(row) {
  const {input:{currency},lineItems}=row.payload;
  if(row.orderVariantIds.length!==lineItems.length) throw changed();
  return lineItems.map(({sourceProductId,sourceVariationId,quantity,originalSubtotal},index)=>{
    const shopifyVariantId=row.orderVariantIds[index];
    const linked=positiveId(sourceProductId);
    if(linked?typeof shopifyVariantId!=='string'||!variantGid.test(shopifyVariantId):shopifyVariantId!==null) throw changed();
    return {sourceProductId:linked?sourceProductId:null,
      sourceVariationId:positiveId(sourceVariationId)?sourceVariationId:null,
      shopifyVariantId,quantity,originalSubtotal,currency};
  });
}

export async function previewHistoricalOrders(conn, orderIds, {query=adminQuery,fetcher=fetch,stop=()=>false}={}) {
  const ids=exactIds(orderIds), source=checkedConnection(conn);
  checkStop(stop);
  const {ownerId}=await readEvidence(readRunLedger(query));
  query=bindInstallation(query,ownerId);
  const plan=await scan(source,ids,{query,fetcher:scopedFetcher(source,ids,fetcher,stop),stop});
  if((await readEvidence(readRunLedger(query))).ownerId!==ownerId) throw changed();
  checkStop(stop);
  const counts={ready:0,alreadyPresent:0,held:0};
  const ready=new Map();
  let guestContact=false;
  const rows=plan.records.map((row,i)=>{
    const sourceId=ids[i], status=previewStatus(row);
    if(status==='ready'){
      if(!row.orderCustomerProof||!Array.isArray(row.orderVariantIds)) throw changed();
      ready.set(sourceId,row);
      guestContact ||= row.orderGuestContact===true;
    }
    counts[status==='already_present'?'alreadyPresent':status]++;
    if(status!=='ready') return {sourceId,status,...(status==='held'?{reason:held}:{})};
    const {input}=row.payload;
    return {sourceId,status,
      sourceStatus:{paid:input.financialStatus==='PAID',fulfilled:input.fulfillmentStatus==='FULFILLED'},
      sourceContact:{email:!!input.email,phone:!!input.phone,billing:previewAddressEvidence(input.billingAddress),
        shipping:previewAddressEvidence(input.shippingAddress)},
      lineEvidence:previewLineEvidence(row),
    };
  });
  const preview={shop:shopOf(plan.shop),origin:source.url,rows,counts,...(guestContact?{guestContactCaveat:caveat}:{})};
  approvals.set(preview,{plan,ids,ready,ownerId});
  return preview;
}

async function ensureWritable(query, {ownerId,plan}, stop) {
  checkStop(stop);
  const [run,catalog,shop]=await readEvidence(Promise.all([readRunLedger(query),readState(query),verifyAccess(query,'orders')]));
  if(run.ownerId!==ownerId||catalog.ownerId!==ownerId||!sameJson(shopOf(shop),shopOf(plan.shop)))throw changed();
  if(activeRun.has(run.value?.report.state)||unfinished(catalog.value.active)){
    throw Error('Finish or close the active migration before importing exact orders.');
  }
  checkStop(stop);
}

export async function applyHistoricalOrders(preview, conn, {
  orderIds,confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},
}={}) {
  const saved=approvals.get(preview);
  if(confirmed!==true||!saved)throw Error('Confirm the current exact order preview first.');
  const source=checkedConnection(conn);
  if(saved.plan.origin!==source.url)throw Error('Confirm the current exact order preview first.');
  const ids=exactIds(orderIds), selection=new Set(ids);
  if(ids.some(id=>!saved.ready.has(id)))throw Error('Choose ready orders from the current exact preview.');
  approvals.delete(preview);
  query=bindInstallation(query,saved.ownerId);
  await ensureWritable(query,saved,stop);
  const history=await readEvidence(readHistoryLock(query));
  if(history.ownerId!==saved.ownerId)throw changed();
  if(history.pending)throw Error('Reconcile the previous uncertain write before importing exact orders.');

  let count;
  const orderGuard=createShopifyOrderMarkerGuard({shop:saved.plan.shop,stop,verifyAtStart:false,query:async(...args)=>{
    const data=await query(...args);
    count??=data.ordersCount?.count;
    return data;
  }});
  const transport=scopedFetcher(source,saved.ids,fetcher,stop);
  const current=await scan(source,saved.ids,{query,fetcher:transport,stop,orderGuard});
  if(!sameJson(shopOf(current.shop),shopOf(saved.plan.shop))||current.sourceFingerprint!==saved.plan.sourceFingerprint||
     !sameJson(current.sourceChecks,saved.plan.sourceChecks))throw changed();
  const records=current.records.filter(row=>selection.has(row.sourceId));
  if(records.length!==ids.length||records.some(row=>previewStatus(row)==='held'||
     !row.skip&&!sameJson(destinationProof(row),destinationProof(saved.ready.get(row.sourceId)))))throw changed();

  let completed=[], verified;
  // The confirmation's first census is rechecked inside the history claim.
  const claimedGuard={async lookup(...args){
    await (verified??=orderGuard.verify());
    return orderGuard.lookup(...args);
  }};
  const beforeAdditionalMutation=async lock=>{
    await verifyAdditionalSource(current,source,transport,undefined,stop);
    await ensureWritable(query,saved,stop);
    const {ordersCount,currentAppInstallation}=await query('query ExactHistoricalOrderSubmitFence{ordersCount(limit:null){count precision} currentAppInstallation{id metafield(namespace:"storeclone",key:"history_pending_v1"){compareDigest}}}');
    if(ordersCount?.precision!=='EXACT'||ordersCount.count!==count+completed.filter(row=>row.status==='created').length||
       currentAppInstallation?.metafield?.compareDigest!==lock.compareDigest)throw changed();
    checkStop(stop);
  };
  let interrupted=false;
  try {
    completed=await executeAdditional({...current,records,beforeAdditionalMutation},{query,fetcher:transport,sourceConnection:source,orderGuard:claimedGuard,
      confirmed:true,stop,progress:rows=>{completed=rows;progress(rows.length,records.length);}});
  } catch {
    if(!completed.length){checkStop(stop);throw changed();}
    interrupted=true;
  }
  const counts={created:0,alreadyPresent:0,held:0,notAttempted:0};
  const byPosition=new Map(completed.map(row=>[row.position,row]));
  const results=records.map(({position,sourceId})=>{
    const result=byPosition.get(position);
    if(result?.status==='created'&&/^gid:\/\/shopify\/Order\/[1-9]\d*$/.test(result.id??'')){
      counts.created++;
      return {sourceId,status:'created',id:result.id};
    }
    if(result?.status==='skipped'){
      counts.alreadyPresent++;
      return {sourceId,status:'already_present'};
    }
    if(result||interrupted&&counts.held===0&&!stop()){
      counts.held++;
      return {sourceId,status:'held',reason:'Shopify did not verify this order. Review it before retrying.'};
    }
    counts.notAttempted++;
    return {sourceId,status:'not_attempted',reason:'No import was attempted for this order.'};
  });
  return {shop:shopOf(current.shop),results,counts};
}
