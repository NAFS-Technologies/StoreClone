import {descriptionHtml} from '../../app-home/src/catalog.js';
import {sourceSeo} from '../../app-home/src/fidelity.js';
import {normalizedProductTitle} from '../../app-home/src/mapped-updates.js';
import {decodeTitleEntities, list, sameJson, text} from '../../app-home/src/values.js';

const NA = 'not_applicable';
const UNKNOWN = 'unverified';
const UNSUPPORTED = 'unsupported';
const sorted = values => [...values].sort();
const ids = values => sorted(new Set(values.filter(Boolean))).join(' ');
const checked = value => value ? 'matched' : 'different';
const field = (source, target) => source === undefined || target === undefined ? UNKNOWN
 : source === target ? 'matched' : target == null ? 'missing' : 'different';
function summarize(fields) {
  const results = Object.values(fields);
  return ['ambiguous', 'different', 'missing', UNSUPPORTED, UNKNOWN].find(state => results.includes(state)) || 'matched';
}

function index(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const value = key(row);
    if (!value) continue;
    if (!result.has(value)) result.set(value, []);
    result.get(value).push(row);
  }
  return result;
}

function marker(product) {
  if (typeof product.metafield?.value !== 'string') return null;
  try {
    const value = JSON.parse(product.metafield.value);
    if (Array.isArray(value) && value.length === 2 && value.every(part => typeof part === 'string')) return JSON.stringify(value);
  } catch {}
  return null;
}

function optionTuple(rows, name, value) {
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !text(row?.[name]) || !text(row?.[value])) ||
      new Set(rows.map(row => row[name])).size !== rows.length) return null;
  return JSON.stringify(sorted(rows.map(row => JSON.stringify([row[name], row[value]]))));
}
const sourceOption = row => optionTuple(row.expected?.optionValues, 'optionName', 'name');
const shopifyOption = row => optionTuple(row.selectedOptions, 'name', 'value');
export {marker as catalogSourceMarker, sourceOption as sourceVariantOptionKey, shopifyOption as shopifyVariantOptionKey};
const sourceSku = row => text(row.raw?.sku ?? row.expected?.inventoryItem?.sku);
const skuKey = value => text(value).toLowerCase();
const shopifySku = row => text(row.sku);
const sourceBarcode = row => text(row.raw?.global_unique_id ?? row.expected?.barcode);
const listedBarcodes = target => list(target?.barcodes?.nodes).map(barcode => text(barcode.value));
const incompleteVariants = product => product?.variationEvidence === UNKNOWN;

function pairVariants(source, target) {
  const desiredOptions = index(source, sourceOption), desiredSkus = index(source, sourceSku);
  const actualOptions = index(target, shopifyOption), actualSkus = index(target, shopifySku);
  const pairs = new Map(), claimed = new Map(), ambiguous = new Set();
  for (const row of source) {
    const tuple = sourceOption(row), sku = sourceSku(row);
    const optionHits = actualOptions.get(tuple) || [], skuHits = actualSkus.get(sku) || [];
    const byOptions = desiredOptions.get(tuple)?.length === 1 && optionHits.length === 1 && optionHits[0];
    const bySku = desiredSkus.get(sku)?.length === 1 && skuHits.length === 1 && skuHits[0];
    const candidate = byOptions || bySku;
    const hits = new Set([...optionHits, ...skuHits]);
    if (!candidate || (optionHits.length && !optionHits.includes(candidate)) || (skuHits.length && !skuHits.includes(candidate))) {
      for (const hit of hits) ambiguous.add(hit.id);
      pairs.set(row.id, {state: hits.size ? 'ambiguous' : row.unsupported ? UNSUPPORTED : 'missing', hits});
      continue;
    }
    const method = byOptions && bySku ? 'options_and_sku' : byOptions ? 'options' : 'sku';
    pairs.set(row.id, {state: 'paired', candidate, method, hits});
    if (!claimed.has(candidate.id)) claimed.set(candidate.id, []);
    claimed.get(candidate.id).push(row.id);
  }
  for (const [id, rows] of claimed) {
    if (rows.length === 1) continue;
    ambiguous.add(id);
    for (const sourceId of rows) pairs.set(sourceId, {state: 'ambiguous', hits: pairs.get(sourceId).hits});
  }
  return {pairs, ambiguous};
}

function legacyPairs(source, target, sourceSkus, identifiers) {
  const title = normalizedProductTitle(source.raw?.name);
  if (target.metafield !== null || source.raw?.status !== 'publish' || source.variationEvidence !== 'verified' ||
      !['simple', 'variable'].includes(source.raw.type) || source.raw.downloadable || source.unsupported ||
      source.raw.slug !== target.handle || !title || title !== normalizedProductTitle(target.title) ||
      !source.variants.length || source.variants.length !== target.variants.length) return null;

  const pairing = pairVariants(source.variants, target.variants);
  for (const variant of source.variants) {
    const pair = pairing.pairs.get(variant.id), sku = text(variant.raw?.sku), key = skuKey(sku);
    if (!sku || variant.unsupported || variant.raw?.downloadable ||
        (source.raw.type === 'variable' && variant.raw?.status && variant.raw.status !== 'publish') ||
        pair?.method !== 'options_and_sku' || pair.candidate.sku !== sku || sourceSkus.get(key)?.length !== 1) return null;
    const hits = identifiers?.skus?.get(key);
    if (hits?.length !== 1 || hits[0].productId !== target.id || hits[0].variantId !== pair.candidate.id) return null;
    if ((identifiers?.barcodes?.get(sourceBarcode(variant)) || []).some(hit =>
      hit.productId !== target.id || hit.variantId !== pair.candidate.id)) return null;
  }
  return pairing;
}

const provisional = fields => Object.fromEntries(Object.entries(fields).map(([key, state]) =>
  [key, state === NA ? state : 'provisional_' + state]));

function money(source, target, sameCurrency) {
  if (!sameCurrency || target === undefined || (source != null && !/^\d+(?:\.\d+)?$/.test(String(source)))) return UNKNOWN;
  if (source == null || target == null) return field(source ?? null, target);
  return /^\d+(?:\.\d+)?$/.test(String(target)) ? checked(Number(source) === Number(target)) : UNKNOWN;
}

const canonical = value => JSON.stringify(JSON.parse(value), (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(sorted(Object.keys(item)).map(key => [key, item[key]])) : item);

function metadata(expected, actual, key) {
  const sourceField = list(expected).find(row => row.namespace === 'woocommerce' && row.key === key);
  if (!sourceField) return NA;
  if (actual?.pageInfo?.hasNextPage !== false || !Array.isArray(actual.nodes)) return UNKNOWN;
  const matches = actual.nodes.filter(row => row.key === 'woocommerce.' + key || row.namespace === 'woocommerce' && row.key === key);
  if (matches.length !== 1) return matches.length ? 'ambiguous' : 'missing';
  const [target] = matches;
  if (sourceField.type !== target.type) return 'different';
  if (sourceField.type !== 'json') return field(sourceField.value, target.value);
  try { return checked(canonical(sourceField.value) === canonical(target.value)); } catch { return UNKNOWN; }
}

function images(expected, actual) {
  if (!expected || actual?.pageInfo?.hasNextPage !== false || !Array.isArray(actual.nodes)) {
    return {image_count_match: UNKNOWN, image_ready_match: UNKNOWN, image_identity_match: UNKNOWN, image_alt_match: UNKNOWN};
  }
  const target = actual.nodes.filter(row => row.mediaContentType === 'IMAGE');
  const sameLength = expected.length === target.length;
  const identity = (row, current) => row.id ? field(row.id, current.id)
    : row.originalSource && row.originalSource === current.image?.url ? 'matched' : UNKNOWN;
  return {
    image_count_match: checked(sameLength),
    image_ready_match: expected.length > target.length ? 'missing' : checked(target.every(row => row.status === 'READY')),
    image_identity_match: sameLength ? summarize(expected.map((row, i) => identity(row, target[i]))) : UNKNOWN,
    image_alt_match: sameLength ? summarize(expected.map((row, i) => field(row.alt || '', target[i].alt === null ? '' : target[i].alt))) : UNKNOWN,
  };
}

function sameOptions(expected, actual) {
  const definition = (options, key) => options?.map(option => [option.position, option.name, option[key]?.map(value => value.name)]).sort((a, b) => a[0] - b[0]);
  return Array.isArray(expected) && Array.isArray(actual) ? checked(sameJson(definition(expected, 'values'), definition(actual, 'optionValues'))) : UNKNOWN;
}

function publication(status, product) {
  if (status === 'publish') return field(true, product.publishedOnlineStore);
  if (['draft', 'pending', 'private'].includes(status)) return field(false, product.publishedOnlineStore);
  return UNSUPPORTED;
}

function productFields(source, target, shop) {
  const {raw = {}, expected} = source;
  const incomplete = incompleteVariants(source);
  const seo = expected?.seo ?? sourceSeo(raw);
  const vendor = expected?.vendor ?? (Array.isArray(raw.brands) ? decodeTitleEntities(text(raw.brands[0]?.name)) : undefined);
  const tags = expected?.tags ?? (Array.isArray(raw.tags) ? raw.tags.map(row => text(row.name)).filter(Boolean) : undefined);
  const targetStatus = {publish: 'ACTIVE', draft: 'DRAFT', pending: 'DRAFT', private: 'DRAFT'}[raw.status];
  const meta = key => expected ? metadata(expected.metafields, target.metafields, key) : incomplete ? UNKNOWN : UNSUPPORTED;
  return {
    handle_match: field(expected?.handle ?? raw.slug, target.handle),
    title_match: field(expected?.title ?? raw.name, target.title),
    description_match: field(expected?.descriptionHtml ?? (typeof raw.description === 'string' || typeof raw.short_description === 'string' ? descriptionHtml(raw.description || raw.short_description) : undefined), target.descriptionHtml),
    vendor_match: field(vendor, vendor === '' && target.vendor === shop.name ? '' : target.vendor),
    product_type_match: field(expected?.productType ?? (Array.isArray(raw.categories) ? text(raw.categories[0]?.name) : undefined), target.productType),
    tags_match: tags && Array.isArray(target.tags) ? checked(sameJson(sorted(tags), sorted(target.tags))) : UNKNOWN,
    seo_title_match: seo?.title === undefined ? NA : field(seo.title, target.seo?.title),
    seo_description_match: seo?.description === undefined ? NA : field(seo.description, target.seo?.description),
    product_status_match: targetStatus ? field(targetStatus, target.status) : UNSUPPORTED,
    publication_match: publication(raw.status, target),
    options_match: incomplete ? UNKNOWN : expected ? sameOptions(expected.productOptions, target.options) : UNSUPPORTED,
    variant_count_match: incomplete ? UNKNOWN
      : ['simple', 'variable'].includes(raw.type) || expected ? field(source.variants.length, target.variants.length) : UNSUPPORTED,
    short_description_match: meta('short_description'),
    attributes_match: meta('attributes'),
    google_attributes_match: meta('google_product_attributes'),
    ...images(expected && !incomplete ? expected.files || [] : null, target.media),
  };
}

function variantFields(source, target, context, parent) {
  const {raw = {}, stock = {}, expected} = source;
  const sourceItem = expected?.inventoryItem, item = target.inventoryItem, weight = sourceItem?.measurement?.weight;
  const nativeWeight = item?.measurement?.weight, cost = sourceItem?.cost;
  const sourceTuple = sourceOption(source), targetTuple = shopifyOption(target);
  const expectedBarcode = sourceBarcode(source);
  const actualBarcode = target.barcode === undefined ? undefined : target.barcode || '';
  const allBarcodes = new Set([text(target.barcode), ...listedBarcodes(target)].filter(Boolean));
  const availability = {instock: true, onbackorder: true, outofstock: false}[stock.status];
  const listed = parent.raw?.status === 'publish' && (!raw.status || raw.status === 'publish');
  const meta = key => metadata(expected?.metafields, target.metafields, key);
  const available = context.inventory?.get(item?.id);
  const sourceWeight = raw.weight || parent.raw?.weight;
  const sourceDimensions = Object.values(raw.dimensions || {}).some(Boolean) || Object.values(parent.raw?.dimensions || {}).some(Boolean);
  return {
    sku_match: field(raw.sku ?? sourceItem?.sku ?? '', target.sku === undefined ? undefined : target.sku ?? ''),
    barcode_match: field(expectedBarcode, actualBarcode),
    barcodes_match: target.barcodes?.pageInfo?.hasNextPage === false
      ? checked(expectedBarcode ? allBarcodes.size === 1 && allBarcodes.has(expectedBarcode) : allBarcodes.size === 0) : UNKNOWN,
    options_match: sourceTuple && targetTuple ? checked(sourceTuple === targetTuple) : source.unsupported ? UNSUPPORTED : UNKNOWN,
    price_match: expected ? money(expected.price, target.price, context.sameCurrency) : UNSUPPORTED,
    compare_at_match: expected ? money(expected.compareAtPrice ?? null, target.compareAtPrice, context.sameCurrency) : UNSUPPORTED,
    cost_match: cost === undefined ? NA : money(cost, item?.unitCost?.amount ?? (item?.unitCost === null ? null : undefined), context.sameCurrency && (!item?.unitCost || item.unitCost.currencyCode === context.shop.currencyCode)),
    taxable_match: field(expected?.taxable, target.taxable),
    shipping_match: field(sourceItem?.requiresShipping, item?.requiresShipping),
    tracking_match: stock.tracked == null ? stock.unsupported ? UNSUPPORTED : UNKNOWN : field(stock.tracked, item?.tracked),
    backorder_match: field(stock.policy, target.inventoryPolicy),
    availability_match: listed ? field(availability, target.availableForSale) : UNKNOWN,
    available_quantity_match: stock.tracked === false ? NA : stock.unsupported ? UNSUPPORTED
      : !context.location || item?.tracked !== true || !Number.isSafeInteger(stock.quantity) || available === undefined ? UNKNOWN : field(stock.quantity, available),
    weight_match: weight ? !nativeWeight ? nativeWeight === null ? 'missing' : UNKNOWN
      : checked(weight.unit === nativeWeight.unit && Number(weight.value) === Number(nativeWeight.value)) : sourceWeight ? UNKNOWN : NA,
    dimensions_match: sourceDimensions && meta('dimensions') === NA ? UNKNOWN : meta('dimensions'),
    shipping_class_match: meta('shipping_class'),
    tax_class_match: meta('tax_class'),
    google_attributes_match: meta('google_product_attributes'),
    ...images(expected ? expected.file ? [expected.file] : [] : null, target.media),
  };
}

function variantEvidence(source, target, identifiers) {
  const owners = (map, keys) => [...new Set(keys.filter(Boolean))].map(key => map?.get(key) || []);
  const skuGroups = owners(identifiers?.skus, [skuKey(sourceSku(source || {})), skuKey(target?.sku)]);
  const barcodeGroups = owners(identifiers?.barcodes, [sourceBarcode(source || {}), text(target?.barcode), ...listedBarcodes(target)]);
  const variantIds = groups => ids(groups.flatMap(group => group.map(row => row.variantId)));
  const duplicates = groups => groups.filter(group => new Set(group.map(row => row.variantId)).size > 1);
  return {
    sku_candidate_ids: variantIds(skuGroups),
    barcode_candidate_ids: variantIds(barcodeGroups),
    duplicate_sku_variant_ids: variantIds(duplicates(skuGroups)),
    duplicate_barcode_variant_ids: variantIds(duplicates(barcodeGroups)),
  };
}

const productRow = (source, target, ownership) => ({
  record: 'product', ownership,
  source_product_id: source?.id ?? '', shopify_product_id: target?.id ?? '',
  source_status: source?.raw?.status ?? '', shopify_status: target?.status ?? '',
  shopify_published_at: target?.publishedAt ?? '',
  shopify_online_store_published: target?.publishedOnlineStore ?? '',
  source_variation_evidence: source?.variationEvidence ?? '', source_variation_issue: source?.variationIssue ?? '',
  source_variant_count: incompleteVariants(source) ? '' : source?.variants?.length ?? '',
  shopify_variant_count: target?.variants?.length ?? '',
  shopify_video_count: list(target?.media?.nodes).filter(row => ['VIDEO', 'EXTERNAL_VIDEO'].includes(row.mediaContentType)).length,
});

const variantRow = (source, target, parent, product, ownership) => ({
  record: 'variant', ownership,
  source_product_id: parent?.id ?? '', source_variant_id: source?.id ?? '',
  shopify_product_id: product?.id ?? '', shopify_variant_id: target?.id ?? '',
  source_status: source?.raw?.status ?? '', source_stock_status: source?.stock?.status ?? '',
  source_variation_evidence: parent?.variationEvidence ?? '',
});

/** Compare complete read-only snapshots without treating handles, timestamps or shared identifiers as ownership. */
export function compareCatalogAudit(source, destination, {location = destination.location || '', stop = () => false} = {}) {
  const {shop, products, identifiers, inventory} = destination, rows = [], pairedProducts = new Set();
  const markers = index(products, marker), handles = index(products, row => row.handle);
  const sourceHandles = index(source.products, row => row.raw?.slug);
  // Uniqueness in observed Woo rows supports review, while only the native marker establishes ownership.
  const sourceSkus = index(source.products.flatMap(row => row.variants), row => skuKey(sourceSku(row)));
  const targetById = new Map(products.map(row => [row.id, row]));
  const sourceIds = new Set(source.products.map(row => JSON.stringify([source.origin, 'woo:' + row.id])));
  const sameCurrency = /^[A-Z]{3}$/.test(source.currency || '') && source.currency === shop.currencyCode && (source.fx === undefined || source.fx === 1);
  const context = {shop, inventory, location: location === destination.location ? location : '', sameCurrency};
  function checkStop() { if (stop()) throw Error('Catalog audit stopped.'); }
  for (const row of source.products) {
    checkStop();
    const incomplete = incompleteVariants(row), sourceVariants = incomplete ? [] : row.variants;
    const key = JSON.stringify([source.origin, 'woo:' + row.id]);
    const owners = markers.get(key) || [], handleCandidates = handles.get(row.expected?.handle ?? row.raw?.slug) || [];
    const candidateIds = new Set(handleCandidates.map(product => product.id));
    for (const variant of sourceVariants) {
      for (const candidate of [...identifiers?.skus?.get(sourceSku(variant).toLowerCase()) || [], ...identifiers?.barcodes?.get(sourceBarcode(variant)) || []]) candidateIds.add(candidate.productId);
    }
    const mapped = owners.length === 1 ? owners[0] : null;
    const candidate = !owners.length && candidateIds.size === 1 && handleCandidates.length === 1 &&
      sourceHandles.get(row.raw?.slug)?.length === 1 ? handleCandidates[0] : null;
    const legacy = candidate && legacyPairs(row, candidate, sourceSkus, identifiers);
    const target = mapped || (legacy ? candidate : null);
    const ownership = mapped ? 'matched' : owners.length > 1 || candidateIds.size > 1 ? 'ambiguous' : candidateIds.size ? UNKNOWN : 'missing';
    const authority = mapped ? 'source_marker' : legacy ? 'legacy_candidate' : '';
    const productChecks = target ? productFields(row, target, shop) : {};
    rows.push({
      ...productRow(row, target, ownership),
      comparison_authority: authority,
      match: legacy ? 'provisional' : mapped ? summarize({...productChecks, supported: row.unsupported ? UNSUPPORTED : NA}) : ownership,
      source_support: row.unsupported ? UNSUPPORTED : 'supported',
      source_issue: row.unsupported || '',
      marker_candidate_ids: ids(owners.map(product => product.id)),
      legacy_handle_candidate_ids: ids(handleCandidates.filter(product => product !== mapped).map(product => product.id)),
      identifier_candidate_product_ids: ids([...candidateIds].filter(id => id !== mapped?.id)),
      mapped_neighbor_product_ids: ids([...candidateIds].filter(id => id !== target?.id && marker(targetById.get(id) || {}))),
      ...(legacy ? provisional(productChecks) : productChecks),
    });
    if (target) pairedProducts.add(target.id);
    const {pairs, ambiguous} = legacy || pairVariants(sourceVariants, target?.variants || []);
    const used = new Set();
    for (const variant of sourceVariants) {
      checkStop();
      const pair = pairs.get(variant.id), actual = pair.candidate;
      const checks = actual ? variantFields(variant, actual, context, row) : {};
      if (actual) used.add(actual.id);
      rows.push({
        ...variantRow(variant, actual, row, target, ownership),
        comparison_authority: authority,
        match: legacy ? 'provisional' : actual ? summarize({...checks, supported: variant.unsupported ? UNSUPPORTED : NA}) : target ? pair.state : ownership,
        pairing: actual ? pair.method : target ? pair.state : '',
        pairing_candidate_ids: ids([...pair.hits].map(candidate => candidate.id)),
        source_support: variant.unsupported ? UNSUPPORTED : 'supported',
        source_issue: variant.unsupported || variant.stock?.unsupported || '',
        ...variantEvidence(variant, actual, identifiers),
        ...(legacy ? provisional(checks) : checks),
      });
    }
    for (const variant of target?.variants || []) {
      checkStop();
      if (used.has(variant.id)) continue;
      const state = incomplete ? UNKNOWN : ambiguous.has(variant.id) ? 'ambiguous' : 'missing_in_source';
      rows.push({...variantRow(null, variant, row, target, ownership), comparison_authority: authority, match: state, pairing: state, ...variantEvidence(null, variant, identifiers)});
    }
  }
  for (const target of products) {
    checkStop();
    if (pairedProducts.has(target.id)) continue;
    const key = marker(target), identity = key && JSON.parse(key);
    const sourceOwned = identity && identity[0] === source.origin && /^woo:[1-9]\d*$/.test(identity[1]);
    const state = sourceOwned ? sourceIds.has(key) ? 'ambiguous' : 'missing_in_source' : UNKNOWN;
    rows.push({...productRow(null, target, state), match: state, claimed_source_product_id: sourceOwned ? identity[1].slice(4) : ''});
    for (const variant of target.variants) {
      checkStop();
      rows.push({...variantRow(null, variant, null, target, state), match: state, ...variantEvidence(null, variant, identifiers)});
    }
  }
  return rows;
}
