import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {readRedirectAudit} from '../shopify-hosted/extensions/catalog-audit/src/redirect-audit.js';

const gid = (type, id) => `gid://shopify/${type}/${id}`;
const origin = 'https://source.example.com/wordpress';
const shop = {id: gid('Shop', 1), myshopifyDomain: 'redirect-audit.myshopify.com', name: 'Redirect shop', currencyCode: 'BDT'};
const installation = {id: gid('AppInstallation', 1), accessScopes: [{handle: 'write_online_store_navigation'}]};
const exact = count => ({count, precision: 'EXACT'});
const wp = (id, permalink, status = 'publish') => ({id, sourceId: `woo:${id}`,
  raw: {id, status, permalink: permalink?.startsWith('/') ? origin + permalink : permalink}});
const product = (id, source, handle, status = 'ACTIVE', owner = origin) => ({
  id: gid('Product', id), handle, status, metafield: {value: JSON.stringify([owner, `woo:${source}`])},
});
const redirect = (id, path, target) => ({id: gid('UrlRedirect', id), path, target});
const census = products => ({products, counts: {products: products.length}});
const source = products => ({origin, ...census(products)});
const destination = products => ({shop, ...census(products)});

function fixture(rows, alter = data => data) {
  const calls = [];
  const query = async (document, variables) => {
    const [operation] = parse(document).definitions;
    assert.equal(operation.operation, 'query');
    const name = operation.name.value;
    calls.push({name, variables});
    let data;
    if (name === 'StoreCloneRedirectCounts') {
      data = {urlRedirectsCount: exact(rows.length)};
    } else {
      assert.equal(name, 'StoreCloneRedirectCensus');
      const limit = BigInt(/^id:>(\d+)$/.exec(variables.filter || '')?.[1] ?? 0);
      const eligible = rows.filter(row => BigInt(row.id.split('/').at(-1)) > limit);
      data = {urlRedirects: {nodes: eligible.slice(0, variables.first), pageInfo: {hasNextPage: eligible.length > variables.first}}};
    }
    return alter({shop, currentAppInstallation: installation, ...data}, {name, variables, calls});
  };
  return {query, calls};
}

test('reports exact stored matches, wrong targets, missing paths, and independently unverified delivery', async () => {
  const input = [
    wp(1, '/product/first/'), wp(2, '/product/second'), wp(3, '/product/third'),
    wp(4, '/product/fourth'), wp(5, '/product/fifth'),
  ];
  const products = [{...product(1, 1, 'one'), publishedAt: '2026-11-29T08:00:00Z'},
    product(2, 2, 'two'), product(3, 3, 'three'), product(4, 4, 'four', 'DRAFT'),
    product(5, 5, 'five', 'ACTIVE', 'https://another.example.com')];
  const fixtures = [
    redirect(1, '/wordpress/product/first', '/products/one'),
    redirect(2, '/wordpress/product/second', 'https://another.example.com/path?token=private-value'),
    redirect(3, '/wordpress/product/fourth', '/products/four'),
    redirect(4, '/wordpress/product/fifth', '/products/five'),
    redirect(5, '/manual', '/pages/contact'),
  ];
  const {query} = fixture(fixtures);
  const report = await readRedirectAudit(source(input), destination(products), {query});
  assert.equal(report.sourceProducts, 5);
  assert.equal(report.shopifyRedirects, 5);
  assert.deepEqual(report.rows.map(row => row.match), ['matched', 'different', 'missing', 'different', 'unmapped', 'destination_only']);
  assert.ok(report.rows.every(row => row.delivery_match === 'unverified'));
  assert.equal(report.rows[0].destination_product_publication, 'recorded');
  assert.equal(report.rows[0].source_path, '/wordpress/product/first');
  assert.equal(report.rows[1].target_match, 'different');
  assert.equal(report.rows[1].destination_target, '');
  assert.equal(report.rows[1].destination_values_redacted, true);
  assert.equal(report.rows[3].target_match, 'matched');
  assert.equal(report.rows[3].destination_product_status, 'DRAFT');
  assert.equal(report.rows[4].path_match, 'matched');
  assert.equal(report.rows[4].target_match, 'unverified');
  assert.equal(report.rows[5].destination_target, '/pages/contact');
  assert.doesNotMatch(JSON.stringify(report), /private-value/);
});

test('holds path and source-identity collisions, unsafe and unavailable permalinks, and private products', async () => {
  const input = [
    wp(1, '/product/same/'), wp(2, '/product/same'), wp(3, '/product/two-owners'),
    wp(4, '/product/duplicates'), wp(5, 'https://source.example.com/a/app-proxy'),
    wp(6, 'https://source.example.com/application/native'), wp(7, 'https://source.example.com/carts/native'),
    wp(8, '/product/secret', 'private'), wp(9, '/product/unsafe?token=private'),
    wp(10, 'https://another.example.com/product/foreign'), wp(11, undefined),
  ];
  const products = [product(1, 1, 'one'), product(2, 2, 'two'), product(3, 3, 'three'), product(4, 3, 'copy'), product(5, 4, 'four')];
  const {query} = fixture([redirect(1, '/wordpress/product/same', '/products/one'), redirect(2, '/wordpress/product/duplicates', '/products/four'),
    redirect(3, '/wordpress/product/duplicates', '/products/other')]);
  const {rows} = await readRedirectAudit(source(input), destination(products), {query});
  assert.deepEqual(rows.map(row => row.match), [
    'ambiguous', 'ambiguous', 'ambiguous', 'ambiguous', 'unsupported', 'unsupported', 'unsupported',
    'unsupported', 'unsupported', 'unsupported', 'unverified',
  ]);
  assert.match(rows[2].reason, /claims this WooCommerce identity/);
  assert.match(rows[4].reason, /reserves/);
  assert.match(rows[7].reason, /outside the published catalog/);
  assert.doesNotMatch(JSON.stringify(rows), /token=private/);
});

test('uses exact ID ranges for more than one Shopify redirect page and rereads the head', async () => {
  const first = 9007199254740990n;
  const rows = Array.from({length: 401}, (_, i) => redirect(first + BigInt(i), '/manual-' + i, '/pages/contact'));
  const {query, calls} = fixture(rows);
  const progress = [];
  const report = await readRedirectAudit(source([]), destination([]), {query, onProgress: row => progress.push(row)});
  assert.equal(report.shopifyRedirects, 401);
  assert.ok(report.rows.every(row => row.match === 'destination_only'));
  assert.deepEqual(report.rows.map(row => row.destination_id), rows.map(row => row.id));
  assert.deepEqual(calls.filter(row => row.name === 'StoreCloneRedirectCensus').map(row => row.variables.filter),
    [null, `id:>${first + 199n}`, `id:>${first + 399n}`, null]);
  assert.deepEqual(progress.map(row => row.done), [200, 400, 401]);
});

test('holds incomplete snapshot, store or installation drift, missing scope, and cancellation', async t => {
  for (const [label, alter, error] of [
    ['estimated count', (data, {name}) => name === 'StoreCloneRedirectCounts'
      ? {...data, urlRedirectsCount: {count: 1, precision: 'AT_LEAST'}} : data, /exact redirect count/],
    ['partial page', (data, {name}) => name === 'StoreCloneRedirectCensus'
      ? {...data, urlRedirects: {...data.urlRedirects, nodes: []}} : data, /pages did not match the exact count/],
    ['repeated ID', (data, {name}) => name === 'StoreCloneRedirectCounts'
      ? {...data, urlRedirectsCount: exact(2)} : {...data, urlRedirects: {...data.urlRedirects, nodes: [data.urlRedirects.nodes[0], data.urlRedirects.nodes[0]]}},
    /IDs did not advance/],
    ['head changed', (data, {name, calls}) => name === 'StoreCloneRedirectCensus' && calls.length > 2
      ? {...data, urlRedirects: {...data.urlRedirects, nodes: [redirect(1, '/old', '/pages/other')]}} : data, /data changed/],
    ['count changed', (data, {name, calls}) => name === 'StoreCloneRedirectCounts' && calls.length > 1
      ? {...data, urlRedirectsCount: exact(2)} : data, /data changed/],
    ['shop changed', (data, {name}) => name === 'StoreCloneRedirectCensus'
      ? {...data, shop: {...shop, id: gid('Shop', 2)}} : data, /destination or installation changed/],
    ['installation changed', (data, {name}) => name === 'StoreCloneRedirectCensus'
      ? {...data, currentAppInstallation: {...installation, id: gid('AppInstallation', 2)}} : data, /destination or installation changed/],
    ['missing scope', data => ({...data, currentAppInstallation: {...installation, accessScopes: []}}), /navigation read access/],
  ]) {
    await t.test(label, async () => {
      const {query} = fixture([redirect(1, '/old', '/products/one')], alter);
      await assert.rejects(readRedirectAudit(source([]), destination([]), {query}), error);
    });
  }
  const stopped = fixture([]);
  await assert.rejects(readRedirectAudit(source([]), destination([]), {query: stopped.query, stop: () => true}), /audit stopped/);
  assert.equal(stopped.calls.length, 0);
});
