import {fingerprint, positiveId} from '../../app-home/src/values.js';

const COHORT_TAG = 'storeclone-woocommerce';
const FILTER = `tag:${COHORT_TAG}`;
const ORDER_NUMBER = 'WooCommerce order number';
const OWN_TAG = /^scwoo-[a-f0-9]{48}$/;
const ORDER_ID = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/;
const COUNTS = `query ImportedOrderReferencesCount($filter:String!) {
  shop{id myshopifyDomain currencyCode}
  currentAppInstallation{id accessScopes{handle}}
  ordersCount(limit:null,query:$filter){count precision}
}`;
const ORDERS = `query ImportedOrderReferencesPage($after:String,$filter:String!) {
  shop{id myshopifyDomain currencyCode}
  orders(first:250,after:$after,sortKey:ID,query:$filter){
    nodes{id updatedAt sourceIdentifier tags customAttributes{key value}}
    pageInfo{hasNextPage endCursor}
  }
}`;

function revision(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const wall = Date.parse(value.slice(0, 19) + 'Z');
  return Number.isFinite(Date.parse(value)) && Number.isFinite(wall) &&
    new Date(wall).toISOString().slice(0, 19) === value.slice(0, 19) ? value : null;
}

function taggedRow(row, owners) {
  const tags = Array.isArray(row.tags) ? row.tags.filter(tag => typeof tag === 'string') : null;
  const inCohort = !!tags && tags.length === row.tags.length && tags.includes(COHORT_TAG);
  const identities = [row.sourceIdentifier, ...(tags || [])].filter(tag => typeof tag === 'string' && /^scwoo-/i.test(tag));
  const markers = new Set(identities.map(tag => tag.toLowerCase()).filter(tag => OWN_TAG.test(tag)));
  for (const tag of markers) owners.set(tag, (owners.get(tag) || 0) + 1);
  const tag = inCohort && markers.size === 1 && identities.every(value => OWN_TAG.test(value)) &&
    (row.sourceIdentifier === null || typeof row.sourceIdentifier === 'string') ? identities[0] : null;

  const attributes = Array.isArray(row.customAttributes) ? row.customAttributes : null;
  const values = attributes?.filter(attribute => attribute?.key === ORDER_NUMBER).map(attribute => attribute.value);
  const value = values?.length === 1 && typeof values[0] === 'string' ? values[0].trim() : '';
  const id = /^\d{1,24}$/.test(value) ? Number(value) : 0;
  const number = inCohort && positiveId(id) && attributes.every(attribute => typeof attribute?.key === 'string') ? id : null;
  return {
    reference: {shopifyId: row.id, tag, number, updatedAt: revision(row.updatedAt)},
    evidence: [row.id, row.updatedAt, row.sourceIdentifier, tags?.sort(), inCohort, values, tag, number],
  };
}

async function readCohort(query, shop, stop) {
  const domain = shop?.myshopifyDomain, currency = shop?.currencyCode;
  if (typeof domain !== 'string' || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain) ||
      typeof currency !== 'string' || !/^(?:[A-Z]{3}|USDC)$/.test(currency)) {
    throw Error('Verify the Shopify store before checking imported orders.');
  }
  let shopId, installationId;
  async function request(document, variables) {
    if (stop()) throw Error('Order audit stopped.');
    const result = await query(document, variables);
    if (stop()) throw Error('Order audit stopped.');
    const actual = result?.shop;
    if (actual?.myshopifyDomain !== domain || actual.currencyCode !== currency || typeof actual.id !== 'string' ||
        !/^gid:\/\/shopify\/Shop\/[1-9]\d*$/.test(actual.id) || (shop.id && shop.id !== actual.id) || (shopId && shopId !== actual.id)) {
      throw Error('The Shopify destination changed while checking imported orders.');
    }
    shopId = actual.id;
    return result;
  }

  async function countOrders() {
    const {ordersCount, currentAppInstallation} = await request(COUNTS, {filter: FILTER});
    const {id, accessScopes} = currentAppInstallation || {};
    const scopes = Array.isArray(accessScopes) && accessScopes.map(scope => scope?.handle);
    if (typeof id !== 'string' || !id || (installationId && installationId !== id) || !scopes ||
        !scopes.includes('read_all_orders') || !(scopes.includes('read_orders') || scopes.includes('write_orders'))) {
      throw Error('Shopify must grant access to all historical orders for a complete audit.');
    }
    installationId = id;
    if (ordersCount?.precision !== 'EXACT' || !Number.isSafeInteger(ordersCount.count) || ordersCount.count < 0) {
      throw Error('Shopify did not return an exact count of StoreClone-tagged orders.');
    }
    return ordersCount.count;
  }

  const count = await countOrders();
  if (count > 25000) throw Error('The StoreClone-tagged order count exceeds Shopify’s 25,000-order pagination limit.');
  const items = [], ids = new Set(), owners = new Map(), cursors = new Set();
  let after = null;
  do {
    const {orders} = await request(ORDERS, {after, filter: FILTER});
    const nodes = orders?.nodes, page = orders?.pageInfo;
    const more = page?.hasNextPage, cursor = page?.endCursor;
    if (!Array.isArray(nodes) || nodes.length > 250 || typeof more !== 'boolean' || items.length + nodes.length > count ||
        more !== (items.length + nodes.length < count) || (after !== null && !nodes.length) ||
        (more && (!nodes.length || typeof cursor !== 'string' || !cursor || cursors.has(cursor)))) {
      throw Error('Shopify returned an incomplete StoreClone-tagged order page.');
    }
    for (const row of nodes) {
      const id = row?.id;
      if (typeof id !== 'string' || !ORDER_ID.test(id) || ids.has(id)) {
        throw Error('Shopify returned an invalid or repeated StoreClone-tagged order ID.');
      }
      ids.add(id);
      items.push(taggedRow(row, owners));
    }
    after = more ? cursor : null;
    if (after) cursors.add(after);
  } while (after);
  if (await countOrders() !== count) throw Error('The number of StoreClone-tagged orders changed during the audit.');
  items.sort((a, b) => {
    const left = a.reference.shopifyId, right = b.reference.shopifyId;
    return left.length - right.length || (left < right ? -1 : 1);
  });
  const references = items.map(({reference}) => reference), evidence = items.map(item => item.evidence);
  for (const row of references) if (row.tag && owners.get(row.tag) !== 1) row.tag = null;
  return {references, count, signature: await fingerprint([shopId, domain, currency, installationId, count, evidence])};
}

export async function readImportedOrderReferences(query, shop, {stop = () => false} = {}) {
  const {references, count, signature} = await readCohort(query, shop, stop);
  async function verify() {
    const current = await readCohort(query, shop, stop);
    if (current.signature !== signature) throw Error('The StoreClone-tagged order evidence changed during the audit.');
    return signature;
  }
  return {references, count, verify};
}
