import {adminQuery} from '../../app-home/src/admin.js';
import {publicHttps} from '../../app-home/src/catalog.js';
import {fingerprint, positiveId} from '../../app-home/src/values.js';
import {scanShopifyOrderPages} from '../../app-home/src/shopify-order-census.js';

const ORDERS = `query StoreCloneOrderIndexPage($first:Int!,$filter:String) {
  shop{id myshopifyDomain currencyCode}
  orders(first:$first,sortKey:ID,query:$filter){
    nodes{
      id updatedAt name sourceIdentifier tags processedAt
      totalPriceSet{shopMoney{amount currencyCode} presentmentMoney{amount currencyCode}}
      currentTotalPriceSet{shopMoney{amount currencyCode} presentmentMoney{amount currencyCode}}
    }
    pageInfo{hasNextPage}
  }
}`;
const REFERENCES = `query StoreCloneOrderReferenceCensus($first:Int!,$filter:String) {
  shop{id myshopifyDomain currencyCode}
  orders(first:$first,sortKey:ID,query:$filter){nodes{id updatedAt} pageInfo{hasNextPage}}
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

function readEvidence(row, index) {
  const {name, sourceIdentifier, tags, processedAt, totalPriceSet, currentTotalPriceSet} = row;
  const validMarkers = (sourceIdentifier === null || typeof sourceIdentifier === 'string') &&
    Array.isArray(tags) && tags.every(tag => typeof tag === 'string');
  if (!validMarkers) index.markersComplete = false;
  const orderName = numberKey(name);
  const source = numberKey(sourceIdentifier);
  const day = dateDay(processedAt);
  const markers = [source, ...(Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string').map(tag => tag.trim().toLowerCase()) : [])];
  for (const marker of markers) {
    if (!OWN_TAG.test(marker)) continue;
    const previous = index.markerOwners.get(marker);
    index.markerOwners.set(marker, previous === undefined || previous === row.id ? row.id : null);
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
  const index = {markerOwners: new Map(), numbers: new Set(), money: new Set(), complete: true, markersComplete: true};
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
