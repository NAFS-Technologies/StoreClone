import {createHistoricalOrderReviewer, isOrderNormalizationReason, pageCheck, preflightMissingHistoricalOrders, verifyAccess} from '../../app-home/src/additional.js';
import {adminQuery} from '../../app-home/src/admin.js';
import {ORDER_TOTAL_DISCREPANCIES} from '../../app-home/src/history-normalize.js';
import {ARCHIVE_WOO_PRODUCT_FIELDS} from '../../app-home/src/order-archive-receipts.js';
import {translate} from '../../app-home/src/i18n.js';
import {fingerprint, positiveId} from '../../app-home/src/values.js';
import {wooRead} from '../../app-home/src/woo.js';
import {readImportedOrderReferences} from './imported-order-source.js';
import {pinOrderLineEvidence,reviewImportedOrderLines,unavailableOrderLineEvidence} from './imported-order-lines.js';
import {CONTACT_FIELDS,reviewOrderContacts} from './order-contact-audit.js';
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
  'catalog_mapping_match', 'catalog_source_link_match', 'line_items_match', 'line_amounts_match', 'line_source_identity_match',
  'shipping_lines_match', 'discount_codes_match', 'customer_link_match', 'customer_source_link_match', 'billing_address_match',
  'shipping_address_match', 'buyer_email_match', 'buyer_phone_match', 'order_note_match',
  'source_attributes_match', 'shipment_tracking_match',
];
const CATALOG_COLUMNS = ['catalog_mapping_issue', 'catalog_source_product_id', 'catalog_source_variation_id'];
const CATALOG_ISSUES = new Set([
  'source_product_unverified', 'source_variant_unverified', 'source_sku_conflict',
  'product_mapping_unavailable', 'duplicate_product_marker', 'shopify_product_unavailable', 'shopify_product_provenance',
  'shopify_variant_unverified', 'shopify_variant_missing', 'shopify_variant_sku_conflict', 'variant_options_conflict',
  'shipping_requirement_conflict', 'legacy_sku_unverified', 'legacy_barcode_conflict', 'legacy_barcode_unverified',
]);
const COLUMNS = ['source_order_id', 'source_order_hash', 'match', 'review_reason', ...FIELDS, ...CATALOG_COLUMNS];
const PREFLIGHT_COLUMNS = ['source_normalization_preflight','catalog_link_preflight','customer_link_preflight','refund_preflight','discount_preflight',
  'source_normalization_reason','source_total_discrepancies'];
const sourceCustomerType = id => positiveId(id) ? 'registered' : id === 0 ? 'guest' : 'unverified';
const CUSTOMER_LINK_ISSUES = new Set(['owner_missing','source_marker_missing','owner_conflict','profile_unverified','lookup_unverified']);
const PREFLIGHT_VERDICTS = new Set(['passed','review','guest','not_applicable']);
const LINE_AMOUNT_COLUMNS = [
  'woo_original_subtotal','woo_discount','woo_net_total',
  'shopify_original_subtotal','shopify_discount_allocation','shopify_net_total',
];
const LINE_COLUMNS = [
  'source_order_id','source_line_id','destination_line_id','source_product_id','source_variation_id',
  'expected_variant_id','provisional_variant_id','native_variant_id','line_identity','variant_link','catalog_source_link','catalog_mapping_issue',
  'historical_catalog_link','expected_product_id','native_product_id',
  'current_quantity_match','subtotal_match','discount_match','tax_match','requires_shipping_match',
  'line_currency',...LINE_AMOUNT_COLUMNS,'line_money_representation',
];
const LINE_MONEY_REPRESENTATIONS = new Set(['native_exact','net_price_flattened','money_mismatch']);
const VERDICTS = new Set(['matched', 'review', 'missing', 'ambiguous']);
const CONTACT_VERDICTS = new Set(['matched','eligible','review','source_absent','tax_review','native_write_unavailable']);
const CONTACT_REASONS = new Set(['customer_link_unverified','financial_state_unverified']);
const REASONS = new Set(['invalid_source', 'destination_unavailable', 'unverified_reference', 'source_order_unavailable', 'destination_reference_mismatch', 'source_changed', 'source_unrechecked', 'unverifiable_revision', 'source_dependency_changed', 'source_dependency_unverified', 'destination_catalog_changed']);
const LINE_STATUSES = new Set([...REASONS,'matched','ambiguous_line','source_line_unverified','destination_line_unverified','source_lines_unverified','destination_lines_unverified','no_lines']);
const VARIANT_STATUSES = new Set(['matched','missing','conflict','unverified','not_applicable']);
const ARCHIVE_LINKS = new Set(['parent_only','retired_unlinked']);
export const ORDER_STATUSES = new Set(['completed', 'processing', 'on-hold', 'pending', 'cancelled', 'failed', 'refunded']);
const sourceChanged = () => Object.assign(Error(translate('z4k')), {code:'SOURCE_CHANGED'});
const AUDIT_TAG = /^scwoo-[a-f0-9]{48}$/;
const ORDER_ID = /^gid:\/\/shopify\/Order\/[1-9]\d*$/;

function revision(value) {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value.endsWith('Z') ? value : value + 'Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19) ? parsed : null;
}
export {revision as orderAuditRevision};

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

async function census(read, progress) {
  const newest = await read('orders', {page:1, per_page:1, orderby:'id', order:'desc', _fields:'id'});
  const {total} = pageCheck(newest, 1, 1);
  const upper = newest.body[0]?.id ?? 0;
  if (total > upper) throw sourceChanged();
  if (!total) { progress(0, 0); return []; }
  const pages = Math.ceil(total / PAGE);
  const rows = [];
  let previousId = 0;
  const fetchPage = async (page, fields = PROJECTED_FIELDS) => {
    const response = await read('orders', {page, per_page:PAGE, orderby:'id', order:'asc', _fields:fields});
    const current = pageCheck(response, page, PAGE);
    const pinned = response.body.filter(row => row.id <= upper);
    if (current.total < total || pinned.length !== Math.min(PAGE, total - (page - 1) * PAGE)) throw sourceChanged();
    return pinned;
  };
  for (let start = 1; start <= pages; start += CENSUS_CONCURRENCY) {
    const batch = await Promise.allSettled(Array.from({length: Math.min(CENSUS_CONCURRENCY, pages - start + 1)}, (_, i) => fetchPage(start + i)));
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason;
      for (const row of result.value) {
        if (row.id <= previousId) throw sourceChanged();
        rows.push(project(row));
        previousId = row.id;
      }
      progress(rows.length, total);
    }
  }
  if (rows.length !== total || previousId !== upper) throw sourceChanged();
  // Confirm the starting upper ID still occupies its original position after the offset scan.
  const tail = await fetchPage(pages, 'id');
  if (tail.some((row,i) => row.id !== rows[(pages - 1) * PAGE + i].id)) throw sourceChanged();
  return rows;
}

function dependencyOrders(rows, [path, params]) {
  const refund = /^orders\/([1-9]\d*)\/refunds$/.exec(path);
  if (refund) return [Number(refund[1])];
  const variation = /^products\/([1-9]\d*)\/variations$/.exec(path);
  const products = variation ? [Number(variation[1])] :
    path === 'products' && /^[1-9]\d*(?:,[1-9]\d*)*$/.test(params?.include) ? params.include.split(',').map(Number) : null;
  if (!products) return rows.map(row => row.id);
  const ids = new Set(products);
  const archiveParent = !variation && params?._fields === ARCHIVE_WOO_PRODUCT_FIELDS;
  return rows.filter(row => Array.isArray(row.line_items) && row.line_items.some(line => ids.has(line?.product_id) ||
    archiveParent && line?.product_id === 0 && line.variation_id === 0)).map(row => row.id);
}

async function auditContext(conn, {query, fetcher, reviewPage, expectedDomain, stop}) {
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
  const compare = reviewPage ?? createHistoricalOrderReviewer(readOnlyQuery);
  const withSourceProof = (inspect, invalidate) => async ({read, ...options}) => {
    const dependencies = [];
    const records = await inspect({...options, read: async (...args) => {
      const result = await read(...args);
      dependencies.push([args, await fingerprint(result)]);
      return result;
    }});
    const unverified = new Map();
    for (const [args, proof] of dependencies) {
      let reason;
      try {
        if (await fingerprint(await read(...args)) !== proof) reason = 'source_dependency_changed';
      } catch {
        checkStop();
        reason = 'source_dependency_unverified';
      }
      if (reason) for (const id of dependencyOrders(options.rows, args)) {
        if (!unverified.has(id) || reason === 'source_dependency_changed') unverified.set(id, reason);
      }
    }
    return records.map(record => unverified.has(record.id) ? invalidate(record,unverified.get(record.id)) : record);
  };
  const reviewer = withSourceProof(compare,(record,reason)=>({id:record.id,destinationId:record.destinationId,match:'review',reason}));
  const verifyShop = async () => {
    const current = await verifyAccess(readOnlyQuery, 'orders_audit');
    if (current.myshopifyDomain !== shop.myshopifyDomain || current.currencyCode !== shop.currencyCode) throw Error(translate('z6h'));
    checkStop();
  };
  return {checkStop,read,readOnlyQuery,shop,reviewer,verifyShop,withSourceProof};
}

function csvOutput(maxBytes, name, extra = [], columns = COLUMNS) {
  const header = [...extra, ...columns].join(',') + '\r\n';
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= header.length || maxBytes > FILE_BYTES) throw Error('Invalid order audit CSV size limit.');
  const files = [];
  let lines = [], bytes = header.length;
  const flush = () => {
    if (!lines.length) return;
    files.push({name: name + '-' + (files.length + 1) + '.csv', rows:lines.length, bytes, csv:header + lines.join('')});
    lines = [];
    bytes = header.length;
  };
  const append = values => {
    const line = values.map(value => '"' + value + '"').join(',') + '\r\n';
    if (header.length + line.length > maxBytes) throw Error('An order audit row exceeds the CSV size limit.');
    if (bytes + line.length > maxBytes) flush();
    lines.push(line);
    bytes += line.length;
  };
  return {append,files,flush};
}

function appendVerdict(output, counts, identity, record, modified, extra = [], preflight) {
  const fields = FIELDS.map(key => modified === null || !record[key] ? '' : VERDICTS.has(record[key]) ? record[key] : 'review');
  const matchedFields = fields.every(value => !value || value === 'matched');
  const reason = modified === null ? 'unverifiable_revision' : REASONS.has(record.reason) ? record.reason : '';
  const match = reason || !VERDICTS.has(record.match) || record.match === 'matched' && !matchedFields ? 'review' : record.match;
  const catalogEvidence = record.catalog_mapping_match === 'review' ? record :
    preflight?.catalog_link_preflight === 'review' ? preflight : null;
  const issue = !reason && CATALOG_ISSUES.has(catalogEvidence?.catalog_mapping_issue) ? catalogEvidence.catalog_mapping_issue : '';
  const sourceIds = CATALOG_COLUMNS.slice(1).map(key => issue && positiveId(catalogEvidence[key]) ? catalogEvidence[key] : '');
  output.append([...identity, match, reason, ...fields, issue, ...sourceIds,...extra]);
  counts[match]++;
  counts.audited++;
}

function appendContactVerdict(output, counts, contacts, identity, record, modified) {
  const reason = modified === null ? 'unverifiable_revision' :
    REASONS.has(record.reason) || CONTACT_REASONS.has(record.reason) ? record.reason : '';
  const fields = CONTACT_FIELDS.map(key => modified !== null && CONTACT_VERDICTS.has(record[key]) ? record[key] : 'review');
  const [phone,shipping,billing] = fields;
  const match = !reason && fields.every(status => status === 'matched' || status === 'source_absent') ? 'matched' : 'review';
  output.append([...identity,match,reason,...fields]);
  counts[match]++;
  counts.audited++;
  contacts.phoneEligible += phone === 'eligible';
  contacts.shippingEligible += shipping === 'eligible';
  contacts.billingUnavailable += billing === 'native_write_unavailable';
  contacts.shippingTaxReview += shipping === 'tax_review';
  contacts.phoneMatched += phone === 'matched';
  contacts.shippingMatched += shipping === 'matched';
  contacts.held += Boolean(reason || fields.includes('review'));
}

const auditCounts = source => ({source, audited:0, matched:0, review:0, missing:0, ambiguous:0});

async function compareDetails(read, reviewer, selected, context) {
  let rows;
  try {
    rows = await readReferenceBatch(read,selected.map(({row})=>row.id));
  } catch {
    context.checkStop();
    for (const {evidence} of selected) evidence.reason='source_unrechecked';
    return;
  }
  const actual = new Map(rows.map(row=>[row.id,row]));
  const comparable = [];
  for (const item of selected) {
    const row = actual.get(item.row.id);
    if (row && sameOrder(project(row),item.row)) comparable.push({...item, detailed:row});
    else item.evidence.reason='source_changed';
  }
  if (!comparable.length) return;
  const proofs = await Promise.all(comparable.map(({detailed})=>fingerprint(detailed)));
  const records = await reviewer({rows:comparable.map(item=>item.detailed),read,...context});
  context.checkStop();
  if (!Array.isArray(records) || records.length!==comparable.length || records.some((record,i)=>record?.id!==comparable[i].row.id)) throw sourceChanged();
  for (const [i, {evidence,detailed}] of comparable.entries()) {
    const record = records[i], owner = evidence.markerOwner;
    evidence.record = owner !== undefined && (!owner || record.destinationId !== owner || record.match === 'missing')
      ? {id:record.id, match:'review', reason:'destination_reference_mismatch'} : record;
    evidence.proof=proofs[i];
    if (context.exactSource) evidence.customerType=sourceCustomerType(detailed.customer_id);
  }
}

const verifiedMissingCandidate = evidence => !evidence.reason && evidence.markerOwner === undefined &&
  (!evidence.record || evidence.record.match === 'missing' && !evidence.record.reason);

async function compareMissingPreflight(read, inspect, source, evidence, context) {
  const selected = new Map(source.flatMap((sourceRow,index)=>verifiedMissingCandidate(evidence[index])
    ? [[sourceRow.id,{sourceRow,evidence:evidence[index]}]] : []));
  if (!selected.size) return;
  let rows;
  try { rows = await readReferenceBatch(read,[...selected.keys()]); }
  catch { context.checkStop(); return; }
  const comparable = [];
  for (const row of rows) {
    const item = selected.get(row.id);
    const proof = await fingerprint(row);
    if (!sameOrder(item.sourceRow,project(row)) || item.evidence.proof && item.evidence.proof !== proof) {
      item.evidence.reason='source_changed';
      continue;
    }
    item.evidence.proof=proof;
    item.evidence.customerType=sourceCustomerType(row.customer_id);
    comparable.push(row);
  }
  if (!comparable.length) return;
  const results = await inspect({rows:comparable,read,...context});
  context.checkStop();
  if (results.length !== comparable.length || results.some((result,index)=>result.id !== comparable[index].id)) throw sourceChanged();
  for (const result of results) selected.get(result.id).evidence.preflight=result;
}

async function recheckBatch(read, source, evidence, offset, checkStop) {
  const pinned = source.slice(offset,offset+PAGE);
  let rows;
  try {
    rows = await readReferenceBatch(read,pinned.map(({id})=>id),PROJECTED_FIELDS);
  } catch {
    checkStop();
    return false;
  }
  const observed = new Map(rows.map(row=>[row.id,project(row)]));
  const details = new Map();
  for (const [i, row] of pinned.entries()) {
    const result = evidence[offset+i];
    if (!sameOrder(row,observed.get(row.id))) result.reason='source_changed';
    if (result.reason) continue;
    if (result.proof) details.set(row.id,result);
    else result.checked=true;
  }
  if (details.size) {
    try {
      const full = await readReferenceBatch(read,[...details.keys()]);
      const hashes = new Map(await Promise.all(full.map(async row=>[row.id,await fingerprint(row)])));
      for (const [id, result] of details) {
        if (hashes.get(id)===result.proof) result.checked=true;
        else result.reason='source_changed';
      }
    } catch {
      checkStop();
      for (const result of details.values()) result.reason='source_unrechecked';
    }
  }
  return true;
}

export function prepareOrderAuditCsv(conn, options) {
  return prepareSourceOrderAuditCsv(conn,options);
}

export async function prepareExactSourceOrderAuditCsv(conn, {sourceIds,...options} = {}) {
  const invalid = () => Error('Enter 1 to 100 different WooCommerce order IDs.');
  if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.length > PAGE) throw invalid();
  const ids = [...sourceIds];
  if (!ids.every(positiveId) || new Set(ids).size !== ids.length) throw invalid();
  ids.sort((a,b)=>a-b);
  return prepareSourceOrderAuditCsv(conn,options,ids);
}

async function prepareSourceOrderAuditCsv(conn, {
  query = adminQuery, fetcher = fetch, reviewPage, expectedDomain,
  loadIdentity = loadShopifyOrderIndex,
  progress = () => {}, stop = () => false, maxBytes = FILE_BYTES,
} = {}, sourceIds) {
  const output = sourceIds ? csvOutput(maxBytes,'storeclone-exact-source-order-audit',[],[
    ...COLUMNS,...PREFLIGHT_COLUMNS,'source_customer_type','customer_link_issue','source_customer_id',
  ]) :
    csvOutput(maxBytes,'storeclone-order-audit');
  const {checkStop,read,readOnlyQuery,shop,reviewer,verifyShop,withSourceProof} = await auditContext(conn,{query,fetcher,reviewPage,expectedDomain,stop});
  const sourceProgress = (done,total) => progress({phase:'source',done,total});
  let source;
  if (sourceIds) {
    const rows = await readReferenceBatch(read,sourceIds,PROJECTED_FIELDS);
    source = rows.map(project);
    if (source.length !== sourceIds.length || source.some((row,i)=>row.id !== sourceIds[i] || row.modified === null ||
      !row.number?.trim() || revision(row.date_created_gmt) === null || !/^\d+(?:\.\d+)?$/.test(row.total ?? '') ||
      !/^[A-Z]{3}$/.test(row.currency ?? '') || !row.status?.trim())) throw sourceChanged();
    sourceProgress(source.length,source.length);
  } else source = await census(read,sourceProgress);
  const sourceFingerprint = await fingerprint(source);
  const identity = loadIdentity && await loadIdentity({query:readOnlyQuery, stop, shop, origin:conn.url, progress:(done,total) => progress({phase:'destination',done,total})});
  if (sourceIds && (typeof identity?.verify !== 'function' || typeof identity.classify !== 'function' && typeof identity.hasCandidate !== 'function')) {
    throw Error('The exact order audit requires verifiable Shopify identity evidence.');
  }
  const classify = async row => {
    const created = revision(row.date_created_gmt);
    const eligible = identity && row.modified !== null && created !== null && created <= Date.now() && row.number?.trim() &&
      /^\d+(?:\.\d{1,2})?$/.test(row.total || '') && row.currency === shop.currencyCode && ORDER_STATUSES.has(row.status);
    if (identity?.classify) {
      const result = await identity.classify(row);
      if (!/^[a-f0-9]{64}$/.test(result?.hash || '')) throw sourceChanged();
      return {hash:result.hash, candidate:!eligible || result.candidate !== false, markerOwner:result.markerOwner};
    }
    const hash = await fingerprint([conn.url, 'orders', row.id]);
    return {hash, candidate:!eligible || await identity.hasCandidate?.(row, hash) !== false};
  };
  const counts = auditCounts(source.length);
  const coverage = {details:0,indexedMissing:0,sourceVerified:0,sourceChanged:0,sourceUnrechecked:0,complete:false};
  const evidence = [];
  const batchSize = identity ? 10 * PAGE : PAGE;
  for (let offset = 0; offset < source.length; offset += batchSize) {
    const pinned = source.slice(offset, offset + batchSize), classified = [];
    for (let start = 0; start < pinned.length; start += PAGE) {
      checkStop();
      classified.push(...await Promise.all(pinned.slice(start, start + PAGE).map(classify)));
    }
    const candidates = [];
    for (const [i,{hash,candidate,markerOwner}] of classified.entries()) {
      const result={hash,...(markerOwner !== undefined ? {markerOwner} : {})};
      evidence.push(result);
      if (candidate) candidates.push({row:pinned[i], evidence:result});
    }
    for (let start = 0; start < candidates.length; start += PAGE) {
      await compareDetails(read,reviewer,candidates.slice(start,start+PAGE),{query:readOnlyQuery,shop,stop,origin:conn.url,checkStop,exactSource:!!sourceIds});
    }
    progress({phase:'audit',done:evidence.length,total:source.length});
  }
  if (sourceIds) {
    const inspect = withSourceProof(preflightMissingHistoricalOrders,record=>({id:record.id}));
    await compareMissingPreflight(read,inspect,source,evidence,{query:readOnlyQuery,shop,stop,origin:conn.url,checkStop});
  }
  // Recheck only starting source IDs. New orders cannot shift a pinned page or enter this report.
  const span=PAGE*CENSUS_CONCURRENCY;
  for (let start=0; start<source.length; start+=span) {
    checkStop();
    const work=Array.from({length:Math.min(CENSUS_CONCURRENCY,Math.ceil((source.length-start)/PAGE))},(_,i)=>recheckBatch(read,source,evidence,start+i*PAGE,checkStop));
    const results=await Promise.allSettled(work);
    checkStop();
    for (const result of results) if (result.status==='rejected') throw result.reason;
    progress({phase:'verify',done:Math.min(start+span,source.length),total:source.length});
    if (results.some(result=>!result.value)) break;
  }
  await identity?.verify?.();
  await verifyShop();
  for (const [i,{id,modified}] of source.entries()) {
    checkStop();
    const row=evidence[i], reason=row.reason||(modified===null?'unverifiable_revision':!row.checked?'source_unrechecked':'');
    if (reason==='source_changed') coverage.sourceChanged++;
    else if (reason) coverage.sourceUnrechecked++;
    else {
      coverage.sourceVerified++;
      if (row.record) coverage.details++;
      else coverage.indexedMissing++;
    }
    const missingCandidate = sourceIds && !reason && verifiedMissingCandidate(row);
    const preflight = missingCandidate ? row.preflight : undefined;
    const cells = sourceIds ? PREFLIGHT_COLUMNS.map(key=>{
      if (!missingCandidate) return '';
      const value = preflight?.[key];
      if (key==='source_normalization_reason') return preflight?.source_normalization_preflight==='review'&&isOrderNormalizationReason(value) ? value : '';
      if (key==='source_total_discrepancies') return preflight?.source_normalization_reason==='unreconciled_order_totals'&&Array.isArray(value)
        ? Object.values(ORDER_TOTAL_DISCREPANCIES).filter(flag=>value.includes(flag)).join('|') : '';
      return PREFLIGHT_VERDICTS.has(value) ? value : 'unverified';
    }) : [];
    if (sourceIds) {
      const issue = row.customerType==='registered' && preflight?.source_normalization_preflight==='passed' &&
        preflight.customer_link_preflight==='review' && positiveId(preflight.source_customer_id) &&
        CUSTOMER_LINK_ISSUES.has(preflight.customer_link_issue) ? preflight.customer_link_issue : '';
      cells.push(reason ? '' : row.customerType ?? 'unverified',issue,issue ? preflight.source_customer_id : '');
    }
    appendVerdict(output,counts,[id,row.hash],reason?{match:'review',reason}:row.record||{match:'missing'},reason?undefined:modified,cells,preflight);
  }
  coverage.complete=coverage.sourceVerified===source.length;
  output.flush();
  return {shop, counts, coverage, files:output.files, sourceFingerprint,...(sourceIds ? {sourceSelection:{requested:sourceIds.length}} : {})};
}

export async function readReferenceBatch(read, ids, fields) {
  const response = await read('orders', {page:1, per_page:ids.length, orderby:'id', order:'asc', include:ids.join(','), ...(fields?{_fields:fields}:{})});
  const {total} = pageCheck(response,1,ids.length);
  const requested = new Set(ids);
  if (total > ids.length || response.body.some(row => !requested.has(row.id))) throw sourceChanged();
  return response.body;
}

export async function prepareImportedOrderAuditCsv(conn, {
  query = adminQuery, fetcher = fetch, reviewPage, expectedDomain,
  loadReferences = readImportedOrderReferences,
  progress = () => {}, stop = () => false, maxBytes = FILE_BYTES,
  contactPreview = false, linePreview = false,
} = {}) {
  const output = linePreview ? csvOutput(maxBytes,'storeclone-imported-order-lines',['destination_order_id'],LINE_COLUMNS) :
    contactPreview ? csvOutput(maxBytes,'storeclone-order-contact-audit',['destination_order_id'],[
    'source_order_id','source_order_hash','match','review_reason',...CONTACT_FIELDS,
  ]) : csvOutput(maxBytes,'storeclone-imported-order-audit',['destination_order_id']);
  const {checkStop,read,readOnlyQuery,shop,reviewer,verifyShop} = await auditContext(conn,{query,fetcher,reviewPage,expectedDomain,stop});
  const {references,count,verify} = await loadReferences(readOnlyQuery,shop,{stop});
  const destinations = new Set();
  const tags = new Map();
  if (!Array.isArray(references) || count !== references.length || typeof verify !== 'function') throw Error('The Shopify imported order references could not be verified.');
  for (const ref of references) {
    if (typeof ref?.shopifyId !== 'string' || !ORDER_ID.test(ref.shopifyId) || destinations.has(ref.shopifyId)) throw Error('The Shopify imported order references could not be verified.');
    destinations.add(ref.shopifyId);
    if (typeof ref.tag === 'string' && AUDIT_TAG.test(ref.tag)) tags.set(ref.tag,(tags.get(ref.tag)||0)+1);
  }
  const referenceById = contactPreview || linePreview ? new Map(references.map(reference => [reference.shopifyId,reference])) : null;
  const lineEvidence = linePreview ? pinOrderLineEvidence(readOnlyQuery) : null;
  progress({phase:'destination',done:count,total:count});
  const anchors = [], verified = [];
  for (const {shopifyId,tag,number,updatedAt} of references) {
    checkStop();
    const anchor = {shopifyId, id:'', hash:'', record:{match:'review',reason:'unverified_reference'}};
    anchors.push(anchor);
    if (tags.get(tag) !== 1 || !positiveId(number) || typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) continue;
    const hash = await fingerprint([conn.url,'orders',number]);
    if (tag !== 'scwoo-'+hash.slice(0,48)) continue;
    Object.assign(anchor,{id:number,hash,record:{match:'review',reason:'source_order_unavailable'}});
    verified.push(anchor);
  }
  verified.sort((a,b)=>a.id-b.id);

  const snapshots = [];
  let linked = 0;
  for (let offset = 0; offset < verified.length; offset += PAGE) {
    const batch=verified.slice(offset,offset+PAGE), ids=batch.map(anchor=>anchor.id);
    const rows=await readReferenceBatch(read,ids);
    snapshots.push({ids,proof:await fingerprint(rows)});
    progress({phase:'source',done:offset+batch.length,total:verified.length});
    if (!rows.length) continue;
    const records=await reviewer({rows,read,query:readOnlyQuery,shop,stop,origin:conn.url,
      ...(referenceById?{references:batch.map(({shopifyId})=>referenceById.get(shopifyId))}:{}),
      ...(lineEvidence?{lineEvidence}:{})});
    checkStop();
    if (!Array.isArray(records) || records.length!==rows.length || records.some((record,i)=>record?.id!==rows[i].id)) throw sourceChanged();
    const anchorsById=new Map(batch.map(anchor=>[anchor.id,anchor]));
    for (const [i, record] of records.entries()) {
      const anchor=anchorsById.get(record.id);
      if (record.destinationId !== anchor.shopifyId) {
        if (linePreview && record.reason==='destination_lines_unverified') {
          anchor.modified=revision(rows[i].date_modified_gmt);
          anchor.record=record;
        } else anchor.record={match:'review',reason:'destination_reference_mismatch'};
        continue;
      }
      anchor.modified=revision(rows[i].date_modified_gmt);
      anchor.record=record.match==='missing'||record.match==='ambiguous'?{...record,match:'review'}:record;
      linked++;
    }
  }
  const counts = auditCounts(count);
  const contacts = {phoneEligible:0,shippingEligible:0,billingUnavailable:0,shippingTaxReview:0,held:0,phoneMatched:0,shippingMatched:0};
  const lineSummary = {nativeLines:0,sourceLines:0,matched:0,missing:0,conflict:0,unverified:0,not_applicable:0,fieldDiscrepancies:0,incompleteOrders:0};
  const nativeLineIds=linePreview?new Set():null;
  for (const {shopifyId,id,hash,record,modified} of anchors) {
    checkStop();
    if (linePreview) {
      const reason = modified===null ? 'unverifiable_revision' : record.reason || 'unverified_reference';
      const lines = modified!==null && record.lines
        ? record.lines.length ? record.lines : [{lineStatus:'no_lines',variantStatus:'unverified'}]
        : await unavailableOrderLineEvidence(referenceById.get(shopifyId),lineEvidence.readLines,reason);
      if (lines.some(line=>line.lineStatus==='destination_lines_unverified')) lineSummary.incompleteOrders++;
      for (const line of lines) {
        if (line.nativeId) {
          if (nativeLineIds.has(line.nativeId)) throw Error('Shopify returned the same line ID for two orders.');
          nativeLineIds.add(line.nativeId);
        }
        appendOrderLine(output,lineSummary,[shopifyId,id],line);
      }
      counts.audited++;
    } else if (contactPreview) appendContactVerdict(output,counts,contacts,[shopifyId,id,hash],record,modified);
    else appendVerdict(output,counts,[shopifyId,id,hash],record,modified);
  }
  progress({phase:'audit',done:counts.audited,total:count});
  let rechecked=0;
  for (const {ids,proof} of snapshots) {
    if (await fingerprint(await readReferenceBatch(read,ids)) !== proof) throw sourceChanged();
    rechecked+=ids.length;
    progress({phase:'verify',done:rechecked,total:verified.length});
  }
  checkStop();
  await lineEvidence?.verify();
  await verify();
  await verifyShop();
  output.flush();
  return {shop,counts,files:output.files,imported:{tagged:count,linked,unresolved:count-linked},...(contactPreview?{contacts}:{}),...(linePreview?{lineSummary}:{})};
}

function appendOrderLine(output,summary,identity,line) {
  const numeric = value => positiveId(value) ? value : '';
  const source = numeric(line.sourceId);
  const native = /^gid:\/\/shopify\/LineItem\/[1-9]\d*$/.test(line.nativeId ?? '') ? line.nativeId : '';
  const variant = value => /^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(value ?? '') ? value : '';
  const product = value => /^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(value ?? '') ? value : '';
  const status = VARIANT_STATUSES.has(line.variantStatus) ? line.variantStatus : 'unverified';
  const fields = [line.currentQuantity,line.subtotal,line.discount,line.tax,line.shipping].map(value=>VERDICTS.has(value)?value:'');
  const evidence = line.lineStatus==='matched' && source && native ? line.moneyEvidence : null;
  const amounts = LINE_AMOUNT_COLUMNS.map(column=>evidence?.[column]);
  const verifiedMoney = evidence && typeof evidence.currency==='string' && /^[A-Z]{3}$/.test(evidence.currency) &&
    LINE_MONEY_REPRESENTATIONS.has(evidence.representation) && amounts.every(value=>Number.isSafeInteger(value)&&value>=0);
  const moneyFields = verifiedMoney ? [evidence.currency,...amounts.map(value=>{
    const digits=String(value).padStart(3,'0');
    return digits.slice(0,-2)+'.'+digits.slice(-2);
  }),evidence.representation] : ['',...amounts.map(()=>''),'unverified'];
  output.append([
    ...identity,source,native,numeric(line.product),numeric(line.variation),
    variant(line.expectedVariant),variant(line.candidateVariant),variant(line.actualVariant),
    LINE_STATUSES.has(line.lineStatus)?line.lineStatus:'source_line_unverified',status,
    VERDICTS.has(line.sourceLink)?line.sourceLink:'',CATALOG_ISSUES.has(line.issue)?line.issue:'',
    ARCHIVE_LINKS.has(line.archiveLink)?line.archiveLink:'',product(line.expectedProduct),product(line.nativeProduct),
    ...fields,...moneyFields,
  ]);
  if (native) summary.nativeLines++;
  if (positiveId(line.sourceId)) summary.sourceLines++;
  if (fields.includes('review')) summary.fieldDiscrepancies++;
  summary[status]++;
}

export function prepareOrderContactAuditCsv(conn,options={}) {
  return prepareImportedOrderAuditCsv(conn,{...options,contactPreview:true,reviewPage:reviewOrderContacts});
}

export function prepareImportedOrderLineCsv(conn,options={}) {
  return prepareImportedOrderAuditCsv(conn,{...options,linePreview:true,reviewPage:reviewImportedOrderLines});
}
