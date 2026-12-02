import {verifyWooSkuOwners} from '../../app-home/src/renamed-product-link.js';
import {fingerprint, positiveId, sameJson, text} from '../../app-home/src/values.js';
import {wooRead} from '../../app-home/src/woo.js';
import {catalogSourceMarker, shopifyVariantOptionKey, sourceVariantOptionKey} from './compare-catalog-audit.js';
import {readStockTrackingEvidence} from './stock-tracking-evidence.js';
import {readShopifyStockOwners} from './targeted-shopify-stock.js';
import {readWooCatalogAudit} from './woo-catalog-audit.js';

const TARGET = 'query StoreCloneStockAuditTarget{shop{myshopifyDomain}}';
const LOCATION_ID = /^gid:\/\/shopify\/Location\/[1-9]\d*$/;
const WOO_SKU_BATCH = 20;
const skuKey = value => text(value).toLowerCase();

function stockFacts(source, trackingPreview) {
  return source.products.flatMap(parent => {
    const base = {
      woo_product_id:parent.id, woo_handle:text(parent.raw.slug), woo_product_status:text(parent.raw.status),
    };
    if (parent.variationEvidence !== 'verified' || !parent.variants.length) {
      return [{...base,source_state:'stock_scope_unverified'}];
    }
    return parent.variants.map(variant => {
      const {id,raw,stock} = variant;
      return {
        ...base, woo_variation_id:parent.raw.type==='variable' ? id : '',
        woo_variant_status:text(raw.status), woo_sku:text(raw.sku),
        woo_stock_quantity:stock.tracked===true && Number.isSafeInteger(stock.quantity) ? stock.quantity : '',
        woo_inventory_tracked:stock.tracked ?? '', woo_stock_status:text(stock.status),
        woo_requires_shipping:typeof raw.virtual==='boolean' ? !raw.virtual : '',
        woo_backorders:text(raw.backorders ?? parent.raw.backorders),
        woo_inventory_policy:stock.policy ?? '',
        source_state:'observed',
        ...(trackingPreview ? {woo_option_key:sourceVariantOptionKey(variant) ?? ''} : {}),
      };
    });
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

function needsTrackingEvidence(row) {
  return row.source_state === 'observed' && row.woo_product_status === 'publish' && row.woo_variant_status === 'publish' &&
    row.woo_inventory_tracked === true && row.woo_stock_quantity === 0 && row.woo_stock_status === 'outofstock' &&
    row.woo_backorders === 'no' && row.woo_inventory_policy === 'DENY' && row.woo_requires_shipping === true &&
    row.shopify_inventory_tracked === false && ['ACTIVE', 'UNLISTED'].includes(row.shopify_product_status);
}

function trackingVerdict(row, evidence, linked, optionsMatch) {
  const {inventoryItem:item, product} = evidence;
  if (item.id !== row.shopify_inventory_item_id || item.tracked !== row.shopify_inventory_tracked ||
      item.requiresShipping !== row.shopify_requires_shipping || evidence.sku !== row.shopify_sku ||
      product.id !== row.shopify_product_id || product.handle !== row.shopify_product_handle ||
      product.status !== row.shopify_product_status || evidence.inventoryPolicy !== row.shopify_inventory_policy ||
      evidence.inventoryQuantity !== (row.shopify_aggregate_quantity === '' ? null : row.shopify_aggregate_quantity)) {
    throw Error('A Shopify SKU owner or inventory item changed during the tracking preview. Run a fresh audit.');
  }
  if (!evidence.availableForSale) return 'already_unavailable';
  if (row.source_sku_occurrences !== 1 || item.sku !== row.woo_sku || evidence.sku !== row.woo_sku) return 'source_sku_review';
  if (item.requiresShipping !== true || evidence.inventoryPolicy !== 'DENY') return 'shopify_policy_review';
  if (item.trackedEditable.locked) return 'tracking_locked';
  if (evidence.inventoryQuantity !== 0 || item.levels.some(level=>level.quantities.some(quantity=>quantity.quantity !== 0))) {
    return 'nonzero_or_unverified_stock';
  }
  if (!item.levels.some(level => level.isActive && level.location.isActive && level.location.id === row.shopify_location_id)) {
    return 'no_active_level_at_selected_location';
  }
  if (!linked || !optionsMatch || row.shopify_sku_owners !== 1) return 'source_identity_review';
  return row.woo_sku.length <= 100 && !row.woo_sku.includes(',') ? 'candidate' : 'source_sku_review';
}

async function attachTrackingPreview(report, inventory, conn, {fetcher,stop}) {
  const counts = {candidates:0, identityReview:0, inventoryReview:0, unavailable:0};
  const candidates = [];
  for (const row of report.rows) {
    const evidence = inventory.get(row.shopify_variant_id);
    if (!evidence || !needsTrackingEvidence(row)) {
      row.tracking_preview = row.source_state === 'observed' ? 'not_applicable' : 'source_scope_unverified';
      continue;
    }
    const linked = catalogSourceMarker(evidence.product) === JSON.stringify([conn.url, `woo:${row.woo_product_id}`]);
    const optionsMatch = Boolean(row.woo_option_key) && shopifyVariantOptionKey(evidence) === row.woo_option_key;
    const verdict = trackingVerdict(row, evidence, linked, optionsMatch);
    Object.assign(row, {
      tracking_preview:verdict,
      shopify_available_for_sale:evidence.availableForSale,
      shopify_tracking_locked:evidence.inventoryItem.trackedEditable.locked,
      shopify_source_link_match:linked ? 'matched' : 'review',
      shopify_selected_options_match:optionsMatch ? 'matched' : 'review',
      shopify_all_inventory_levels:JSON.stringify(evidence.inventoryItem.levels),
    });
    if (verdict === 'candidate') candidates.push(row);
    else if (verdict === 'source_identity_review' || verdict === 'source_sku_review') counts.identityReview++;
    else if (verdict === 'already_unavailable') counts.unavailable++;
    else counts.inventoryReview++;
  }
  if (!candidates.length) return counts;
  const read = wooRead(conn,fetcher);
  for (let start = 0; start < candidates.length; start += WOO_SKU_BATCH) {
    const batch = candidates.slice(start,start+WOO_SKU_BATCH);
    const owners = batch.map(row=>({
      id:row.woo_variation_id || row.woo_product_id,
      parent_id:row.woo_variation_id ? row.woo_product_id : 0,
      sku:row.woo_sku,
    }));
    try {
      await verifyWooSkuOwners(read,owners,stop,{allStatuses:true});
      counts.candidates += batch.length;
    } catch (error) {
      if (stop()) throw error;
      // An incomplete group response cannot establish any owner in that group.
      for (const row of batch) row.tracking_preview = 'source_sku_review';
      counts.identityReview += batch.length;
    }
  }
  return counts;
}

export async function readTargetedStockAudit(conn,{
  productIds,location,query,fetcher,stop=()=>false,onProgress=()=>{},trackingPreview=false,
}={}) {
  if (!Array.isArray(productIds) || !productIds.length || productIds.length>25 ||
      ![...productIds].every(positiveId) || new Set(productIds).size!==productIds.length) {
    throw Error('Enter up to 25 different WooCommerce product IDs.');
  }
  if (!LOCATION_ID.test(location ?? '')) throw Error('Select the Shopify inventory location.');
  const {shop}=await query(TARGET);
  const options={productIds,fetcher,stop,onProgress};
  const first=await readWooCatalogAudit(conn,options), sourceRows=stockFacts(first, trackingPreview);
  const proof=await fingerprint(sourceRows);
  const skus=[...new Set(sourceRows.map(row=>text(row.woo_sku)).filter(Boolean))];
  const native=await readShopifyStockOwners(shop.myshopifyDomain,{skus,location,query,stop,onProgress});
  const report=compareStockOwners(sourceRows,native);
  const variantIds=trackingPreview ? [...new Set(report.rows.filter(needsTrackingEvidence).map(row=>row.shopify_variant_id))] : [];
  const evidence=variantIds.length ? await readStockTrackingEvidence(native.shop,variantIds,{query,stop,onProgress,pass:'scan'}) : new Map();
  onProgress({phase:'verifyStock'});
  const second=await readWooCatalogAudit(conn,{...options,onProgress:()=>{}});
  if (second.currency!==first.currency || await fingerprint(stockFacts(second, trackingPreview))!==proof) {
    throw Error('WooCommerce stock, variant ownership, or shipping fields changed during the audit. Run a fresh audit.');
  }
  const trackingCounts = trackingPreview ? await attachTrackingPreview(report,evidence,conn,options) : null;
  if (trackingCounts?.candidates) {
    const candidateSkus = report.rows.filter(row=>row.tracking_preview==='candidate').map(row=>row.woo_sku);
    const latest = await readShopifyStockOwners(shop.myshopifyDomain,{skus:candidateSkus,location,query,stop,onProgress});
    if (!sameJson(native.shop,latest.shop) || !sameJson(native.location,latest.location) ||
        candidateSkus.map(skuKey).some(key=>!sameJson(native.bySku.get(key),latest.bySku.get(key)))) {
      throw Error('Shopify SKU ownership or selected inventory changed during the tracking preview. Run a fresh audit.');
    }
  }
  if (variantIds.length) {
    const latest=await readStockTrackingEvidence(native.shop,variantIds,{query,stop,onProgress,pass:'verify'});
    if (!sameJson([...evidence],[...latest])) throw Error('Shopify stock or source links changed during the tracking preview. Run a fresh audit.');
  }
  if (stop()) throw Error('Stock ownership audit stopped.');
  return {
    ...report,
    ...(trackingPreview ? {trackingCounts} : {}),
    warnings:first.warnings.filter(warning=>warning.startsWith('WooCommerce variation membership')),
  };
}
