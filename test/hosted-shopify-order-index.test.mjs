import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {loadShopifyOrderIndex} from '../shopify-hosted/extensions/order-audit/src/shopify-order-index.js';

const origin = 'https://woo.example/wp';
const shop = {id: 'gid://shopify/Shop/12', myshopifyDomain: 'audit-store.myshopify.com', currencyCode: 'BDT'};
const stamp = '2018-02-13T00:30:00Z';
const scopes = ['read_all_orders', 'write_orders'];
const fields = (amount, currencyCode = 'BDT') => ({amount, currencyCode});
const money = (amount, currencyCode) => ({shopMoney: fields(amount, currencyCode), presentmentMoney: fields(amount, currencyCode)});
const source = (id, overrides = {}) => ({id, number: `Woo-${id}`, date_created_gmt: stamp.slice(0, -1), total: '153.00', currency: 'BDT', ...overrides});
const order = (id, overrides = {}) => ({
  id: `gid://shopify/Order/${id}`, updatedAt: stamp, name: `#${id}`, sourceIdentifier: null, tags: [], processedAt: stamp,
  totalPriceSet: money('1.00'), currentTotalPriceSet: money('1.00'), ...overrides,
});
const exact = count => ({count, precision: 'EXACT'});

function fixture(orders, alter = data => data) {
  const calls = [];
  const query = async (document, variables) => {
    const [operation] = parse(document).definitions;
    assert.equal(operation.operation, 'query');
    assert.doesNotMatch(document, /\b(?:email|phone|address|customer)\b/i);
    const name = operation.name.value;
    calls.push({name, variables});
    if (name === 'StoreCloneOrderIndexCount') {
      assert.match(document, /ordersCount\(limit:null\)/);
      return alter({shop, ordersCount: exact(orders.length), currentAppInstallation: {
        id: 'gid://shopify/AppInstallation/3', accessScopes: scopes.map(handle => ({handle})),
      }}, name, calls);
    }
    assert.equal(name, 'StoreCloneOrderIndexPage');
    assert.match(document, /sortKey:ID/);
    const {first, filter} = variables;
    const remaining = filter ? orders.filter(row => BigInt(row.id.split('/').at(-1)) > BigInt(filter.slice(4))) : orders;
    return alter({shop, orders: {nodes: remaining.slice(0, first), pageInfo: {hasNextPage: remaining.length > first}}}, name, calls);
  };
  return {query, calls};
}

test('proves absence only when exact and legacy order evidence are both absent', async () => {
  const tag = async id => `scwoo-${(await fingerprint([origin, 'orders', id])).slice(0, 48)}`;
  const rows = [
    order(11, {tags: [(await tag(301)).toUpperCase()]}),
    order(22, {sourceIdentifier: await tag(302)}),
    order(33, {name: 'shop#00303-retail'}),
    order(44, {sourceIdentifier: '#woO-304'}),
    order(55, {totalPriceSet: {shopMoney: fields('700.00'), presentmentMoney: fields('15.2500', 'EUR')}}),
    order(66, {currentTotalPriceSet: money('00023.500000'), processedAt: '2018-02-12T22:30:00-02:00'}),
    order(77, {currentTotalPriceSet: {shopMoney: fields('-160.00'), presentmentMoney: fields('2.00', 'USDC')}}),
  ];
  const {query} = fixture(rows);
  const index = await loadShopifyOrderIndex({query, shop, origin});
  assert.equal(index.count, rows.length);
  assert.match(index.fingerprint, /^[a-f0-9]{64}$/);
  for (const id of [301, 302, 303, 304]) assert.equal(await index.hasCandidate(source(id)), true);
  assert.equal(await index.hasCandidate(source(305, {total: '15.25', currency: 'EUR'})), true);
  assert.equal(await index.hasCandidate(source(306, {total: '23.50'})), true);
  assert.equal(await index.hasCandidate(source(306, {date_created_gmt: '2018-02-12T00:30:00', total: '23.50'})), false);
  assert.equal(await index.hasCandidate(source(305, {total: '15.25'})), false);
  const unknown = source(500);
  const expectedHash = await fingerprint([origin, 'orders', unknown.id]);
  assert.deepEqual(await index.classify(unknown), {hash: expectedHash, candidate: false});
  assert.equal(await index.hasCandidate(unknown, 'a'.repeat(64)), true);
  assert.equal(await index.verify(), index.fingerprint);
});

test('requires details on invalid Woo input or unusable Shopify candidate evidence', async () => {
  const verified = fixture([order(11)]);
  const index = await loadShopifyOrderIndex({query: verified.query, shop, origin});
  for (const change of [
    {id: 0}, {number: ''}, {date_created_gmt: '2018-02-30T00:00:00'}, {date_created_gmt: '2018-02-13T00:30:00+01:00'},
    {total: 'NaN'}, {total: 153.00}, {currency: 'bdt'},
  ]) assert.equal(await index.hasCandidate(source(500, change)), true);
  const incomplete = fixture([order(11, {tags: null})]);
  const fallback = await loadShopifyOrderIndex({query: incomplete.query, shop, origin});
  assert.equal(await fallback.hasCandidate(source(500)), true);
});

test('reads ascending exact Shopify IDs by keyset without converting them to numbers', async () => {
  const ids = Array.from({length: 111}, (_, i) => 9007199254740990n + BigInt(i));
  const {query, calls} = fixture(ids.map(id => order(id)));
  const index = await loadShopifyOrderIndex({query, shop, origin});
  assert.equal(index.count, ids.length);
  assert.deepEqual(calls.filter(call => call.variables).map(call => call.variables.filter), [null, `id:>${ids[109]}`]);
  assert.equal(await index.verify(), index.fingerprint);
  assert.equal(calls.filter(call => call.variables).length, 4);
});

test('rejects ambiguous counts, lost access, missing pages, and wrong destination', async t => {
  for (const [name, alter, error] of [
    ['approximate count', data => data.ordersCount ? {...data, ordersCount: {precision: 'AT_LEAST', count: 1}} : data, /exact historical order count/],
    ['missing read_all_orders', data => data.currentAppInstallation ? {...data, currentAppInstallation: {id: 'id', accessScopes: [{handle: 'read_orders'}]}} : data, /access to all/],
    ['lost read_all_orders', (data, name, calls) => data.currentAppInstallation && calls.length > 1 ? {...data, currentAppInstallation: {id: 'id', accessScopes: []}} : data, /access to all/],
    ['empty early page', data => data.orders ? {...data, orders: {...data.orders, nodes: []}} : data, /incomplete historical order page/],
    ['wrong store ID', data => data.orders ? {...data, shop: {...shop, id: 'gid://shopify/Shop/15'}} : data, /destination changed/],
  ]) await t.test(name, async () => {
    const {query} = fixture([order(12)], alter);
    await assert.rejects(loadShopifyOrderIndex({query, shop, origin}), error);
  });
  const {query} = fixture([order(12), order(12)]);
  await assert.rejects(loadShopifyOrderIndex({query, shop, origin}), /did not advance/);
});

test('rechecks the exact destination fingerprint and supports cancellation', async () => {
  const rows = [order(11, {tags: ['B', 'A']})];
  const {query, calls} = fixture(rows);
  const index = await loadShopifyOrderIndex({query, shop, origin});
  rows[0] = {...rows[0], tags: ['A', 'B']};
  assert.equal(await index.verify(), index.fingerprint);
  rows[0] = {...rows[0], currentTotalPriceSet: money('10.00')};
  await assert.rejects(index.verify(), /historical order evidence changed/);
  const before = calls.length;
  await assert.rejects(loadShopifyOrderIndex({query, shop, origin, stop: () => true}), /audit stopped/);
  assert.equal(calls.length, before);
});
