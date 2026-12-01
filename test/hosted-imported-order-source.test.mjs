import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {readImportedOrderReferences} from '../shopify-hosted/extensions/order-audit/src/imported-order-source.js';

const SHOP = {id: 'gid://shopify/Shop/7', myshopifyDomain: 'audit-store.myshopify.com', currencyCode: 'BDT'};
const APP = {id: 'gid://shopify/AppInstallation/3', accessScopes: [{handle: 'read_all_orders'}, {handle: 'write_orders'}]};
const COHORT = 'storeclone-woocommerce';
const MARKER = 'scwoo-' + 'a'.repeat(48);
const OTHER = 'scwoo-' + 'b'.repeat(48);
const STAMP = '2026-12-02T01:05:37Z';
const wooNumber = value => ({key: 'WooCommerce order number', value});
const order = (id, overrides = {}) => ({id: `gid://shopify/Order/${id}`, updatedAt: STAMP, sourceIdentifier: null,
  tags: [COHORT], customAttributes: [wooNumber(String(id))], ...overrides});

function fixture(orders, alter = data => data) {
  const calls = [];
  const query = async (document, variables) => {
    const [operation] = parse(document).definitions;
    assert.equal(operation.operation, 'query');
    assert.equal(variables.filter, `tag:${COHORT}`);
    assert.doesNotMatch(document, /\b(?:email|phone|address|customer)\b/i);
    const name = operation.name.value;
    calls.push({name, ...variables});
    if (name === 'ImportedOrderReferencesCount') {
      assert.match(document, /ordersCount\(limit:null,query:\$filter\)/);
      return alter({shop: SHOP, currentAppInstallation: APP, ordersCount: {count: orders.length, precision: 'EXACT'}}, name, calls);
    }
    assert.equal(name, 'ImportedOrderReferencesPage');
    assert.match(document, /sortKey:ID/);
    const offset = variables.after === null ? 0 : Number(variables.after);
    const nodes = orders.slice(offset, offset + 2);
    return alter({shop: SHOP, orders: {nodes, pageInfo: {
      hasNextPage: offset + nodes.length < orders.length, endCursor: String(offset + nodes.length),
    }}}, name, calls);
  };
  return {query, calls};
}

test('reads the exact tagged cohort across cursor pages and sorts native IDs', async () => {
  const rows = [
    order(9007199254740991n, {sourceIdentifier: MARKER, tags: [COHORT, MARKER], customAttributes: [wooNumber('00321')]}),
    order(9007199254740992n, {tags: [COHORT, OTHER], customAttributes: [wooNumber('123')]}),
    order(9007199254740993n, {customAttributes: [wooNumber('77')]}),
  ];
  const shuffled = [rows[2], rows[0], rows[1]];
  const {query, calls} = fixture(shuffled);
  const result = await readImportedOrderReferences(query, SHOP);
  assert.equal(result.count, 3);
  assert.deepEqual(result.references, rows.map((row, i) => ({shopifyId: row.id,
    tag: [MARKER, OTHER, null][i], number: [321, 123, 77][i], updatedAt: STAMP})));
  assert.deepEqual(calls.filter(call => 'after' in call).map(call => call.after), [null, '2']);
  shuffled.reverse();
  assert.match(await result.verify(), /^[a-f0-9]{64}$/);
  assert.equal(calls.filter(call => call.name === 'ImportedOrderReferencesCount').length, 4);
});

test('keeps ambiguous or malformed rows visible without guessing Woo IDs', async () => {
  const rows = [
    order(10, {sourceIdentifier: MARKER}),
    order(11, {sourceIdentifier: OTHER, tags: [COHORT, MARKER], customAttributes: [wooNumber('77'), wooNumber('77')]}),
    order(12, {tags: [COHORT, OTHER.toUpperCase()], customAttributes: [wooNumber('W-0012')]}),
    order(13, {tags: [COHORT, 'scwoo-invalid'], customAttributes: [{key: 'woocommerce order number', value: '13'}]}),
    order(14, {tags: [], updatedAt: '2026-02-31T07:00:00Z'}),
    order(15, {customAttributes: [wooNumber('9007199254740992')]}),
  ];
  const result = await readImportedOrderReferences(fixture(rows).query, SHOP);
  assert.equal(result.count, 6);
  assert.deepEqual(result.references.map(row => row.tag), [null, null, null, null, null, null]);
  assert.deepEqual(result.references.map(row => row.number), [10, null, null, null, null, null]);
  assert.equal(result.references[4].updatedAt, null);
});

test('fails closed on broken cursor, duplicate IDs, changed scope, or unproven total', async t => {
  for (const [label, alter, message] of [
    ['missing old-order access', data => data.currentAppInstallation ? {...data, currentAppInstallation: {...APP, accessScopes: [{handle: 'read_orders'}]}} : data, /grant access/],
    ['approximate count', data => data.ordersCount ? {...data, ordersCount: {...data.ordersCount, precision: 'AT_LEAST'}} : data, /exact count/],
    ['missing cursor', data => data.orders ? {...data, orders: {...data.orders, pageInfo: {...data.orders.pageInfo, endCursor: null}}} : data, /incomplete/],
    ['repeated cursor', data => data.orders?.pageInfo.hasNextPage ? {...data, orders: {...data.orders, pageInfo: {...data.orders.pageInfo, endCursor: '2'}}} : data, /incomplete/],
    ['duplicate order ID', data => data.orders ? {...data, orders: {...data.orders, nodes: [data.orders.nodes[0], data.orders.nodes[0]]}} : data, /repeated StoreClone-tagged order ID/],
    ['Shopify pagination cap', data => data.ordersCount ? {...data, ordersCount: {...data.ordersCount, count: 25001}} : data, /pagination limit/],
    ['changed Shopify store', data => data.orders ? {...data, shop: {...SHOP, id: 'gid://shopify/Shop/9'}} : data, /destination changed/],
  ]) await t.test(label, async () => {
    const {query} = fixture([10, 11, 12, 13, 14].map(id => order(id)), alter);
    await assert.rejects(readImportedOrderReferences(query, SHOP), message);
  });
});

test('rereads tagged revisions and verifies an empty cohort', async () => {
  const rows = [order(10, {tags: [COHORT, MARKER]})];
  const {query, calls} = fixture(rows);
  const result = await readImportedOrderReferences(query, SHOP);
  rows[0] = {...rows[0], tags: [MARKER, COHORT]};
  await result.verify();
  rows[0] = {...rows[0], customAttributes: [wooNumber('11')]};
  await assert.rejects(result.verify(), /order evidence changed/);
  const before = calls.length;
  await assert.rejects(readImportedOrderReferences(query, SHOP, {stop: () => true}), /audit stopped/);
  assert.equal(calls.length, before);
  const empty = await readImportedOrderReferences(fixture([]).query, SHOP);
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.references, []);
  await empty.verify();
});
