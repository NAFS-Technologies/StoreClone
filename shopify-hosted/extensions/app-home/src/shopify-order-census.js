import {fingerprint} from './values.js';

// App Home reports these failures through its existing order review message.
const detailedErrors = typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME;
const PAGE = 110;
const CURRENCY = /^(?:[A-Z]{3}|USDC)$/;
const COUNTS = `query StoreCloneOrderIndexCount {
  shop{id myshopifyDomain currencyCode}
  currentAppInstallation{id accessScopes{handle}}
  ordersCount(limit:null){count precision}
}`;
const ORDER_ID = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/;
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

  const total = await count(), pages = [];
  let scanned = 0, last = '0';
  do {
    const {orders} = await request(document, {first: PAGE, filter: last === '0' ? null : `id:>${last}`});
    const size = Math.min(PAGE, total - scanned);
    if (!Array.isArray(orders?.nodes) || orders.nodes.length !== size || orders.pageInfo?.hasNextPage !== (scanned + size < total)) {
      throw Error(detailedErrors?'Shopify returned an incomplete historical order page.':undefined);
    }
    // In Admin actions, normalize rows returned out of ID order. The range and
    // exact cardinality checks still catch skipped IDs and repeated boundaries.
    if(typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME){
      orders.nodes.sort((a,b)=>a.id.length-b.id.length||(a.id<b.id?-1:1));
    }
    for (const row of orders.nodes) {
      const next = typeof row?.id === 'string' && row.id.match(ORDER_ID)?.[1];
      if (!next || next.length < last.length || (next.length === last.length && next <= last)) {
        throw Error(detailedErrors?'Shopify historical order IDs did not advance in ascending order.':undefined);
      }
      last = next;
    }
    pages.push(await fingerprint(await evidenceFor(orders.nodes)));
    scanned += size;
    progress(scanned, total);
  } while (scanned < total);
  if (await count() !== total) throw Error(detailedErrors?'The Shopify historical order count changed during the audit.':undefined);
  return {count: total, fingerprint: await fingerprint([shopId, domain, currency, installationId, total, pages])};
}
