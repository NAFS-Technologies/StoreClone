import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {publicHttps} from '../shopify-hosted/extensions/app-home/src/catalog.js';
import {amountKey, compareEvidence, dateDay, moneyKey, numberKey, numberKeys} from '../shopify-hosted/extensions/order-audit/src/shopify-order-index.js';

const HEADER = 'shopify_domain,snapshot_sha256,shopify_orders,evidence_rows,evidence_sha256,record_type,evidence_key,shopify_order_id';
const ALLOWED_WOO_FIELDS = new Set(['currency', 'date_created_gmt', 'id', 'number', 'total']);
const SHOPIFY_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MARKER = /^scwoo-[a-f0-9]{48}$/;
const ORDER_GID = /^gid:\/\/shopify\/Order\/[1-9]\d*$/;
const CURRENCY = /^(?:[A-Z]{3}|USDC)$/;

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function lines(input) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  return text ? text.split(/\r?\n/) : [];
}

function counter(value) {
  return /^(?:0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value));
}

function readShopifyIndex(paths, destination) {
  const markers = new Map();
  const owners = new Set();
  const guards = {legacy_number: new Set(), legacy_day_amount: new Set()};
  const evidence = [];
  let metadata;
  let snapshotPresent = false;

  for (const [partIndex, path] of paths.entries()) {
    const [header, ...records] = lines(readFileSync(path, 'utf8'));
    if (header !== HEADER || !records.length) throw Error(`Invalid Shopify CSV part ${partIndex + 1}.`);
    for (const [rowIndex, record] of records.entries()) {
      // Every native evidence cell contains only an ASCII identifier, decimal count or hex digest.
      const cells = record.split(',').map(cell => /^"[^"]*"$/.test(cell) ? cell.slice(1, -1) : cell);
      const [shop, digest, orderCount, evidenceCount, evidenceDigest, kind, key, owner] = cells;
      const location = `part ${partIndex + 1}, row ${rowIndex + 2}`;
      const invalid = () => Error(`Invalid Shopify evidence at ${location}.`);
      if (cells.length !== 8 || shop !== destination || !DIGEST.test(digest) || !DIGEST.test(evidenceDigest) ||
          !counter(orderCount) || !counter(evidenceCount)) throw invalid();
      if (metadata && (metadata.digest !== digest || metadata.evidenceDigest !== evidenceDigest ||
          metadata.orderCount !== Number(orderCount) || metadata.evidenceCount !== Number(evidenceCount))) {
        throw Error(`Mixed Shopify snapshot metadata at ${location}.`);
      }
      metadata ??= {digest, evidenceDigest, orderCount: Number(orderCount), evidenceCount: Number(evidenceCount)};

      if (kind === 'snapshot') {
        if (key || owner) throw invalid();
        if (snapshotPresent) throw Error(`Duplicate Shopify snapshot at ${location}.`);
        snapshotPresent = true;
        continue;
      }
      if (kind === 'marker' || kind === 'marker_conflict') {
        if (!MARKER.test(key) || (kind === 'marker' ? !ORDER_GID.test(owner) : owner !== '')) throw invalid();
        if (markers.has(key)) throw Error(`Duplicate Shopify order marker at ${location}.`);
        if (owner && owners.has(owner)) throw Error(`Duplicate Shopify order owner at ${location}.`);
        markers.set(key, owner);
        if (owner) owners.add(owner);
      } else if (Object.hasOwn(guards, kind)) {
        if (!DIGEST.test(key) || owner) throw invalid();
        if (guards[kind].has(key)) throw Error(`Duplicate Shopify legacy guard at ${location}.`);
        guards[kind].add(key);
      } else {
        throw invalid();
      }
      evidence.push([kind, key, owner]);
    }
  }

  if (!snapshotPresent || evidence.length !== metadata.evidenceCount || owners.size > metadata.orderCount ||
      (metadata.orderCount === 0 && evidence.length > 0)) throw Error('Incomplete Shopify evidence. Provide every CSV part from a single export.');
  if (fingerprint(evidence.sort(compareEvidence)) !== metadata.evidenceDigest) throw Error('Shopify evidence checksum mismatch. Download the CSV parts again.');
  return {metadata, markers, guards};
}

function legacyStatus(row, guards) {
  const day = dateDay(row.date_created_gmt, true);
  const amount = amountKey(row.total);
  const number = typeof row.number === 'string' ? numberKey(row.number) : '';
  const hasMoney = day && amount && typeof row.currency === 'string' && CURRENCY.test(row.currency);
  const numberGuards = [String(row.id), ...numberKeys(number)];
  if (numberGuards.some(key => key && guards.legacy_number.has(fingerprint(['legacy_number', key]))) ||
      hasMoney && guards.legacy_day_amount.has(fingerprint(['legacy_day_amount', moneyKey(day, amount, row.currency)]))) return 'review_legacy_guard';
  return number && hasMoney ? 'no_identity_evidence' : 'review_incomplete_source_evidence';
}

function reconcile(sourcePath, origin, index) {
  const sourceIds = new Set();
  const counts = {exact_source_identity: 0, review_marker_conflict: 0, review_incomplete_source_evidence: 0,
    review_legacy_guard: 0, no_identity_evidence: 0};
  const records = lines(readFileSync(sourcePath, 'utf8')).map((line, rowIndex) => {
    const invalid = () => Error(`Invalid WooCommerce order on line ${rowIndex + 1}.`);
    let row;
    try { row = JSON.parse(line); } catch { throw invalid(); }
    if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || Object.keys(row).some(key => !ALLOWED_WOO_FIELDS.has(key))) throw invalid();
    if (sourceIds.has(row.id)) throw Error(`Duplicate WooCommerce order ID on line ${rowIndex + 1}.`);
    sourceIds.add(row.id);

    const marker = 'scwoo-' + fingerprint([origin, 'orders', row.id]).slice(0, 48);
    const owner = index.markers.get(marker);
    const status = owner === undefined ? legacyStatus(row, index.guards) : owner ? 'exact_source_identity' : 'review_marker_conflict';
    counts[status]++;
    return {source_order_id: row.id, status, ...(owner ? {shopify_order_id: owner} : {})};
  });
  return {records, counts};
}

try {
  const [origin, destination, sourcePath, ...indexPaths] = process.argv.slice(2);
  if (!SHOPIFY_DOMAIN.test(destination) || !sourcePath || !indexPaths.length) {
    throw Error('Usage: node scripts/reconcile-snapshot-orders.mjs <canonical-woo-url> <shop.myshopify.com> <woo-orders.jsonl> <index.csv> [more-index-parts.csv ...]');
  }
  let source;
  try { source = publicHttps(origin); } catch { throw Error('Enter the canonical HTTPS WooCommerce source URL.'); }
  if (origin !== source.origin + source.pathname.replace(/\/+$/, '')) throw Error('Enter the canonical HTTPS WooCommerce source URL.');
  const index = readShopifyIndex(indexPaths, destination);
  const {records, counts} = reconcile(sourcePath, origin, index);
  // Absence of identity evidence is a reconciliation result, never permission to write.
  if (records.length) process.stdout.write(records.map(row => JSON.stringify(row)).join('\n') + '\n');
  process.stderr.write(JSON.stringify({shopify_domain: destination, snapshot_sha256: index.metadata.digest,
    evidence_sha256: index.metadata.evidenceDigest, shopify_orders: index.metadata.orderCount, source_orders: records.length, counts}) + '\n');
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
