import {adminQuery} from '../../app-home/src/admin.js';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {fingerprint} from '../../app-home/src/values.js';
import {scanShopifyOrderCensus} from './shopify-order-index.js';

const PRODUCT = /^gid:\/\/shopify\/Product\/[1-9]\d{0,19}$/;
const VARIANT = /^gid:\/\/shopify\/ProductVariant\/[1-9]\d{0,19}$/;
const LINE = /^gid:\/\/shopify\/LineItem\/[1-9]\d{0,19}$/;
const TARGETS = `query StoreCloneOrderReferenceTargets($ids:[ID!]!) {
  shop{id myshopifyDomain currencyCode}
  nodes(ids:$ids){id ... on ProductVariant{sku product{id}}}
}`;
const LINES = `query StoreCloneOrderReferenceLines($ids:[ID!]!) {
  shop{id myshopifyDomain currencyCode}
  nodes(ids:$ids){id ... on Order{updatedAt lineItems(first:10){
    nodes{id sku quantity currentQuantity unfulfilledQuantity product{id} variant{id product{id}}}
    pageInfo{hasNextPage endCursor}
  }}}
}`;
const MORE_LINES = `query StoreCloneOrderReferenceLinePage($id:ID!,$after:String!) {
  shop{id myshopifyDomain currencyCode}
  order(id:$id){id updatedAt lineItems(first:100,after:$after){
    nodes{id sku quantity currentQuantity unfulfilledQuantity product{id} variant{id product{id}}}
    pageInfo{hasNextPage endCursor}
  }}
}`;

export function parseShopifyOrderReferenceIds(input) {
  const tokens = typeof input === 'string' && input.length <= 8192 && input.trim() ? input.trim().split(/[\s,]+/) : [];
  const ids = tokens.map(id => /^[1-9]\d{0,19}$/.test(id) ? 'gid://shopify/Product/' + id : id);
  if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => !PRODUCT.test(id) && !VARIANT.test(id))) {
    throw Error('Enter up to 100 different Shopify product IDs or full ProductVariant IDs.');
  }
  return ids;
}

function readTargets(ids, nodes) {
  if (!Array.isArray(nodes) || nodes.length !== ids.length) throw Error('Shopify did not return all requested catalog IDs.');
  return ids.map((id, index) => {
    const node = nodes[index];
    if (node?.id !== id) throw Error('A requested Shopify product or variant was unavailable.');
    if (PRODUCT.test(id)) return {id, productId:id, variantId:'', sku:''};
    if (!PRODUCT.test(node.product?.id) || (node.sku !== null && typeof node.sku !== 'string')) {
      throw Error('Shopify did not verify the parent product and SKU for a requested variant.');
    }
    return {id, productId:node.product.id, variantId:id, sku:node.sku ?? ''};
  });
}

function checkedLine(line) {
  if (!LINE.test(line?.id) || (line.sku !== null && typeof line.sku !== 'string') ||
      [line.quantity,line.currentQuantity,line.unfulfilledQuantity].some(value => !Number.isSafeInteger(value) || value < 0) ||
      (line.product !== null && !PRODUCT.test(line.product?.id)) ||
      (line.variant !== null && (!VARIANT.test(line.variant?.id) || !PRODUCT.test(line.variant.product?.id))) ||
      (line.product && line.variant && line.product.id !== line.variant.product.id)) {
    throw Error('Shopify returned incomplete or inconsistent order line references.');
  }
  return [line.id,line.sku,line.quantity,line.currentQuantity,line.unfulfilledQuantity,
    line.product?.id ?? null,line.variant?.id ?? null,line.variant?.product.id ?? null];
}

async function orderLines(request, expected, order) {
  const seen = new Set(), cursors = new Set(), lines = [];
  for (let size = 10;; size = 100) {
    const page = order?.lineItems, info = page?.pageInfo;
    if (order?.id !== expected.id || typeof order.updatedAt !== 'string' || order.updatedAt !== expected.updatedAt ||
        !Array.isArray(page?.nodes) || page.nodes.length > size || typeof info?.hasNextPage !== 'boolean') {
      throw Error('Shopify returned an incomplete or changed order while reading its lines.');
    }
    for (const raw of page.nodes) {
      const line = checkedLine(raw);
      if (seen.has(line[0])) throw Error('Shopify repeated a line while reading an order.');
      seen.add(line[0]);
      lines.push(line);
    }
    if (!info.hasNextPage) return lines;
    const after = info.endCursor;
    if (!page.nodes.length || typeof after !== 'string' || !after || cursors.has(after)) {
      throw Error('Shopify order line pagination did not advance.');
    }
    cursors.add(after);
    ({order} = await request(MORE_LINES, {id:expected.id, after}));
  }
}

const skuKey = sku => sku?.trim().toLowerCase() ?? '';

export async function prepareShopifyOrderReferenceCsv(ids, {query = adminQuery, stop = () => false, progress = () => {}} = {}) {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw Error('Verify the Shopify catalog IDs before auditing orders.');
  ids = parseShopifyOrderReferenceIds(ids.join(' '));
  let shop;
  async function request(document, variables) {
    if (stop()) throw Error('Order audit stopped.');
    const data = await query(document, variables);
    if (stop()) throw Error('Order audit stopped.');
    if (shop && (data?.shop?.id !== shop.id || data.shop.myshopifyDomain !== shop.myshopifyDomain || data.shop.currencyCode !== shop.currencyCode)) {
      throw Error('The Shopify destination changed during the order audit.');
    }
    return data;
  }

  const initial = await request(TARGETS, {ids});
  shop = initial?.shop;
  if (!shop?.id || !shop.myshopifyDomain || !shop.currencyCode) throw Error('Verify the Shopify destination before auditing orders.');
  const targets = readTargets(ids, initial.nodes);
  const rows = targets.map(target => ({shopify_product_id:target.productId, shopify_variant_id:target.variantId, sku:target.sku,
    orders_with_reference:0, linked_line_count:0, original_units:0, current_units:0, unfulfilled_units:0,
    unlinked_sku_line_count:0, other_variant_sku_line_count:0}));
  const byId = new Map(targets.map((target,i) => [target.id, rows[i]]));
  const bySku = new Map();
  for (const target of targets) {
    const key = skuKey(target.sku);
    if (!key) continue;
    if (!bySku.has(key)) bySku.set(key, []);
    bySku.get(key).push(byId.get(target.id));
  }
  let lineCount = 0, matchingOrderCount = 0, unlinkedSkuLineCount = 0, otherVariantSkuLineCount = 0;

  function countOrder(lines) {
    const referenced = new Set();
    lineCount += lines.length;
    for (const [,sku,original,current,unfulfilled,product,variant,parent] of lines) {
      for (const row of [byId.get(product ?? parent),byId.get(variant)]) {
        if (!row) continue;
        referenced.add(row);
        row.linked_line_count++;
        row.original_units += original;
        row.current_units += current;
        row.unfulfilled_units += unfulfilled;
      }
      const candidates = bySku.get(skuKey(sku));
      if (!candidates) continue;
      if (!variant) {
        unlinkedSkuLineCount++;
        for (const row of candidates) row.unlinked_sku_line_count++;
      } else {
        if (!candidates.some(row => row.shopify_variant_id === variant)) otherVariantSkuLineCount++;
        for (const row of candidates) if (row.shopify_variant_id !== variant) row.other_variant_sku_line_count++;
      }
    }
    if (referenced.size) matchingOrderCount++;
    for (const row of referenced) row.orders_with_reference++;
  }

  const observe = count => async orders => {
    const digests = [];
    for (let i = 0; i < orders.length; i += 12) {
      const batch = orders.slice(i, i + 12);
      const {nodes} = await request(LINES, {ids:batch.map(order => order.id)});
      if (!Array.isArray(nodes) || nodes.length !== batch.length) throw Error('Shopify did not return complete order line results.');
      for (const [index, order] of batch.entries()) {
        const lines = await orderLines(request, order, nodes[index]);
        if (count) countOrder(lines);
        digests.push(await fingerprint(lines));
      }
    }
    return digests;
  };

  const scan = (phase, collect) => scanShopifyOrderCensus({query:request, shop, stop,
    observePage:observe(collect), progress:(done,total) => progress({phase,done,total})});
  const first = await scan('scan', true);
  const second = await scan('verify', false);
  const final = readTargets(ids, (await request(TARGETS, {ids})).nodes);
  if (first.fingerprint !== second.fingerprint || JSON.stringify(targets) !== JSON.stringify(final)) {
    throw Error('Shopify order lines or catalog targets changed during the audit. Run it again.');
  }
  return {shop, orderCount:first.count, lineCount, matchingOrderCount, unlinkedSkuLineCount, otherVariantSkuLineCount,
    files:[{name:'storeclone-order-references.csv',rows:rows.length,csv:exportCsv(rows)}]};
}
