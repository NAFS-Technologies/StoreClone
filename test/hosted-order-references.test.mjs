import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {
  parseShopifyOrderReferenceIds,
  prepareShopifyOrderReferenceCsv,
} from '../shopify-hosted/extensions/order-audit/src/shopify-order-references.js';

const gid = (type, id) => `gid://shopify/${type}/${id}`;
const shop = {id: gid('Shop', 1), myshopifyDomain: 'order-reference-fixture.myshopify.com', currencyCode: 'BDT'};
const updatedAt = '2026-10-02T08:00:00Z';
const product = id => ({id: gid('Product', id)});
const variant = (id, parent) => ({id: gid('ProductVariant', id), product: parent});
const selectedProduct = product(101);
const otherProduct = product(202);
const variantA = variant(411, selectedProduct);
const variantB = variant(412, selectedProduct);
const alternateVariant = variant(413, selectedProduct);
const differentProductVariant = variant(422, otherProduct);
const ids = [selectedProduct.id, variantA.id, variantB.id];
const header = 'shopify_product_id,shopify_variant_id,sku,orders_with_reference,linked_line_count,original_units,current_units,unfulfilled_units,unlinked_sku_line_count,other_variant_sku_line_count';

const line = (id, child, quantity, currentQuantity, unfulfilledQuantity, sku = 'SHARED') => ({
  id: gid('LineItem', id), sku, quantity, currentQuantity, unfulfilledQuantity,
  product: child?.product ?? null, variant: child,
});

function fixture(alter = data => data) {
  const calls = [];
  const callsByOperation = new Map();
  const targets = [
    {...selectedProduct, __typename: 'Product', status: 'ACTIVE'},
    {...variantA, __typename: 'ProductVariant', sku: 'SHARED'},
    {...variantB, __typename: 'ProductVariant', sku: 'SHARED'},
  ];
  const orders = [
    {
      id: gid('Order', '9007199254740993'), updatedAt, splitAfter: 3,
      lines: [
        line(1, variantA, 5, 3, 2),
        line(2, variantA, 2, 2, 0, 'OLD-SKU'),
        line(3, null, 4, 4, 4),
        line(4, variantB, 3, 2, 1),
        line(5, alternateVariant, 4, 2, 0),
      ],
    },
    {
      id: gid('Order', '9007199254740998'), updatedAt,
      lines: [
        line(6, variantA, 2, 1, 1),
        line(7, null, 1, 1, 1),
        line(8, differentProductVariant, 6, 4, 3),
        line(9, differentProductVariant, 4, 4, 1, 'UNRELATED'),
      ],
    },
  ];
  const cursor = 'line-items-next-page';
  const orderLines = (row, nextPage = false) => {
    const split = row.splitAfter ?? row.lines.length;
    return {
      id: row.id, updatedAt: row.updatedAt,
      lineItems: {
        nodes: nextPage ? row.lines.slice(split) : row.lines.slice(0, split),
        pageInfo: {hasNextPage: !nextPage && split < row.lines.length, endCursor: !nextPage && split < row.lines.length ? cursor : null},
      },
    };
  };
  const query = async (document, variables) => {
    const operation = parse(document).definitions.find(node => node.kind === 'OperationDefinition');
    assert.equal(operation?.operation, 'query', 'Preview must issue only read-only queries');
    assert.doesNotMatch(document, /\b(?:email|phone|address|customer|billingAddress|shippingAddress|price|totalPriceSet)\b/i);
    const name = operation.name.value;
    calls.push({name, variables});
    const round = (callsByOperation.get(name) ?? 0) + 1;
    callsByOperation.set(name, round);
    let data;
    if (name === 'StoreCloneOrderReferenceTargets') {
      assert.deepEqual(new Set(variables.ids), new Set(ids));
      data = {shop, nodes: variables.ids.map(id => targets.find(row => row.id === id))};
    } else if (name === 'StoreCloneOrderIndexCount') {
      data = {
        shop, ordersCount: {count: orders.length, precision: 'EXACT'},
        currentAppInstallation: {id: gid('AppInstallation', 7), accessScopes: ['read_orders', 'read_all_orders'].map(handle => ({handle}))},
      };
    } else if (name === 'StoreCloneOrderReferenceCensus') {
      const {first, filter} = variables;
      const eligible = filter ? orders.filter(row => BigInt(row.id.split('/').at(-1)) > BigInt(filter.slice(4))) : orders;
      data = {
        shop,
        orders: {
          nodes: eligible.slice(0, first).map(({id, updatedAt}) => ({id, updatedAt})),
          pageInfo: {hasNextPage: eligible.length > first},
        },
      };
    } else if (name === 'StoreCloneOrderReferenceLines') {
      data = {shop, nodes: variables.ids.map(id => orderLines(orders.find(row => row.id === id)))};
    } else if (name === 'StoreCloneOrderReferenceLinePage') {
      assert.deepEqual(variables, {id: orders[0].id, after: cursor});
      data = {shop, order: orderLines(orders[0], true)};
    } else {
      assert.fail('Unexpected Shopify operation ' + name);
    }
    return alter(structuredClone(data), name, round);
  };
  return {calls, callsByOperation, run: options => prepareShopifyOrderReferenceCsv(ids, {query, ...options})};
}

function csvRows(files) {
  return files.flatMap(({name, csv, rows}) => {
    assert.match(name, /\.csv$/);
    const [columns, ...lines] = csv.trimEnd().split(/\r?\n/);
    assert.equal(columns, header);
    assert.equal(lines.length, rows);
    return lines.map(line => {
      const values = [...line.matchAll(/"([^"\r\n]*)"(?:,|$)/g)].map(match => match[1]);
      assert.equal(values.length, header.split(',').length);
      return values;
    });
  });
}

test('canonicalizes Shopify product and variant references and rejects ambiguous input', () => {
  assert.deepEqual(
    parseShopifyOrderReferenceIds(`101, ${variantA.id}\n${variantB.id}`),
    ids,
  );
  assert.deepEqual(parseShopifyOrderReferenceIds('9007199254740993'), [gid('Product', '9007199254740993')]);
  const maximum = Array.from({length: 100}, (_, i) => i + 1);
  assert.equal(parseShopifyOrderReferenceIds(maximum.join(' ')).length, 100);
  for (const input of ['', '0', '-1', '1.5', '1e3', '101 101', `101 ${selectedProduct.id}`,
    gid('Order', 101), `${selectedProduct.id}?test=1`, [...maximum, 101].join(' ')]) {
    assert.throws(() => parseShopifyOrderReferenceIds(input), undefined, input);
  }
});

test('counts exact product and variant links across nested line pages and isolates SKU-only evidence', async () => {
  const f = fixture();
  const result = await f.run();
  const {orderCount, lineCount, matchingOrderCount, unlinkedSkuLineCount, otherVariantSkuLineCount} = result;
  assert.deepEqual(result.shop, shop);
  assert.deepEqual({orderCount, lineCount, matchingOrderCount, unlinkedSkuLineCount, otherVariantSkuLineCount},
    {orderCount: 2, lineCount: 9, matchingOrderCount: 2, unlinkedSkuLineCount: 2, otherVariantSkuLineCount: 2});
  const rows = csvRows(result.files);
  assert.equal(rows.length, 3);
  const byVariant = new Map(rows.map(row => [row[1], row]));
  assert.deepEqual(byVariant.get(''), [selectedProduct.id, '', '', '2', '5', '16', '10', '4', '0', '0']);
  assert.deepEqual(byVariant.get(variantA.id), [selectedProduct.id, variantA.id, 'SHARED', '2', '3', '9', '6', '3', '2', '3']);
  assert.deepEqual(byVariant.get(variantB.id), [selectedProduct.id, variantB.id, 'SHARED', '1', '1', '3', '2', '1', '2', '4']);
  assert.equal(f.callsByOperation.get('StoreCloneOrderReferenceLinePage'), 2);
  assert.equal(f.callsByOperation.get('StoreCloneOrderReferenceTargets'), 2);
  assert.equal(f.calls.at(-1).name, 'StoreCloneOrderReferenceTargets');
});

test('rejects wrong target IDs, mismatched order nodes and a line page from another order', async t => {
  for (const [operation, change] of [
    ['StoreCloneOrderReferenceTargets', data => { data.nodes[0].id = otherProduct.id; }],
    ['StoreCloneOrderReferenceLines', data => { data.nodes[0].id = gid('Order', 42); }],
    ['StoreCloneOrderReferenceLinePage', data => { data.order.id = gid('Order', 42); }],
  ]) await t.test(operation, async () => {
    const f = fixture((data, name) => {
      if (name === operation) change(data);
      return data;
    });
    await assert.rejects(f.run(), error => error instanceof Error && error.code !== 'ERR_ASSERTION');
    assert.equal(f.calls.at(-1).name, operation);
  });
});

test('withholds a report if line evidence or selected SKU ownership changes during recheck', async t => {
  await t.test('line count and order timestamp remain stable while quantity changes', async () => {
    const f = fixture((data, name, round) => {
      if (name === 'StoreCloneOrderReferenceLinePage' && round === 2) data.order.lineItems.nodes[0].currentQuantity--;
      return data;
    });
    await assert.rejects(f.run(), /chang|different|recheck/i);
    assert.equal(f.callsByOperation.get('StoreCloneOrderReferenceLinePage'), 2);
  });
  await t.test('the target variant changes SKU after the observations agree', async () => {
    const f = fixture((data, name, round) => {
      if (name === 'StoreCloneOrderReferenceTargets' && round === 2) {
        data.nodes.find(row => row.id === variantA.id).sku = 'DIFFERENT';
      }
      return data;
    });
    await assert.rejects(f.run(), /chang|different|recheck/i);
    assert.equal(f.callsByOperation.get('StoreCloneOrderReferenceTargets'), 2);
  });
});

test('requires all historical order access and honors a stop before starting reads', async () => {
  const limited = fixture((data, name) => {
    if (name === 'StoreCloneOrderIndexCount') data.currentAppInstallation.accessScopes = [{handle: 'read_orders'}];
    return data;
  });
  await assert.rejects(limited.run(), /access|historical orders/i);
  assert.ok(!limited.callsByOperation.has('StoreCloneOrderReferenceLines'));
  const stopped = fixture();
  await assert.rejects(stopped.run({stop: () => true}), /stop/i);
  assert.deepEqual(stopped.calls, []);
});
