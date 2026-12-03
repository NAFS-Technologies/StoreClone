import {adminQuery} from '../../app-home/src/admin.js';

const COUNTS = `query StoreCloneCatalogCounts {
  shop{id name myshopifyDomain currencyCode}
  productsCount(limit:null){count precision}
  productVariantsCount(limit:null){count precision}
  onlinePublished:productsCount(limit:null,query:"published_status:published"){count precision}
  onlineUnpublished:productsCount(limit:null,query:"published_status:unpublished"){count precision}
}`;
const PUBLICATION = `query StoreCloneCatalogPublication($first:Int!,$filter:String!) {
  shop{id name myshopifyDomain currencyCode}
  products(first:$first,sortKey:ID,query:$filter){nodes{id updatedAt} pageInfo{hasNextPage}}
}`;
const PRODUCTS = `query StoreCloneCatalogProducts($first:Int!,$filter:String) {
  shop{id name myshopifyDomain currencyCode}
  products(first:$first,sortKey:ID,query:$filter){
    nodes{
      id handle title status vendor productType descriptionHtml tags updatedAt publishedAt onlineStoreUrl
      seo{title description} options{name position optionValues{name}}
      variantsCount{count precision}
      metafield(namespace:"$app",key:"storeclone_source_identity"){value}
      metafields(first:6,keys:["woocommerce.short_description","woocommerce.attributes","woocommerce.google_product_attributes","woocommerce.dimensions","woocommerce.shipping_class","woocommerce.tax_class"]){nodes{namespace key type value} pageInfo{hasNextPage}}
      media(first:8){nodes{id alt status mediaContentType ... on MediaImage{image{url}}} pageInfo{hasNextPage endCursor}}
    }
    pageInfo{hasNextPage}
  }
}`;
const VARIANTS = `query StoreCloneCatalogVariants($first:Int!,$filter:String) {
  shop{id name myshopifyDomain currencyCode}
  productVariants(first:$first,sortKey:ID,query:$filter){
    nodes{
      id updatedAt sku barcode price compareAtPrice taxable inventoryPolicy availableForSale
      barcodes(first:2){nodes{value type} pageInfo{hasNextPage}}
      product{id updatedAt} selectedOptions{name value}
      inventoryItem{id tracked requiresShipping unitCost{amount currencyCode} measurement{weight{unit value}}}
      metafields(first:4,keys:["woocommerce.dimensions","woocommerce.shipping_class","woocommerce.tax_class","woocommerce.google_product_attributes"]){nodes{namespace key type value} pageInfo{hasNextPage}}
      media(first:2){nodes{id alt status mediaContentType ... on MediaImage{image{url}}} pageInfo{hasNextPage endCursor}}
    }
    pageInfo{hasNextPage}
  }
}`;
const VARIANT_BARCODES = `query StoreCloneCatalogBarcodes($id:ID!) {
  shop{id name myshopifyDomain currencyCode}
  productVariant(id:$id){id updatedAt barcodes(first:20){nodes{value type} pageInfo{hasNextPage}}}
}`;
const MEDIA_TAIL = `query StoreCloneCatalogMedia($id:ID!,$after:String!) {
  shop{id name myshopifyDomain currencyCode}
  node(id:$id){
    ... on Product{id updatedAt media(first:100,after:$after){nodes{id alt status mediaContentType ... on MediaImage{image{url}}} pageInfo{hasNextPage endCursor}}}
    ... on ProductVariant{id updatedAt media(first:100,after:$after){nodes{id alt status mediaContentType ... on MediaImage{image{url}}} pageInfo{hasNextPage endCursor}}}
  }
}`;
const LOCATION = `query StoreCloneCatalogLocation($location:ID!) {
  shop{id name myshopifyDomain currencyCode}
  location(id:$location){id}
}`;
const INVENTORY = `query StoreCloneCatalogInventory($ids:[ID!]!,$location:ID!) {
  shop{id name myshopifyDomain currencyCode}
  nodes(ids:$ids){
    ... on InventoryItem{id tracked inventoryLevel(locationId:$location){location{id} quantities(names:["available"]){name quantity}}}
  }
}`;

export function gidNumber(id, type) {
  const prefix = `gid://shopify/${type}/`;
  const digits = typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : '';
  if (!/^[1-9]\d*$/.test(digits)) throw Error(`Shopify returned an invalid ${type} ID.`);
  return digits;
}

function exactCount(value, label) {
  if (value?.precision !== 'EXACT' || !Number.isSafeInteger(value.count) || value.count < 0) {
    throw Error(`Shopify did not return an exact ${label} count.`);
  }
  return value.count;
}

function censusCounts(data) {
  const products = exactCount(data.productsCount, 'product');
  const variants = exactCount(data.productVariantsCount, 'variant');
  const published = exactCount(data.onlinePublished, 'Online Store published product');
  const unpublished = exactCount(data.onlineUnpublished, 'Online Store unpublished product');
  if (published + unpublished !== products) throw Error('Shopify product publication counts do not cover the product census.');
  return {products, variants, published, unpublished};
}

async function readKeyset(request, operation, field, type, expected, first, onProgress, scope = '') {
  const records = [];
  let last = '0';
  let more;
  do {
    const filter = last === '0' ? scope : `${scope ? scope + ' ' : ''}id:>${last}`;
    const {[field]: page} = await request(operation, {first, filter: filter || null});
    more = page?.pageInfo?.hasNextPage;
    if (!Array.isArray(page?.nodes) || page.nodes.length > first || typeof more !== 'boolean' || (more && !page.nodes.length)) {
      throw Error(`Shopify returned an incomplete ${field} page.`);
    }
    for (const record of page.nodes) {
      const number = gidNumber(record?.id, type);
      if (number.length < last.length || (number.length === last.length && number <= last)) {
        throw Error(`Shopify ${field} IDs did not advance in ascending order.`);
      }
      last = number;
      records.push(record);
    }
    if (records.length > expected || more !== (records.length < expected)) {
      throw Error(`Shopify ${field} did not match the exact catalog count.`);
    }
    onProgress?.({phase: 'shopify-catalog', kind: field === 'products' ? 'products' : 'variants', done: records.length, total: expected});
  } while (more);
  return records;
}

async function completeMedia(request, record, first) {
  const nodes = [], ids = new Set(), cursors = new Set();
  let page = record.media;
  let limit = first;
  for (;;) {
    const more = page?.pageInfo?.hasNextPage, cursor = page?.pageInfo?.endCursor;
    if (!Array.isArray(page?.nodes) || page.nodes.length > limit || typeof more !== 'boolean' ||
        (more && (!page.nodes.length || typeof cursor !== 'string' || !cursor || cursors.has(cursor)))) {
      throw Error('Shopify returned an incomplete catalog media page.');
    }
    for (const media of page.nodes) {
      if (typeof media?.id !== 'string' || !media.id.startsWith('gid://shopify/') || ids.has(media.id)) {
        throw Error('Shopify returned an invalid or repeated catalog media ID.');
      }
      ids.add(media.id);
      nodes.push(media);
    }
    if (!more) return {nodes, pageInfo: page.pageInfo};
    cursors.add(cursor);
    const {node} = await request(MEDIA_TAIL, {id: record.id, after: cursor});
    if (node?.id !== record.id || node.updatedAt !== record.updatedAt || !node.media?.nodes?.length) {
      throw Error('Shopify catalog media changed during the audit.');
    }
    page = node.media;
    limit = 100;
  }
}

function addIdentifier(index, key, productId, variantId) {
  if (!key) return;
  const owners = index.get(key) || [];
  owners.push({productId, variantId});
  index.set(key, owners);
}

function checkBarcodePage(page, limit) {
  const {nodes, pageInfo} = page || {};
  if (!Array.isArray(nodes) || nodes.length > limit || typeof pageInfo?.hasNextPage !== 'boolean' ||
      (pageInfo.hasNextPage && nodes.length !== limit) || nodes.some(node => typeof node?.value !== 'string')) {
    throw Error('Shopify returned incomplete native barcode evidence.');
  }
}

async function readBarcodes(request, variant) {
  const initial = variant.barcodes;
  checkBarcodePage(initial, 2);
  if (!initial.pageInfo.hasNextPage) return initial;
  const {productVariant: record} = await request(VARIANT_BARCODES, {id: variant.id});
  const full = record?.barcodes;
  checkBarcodePage(full, 20);
  if (record.id !== variant.id || record.updatedAt !== variant.updatedAt || full.pageInfo.hasNextPage ||
      full.nodes.length <= initial.nodes.length || initial.nodes.some((node, index) =>
        node.value !== full.nodes[index].value || node.type !== full.nodes[index].type)) {
    throw Error('Shopify variant barcodes changed during the audit.');
  }
  return full;
}

async function readInventory(request, items, location) {
  const inventory = new Map();
  if (!location) return inventory;
  const verified = await request(LOCATION, {location});
  if (verified.location?.id !== location) throw Error('Shopify did not return the selected inventory location.');
  const itemIds = [...items.keys()];
  for (let i = 0; i < itemIds.length; i += 100) {
    const ids = itemIds.slice(i, i + 100);
    const {nodes} = await request(INVENTORY, {ids, location});
    if (!Array.isArray(nodes) || nodes.length !== ids.length) throw Error('Shopify returned an incomplete inventory batch.');
    for (const [index, item] of nodes.entries()) {
      const id = ids[index];
      if (item?.id !== id || item.tracked !== items.get(id)) throw Error('Shopify inventory changed during the audit.');
      const level = item.inventoryLevel;
      if (level === null) {
        inventory.set(id, null);
        continue;
      }
      const quantities = level?.quantities;
      if (level?.location?.id !== location || !Array.isArray(quantities) || quantities.length !== 1 ||
          quantities[0]?.name !== 'available' || !Number.isSafeInteger(quantities[0].quantity)) {
        throw Error('Shopify returned an invalid available inventory quantity.');
      }
      inventory.set(id, quantities[0].quantity);
    }
  }
  return inventory;
}

export async function readShopifyCatalog(expectedDomain, {query = adminQuery, location = '', stop = () => false, onProgress = () => {}} = {}) {
  const domain = typeof expectedDomain === 'string' ? expectedDomain.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw Error('Select a Shopify shop before auditing its catalog.');
  if (location) gidNumber(location, 'Location');
  let shop;
  async function request(operation, variables) {
    if (stop()) throw Error('Catalog audit stopped.');
    const data = await query(operation, variables);
    if (stop()) throw Error('Catalog audit stopped.');
    const current = data?.shop;
    if (current?.myshopifyDomain !== domain || !/^[A-Z]{3}$/.test(current.currencyCode) ||
        (shop && (current.id !== shop.id || current.currencyCode !== shop.currencyCode || current.name !== shop.name))) {
      throw Error('The Shopify destination changed during the catalog audit.');
    }
    if (!shop) {
      gidNumber(current.id, 'Shop');
      shop = current;
    }
    return data;
  }

  const counts = censusCounts(await request(COUNTS));
  const rawProducts = await readKeyset(request, PRODUCTS, 'products', 'Product', counts.products, 25, onProgress);
  const products = rawProducts.map(product => ({...product, variants: []}));
  const byProduct = new Map(products.map(product => [product.id, product]));
  const parentCounts = new Map(products.map(product => [product.id, exactCount(product.variantsCount, 'per-product variant')]));
  if ([...parentCounts.values()].reduce((sum, count) => sum + count, 0) !== counts.variants) {
    throw Error('Shopify per-product variant counts did not match the exact catalog count.');
  }

  const rawVariants = await readKeyset(request, VARIANTS, 'productVariants', 'ProductVariant', counts.variants, 40, onProgress);
  onProgress({phase: 'shopify-catalog-details'});
  const skus = new Map(), barcodes = new Map(), items = new Map();
  for (const variant of rawVariants) {
    const parent = byProduct.get(variant.product?.id);
    if (!parent || typeof parent.updatedAt !== 'string' || parent.updatedAt !== variant.product.updatedAt ||
        parent.variants.length >= parentCounts.get(parent.id)) {
      throw Error('A Shopify variant no longer matches its audited parent product.');
    }
    const item = variant.inventoryItem;
    gidNumber(item?.id, 'InventoryItem');
    if (items.has(item.id) || typeof item.tracked !== 'boolean' ||
        (variant.sku !== null && typeof variant.sku !== 'string') ||
        (variant.barcode !== null && typeof variant.barcode !== 'string')) {
      throw Error('Shopify returned invalid catalog variant identifiers or inventory evidence.');
    }
    items.set(item.id, item.tracked);
    addIdentifier(skus, variant.sku?.trim().toLowerCase(), parent.id, variant.id);
    const nativeBarcodes = await readBarcodes(request, variant);
    const barcodeValues = new Set([variant.barcode?.trim(), ...nativeBarcodes.nodes.map(node => node.value.trim())]);
    for (const barcode of barcodeValues) addIdentifier(barcodes, barcode, parent.id, variant.id);
    parent.variants.push({...variant, barcodes: nativeBarcodes, media: await completeMedia(request, variant, 2)});
  }
  for (const product of products) {
    product.media = await completeMedia(request, product, 8);
  }
  for (const state of ['published', 'unpublished']) {
    const records = await readKeyset(request, PUBLICATION, 'products', 'Product', counts[state], 250, undefined, 'published_status:' + state);
    for (const record of records) {
      const product = byProduct.get(record.id);
      if (!product || 'publishedOnlineStore' in product || typeof product.updatedAt !== 'string' || product.updatedAt !== record.updatedAt) {
        throw Error('Shopify product publication or revision changed during the audit.');
      }
      product.publishedOnlineStore = state === 'published';
    }
  }
  const inventory = await readInventory(request, items, location);
  const final = censusCounts(await request(COUNTS));
  if (Object.keys(counts).some(key => counts[key] !== final[key])) throw Error('The Shopify catalog count changed during the audit.');
  return {shop, products, counts: {products: counts.products, variants: counts.variants}, identifiers: {skus, barcodes}, location, inventory};
}
