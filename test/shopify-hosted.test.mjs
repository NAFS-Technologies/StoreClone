import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareImport} from '../shopify-hosted/extensions/app-home/src/catalog.js';
import {importCatalog} from '../shopify-hosted/extensions/app-home/src/admin.js';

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
