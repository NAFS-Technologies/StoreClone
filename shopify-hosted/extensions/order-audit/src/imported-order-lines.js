import {historicalLines, orderProductMappings} from '../../app-home/src/additional.js';
import {readOrderCatalog} from '../../app-home/src/admin.js';
import {archivedOrderItemId,archivedOrderLineIdentity,readArchivedLinkedVariant,readArchivedOrderReceipts} from '../../app-home/src/order-archive-receipts.js';
import {cents} from '../../app-home/src/history-normalize.js';
import {orderSourceMatch} from '../../app-home/src/order-reconcile.js';
import {boundedText, fingerprint, positiveId, text} from '../../app-home/src/values.js';

const PAGE = 40;
const MAX_LINES = 25000;
const LINE_ID = /^gid:\/\/shopify\/LineItem\/[1-9]\d*$/;
const VARIANT_ID = /^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/;
const LINES = `query ImportedOrderLineEvidence($id:ID!,$after:String) {
  order(id:$id) {
    id updatedAt tags sourceIdentifier cancelledAt
    parentReceiptType:metafield(namespace:"$app",key:"woo_order_parent_only_items"){type}
    retiredReceiptType:metafield(namespace:"$app",key:"woo_order_retired_items"){type}
    lineItems(first:40,after:$after) {
      nodes {
        id title sku quantity currentQuantity requiresShipping variant{id} customAttributes{key value}
        product{id metafield(namespace:"$app",key:"storeclone_source_identity"){value}}
        originalTotalSet{shopMoney{amount currencyCode}}
        discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}}
        taxLines{priceSet{shopMoney{amount currencyCode}}}
      }
      pageInfo{hasNextPage endCursor}
    }
  }
}`;

// A catalog change need not change the Shopify order's updatedAt.
export function pinOrderLineEvidence(query) {
  const requests = new Map();
  const read = async (document, variables, scope = 'catalog') => {
    const key = JSON.stringify([document, variables]);
    if (!requests.has(key)) {
      const result = await query(document, variables);
      requests.set(key, {document, variables, scope, result, proof:await fingerprint(result)});
    }
    return requests.get(key).result;
  };
  let catalog;
  return {
    read,
    readLines: (document, variables) => read(document, variables, 'order lines'),
    load: () => catalog ??= readOrderCatalog(read),
    async verify() {
      for (const {document, variables, scope, proof} of requests.values()) {
        if (await fingerprint(await query(document, variables)) !== proof) {
          throw Error('The Shopify '+scope+' changed while checking imported order lines.');
        }
      }
    },
  };
}

async function nativeLines(query, reference, verifySource) {
  const nodes = [], cursors = new Set(), ids = new Set();
  if (!Number.isFinite(Date.parse(reference.updatedAt))) throw Error();
  let after = null, cancelled, anchor;
  do {
    const {order} = await query(LINES,{id:reference.shopifyId,after});
    const page = order?.lineItems, more = page?.pageInfo?.hasNextPage, cursor = page?.pageInfo?.endCursor;
    if (order?.id !== reference.shopifyId || order.updatedAt !== reference.updatedAt ||
        verifySource && !orderSourceMatch(order,reference.tag) ||
        (order.cancelledAt !== null && !Number.isFinite(Date.parse(order.cancelledAt))) ||
        after && cancelled !== order.cancelledAt || !Array.isArray(page?.nodes) || page.nodes.length > PAGE ||
        nodes.length + page.nodes.length > MAX_LINES || typeof more !== 'boolean' ||
        (more && (!page.nodes.length || typeof cursor !== 'string' || !cursor || cursors.has(cursor)))) throw Error();
    if (!after) anchor = order;
    cancelled = order.cancelledAt;
    for (const line of page.nodes) {
      if (!LINE_ID.test(line?.id) || ids.has(line.id)) throw Error();
      ids.add(line.id);
      nodes.push(line);
    }
    after = more ? cursor : null;
    if (after) cursors.add(after);
  } while (after);
  return {nodes, cancelled, anchor};
}

const nameOrSku = line => [line.sku || '', line.sku ? '' : line.title];
const sourceId = value => (value === 0 || positiveId(value)) ? value : null;
const amountVerdict = (actual, expected) => actual === expected ? 'matched' : 'review';
const nativeVariant = line => VARIANT_ID.test(line.variant?.id) ? line.variant.id : '';
const money = read => { try { return read(); } catch { return null; } };
function nativeMoney(bag,currency) {
  if (!currency || bag?.shopMoney?.currencyCode !== currency) throw Error();
  return cents(bag.shopMoney.amount);
}
const sum = (rows,key,currency) => rows.reduce((total,row)=>total+nativeMoney(row[key],currency),0);

function lineMoneyEvidence(source, nativeSubtotal, nativeDiscount, currency) {
  if (!/^[A-Z]{3}$/.test(currency) || nativeSubtotal===null ||
      !Number.isSafeInteger(nativeDiscount) || nativeDiscount<0 || nativeDiscount>nativeSubtotal) return null;
  const wooNet=source.subtotal-source.discount;
  const representation=nativeSubtotal===source.subtotal && nativeDiscount===source.discount ? 'native_exact'
    : source.discount>0 && nativeSubtotal===wooNet && nativeDiscount===0 ? 'net_price_flattened' : 'money_mismatch';
  return {
    currency, representation,
    woo_original_subtotal:source.subtotal, woo_discount:source.discount, woo_net_total:wooNet,
    shopify_original_subtotal:nativeSubtotal, shopify_discount_allocation:nativeDiscount, shopify_net_total:nativeSubtotal-nativeDiscount,
  };
}

function sourceLines(order) {
  const ids = new Set();
  if (!Array.isArray(order.line_items) || order.line_items.length > MAX_LINES) throw Error();
  return order.line_items.map(line => {
    const {id,quantity} = line;
    const product = sourceId(line.product_id), variation = sourceId(line.variation_id);
    if (!positiveId(id) || ids.has(id) || !positiveId(quantity) || product === null || variation === null) throw Error();
    ids.add(id);
    const title = boundedText(line.name), sku = boundedText(line.sku);
    const subtotal = cents(line.subtotal), total = cents(line.total), tax = cents(line.total_tax);
    if (total > subtotal || (!title && !sku)) throw Error();
    return {id,product,variation,quantity,title,sku,subtotal,discount:subtotal-total,tax};
  });
}
const sourceKey = line => JSON.stringify([line.product,line.variation,line.quantity,...nameOrSku(line),line.subtotal]);
const archivedKey = (key,item) => JSON.stringify([item,key]);

function attributes(line) {
  const fields = ['WooCommerce product ID','WooCommerce variation ID','Original subtotal'];
  if (!Array.isArray(line.customAttributes)) return null;
  const [product,variation,subtotal] = fields.map(key=>line.customAttributes.filter(attribute=>attribute?.key===key));
  if (product.length!==1 || subtotal.length!==1 || variation.length>1) return null;
  const values = [product[0].value,variation[0]?.value,subtotal[0].value];
  // A simple product can have an omitted empty variation property.
  if (values[1]==null && typeof values[0]==='string' && /^[1-9]\d*$/.test(values[0])) values[1]='';
  return values.every(value=>typeof value==='string') ? values : null;
}

function nativeKey(line) {
  const values = attributes(line);
  if (!values || !positiveId(line.quantity)) return null;
  const [product,variation,subtotal] = values;
  const id = value => value==='' || value==='0' ? 0 : /^[1-9]\d*$/.test(value) && positiveId(Number(value)) ? Number(value) : null;
  const productId = id(product), variationId = id(variation), original = money(()=>cents(subtotal));
  if (productId===null || variationId===null || original===null) return null;
  return JSON.stringify([productId,variationId,line.quantity,...nameOrSku({sku:text(line.sku),title:text(line.title)}),original]);
}

function group(rows,key) {
  const groups = new Map();
  for (const row of rows) {
    const value = key(row);
    if (value === null) continue;
    if (!groups.has(value)) groups.set(value,[]);
    groups.get(value).push(row);
  }
  return groups;
}

async function variantEvidence(source,line,plan,query,read,receipt,sourceIndex,needsReceipt) {
  const actualVariant = nativeVariant(line);
  const base = {actualVariant,nativeProduct:line.product?.id,variantStatus:'unverified'};
  if (needsReceipt && !receipt) return {...base,sourceLink:'review'};
  const archived = receipt?.archive.get(String(source.id));
  if (archived) {
    try {
      if (archivedOrderLineIdentity(line,line.customAttributes,'key',receipt.archive,true)!==String(source.id)) throw Error();
      return {...base,variantStatus:'not_applicable',sourceLink:'matched',expectedProduct:archived.productId,
        archiveLink:archived.productId?'parent_only':'retired_unlinked',shipping:archived.productId?'matched':''};
    } catch { return {...base,variantStatus:'conflict',sourceLink:'review',expectedProduct:archived.productId}; }
  }
  if (!source.product && !source.variation) return {...base,variantStatus:actualVariant?'conflict':line.variant===null?'not_applicable':'unverified'};
  const checks = {},recorded=receipt?.linked.get(sourceIndex);
  const input={title:source.title,sku:source.sku,quantity:source.quantity,sourceProductId:source.product,
    sourceVariationId:source.variation,originalSubtotal:String(source.subtotal/100)};
  try {
    let [mapped] = await historicalLines(plan,[input],query,checks).catch(()=>[]);
    if(!mapped&&checks.catalog_mapping_issue==='source_variant_unverified'&&recorded){
      const historical=await readArchivedLinkedVariant(recorded,input,plan.origin,read,query);
      if(historical){
        const id=String(recorded.sourceOrderItemId),proof=new Map([[id,historical.proof]]);
        if(archivedOrderLineIdentity(line,line.customAttributes,'key',proof,true)!==id)throw Error();
        mapped=historical.line;
        checks.catalog_source_link_match='matched';
      }
    }
    if(!mapped)return {...base,issue:checks.catalog_mapping_issue};
    if (!VARIANT_ID.test(mapped.variantId)) return base;
    if (recorded&&recorded.variant!==mapped.variantId) return {...base,sourceLink:'review'};
    if (checks.catalog_source_link_match!=='matched') {
      return {...base,candidateVariant:mapped.variantId,sourceLink:checks.catalog_source_link_match};
    }
    return {...base,expectedVariant:mapped.variantId,sourceLink:checks.catalog_source_link_match,
      variantStatus:line.variant===null?'missing':!actualVariant?'unverified':actualVariant===mapped.variantId?'matched':'conflict',
      shipping:amountVerdict(line.requiresShipping,mapped.requiresShipping)};
  } catch {
    return {...base,issue:checks.catalog_mapping_issue};
  }
}

function nativeOnly(nodes, reason) {
  return nodes.map(line=>({nativeId:line.id,actualVariant:nativeVariant(line),lineStatus:reason,variantStatus:'unverified'}));
}

export async function unavailableOrderLineEvidence(reference, query, reason) {
  try {
    const {nodes} = await nativeLines(query,reference,false);
    if (nodes.length) return nativeOnly(nodes,reason);
  } catch {
    return [{lineStatus:'destination_lines_unverified',variantStatus:'unverified'}];
  }
  return [{lineStatus:reason,variantStatus:'unverified'}];
}

export async function reviewImportedOrderLines({rows,references,origin,shop,read,stop,lineEvidence}) {
  const bySource = new Map(references.map(reference=>[reference.number,reference]));
  const mapping = await orderProductMappings(origin,rows,await lineEvidence.load(),read,stop);
  const plan = {origin,mapping};
  const result = [];
  for (const order of rows) {
    if (stop()) throw Error('Order audit stopped.');
    const reference = bySource.get(order.id);
    const base = {id:order.id,destinationId:reference.shopifyId,match:'review'};
    let native, sources;
    try { native = await nativeLines(lineEvidence.readLines,reference,true); }
    catch {
      result.push({id:order.id,match:'review',reason:'destination_lines_unverified',
        lines:[{lineStatus:'destination_lines_unverified',variantStatus:'unverified'}]});
      continue;
    }
    try { sources = sourceLines(order); }
    catch {
      result.push({...base,lines:nativeOnly(native.nodes,'source_lines_unverified')});
      continue;
    }
    const needsReceipt=Boolean(native.anchor.parentReceiptType||native.anchor.retiredReceiptType);
    const receipt=needsReceipt?await readArchivedOrderReceipts({raw:order,actual:native.anchor,tag:reference.tag,
      origin,mapping,read,query:lineEvidence.readLines},sources.map(line=>({sourceProductId:line.product,sourceVariationId:line.variation,
      originalSubtotal:String(line.subtotal/100)}))).catch(()=>null):null;
    const expectedKey=line=>{
      const archived=receipt?.archive.get(String(line.id));
      const key=sourceKey(archived?{...line,product:archived.wooProductId,variation:archived.wooVariantId,sku:archived.wooSku}:line);
      return archived?archivedKey(key,String(line.id)):key;
    };
    const observedKey=line=>{
      const key=nativeKey(line);
      if(!key||!receipt)return key;
      try{
        const item=archivedOrderItemId(line.customAttributes,'key');
        return receipt.archive.has(item)?archivedKey(key,item):key;
      }catch{return null;}
    };
    const orderIndexes = new Map(sources.map((line,index)=>[line.id,index]));
    const sourceGroups = group(sources,expectedKey), nativeGroups = group(native.nodes,observedKey);
    const matched = new Set(), lines = [];
    const currency = order.currency===shop.currencyCode ? order.currency : '';
    const refunded = order.status==='refunded' || order.refunds?.length>0;
    for (const line of native.nodes) {
      const key = observedKey(line), candidates = sourceGroups.get(key) ?? [];
      if (candidates.length!==1 || nativeGroups.get(key).length!==1) {
        lines.push(...nativeOnly([line],candidates.length?'ambiguous_line':'source_line_unverified'));
        continue;
      }
      const [source] = candidates;
      matched.add(source.id);
      const archival=receipt?.archive.get(String(source.id));
      const subtotal=money(()=>nativeMoney(line.originalTotalSet,currency));
      const discount=money(()=>sum(line.discountAllocations,'allocatedAmountSet',currency));
      lines.push({
        nativeId:line.id,sourceId:source.id,product:archival?.wooProductId??source.product,
        variation:archival?.wooVariantId??source.variation,lineStatus:'matched',
        ...await variantEvidence(source,line,plan,lineEvidence.read,read,receipt,orderIndexes.get(source.id),needsReceipt),
        currentQuantity:refunded ? '' : amountVerdict(line.currentQuantity,native.cancelled?0:source.quantity),
        subtotal:amountVerdict(subtotal,source.subtotal),
        discount:amountVerdict(discount,source.discount),
        tax:amountVerdict(money(()=>sum(line.taxLines,'priceSet',currency)),source.tax),
        moneyEvidence:lineMoneyEvidence(source,subtotal,discount,currency),
      });
    }
    for (const source of sources) if (!matched.has(source.id)) {
      lines.push({sourceId:source.id,product:source.product,variation:source.variation,
        lineStatus:nativeGroups.has(expectedKey(source))?'ambiguous_line':'destination_line_unverified',variantStatus:'unverified'});
    }
    result.push({...base,lines});
  }
  return result;
}
