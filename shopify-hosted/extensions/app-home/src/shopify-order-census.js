import {fingerprint} from './values.js';

// App Home reports these failures through its existing order review message.
const detailedErrors = typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME;
const PAGE = 250;
const CURRENCY = /^(?:[A-Z]{3}|USDC)$/;
const COUNTS = `query StoreCloneOrderIndexCount {
  shop{id myshopifyDomain currencyCode}
  currentAppInstallation{id accessScopes{handle}}
  ordersCount(limit:null){count precision}
}`;
const ORDER_ID = /^gid:\/\/shopify\/Order\/[1-9]\d*$/;
const SHOP_ID = /^gid:\/\/shopify\/Shop\/[1-9]\d*$/;

export async function scanShopifyOrderPages({query, shop, stop, progress = () => {}}, document, evidenceFor, maxCount = Infinity) {
  const domain = shop?.myshopifyDomain, currency = shop?.currencyCode;
  if (typeof domain !== 'string' || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain) ||
      typeof currency !== 'string' || !CURRENCY.test(currency)) throw Error(detailedErrors?'Verify the Shopify store before auditing historical orders.':undefined);
  let shopId, installationId;
  async function request(operation, variables) {
    if (stop()) throw Error(detailedErrors?'Order audit stopped.':undefined);
    const data = await query(operation, variables);
    if (stop()) throw Error(detailedErrors?'Order audit stopped.':undefined);
    const actual = data?.shop;
    if (actual?.myshopifyDomain !== domain || actual.currencyCode !== currency || typeof actual.id !== 'string' ||
        !SHOP_ID.test(actual.id) || (shop.id && shop.id !== actual.id) || (shopId && shopId !== actual.id)) {
      throw Error(detailedErrors?'The Shopify destination changed during the order audit.':undefined);
    }
    shopId = actual.id;
    return data;
  }

  async function count() {
    const {ordersCount, currentAppInstallation} = await request(COUNTS);
    const {id, accessScopes} = currentAppInstallation || {};
    const scopes = Array.isArray(accessScopes) && accessScopes.map(scope => scope?.handle);
    if (typeof id !== 'string' || !id || (installationId && installationId !== id) ||
        !scopes || !scopes.includes('read_all_orders') || !scopes.some(scope => scope === 'read_orders' || scope === 'write_orders')) {
      throw Error(detailedErrors?'Shopify must grant access to all historical orders for a complete audit.':undefined);
    }
    installationId = id;
    if (ordersCount?.precision !== 'EXACT' || !Number.isSafeInteger(ordersCount.count) || ordersCount.count < 0 ||
        ordersCount.count > maxCount) {
      throw Error(detailedErrors?'Shopify did not return an exact historical order count.':undefined);
    }
    return ordersCount.count;
  }

  const total = await count(), pages = [], ids = new Set(), cursors = new Set();
  let after = null;
  do {
    const {orders} = await request(document, {first: PAGE, after});
    const size = Math.min(PAGE, total - ids.size);
    if (!Array.isArray(orders?.nodes) || orders.nodes.length !== size || orders.pageInfo?.hasNextPage !== (ids.size + size < total)) {
      throw Error(detailedErrors?'Shopify returned an incomplete historical order page.':undefined);
    }
    for (const row of orders.nodes) {
      const id = row?.id;
      if (typeof id !== 'string' || !ORDER_ID.test(id) || ids.has(id)) {
        throw Error(detailedErrors?'Shopify repeated or returned an invalid historical order ID.':undefined);
      }
      ids.add(id);
    }
    after = orders.pageInfo.hasNextPage ? orders.pageInfo.endCursor : null;
    if (orders.pageInfo.hasNextPage && (typeof after !== 'string' || !after || cursors.has(after))) {
      throw Error(detailedErrors?'Shopify historical order pagination returned an invalid cursor.':undefined);
    }
    cursors.add(after);
    // Normalize each page for the second-pass fingerprint. Shopify controls
    // which IDs belong to a cursor page even when their display order varies.
    const rows = orders.nodes.sort((a,b)=>a.id<b.id?-1:1);
    pages.push(await fingerprint(await evidenceFor(rows)));
    progress(ids.size, total);
  } while (after);
  if (await count() !== total) throw Error(detailedErrors?'The Shopify historical order count changed during the audit.':undefined);
  return {count: total, fingerprint: await fingerprint([shopId, domain, currency, installationId, total, pages])};
}
