import {batches, sameJson} from '../../app-home/src/values.js';
import {parseDuplicateStockRequest, previewDuplicateStockCorrection, previewRetainedProductGroup} from './duplicate-stock-correction.js';

const MAX_PAIRS = 25;
const CONCURRENCY = 2;
const HEADER = 'woo_product_id,retained_variant_id,duplicate_variant_id';
const SAFE_REASONS = new Set([
  'WooCommerce must verify one published physical variant at zero stock with backorders off.',
  'The WooCommerce variant options could not be verified.',
  'The Shopify destination or StoreClone installation changed.',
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

export async function previewDuplicateStockBatch(conn, requests, {query, fetcher, stop = () => false, progress = () => {}} = {}) {
  const input = normalizeBatch(requests);
  const rows = [], counts = {ready:0, alreadyCorrected:0, held:0};
  let shop = null;
  const checkStop = () => { if (stop()) throw Error('Stock correction stopped.'); };
  for (const batch of batches(input, CONCURRENCY)) {
    checkStop();
    const observations = await Promise.allSettled(batch.map(request =>
      previewDuplicateStockCorrection(conn, request, {query, fetcher, stop})));
    checkStop();
    for (const [index, observation] of observations.entries()) {
      const request = batch[index];
      if (observation.status === 'rejected') {
        rows.push({...request, status:'held', reason:heldReason(observation.reason)});
        counts.held++;
        continue;
      }
      const {state, shop:destination, sku, retained, duplicate} = observation.value;
      if (shop && !sameJson(shop, destination)) throw Error('The Shopify destination changed during the batch preview.');
      shop = destination;
      // Return display fields only. The single-pair preview object authorizes confirmation.
      rows.push({...request, status:state, sku, retained, duplicate});
      counts[state === 'ready' ? 'ready' : 'alreadyCorrected']++;
    }
    progress(rows.length, input.length);
  }
  checkStop();
  return {shop, rows, counts};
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
