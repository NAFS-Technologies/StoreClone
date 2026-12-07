import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import * as orderIndex from '../shopify-hosted/extensions/order-audit/src/shopify-order-index.js';
import {shopifyOrderCursorPage} from './helpers/shopify-order-index-fixture.mjs';

const {loadShopifyOrderIndex} = orderIndex;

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
    if (name === 'StoreCloneOrderIdentityShop') return alter({shop}, name, calls);
    if (name === 'StoreCloneOrderIndexCount') {
      assert.match(document, /ordersCount\(limit:null\)/);
      return alter({shop, ordersCount: exact(orders.length), currentAppInstallation: {
        id: 'gid://shopify/AppInstallation/3', accessScopes: scopes.map(handle => ({handle})),
      }}, name, calls);
    }
    assert.equal(name, 'StoreCloneOrderIndexPage');
    assert.match(document, /sortKey:ID/);
    assert.match(document, /after:\$after/);
    assert.match(document, /\bendCursor\b/);
    return alter({shop, orders: shopifyOrderCursorPage(orders, variables)}, name, calls);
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

test('reads large Shopify IDs across native cursor pages without converting them to numbers', async () => {
  const ids = Array.from({length: 251}, (_, i) => 9007199254740990n + BigInt(i));
  const {query, calls} = fixture(ids.map(id => order(id)));
  const index = await loadShopifyOrderIndex({query, shop, origin});
  assert.equal(index.count, ids.length);
  assert.deepEqual(calls.filter(call => call.variables).map(call => call.variables), [
    {first: 250, after: null}, {first: 250, after: 'shopify-test-cursor:250'},
  ]);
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
  await assert.rejects(loadShopifyOrderIndex({query, shop, origin}), /repeated or returned an invalid historical order ID/);
});

test('rejects missing and repeated continuation cursors on otherwise complete pages', async t => {
  const orders = Array.from({length: 501}, (_, i) => order(i+1));
  for (const fault of ['missing', 'repeated']) await t.test(fault, async () => {
    const {query, calls} = fixture(orders, (data, name, calls) => {
      if (name !== 'StoreCloneOrderIndexPage') return data;
      const {after} = calls.at(-1).variables;
      if (fault === 'missing') delete data.orders.pageInfo.endCursor;
      else if (after !== null) data.orders.pageInfo.endCursor = after;
      return data;
    });
    await assert.rejects(loadShopifyOrderIndex({query, shop, origin}), /historical order pagination returned an invalid cursor/);
    assert.deepEqual(calls.filter(call => call.variables).map(call => call.variables.after),
      fault === 'missing' ? [null] : [null, 'shopify-test-cursor:250']);
  });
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

const identityColumns = ['shopify_domain','snapshot_sha256','shopify_orders','evidence_rows','evidence_sha256',
  'record_type','evidence_key','shopify_order_id'];

function identityRows(files) {
  return files.flatMap((file, index) => {
    assert.equal(file.name, `storeclone-shopify-order-identities-${index + 1}.csv`);
    assert.ok(Buffer.byteLength(file.csv) <= 512 * 1024);
    const [header, ...lines] = file.csv.trimEnd().split('\r\n');
    assert.equal(header, identityColumns.join(','));
    assert.equal(lines.length, file.rows);
    return lines.map(line => line.slice(1, -1).split('\",\"'));
  });
}

test('exports only exact Shopify identity evidence and hashed legacy guards after two reads', async () => {
  assert.equal(typeof orderIndex.prepareShopifyOrderIdentityCsv, 'function');
  const tag = `scwoo-${'a'.repeat(48)}`;
  const {query, calls} = fixture([
    order(11, {tags: ['private merchant label', tag], sourceIdentifier: tag, name: 'shop#00303-retail',
      totalPriceSet: money('700.00'), currentTotalPriceSet: money('0023.501000')}),
    order(12, {sourceIdentifier: '#woO-304'}),
  ]);
  const updates = [];
  const result = await orderIndex.prepareShopifyOrderIdentityCsv({query, progress: update => updates.push(update)});
  assert.deepEqual(result.orderIdentity, {shopifyOrders: 2, sourceMarkers: 1, conflicts: 0});
  assert.equal(calls.filter(call => call.name === 'StoreCloneOrderIndexPage').length, 2);
  assert.equal(calls.filter(call => call.name === 'StoreCloneOrderIndexCount').length, 4);
  assert.deepEqual(updates.map(update => update.phase), ['destination', 'verify']);
  const rows = identityRows(result.files);
  assert.match(rows[0][1], /^[a-f0-9]{64}$/);
  assert.ok(rows.every(row => row[0] === shop.myshopifyDomain && row[1] === rows[0][1] && row[2] === '2' && row[3] === String(rows.length - 1)));
  const evidence = rows.map(row => row.slice(5));
  assert.deepEqual(evidence[0], ['snapshot', '', '']);
  assert.ok(evidence.some(row => row[0] === 'marker' && row[1] === tag && row[2] === 'gid://shopify/Order/11'));
  for (const key of ['shop#00303-retail', '303', 'woo-304', '304']) {
    const hash = await fingerprint(['legacy_number', key]);
    assert.ok(evidence.some(row => row[0] === 'legacy_number' && row[1] === hash && !row[2]));
  }
  const expectedAmountKey = await fingerprint(['legacy_day_amount', '2018-02-13:BDT:23.501']);
  assert.ok(evidence.some(row => row[0] === 'legacy_day_amount' && row[1] === expectedAmountKey && !row[2]));
  const byTuple = new Map(evidence.slice(1).map(tuple => [tuple.join('\0'), tuple]));
  const expectedDigest = await fingerprint([...byTuple.keys()].sort().map(key => byTuple.get(key)));
  assert.ok(rows.every(row => row[4] === expectedDigest));
  assert.notEqual(rows[0][1], rows[0][4]);
  assert.doesNotMatch(result.files[0].csv, /shop#00303-retail|private merchant label|woO-304|700\.00|23\.501|2018-02-13/);
});

test('reports duplicate, competing and noncanonical markers without exporting an owner', async () => {
  assert.equal(typeof orderIndex.prepareShopifyOrderIdentityCsv, 'function');
  const [shared, first, second, uppercase] = ['b', 'c', 'd', 'e'].map(letter => `scwoo-${letter.repeat(48)}`);
  const {query} = fixture([
    order(1, {sourceIdentifier: shared}), order(2, {tags: [shared]}),
    order(3, {sourceIdentifier: first, tags: [second]}), order(4, {tags: [uppercase.toUpperCase()]}),
  ]);
  const result = await orderIndex.prepareShopifyOrderIdentityCsv({query});
  assert.deepEqual(result.orderIdentity, {shopifyOrders: 4, sourceMarkers: 4, conflicts: 4});
  const markers = identityRows(result.files).map(row => row.slice(5)).filter(([type]) => type.startsWith('marker'));
  assert.deepEqual(markers, [shared, first, second, uppercase].map(marker => ['marker_conflict', marker, '']));
});

test('binds empty reports and rejects incomplete, changed, or cancelled order snapshots', async () => {
  assert.equal(typeof orderIndex.prepareShopifyOrderIdentityCsv, 'function');
  const empty = await orderIndex.prepareShopifyOrderIdentityCsv({query: fixture([]).query});
  assert.deepEqual(empty.orderIdentity, {shopifyOrders: 0, sourceMarkers: 0, conflicts: 0});
  const rows = identityRows(empty.files);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(2), ['0', '0', await fingerprint([]), 'snapshot', '', '']);
  assert.equal(rows[0][0], shop.myshopifyDomain);
  assert.match(rows[0][1], /^[a-f0-9]{64}$/);
  const incomplete = fixture([order(1, {totalPriceSet: null})]);
  await assert.rejects(orderIndex.prepareShopifyOrderIdentityCsv({query: incomplete.query}), /incomplete.*evidence/i);
  const changed = fixture([order(1)], (data, name, calls) => name === 'StoreCloneOrderIndexPage' && calls.length > 4
    ? {...data, orders: {...data.orders, nodes: [order(1, {currentTotalPriceSet: money('8.00')})]}} : data);
  await assert.rejects(orderIndex.prepareShopifyOrderIdentityCsv({query: changed.query}), /order evidence changed/i);
  const stopped = fixture([order(1)]);
  await assert.rejects(orderIndex.prepareShopifyOrderIdentityCsv({query: stopped.query, stop: () => true}), /audit stopped/i);
  assert.equal(stopped.calls.length, 0);
});

test('binds all parts of a large identity export to the same exact census', async () => {
  const orders = Array.from({length: 1000}, (_, index) => {
    const id = index + 1;
    return order(id, {sourceIdentifier: `Woo-${id}`, totalPriceSet: money(`${id}.00`)});
  });
  const {query} = fixture(orders);
  const result = await orderIndex.prepareShopifyOrderIdentityCsv({query});
  assert.ok(result.files.length > 1);
  const rows = identityRows(result.files);
  assert.equal(rows.length, 3001);
  assert.equal(rows.filter(row => row[5] === 'snapshot').length, 1);
  assert.ok(rows.every(row => row[0] === shop.myshopifyDomain && row[1] === rows[0][1] && row[2] === '1000' && row[3] === '3000'));
  assert.ok(rows.every(row => row[4] === rows[0][4]));
  assert.equal(new Set(rows.map(row => row.slice(5, 7).join(':'))).size, rows.length);
});
