import {adminQuery} from '../../app-home/src/admin.js';
import {sameJson} from '../../app-home/src/values.js';

const BATCH = 8;
const PAGE = 8;
const MAX_LEVELS = 25000;
const STATES = ['available', 'committed', 'damaged', 'incoming', 'on_hand', 'quality_control', 'reserved', 'safety_stock'];
const STATUSES = new Set(['ACTIVE', 'ARCHIVED', 'DRAFT', 'UNLISTED']);
const EVIDENCE = `query StoreCloneStockTrackingEvidence($ids:[ID!]!,$first:Int!,$names:[String!]!,$after:String){
  shop{id myshopifyDomain}
  nodes(ids:$ids){... on ProductVariant{
    id sku availableForSale inventoryQuantity inventoryPolicy selectedOptions{name value}
    product{id handle status metafield(namespace:"$app",key:"storeclone_source_identity"){value}}
    inventoryItem{id sku tracked requiresShipping trackedEditable{locked}
      inventoryLevels(first:$first,includeInactive:true,after:$after){
        nodes{id isActive location{id isActive} quantities(names:$names){name quantity}}
        pageInfo{hasNextPage endCursor}
      }
    }
  }}
}`;

const invalid = () => Error('Shopify returned incomplete inventory evidence.');
const changed = () => Error('Shopify product or inventory evidence changed during the audit.');
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const nullableString = value => value === null || typeof value === 'string';
const isGid = (value, type) => {
  const prefix = `gid://shopify/${type}/`;
  return typeof value === 'string' && value.startsWith(prefix) && /^[1-9]\d*$/.test(value.slice(prefix.length));
};

function variantState(row) {
  const {id, sku, availableForSale, inventoryQuantity, inventoryPolicy, product, selectedOptions, inventoryItem} = row ?? {};
  const {id:itemId, sku:itemSku, tracked, requiresShipping, trackedEditable} = inventoryItem ?? {};
  if (!isGid(id,'ProductVariant') || !nullableString(sku) || typeof availableForSale !== 'boolean' ||
      (inventoryQuantity !== null && !Number.isSafeInteger(inventoryQuantity)) || !['DENY','CONTINUE'].includes(inventoryPolicy) ||
      !isGid(product?.id,'Product') || !nonempty(product.handle) || !STATUSES.has(product.status) ||
      (product.metafield !== null && typeof product.metafield?.value !== 'string') ||
      !Array.isArray(selectedOptions) || !selectedOptions.length || selectedOptions.some(option => !nonempty(option?.name) || !nonempty(option.value)) ||
      new Set(selectedOptions.map(option => option.name)).size !== selectedOptions.length ||
      !isGid(itemId,'InventoryItem') || !nullableString(itemSku) || typeof tracked !== 'boolean' ||
      typeof requiresShipping !== 'boolean' || typeof trackedEditable?.locked !== 'boolean') throw invalid();
  const {handle, status, metafield} = product;
  return {
    id, sku, availableForSale, inventoryQuantity, inventoryPolicy,
    selectedOptions:selectedOptions.map(({name,value}) => ({name,value})),
    product:{id:product.id,handle,status,metafield:metafield && {value:metafield.value}},
    inventoryItem:{id:itemId,sku:itemSku,tracked,requiresShipping,trackedEditable:{locked:trackedEditable.locked}},
  };
}

function inventoryLevel(row, itemId) {
  const {id,isActive,location,quantities} = row ?? {};
  const levelId = typeof id === 'string' && /^gid:\/\/shopify\/InventoryLevel\/[1-9]\d*\?inventory_item_id=([1-9]\d*)$/.exec(id);
  if (!levelId || !itemId.endsWith('/'+levelId[1]) || typeof isActive !== 'boolean' ||
      !isGid(location?.id,'Location') || typeof location.isActive !== 'boolean' ||
      !Array.isArray(quantities) || quantities.length !== STATES.length) throw invalid();
  const quantitiesByName = new Map();
  for (const quantity of quantities) {
    if (!STATES.includes(quantity?.name) || !Number.isSafeInteger(quantity.quantity) || quantitiesByName.has(quantity.name)) throw invalid();
    quantitiesByName.set(quantity.name,quantity.quantity);
  }
  return {id,isActive,location:{id:location.id,isActive:location.isActive},quantities:STATES.map(name => ({name,quantity:quantitiesByName.get(name)}))};
}

export async function readStockTrackingEvidence(expectedShop, variantIds, {query=adminQuery,stop=()=>false,onProgress=()=>{},pass}={}) {
  if (!isGid(expectedShop?.id,'Shop') || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(expectedShop.myshopifyDomain ?? '') ||
      !Array.isArray(variantIds) || ![...variantIds].every(id => isGid(id,'ProductVariant')) ||
      new Set(variantIds).size !== variantIds.length) throw invalid();
  const evidence = new Map(), items = new Set(), products = new Map(), locations = new Map();
  const checkStop = () => { if (stop()) throw Error('Stock tracking audit stopped.'); };
  async function request(ids,after = null) {
    checkStop();
    const data = await query(EVIDENCE,{ids,first:PAGE,names:STATES,after});
    checkStop();
    if (data?.shop?.id !== expectedShop.id || data.shop.myshopifyDomain !== expectedShop.myshopifyDomain) {
      throw Error('The Shopify destination changed during the stock tracking audit.');
    }
    if (!Array.isArray(data.nodes) || data.nodes.length !== ids.length) throw invalid();
    return data.nodes;
  }
  async function readLevels(initialPage,state) {
    let page = initialPage;
    const levels = [], levelIds = new Set(), locationIds = new Set(), cursors = new Set();
    while (true) {
      const {nodes,pageInfo} = page ?? {};
      if (!Array.isArray(nodes) || nodes.length > PAGE || typeof pageInfo?.hasNextPage !== 'boolean' ||
          (pageInfo.hasNextPage && !nonempty(pageInfo.endCursor)) ||
          ((pageInfo.hasNextPage || cursors.size) && !nodes.length) || cursors.has(pageInfo.endCursor) ||
          levels.length + nodes.length > MAX_LEVELS) throw invalid();
      for (const row of nodes) {
        const level = inventoryLevel(row,state.inventoryItem.id);
        const {id,isActive} = level.location;
        if (levelIds.has(level.id) || locationIds.has(id)) throw invalid();
        if (locations.has(id) && locations.get(id) !== isActive) throw changed();
        levelIds.add(level.id);
        locationIds.add(id);
        locations.set(id,isActive);
        levels.push(level);
      }
      if (!pageInfo.hasNextPage) break;
      const after = pageInfo.endCursor;
      cursors.add(after);
      const [productVariant] = await request([state.id],after);
      if (!sameJson(variantState(productVariant),state)) throw changed();
      page = productVariant.inventoryItem.inventoryLevels;
    }
    return levels.sort((left,right) => left.location.id.localeCompare(right.location.id) || left.id.localeCompare(right.id));
  }
  for (let start=0; start<variantIds.length; start+=BATCH) {
    const ids = variantIds.slice(start,start+BATCH);
    const nodes = await request(ids);
    const byId = new Map(nodes.map(row => [row?.id,row]));
    for (const id of ids) {
      const row = byId.get(id), state = variantState(row);
      const itemId = state.inventoryItem.id, previousProduct = products.get(state.product.id);
      if (items.has(itemId)) throw invalid();
      if (previousProduct && !sameJson(previousProduct,state.product)) throw changed();
      items.add(itemId);
      products.set(state.product.id,state.product);
      const levels = await readLevels(row.inventoryItem.inventoryLevels,state);
      evidence.set(id,{...state,inventoryItem:{...state.inventoryItem,levels}});
    }
    onProgress({phase:'shopify-stock-tracking',done:evidence.size,total:variantIds.length,pass});
  }
  checkStop();
  return evidence;
}
