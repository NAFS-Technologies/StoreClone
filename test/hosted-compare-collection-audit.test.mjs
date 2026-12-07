import assert from 'node:assert/strict';
import test from 'node:test';
import {catalogAuditFiles} from '../shopify-hosted/extensions/catalog-audit/src/catalog-audit-export.js';
import {compareCollectionAudit} from '../shopify-hosted/extensions/catalog-audit/src/compare-collection-audit.js';

const origin = 'https://woo.example';
const gid = (type, id) => `gid://shopify/${type}/${id}`;
const shop = {id: gid('Shop', 1), myshopifyDomain: 'target.myshopify.com', currencyCode: 'BDT'};
const marker = (sourceId, host = origin) => ({value: JSON.stringify([host, sourceId])});
const sourceMember = (id, status = 'publish', catalogVisibility = 'visible') => ({sourceId: 'woo:' + id, status, catalogVisibility});
const wooProduct = (id, status = 'publish', handle = 'product-' + id) => ({id, raw: {status, slug: handle}});
const nativeProduct = (id, sourceId, handle = 'native-product-' + id) => ({
  id: gid('Product', id), handle, status: 'ACTIVE', metafield: sourceId ? marker('woo:' + sourceId) : null,
});
function sourceCollection(id, members, overrides = {}) {
  const kind = overrides.kind || 'category';
  return {
    id, kind, sourceId: `woo:${kind}:${id}`, members, termEvidence: 'verified', membershipEvidence: 'verified',
    inMigrationScope: true, publication: 'unverified', imageEvidence: 'absent',
    expected: {handle: 'collection-' + id, title: 'Collection ' + id, descriptionHtml: '<p>Collection</p>'},
    ...overrides,
  };
}
function nativeCollection(id, sourceId, members, overrides = {}) {
  const handle = 'collection-' + sourceId;
  return {
    id: gid('Collection', id), handle, title: 'Collection ' + sourceId, descriptionHtml: '<p>Collection</p>',
    seo: {title: null, description: null}, image: null, publishedOnlineStore: true, sortOrder: 'BEST_SELLING', ruleSet: null, membershipType: 'manual',
    metafield: marker('woo:category:' + sourceId),
    productsCount: {count: members.length, precision: 'EXACT'},
    products: {nodes: members.map(id => ({id})), pageInfo: {hasNextPage: false}},
    ...overrides,
  };
}
const compare = ({source, destination = [], wooProducts = [], nativeProducts = [], options, coverage}) =>
  compareCollectionAudit({origin, collections: source, coverage: coverage || {category: {terms: 'verified'}, brand: {terms: 'verified'}}},
    {shop, collections: destination}, {origin, products: wooProducts}, {shop, products: nativeProducts}, options);

test('exports hierarchy fields from verified WooCommerce terms', () => {
  const fields = ['source_collection_parent_term_id', 'source_collection_term_slug', 'source_collection_term_name'];
  const rows = compare({
    source: [
      sourceCollection(1, [], {raw: {parent: 0, slug: 'face', name: 'Face &amp; Body'}}),
      sourceCollection(2, [], {raw: {parent: 1, slug: 'bronzer', name: 'Bronzer'}}),
      sourceCollection(3, [], {raw: {slug: 'no-parent', name: 'No parent supplied'}}),
      sourceCollection(4, [], {termEvidence: 'product-reference', raw: {parent: 1, slug: 'fallback', name: 'Fallback'}}),
      sourceCollection(5, [], {kind: 'brand', raw: {parent: 1, slug: 'maker', name: 'Maker'}}),
    ],
    destination: [nativeCollection(110, 10, [])],
  });

  assert.deepEqual(rows.map(row => fields.map(field => row[field])), [
    [0, 'face', 'Face &amp; Body'],
    [1, 'bronzer', 'Bronzer'],
    ['', 'no-parent', 'No parent supplied'],
    ['', '', ''],
    ['', 'maker', 'Maker'],
    ['', '', ''],
  ]);

  const [{csv}] = catalogAuditFiles(rows);
  const [header, root] = csv.split('\r\n');
  assert.ok(fields.every(field => header.split(',').includes(field)));
  assert.match(root, /"0","face","Face &amp; Body"/);
});

test('matches published membership independently while preserving private or hidden source products', () => {
  const source = sourceCollection(1, [sourceMember(1), sourceMember(2, 'private'), sourceMember(3, 'publish', 'hidden')]);
  const products = [nativeProduct(11, 1), nativeProduct(13, 3)];
  const current = nativeCollection(101, 1, products.map(row => row.id));
  const [row, published, withheld, hidden] = compare({
    source: [source], destination: [current], wooProducts: [wooProduct(1), wooProduct(2, 'private'), wooProduct(3)], nativeProducts: products,
  });
  assert.deepEqual([row.ownership, row.match, row.membership_match, row.member_count_match], Array(4).fill('matched'));
  assert.equal(row.publication_match, 'unverified');
  assert.equal(row.source_member_count, 3);
  assert.equal(row.source_published_member_count, 2);
  assert.equal(row.source_private_member_count, 1);
  assert.equal(row.matched_member_count, 2);
  assert.equal(row.private_member_present_count, 0);
  assert.equal(published.match, 'matched');
  assert.equal(withheld.match, 'not_applicable');
  assert.equal(withheld.source_status, 'private');
  assert.equal(hidden.match, 'matched');
  assert.equal(hidden.source_catalog_visibility, 'hidden');
});

test('separates missing, extra, private, unmapped and ambiguous membership evidence', () => {
  const source = sourceCollection(1, [sourceMember(1), sourceMember(2), sourceMember(3, 'private'), sourceMember(4), sourceMember(5)]);
  const [one, two, privateProduct, legacy, duplicate, otherDuplicate, extra, unowned] = [
    nativeProduct(11, 1), nativeProduct(12, 2), nativeProduct(13, 3), nativeProduct(14, null, 'product-4'),
    nativeProduct(15, 5), nativeProduct(16, 5), nativeProduct(17, 6), nativeProduct(18, null),
  ];
  const current = nativeCollection(101, 1, [one, privateProduct, extra, unowned, duplicate].map(row => row.id));
  const rows = compare({
    source: [source], destination: [current],
    wooProducts: [wooProduct(1), wooProduct(2), wooProduct(3, 'private'), wooProduct(4), wooProduct(5), wooProduct(6)],
    nativeProducts: [one, two, privateProduct, legacy, duplicate, otherDuplicate, extra, unowned],
  });
  const row = rows[0], membership = rows.slice(1);
  assert.equal(row.member_count_match, 'different');
  assert.equal(row.membership_match, 'different');
  assert.equal(row.matched_member_count, 1);
  assert.equal(row.missing_member_count, 1);
  assert.equal(row.extra_member_count, 1);
  assert.equal(row.private_member_present_count, 1);
  assert.equal(row.unmapped_source_member_count, 1);
  assert.equal(row.unmapped_shopify_member_count, 1);
  assert.equal(row.ambiguous_source_member_count, 1);
  assert.equal(row.ambiguous_shopify_member_count, 1);
  const bySource = id => membership.find(item => item.source_product_id === String(id));
  assert.equal(bySource(2).shopify_product_id, two.id);
  assert.equal(bySource(2).match, 'missing');
  assert.equal(bySource(3).match, 'nonpublic_present');
  assert.equal(bySource(4).match, 'unmapped');
  assert.equal(bySource(4).legacy_handle_candidate_ids, legacy.id);
  assert.equal(bySource(5).match, 'ambiguous');
  assert.equal(bySource(5).shopify_product_id, '');
  assert.equal(bySource(6).match, 'extra');
});

test('equal collection counts do not hide a missing and an extra member', () => {
  const [expected, unexpected] = [nativeProduct(11, 1), nativeProduct(12, 2)];
  const [row] = compare({
    source: [sourceCollection(1, [sourceMember(1)])],
    destination: [nativeCollection(101, 1, [unexpected.id])],
    wooProducts: [wooProduct(1), wooProduct(2)], nativeProducts: [expected, unexpected],
  });
  assert.equal(row.member_count_match, 'matched');
  assert.equal(row.membership_match, 'different');
  assert.equal(row.missing_member_count, 1);
  assert.equal(row.extra_member_count, 1);
});

test('date-independent collection field checks retain automatic rules and rehosted image uncertainty', () => {
  const row = sourceCollection(1, [], {imageEvidence: 'present'});
  row.expected.image = {src: 'https://woo.example/photo.png', altText: 'Rose'};
  row.expected.seo = {title: 'SEO Rose', description: 'Details'};
  const current = nativeCollection(101, 1, [], {
    title: 'Changed', ruleSet: null, membershipType: 'automated',
    seo: {title: 'SEO Rose', description: null},
    image: {id: gid('Image', 1), url: 'https://cdn.shopify.com/photo.png', altText: 'Rose'},
  });
  const [result] = compare({source: [row], destination: [current]});
  assert.equal(result.title_match, 'different');
  assert.equal(result.seo_title_match, 'matched');
  assert.equal(result.seo_description_match, 'missing');
  assert.equal(result.image_presence_match, 'matched');
  assert.equal(result.image_alt_match, 'matched');
  assert.equal(result.image_identity_match, 'unverified');
  assert.equal(result.rule_set_match, 'unverified');
  assert.equal(result.shopify_collection_type, 'automatic');
  assert.equal(result.membership_match, 'matched');
  assert.equal(result.match, 'different');
});

test('collection audit accepts Shopify apostrophe serialization in sanitized description text', () => {
  const row = sourceCollection(1, []);
  const current = nativeCollection(101, 1, []);
  row.expected.descriptionHtml = '<strong>Maker&#039;s collection</strong>';
  current.descriptionHtml = "<strong>Maker's collection</strong>";
  const descriptionMatch = () => compare({source: [row], destination: [current]})[0].description_match;
  assert.equal(descriptionMatch(), 'matched');
  current.descriptionHtml = "<em>Maker's collection</em>";
  assert.equal(descriptionMatch(), 'different');
  row.expected.descriptionHtml = '<p title="Maker&#039;s">Collection</p>';
  current.descriptionHtml = '<p title="Maker\'s">Collection</p>';
  assert.equal(descriptionMatch(), 'different');
});

test('handles report only candidate ownership, and authority is scoped to exact origin and kind', () => {
  const category = sourceCollection(1, []);
  const brand = sourceCollection(1, [], {kind: 'brand', inMigrationScope: false, termEvidence: 'verified'});
  const legacy = nativeCollection(101, 1, [], {metafield: marker('woo:category:1', 'https://other.example')});
  const linkedElsewhere = nativeCollection(102, 2, [], {handle: category.expected.handle});
  const results = compare({source: [category], destination: [legacy]});
  assert.equal(results[0].ownership, 'unverified');
  assert.equal(results[0].shopify_collection_id, '');
  assert.equal(results[0].legacy_handle_candidate_ids, legacy.id);
  assert.equal(results[1].source_collection_candidate_ids, 'woo:category:1');
  const neighbors = compare({source: [category], destination: [linkedElsewhere]});
  assert.equal(neighbors[0].mapped_neighbor_collection_ids, linkedElsewhere.id);
  assert.equal(neighbors[1].match, 'missing_in_source');
  assert.equal(neighbors[1].claimed_source_collection_id, 'woo:category:2');
  const duplicate = nativeCollection(103, 1, [], {handle: 'missing-slug'});
  const duplicates = compare({source: [category, brand], destination: [nativeCollection(101, 1, []), duplicate]});
  assert.equal(duplicates[0].ownership, 'ambiguous');
  assert.equal(duplicates[1].ownership, 'unverified');
  assert.equal(duplicates[0].shopify_collection_id, '');
  assert.equal(compare({source: [brand]})[0].match, 'not_applicable');
});

test('incomplete side snapshots keep absence and image claims unverified', () => {
  const row = sourceCollection(1, [sourceMember(1)], {termEvidence: 'product-reference', membershipEvidence: 'unverified', imageEvidence: 'unverified'});
  const product = nativeProduct(11, 1);
  const current = nativeCollection(101, 1, [product.id], {productsCount: {count: 2, precision: 'EXACT'}});
  const [matched, member] = compare({source: [row], destination: [current], wooProducts: [wooProduct(1)], nativeProducts: [product]});
  assert.equal(matched.description_match, 'unverified');
  assert.equal(matched.image_presence_match, 'unverified');
  assert.equal(matched.membership_match, 'unverified');
  assert.equal(matched.shopify_member_count, '');
  assert.equal(matched.missing_member_count, '');
  assert.equal(member.shopify_membership, 'unverified');
  assert.equal(member.source_product_link_match, 'matched');
  const unverified = compare({source: [], destination: [current], coverage: {category: {terms: 'unverified'}}});
  assert.equal(unverified[0].match, 'unverified');
  assert.throws(() => compare({source: [row], options: {stop: () => true}}), /audit stopped/i);
});
