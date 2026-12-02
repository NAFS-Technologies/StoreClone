import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional, scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const origin = 'https://woo.example.com';
const conn = connection(origin, 'ck_' + 'a'.repeat(40), 'cs_' + 'b'.repeat(40));
const shop = {myshopifyDomain: 'target.myshopify.com', currencyCode: 'BDT'};
const gid = (kind, id) => `gid://shopify/${kind}/${id}`;
const [first, oldProduct, newProduct] = [1, 2, 3].map(id => gid('Product', id));
const [oldCollection, newCollection] = [8, 9].map(id => gid('Collection', id));
const couponId = gid('DiscountCodeNode', 1);
const page = nodes => ({nodes, pageInfo: {hasNextPage: false}});
const identity = key => ({value: JSON.stringify([origin, key])});
const category = {id: 8, slug: 'bronzer', name: 'Bronzer'};

function fixture({couponScope = 'product'} = {}) {
  const products = new Map([[first, 'woo:1'], [oldProduct, 'woo:2'], [newProduct, 'woo:99']]);
  const collections = new Map([[oldCollection, 'woo:category:8'], [newCollection, 'woo:category:99']]);
  const members = [first];
  const collectionWrites = [], couponWrites = [], mappingReads = [];
  let lock = null, digest = 0, coupon = null;
  let onClaim, couponProducts = [2];

  function product(id) {
    return {id, handle: 'product-' + id.split('/').at(-1), metafield: identity(products.get(id))};
  }

  function collection(id) {
    return {id, handle: id === oldCollection ? category.slug : 'other', title: id === oldCollection ? category.name : 'Other',
      updatedAt: '2026-11-29T10:00:00Z', metafield: identity(collections.get(id))};
  }

  const query = async (document, variables) => {
    if (document.startsWith('query HistoryPermissions')) return {shop, currentAppInstallation: {
      accessScopes: [{handle: 'write_products'}, {handle: 'write_discounts'}],
    }};
    if (document.startsWith('query Destination')) return {shop};
    if (document.startsWith('query ProductHandles')) return {products: page([...products.keys()].map(product))};
    if (document.startsWith('query CollectionHandles')) return {collections: page([...collections.keys()].map(collection))};
    if (document.startsWith('query StoreCloneCollectionMembers')) {
      const {ids} = variables;
      assert.ok(ids.length > 0 && ids.length <= 100);
      const nodes = ids.map(id => products.has(id) ? product(id) : collections.has(id) ? collection(id) : null);
      mappingReads.push({entity: lock && JSON.parse(lock.value).pending?.entity, nodes});
      return {nodes};
    }
    if (document.startsWith('query MappedCollectionMembers')) {
      return {collection: {...collection(variables.id), products: page(members.map(id => ({id})))}};
    }
    if (document.startsWith('query ReadAppField')) return {currentAppInstallation: {id: gid('AppInstallation', 1), metafield: lock}};
    if (document.startsWith('mutation WriteAppField')) {
      const {value, compareDigest} = variables.fields[0];
      assert.equal(compareDigest, lock?.compareDigest ?? null);
      const {pending} = JSON.parse(value);
      if (pending) onClaim?.(pending);
      lock = {value, compareDigest: String(++digest)};
      return {metafieldsSet: {metafields: [lock], userErrors: []}};
    }
    if (document.startsWith('mutation MergeCollectionMembers')) {
      const {id, sourcesToCreate} = variables.collection;
      assert.equal(id, oldCollection);
      const additions = sourcesToCreate.flatMap(({source}) => source.inclusion.selections.map(row => row.productId));
      members.push(...additions);
      collectionWrites.push(additions);
      return {collectionUpdate: {collection: {id}, job: null, userErrors: []}};
    }
    if (document.startsWith('query HistoryCoupon')) return {codeDiscountNodeByCode: coupon ? {id: coupon.id} : null};
    if (document.startsWith('query MappedCoupon')) return {codeDiscountNodes: page(coupon ? [coupon] : [])};
    if (document.startsWith('mutation HistoryCouponCreate')) {
      const {input} = variables;
      couponWrites.push(input.customerGets.items);
      coupon = {id: couponId, codeDiscount: {
        __typename: 'DiscountCodeBasic', tags: input.tags, status: 'SCHEDULED', startsAt: input.startsAt, endsAt: null,
        updatedAt: '2026-11-29T10:00:00Z', asyncUsageCount: 0, usageLimit: null, appliesOncePerCustomer: false,
        codes: page([{code: input.code}]), minimumRequirement: null, context: {__typename: 'DiscountBuyerSelectionAll'},
        combinesWith: {productDiscounts: false, orderDiscounts: false, shippingDiscounts: false}, customerGets: {
          items: {__typename: couponScope === 'product' ? 'DiscountProducts' : 'DiscountCollections'},
          value: {__typename: 'DiscountPercentage', percentage: input.customerGets.value.percentage},
        },
      }};
      return {discountCodeBasicCreate: {codeDiscountNode: coupon, userErrors: []}};
    }
    if (document.startsWith('query CouponScope')) {
      const items = couponWrites[0], type = couponScope === 'product' ? 'DiscountProducts' : 'DiscountCollections';
      const scope = couponScope === 'product'
        ? {products: page(items.products.productsToAdd.map(id => ({id}))), productVariants: page([])}
        : {collections: page(items.collections.add.map(id => ({id})))};
      return {codeDiscountNode: {id: couponId, codeDiscount: {customerGets: {items: {__typename: type, ...scope}}}}};
    }
    assert.fail('Unexpected operation ' + document.split(/[({]/)[0]);
  };

  const fetcher = url => {
    const {pathname} = new URL(url);
    let body;
    if (pathname.endsWith('/products/categories')) body = [category];
    else if (pathname.endsWith('/products')) body = [1, 2].map(id => ({id, status: 'publish', categories: [{id: 8}]}));
    else if (pathname.endsWith('/woocommerce_currency')) body = {value: 'BDT'};
    else if (pathname.endsWith('/coupons')) body = [{id: 7, code: 'MAPPED-SCOPE', discount_type: 'percent', amount: '5.00',
      ...(couponScope === 'product' ? {product_ids: couponProducts} : {product_categories: [8]})}];
    else assert.fail('Unexpected Woo path ' + pathname);
    const headers = Array.isArray(body) ? {'X-WP-Total': String(body.length), 'X-WP-TotalPages': '1'} : undefined;
    return new Response(JSON.stringify(body), {headers});
  };
  const scan = (entity, crossCheck = true) => scanAdditional(conn, {entity, authorized: true, crossCheck,
    options: entity === 'collection_merge' ? {categorySlug: category.slug} : {}}, query, fetcher);
  const execute = plan => executeAdditional(plan, {query, fetcher, sourceConnection: conn, confirmed: true});
  function switchOwner(kind) {
    const [mappings, before, after] = kind === 'product' ? [products, oldProduct, newProduct] : [collections, oldCollection, newCollection];
    const prior = mappings.get(before);
    mappings.set(before, mappings.get(after));
    mappings.set(after, prior);
  }

  return {scan, execute, switchOwner, members, collectionWrites, couponWrites, mappingReads,
    setOnClaim: callback => {onClaim = callback;}, setCouponProducts: ids => {couponProducts = ids;},
    get pending() {return lock ? JSON.parse(lock.value).pending : null;}};
}

test('collection membership rechecks the mapped product after acquiring the history claim', async () => {
  const m = fixture();
  const plan = await m.scan('collection_merge');
  assert.deepEqual(plan.records[0].payload.missing, [oldProduct]);
  let changed = false;
  m.setOnClaim(({entity}) => {
    assert.equal(entity, 'collection_merge');
    m.switchOwner('product');
    changed = true;
  });
  const results = await m.execute(plan);
  assert.equal(changed, true);
  assert.deepEqual(m.collectionWrites, []);
  assert.deepEqual(m.members, [first]);
  assert.deepEqual(results.map(row => row.status), ['review']);
  assert.equal(m.pending, null);
  assert.ok(m.mappingReads.some(({entity, nodes}) => entity === 'collection_merge' &&
    nodes.some(node => node?.id === oldProduct && node.metafield.value === identity('woo:99').value)));
  m.setOnClaim(null);
  m.switchOwner('product');
  assert.deepEqual(await m.execute(plan), [{position: 1, status: 'created', id: oldCollection}]);
  assert.deepEqual(await m.execute(plan), [{position: 1, status: 'skipped'}]);
  assert.deepEqual(m.collectionWrites, [[oldProduct]]);
});

test('scoped coupon confirmation holds changed WooCommerce mappings', async t => {
  for (const kind of ['product', 'collection']) await t.test(kind, async () => {
    const m = fixture({couponScope: kind});
    const plan = await m.scan('coupons');
    const scope = kind === 'product' ? {products: {productsToAdd: [oldProduct]}} : {collections: {add: [oldCollection]}};
    assert.deepEqual(plan.records[0].payload.input.customerGets.items, scope);
    assert.equal(plan.records[0].issue, undefined);
    m.switchOwner(kind);
    const results = await m.execute(plan);
    assert.deepEqual(m.couponWrites, []);
    assert.deepEqual(results.map(row => row.status), ['review']);
    assert.equal(m.pending, null);
    const [staleId, staleKey] = kind === 'product' ? [oldProduct, 'woo:99'] : [oldCollection, 'woo:category:99'];
    assert.ok(m.mappingReads.some(({entity, nodes}) => entity === 'coupons' &&
      nodes.some(node => node?.id === staleId && node.metafield.value === identity(staleKey).value)));
    m.switchOwner(kind);
    assert.deepEqual(await m.execute(plan), [{position: 1, status: 'created', id: couponId}]);
    assert.deepEqual(await m.execute(plan), [{position: 1, status: 'skipped'}]);
    assert.deepEqual(m.couponWrites, [scope]);
  });
});

test('full-run coupon confirmation rejects source scope drift and duplicate destinations', async () => {
  const m = fixture({couponScope: 'product'});
  const plan = await m.scan('coupons', false);
  m.setCouponProducts([1]);
  await assert.rejects(m.execute(plan), /source page changed/i);
  assert.deepEqual(m.couponWrites, []);
  assert.equal(m.pending, null);

  m.setCouponProducts([2, 2]);
  const duplicate = await m.scan('coupons', false);
  assert.ok(duplicate.records[0].issue);
  assert.equal(duplicate.records[0].payload, undefined);
});
