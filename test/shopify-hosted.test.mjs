import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareImport} from '../shopify-hosted/extensions/app-home/src/catalog.js';
import {importCatalog} from '../shopify-hosted/extensions/app-home/src/admin.js';
import {checkHistoricalOrders} from '../shopify-hosted/extensions/app-home/src/additional.js';

const source = 'https://source.example.com';
const domain = 'destination.myshopify.com';
const productId = 'gid://shopify/Product/42';
const collectionId = 'gid://shopify/Collection/43';
const products = ['shirt', 'coat', 'boot', 'hat'].map(handle => ({
  handle,
  title: handle,
  product_type: handle === 'boot' ? 'Footwear' : 'Clothing',
  body_html: '<p onclick="alert(1)">Details</p><script>alert(1)</script><<img>script>alert(2)<img src="https://source.example.com/hidden.png">',
  variants: [{option1: 'Default Title', price: '12.99', sku: `sku-${handle}`}],
  options: [{name: 'Title'}],
  images: [{src: 'https://cdn.shopify.com/shirt.png'}],
}));
const collections = [{handle: 'holiday', title: 'Holiday', image: {src: 'https://cdn.shopify.com/holiday.png'}}];
const destination = () => ({
  domain,
  currency: 'USD',
  products: new Map([['boot', productId]]),
  collections: new Map(),
});
const fetchPage = async url => ({
  ok: true,
  json: async () => new URL(url).pathname === '/collections.json' ? {collections} : {products},
});

test('historical order access reads only a timestamp after checking the installed scope', async () => {
  const check = (handles, nodes) => checkHistoricalOrders(async (operation, variables) => {
    if (operation.startsWith('query HistoryPermissions')) {
      return {currentAppInstallation: {accessScopes: handles.map(handle => ({handle}))}};
    }
    assert.ok(handles.includes('read_all_orders'));
    assert.match(operation, /orders\(first:1,sortKey:CREATED_AT,query:\$q\)\{nodes\{createdAt\}\}/);
    const cutoff = variables.q.match(/^created_at:<'(.+)'$/)?.[1];
    const ageInDays = (Date.now() - Date.parse(cutoff)) / 86400000;
    assert.ok(ageInDays >= 60 && ageInDays < 61);
    return {orders: {nodes}};
  });
  const handles = ['write_orders', 'read_all_orders'];
  assert.equal(await check(handles, [{createdAt: '2020-01-01T00:00:00Z'}]), true);
  assert.equal(await check(handles, []), false);
  await assert.rejects(check(handles, [{createdAt: new Date().toISOString()}]), /outside the requested date range/);
  await assert.rejects(check(['write_orders'], []), /Missing Shopify permissions: read_all_orders/);
});

test('hosted preview samples across types and creates only confirmed new drafts and collections', async () => {
  const plan = await prepareImport(source, 50, destination, fetchPage);
  assert.deepEqual(plan.products.map(product => product.handle), ['shirt', 'boot']);
  assert.equal(plan.products[1].existingId, productId);
  assert.deepEqual(plan.collections[0].handles, ['shirt', 'boot']);
  assert.equal(plan.products[0].input.descriptionHtml, '<p>Details</p>&lt;script&gt;alert(2)');
  assert.equal(plan.products[0].input.variants[0].inventoryItem.tracked, false);
  assert.equal(plan.products[0].input.variants[0].price, '12.99');
  const writes = [];
  const draftId = 'gid://shopify/Product/41';
  const query = async (operation, variables) => {
    if (operation.startsWith('query Destination')) return {shop: {myshopifyDomain: domain, currencyCode: 'USD'}};
    if (operation.startsWith('query ExistingProduct')) return {productByIdentifier: variables.handle === 'boot' ? {id: productId} : null};
    if (operation.startsWith('query ExistingCollection')) return {collectionByIdentifier: null};
    writes.push(variables);
    if (operation.startsWith('mutation CreateDraft')) {
      return {productSet: {product: {id: draftId, handle: 'shirt'}, userErrors: []}};
    }
    return {collectionCreate: {collection: {id: collectionId, handle: 'holiday'}, userErrors: []}};
  };
  const results = await importCatalog(plan, () => {}, query);
  assert.deepEqual(results.map(result => result.status), ['created', 'skipped', 'created']);
  assert.equal(writes[0].input.status, 'DRAFT');
  assert.equal(writes[0].input.files[0].originalSource, 'https://cdn.shopify.com/shirt.png');
  assert.deepEqual(writes[1].collection.sources[0].source.inclusion.selections, [{productId: draftId}, {productId}]);
});

test('hosted import stops on destination changes, and collections wait for previewed members', async () => {
  const plan = await prepareImport(source, 50, destination, fetchPage);
  await assert.rejects(importCatalog(plan, () => {}, async () => ({shop: {myshopifyDomain: 'other.myshopify.com'}})), /destination store or currency changed/);
  const results = await importCatalog(plan, () => {}, async operation => {
    if (operation.startsWith('query Destination')) return {shop: {myshopifyDomain: domain, currencyCode: 'USD'}};
    if (operation.startsWith('query ExistingProduct')) return {productByIdentifier: {id: productId}};
    if (operation.startsWith('query ExistingCollection')) return {collectionByIdentifier: null};
    assert.fail(`Unexpected write: ${operation}`);
  });
  assert.deepEqual(results.map(result => result.status), ['review', 'skipped', 'review']);
  assert.match(results[2].detail, /members were unavailable/);
});

test('localized storefront handles keep their collection links and generate repeatable destination handles', async () => {
  const localizedProduct = {...products[0], id: 123, title: 'ব্রণের কম্বো', handle: 'ব্রণের-কম্বো'};
  const trademarkProduct = {...products[1], id: 124, handle: 'brand®-shampoo'};
  const localizedCollection = {id: 125, title: 'ত্বকের যত্ন', handle: 'ত্বকের-যত্ন'};
  const collectionPath = `/collections/${encodeURIComponent(localizedCollection.handle)}`;
  const fetchLocalized = async url => {
    const {pathname} = new URL(url);
    assert.ok(['/products.json', '/collections.json', `${collectionPath}/products.json`].includes(pathname));
    return {ok: true, json: async () => pathname === '/collections.json'
      ? {collections: [localizedCollection]}
      : {products: [localizedProduct, trademarkProduct]}};
  };
  const plan = await prepareImport(source, 100, destination, fetchLocalized);
  assert.equal(plan.products[0].input.title, localizedProduct.title);
  assert.equal(plan.products[0].input.handle, 'product-storeclone-123');
  assert.equal(plan.products[1].input.handle, 'brand-shampoo-storeclone-124');
  assert.equal(plan.collections[0].input.handle, 'collection-storeclone-125');
  assert.deepEqual(plan.collections[0].handles, plan.products.map(product => product.handle));

  const retry = await prepareImport(`${source}${collectionPath}`, 100, () => ({
    ...destination(), products: new Map([[plan.products[0].handle, productId]]),
  }), fetchLocalized);
  assert.equal(retry.products[0].existingId, productId);
  assert.deepEqual(retry.collections[0].handles, plan.collections[0].handles);
});

test('a storefront rate limit retries both explicit and browser-blocked responses', async () => {
  await Promise.all([false, true].map(async hiddenResponse => {
    let collectionRequests = 0;
    const plan = await prepareImport(source, 50, destination, async url => {
      if (new URL(url).pathname === '/collections/holiday/products.json' && ++collectionRequests === 1) {
        if (hiddenResponse) throw new TypeError('Failed to fetch');
        return new Response(null, {status: 429});
      }
      return fetchPage(url);
    });
    assert.equal(collectionRequests, 2);
    assert.deepEqual(plan.collections[0].handles, ['shirt', 'boot']);
  }));
});
