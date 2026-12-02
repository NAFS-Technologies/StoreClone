import {fingerprint, positiveId, text} from '../../app-home/src/values.js';
import {readShopifyStockOwners} from './targeted-shopify-stock.js';
import {readWooCatalogAudit} from './woo-catalog-audit.js';

const TARGET = 'query StoreCloneStockAuditTarget{shop{myshopifyDomain}}';
const LOCATION_ID = /^gid:\/\/shopify\/Location\/[1-9]\d*$/;
const skuKey = value => text(value).toLowerCase();

function stockFacts(source) {
  return source.products.flatMap(parent => {
    const base = {
      woo_product_id:parent.id, woo_handle:text(parent.raw.slug), woo_product_status:text(parent.raw.status),
    };
    if (parent.variationEvidence !== 'verified' || !parent.variants.length) {
      return [{...base,source_state:'stock_scope_unverified'}];
    }
    return parent.variants.map(({id,raw,stock}) => ({
      ...base, woo_variation_id:parent.raw.type==='variable' ? id : '',
      woo_variant_status:text(raw.status), woo_sku:text(raw.sku),
      woo_stock_quantity:stock.tracked===true && Number.isSafeInteger(stock.quantity) ? stock.quantity : '',
      woo_inventory_tracked:stock.tracked ?? '', woo_stock_status:text(stock.status),
      woo_requires_shipping:typeof raw.virtual==='boolean' ? !raw.virtual : '',
      woo_backorders:text(raw.backorders ?? parent.raw.backorders),
      woo_inventory_policy:stock.policy ?? '',
      source_state:'observed',
    }));
  });
}

function field(expected, actual) {
  if (expected==='' || actual==null) return 'unverified';
  return expected===actual ? 'matched' : 'different';
}

function quantityVerdict(source, owner) {
  if (typeof source.woo_inventory_tracked!=='boolean') return 'source_unverified';
  if (!source.woo_inventory_tracked) return 'source_untracked';
  if (owner.inventoryItem.tracked===false) return 'shopify_untracked';
  if (source.woo_stock_quantity==='') return 'source_unverified';
  if (owner.available===null) return 'shopify_level_missing';
  return field(source.woo_stock_quantity,owner.available);
}

export function compareStockOwners(sourceRows, native) {
  const sourceSkuCounts = new Map();
  for (const source of sourceRows) {
    const key=skuKey(source.woo_sku);
    if (key) sourceSkuCounts.set(key,(sourceSkuCounts.get(key)??0)+1);
  }
  const nativeVariants=new Set();
  const rows=sourceRows.flatMap(source => {
    const key=skuKey(source.woo_sku), owners=key ? native.bySku.get(key) ?? [] : [];
    const base={
      ...source,
      shopify_location_id:native.location.id, shopify_location_name:native.location.name,
      shopify_location_active:native.location.isActive,
      source_sku_occurrences:sourceSkuCounts.get(key)??0, shopify_sku_owners:owners.length,
      ownership:!key ? source.source_state==='observed' ? 'source_sku_missing' : 'source_scope_unverified' :
        owners.length===0 ? 'missing_shopify_owner' : owners.length>1 ? 'duplicate_shopify_sku' :
          sourceSkuCounts.get(key)!==1 ? 'duplicate_source_sku' : 'one_shopify_owner',
    };
    if (!owners.length) return [base];
    return owners.map(owner => {
      const {id,sku,inventoryQuantity,inventoryPolicy,inventoryItem,product,available}=owner;
      const quantity=quantityVerdict(source,owner);
      nativeVariants.add(id);
      return {
        ...base,
        shopify_product_id:product.id, shopify_product_handle:product.handle, shopify_product_status:product.status,
        shopify_variant_id:id, shopify_sku:sku, shopify_inventory_item_id:inventoryItem.id,
        shopify_inventory_tracked:inventoryItem.tracked, shopify_requires_shipping:inventoryItem.requiresShipping,
        shopify_inventory_policy:inventoryPolicy, shopify_location_available:inventoryItem.tracked ? available ?? '' : '',
        shopify_aggregate_quantity:inventoryQuantity ?? '',
        quantity_match:quantity,
        quantity_delta:['matched','different'].includes(quantity) ? available-source.woo_stock_quantity : '',
        shipping_match:field(source.woo_requires_shipping,inventoryItem.requiresShipping),
        tracking_match:field(source.woo_inventory_tracked,inventoryItem.tracked),
        backorder_match:field(source.woo_inventory_policy,inventoryPolicy),
      };
    });
  });
  return {
    rows,
    stockCounts:{
      sourceProducts:new Set(sourceRows.map(row=>row.woo_product_id)).size,
      sourceVariants:sourceRows.filter(row=>row.source_state==='observed').length,
      sourceSkus:sourceSkuCounts.size,
      nativeVariants:nativeVariants.size,
      sharedSkus:[...native.bySku.values()].filter(owners=>owners.length>1).length,
    },
  };
}

export async function readTargetedStockAudit(conn,{
  productIds,location,query,fetcher,stop=()=>false,onProgress=()=>{},
}={}) {
  if (!Array.isArray(productIds) || !productIds.length || productIds.length>25 ||
      ![...productIds].every(positiveId) || new Set(productIds).size!==productIds.length) {
    throw Error('Enter up to 25 different WooCommerce product IDs.');
  }
  if (!LOCATION_ID.test(location ?? '')) throw Error('Select the Shopify inventory location.');
  const {shop}=await query(TARGET);
  const options={productIds,fetcher,stop,onProgress};
  const first=await readWooCatalogAudit(conn,options), sourceRows=stockFacts(first);
  const proof=await fingerprint(sourceRows);
  const skus=[...new Set(sourceRows.map(row=>text(row.woo_sku)).filter(Boolean))];
  const native=await readShopifyStockOwners(shop.myshopifyDomain,{skus,location,query,stop,onProgress});
  onProgress({phase:'verifyStock'});
  const second=await readWooCatalogAudit(conn,{...options,onProgress:()=>{}});
  if (second.currency!==first.currency || await fingerprint(stockFacts(second))!==proof) {
    throw Error('WooCommerce stock, variant ownership, or shipping fields changed during the audit. Run a fresh audit.');
  }
  if (stop()) throw Error('Stock ownership audit stopped.');
  return {
    ...compareStockOwners(sourceRows,native),
    warnings:first.warnings.filter(warning=>warning.startsWith('WooCommerce variation membership')),
  };
}
