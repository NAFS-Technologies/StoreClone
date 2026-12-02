import {addressKey,validBangladeshDistrict} from '../../app-home/src/customer-districts.js';
import {customerSourceTags,normalizeOrder,normalizedPhone} from '../../app-home/src/history-normalize.js';
import {orderMoneyMatches,orderTransactionsMatch} from '../../app-home/src/order-amounts.js';
import {orderSourceMatch} from '../../app-home/src/order-reconcile.js';
import {customerSourceTag} from '../../app-home/src/run-ledger.js';
import {text} from '../../app-home/src/values.js';

const ORDERS = `query StoreCloneOrderContactOrders($ids:[ID!]!) {
  nodes(ids:$ids){... on Order {
    id updatedAt sourceIdentifier tags customAttributes{key value}
    processedAt closed closedAt cancelledAt currencyCode presentmentCurrencyCode displayFinancialStatus displayFulfillmentStatus
    totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}}
    currentTotalPriceSet{shopMoney{amount currencyCode}} currentTotalTaxSet{shopMoney{amount currencyCode}}
    totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}}
    transactionsCount{count precision} transactions(first:10){id kind status gateway manualPaymentGateway processedAt amountSet{shopMoney{amount currencyCode}}}
    email phone customer{id tags defaultEmailAddress{emailAddress}}
    billingAddress{firstName lastName company address1 address2 city countryCodeV2 provinceCode province zip phone}
    shippingAddress{firstName lastName company address1 address2 city countryCodeV2 provinceCode province zip phone}
  }}
}`;
const BATCH = 25;
const ORDER_NUMBER = 'WooCommerce order number';
const EMAIL = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
export const CONTACT_FIELDS = ['buyer_phone','shipping_address','billing_address'];
const ADDRESS_FIELDS = ['firstName','lastName','company','address1','address2','city','countryCodeV2','provinceCode','province','zip','phone'];
const review = (row,reason,destinationId) => ({id:row.id,destinationId,match:'review',reason});

function contactStatus(source,destination,equal,missing,invalidSource=false) {
  if (!source) return invalidSource?'review':'source_absent';
  if (destination === null) return missing;
  if (destination !== undefined && equal(source,destination)) return 'matched';
  return 'review';
}

export const orderContactAddressEquals = (source,destination) => destination != null && ADDRESS_FIELDS.every(key => Object.hasOwn(destination,key)) &&
  addressKey(source) === addressKey(destination);
const hasStreet = value => Boolean(text(value?.address_1) || text(value?.address_2));
function addressStatus(raw,source,destination,missing) {
  if (text(raw?.phone) && !source?.phone) return 'review';
  return contactStatus(source,destination,orderContactAddressEquals,missing,hasStreet(raw));
}

function exactReference(order,reference) {
  if (order?.id !== reference.shopifyId || order.updatedAt !== reference.updatedAt || !orderSourceMatch(order,reference.tag)) return false;
  if (!Array.isArray(order.customAttributes)) return false;
  const numbers = order.customAttributes.filter(attribute => attribute?.key === ORDER_NUMBER);
  return numbers.length === 1 && /^\d{1,24}$/.test(text(numbers[0].value)) && Number(numbers[0].value) === reference.number;
}

async function exactCustomer(origin,source,order) {
  const {customer} = order;
  if (!/^gid:\/\/shopify\/Customer\/[1-9]\d*$/.test(customer?.id ?? '')) return false;
  if (source.mail && (EMAIL(order.email) !== source.mail || EMAIL(customer.defaultEmailAddress?.emailAddress) !== source.mail)) return false;
  if (!source.sourceCustomerId) return Boolean(source.mail);
  const tag = await customerSourceTag(origin,source.sourceCustomerId),tags = customerSourceTags(customer.tags);
  return tags.length === 1 && tags[0] === tag;
}

function exactFinancialState(source,order) {
  const {input,expectedTotal,expectedTax,expectedReceived} = source;
  const amounts = [
    ['totalPriceSet',expectedTotal],['currentTotalPriceSet',expectedTotal],['totalTaxSet',expectedTax],['currentTotalTaxSet',expectedTax],
    ['totalReceivedSet',expectedReceived],['totalRefundedSet',0],['netPaymentSet',expectedReceived],
  ];
  try {
    return order.cancelledAt === null && order.currencyCode === input.currency && order.presentmentCurrencyCode === input.presentmentCurrency &&
      Date.parse(order.processedAt) === Date.parse(input.processedAt) && order.displayFinancialStatus === source.financialStatus &&
      amounts.every(([key,amount]) => orderMoneyMatches(order[key],amount,input.currency)) && orderTransactionsMatch(input,order,true);
  } catch { return false; }
}

export async function compareOrderContact(row,reference,order,origin,shop) {
  if (!exactReference(order,reference)) return review(row,'destination_reference_mismatch');
  let source;
  try { source = normalizeOrder(row,reference.tag,shop.currencyCode); }
  catch { return review(row,'invalid_source',order.id); }
  const {input} = source;
  const reason = !await exactCustomer(origin,source,order) ? 'customer_link_unverified' :
    !exactFinancialState(source,order) ? 'financial_state_unverified' : '';
  const shippingClosed = input.fulfillmentStatus === 'FULFILLED' && input.closedAt && order.displayFulfillmentStatus === 'FULFILLED' &&
    order.closed === true && Date.parse(order.closedAt) === Date.parse(input.closedAt);
  const shipping = input.shippingAddress;
  const shippingDistrictValid = shipping?.countryCode !== 'BD' || !shipping.provinceCode || validBangladeshDistrict(shipping.provinceCode);
  const record = {
    id:row.id,destinationId:order.id,reason,
    buyer_phone:contactStatus(input.phone,order.phone,(expected,actual) => normalizedPhone(actual) === expected,reason?'review':'eligible',Boolean(row.billing?.phone)),
    shipping_address:addressStatus(row.shipping,shipping,order.shippingAddress,reason||!shippingDistrictValid?'review':shippingClosed?'eligible':'tax_review'),
    billing_address:addressStatus(row.billing,input.billingAddress,order.billingAddress,'native_write_unavailable'),
  };
  record.match = !reason && CONTACT_FIELDS.every(key => ['matched','source_absent'].includes(record[key])) ? 'matched' : 'review';
  return record;
}

export async function readOrderContactNodes(query,ids) {
  const {nodes} = await query(ORDERS,{ids});
  if (!Array.isArray(nodes) || nodes.length !== ids.length) throw Error('Shopify returned an incomplete order contact page.');
  return nodes;
}

export async function reviewOrderContacts({rows,references,origin,shop,query,stop,onEvidence}) {
  const byId = new Map(references.map(reference => [reference.number,reference]));
  const output = [];
  for (let start=0;start<rows.length;start+=BATCH) {
    if (stop()) throw Error('Order audit stopped.');
    const batch = rows.slice(start,start+BATCH),anchors = batch.map(row => byId.get(row.id));
    if (anchors.some(anchor => !anchor)) throw Error('The imported order references changed.');
    const nodes = await readOrderContactNodes(query,anchors.map(anchor => anchor.shopifyId));
    for (const [i,row] of batch.entries()) {
      const verdict = await compareOrderContact(row,anchors[i],nodes[i],origin,shop);
      if (onEvidence) await onEvidence(row,anchors[i],nodes[i],verdict);
      output.push(verdict);
    }
  }
  return output;
}
