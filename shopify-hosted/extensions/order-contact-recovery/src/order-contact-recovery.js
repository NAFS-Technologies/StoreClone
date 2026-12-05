import {adminQuery} from '../../app-home/src/admin.js';
import {readHistoryLock,writeHistoryLock} from '../../app-home/src/additional.js';
import {normalizeOrder,normalizedPhone} from '../../app-home/src/history-normalize.js';
import {fingerprint,positiveId,sleep} from '../../app-home/src/values.js';
import {wooRead} from '../../app-home/src/woo.js';
import {readImportedOrderReferences} from '../../order-audit/src/imported-order-source.js';
import {orderAuditRevision,prepareImportedOrderAuditCsv,readReferenceBatch} from '../../order-audit/src/order-audit.js';
import {compareOrderContact,orderContactAddressEquals,readOrderContactNodes,reviewOrderContacts} from '../../order-audit/src/order-contact-audit.js';
import {orderContactInvariants} from './order-contact-invariants.js';

const UPDATE = 'mutation StoreCloneOrderContactRecovery($input:OrderInput!){orderUpdate(input:$input){order{id} userErrors{field}}}';
const PERMISSIONS = 'query StoreCloneContactRecoveryPermissions{shop{myshopifyDomain currencyCode} currentAppInstallation{accessScopes{handle}}}';
const KEYS = {phone:'buyer_phone',shippingAddress:'shipping_address'};
const FIELDS = Object.keys(KEYS);
const READBACK_DELAYS = [0,150,450];
const review = (fields,reason) => ({fields:Object.fromEntries(fields.map(field => [field,'review'])),reason});

async function destination(query,expected) {
  const {shop,currentAppInstallation}=await query(PERMISSIONS);
  const scopes=new Set(currentAppInstallation?.accessScopes?.map(scope=>scope.handle));
  if (!scopes.has('write_orders')||!scopes.has('read_all_orders')||!scopes.has('read_customers')&&!scopes.has('write_customers')) {
    throw Error('Order contact recovery needs access to all orders and linked customers.');
  }
  if (!shop?.myshopifyDomain || expected && (shop.myshopifyDomain!==expected.myshopifyDomain || shop.currencyCode!==expected.currencyCode)) {
    throw Error('The Shopify destination changed. Preview again.');
  }
  return shop;
}

function comparableOrder(order,excluded=FIELDS) {
  return Object.fromEntries(Object.entries(order).filter(([key]) => key!=='updatedAt' && !excluded.includes(key)));
}

export async function previewOrderContactRecovery(conn,{query=adminQuery,fetcher=fetch,loadReferences=readImportedOrderReferences,progress=()=>{},stop=()=>false}={}) {
  const shop=await destination(query),candidates=[];
  const report=await prepareImportedOrderAuditCsv(conn,{query,fetcher,loadReferences,stop,expectedDomain:shop.myshopifyDomain,
    progress:({done,total})=>progress(done,total),contactPreview:true,
    reviewPage:options=>reviewOrderContacts({...options,onEvidence:async (source,reference,order,verdict)=>{
      if (orderAuditRevision(source.date_modified_gmt)===null) return;
      if (verdict.shipping_address==='eligible') {
        const invariants=await orderContactInvariants(options.query,order,true).catch(()=>null);
        if (stop()) throw Error('Order audit stopped.');
        if (!invariants?.shippingSafe) verdict.shipping_address='review';
      }
      const fields=FIELDS.filter(field=>verdict[KEYS[field]]==='eligible');
      if (!fields.length) return;
      candidates.push({sourceId:source.id,orderId:order.id,tag:reference.tag,fields,updatedAt:order.updatedAt,
        sourceProof:await fingerprint(source),orderProof:await fingerprint(order),stableProof:await fingerprint(comparableOrder(order)),
        contactProofs:Object.fromEntries(await Promise.all(FIELDS.map(async field=>[field,await fingerprint([Object.hasOwn(order,field),order[field]])])))});
    }}),
  });
  await destination(query,shop);
  return {origin:conn.url,shop,counts:report.contacts,candidates};
}

function selectionFor(plan,selections) {
  if (!Array.isArray(selections)||!selections.length) throw Error('Select fields from the current preview.');
  const reviewed=new Map(plan.candidates.map(candidate=>[candidate.sourceId,candidate])),seen=new Set();
  return selections.map(({sourceId,fields})=>{
    const candidate=reviewed.get(sourceId);
    if (!positiveId(sourceId)||!candidate||seen.has(sourceId)||!Array.isArray(fields)||!fields.length||
      new Set(fields).size!==fields.length||fields.some(field=>!candidate.fields.includes(field))) throw Error('Select fields from the current preview.');
    seen.add(sourceId);
    return {candidate,fields:FIELDS.filter(field=>fields.includes(field))};
  });
}

function matchesField(field,expected,actual) {
  return field==='phone'?normalizedPhone(actual)===expected:orderContactAddressEquals(expected,actual);
}

async function saveField(query,field,expected,current,invariants,includeShipping) {
  const protectedProof=await fingerprint(comparableOrder(current,[field]));
  let response;
  try { response=(await query(UPDATE,{input:{id:current.id,[field]:expected}},{retryThrottles:false})).orderUpdate; }
  catch { /* Shopify can commit an update even if its reply is lost. */ }
  for (const delay of READBACK_DELAYS) {
    if (delay) await sleep(delay);
    try {
      const [after]=await readOrderContactNodes(query,[current.id]);
      if (!after) continue;
      if (after.id!==current.id || await fingerprint(comparableOrder(after,[field]))!==protectedProof ||
          (await orderContactInvariants(query,after,includeShipping)).proof!==invariants.proof) return {uncertain:true};
      if (matchesField(field,expected,after[field])) return {after,status:'verified'};
      if (after[field]!==current[field]) return {uncertain:true};
      if (response?.order===null && response.userErrors?.length && await fingerprint(current)===await fingerprint(after)) return {after,status:'review'};
    } catch { /* Retry reads only when Shopify could not provide a complete proof. */ }
  }
  return {uncertain:true};
}

async function repairOrder({candidate,fields},reference,{query,read,plan,stop}) {
  const outcome={sourceId:candidate.sourceId};
  if (!reference || reference.tag!==candidate.tag || reference.number!==candidate.sourceId) return {...outcome,...review(fields,'order_changed')};
  let row,current,verdict;
  try {
    [row]=await readReferenceBatch(read,[candidate.sourceId]);
    if (!row || await fingerprint(row)!==candidate.sourceProof) return {...outcome,...review(fields,'source_changed')};
    [current]=await readOrderContactNodes(query,[candidate.orderId]);
    verdict=await compareOrderContact(row,reference,current,plan.origin,plan.shop);
  } catch { return {...outcome,...review(fields,'read_unverified')}; }
  if (verdict.reason || verdict.destinationId!==candidate.orderId ||
      await fingerprint(comparableOrder(current))!==candidate.stableProof) return {...outcome,...review(fields,'order_changed')};
  for (const field of FIELDS.filter(field=>!fields.includes(field))) {
    if (await fingerprint([Object.hasOwn(current,field),current[field]])!==candidate.contactProofs[field]) return {...outcome,...review(fields,'order_changed')};
  }
  if (fields.every(field=>verdict[KEYS[field]]==='matched')) {
    if ((await readHistoryLock(query)).pending) return {...outcome,...review(fields,'write_unverified'),uncertain:true};
    return {...outcome,fields:Object.fromEntries(fields.map(field=>[field,'already_verified']))};
  }
  if (current.updatedAt!==candidate.updatedAt || await fingerprint(current)!==candidate.orderProof ||
    fields.some(field=>verdict[KEYS[field]]!=='eligible')) return {...outcome,...review(fields,'order_changed')};
  if (stop()) return {...outcome,fields:{}};

  const input=normalizeOrder(row,candidate.tag,plan.shop.currencyCode).input;
  const includeShipping=fields.includes('shippingAddress');
  let invariants;
  try { invariants=await orderContactInvariants(query,current,includeShipping); }
  catch { return {...outcome,...review(fields,'read_unverified')}; }
  const statuses={};
  let reason;
  if (includeShipping && !invariants.shippingSafe) {
    statuses.shippingAddress='review';
    reason='fulfillment_unverified';
  }
  const pending=fields.filter(field=>!statuses[field]);
  if (!pending.length || stop()) return {...outcome,fields:statuses,reason};
  await destination(query,plan.shop);
  const lock=await readHistoryLock(query);
  if (lock.pending) throw Error('A previous migration write is awaiting verification.');
  const token=await fingerprint([plan.origin,'order-contact-recovery',candidate.orderId,pending]);
  if (stop()) return {...outcome,fields:statuses,reason};
  const claim=await writeHistoryLock(query,lock,{entity:'orders',token,started:Date.now()});
  let uncertain=false;
  try {
    for (const field of pending) {
      if (stop()) break;
      let fresh;
      try {
        const [latestSource]=await readReferenceBatch(read,[candidate.sourceId]);
        if (!latestSource || await fingerprint(latestSource)!==candidate.sourceProof) {
          statuses[field]='review';reason='source_changed';break;
        }
        [fresh]=await readOrderContactNodes(query,[candidate.orderId]);
      }
      catch { statuses[field]='review';reason='read_unverified';break; }
      if (fresh?.[field]!==null || await fingerprint(fresh)!==await fingerprint(current)) {
        statuses[field]='review';reason='order_changed';break;
      }
      if (stop()) break;
      const result=await saveField(query,field,input[field],current,invariants,includeShipping).catch(()=>({uncertain:true}));
      if (result.uncertain) {
        statuses[field]='review';reason='write_unverified';uncertain=true;break;
      }
      current=result.after;
      statuses[field]=result.status;
      if (result.status==='review') reason='write_rejected';
    }
  } finally {
    if (!uncertain) {
      try { await writeHistoryLock(query,claim,null); }
      catch { uncertain=true;reason='write_unverified'; }
    }
  }
  return {...outcome,fields:statuses,...(reason?{reason}:{}),...(uncertain?{uncertain:true}:{})};
}

export async function applyOrderContactRecovery(plan,conn,{selections,confirmed=false,query=adminQuery,fetcher=fetch,
  loadReferences=readImportedOrderReferences,progress=()=>{},stop=()=>false}={}) {
  if (confirmed!==true) throw Error('Confirm the selected order contact fields before saving.');
  if (!plan?.shop?.myshopifyDomain||plan.origin!==conn?.url||!Array.isArray(plan.candidates)) throw Error('The source or destination changed. Preview again.');
  const selected=selectionFor(plan,selections);
  if (stop()) return {results:[],stopped:true,uncertain:false};
  const shop=await destination(query,plan.shop),read=wooRead(conn,fetcher);
  const {references}=await loadReferences(query,shop,{stop});
  const byId=new Map(references.map(reference=>[reference.shopifyId,reference]));
  const results=[];
  let unfinished=false,uncertain=false;
  for (const selection of selected) {
    if (stop()) break;
    const result=await repairOrder(selection,byId.get(selection.candidate.orderId),{query,read,plan,stop});
    const {uncertain:unknown,...report}=result;
    uncertain=Boolean(unknown);
    unfinished||=Object.keys(report.fields).length!==selection.fields.length;
    results.push(report);
    progress(results.length,selected.length);
    if (uncertain) break;
  }
  return {results,stopped:unfinished||results.length!==selected.length||uncertain,uncertain};
}
