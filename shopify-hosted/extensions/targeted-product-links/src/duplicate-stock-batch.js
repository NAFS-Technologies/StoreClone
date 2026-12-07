import {adminQuery} from '../../app-home/src/admin.js';
import {batches, sameJson} from '../../app-home/src/values.js';
import {wooApiConnection, wooApiOrigin} from '../../app-home/src/woo.js';
import {applyDuplicateStockCorrection, parseDuplicateStockRequest, previewDuplicateStockCorrection, previewDuplicateStockGroup, previewRetainedProductGroup} from './duplicate-stock-correction.js';

const MAX_PAIRS = 25;
const CONCURRENCY = 2;
const HEADER = 'woo_product_id,retained_variant_id,duplicate_variant_id';
const SCOPE_CHANGED = 'The Shopify destination or StoreClone installation changed.';
const IDENTITY_CHANGED = 'Shopify returned conflicting inventory item identities for this batch.';
const STOPPED = 'Stock correction stopped.';
const previews = new WeakMap();
const SAFE_REASONS = new Set([
  'WooCommerce must verify one published physical variant at zero stock with backorders off.',
  'The WooCommerce variant options could not be verified.',
  SCOPE_CHANGED,
  IDENTITY_CHANGED,
  'Shopify did not return a complete SKU owner list.',
  'Shopify must verify exactly the two selected owners of this SKU.',
  'StoreClone needs its approved Shopify inventory permission.',
  'Select two distinct Shopify products with the exact same SKU.',
  'Both Shopify variants must have zero stock at every level, and the retained copy must already be unavailable.',
  'The retained product must match the WooCommerce handle and options, and the duplicate must have no saved source link.',
  'Shopify inventory changed during verification. Preview again.',
  'The stock evidence changed. Preview again.',
  'Shopify returned incomplete inventory evidence.',
  'Shopify product or inventory evidence changed during the audit.',
  'The Shopify destination changed during the stock tracking audit.',
  'The current Shopify or WooCommerce state differs from the preview. Preview again.',
  'Shopify accepted tracking, but the resulting stock could not be verified. Run a fresh preview.',
  'The tracking result could not be verified. Run a fresh preview before continuing.',
  'This inventory item is already being verified.',
  STOPPED,
]);

function normalizeBatch(requests) {
  if (!Array.isArray(requests) || !requests.length || requests.length > MAX_PAIRS) {
    throw Error('Enter 1 to 25 stock correction pairs.');
  }
  const used = new Set();
  return Array.from(requests, request => {
    const input = parseDuplicateStockRequest(request?.wooProductId, request?.retainedVariantId, request?.duplicateVariantId);
    for (const id of [input.retainedVariantId, input.duplicateVariantId]) {
      if (used.has(id)) throw Error('Use each Shopify variant ID only once across the batch.');
      used.add(id);
    }
    return input;
  });
}

export function parseDuplicateStockBatch(text) {
  const lines = typeof text === 'string' ? text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean) : [];
  const triples = lines.map(line => line.includes(',') ? line.split(',').map(value => value.trim()) : line.split(/\s+/));
  if (triples[0]?.join(',') === HEADER) triples.shift();
  return normalizeBatch(triples.map(fields => {
    if (fields.length !== 3) throw Error('Each row needs a WooCommerce product ID and two Shopify variant IDs.');
    const [wooProductId, retainedVariantId, duplicateVariantId] = fields;
    return {wooProductId, retainedVariantId, duplicateVariantId};
  }));
}

function heldReason(error) {
  if (error?.linkReviewReason === 'woo_sku_ownership_unverified') {
    return 'WooCommerce did not verify exactly one owner of this SKU.';
  }
  // Transport errors can contain URLs or credentials. Only expose fixed guard messages.
  const message = error?.message;
  return SAFE_REASONS.has(message) ? message : 'The pair could not be verified. Run a fresh preview.';
}

function stockTransport(query = adminQuery, fetcher = fetch, stop, input, saved) {
  const allowed = new Set(input.flatMap(({retainedVariantId,duplicateVariantId})=>[retainedVariantId,duplicateVariantId]));
  const variants = new Map(saved?.variants);
  const owners = new Map([...variants].map(([id,item])=>[item,id]));
  let scope = saved?.scope, issue;
  const checkEvidence = () => { if (issue) throw Error(issue); };
  return {
    get scope() { return scope; }, variants, checkEvidence, stop,
    fetcher: (url, init) => fetcher(url, {...init, cache:'no-store'}),
    async query(...args) {
      checkEvidence();
      const result = await query(...args);
      const {id,myshopifyDomain} = result?.shop ?? {};
      const installation = result?.currentAppInstallation?.id;
      if (/^gid:\/\/shopify\/Shop\/[1-9]\d*$/.test(id ?? '') && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(myshopifyDomain ?? '')) {
        const shop = {id,myshopifyDomain};
        if (scope && (!sameJson(scope.shop,shop) || installation && scope.installation!==installation)) issue = SCOPE_CHANGED;
        if (/^gid:\/\/shopify\/AppInstallation\/[1-9]\d*$/.test(installation ?? '')) scope ??= {shop,installation};
      }
      checkEvidence();
      if (Array.isArray(result?.nodes)) for (const node of result.nodes) {
        const variant = node?.id, item = node?.inventoryItem?.id;
        if (!allowed.has(variant) || !/^gid:\/\/shopify\/InventoryItem\/[1-9]\d*$/.test(item ?? '')) continue;
        if (variants.has(variant) && variants.get(variant)!==item || owners.has(item) && owners.get(item)!==variant) {
          issue = IDENTITY_CHANGED;
          checkEvidence();
        }
        variants.set(variant,item);
        owners.set(item,variant);
      }
      return result;
    },
  };
}

export async function previewDuplicateStockBatch(conn, requests, {query, fetcher, stop = () => false, progress = () => {}} = {}) {
  const input = normalizeBatch(requests);
  const source = wooApiConnection(conn), options = stockTransport(query,fetcher,stop,input);
  const checkStop = () => { if (stop()) throw Error(STOPPED); };
  const results = new Map(), groups = new Map();
  for (const row of input){
    if (!groups.has(row.wooProductId)) groups.set(row.wooProductId,[]);
    groups.get(row.wooProductId).push(row);
  }
  function record(rows, observations){
    checkStop();
    options.checkEvidence();
    for(const [index,row] of rows.entries())results.set(row.duplicateVariantId,observations[index]);
    progress(results.size,input.length);
  }
  async function previewIndividually(rows){
    for(const batch of batches(rows,CONCURRENCY)){
      checkStop();
      const observations=await Promise.allSettled(batch.map(request=>previewDuplicateStockCorrection(source,request,options)));
      record(batch,observations);
    }
  }
  const singles=[];
  for(const group of groups.values()){
    if(group.length===1){singles.push(group[0]);continue;}
    await previewIndividually(singles.splice(0));
    checkStop();
    const observations=await previewDuplicateStockGroup(source,group,options).catch(()=>null);
    if(observations)record(group,observations);
    else{
      options.checkEvidence();
      await previewIndividually(group);
    }
  }
  await previewIndividually(singles);
  checkStop();
  const rows = [], counts = {ready:0, alreadyCorrected:0, held:0};
  const ready = new Map();
  let shop = null;
  for (const request of input){
    const observation=results.get(request.duplicateVariantId);
    if (observation.status === 'rejected') {
      rows.push({...request, status:'held', reason:heldReason(observation.reason)});
      counts.held++;
      continue;
    }
    const {state, shop:destination, sku, retained, duplicate} = observation.value;
    if (shop && !sameJson(shop,destination)) throw Error('The Shopify destination changed during the batch preview.');
    shop = {...destination};
    rows.push({...request,status:state,sku,retained,duplicate});
    counts[state==='ready'?'ready':'alreadyCorrected']++;
    if (state==='ready') ready.set(request.duplicateVariantId,{row:{...request,sku},plan:observation.value});
  }
  const report = {shop, rows, counts};
  if (ready.size && options.scope) previews.set(report,{origin:source.url,apiOrigin:wooApiOrigin(source),scope:options.scope,ready,variants:new Map(options.variants)});
  return report;
}

export async function applyDuplicateStockBatch(preview, conn, {
  duplicateVariantIds, confirmed = false, query, fetcher, stop = () => false, progress = () => {},
} = {}) {
  const plan = previews.get(preview);
  if (confirmed!==true || !plan || plan.origin!==conn?.url || plan.apiOrigin!==wooApiOrigin(conn)) throw Error('Confirm the current stock correction batch preview first.');
  if (!Array.isArray(duplicateVariantIds) || !duplicateVariantIds.length || duplicateVariantIds.length>plan.ready.size ||
      new Set(duplicateVariantIds).size!==duplicateVariantIds.length || [...duplicateVariantIds].some(id=>!plan.ready.has(id))) {
    throw Error('Choose different ready Shopify variant IDs from the current preview.');
  }
  const selection = new Set(duplicateVariantIds);
  const pairs = [...plan.ready.values()].filter(({row})=>selection.has(row.duplicateVariantId));
  const source = wooApiConnection(conn), options = stockTransport(query,fetcher,stop,pairs.map(({row})=>row),plan);
  previews.delete(preview);
  const results = [];
  const counts = {corrected:0, alreadyCorrected:0, held:0, notAttempted:0};
  let held = false;
  for (const {row,plan:pair} of pairs) {
    if (held || stop()) {
      results.push({...row,status:'not_attempted',reason:held ? 'A previous correction could not be verified.' : STOPPED});
      counts.notAttempted++;
      continue;
    }
    try {
      const {status} = await applyDuplicateStockCorrection(pair,source,{...options,confirmed:true});
      results.push({...row,status});
      counts[status==='corrected'?'corrected':'alreadyCorrected']++;
    } catch (error) {
      results.push({...row,status:'held',reason:heldReason(error)});
      counts.held++;
      held = true;
    }
    progress(results.length,selection.size);
  }
  return {shop:{...plan.scope.shop},results,counts};
}

export async function previewRetainedProductBatch(conn, requests, {query, fetcher, stop = () => false, progress = () => {}} = {}) {
  const input = normalizeBatch(requests);
  const groups = new Map();
  for (const pair of input) {
    if (!groups.has(pair.wooProductId)) groups.set(pair.wooProductId, []);
    groups.get(pair.wooProductId).push(pair);
  }
  const products = [];
  let scope, checked = 0;
  const acceptScope = observed => {
    if (scope && !sameJson(scope, observed)) throw Error('The Shopify destination or StoreClone installation changed.');
    scope = observed;
  };
  for (const pairs of groups.values()) {
    if (stop()) throw Error('Retained product preview stopped.');
    const result = await previewRetainedProductGroup(conn, pairs, {query, fetcher, stop, acceptScope,
      progress: done => progress(2 * checked + done, 2 * input.length)});
    products.push(result);
    checked += pairs.length;
    progress(2 * checked, 2 * input.length);
  }
  if (stop()) throw Error('Retained product preview stopped.');
  return {shop:scope?.shop ?? null, products};
}
