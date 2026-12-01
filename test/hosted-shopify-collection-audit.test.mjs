import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {readShopifyCollections} from '../shopify-hosted/extensions/catalog-audit/src/shopify-collection-audit.js';

const gid = (type, id) => `gid://shopify/${type}/${id}`;
const shop = {id: gid('Shop', 7), myshopifyDomain: 'collection-audit.myshopify.com', name: 'Collections', currencyCode: 'BDT'};
const stamp = '2026-11-29T08:00:00Z';
const exact = count => ({count, precision: 'EXACT'});
const targets = [
  {__typename: 'CollectionConditionsSource', targetType: 'PRODUCTS', inclusion: {conditions: []}, exclusion: null},
  {__typename: 'CollectionConditionsSource', targetType: 'PRODUCTS', inclusion: {conditions: [{__typename: 'CollectionSourceInclusionConditionProductTag'}]}, exclusion: null},
  {__typename: 'CollectionSubCollectionsSource', collections: [{id: gid('Collection', 3)}]},
];

function row(number, {size = 0, published = false, sources = [], ruleSet = null} = {}) {
  return {
    id: gid('Collection', number), handle: `collection-${number}`, title: `Collection ${number}`,
    descriptionHtml: '<p>Example</p>', updatedAt: stamp, templateSuffix: null, sortOrder: 'MANUAL',
    image: {id: gid('Image', 2), url: 'https://cdn.shopify.com/item.png', altText: 'Example'},
    seo: {title: 'SEO title', description: 'SEO description'},
    metafield: {value: JSON.stringify(['https://source.example.com', 'woo:category:' + number])},
    sources, ruleSet, productsCount: exact(size), published,
    members: Array.from({length: size}, (_, i) => ({id: gid('Product', i + 1)})),
  };
}

function fixture(rows, alter = data => data) {
  const calls = [];
  const page = (nodes, first, offset = 0) => {
    const end = Math.min(nodes.length, offset + first);
    return {nodes: nodes.slice(offset, end), pageInfo: {hasNextPage: end < nodes.length, endCursor: String(end)}};
  };
  const query = async (document, variables) => {
    const [operation] = parse(document).definitions;
    assert.equal(operation.operation, 'query');
    const name = operation.name.value;
    calls.push({name, variables});
    let data;
    if (name === 'StoreCloneCollectionCounts') {
      const published = rows.filter(row => row.published).length;
      data = {collectionsCount: exact(rows.length), onlinePublished: exact(published), onlineUnpublished: exact(rows.length - published)};
    } else if (name === 'StoreCloneCollectionMembers') {
      const record = rows.find(row => row.id === variables.id);
      data = {collection: {id: record.id, updatedAt: record.updatedAt, productsCount: record.productsCount,
        products: page(record.members, variables.first, Number(variables.after))}};
    } else {
      const {first, members, filter} = variables;
      const start = BigInt(/id:>(\d+)$/.exec(filter || '')?.[1] ?? 0);
      const publication = /published_status:(published|unpublished)/.exec(filter || '')?.[1];
      assert.ok(['StoreCloneCollectionCensus', 'StoreCloneCollectionPublication'].includes(name));
      assert.equal(name === 'StoreCloneCollectionPublication', !!publication);
      const selected = rows.filter(record => BigInt(record.id.split('/').at(-1)) > start &&
        (!publication || record.published === (publication === 'published')));
      const {nodes, pageInfo} = page(selected, first);
      data = {collections: {nodes: nodes.map(({members: products, published, ...record}) =>
        publication ? {id: record.id, updatedAt: record.updatedAt, productsCount: record.productsCount}
          : {...record, products: page(products, members)}), pageInfo}};
    }
    return alter({shop, ...data}, {name, variables, calls});
  };
  return {query, calls};
}

test('censuses 1,995 collections and reads only the required membership tails', async () => {
  const firstId = 9007199254740990n;
  const rows = Array.from({length: 1995}, (_, i) => row(firstId + BigInt(i), {
    size: i === 16 ? 110 : i % 7, published: i % 3 === 0, sources: targets.slice(i === 4 ? 1 : 0, i === 4 ? 2 : 1),
  }));
  const {query, calls} = fixture(rows);
  const result = await readShopifyCollections(shop.myshopifyDomain, {query});
  assert.deepEqual(result.shop, shop);
  assert.deepEqual(result.counts, {collections: 1995});
  assert.ok(result.collections.every((collection, i) => collection.id === rows[i].id
    && collection.publishedOnlineStore === rows[i].published && collection.products.pageInfo.hasNextPage === false));
  assert.deepEqual(result.collections.map(collection => collection.products.nodes), rows.map(record => record.members));
  assert.deepEqual(result.collections[0].metafield, rows[0].metafield);
  assert.deepEqual(result.collections[0].image, rows[0].image);
  assert.deepEqual(result.collections[0].seo, rows[0].seo);
  assert.equal(result.collections[0].membershipType, 'manual');
  assert.equal(result.collections[4].membershipType, 'automated');
  const census = calls.filter(call => call.name === 'StoreCloneCollectionCensus');
  assert.equal(census.length, 80);
  assert.deepEqual(census[1].variables, {first: 25, members: 6, filter: `id:>${firstId + 24n}`});
  assert.equal(calls.filter(call => call.name === 'StoreCloneCollectionPublication').length, 27);
  assert.deepEqual(calls.filter(call => call.name === 'StoreCloneCollectionMembers').map(call => call.variables), [
    {id: rows[16].id, first: 100, after: '6'}, {id: rows[16].id, first: 100, after: '106'},
  ]);
});

test('distinguishes legacy rules, native subcollections, and unknown rule evidence', async () => {
  const rules = {appliedDisjunctively: true, rules: [{column: 'TAG', relation: 'EQUALS', condition: 'bronzer'}]};
  const {query} = fixture([row(1, {ruleSet: rules}), row(2, {sources: [targets[2]]}), row(3, {sources: [{__typename: 'Unknown'}]})]);
  const {collections} = await readShopifyCollections(shop.myshopifyDomain, {query});
  assert.deepEqual(collections.map(collection => collection.membershipType), ['automated', 'automated', 'unknown']);
  assert.deepEqual(collections[0].ruleSet, rules);
});

test('holds inconsistent collection evidence', async t => {
  const rows = [row(7, {size: 7, published: true}), row(9, {size: 3})];
  for (const [label, alter, error] of [
    ['inexact totals', (d, {name}) => name === 'StoreCloneCollectionCounts' ? {...d, collectionsCount: {count: 2, precision: 'AT_LEAST'}} : d, /exact collection count/],
    ['repeated collection IDs', (d, {name}) => name === 'StoreCloneCollectionCensus' ? {...d, collections: {...d.collections, nodes: [d.collections.nodes[0], d.collections.nodes[0]]}} : d, /ascending order/],
    ['duplicate member across pages', (d, {name}) => name === 'StoreCloneCollectionMembers' ? {...d, collection: {...d.collection, products: {...d.collection.products, nodes: [{id: gid('Product', 6)}]}}} : d, /repeated or unordered/],
    ['partial membership', (d, {name}) => name === 'StoreCloneCollectionCensus' ? {...d, collections: {...d.collections, nodes: d.collections.nodes.map(record => ({...record, products: {...record.products, pageInfo: {hasNextPage: false}}}))}} : d, /membership did not match/],
    ['changed member revision', (d, {name}) => name === 'StoreCloneCollectionMembers' ? {...d, collection: {...d.collection, updatedAt: '2026-11-29T08:00:01Z'}} : d, /membership changed/],
    ['changed publication revision', (d, {name}) => name === 'StoreCloneCollectionPublication' ? {...d, collections: {...d.collections, nodes: d.collections.nodes.map(record => ({...record, updatedAt: '2026-11-29T08:00:01Z'}))}} : d, /publication or revision changed/],
    ['changed shop', (d, {name}) => name === 'StoreCloneCollectionPublication' ? {...d, shop: {...shop, id: gid('Shop', 8)}} : d, /destination changed/],
    ['changed totals', (d, {name, calls}) => name === 'StoreCloneCollectionCounts' && calls.length > 1 ? {...d, collectionsCount: exact(3), onlinePublished: exact(2)} : d, /counts changed/],
  ]) {
    await t.test(label, async () => {
      const {query} = fixture(rows, alter);
      await assert.rejects(readShopifyCollections(shop.myshopifyDomain, {query}), error);
    });
  }
});

test('stops before the next Shopify query when cancellation is requested', async () => {
  const {query, calls} = fixture([row(7)]);
  await assert.rejects(readShopifyCollections(shop.myshopifyDomain, {query, stop: () => calls.length > 0}), /audit stopped/);
  assert.equal(calls.length, 1);
});
