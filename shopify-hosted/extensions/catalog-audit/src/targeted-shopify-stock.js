import {adminQuery} from '../../app-home/src/admin.js';
import {sameJson, text} from '../../app-home/src/values.js';

const BATCH = 25;
const PAGE = 100;
const SCOPE = `query StoreCloneTargetedStockScope($location:ID!){
  shop{id name myshopifyDomain currencyCode}
  location(id:$location){id name isActive}
}`;
const OWNERS = `query StoreCloneTargetedStockOwners($first:Int!,$q:String!,$location:ID!){
  shop{id name myshopifyDomain currencyCode}
  location(id:$location){id name isActive}
  productVariants(first:$first,query:$q,sortKey:ID){
    nodes{
      id sku inventoryQuantity inventoryPolicy product{id handle status}
      inventoryItem{id tracked requiresShipping inventoryLevel(locationId:$location){location{id} quantities(names:["available"]){name quantity}}}
    }
    pageInfo{hasNextPage}
  }
}`;

const drift = () => Error('Shopify SKU ownership or inventory changed during the audit.');
const skuKey = sku => text(sku).toLowerCase();
const quotedSku = sku => 'sku:"' + sku.replace(/[\\":()*]/g, character => '\\' + character) + '"';
const productStatus = new Set(['ACTIVE', 'ARCHIVED', 'DRAFT', 'UNLISTED']);

function isGid(id, type) {
  const prefix = `gid://shopify/${type}/`;
  return typeof id === 'string' && id.startsWith(prefix) && /^[1-9]\d*$/.test(id.slice(prefix.length));
}

function stockRow(variant, location) {
  const {id, sku, inventoryQuantity, inventoryPolicy, product, inventoryItem: item} = variant;
  if ((inventoryQuantity !== null && !Number.isSafeInteger(inventoryQuantity)) ||
      !['DENY', 'CONTINUE'].includes(inventoryPolicy) || !isGid(product?.id, 'Product') ||
      !text(product.handle) || !productStatus.has(product.status) || !isGid(item?.id, 'InventoryItem') ||
      typeof item.tracked !== 'boolean' || typeof item.requiresShipping !== 'boolean') {
    throw Error('Shopify returned invalid SKU owner or inventory item fields.');
  }
  let available = null;
  if (item.inventoryLevel !== null) {
    const level = item.inventoryLevel, quantities = level?.quantities;
    if (level?.location?.id !== location || !Array.isArray(quantities) || quantities.length !== 1 ||
        quantities[0]?.name !== 'available' || !Number.isSafeInteger(quantities[0].quantity)) {
      throw Error('Shopify returned invalid available stock for the selected location.');
    }
    if (item.tracked) available = quantities[0].quantity;
  }
  return {id, sku, inventoryQuantity, inventoryPolicy, available,
    product:{id:product.id,handle:product.handle,status:product.status},
    inventoryItem:{id:item.id,tracked:item.tracked,requiresShipping:item.requiresShipping}};
}

export async function readShopifyStockOwners(expectedDomain, {skus, location, query = adminQuery, stop = () => false, onProgress = () => {}} = {}) {
  const domain = text(expectedDomain).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain) || !isGid(location, 'Location')) {
    throw Error('Select a Shopify shop and inventory location before auditing stock.');
  }
  if (!Array.isArray(skus) || skus.some(sku => !text(sku) || /[\p{Cc}\p{Cs}]/u.test(sku))) {
    throw Error('Enter valid SKUs before auditing stock.');
  }
  const terms = new Map(skus.map(sku => [skuKey(sku), text(sku)]));
  const entries = [...terms.entries()];
  let shop, selectedLocation;
  const checkStop = () => { if (stop()) throw Error('Shopify stock audit stopped.'); };
  async function request(document, variables) {
    checkStop();
    const data = await query(document, variables);
    checkStop();
    const current = data?.shop, selected = data?.location;
    if (current?.myshopifyDomain !== domain || !isGid(current.id, 'Shop') || !text(current.name) ||
        !/^[A-Z]{3}$/.test(current.currencyCode ?? '') || (shop && !sameJson(shop, current))) {
      throw Error('The Shopify destination changed during the stock audit.');
    }
    if (selected?.id !== location || !text(selected.name) || typeof selected.isActive !== 'boolean') {
      throw Error('Shopify did not return the selected inventory location.');
    }
    if (selectedLocation && !sameJson(selectedLocation, selected)) throw drift();
    shop ??= current;
    selectedLocation ??= selected;
    return data;
  }

  async function readPass(pass) {
    const bySku = new Map(entries.map(([sku]) => [sku, []]));
    const variantIds = new Set(), itemIds = new Set(), products = new Map();
    for (let start = 0; start < entries.length; start += BATCH) {
      const batch = new Map(entries.slice(start, start + BATCH));
      const q = [...batch.values()].map(quotedSku).join(' OR ');
      const {productVariants: page} = await request(OWNERS, {first:PAGE,q,location});
      if (!Array.isArray(page?.nodes) || page.nodes.length > PAGE || page.pageInfo?.hasNextPage !== false) {
        throw Error('Shopify did not return a complete SKU owner page.');
      }
      const pageIds = new Set();
      for (const variant of page.nodes) {
        if (!isGid(variant?.id, 'ProductVariant') || (variant.sku !== null && typeof variant.sku !== 'string')) {
          throw Error('Shopify returned an invalid variant ID or SKU.');
        }
        if (pageIds.has(variant.id)) throw Error('Shopify returned a repeated variant ID.');
        pageIds.add(variant.id);
        const key = skuKey(variant.sku);
        if (!batch.has(key)) continue;
        const row = stockRow(variant, location);
        if (variantIds.has(row.id) || itemIds.has(row.inventoryItem.id)) throw Error('Shopify returned a repeated SKU owner or inventory item ID.');
        const parent = products.get(row.product.id);
        if (parent && !sameJson(parent, row.product)) throw drift();
        variantIds.add(row.id);
        itemIds.add(row.inventoryItem.id);
        products.set(row.product.id, row.product);
        bySku.get(key).push(row);
      }
      onProgress({phase:'shopify-stock-owners',done:start+batch.size,total:entries.length,pass});
    }
    checkStop();
    for (const rows of bySku.values()) rows.sort((a,b) => a.id.localeCompare(b.id));
    return bySku;
  }

  if (!entries.length) {
    await request(SCOPE, {location});
    return {shop,location:selectedLocation,bySku:new Map()};
  }
  const bySku = await readPass('scan');
  const latest = await readPass('verify');
  if (!sameJson([...bySku], [...latest])) throw drift();
  return {shop,location:selectedLocation,bySku};
}
