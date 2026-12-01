import {createHistoricalOrderReviewer, pageCheck, verifyAccess} from '../../app-home/src/additional.js';
import {adminQuery} from '../../app-home/src/admin.js';
import {translate} from '../../app-home/src/i18n.js';
import {fingerprint} from '../../app-home/src/values.js';
import {wooRead} from '../../app-home/src/woo.js';
import {loadShopifyOrderIndex} from './shopify-order-index.js';

const PAGE = 100;
const CENSUS_CONCURRENCY = 4;
const PROJECTED_FIELDS = 'id,date_modified_gmt,number,date_created_gmt,total,currency,status';
const FILE_BYTES = 512 * 1024;
const FIELDS = [
  'order_summary_match', 'processed_at_match', 'currency_match', 'presentment_currency_match',
  'grand_total_match', 'tax_total_match', 'current_total_match', 'current_tax_total_match',
  'total_received_match', 'total_refunded_match', 'net_payment_match', 'financial_status_match',
  'fulfillment_status_match', 'cancellation_match', 'payment_ledger_match', 'refund_record_match', 'closed_at_match',
  'catalog_mapping_match', 'line_items_match', 'line_amounts_match', 'line_source_identity_match',
  'shipping_lines_match', 'discount_codes_match', 'customer_link_match', 'billing_address_match',
  'shipping_address_match', 'buyer_email_match', 'buyer_phone_match', 'order_note_match',
  'source_attributes_match', 'shipment_tracking_match',
];
const HEADER = ['source_order_id', 'source_order_hash', 'match', 'review_reason', ...FIELDS].join(',') + '\r\n';
const VERDICTS = new Set(['matched', 'review', 'missing', 'ambiguous']);
const REASONS = new Set(['invalid_source', 'destination_unavailable']);
const ORDER_STATUSES = new Set(['completed', 'processing', 'on-hold', 'pending', 'cancelled', 'failed', 'refunded']);
const sourceChanged = () => Error(translate('z4k'));

function revision(value) {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value.endsWith('Z') ? value : value + 'Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19) ? parsed : null;
}

const cell = (value, limit) => typeof value === 'string' && value.length <= limit ? value : null;
function project(row) {
  return {
    id: row.id, modified: revision(row.date_modified_gmt),
    number: cell(row.number, 255), date_created_gmt: cell(row.date_created_gmt, 32),
    total: cell(row.total, 24), currency: cell(row.currency, 3), status: cell(row.status, 32),
  };
}

function sameOrder(a, b) {
  return a.id === b?.id && a.modified === b.modified && a.number === b.number && a.date_created_gmt === b.date_created_gmt &&
    a.total === b.total && a.currency === b.currency && a.status === b.status;
}

async function census(read, progress, expected) {
  const rows = [];
  let previousId = 0, scanned = 0;
  const fetchPage = async page => {
    const response = await read('orders', {page, per_page: PAGE, orderby: 'id', order: 'asc', _fields: PROJECTED_FIELDS});
    const count = pageCheck(response, page, PAGE);
    return {...count, body: response.body};
  };
  const first = await fetchPage(1);
  const {total, pages} = first;
  if (expected && total !== expected.length) throw sourceChanged();
  const collect = page => {
    if (page.total !== total || page.pages !== pages) throw sourceChanged();
    for (const value of page.body) {
      const row = project(value);
      if (row.id <= previousId || expected && !sameOrder(row, expected[scanned])) throw sourceChanged();
      if (!expected) rows.push(row);
      scanned++;
      previousId = row.id;
    }
    progress(scanned, total);
  };
  collect(first);
  for (let start = 2; start <= pages; start += CENSUS_CONCURRENCY) {
    const batch = await Promise.allSettled(Array.from({length: Math.min(CENSUS_CONCURRENCY, pages - start + 1)}, (_, i) => fetchPage(start + i)));
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason;
      collect(result.value);
    }
  }
  if (scanned !== total) throw sourceChanged();
  return rows;
}

export async function prepareOrderAuditCsv(conn, {
  query = adminQuery, fetcher = fetch, reviewPage, expectedDomain,
  loadIdentity = loadShopifyOrderIndex,
  progress = () => {}, stop = () => false, maxBytes = FILE_BYTES,
} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= HEADER.length || maxBytes > FILE_BYTES) throw sourceChanged();
  const checkStop = () => {if (stop()) throw Error(translate('y1t'));};
  const nativeRead = wooRead(conn, fetcher);
  const read = async (...args) => {
    checkStop();
    const result = await nativeRead(...args);
    checkStop();
    return result;
  };
  const readOnlyQuery = async (document, variables) => {
    checkStop();
    // The release build can remove an operation name or use GraphQL query shorthand.
    if (typeof document !== 'string' || !/^\s*(?:query(?=[\s({])|\{)/.test(document) || /\b(?:mutation|subscription)\b/.test(document)) {
      throw Error('The order audit accepts read-only Shopify queries.');
    }
    const result = await query(document, variables);
    checkStop();
    return result;
  };
  const shop = await verifyAccess(readOnlyQuery, 'orders_audit');
  if (!shop.myshopifyDomain || !shop.currencyCode || expectedDomain && expectedDomain !== shop.myshopifyDomain) throw Error(translate('z6h'));
  const reviewer = reviewPage ?? createHistoricalOrderReviewer(readOnlyQuery);
  const source = await census(read, (done, total) => progress({phase: 'source', done, total}));
  const sourceFingerprint = await fingerprint(source);
  const identity = loadIdentity && await loadIdentity({query:readOnlyQuery, stop, shop, origin:conn.url, progress:(done,total) => progress({phase:'destination',done,total})});
  const classify = async row => {
    const created = revision(row.date_created_gmt);
    const eligible = identity && row.modified !== null && created !== null && created <= Date.now() && row.number?.trim() &&
      /^\d+(?:\.\d{1,2})?$/.test(row.total || '') && row.currency === shop.currencyCode && ORDER_STATUSES.has(row.status);
    if (eligible && identity.classify) {
      const result = await identity.classify(row);
      if (!/^[a-f0-9]{64}$/.test(result?.hash || '')) throw sourceChanged();
      return {hash:result.hash, candidate:result.candidate !== false};
    }
    const hash = await fingerprint([conn.url, 'orders', row.id]);
    return {hash, candidate:!eligible || await identity.hasCandidate?.(row, hash) !== false};
  };
  const counts = {source: source.length, audited: 0, matched: 0, review: 0, missing: 0, ambiguous: 0};
  const coverage = {details:0, indexedMissing:0};
  const files = [];
  let lines = [], bytes = HEADER.length;
  const flush = () => {
    if (!lines.length) return;
    files.push({name: `storeclone-order-audit-${files.length + 1}.csv`, rows: lines.length, bytes, csv: HEADER + lines.join('')});
    lines = [];
    bytes = HEADER.length;
  };
  const batchSize = identity ? 10 * PAGE : PAGE;
  for (let offset = 0; offset < source.length; offset += batchSize) {
    const pinned = source.slice(offset, offset + batchSize), classified = [];
    for (let start = 0; start < pinned.length; start += PAGE) {
      checkStop();
      classified.push(...await Promise.all(pinned.slice(start, start + PAGE).map(classify)));
    }
    const candidates = pinned.filter((_, i) => classified[i].candidate), details = new Map();
    for (let start = 0; start < candidates.length; start += PAGE) {
      const requested = candidates.slice(start, start + PAGE);
      const response = await read('orders', {page: 1, per_page: requested.length, orderby: 'id', order: 'asc', include: requested.map(row => row.id).join(',')});
      if (pageCheck(response, 1, requested.length).total !== requested.length || response.body.some((row, i) => !sameOrder(project(row), requested[i]))) throw sourceChanged();
      const records = await reviewer({rows: response.body, read, query: readOnlyQuery, shop, stop, origin: conn.url});
      checkStop();
      if (!Array.isArray(records) || records.length !== requested.length || records.some((record, i) => record?.id !== requested[i].id)) throw sourceChanged();
      for (const record of records) details.set(record.id, record);
    }
    coverage.details += details.size;
    coverage.indexedMissing += pinned.length - details.size;
    for (const [i, {id, modified}] of pinned.entries()) {
      const {hash, candidate} = classified[i];
      const record = candidate ? details.get(id) : {match:'missing'};
      const fields = FIELDS.map(key => modified === null || !record[key] ? '' : VERDICTS.has(record[key]) ? record[key] : 'review');
      const matchedFields = fields.every(value => !value || value === 'matched');
      const reason = modified === null ? 'unverifiable_revision' : REASONS.has(record.reason) ? record.reason : '';
      const match = reason || !VERDICTS.has(record.match) || record.match === 'matched' && !matchedFields ? 'review' : record.match;
      const line = [id, hash, match, reason, ...fields].map(value => '"' + value + '"').join(',') + '\r\n';
      if (HEADER.length + line.length > maxBytes) throw sourceChanged();
      if (bytes + line.length > maxBytes) flush();
      lines.push(line);
      bytes += line.length;
      counts[match]++;
      counts.audited++;
    }
    progress({phase: 'audit', done: counts.audited, total: counts.source});
  }
  await census(read, (done, total) => progress({phase: 'verify', done, total}), source);
  await identity?.verify?.();
  if (counts.audited !== source.length) throw sourceChanged();
  const current = await verifyAccess(readOnlyQuery, 'orders_audit');
  if (current.myshopifyDomain !== shop.myshopifyDomain || current.currencyCode !== shop.currencyCode) throw Error(translate('z6h'));
  checkStop();
  flush();
  return {shop, counts, coverage, files, sourceFingerprint};
}
