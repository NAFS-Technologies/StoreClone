import {translate} from './i18n.js';
import {sleep,sourceIdentity} from './values.js';
import {wooApiOrigin} from './woo-origin.js';
const PAGE_SIZE = 250;
const MAX_PAGES = 200;
const handlePattern = /^[a-z0-9][a-z0-9_-]{0,254}$/i;
const sourceHandlePattern = /^(?!\.{1,2}$)[^/\\?#%\s\p{Cc}\p{Cs}]{1,255}$/u;

export const defaultFields={images:true,description:true,vendor:true,tags:true,collections:true,metadata:true};
export const catalogFields=fields=>Object.fromEntries(Object.keys(defaultFields).map(key=>[key,fields?.[key]!==false]));

// A stored key without an owner is ambiguous. An absent key permits a handle match.
export function catalogMapping(mappings,origin,sourceId){
  const identity=sourceIdentity(origin,sourceId);
  const mapped=mappings?.get(identity);
  return mappings?.has(identity)&&!mapped?null:mapped??undefined;
}

export const existingCatalogRow=(row,existingId,mapped)=>({...row,existingId,...(mapped?{destinationHandle:mapped.handle}:{})});

export function applyCatalogFields(input,fields){
 for(const [option,property] of [['description','descriptionHtml'],['vendor','vendor'],['tags','tags'],['images','files']]){
  if(fields[option]===false)delete input[property];
 }
 if(fields.images===false)for(const variant of input.variants||[])delete variant.file;
}

export const normalizedCatalogTitle = value => typeof value==='string' ? value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase() : '';

function destinationHandle(record, kind, reserved) {
  if (handlePattern.test(record.handle)) return record.handle;
  const id = String(record.id ?? '');
  if (!/^\d{1,20}$/.test(id)) throw new Error(translate('y2m'));
  const base = record.handle.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 220).replace(/^-+|-+$/g, '');
  const handle = `${base || kind}-storeclone-${id}`;
  if (reserved.has(handle)) throw new Error(translate('y2n'));
  reserved.add(handle);
  return handle;
}

export function publicHttps(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/[.][a-z]{2,}$/i.test(url.hostname) || /\.(localhost|local|internal|test)$/i.test(url.hostname)) {
    throw new Error(translate('y1p'));
  }
  return url;
}

export function wooUploadSource(url, conn) {
  if (!conn?.apiUrl || url.search || url.hash) return url.href;
  const source = new URL(conn.url);
  const uploads = source.pathname.replace(/\/$/, '') + '/wp-content/uploads/';
  if (url.origin !== source.origin || !url.pathname.startsWith(uploads) ||
      !/\.(?:jpe?g|png|webp|gif|mp4|mov|webm)$/i.test(url.pathname) ||
      /\/\/|;|%(?:[01][\da-f]|25|2[ef]|5c|7f)/i.test(url.pathname)) return url.href;
  return new URL(wooApiOrigin(conn)).origin + url.pathname;
}

export function storefrontRequests(fetchPage) {
  let queue = Promise.resolve();
  let nextStart = 0;
  let spacing = 275;
  let rateLimitError;
  let sourceResponded = false;
  return async url => {
    for (let attempt = 0; ; attempt++) {
      const turn = queue.then(async () => {
        while (!rateLimitError && nextStart > Date.now()) {
          await sleep(nextStart - Date.now());
        }
        nextStart = Date.now() + spacing;
      });
      queue = turn;
      await turn;
      if (rateLimitError) throw rateLimitError;

      let response;
      try {
        response = await fetchPage(url, {credentials: 'omit', signal: AbortSignal.timeout(30000)});
      } catch (error) {
        // Browsers can hide a rate-limit response when it lacks CORS headers.
        if (!sourceResponded || !(error instanceof TypeError) || attempt === 3) throw error;
      }
      if (response && response.status !== 429) {
        sourceResponded ||= response.ok;
        return response;
      }
      void response?.body?.cancel().catch(() => {});
      const retryAfter = response?.headers?.get('retry-after');
      const requestedDelay = /^\d+$/.test(retryAfter ?? '') ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
      if (requestedDelay > 60000) {
        rateLimitError = new Error(translate('y2o'));
        throw rateLimitError;
      }
      spacing = Math.min(Math.max(spacing, 275 * 2 ** attempt), 1000);
      nextStart = Math.max(nextStart, Date.now() + Math.max(requestedDelay || 0, 1000 * 2 ** attempt));
      if (attempt === 3) return response;
    }
  };
}

export async function publicPages(origin, path, key, fetchPage) {
  const records = new Map();
  const ids = new Set();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = new URL(path, origin);
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('page', String(page));
    const response = await fetchPage(url.href);
    if (!response.ok) throw new Error(`Source ${url.pathname} returned HTTP ${response.status}.`);
    const rows = (await response.json())[key];
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new Error(`The source did not return a public ${key} list.`);
    for (const row of rows) {
      if (typeof row?.handle !== 'string' || !sourceHandlePattern.test(row.handle) || typeof row.title !== 'string' || !row.title.trim()) {
        throw new Error(`The source returned an invalid ${key} record.`);
      }
      if (records.has(row.handle) || row.id != null && ids.has(String(row.id))) throw new Error(translate('y2p'));
      if (row.id != null) ids.add(String(row.id));
      records.set(row.handle, row);
    }
    if (rows.length < PAGE_SIZE) return [...records.values()];
  }
  throw new Error(translate('y2q'));
}

export function selectProducts(products, percentage) {
  if (percentage === 100) return products;
  const groups = new Map();
  for (const product of products) {
    const type = product.product_type || '';
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type).push(product);
  }
  const count = Math.ceil(products.length * percentage / 100);
  const selected = [];
  for (let index = 0; selected.length < count; index++) {
    for (const group of groups.values()) {
      if (group[index]) selected.push(group[index]);
      if (selected.length === count) break;
    }
  }
  return selected;
}

function imageUrl(image, origin, conn) {
  const src = image?.src || image?.url;
  if (!src || typeof src !== 'string') return null;
  try {
    const url = publicHttps(src, origin);
    url.hash = '';
    return wooUploadSource(url, conn);
  } catch {
    return null;
  }
}

export function descriptionHtml(html, extraTag) {
  // Keep basic formatting while dropping attributes and active or embedded content.
  return String(html ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|iframe|object|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
      (_, element) => element ? extraTag?.(`<${element}>`) ?? '' : '')
    .replace(/<[^<>]*>|[<>]/g, tag => {
      const allowed = /^<(\/?)(p|br|strong|b|em|i|ul|ol|li|h[1-6]|blockquote|div|span|table|tbody|tr|td|th)(?=[\s/>])/i.exec(tag);
      if (allowed) return `<${allowed[1]}${allowed[2].toLowerCase()}>`;
      if (tag === '<') return '&lt;';
      if (tag === '>') return '&gt;';
      return extraTag?.(tag) ?? '';
    });
}

export function collectionDescriptionForAudit(value) {
  // The import sanitizer removes attributes and raw text elements.
  return typeof value==='string'&&value.includes('&#039;')&&descriptionHtml(value)===value
    ? value.replaceAll('&#039;',"'") : value;
}

export function toProduct(product, origin, handle = product.handle, conn) {
  const variants = product.variants ?? [];
  const options = (product.options ?? []).map((option, index) => {
    const position = index + 1;
    const values = [...new Set(variants.map(variant => variant[`option${position}`]).filter(Boolean))];
    return {name: option.name, position, values: values.map(name => ({name}))};
  });
  if (variants.length === 1 && options.length === 0) {
    options.push({name: 'Title', position: 1, values: [{name: 'Default Title'}]});
  }
  const images = new Map();
  const files = new Map();
  for (const image of product.images ?? []) {
    const url = imageUrl(image, origin, conn?.url===origin ? conn : undefined);
    if (!url) continue;
    if (!files.has(url)) files.set(url, {originalSource: url, alt: image.alt ?? '', contentType: 'IMAGE'});
    if (image.id != null) images.set(String(image.id), files.get(url));
  }
  if (options.length > 3 || variants.length > PAGE_SIZE || files.size > PAGE_SIZE) {
    throw new Error(translate('y2r'));
  }

  const input = {
    handle,
    title: product.title,
    descriptionHtml: descriptionHtml(product.body_html),
    vendor: product.vendor ?? '',
    productType: product.product_type ?? '',
    tags: (Array.isArray(product.tags) ? product.tags : String(product.tags ?? '').split(','))
      .map(tag => String(tag).trim()).filter(Boolean),
    status: 'DRAFT',
  };
  if (files.size) input.files = [...files.values()];
  if (variants.length) {
    input.productOptions = options;
    input.variants = variants.map(variant => {
      const price = String(variant.price ?? '');
      const compareAtPrice = String(variant.compare_at_price ?? '');
      if (!/^\d+(\.\d{1,4})?$/.test(price) || (compareAtPrice && !/^\d+(\.\d{1,4})?$/.test(compareAtPrice))) {
        throw new Error(translate('y2s'));
      }
      const optionValues = options.map(option => {
        const name = variant[`option${option.position}`] ?? (options.length === 1 && option.name === 'Title' ? 'Default Title' : '');
        if (!option.name || !name) throw new Error(translate('yy29'));
        return {optionName: option.name, name};
      });
      if (!optionValues.length) throw new Error(translate('yy30'));
      const file = images.get(String(variant.featured_image?.id));
      return {
        optionValues,
        price,
        ...(compareAtPrice ? {compareAtPrice} : {}),
        ...(variant.barcode ? {barcode: String(variant.barcode)} : {}),
        ...(file ? {file} : {}),
        inventoryItem: {tracked: false, ...(variant.sku ? {sku: String(variant.sku)} : {})},
      };
    });
  }
  return input;
}

export async function prepareImport(source, percentage, destination, fetchPage = fetch) {
  if (!Number.isInteger(percentage) || percentage < 1 || percentage > 100) {
    throw new Error(translate('y1r'));
  }
  const url = publicHttps(source.trim());
  const collectionMatch = /^\/collections\/([^/]+)\/?$/i.exec(url.pathname);
  const collectionHandle = collectionMatch && decodeURIComponent(collectionMatch[1]);
  if (url.pathname !== '/' && (!collectionHandle || !sourceHandlePattern.test(collectionHandle))) {
    throw new Error(translate('y2t'));
  }
  const {origin} = url;
  const warnings = [];
  const request = storefrontRequests(fetchPage);
  const collectionPath = collectionHandle ? `/collections/${encodeURIComponent(collectionHandle)}/products.json` : null;
  const [allProducts, allCollections, target] = await Promise.all([
    publicPages(origin, collectionPath || '/products.json', 'products', request),
    publicPages(origin, '/collections.json', 'collections', request).catch(error => {
      warnings.push(`Collections unavailable. ${error.message}`);
      return [];
    }),
    destination(),
  ]);
  const sourceOrigin = new Set([target.primaryUrl, `https://${target.domain}`].filter(Boolean).map(value => new URL(value).origin));
  if (sourceOrigin.has(origin)) throw new Error(translate('y2u'));

  const selected = new Map();
  const productHandles = new Set(allProducts.map(product => product.handle));
  const products = selectProducts(allProducts, percentage).map(product => {
    const row = {handle: product.handle, title: product.title,sourceId:String(product.id??product.handle)};
    try {
      if (!target.products.has(row.handle)) row.handle = destinationHandle(product, 'product', productHandles);
      const mapped=catalogMapping(target.productMappings,origin,row.sourceId);
      if(mapped===null)throw Error(translate('y2v'));
      const existingId = mapped?.id||target.products.get(row.handle);
      if (existingId) {
        selected.set(product.handle, row.handle);
        return existingCatalogRow(row,existingId,mapped);
      }
      const input = toProduct(product, origin, row.handle);
      const omitted = (product.images?.length ?? 0) - (input.files?.length ?? 0);
      if (omitted > 0) warnings.push(`${product.title}: ${omitted} duplicate or unsupported image URLs omitted.`);
      selected.set(product.handle, row.handle);
      return {...row, input};
    } catch (error) {
      return {...row, issue: error.message};
    }
  });

  const collections = [];
  const collectionHandles = new Set(allCollections.map(collection => collection.handle));
  const candidates = allCollections.filter(collection => !collectionHandle || collection.handle === collectionHandle);
  // Fetch a bounded batch so large catalogs leave room for Shopify storefront rate limits.
  for (let offset = 0; offset < candidates.length; offset += 4) {
    const batch = await Promise.all(candidates.slice(offset, offset + 4).map(async collection => {
      const row = {handle: collection.handle, title: collection.title,sourceId:String(collection.id??collection.handle)};
      try {
        if (!target.collections.has(row.handle)) row.handle = destinationHandle(collection, 'collection', collectionHandles);
        const mapped=catalogMapping(target.collectionMappings,origin,row.sourceId);
        if(mapped===null)throw Error(translate('y2w'));
        const existingId = mapped?.id||target.collections.get(row.handle);
        if (existingId) return existingCatalogRow(row,existingId,mapped);
        const members = collectionPath ? allProducts : await publicPages(origin, `/collections/${encodeURIComponent(collection.handle)}/products.json`, 'products', request);
        const handles = members.map(product => selected.get(product.handle)).filter(Boolean);
        if (percentage < 100 && !handles.length) return null;
        if (handles.length > PAGE_SIZE * 10) return {...row, issue: translate('y2x')};
        const src = imageUrl(collection.image, origin);
        return {...row, handles, input: {
          handle:row.handle,title:row.title,
          descriptionHtml: descriptionHtml(collection.body_html),
          ...(src ? {image: {src, altText: collection.image.alt ?? collection.image.altText ?? ''}} : {}),
        }};
      } catch (error) {
        return {...row, issue: error.message};
      }
    }));
    collections.push(...batch.filter(Boolean));
  }
  return {platform:'shopify',origin, target, products, collections, warnings, sourceProductCount: allProducts.length};
}
