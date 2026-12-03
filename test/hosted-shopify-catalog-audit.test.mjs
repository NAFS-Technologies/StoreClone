import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {prepareCatalogAudit} from '../shopify-hosted/extensions/catalog-audit/src/catalog-audit-export.js';
import {readShopifyCatalog} from '../shopify-hosted/extensions/catalog-audit/src/shopify-catalog-audit.js';

const gid = (type, id) => `gid://shopify/${type}/${id}`;
const stamp = '2026-11-29T08:00:00Z';
const shop = {id: gid('Shop', 1), name: 'Audit store', myshopifyDomain: 'audit-test.myshopify.com', currencyCode: 'BDT'};
const location = gid('Location', 10);
const exact = count => ({count, precision: 'EXACT'});
test('rejects invalid location controls before asking Shopify or reading WooCommerce', async () => {
  let requests = 0;
  const request = () => { requests++; };
  await assert.rejects(prepareCatalogAudit({}, {location:'Skip location quantities',query:request,fetcher:request}), /invalid Location ID/);
  assert.equal(requests,0);
});
const media = (nodes = [], cursor = null) => ({nodes, pageInfo: {hasNextPage: cursor !== null, endCursor: cursor}});
const barcodes = (values = [], hasNextPage = false) => ({nodes: values.map(value => ({value, type: null})), pageInfo: {hasNextPage}});
const image = id => ({id: gid('MediaImage', id), status: 'READY', mediaContentType: 'IMAGE', image: {url: 'https://cdn.shopify.com/sample.png'}});
const product = (id, count) => ({id: gid('Product', id), handle: `item-${id}`, updatedAt: stamp, variantsCount: exact(count), media: media()});
const variant = (id, productId, sku = null, barcode = null) => ({
  id: gid('ProductVariant', id), updatedAt: stamp, product: {id: gid('Product', productId), updatedAt: stamp},
  sku, barcode, barcodes: barcodes(barcode === null ? [] : [barcode]), inventoryItem: {id: gid('InventoryItem', id), tracked: true}, media: media(),
});

function fixture({products = [product(9, 1), product(10, 1)], variants = [variant(1, 9, 'Shared ', '0123'), variant(2, 10, 'shared', '0123')], published = [products[0]?.id], alter = data => data, galleries = new Map(), barcodeRecords = new Map()} = {}) {
  const calls = [];
  const pages = (records, {first, filter}) => {
    const after = filter?.match(/(?:^| )id:>([0-9]+)/)?.[1];
    const remaining = after ? records.filter(row => BigInt(row.id.split('/').at(-1)) > BigInt(after)) : records;
    return {nodes: remaining.slice(0, first), pageInfo: {hasNextPage: remaining.length > first}};
  };
  const query = async (operation, variables) => {
    const [definition] = parse(operation).definitions;
    assert.equal(definition.operation, 'query');
    const name = definition.name.value;
    calls.push({name, variables});
    let data;
    switch (name) {
      case 'StoreCloneCatalogCounts':
        data = {
          productsCount: exact(products.length),
          productVariantsCount: exact(variants.length),
          onlinePublished: exact(products.filter(row => published.includes(row.id)).length),
          onlineUnpublished: exact(products.filter(row => !published.includes(row.id)).length),
        };
        break;
      case 'StoreCloneCatalogProducts': data = {products: pages(products, variables)}; break;
      case 'StoreCloneCatalogPublication': {
        const online = variables.filter.startsWith('published_status:published');
        data = {products: pages(products.filter(row => published.includes(row.id) === online), variables)};
        break;
      }
      case 'StoreCloneCatalogVariants': data = {productVariants: pages(variants, variables)}; break;
      case 'StoreCloneCatalogBarcodes': data = {productVariant: barcodeRecords.get(variables.id)}; break;
      case 'StoreCloneCatalogMedia': data = {node: galleries.get(variables.id)}; break;
      case 'StoreCloneCatalogLocation': data = {location: {id: variables.location}}; break;
      case 'StoreCloneCatalogInventory':
        data = {nodes: variables.ids.map((id, i) => ({id, tracked: true, inventoryLevel: i % 2 ? null : {
          location: {id: variables.location}, quantities: [{name: 'available', quantity: -2}],
        }}))};
        break;
      default: assert.fail(`Unexpected query ${name}`);
    }
    return alter({shop, ...data}, name, calls, variables);
  };
  return {query, calls};
}

test('reads exact ordered ID keysets and indexes every SKU and barcode across parents', async () => {
  const ids = Array.from({length: 28}, (_, i) => 9007199254740990n + BigInt(i));
  const products = ids.map(id => product(id, 2));
  const variants = ids.flatMap((id, i) => [variant(100 + i * 2, id, ' Same ', ' 0017'), variant(101 + i * 2, id, null, null)]);
  const {query, calls} = fixture({products, variants});
  const result = await readShopifyCatalog(shop.myshopifyDomain, {query});
  assert.deepEqual(result.shop, shop);
  assert.deepEqual(result.counts, {products: 28, variants: 56});
  assert.deepEqual(result.products.map(parent => [parent.id, parent.variants.length]), products.map(parent => [parent.id, 2]));
  assert.deepEqual(result.identifiers.skus.get('same').map(owner => owner.productId), products.map(parent => parent.id));
  assert.deepEqual(result.identifiers.barcodes.get('0017'), result.identifiers.skus.get('same'));
  assert.equal(result.inventory.size, 0);
  assert.deepEqual(calls.filter(call => call.variables?.filter?.startsWith('id:>')).map(call => call.variables.filter), [`id:>${ids[24]}`, 'id:>139']);
});

test('compares both Online Store partitions against the exact product revisions', async () => {
  const {query} = fixture();
  const result = await readShopifyCatalog(shop.myshopifyDomain, {query});
  assert.deepEqual(result.products.map(row => [row.id, row.publishedOnlineStore]), [[gid('Product', 9), true], [gid('Product', 10), false]]);

  const overlap = fixture({alter: (data, name, _calls, variables) =>
    name === 'StoreCloneCatalogPublication' && variables.filter === 'published_status:unpublished'
      ? {...data, products: {nodes: [product(9, 1)], pageInfo: {hasNextPage: false}}} : data});
  await assert.rejects(readShopifyCatalog(shop.myshopifyDomain, {query: overlap.query}), /publication or revision changed/);
});

test('indexes every native barcode, including secondary values, once per variant', async () => {
  const first = {...variant(1, 9, 'SKU', '0123'), barcodes: barcodes(['0123', 'secondary'], true)};
  const variants = [first, variant(2, 10, 'Other', 'secondary')];
  const full = {...first, barcodes: barcodes(['0123', 'secondary', 'third'])};
  const {query} = fixture({variants, barcodeRecords: new Map([[first.id, full]])});
  const result = await readShopifyCatalog(shop.myshopifyDomain, {query});
  assert.deepEqual(result.products[0].variants[0].barcodes, full.barcodes);
  assert.deepEqual(result.identifiers.barcodes.get('0123').map(owner => owner.variantId), [first.id]);
  assert.deepEqual(result.identifiers.barcodes.get('secondary').map(owner => owner.variantId), variants.map(row => row.id));
  assert.deepEqual(result.identifiers.barcodes.get('third').map(owner => owner.variantId), [first.id]);
});

test('preserves complete media associations and batches selected-location inventory', async () => {
  const products = [product(1, 102)];
  const variants = Array.from({length: 102}, (_, i) => variant(i + 1, 1));
  products[0].media = media([image(1)], 'gallery');
  variants[0].media = media([image(1)], 'variant-image');
  const galleries = new Map([
    [products[0].id, {...products[0], media: media([image(2)])}],
    [variants[0].id, {...variants[0], media: media([image(2)])}],
  ]);
  const {query, calls} = fixture({products, variants, galleries});
  const result = await readShopifyCatalog(shop.myshopifyDomain, {query, location});
  assert.equal(result.location, location);
  assert.deepEqual(result.products[0].media.nodes, [image(1), image(2)]);
  assert.deepEqual(result.products[0].variants[0].media.nodes, [image(1), image(2)]);
  assert.deepEqual(calls.filter(({name}) => name === 'StoreCloneCatalogInventory').map(({variables}) => [variables.ids.length, variables.location]), [[100, location], [2, location]]);
  assert.equal(result.inventory.get(gid('InventoryItem', 1)), -2);
  assert.equal(result.inventory.get(gid('InventoryItem', 2)), null);
  assert.equal(result.inventory.size, 102);
});

test('rejects partial, repeated, out of order, and wrong-type census entries', async t => {
  for (const [label, rows, more, message] of [
    ['empty advancing page', [], true, /incomplete products page/],
    ['premature end', [product(9, 1)], false, /exact catalog count/],
    ['duplicate', [product(9, 1), product(9, 1)], false, /ascending order/],
    ['descending', [product(10, 1), product(9, 1)], false, /ascending order/],
    ['wrong ID type', [{...product(9, 1), id: gid('ProductVariant', 9)}, product(10, 1)], false, /invalid Product ID/],
  ]) {
    await t.test(label, async () => {
      const {query} = fixture({alter: (data, name) => name === 'StoreCloneCatalogProducts' ? {
        ...data, products: {nodes: rows, pageInfo: {hasNextPage: more}},
      } : data});
      await assert.rejects(readShopifyCatalog(shop.myshopifyDomain, {query}), message);
    });
  }
});

test('checks stable shop scope, exact counts, and the variant parent association', async t => {
  for (const [label, alter, message] of [
    ['scope switched mid-read', (data, name) => name === 'StoreCloneCatalogVariants' ? {...data, shop: {...shop, id: gid('Shop', 2)}} : data, /destination changed/],
    ['estimated count', (data, name) => name === 'StoreCloneCatalogCounts' ? {...data, productsCount: {count: 2, precision: 'AT_LEAST'}} : data, /exact product count/],
    ['count changed', (data, name, calls) => name === 'StoreCloneCatalogCounts' && calls.length > 1 ? {...data, productVariantsCount: exact(3)} : data, /catalog count changed/],
    ['unknown parent', (data, name) => name === 'StoreCloneCatalogVariants' ? {...data, productVariants: {...data.productVariants, nodes: [variant(1, 99), variant(2, 10)]}} : data, /parent product/],
    ['changed parent', (data, name) => name === 'StoreCloneCatalogVariants' ? {...data, productVariants: {...data.productVariants, nodes: [{...variant(1, 9), product: {id: gid('Product', 9), updatedAt: 'changed'}}, variant(2, 10)]}} : data, /parent product/],
  ]) {
    await t.test(label, async () => {
      const {query} = fixture({alter});
      await assert.rejects(readShopifyCatalog(shop.myshopifyDomain, {query}), message);
    });
  }
});

test('rejects changed inventory location or catalog media and checks cancellation', async () => {
  const wrongLocation = fixture({alter: (data, name) => name === 'StoreCloneCatalogInventory' ? {
    ...data, nodes: [{...data.nodes[0], inventoryLevel: {...data.nodes[0].inventoryLevel, location: {id: gid('Location', 11)}}}, data.nodes[1]],
  } : data});
  await assert.rejects(readShopifyCatalog(shop.myshopifyDomain, {query: wrongLocation.query, location}), /invalid available inventory/);
  const products = [{...product(9, 1), media: media([image(1)], 'cursor')}, product(10, 1)];
  const repeatedMedia = fixture({products, galleries: new Map([[products[0].id, {...products[0], media: media([image(1)])}]])});
  await assert.rejects(readShopifyCatalog(shop.myshopifyDomain, {query: repeatedMedia.query}), /repeated catalog media/);
  const stopped = fixture();
  await assert.rejects(readShopifyCatalog(shop.myshopifyDomain, {query: stopped.query, stop: () => stopped.calls.length > 0}), /audit stopped/);
  assert.equal(stopped.calls.length, 1);
});
