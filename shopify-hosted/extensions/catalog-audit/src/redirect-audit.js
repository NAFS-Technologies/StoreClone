import {adminQuery} from '../../app-home/src/admin.js';
import {oldPath} from '../../app-home/src/additional.js';
import {publicHttps} from '../../app-home/src/catalog.js';
import {positiveId, sameJson} from '../../app-home/src/values.js';
import {wooProductKey} from '../../app-home/src/woo.js';

const COUNTS = `query StoreCloneRedirectCounts {
  shop{id myshopifyDomain}
  currentAppInstallation{id accessScopes{handle}}
  urlRedirectsCount(limit:null){count precision}
}`;
const REDIRECTS = `query StoreCloneRedirectCensus($first:Int!,$filter:String) {
  shop{id myshopifyDomain}
  currentAppInstallation{id}
  urlRedirects(first:$first,sortKey:ID,query:$filter){nodes{id path target} pageInfo{hasNextPage}}
}`;

const FIRST = 200;
const handle = /^[a-z0-9][a-z0-9_-]{0,254}$/;
const reserved = /^\/(?:application|carts|a)(?:\/|$)/i;
const reportPath = /^\/(?!\/)[a-zA-Z0-9._~%/-]*$/;
const gid = (id, type) => typeof id === 'string' && id.startsWith(`gid://shopify/${type}/`) &&
  /^[1-9]\d*$/.test(id.slice(id.lastIndexOf('/') + 1)) && id.split('/').length === 5;

function availableCensus(census) {
  return Array.isArray(census?.products) && census.products.length === census.counts?.products;
}

function index(rows, key, row) {
  if (!rows.has(key)) rows.set(key, []);
  rows.get(key).push(row);
}

function productOwners(destination, origin) {
  const owners = new Map(), ids = new Set();
  for (const product of destination.products) {
    if (!gid(product?.id, 'Product') || ids.has(product.id)) throw Error('The Shopify product census contains invalid or repeated IDs.');
    ids.add(product.id);
    let marker;
    try { marker = JSON.parse(product.metafield?.value); } catch { continue; }
    if (Array.isArray(marker) && marker.length === 2 && marker[0] === origin && /^woo:[1-9]\d*$/.test(marker[1])) {
      index(owners, JSON.stringify(marker), product);
    }
  }
  return owners;
}

function expectedRedirects(source, owners, stop) {
  let previous = 0;
  const byPath = new Map();
  const rows = source.products.map(record => {
    stop();
    const {id, raw} = record;
    if (!positiveId(id) || id <= previous || raw?.id !== id || record.sourceId !== `woo:${id}`) {
      throw Error('The WooCommerce product census contains invalid or repeated IDs.');
    }
    previous = id;
    const row = {record: 'redirect', source_product_id: id, source_status: typeof raw.status === 'string' ? raw.status : ''};
    if (typeof raw.status !== 'string' || typeof raw.permalink !== 'string' || !raw.permalink) {
      return {...row, match: 'unverified', reason: 'The current WooCommerce product status or permalink is unavailable.'};
    }
    if (raw.status !== 'publish') return {...row, match: 'unsupported', reason: 'The WooCommerce product is outside the published catalog.'};
    try {
      row.source_path = oldPath(raw.permalink, source.origin);
    } catch {
      return {...row, match: 'unsupported', reason: 'The WooCommerce permalink is outside the supported redirect path format.'};
    }
    if (reserved.test(row.source_path)) {
      return {...row, match: 'unsupported', reason: 'Shopify reserves this redirect path.'};
    }
    index(byPath, row.source_path, row);
    const matches = owners.get(wooProductKey(source.origin, id)) || [];
    if (matches.length !== 1) return {...row, match: matches.length ? 'ambiguous' : 'unmapped', reason: matches.length
      ? 'More than one Shopify product claims this WooCommerce identity.'
      : 'No Shopify product has the exact StoreClone source identity.'};
    const [product] = matches;
    row.destination_product_id = product.id;
    row.destination_product_status = product.status;
    row.destination_product_publication = product.onlineStoreUrl || product.publishedAt ? 'recorded' : 'unverified';
    if (!handle.test(product.handle || '')) return {...row, match: 'unverified', reason: 'The mapped Shopify handle is unavailable.'};
    row.expected_target = '/products/' + product.handle;
    return row;
  });
  return {rows, byPath};
}

function exactCount(value) {
  if (value?.precision !== 'EXACT' || !Number.isSafeInteger(value.count) || value.count < 0) {
    throw Error('Shopify did not return an exact redirect count.');
  }
  return value.count;
}

async function readRedirects(request, onProgress) {
  const expected = exactCount((await request(COUNTS)).urlRedirectsCount);
  const redirects = [];
  let last = 0n, first, hasNext;
  do {
    const {urlRedirects: page} = await request(REDIRECTS, {first: FIRST, filter: last ? `id:>${last}` : null});
    hasNext = page?.pageInfo?.hasNextPage;
    if (!Array.isArray(page?.nodes) || page.nodes.length > FIRST || typeof hasNext !== 'boolean' || (hasNext && !page.nodes.length)) {
      throw Error('Shopify returned an incomplete redirect page.');
    }
    first ??= page;
    for (const row of page.nodes) {
      if (!gid(row?.id, 'UrlRedirect') || typeof row.path !== 'string' || !row.path ||
          typeof row.target !== 'string' || !row.target) throw Error('Shopify returned invalid redirect fields.');
      const id = BigInt(row.id.split('/').at(-1));
      if (id <= last) throw Error('Shopify redirect IDs did not advance in ascending order.');
      last = id;
      redirects.push(row);
    }
    if (redirects.length > expected || hasNext !== (redirects.length < expected)) {
      throw Error('Shopify redirect pages did not match the exact count.');
    }
    onProgress({phase: 'redirects', done: redirects.length, total: expected});
  } while (hasNext);
  const {urlRedirects: head} = await request(REDIRECTS, {first: FIRST, filter: null});
  if (!sameJson(head, first) || exactCount((await request(COUNTS)).urlRedirectsCount) !== expected) {
    throw Error('Shopify redirect data changed during the audit.');
  }
  return redirects;
}

function redirectFields(redirect) {
  return {
    destination_id: redirect.id,
    destination_path: reportPath.test(redirect.path) ? redirect.path : '',
    destination_target: reportPath.test(redirect.target) ? redirect.target : '',
    destination_values_redacted: !reportPath.test(redirect.path) || !reportPath.test(redirect.target),
  };
}

function compareRedirects(expected, redirects, stop) {
  const actual = new Map();
  for (const redirect of redirects) index(actual, redirect.path, redirect);
  const rows = [];
  for (const entry of expected.rows) {
    stop();
    const row = {...entry, delivery_match: 'unverified'};
    if (row.match === 'unsupported' || !row.source_path) {
      rows.push(row);
      continue;
    }
    const matches = actual.get(row.source_path) || [];
    if (expected.byPath.get(row.source_path)?.length > 1 || matches.length > 1) {
      rows.push({...row, path_match: 'ambiguous', target_match: 'unverified', match: 'ambiguous',
        reason: 'More than one WooCommerce product or Shopify redirect uses this path.'});
      continue;
    }
    const [redirect] = matches;
    if (redirect) Object.assign(row, redirectFields(redirect));
    row.path_match = redirect ? 'matched' : 'missing';
    row.target_match = redirect && row.expected_target ? redirect.target === row.expected_target ? 'matched' : 'different' : 'unverified';
    if (row.match) {
      rows.push(row);
      continue;
    }
    if (row.destination_product_status !== 'ACTIVE') {
      rows.push({...row, match: 'different', reason: 'The mapped Shopify product is not active.'});
      continue;
    }
    rows.push({...row, match: redirect ? row.target_match : 'missing',
      ...(row.target_match === 'different' ? {reason: 'The Shopify redirect has a different stored target.'} : {})});
  }
  for (const redirect of redirects) {
    stop();
    if (!expected.byPath.has(redirect.path)) rows.push({
      record: 'redirect', ...redirectFields(redirect), delivery_match: 'unverified', match: 'destination_only',
      reason: 'No eligible current WooCommerce product permalink claims this Shopify redirect.',
    });
  }
  return rows;
}

export async function readRedirectAudit(source, destination, {query = adminQuery, stop = () => false, onProgress = () => {}} = {}) {
  if (!availableCensus(source) || !availableCensus(destination)) throw Error('Complete both product censuses before auditing redirects.');
  const origin = publicHttps(source.origin), shop = destination.shop;
  if (origin.search || origin.hash || origin.href.replace(/\/$/, '') !== source.origin ||
      !gid(shop?.id, 'Shop') || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop.myshopifyDomain || '')) {
    throw Error('The redirect audit requires verified WooCommerce and Shopify catalog identities.');
  }
  let installationId;
  function running() { if (stop()) throw Error('Redirect audit stopped.'); }
  async function request(operation, variables) {
    running();
    const data = await query(operation, variables);
    running();
    const installation = data?.currentAppInstallation;
    if (data?.shop?.id !== shop.id || data.shop.myshopifyDomain !== shop.myshopifyDomain ||
        !gid(installation?.id, 'AppInstallation') || (installationId && installationId !== installation.id)) {
      throw Error('The Shopify destination or installation changed during the redirect audit.');
    }
    installationId ??= installation.id;
    if (operation === COUNTS && !installation.accessScopes?.some(({handle}) => /^(read|write)_online_store_navigation$/.test(handle))) {
      throw Error('StoreClone needs Shopify Online Store navigation read access for the redirect audit.');
    }
    return data;
  }
  running();
  const expected = expectedRedirects(source, productOwners(destination, source.origin), running);
  const redirects = await readRedirects(request, onProgress);
  return {shop, sourceProducts: expected.rows.length, shopifyRedirects: redirects.length,
    rows: compareRedirects(expected, redirects, running),
    warnings: [
      'The redirect audit compares stored Shopify paths and targets for current WooCommerce product permalinks. Historical and plugin redirects are outside its source scope.',
      'Public redirect delivery remains unverified. It depends on domains, market paths, public product access, and whether the old path is already served.',
      'External targets and paths containing query or fragment data are omitted from the report.',
    ]};
}
