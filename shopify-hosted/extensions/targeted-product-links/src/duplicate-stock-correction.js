import {adminQuery, linkSourceIdentity, readOrderCatalog} from '../../app-home/src/admin.js';
import {previewMappedProduct, verifyUniqueVariantSkus, verifyVariantIdentifierOwners} from '../../app-home/src/mapped-updates.js';
import {verifyWooSkuOwners} from '../../app-home/src/renamed-product-link.js';
import {positiveId, sameJson} from '../../app-home/src/values.js';
import {wooProductKey, wooRead} from '../../app-home/src/woo.js';
import {catalogSourceMarker, shopifyVariantOptionKey, sourceVariantOptionKey} from '../../catalog-audit/src/compare-catalog-audit.js';
import {readStockTrackingEvidence} from '../../catalog-audit/src/stock-tracking-evidence.js';
import {readWooCatalogAudit} from '../../catalog-audit/src/woo-catalog-audit.js';

const SCOPE = `query StoreCloneDuplicateTrackingScope {
  shop{id myshopifyDomain}
  currentAppInstallation{id accessScopes{handle}}
}`;
const OWNERS = `query StoreCloneDuplicateTrackingOwners($q:String!) {
  shop{id myshopifyDomain}
  currentAppInstallation{id}
  productVariants(first:20,query:$q){nodes{id sku product{id}} pageInfo{hasNextPage}}
}`;
const ENABLE = `mutation StoreCloneEnableDuplicateTracking($id:ID!,$input:InventoryItemInput!) {
  inventoryItemUpdate(id:$id,input:$input){inventoryItem{id tracked} userErrors{field}}
}`;
const LINK_BARCODES = `query StoreCloneRetainedLinkBarcodes($ids:[ID!]!) {
  shop{id myshopifyDomain}
  currentAppInstallation{id}
  nodes(ids:$ids){... on ProductVariant{id sku barcode barcodes(first:8){nodes{value} pageInfo{hasNextPage}}}}
}`;
const VARIANT_PREFIX = 'gid://shopify/ProductVariant/';
const VARIANT_ID = /^[1-9]\d{0,19}$/;
const SELLING_STATUSES = new Set(['ACTIVE', 'UNLISTED']);
const previews = new WeakMap();
const linkPreviews = new WeakMap();
const pending = new Set();

export function parseDuplicateStockRequest(wooProductId, retainedVariantId, duplicateVariantId) {
  const woo = String(wooProductId ?? '').trim();
  const variantId = raw => {
    const value = typeof raw === 'string' ? raw.trim() : '';
    const id = value.startsWith(VARIANT_PREFIX) ? value.slice(VARIANT_PREFIX.length) : value;
    return VARIANT_ID.test(id) ? VARIANT_PREFIX + id : '';
  };
  const retained = variantId(retainedVariantId), duplicate = variantId(duplicateVariantId);
  if (!VARIANT_ID.test(woo) || !positiveId(Number(woo)) || !retained || !duplicate || retained === duplicate) {
    throw Error('Enter a WooCommerce product ID and two different Shopify variant IDs.');
  }
  return {wooProductId:Number(woo), retainedVariantId:retained, duplicateVariantId:duplicate};
}

function checkStop(stop) {
  if (stop()) throw Error('Stock correction stopped.');
}

async function sourceStock(conn, input, sku, options) {
  const source = await readWooCatalogAudit(conn,{...options,productIds:[input.wooProductId]});
  const [parent] = source.products;
  const variants = parent?.variants.filter(v=>typeof v.raw.sku==='string' && v.raw.sku.trim().toLowerCase()===sku.toLowerCase()) ?? [];
  const [variant] = variants;
  if (parent?.id!==input.wooProductId || parent.raw.status!=='publish' || !parent.raw.slug ||
      parent.variationEvidence!=='verified' || variants.length!==1 || variant.raw.sku!==sku ||
      variant.raw.status!=='publish' || variant.raw.virtual!==false || variant.raw.downloadable===true ||
      variant.stock.tracked!==true || variant.stock.quantity!==0 || variant.stock.status!=='outofstock' ||
      variant.stock.policy!=='DENY' || (variant.raw.backorders ?? parent.raw.backorders)!=='no') {
    throw Error('WooCommerce must verify one published physical variant at zero stock with backorders off.');
  }
  const optionKey = sourceVariantOptionKey(variant);
  if (!optionKey) throw Error('The WooCommerce variant options could not be verified.');
  const owner = {id:variant.id,parent_id:parent.raw.type==='variable' ? parent.id : 0,sku};
  await verifyWooSkuOwners(wooRead(conn,options.fetcher),[owner],options.stop,{allStatuses:true});
  return {productId:parent.id,handle:parent.raw.slug,variantId:variant.id,optionKey};
}

async function skuOwners(scope, sku, variants, {query,stop}) {
  checkStop(stop);
  const q = 'sku:"' + sku.replace(/[\\":()*]/g, character=>'\\'+character) + '"';
  const result = await query(OWNERS,{q});
  checkStop(stop);
  if (!sameJson(result?.shop,scope.shop) || result.currentAppInstallation?.id!==scope.installation) {
    throw Error('The Shopify destination or StoreClone installation changed.');
  }
  const page = result.productVariants;
  if (!Array.isArray(page?.nodes) || page.nodes.length>20 || page.pageInfo?.hasNextPage!==false ||
      page.nodes.some(row=>!/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(row?.id ?? '') ||
        !/^gid:\/\/shopify\/Product\/[1-9]\d*$/.test(row.product?.id ?? '') || (row.sku!==null && typeof row.sku!=='string')) ||
      new Set(page.nodes.map(row=>row?.id)).size!==page.nodes.length) {
    throw Error('Shopify did not return a complete SKU owner list.');
  }
  const exact = page.nodes.filter(row=>typeof row?.sku==='string' && row.sku.trim().toLowerCase()===sku.toLowerCase());
  if (exact.length!==2 || variants.some(row=>!exact.some(owner=>owner.id===row.id && owner.sku===sku && owner.product?.id===row.product.id))) {
    throw Error('Shopify must verify exactly the two selected owners of this SKU.');
  }
}

function zeroStock(variant) {
  const {inventoryItem:item} = variant;
  return variant.inventoryQuantity===0 && variant.inventoryPolicy==='DENY' && item.requiresShipping &&
    item.levels.some(level=>level.isActive && level.location.isActive) &&
    item.levels.every(level=>level.quantities.every(value=>value.quantity===0));
}

async function observe(conn, input, options) {
  const {query,stop} = options;
  checkStop(stop);
  const {shop,currentAppInstallation} = await query(SCOPE);
  if (!/^gid:\/\/shopify\/AppInstallation\/[1-9]\d*$/.test(currentAppInstallation?.id ?? '') ||
      !currentAppInstallation.accessScopes?.some(row=>row.handle==='write_inventory')) {
    throw Error('StoreClone needs its approved Shopify inventory permission.');
  }
  if (options.link && !currentAppInstallation.accessScopes.some(row=>row.handle==='write_products')) {
    throw Error('StoreClone needs its approved Shopify product permission.');
  }
  const scope = {shop,installation:currentAppInstallation.id};
  const ids = [input.retainedVariantId,input.duplicateVariantId];
  const inventory = await readStockTrackingEvidence(shop,ids,options);
  const [retained,duplicate] = [...inventory.values()];
  const sku = retained.sku;
  if (!sku || sku.trim()!==sku || sku==='0' || sku.length>100 || /[,\p{Cc}\p{Cs}]/u.test(sku) ||
      duplicate.sku!==sku || retained.inventoryItem.sku!==sku || duplicate.inventoryItem.sku!==sku ||
      retained.product.id===duplicate.product.id || ![retained,duplicate].every(row=>SELLING_STATUSES.has(row.product.status))) {
    throw Error('Select two distinct Shopify products with the exact same SKU.');
  }
  if (!zeroStock(retained) || !zeroStock(duplicate) || !retained.inventoryItem.tracked || retained.availableForSale ||
      duplicate.inventoryItem.tracked===duplicate.availableForSale || duplicate.inventoryItem.trackedEditable.locked) {
    throw Error('Both Shopify variants must have zero stock at every level, and the retained copy must already be unavailable.');
  }
  const [source] = await Promise.all([sourceStock(conn,input,sku,options),skuOwners(scope,sku,[retained,duplicate],options)]);
  if (retained.product.handle!==source.handle || shopifyVariantOptionKey(retained)!==source.optionKey ||
      (retained.product.metafield!==null && catalogSourceMarker(retained.product)!==wooProductKey(conn.url,source.productId)) ||
      duplicate.product.metafield!==null) {
    throw Error('The retained product must match the WooCommerce handle and options, and the duplicate must have no saved source link.');
  }
  const latest = await readStockTrackingEvidence(shop,ids,options);
  if (!sameJson([...inventory],[...latest])) throw Error('Shopify inventory changed during verification. Preview again.');
  return {scope,source,sku,retained,duplicate};
}

function corrected(observation) {
  const duplicate = observation.duplicate;
  return {...observation,duplicate:{...duplicate,availableForSale:false,inventoryItem:{...duplicate.inventoryItem,tracked:true}}};
}

export async function previewDuplicateStockCorrection(conn, request, {query=adminQuery,fetcher=fetch,stop=()=>false}={}) {
  const input = parseDuplicateStockRequest(request?.wooProductId,request?.retainedVariantId,request?.duplicateVariantId);
  const options = {query,fetcher,stop};
  const before = await observe(conn,input,options);
  if (!sameJson(before,await observe(conn,input,options))) throw Error('The stock evidence changed. Preview again.');
  const preview = describe(input,before,before.duplicate.inventoryItem.tracked ? 'already_corrected' : 'ready');
  previews.set(preview,{origin:conn.url,input,before});
  return preview;
}

function describe(input, before, state) {
  return {
    state,
    shop:before.scope.shop,sku:before.sku,wooProductId:input.wooProductId,
    retained:{id:before.retained.id,handle:before.retained.product.handle},
    duplicate:{id:before.duplicate.id,handle:before.duplicate.product.handle},
  };
}

export async function applyDuplicateStockCorrection(preview, conn, {confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false}={}) {
  const plan = previews.get(preview);
  if (confirmed!==true || !plan || plan.origin!==conn?.url) throw Error('Confirm the current stock correction preview first.');
  const {input,before} = plan;
  const id = before.duplicate.inventoryItem.id;
  const key = before.scope.shop.id+':'+id;
  if (pending.has(key)) throw Error('This inventory item is already being verified.');
  pending.add(key);
  try {
    const options = {query,fetcher,stop};
    const current = await observe(conn,input,options);
    const expected = corrected(before);
    if (sameJson(current,expected)) return {status:'already_corrected'};
    if (!sameJson(before,current)) throw Error('The current Shopify or WooCommerce state differs from the preview. Preview again.');
    checkStop(stop);
    let accepted = false;
    try {
      const {inventoryItemUpdate:result} = await query(ENABLE,{id,input:{tracked:true}},{retryThrottles:false});
      accepted = result?.inventoryItem?.id===id && result.inventoryItem.tracked===true &&
        Array.isArray(result.userErrors) && result.userErrors.length===0;
    } catch { /* A lost response is reconciled by readback without resending the mutation. */ }
    let actual;
    try { actual = await observe(conn,input,{...options,stop:()=>false}); } catch {}
    if (!sameJson(actual,expected)) {
      previews.delete(preview);
      throw Error(accepted ? 'Shopify accepted tracking, but the resulting stock could not be verified. Run a fresh preview.' :
        'The tracking result could not be verified. Run a fresh preview before continuing.');
    }
    return {status:'corrected'};
  } finally {
    pending.delete(key);
  }
}

async function verifyLinkBarcodes(scope, entries, {query,stop}) {
  for (let start=0; start<entries.length; start+=25) {
    checkStop(stop);
    const batch = entries.slice(start,start+25);
    const result = await query(LINK_BARCODES,{ids:batch.map(row=>row.id)});
    if (!sameJson(result?.shop,scope.shop) || result.currentAppInstallation?.id!==scope.installation ||
        !Array.isArray(result.nodes) || result.nodes.length!==batch.length) {
      throw Error('Shopify did not return complete barcode evidence for the selected products.');
    }
    for (const [index, entry] of batch.entries()) {
      const row = result.nodes[index], expected = entry.sourceBarcode ?? '';
      if (row?.id!==entry.id || row.sku!==entry.sku || (row.barcode!==null && typeof row.barcode!=='string') ||
          (row.barcode ?? '')!==expected || row.barcodes?.pageInfo?.hasNextPage!==false ||
          !Array.isArray(row.barcodes.nodes) || row.barcodes.nodes.length>8 ||
          row.barcodes.nodes.some(barcode=>!expected || barcode?.value!==expected)) {
        throw Error('Resolve missing, extra or conflicting barcodes before linking the retained product.');
      }
    }
  }
}

async function observeRetainedLink(conn, input, options) {
  const {query,fetcher,stop} = options;
  const stock = await observe(conn,input,{...options,link:true});
  if (!stock.duplicate.inventoryItem.tracked) throw Error('Complete the duplicate stock correction before linking the retained product.');
  const retainedId = stock.retained.product.id;
  const sourceKey = wooProductKey(conn.url,input.wooProductId);
  const {products:[parent]} = await readWooCatalogAudit(conn,{fetcher,stop,productIds:[input.wooProductId]});
  if (parent?.id!==input.wooProductId || parent.variationEvidence!=='verified' || parent.raw.slug!==stock.source.handle ||
      parent.raw.status!=='publish' || !parent.variants.length || parent.unsupported) {
    throw Error('WooCommerce did not verify the complete retained product and its variants.');
  }
  const sourceOwners = parent.variants.map(variant=>({id:variant.id,parent_id:parent.raw.type==='variable'?parent.id:0,sku:variant.raw.sku}));
  if (sourceOwners.some(row=>typeof row.sku!=='string' || !row.sku || row.sku.trim()!==row.sku || row.sku==='0' ||
      row.sku.length>100 || /[,\p{Cc}\p{Cs}]/u.test(row.sku)) ||
      !sourceOwners.some(row=>row.sku===stock.sku && row.id===stock.source.variantId) ||
      new Set(sourceOwners.map(row=>row.sku.toLowerCase())).size!==sourceOwners.length) {
    throw Error('Every retained WooCommerce variant needs one verified and distinct SKU.');
  }
  const read = wooRead(conn,fetcher);
  const [catalog,payload] = await Promise.all([
    readOrderCatalog(query),
    previewMappedProduct(parent.raw,conn.url,{id:retainedId,sourceVariants:parent.variants.map(row=>row.raw)},read,query,{fields:{},linkExisting:true}),
    verifyWooSkuOwners(read,sourceOwners,stop,{allStatuses:true}),
  ]);
  const linked = catalogSourceMarker(stock.retained.product)===sourceKey;
  if (catalog.products.get(stock.source.handle)!==retainedId ||
      (linked ? catalog.productMappings.get(sourceKey)?.id!==retainedId : catalog.productMappings.has(sourceKey))) {
    throw Error('The WooCommerce source identity conflicts with an existing Shopify product link.');
  }
  if (payload.handle!==stock.source.handle || !payload.variantBefore.some(row=>row.id===stock.retained.id && row.sku===stock.sku)) {
    throw Error('The retained Shopify product or its variants changed. Preview again.');
  }
  const ordinary = payload.variantBefore.filter(row=>row.id!==stock.retained.id);
  if (ordinary.length) await verifyUniqueVariantSkus(ordinary,query);
  await verifyLinkBarcodes(stock.scope,[...payload.variantBefore,{id:stock.duplicate.id,sku:stock.sku}],options);
  await verifyVariantIdentifierOwners(payload.variantBefore.map(row=>({id:row.id,barcode:row.sourceBarcode})),query);
  if (!sameJson(stock,await observe(conn,input,{...options,link:true}))) throw Error('The stock evidence changed while checking the product link. Preview again.');
  return {stock,payload,linked};
}

export async function previewRetainedProductLink(conn, request, {query=adminQuery,fetcher=fetch,stop=()=>false}={}) {
  const input = parseDuplicateStockRequest(request?.wooProductId,request?.retainedVariantId,request?.duplicateVariantId);
  const before = await observeRetainedLink(conn,input,{query,fetcher,stop});
  const preview = describe(input,before.stock,before.linked ? 'already_linked' : 'ready');
  linkPreviews.set(preview,{origin:conn.url,input,before});
  return preview;
}

function sameLinkedResult(before, after, sourceKey) {
  if (!after?.linked) return false;
  const expected = {...before.stock,retained:{...before.stock.retained,
    product:{...before.stock.retained.product,metafield:{value:sourceKey}}}};
  const {updatedAt:beforeUpdated,...structureBefore} = before.payload;
  const {updatedAt:afterUpdated,...structureAfter} = after.payload;
  return Boolean(beforeUpdated && afterUpdated) && sameJson(expected,after.stock) && sameJson(structureBefore,structureAfter);
}

export async function applyRetainedProductLink(preview, conn, {confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false}={}) {
  const plan = linkPreviews.get(preview);
  if (confirmed!==true || !plan || plan.origin!==conn?.url) throw Error('Confirm the current retained product link first.');
  const {input,before} = plan;
  const productId = before.stock.retained.product.id;
  const sourceKey = wooProductKey(conn.url,input.wooProductId);
  const lock = before.stock.scope.shop.id+':'+productId;
  if (pending.has(lock)) throw Error('This Shopify product link is already being verified.');
  pending.add(lock);
  try {
    const options = {query,fetcher,stop};
    const current = await observeRetainedLink(conn,input,options);
    if (sameLinkedResult(before,current,sourceKey)) return {status:'already_linked'};
    if (!sameJson(before,current)) throw Error('The source link or Shopify product differs from the preview. Preview again.');
    checkStop(stop);
    try {
      await linkSourceIdentity((document,variables)=>query(document,variables,{retryThrottles:false}),productId,sourceKey);
    } catch { /* Reconcile the exact marker after an uncertain response. */ }
    let after;
    try { after = await observeRetainedLink(conn,input,{...options,stop:()=>false}); } catch {}
    if (!sameLinkedResult(before,after,sourceKey)) {
      linkPreviews.delete(preview);
      throw Error('The retained product link could not be verified. Run a fresh preview before continuing.');
    }
    return {status:'linked'};
  } finally {
    pending.delete(lock);
  }
}
