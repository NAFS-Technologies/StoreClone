import {adminQuery} from '../../app-home/src/admin.js';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {positiveId, utf8} from '../../app-home/src/values.js';
import {compareCatalogAudit} from './compare-catalog-audit.js';
import {compareCollectionAudit} from './compare-collection-audit.js';
import {readContentAudit} from './content-audit.js';
import {readRedirectAudit} from './redirect-audit.js';
import {gidNumber, readShopifyCatalog} from './shopify-catalog-audit.js';
import {readShopifyCollections} from './shopify-collection-audit.js';
import {readTargetedStockAudit} from './targeted-stock-audit.js';
import {compareStorefrontCatalogAudit, readStorefrontCatalogAudit} from './storefront-catalog-audit.js';
import {canAuditStorefrontCollections, readStorefrontCollectionAudit} from './storefront-collection-audit.js';
import {readWooCatalogAudit} from './woo-catalog-audit.js';
import {readWooCollectionAudit} from './woo-collection-audit.js';
import {MAX_ATTACHMENT_IDS, readWordPressMediaAudit} from './wordpress-media-audit.js';

const FILE_BYTES = 512 * 1024;
const TARGET = 'query StoreCloneCatalogAuditTarget{shop{myshopifyDomain}}';

export function catalogAuditFiles(rows, limit = FILE_BYTES, prefix = 'storeclone-catalog-audit') {
  if (!rows.length) return [];
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const header = keys.join(',') + '\r\n';
  const headerBytes = utf8(header).length;
  let bytes = headerBytes, lines = [];
  const files = [];
  const flush = () => {
    if (!lines.length) return;
    files.push({name: `${prefix}-${files.length + 1}.csv`, rows: lines.length, csv: header + lines.join('')});
    bytes = headerBytes;
    lines = [];
  };
  for (const row of rows) {
    const record = Object.fromEntries(keys.map(key => [key, row[key]]));
    const line = exportCsv([record]).slice(header.length);
    const size = utf8(line).length;
    if (headerBytes + size > limit) throw Error('One catalog audit row exceeds the CSV file limit.');
    if (bytes + size > limit) flush();
    lines.push(line);
    bytes += size;
  }
  flush();
  return files;
}

export async function prepareCatalogAudit(conn, {query = adminQuery, fetcher = fetch, location = '', includeCollections = false, includeRedirects = false, stop = () => false, onProgress = () => {}} = {}) {
  if (location) gidNumber(location, 'Location');
  const {shop} = await query(TARGET);
  const source = await readWooCatalogAudit(conn, {fetcher, stop, onProgress});
  onProgress({phase: 'shopify'});
  const destination = await readShopifyCatalog(shop.myshopifyDomain, {query, location, stop, onProgress});
  onProgress({phase: 'compare'});
  const rows = compareCatalogAudit(source, destination, {stop});
  let collectionRows = [], collections = null, redirectRows = [], redirects = null;
  const warnings = [...source.warnings];
  if (includeCollections) {
    onProgress({phase: 'collections'});
    const [wooResult, shopifyResult] = await Promise.allSettled([
      readWooCollectionAudit(conn, source, {fetcher, stop}),
      readShopifyCollections(shop.myshopifyDomain, {query, stop}),
    ]);
    if (stop()) throw Error('Catalog audit stopped.');
    if (wooResult.status === 'fulfilled' && shopifyResult.status === 'fulfilled') {
      const wooCollections = wooResult.value, shopifyCollections = shopifyResult.value;
      if (shopifyCollections.shop.id !== destination.shop.id || shopifyCollections.shop.currencyCode !== destination.shop.currencyCode) {
        throw Error('The Shopify destination changed during the collection audit.');
      }
      collectionRows = compareCollectionAudit(wooCollections, shopifyCollections, source, destination, {stop});
      const summaries = collectionRows.filter(row => row.record === 'collection');
      collections = {
        source: wooCollections.collections.length,
        shopify: shopifyCollections.collections.length,
        audited: summaries.length,
        matched: summaries.filter(row => row.match === 'matched').length,
      };
      warnings.push(...wooCollections.warnings);
    } else {
      warnings.push('The collection comparison could not finish. Collection fields and memberships remain unverified.');
    }
  }
  if (includeRedirects) {
    try {
      const result = await readRedirectAudit(source, destination, {query, stop, onProgress});
      redirectRows = result.rows;
      redirects = {
        shopify: result.shopifyRedirects,
        matched: redirectRows.filter(row => row.match === 'matched').length,
        missing: redirectRows.filter(row => row.match === 'missing').length,
        review: redirectRows.filter(row => !['matched', 'missing', 'destination_only'].includes(row.match)).length,
      };
      warnings.push(...result.warnings);
    } catch (cause) {
      if (stop()) throw cause;
      warnings.push('The redirect comparison could not finish. Stored paths and targets remain unverified.');
    }
  }
  return {
    sourceProducts: source.counts.products,
    shopifyProducts: destination.counts.products,
    audited: rows.length,
    matched: rows.filter(row => row.match === 'matched').length,
    legacyProducts: rows.filter(row => row.record === 'product' && row.comparison_authority === 'legacy_candidate').length,
    files: catalogAuditFiles(rows.concat(collectionRows, redirectRows)),
    collections,
    redirects,
    warnings,
  };
}

export async function prepareStorefrontCatalogAudit(url, {query = adminQuery, fetcher = fetch, sourceCurrency = '', includeCollections = false, stop = () => false, onProgress = () => {}} = {}) {
  const {shop} = await query(TARGET);
  const source = await readStorefrontCatalogAudit(url, {fetcher, sourceCurrency, stop, onProgress});
  onProgress({phase: 'shopify'});
  const destination = await readShopifyCatalog(shop.myshopifyDomain, {query, stop, onProgress});
  onProgress({phase: 'compare'});
  const {counts, rows} = compareStorefrontCatalogAudit(source, destination, {stop});
  const warnings = [
    'This audit uses publicly observable source data. Exact inventory, private records, native videos, and image bytes need separate evidence.',
  ];
  const collectionSourceAvailable = canAuditStorefrontCollections(source.coverage);
  if (!source.coverage.complete) {
    const response = source.coverage.terminalStatus ? ` The source returned HTTP ${source.coverage.terminalStatus}.` : '';
    warnings.unshift(`Partial storefront audit. The report uses the ${source.counts.products} observed source products. Unobserved source products remain unverified.${response}`);
    if (includeCollections && !collectionSourceAvailable) warnings.push('The public source catalog stopped. Collection membership remains unverified.');
  }
  if (sourceCurrency !== destination.shop.currencyCode) warnings.push('Price verdicts require the source price currency to match Shopify’s store currency.');
  let storefrontCollectionCounts = null, storefrontCollectionCoverage = null, collectionRows = [];
  if (includeCollections && collectionSourceAvailable) {
    onProgress({phase: 'collections'});
    try {
      const nativeCollections = await readShopifyCollections(shop.myshopifyDomain, {query, stop});
      const result = await readStorefrontCollectionAudit(source, destination, nativeCollections, {productRows: rows, fetcher, stop, onProgress});
      storefrontCollectionCounts = result.counts;
      storefrontCollectionCoverage = result.coverage;
      collectionRows = result.rows;
      if (result.coverage.productScope === 'observed_product_links') {
        warnings.push('Collection membership observations cover the product links in the available catalog. Legacy handle links are provisional. Full membership and publication remain unverified.');
      } else {
        warnings.push('Unlinked or inaccessible storefront collection memberships remain unverified. Products outside the observed import footprint are excluded from missing-member counts.');
      }
      if (result.coverage.sourceAccessStopped) {
        const response = result.coverage.terminalStatus ? ` The source returned HTTP ${result.coverage.terminalStatus}.` : '';
        warnings.push(`Access to public collection memberships stopped. The report retains completed observations.${response}`);
      }
    } catch (cause) {
      if (stop()) throw cause;
      warnings.push('The collection comparison could not finish. Collection membership is unverified in this report.');
    }
  }
  return {storefrontCounts: counts, storefrontCollectionCounts, storefrontCollectionCoverage,
    files: catalogAuditFiles(rows.concat(collectionRows), FILE_BYTES, 'storeclone-storefront-catalog-audit'), warnings};
}

function parseAuditIds(value, maximum, label, allowEmpty = false) {
  const input = typeof value === 'string' ? value.trim() : null;
  if (allowEmpty && input === '') return undefined;
  const ids = input?.length <= 1000 && /^[1-9]\d*(?:(?:\s*,\s*|\s+)[1-9]\d*)*$/.test(input) ? input.split(/[\s,]+/).map(Number) : [];
  if (!ids.length || ids.length > maximum || !ids.every(positiveId) || new Set(ids).size !== ids.length) {
    throw Error(`Enter up to ${maximum} different ${label}.`);
  }
  return ids.sort((a,b) => a - b);
}

export function parseMediaAuditIds(value = '') {
  return parseAuditIds(value, MAX_ATTACHMENT_IDS, 'WordPress attachment IDs', true);
}

export function parseStockAuditIds(value) {
  return parseAuditIds(value, 25, 'WooCommerce product IDs');
}

export async function prepareStockAudit(conn, {query = adminQuery, ...options} = {}) {
  const {rows, stockCounts, trackingCounts, warnings} = await readTargetedStockAudit(conn, {...options, query});
  const name = options.trackingPreview ? 'storeclone-stock-tracking-preview' : 'storeclone-stock-audit';
  return {stockCounts, trackingCounts, warnings, files:catalogAuditFiles(rows, FILE_BYTES, name)};
}

export async function prepareWordPressAudit(conn, {scope, query = adminQuery, fetcher = fetch, blogHandle = '', attachmentIds, stop = () => false, onProgress = () => {}} = {}) {
  const {shop} = await query(TARGET);
  const options = {query, fetcher, stop, onProgress};
  if (scope === 'media') {
    const {counts, media, censusComplete, census, mediaSelection} = await readWordPressMediaAudit(conn.url, shop.myshopifyDomain, {...options, attachmentIds, apiUrl:conn.apiUrl});
    const warnings = ['Public WordPress results may omit private attachments. Missing file counts use names. An equivalent file can exist under another name.'];
    if (!censusComplete) warnings.unshift(`Partial media audit. ${counts.publicAttachments} of ${census.initialCount} starting attachments were read. ${census.reason}`);
    return {
      mediaCounts: counts,
      mediaSelection,
      files: catalogAuditFiles(media, FILE_BYTES, 'storeclone-wordpress-media-audit'),
      warnings,
    };
  }
  const {sourceCounts, destinationCounts, rows, warnings} = await readContentAudit(conn, shop.myshopifyDomain, {...options, blogHandle});
  const totals = new Map();
  for (const row of rows) totals.set(row.match, (totals.get(row.match) || 0) + 1);
  const matched = totals.get('matched') || 0;
  const missing = totals.get('missing') || 0;
  const destinationOnly = totals.get('destination_only') || 0;
  return {
    contentCounts: {source: sourceCounts, shopify: destinationCounts, matched, missing, destinationOnly, review: rows.length - matched - missing - destinationOnly},
    files: catalogAuditFiles(rows, FILE_BYTES, 'storeclone-wordpress-content-audit'),
    warnings,
  };
}
