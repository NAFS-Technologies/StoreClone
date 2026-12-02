import {readCustomerProfile} from '../../app-home/src/mapped-updates.js';
import {fingerprint} from '../../app-home/src/values.js';

const INVARIANT = `query StoreCloneContactRecoveryInvariant($id:ID!,$after:String,$first:Boolean!){
  order(id:$id){id updatedAt
    totalOutstandingSet{shopMoney{amount currencyCode}}
    taxLines{title rate priceSet{shopMoney{amount currencyCode}}}
    lineItems(first:40,after:$after){nodes{id sku quantity currentQuantity requiresShipping variant{id}
      originalUnitPriceSet{shopMoney{amount currencyCode}} discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}}
      taxLines{title rate priceSet{shopMoney{amount currencyCode}}} customAttributes{key value}}
      pageInfo{hasNextPage endCursor}}
    shippingLines(first:40) @include(if:$first){nodes{id title isRemoved originalPriceSet{shopMoney{amount currencyCode}}
      discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}} taxLines{title rate priceSet{shopMoney{amount currencyCode}}}}
      pageInfo{hasNextPage}}
    fulfillmentsCount @include(if:$first){count precision}
    fulfillments(first:25) @include(if:$first){id status totalQuantity}
    fulfillmentOrders(first:25) @include(if:$first){nodes{id status assignedLocation{location{id isFulfillmentService}}} pageInfo{hasNextPage}}
  }
}`;
const FULFILLMENT_LINES = `query StoreCloneContactRecoveryFulfillmentLines($id:ID!,$after:String){
  node(id:$id){... on FulfillmentOrder{id lineItems(first:75,after:$after){
    nodes{id totalQuantity remainingQuantity lineItem{id}} pageInfo{hasNextPage endCursor}}}}
}`;
const fail = () => Error('The Shopify order or customer could not be fully verified.');
const complete = connection => Array.isArray(connection?.nodes) && connection.pageInfo?.hasNextPage === false;

function collectPage(connection,rows,ids,cursors,limit) {
  const {nodes,pageInfo} = connection ?? {};
  if (!Array.isArray(nodes) || typeof pageInfo?.hasNextPage !== 'boolean' || rows.length+nodes.length>limit) throw fail();
  for (const row of nodes) {
    if (typeof row?.id !== 'string' || ids.has(row.id)) throw fail();
    ids.add(row.id);
    rows.push(row);
  }
  if (!pageInfo.hasNextPage) return null;
  const cursor = pageInfo.endCursor;
  if (!nodes.length || !cursor || cursors.has(cursor)) throw fail();
  cursors.add(cursor);
  return cursor;
}

async function fulfillmentCoverage(query,orders,items) {
  const quantities = new Map(items.filter(line => line.requiresShipping && line.currentQuantity>0).map(line => [line.id,line.currentQuantity]));
  const details = [];
  for (const order of orders) {
    if (order.status!=='CLOSED' || order.assignedLocation?.location?.isFulfillmentService!==false) return null;
    const lines=[],ids=new Set(),cursors=new Set();
    let after=null;
    do {
      const {node}=await query(FULFILLMENT_LINES,{id:order.id,after});
      if (node?.id!==order.id) throw fail();
      after=collectPage(node.lineItems,lines,ids,cursors,250);
    } while(after);
    for (const line of lines) {
      const id=line.lineItem?.id, remaining=quantities.get(id);
      if (line.remainingQuantity!==0 || !Number.isSafeInteger(line.totalQuantity) || line.totalQuantity<=0 || remaining==null || line.totalQuantity>remaining) return null;
      quantities.set(id,remaining-line.totalQuantity);
    }
    details.push({id:order.id,lines});
  }
  return [...quantities.values()].some(Boolean)?null:details;
}

export async function orderContactInvariants(query,expected,includeShipping) {
  const lines=[],ids=new Set(),cursors=new Set();
  let edges,after=null;
  do {
    const {order}=await query(INVARIANT,{id:expected.id,after,first:!after});
    if (order?.id!==expected.id || order.updatedAt!==expected.updatedAt) throw fail();
    if (!after) edges=order;
    after=collectPage(order.lineItems,lines,ids,cursors,250);
  } while(after);
  if (!lines.length || lines.some(line => typeof line.requiresShipping!=='boolean' || !Number.isSafeInteger(line.currentQuantity) || line.currentQuantity<0) ||
    !edges.totalOutstandingSet?.shopMoney || !Array.isArray(edges.taxLines) || !complete(edges.shippingLines) ||
    edges.fulfillmentsCount?.precision!=='EXACT' || !Array.isArray(edges.fulfillments) || edges.fulfillments.length!==edges.fulfillmentsCount.count ||
    !complete(edges.fulfillmentOrders)) throw fail();
  const profile=await readCustomerProfile(expected.customer.id,query);
  if (profile?.id!==expected.customer.id || !complete(profile.addressesV2) || !Object.hasOwn(profile,'defaultAddress')) throw fail();
  const orders=edges.fulfillmentOrders.nodes;
  if (new Set(orders.map(row=>row.id)).size!==orders.length || orders.some(row=>!row.id)) throw fail();
  const fulfillment=includeShipping?await fulfillmentCoverage(query,orders,lines):null;
  const {id,updatedAt,lineItems,...order}=edges;
  return {proof:await fingerprint([order,lines,profile,fulfillment]),shippingSafe:fulfillment!==null};
}
