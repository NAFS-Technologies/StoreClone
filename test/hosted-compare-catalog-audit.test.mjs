import assert from 'node:assert/strict';
import test from 'node:test';
import {compareCatalogAudit} from '../shopify-hosted/extensions/catalog-audit/src/compare-catalog-audit.js';

const origin = 'https://source.example';
const stamp = '2026-11-01T01:02:03';
const gid = (type, id) => `gid://shopify/${type}/${id}`;
const location = gid('Location', 7);
const connection = nodes => ({nodes, pageInfo: {hasNextPage: false}});
const metadata = (key, value) => ({namespace: 'woocommerce', key, type: 'json', value});
const marker = id => ({value: JSON.stringify([origin, 'woo:' + id])});
const file = {originalSource: 'https://source.example/rose.jpg', alt: 'Rose'};
const image = (url = file.originalSource) => ({id: gid('MediaImage', 10), mediaContentType: 'IMAGE', status: 'READY', image: {url}, alt: 'Rose'});

function variant(id, shade, sku, quantity = 7) {
  const dimensions = metadata('dimensions', '{"length":1,"width":2,"height":3,"unit":"cm"}');
  return {
    id, parentId: 1, raw: {id, date_modified_gmt: stamp, sku, global_unique_id: '01234'},
    expected: {
      optionValues: [{optionName: 'Color', name: shade}], price: '20.00', compareAtPrice: '25.00', taxable: true,
      barcode: '01234', file, metafields: [dimensions],
      inventoryItem: {sku, requiresShipping: true, cost: '3.10', measurement: {weight: {value: 20, unit: 'GRAMS'}}},
    },
    stock: {tracked: true, quantity, policy: 'DENY', status: 'instock'},
  };
}

function sourceProduct(variants, id = 1, slug = 'rose') {
  return {
    id, sourceId: 'woo:' + id, raw: {id, status: 'publish', type: 'variable', slug, date_modified_gmt: stamp},
    expected: {
      handle: slug, title: 'Rose', descriptionHtml: '<p>Rose</p>', vendor: 'Acme', productType: 'Face', tags: ['pink', 'rose'],
      seo: {title: 'Rose', description: 'Rose formula'}, files: [file],
      productOptions: [{name: 'Color', position: 1, values: variants.filter(row => row.expected).map(row => ({name: row.expected.optionValues[0].name}))}],
    },
    variants,
  };
}

function nativeVariant(id, shade, sku, barcode = '01234') {
  return {
    id: gid('ProductVariant', id), updatedAt: stamp, sku, barcode, selectedOptions: [{name: 'Color', value: shade}],
    price: '20', compareAtPrice: '25.0', taxable: true, inventoryPolicy: 'DENY', availableForSale: true,
    inventoryItem: {id: gid('InventoryItem', id), tracked: true, requiresShipping: true, unitCost: {amount: '3.1', currencyCode: 'BDT'}, measurement: {weight: {value: 20, unit: 'GRAMS'}}},
    barcodes: connection(barcode ? [{value: barcode}] : []), media: connection([image()]),
    metafields: connection([metadata('woocommerce.dimensions', '{"width":2,"unit":"cm","height":3,"length":1}')]),
  };
}

function nativeProduct(id, variants, {handle = 'rose', identity = marker(1)} = {}) {
  return {
    id: gid('Product', id), updatedAt: stamp, handle, metafield: identity, status: 'ACTIVE', publishedAt: stamp,
    title: 'Rose', descriptionHtml: '<p>Rose</p>', vendor: 'Acme', productType: 'Face', tags: ['rose', 'pink'],
    seo: {title: 'Rose', description: 'Rose formula'}, media: connection([image()]), metafields: connection([]),
    options: [{name: 'Color', position: 1, optionValues: variants.map(row => ({name: row.selectedOptions[0].value}))}],
    variants,
  };
}

function destination(products, currencyCode = 'BDT') {
  const skus = new Map(), barcodes = new Map(), inventory = new Map();
  const add = (index, value, product, variant) => {
    if (!value) return;
    if (!index.has(value)) index.set(value, []);
    index.get(value).push({productId: product.id, variantId: variant.id});
  };
  for (const product of products) for (const variant of product.variants) {
    add(skus, variant.sku?.toLowerCase(), product, variant);
    for (const barcode of new Set([variant.barcode, ...variant.barcodes.nodes.map(row => row.value)])) add(barcodes, barcode, product, variant);
    inventory.set(variant.inventoryItem.id, 7);
  }
  return {shop: {currencyCode, name: 'Shop'}, products, location, inventory, identifiers: {skus, barcodes}};
}
const source = (products, currency = 'BDT', fx = 1) => ({origin, currency, fx, products});
const findVariant = (rows, sourceId) => rows.find(row => row.record === 'variant' && row.source_variant_id === sourceId);

test('reads effective stock and option changes with identical source timestamps', () => {
  const expected = sourceProduct([variant(11, 'Pink', 'ROSE-1')]);
  const current = nativeProduct(101, [nativeVariant(111, 'Pink', 'ROSE-1')]);
  const target = destination([current]);
  let [product, child] = compareCatalogAudit(source([expected]), target);
  assert.equal(product.match, 'matched');
  assert.equal(child.match, 'matched');
  assert.equal(child.pairing, 'options_and_sku');
  assert.equal(child.dimensions_match, 'matched');
  const revised = sourceProduct([variant(11, 'Pale pink', 'ROSE-1', 9)]);
  assert.equal(revised.raw.date_modified_gmt, expected.raw.date_modified_gmt);
  assert.equal(revised.variants[0].raw.date_modified_gmt, expected.variants[0].raw.date_modified_gmt);
  [product, child] = compareCatalogAudit(source([revised]), target);
  assert.equal(product.options_match, 'different');
  assert.equal(child.pairing, 'sku');
  assert.equal(child.shopify_variant_id, current.variants[0].id);
  assert.equal(child.options_match, 'different');
  assert.equal(child.available_quantity_match, 'different');
  assert.equal(child.price_match, 'matched');
  assert.equal(child.shipping_match, 'matched');
});

test('option-only pairing reports SKU changes and preserves genuine cross-product evidence', () => {
  const expected = sourceProduct([variant(11, 'Pink', 'OLD')]);
  const main = nativeProduct(101, [nativeVariant(111, 'Pink', 'NEW')], {handle: 'new-rose'});
  const neighbor = nativeProduct(102, [nativeVariant(112, 'Pink', 'OLD')], {identity: marker(2)});
  neighbor.variants[0].barcodes.nodes.push({value: 'secondary'});
  main.variants[0].barcodes.nodes.push({value: 'secondary'});
  const [product, child] = compareCatalogAudit(source([expected]), destination([main, neighbor]));
  assert.equal(product.ownership, 'matched');
  assert.equal(product.shopify_product_id, main.id);
  assert.equal(product.legacy_handle_candidate_ids, neighbor.id);
  assert.equal(product.mapped_neighbor_product_ids, neighbor.id);
  assert.equal(child.pairing, 'options');
  assert.equal(child.sku_match, 'different');
  assert.equal(child.sku_candidate_ids, [main.variants[0].id, neighbor.variants[0].id].join(' '));
  assert.equal(child.duplicate_sku_variant_ids, '');
  assert.equal(child.duplicate_barcode_variant_ids, [main.variants[0].id, neighbor.variants[0].id].join(' '));
  assert.equal(child.barcodes_match, 'different');
});

test('same-handle candidates never establish ownership, even if title and SKU match', () => {
  const expected = sourceProduct([variant(11, 'Pink', 'ROSE-1')]);
  for (const identity of [null, marker(2), {value: JSON.stringify(['https://different.example', 'woo:1'])}]) {
    const existing = nativeProduct(101, [nativeVariant(111, 'Pink', 'ROSE-1')], {identity});
    const rows = compareCatalogAudit(source([expected]), destination([existing]));
    assert.equal(rows[0].match, 'unverified');
    assert.equal(rows[0].shopify_product_id, '');
    assert.equal(rows[0].legacy_handle_candidate_ids, existing.id);
    assert.equal(rows[1].shopify_variant_id, '');
  }
});

test('duplicate parent markers and swapped variant keys never claim Shopify IDs', () => {
  const expected = sourceProduct([variant(11, 'Pink', 'ROSE-1'), variant(22, 'Deep', 'ROSE-2')]);
  const main = nativeProduct(101, [nativeVariant(111, 'Pink', 'ROSE-2'), nativeVariant(122, 'Deep', 'ROSE-1')]);
  const swapped = compareCatalogAudit(source([expected]), destination([main]));
  assert.equal(findVariant(swapped, 11).match, 'ambiguous');
  assert.equal(findVariant(swapped, 11).shopify_variant_id, '');
  assert.equal(findVariant(swapped, 22).match, 'ambiguous');
  assert.equal(swapped.filter(row => row.shopify_variant_id).every(row => row.match === 'ambiguous'), true);
  const duplicate = nativeProduct(102, [nativeVariant(123, 'Pink', 'ROSE-1')], {handle: 'duplicate'});
  const duplicateRows = compareCatalogAudit(source([expected]), destination([main, duplicate]));
  assert.equal(duplicateRows[0].ownership, 'ambiguous');
  assert.equal(duplicateRows[0].marker_candidate_ids, [main.id, duplicate.id].join(' '));
  assert.equal(duplicateRows[0].shopify_product_id, '');
});

test('missing or unsupported fields, cross-currency money and location scope remain explicit', () => {
  const raw = variant(11, 'Pink', 'ROSE-1');
  raw.stock = {tracked: null, quantity: null, status: 'instock', policy: 'DENY', unsupported: 'Shared parent stock'};
  const parent = sourceProduct([raw, {...variant(22, 'Deep', 'ROSE-2'), unsupported: 'Wildcard option', expected: null}]);
  const native = nativeVariant(111, 'Pink', 'ROSE-1', null);
  native.media = connection([image('https://cdn.shopify.com/rose.jpg')]);
  const current = nativeProduct(101, [native]);
  const target = destination([current], 'USD');
  const rows = compareCatalogAudit(source([parent]), target, {location: gid('Location', 8)});
  const child = findVariant(rows, 11);
  for (const key of ['price_match', 'compare_at_match', 'cost_match', 'image_identity_match']) assert.equal(child[key], 'unverified');
  for (const key of ['tracking_match', 'available_quantity_match']) assert.equal(child[key], 'unsupported');
  assert.equal(child.image_alt_match, 'matched');
  assert.equal(child.image_count_match, 'matched');
  assert.equal(child.taxable_match, 'matched');
  assert.equal(findVariant(rows, 22).match, 'unsupported');
  const measurable = sourceProduct([variant(11, 'Pink', 'ROSE-1')]);
  const measured = compareCatalogAudit(source([measurable]), destination([current]), {location: gid('Location', 8)});
  assert.equal(findVariant(measured, 11).available_quantity_match, 'unverified');
  assert.equal(findVariant(measured, 11).price_match, 'matched');
});

test('includes source-only and destination-only IDs without calling a record a verified match', () => {
  const expected = sourceProduct([variant(11, 'Pink', 'ROSE-1')]);
  const existing = nativeProduct(105, [nativeVariant(115, 'Red', 'OTHER', '67890')], {handle: 'deleted', identity: marker(5)});
  const rows = compareCatalogAudit(source([expected]), destination([existing]));
  assert.equal(rows.length, 4);
  assert.equal(rows[0].match, 'missing');
  assert.equal(rows[1].match, 'missing');
  assert.equal(rows[2].shopify_product_id, existing.id);
  assert.equal(rows[2].claimed_source_product_id, '5');
  assert.equal(rows[2].match, 'missing_in_source');
  assert.equal(rows[3].match, 'missing_in_source');
  assert.throws(() => compareCatalogAudit(source([expected]), destination([existing]), {stop: () => true}), /audit stopped/i);
});

test('an incomplete Woo parent verifies independent fields and leaves every native child unverified', () => {
  const unavailable = sourceProduct([variant(11, 'Pink', 'ROSE-1')]);
  Object.assign(unavailable, {
    variationEvidence: 'unverified', variationIssue: 'WooCommerce variations could not be verified.', variants: [], expected: null,
  });
  Object.assign(unavailable.raw, {
    name: 'Rose', description: '<p>Rose</p>', brands: [{name: 'Acme'}], categories: [{name: 'Face'}],
    tags: [{name: 'rose'}, {name: 'pink'}],
  });
  const native = nativeProduct(101, [nativeVariant(111, 'Pink', 'ROSE-1')]);
  const complete = sourceProduct([variant(22, 'Deep', 'OTHER')], 2, 'other');
  complete.variationEvidence = 'verified';
  const neighbor = nativeProduct(202, [nativeVariant(222, 'Deep', 'OTHER')], {handle: 'other', identity: marker(2)});
  const [product, child, neighborProduct, neighborChild] = compareCatalogAudit(source([unavailable, complete]), destination([native, neighbor]));
  assert.equal(product.ownership, 'matched');
  assert.equal(product.match, 'unverified');
  for (const key of ['title_match', 'description_match', 'vendor_match', 'product_type_match', 'tags_match', 'publication_match']) assert.equal(product[key], 'matched');
  for (const key of ['options_match', 'variant_count_match', 'image_count_match']) assert.equal(product[key], 'unverified');
  assert.equal(product.source_variant_count, '');
  assert.equal(product.shopify_variant_count, 1);
  assert.equal(product.source_variation_evidence, 'unverified');
  assert.equal(product.source_variation_issue, unavailable.variationIssue);
  assert.equal(child.source_variant_id, '');
  assert.equal(child.shopify_variant_id, native.variants[0].id);
  assert.equal(child.pairing, 'unverified');
  assert.equal(child.match, 'unverified');
  assert.equal(neighborProduct.source_variant_count, 1);
  assert.equal(neighborProduct.variant_count_match, 'matched');
  assert.equal(neighborChild.shopify_variant_id, neighbor.variants[0].id);
  assert.equal(neighborChild.price_match, 'matched');
});
