import {translate} from './i18n.js';
import {sameJson} from './values.js';
import {cents} from './history-normalize.js';
import {fingerprint} from './run-ledger.js';
import {orderMoneyMatches,orderTransactionsMatch} from './order-amounts.js';
// Merchant releases omit experimental repairs. Development still exercises the shop guard below.
export const developmentRepairs=typeof STORECLONE_PRODUCTION==='undefined';
const fail=()=>Error(translate('z9a'));
const itemKey=(product,variation,sku,quantity,price)=>JSON.stringify([String(product||''),String(variation||''),sku||'',quantity,cents(price)]);
// Match original line-item provenance, quantities and net unit prices. Never
// infer identity from an equal grand total or an editable order tag alone.
export function linesMatch(p,items){
 try{
  if(p.lineNetTotals||items.pageInfo.hasNextPage||items.nodes.length!==p.lineItems.length)return false;
  const expected=p.lineItems.map(l=>itemKey(l.sourceProductId,l.sourceVariationId,l.sku,l.quantity,l.priceSet.shopMoney.amount)).sort();
  const actual=items.nodes.map(l=>{
   const a=new Map(l.customAttributes.map(v=>[v.key,v.value]));
   if(!a.has('WooCommerce product ID')||!a.has('WooCommerce variation ID')||l.currentQuantity!==l.quantity||l.originalUnitPriceSet.shopMoney.currencyCode!==p.input.currency)throw fail();
   return itemKey(a.get('WooCommerce product ID'),a.get('WooCommerce variation ID'),l.sku,l.quantity,l.originalUnitPriceSet.shopMoney.amount);
  }).sort();
  return sameJson(expected,actual);
 }catch{return false}
}
// Development-store-only write path. No third-party fulfillment service,
// payment gateway, restocking or customer notifications are used.
export async function lifecycleAction(p,existing,query,matches,cancel,{manual=false,terminal=true}={}){
 const {shop,currentAppInstallation}=await query('query LifecyclePermissions{shop{plan{partnerDevelopment}} currentAppInstallation{accessScopes{handle}}}');
 if(shop?.plan?.partnerDevelopment!==true)return null;
 const id=existing.id,currency=p.input.currency,read=async()=>{const {order}=await query('query LifecycleOrder($id:ID!){order(id:$id){id sourceIdentifier cancelledAt processedAt currencyCode presentmentCurrencyCode displayFinancialStatus displayFulfillmentStatus totalPriceSet{shopMoney{amount currencyCode}} currentTotalPriceSet{shopMoney{amount currencyCode}} currentTotalTaxSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} totalOutstandingSet{shopMoney{amount currencyCode}} totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}} netPaymentSet{shopMoney{amount currencyCode}} customAttributes{key value} transactionsCount{count precision} transactions{id kind status gateway manualPaymentGateway processedAt amountSet{shopMoney{amount currencyCode}}} lineItems(first:250){nodes{id sku quantity currentQuantity originalUnitPriceSet{shopMoney{amount currencyCode}} customAttributes{key value}} pageInfo{hasNextPage}}}}',{id});return order};
 const verified=o=>o?.id===id&&o.sourceIdentifier===p.input.sourceIdentifier&&!o.cancelledAt&&orderMoneyMatches(o.currentTotalPriceSet,p.expectedTotal,currency)&&linesMatch(p,o.lineItems);
 const before=await read();
 if(!verified(before))return null;
 const saleInput=p.input.transactions?.[0],unpaid={...p,financialStatus:'PENDING',expectedReceived:0};
 const ready=o=>verified(o)&&!o.transactions.length&&orderMoneyMatches(o.totalOutstandingSet,p.expectedTotal,currency)&&matches(unpaid,o);
 if(manual&&!p.cancellation&&!p.expectedRefund&&p.expectedTotal>0&&p.expectedReceived===p.expectedTotal&&saleInput?.kind==='SALE'&&ready(before)){
  return async()=>{
   if(!ready(await read()))throw fail();
   // The source method is already in the order attributes. Shopify uses its default offline method.
   const {orderCreateManualPayment:r}=await query('mutation RecordImportedPayment($id:ID!,$date:DateTime){orderCreateManualPayment(id:$id,processedAt:$date){order{id} userErrors{field code}}}',{id,date:saleInput.processedAt});
   const after=await read(),t=after?.transactions?.[0];
   if(r?.order?.id!==id||r.userErrors?.length||!verified(after)||!matches(p,after)||after.transactions.length!==1||t.kind!=='SALE'||t.status!=='SUCCESS'||t.manualPaymentGateway!==true||!orderMoneyMatches(t.amountSet,p.expectedTotal,currency)||Date.parse(t.processedAt)!==Date.parse(saleInput.processedAt))throw fail();return {id};
  };
 }
 if(!terminal)return null;
 if(p.cancellation&&before.displayFulfillmentStatus==='UNFULFILLED'&&!before.transactions.length&&matches({...p,cancellation:false},before)){
  return async()=>{const fresh=await read();if(!verified(fresh)||fresh.transactions.length||fresh.displayFulfillmentStatus!=='UNFULFILLED'||!matches({...p,cancellation:false},fresh))throw fail();await cancel(query,id);return {id}};
 }
 if(!p.cancellation&&!p.expectedRefund&&p.input.fulfillmentStatus==='FULFILLED'&&before.displayFulfillmentStatus==='UNFULFILLED'&&matches({...p,input:{...p.input,fulfillmentStatus:undefined}},before)){
  if(!currentAppInstallation.accessScopes.some(s=>s.handle==='write_merchant_managed_fulfillment_orders'))return null;
  const get=async()=>{const {order}=await query('query LifecycleFulfillment($id:ID!){order(id:$id){fulfillmentOrders(first:2){nodes{id status requestStatus assignedLocation{location{id isFulfillmentService}} supportedActions{action} lineItems(first:250){nodes{id totalQuantity remainingQuantity lineItem{id}} pageInfo{hasNextPage}}} pageInfo{hasNextPage}}}}',{id});return order?.fulfillmentOrders};
  // Single merchant-managed location and complete, not partially fulfilled,
  // line set. Explicit quantities avoid accidentally shipping unrelated items.
  const input=(order,fo)=>{
   const v=fo?.nodes?.[0],lines=v?.lineItems;
   if(fo?.pageInfo.hasNextPage||fo?.nodes.length!==1||v.status!=='OPEN'||v.requestStatus!=='UNSUBMITTED'||v.assignedLocation?.location?.isFulfillmentService!==false||!v.supportedActions.some(a=>a.action==='CREATE_FULFILLMENT')||lines.pageInfo.hasNextPage||lines.nodes.length!==order.lineItems.nodes.length||new Set(lines.nodes.map(l=>l.lineItem.id)).size!==lines.nodes.length||lines.nodes.some(l=>l.remainingQuantity<=0||l.remainingQuantity!==l.totalQuantity||order.lineItems.nodes.find(i=>i.id===l.lineItem.id)?.quantity!==l.remainingQuantity))return null;
   return {notifyCustomer:false,lineItemsByFulfillmentOrder:[{fulfillmentOrderId:v.id,fulfillmentOrderLineItems:lines.nodes.map(l=>({id:l.id,quantity:l.remainingQuantity}))}]};
  };
  const planned=input(before,await get());if(!planned)return null;
  return async()=>{const fresh=await read();if(!verified(fresh)||!matches({...p,input:{...p.input,fulfillmentStatus:undefined}},fresh)||!sameJson(input(fresh,await get()),planned))throw fail();
   const {fulfillmentCreate:r}=await query('mutation ImportHistoricalFulfillment($input:FulfillmentInput!){fulfillmentCreate(fulfillment:$input){fulfillment{id} userErrors{field}}}',{input:planned});
   if(!r?.fulfillment?.id||r.userErrors?.length||!matches(p,await read()))throw fail();return {id};
  };
 }
 // Single missing offline refund, with a verified manual parent SALE and
 // no existing refunds. No line-item restocking or live gateway refunds.
 const refunds=(p.input.transactions||[]).filter(t=>t.kind==='REFUND'),sale=before.transactions[0];
 if(p.expectedRefund>0&&refunds.length===1&&before.transactions.length===1&&sale?.kind==='SALE'&&sale.status==='SUCCESS'&&sale.manualPaymentGateway===true&&sale.gateway==='manual'&&orderMoneyMatches(sale.amountSet,p.expectedReceived,currency)&&matches({...p,financialStatus:'PAID',expectedRefund:0,input:{...p.input,fulfillmentStatus:before.displayFulfillmentStatus}},before)){
  const r=refunds[0],key=await fingerprint([id,r.processedAt,r.amountSet]);
  return async()=>{const fresh=await read();
   if(!verified(fresh)||!sameJson(fresh.transactions,before.transactions)||!matches({...p,financialStatus:'PAID',expectedRefund:0,input:{...p.input,fulfillmentStatus:before.displayFulfillmentStatus}},fresh))throw fail();
   const {refundCreate:result}=await query('mutation ImportOfflineRefund($input:RefundInput!,$key:String!){refundCreate(input:$input) @idempotent(key:$key){refund{id processedAt} userErrors{field}}}',{key,input:{orderId:id,currency,notify:false,allowOverRefunding:false,processedAt:r.processedAt,note:'Imported offline WooCommerce refund',transactions:[{orderId:id,parentId:sale.id,gateway:'manual',kind:'REFUND',amount:r.amountSet.shopMoney.amount}]}});
   if(!result?.refund?.id||result.userErrors?.length||Date.parse(result.refund.processedAt)!==Date.parse(r.processedAt))throw fail();
   // Shopify can backdate the refund record while stamping its transaction with the current time.
   const after=await read();
   if(!matches(p,after)||!orderTransactionsMatch(p.input,after,true))throw fail();
   return {id};
  };
 }
 return null;
}
