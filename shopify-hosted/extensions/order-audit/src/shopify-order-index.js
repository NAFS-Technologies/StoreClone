import {adminQuery} from '../../app-home/src/admin.js';
import {publicHttps} from '../../app-home/src/catalog.js';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {scanShopifyOrderPages} from '../../app-home/src/shopify-order-census.js';
import {batches, fingerprint, positiveId, utf8} from '../../app-home/src/values.js';

const SHOP = 'query StoreCloneOrderIdentityShop{shop{id myshopifyDomain currencyCode}}';
const EXPORT_FILENAME = 'storeclone-shopify-order-identities';
const FILE_BYTES = 512 * 1024;
const ORDERS = `query StoreCloneOrderIndexPage($first:Int!,$after:String) {
  shop{id myshopifyDomain currencyCode}
  orders(first:$first,after:$after,sortKey:ID){
    nodes{
      id updatedAt name sourceIdentifier tags processedAt
      totalPriceSet{shopMoney{amount currencyCode} presentmentMoney{amount currencyCode}}
      currentTotalPriceSet{shopMoney{amount currencyCode} presentmentMoney{amount currencyCode}}
    }
    pageInfo{hasNextPage endCursor}
  }
}`;
const REFERENCES = `query StoreCloneOrderReferenceCensus($first:Int!,$after:String) {
  shop{id myshopifyDomain currencyCode}
  orders(first:$first,after:$after,sortKey:ID){nodes{id updatedAt} pageInfo{hasNextPage endCursor}}
}`;
const OWN_TAG = /^scwoo-[a-f0-9]{48}$/;
const CURRENCY = /^(?:[A-Z]{3}|USDC)$/;
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/;

function dateDay(value, woo = false) {
  const match = typeof value === 'string' && value.match(STAMP);
  if (!match || (!woo && !match[3]) || (woo && match[3] && match[3] !== 'Z')) return '';
  const [, wall, fraction = '', zone = 'Z'] = match;
  const local = Date.parse(wall + fraction + 'Z');
  const timestamp = Date.parse(wall + fraction + zone);
  if (!Number.isFinite(local) || !Number.isFinite(timestamp) || new Date(local).toISOString().slice(0, 19) !== wall) return '';
  return new Date(timestamp).toISOString().slice(0, 10);
}

function amountKey(value, negativeAllowed = false) {
  const parts = typeof value === 'string' && value.match(/^(-?)(\d{1,30})(?:\.(\d{1,20}))?$/);
  if (!parts || (parts[1] && !negativeAllowed)) return '';
  const [, sign, whole, fraction = ''] = parts;
  const key = `${whole.replace(/^0+(?=\d)/, '')}.${fraction.replace(/0+$/, '')}`;
  return key === '0.' ? key : sign + key;
}

function numberKey(value) {
  const input = positiveId(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!input || input.length > 255 || /[\p{Cc}\p{Cs}]/u.test(input)) return '';
  return input.replace(/^#/, '').toLowerCase();
}

function numberKeys(key) {
  const digits = key.match(/^\D*(\d+)\D*$/)?.[1];
  return digits ? [key, digits.replace(/^0+(?=\d)/, '')] : [key];
}

function moneyKey(day, amount, currency) {
  return `${day}:${currency}:${amount}`;
}
export {dateDay, amountKey, numberKey, numberKeys, moneyKey};

function identityIndex() {
  return {markerOwners:new Map(), numbers:new Set(), money:new Set(), complete:true, markersComplete:true};
}

function readEvidence(row, index) {
  const {name, sourceIdentifier, tags, processedAt, totalPriceSet, currentTotalPriceSet} = row;
  const validMarkers = (sourceIdentifier === null || typeof sourceIdentifier === 'string') &&
    Array.isArray(tags) && tags.every(tag => typeof tag === 'string');
  if (!validMarkers) index.markersComplete = false;
  const orderName = numberKey(name);
  const source = numberKey(sourceIdentifier);
  const day = dateDay(processedAt);
  const markers = new Map();
  for (const raw of [sourceIdentifier, ...(Array.isArray(tags) ? tags : [])]) {
    const marker = numberKey(raw);
    if (!OWN_TAG.test(marker)) continue;
    markers.set(marker, raw === marker && markers.get(marker) !== false);
  }
  for (const [marker, exact] of markers) {
    const previous = index.markerOwners.get(marker);
    const unambiguous = exact && markers.size === 1 && (previous === undefined || previous === row.id);
    index.markerOwners.set(marker, unambiguous ? row.id : null);
  }
  if (!validMarkers || !orderName || !day || !dateDay(row.updatedAt) || (sourceIdentifier?.trim() && !source)) return false;
  for (const key of [...numberKeys(orderName), ...numberKeys(source)]) if (key && !OWN_TAG.test(key)) index.numbers.add(key);
  for (const money of [totalPriceSet?.shopMoney, totalPriceSet?.presentmentMoney, currentTotalPriceSet?.shopMoney, currentTotalPriceSet?.presentmentMoney]) {
    const amount = amountKey(money?.amount, true);
    if (!amount || typeof money?.currencyCode !== 'string' || !CURRENCY.test(money.currencyCode)) return false;
    index.money.add(moneyKey(day, amount, money.currencyCode));
  }
  return true;
}

function evidenceFingerprint(row) {
  const {id, name, updatedAt, sourceIdentifier, tags, processedAt, totalPriceSet, currentTotalPriceSet} = row;
  const values = set => [set?.shopMoney?.amount, set?.shopMoney?.currencyCode, set?.presentmentMoney?.amount, set?.presentmentMoney?.currencyCode];
  return [id, updatedAt, name, sourceIdentifier, Array.isArray(tags) ? [...tags].sort() : tags, processedAt,
    ...values(totalPriceSet), ...values(currentTotalPriceSet)];
}

export function scanShopifyOrderCensus({observePage,...options}, index) {
  return scanShopifyOrderPages(options, observePage ? REFERENCES : ORDERS, async nodes => {
    if (index) for (const row of nodes) if (!readEvidence(row, index)) index.complete = false;
    return observePage
      ? [nodes.map(({id,updatedAt}) => [id,updatedAt]), await observePage(nodes)]
      : nodes.map(evidenceFingerprint);
  }, observePage ? 25000 : Infinity);
}

export async function loadShopifyOrderIndex({query = adminQuery, shop, origin, stop = () => false, progress = () => {}} = {}) {
  const source = publicHttps(origin);
  if (origin !== source.origin + source.pathname.replace(/\/+$/, '')) {
    throw Error('Verify the WooCommerce connection before auditing historical orders.');
  }
  const index = identityIndex();
  const options = {query, shop, stop, progress};
  const snapshot = await scanShopifyOrderCensus(options, index);
  async function classify(row, expectedHash) {
    if (stop()) throw Error('Order audit stopped.');
    if (!positiveId(row?.id)) return {hash: null, candidate: true};
    const hash = await fingerprint([origin, 'orders', row.id]);
    if (stop()) throw Error('Order audit stopped.');
    const number = numberKey(row.number), day = dateDay(row.date_created_gmt, true), amount = amountKey(row.total);
    const currency = typeof row.currency === 'string' && CURRENCY.test(row.currency) && row.currency;
    const markerOwner = index.markersComplete ? index.markerOwners.get('scwoo-' + hash.slice(0, 48)) : null;
    const candidate = !index.complete || (expectedHash !== undefined && hash !== expectedHash) ||
      !number || !day || !amount || !currency || markerOwner !== undefined ||
      index.numbers.has(String(row.id)) || numberKeys(number).some(key => index.numbers.has(key)) ||
      index.money.has(moneyKey(day, amount, currency));
    return {hash, candidate, ...(markerOwner !== undefined ? {markerOwner} : {})};
  }
  async function verify() {
    const current = await scanShopifyOrderCensus(options);
    if (current.fingerprint !== snapshot.fingerprint) throw Error('The Shopify historical order evidence changed during the audit.');
    return current.fingerprint;
  }
  return {...snapshot, classify, hasCandidate: async (row, hash) => (await classify(row, hash)).candidate, verify};
}

function* identityEvidence(index) {
  for (const [marker, owner] of index.markerOwners) yield [owner ? 'marker' : 'marker_conflict', marker, owner || ''];
  for (const number of index.numbers) yield ['legacy_number', number, ''];
  for (const amount of index.money) yield ['legacy_day_amount', amount, ''];
}

export function compareEvidence(left, right) {
  for (let i = 0; i < left.length; i++) {
    if (left[i] < right[i]) return -1;
    if (left[i] > right[i]) return 1;
  }
  return 0;
}

export async function prepareShopifyOrderIdentityCsv({query = adminQuery, stop = () => false, progress = () => {}} = {}) {
  const checkStop = () => { if (stop()) throw Error('Order audit stopped.'); };
  checkStop();
  const {shop} = await query(SHOP) || {};
  if (!/^gid:\/\/shopify\/Shop\/[1-9]\d*$/.test(shop?.id || '')) {
    throw Error('Verify the Shopify store before auditing historical orders.');
  }
  const scan = (phase, collect) => scanShopifyOrderCensus({query, shop, stop, progress:(done,total) => progress({phase,done,total})}, collect);
  const index = identityIndex();
  const snapshot = await scan('destination', index);
  if (!index.complete || !index.markersComplete) throw Error('Shopify returned incomplete historical order evidence.');
  if ((await scan('verify')).fingerprint !== snapshot.fingerprint) {
    throw Error('The Shopify historical order evidence changed during the audit.');
  }

  const sourceMarkers = index.markerOwners.size;
  const conflicts = [...index.markerOwners.values()].filter(owner => !owner).length;
  const evidence = [...identityEvidence(index)];
  for (const batch of batches(evidence,128)) {
    checkStop();
    await Promise.all(batch.map(async tuple => {
      const [type, key] = tuple;
      if (type.startsWith('legacy_')) tuple[1] = await fingerprint([type,key]);
    }));
  }
  checkStop();
  evidence.sort(compareEvidence);
  const metadata = {shopify_domain:shop.myshopifyDomain, snapshot_sha256:snapshot.fingerprint, shopify_orders:snapshot.count,
    evidence_rows:evidence.length, evidence_sha256:await fingerprint(evidence)};
  checkStop();
  evidence.unshift(['snapshot', '', '']);
  const files = [];
  function writePart(rows) {
    const csv = exportCsv(rows);
    const bytes = utf8(csv).length;
    if (bytes > FILE_BYTES) {
      if (rows.length === 1) throw Error('An order identity row exceeds the CSV size limit.');
      const midpoint = Math.ceil(rows.length / 2);
      writePart(rows.slice(0, midpoint));
      writePart(rows.slice(midpoint));
      return;
    }
    files.push({name:`${EXPORT_FILENAME}-${files.length + 1}.csv`, rows:rows.length, bytes, csv});
  }
  for (const batch of batches(evidence,2500)) {
    checkStop();
    writePart(batch.map(([record_type, evidence_key, shopify_order_id]) => ({...metadata, record_type, evidence_key, shopify_order_id})));
  }
  checkStop();
  return {files, orderIdentity:{shopifyOrders:snapshot.count, sourceMarkers, conflicts}};
}
