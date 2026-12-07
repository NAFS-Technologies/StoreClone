import {cents,normalizedPhone} from './history-normalize.js';

export const orderMoneyMatches=(value,amount,currency)=>value?.shopMoney?.currencyCode===currency&&cents(value.shopMoney.amount)===amount;

const DETAILS='query OrderLineAudit($id:ID!,$after:String,$first:Boolean!){order(id:$id){id updatedAt discountCodes lineItems(first:40,after:$after){nodes{quantity currentQuantity title sku requiresShipping variant{id} customAttributes{key value} originalTotalSet{shopMoney{amount currencyCode}} discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}} taxLines{priceSet{shopMoney{amount currencyCode}}}} pageInfo{hasNextPage endCursor}} shippingLines(first:40) @include(if:$first){nodes{title isRemoved originalPriceSet{shopMoney{amount currencyCode}} discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}} taxLines{priceSet{shopMoney{amount currencyCode}}}} pageInfo{hasNextPage}}}}';
const ARCHIVED_DETAILS=`query OrderLineAudit($id:ID!,$after:String,$first:Boolean!){order(id:$id){id updatedAt discountCodes
 lineItems(first:40,after:$after){nodes{quantity currentQuantity title sku requiresShipping variant{id}
 product{id metafield(namespace:"$app",key:"storeclone_source_identity"){value}}
 customAttributes{key value} originalTotalSet{shopMoney{amount currencyCode}}
 discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}} taxLines{priceSet{shopMoney{amount currencyCode}}}}
 pageInfo{hasNextPage endCursor}}
 shippingLines(first:40) @include(if:$first){nodes{title isRemoved originalPriceSet{shopMoney{amount currencyCode}}
 discountAllocations{allocatedAmountSet{shopMoney{amount currencyCode}}} taxLines{priceSet{shopMoney{amount currencyCode}}}}
 pageInfo{hasNextPage}}}}`;

const rowsKey=rows=>rows.map(row=>JSON.stringify(row)).sort().join('\n');
const identity=(line,variant)=>[variant||'',variant?'':line.title,line.sku||'',line.quantity,variant?line.requiresShipping:null];
const sourceFields=['WooCommerce product ID','WooCommerce variation ID','Original subtotal'];
export const historicalLineProperties=({sourceProductId,sourceVariationId,originalSubtotal})=>[
 {name:sourceFields[0],value:String(sourceProductId||'')},
 {name:sourceFields[1],value:String(sourceVariationId||'')},
 {name:sourceFields[2],value:originalSubtotal}
];
const sourceLine=(fields,name)=>Array.isArray(fields)?sourceFields.map((key,index)=>{
 const matches=fields.filter(field=>field[name]===key);
 const value=matches[0]?.value||'';
 return matches.length>1?null:index===1&&value==='0'?'':value;
}):null;

export function orderMetadataChecks(input,actual){
 const status=(matches,present=true)=>input&&actual?(present?(matches?'matched':'review'):'missing'):'';
 const buyerEmail=actual?.email?.trim(),buyerPhone=actual?.phone?.trim();
 const normalizedBuyer=normalizedPhone(buyerPhone);
 // A Bangladesh mobile's domestic trunk zero is redundant after the international prefix.
 const checkoutPhone=input?.billingAddress?.countryCode==='BD'
  ?input.phone?.replace(/^\+8800(1[3-9]\d{8})$/,'+880$1'):input?.phone;
 const attributes=input?.customAttributes.every(({key,value})=>{
  const matches=actual?.customAttributes?.filter(attribute=>attribute.key===key);
  return matches?.length===0&&!value||matches?.length===1&&(matches[0].value??'')===value;
 });
 const shipments=JSON.parse(input?.metafields?.find(field=>field.namespace==='storeclone_history'&&field.key==='shipments')?.value??'[]');
 const stored=actual?.shipmentHistory?.jsonValue??[];
 const trackingKey=rows=>rowsKey(rows.map(shipment=>[shipment?.provider,shipment?.number,shipment?.date]));
 return {
  buyer_email_match:input?.email?status(buyerEmail?.toLowerCase()===input.email,!!buyerEmail):'',
  buyer_phone_match:input?.phone?status(normalizedBuyer===input.phone||normalizedBuyer===checkoutPhone,!!buyerPhone):'',
  order_note_match:input?.note?status(actual?.note===input.note):'',
  source_attributes_match:status(attributes),
  shipment_tracking_match:status(Array.isArray(stored)&&trackingKey(shipments)===trackingKey(stored))
 };
}

export function orderTransactionsMatch(input,actual,allowOffline=false){
 const expected=input.transactions||[],{transactions,transactionsCount}=actual;
 if(!Array.isArray(transactions)||transactions.length!==expected.length||
    transactionsCount?.precision!=='EXACT'||transactionsCount.count!==transactions.length)return false;
 const method='WooCommerce payment method';
 const sourceMethod=input.customAttributes?.find(a=>a.key===method);
 const storedMethods=actual.customAttributes?.filter(a=>a.key===method);
 // The development-only offline repair uses Shopify's manual gateway.
 const offline=allowOffline&&sourceMethod&&storedMethods?.length===1&&storedMethods[0].value===sourceMethod.value;
 const key=(t,gateway)=>[t.kind,t.status,gateway,...datedMoney(t.processedAt,t.amountSet)];
 try{
  const normalized=transactions.map(t=>{
   if(!offline||t.gateway!=='manual'||t.manualPaymentGateway!==true)return key(t,t.gateway);
   return key(t,expected.find(e=>e.kind===t.kind)?.gateway);
  });
  return rowsKey(normalized)===rowsKey(expected.map(t=>key(t,t.gateway)));
 }catch{return false}
}

function datedMoney(date,amount){
 const time=Date.parse(date),money=amount?.shopMoney;
 if(!Number.isFinite(time)||!money)throw Error();
 return [time,money.currencyCode,cents(money.amount)];
}

export function orderRefundsMatch(input,actual){
 const expected=(input.transactions||[]).filter(t=>t.kind==='REFUND'),seen=new Set();
 const {refunds,transactions}=actual;
 if(refunds?.length!==expected.length)return false;
 try{
  const records=refunds.map(r=>{
   const {nodes,pageInfo}=r.transactions,id=nodes[0]?.id;
   const refund=transactions.find(t=>t.id===id&&t.kind==='REFUND'&&t.status==='SUCCESS');
   if(!id||seen.has(id)||nodes.length!==1||pageInfo.hasNextPage!==false||!refund||
      !transactions.some(t=>t.kind==='SALE'&&t.id&&t.id===refund.parentTransaction?.id)||
      !orderMoneyMatches(refund.amountSet,cents(r.totalRefundedSet.shopMoney.amount),r.totalRefundedSet.shopMoney.currencyCode))throw Error();
   seen.add(id);
   return datedMoney(r.processedAt,r.totalRefundedSet);
  });
  return rowsKey(records)===rowsKey(expected.map(t=>datedMoney(t.processedAt,t.amountSet)));
 }catch{return false}
}

export async function orderAmountsMatch(actual,input,lines,query,couponCodes=[],checks,lineNetTotals,archiveIdentity){
 if(lineNetTotals&&(!Array.isArray(lineNetTotals)||lineNetTotals.length!==lines.length))return false;
 const archived=(typeof STORECLONE_ORDER_AUDIT==='undefined'||STORECLONE_ORDER_AUDIT)&&archiveIdentity;
 const amount=bag=>{
  if(bag?.shopMoney?.currencyCode!==input.currency)throw Error();
  return cents(bag.shopMoney.amount);
 };
 const sum=(rows,key)=>rows.reduce((n,row)=>n+amount(row[key]),0);
 const lineKey=line=>JSON.stringify([line.sku||'',line.sku?'':line.title,line.quantity]);
 const compareLine=(line,variant,source,amounts,native)=>({
  identity:archived?[...identity(line,variant),archived(line,native)]:identity(line,variant),key:lineKey(line),source,amounts
 });
 const expectedLines=lines.map((line,index)=>{
  const subtotal=cents(line.properties.find(p=>p.name==='Original subtotal')?.value);
  const net=lineNetTotals?lineNetTotals[index]:amount(line.priceSet)*line.quantity;
  if(!Number.isSafeInteger(net)||net<0||net>subtotal)throw Error();
  return compareLine(line,line.variantId,sourceLine(line.properties,'name'),[
   subtotal,subtotal-net,sum(line.taxLines,'priceSet')
  ]);
 });
 const expectedShipping=input.shippingLines.map(line=>[line.title,amount(line.priceSet),0,sum(line.taxLines,'priceSet')]);
 const actualLines=[],seen=new Set();
 let after=null,codesMatch,shippingMatches,quantitiesMatch=true;
 do{
  const {order}=await query(archived?ARCHIVED_DETAILS:DETAILS,{id:actual.id,after,first:!after});
  if(order?.id!==actual.id||!actual.updatedAt||order.updatedAt!==actual.updatedAt)return false;
  if(!after){
   const shipping=order.shippingLines;
   codesMatch=rowsKey(order.discountCodes)===rowsKey(couponCodes);
   shippingMatches=shipping?.pageInfo.hasNextPage===false&&!shipping.nodes.some(line=>line.isRemoved)&&rowsKey(shipping.nodes.map(line=>[line.title,amount(line.originalPriceSet),sum(line.discountAllocations,'allocatedAmountSet'),sum(line.taxLines,'priceSet')]))===rowsKey(expectedShipping);
   if(!checks&&(!codesMatch||!shippingMatches))return false;
  }
  const {nodes,pageInfo}=order.lineItems;
  if(nodes.some(line=>line.currentQuantity!==(actual.cancelledAt?0:line.quantity)))quantitiesMatch=false;
  if(!checks&&!quantitiesMatch)return false;
  actualLines.push(...nodes.map(line=>compareLine(line,line.variant?.id,sourceLine(line.customAttributes,'key'),[
   amount(line.originalTotalSet),sum(line.discountAllocations,'allocatedAmountSet'),sum(line.taxLines,'priceSet')
  ],true)));
  after=pageInfo.hasNextPage?pageInfo.endCursor:null;
  if(actualLines.length>Math.max(expectedLines.length,checks?250:0)||pageInfo.hasNextPage&&(!nodes.length||!after||seen.has(after)))return false;
  if(after)seen.add(after);
 }while(after);
 const equal=project=>rowsKey(actualLines.map(project))===rowsKey(expectedLines.map(project));
 if(checks){
  const status=matches=>matches?'matched':'review';
  const keys=expectedLines.map(line=>line.key);
  const repeated=key=>keys.indexOf(key)!==keys.lastIndexOf(key);
  // A repeated SKU and quantity cannot identify which line owns each amount or source ID.
  checks.line_amounts_match=status(quantitiesMatch&&equal(line=>[line.key,repeated(line.key)&&line.source?.slice(0,2),line.amounts]));
  checks.line_source_identity_match=status(equal(line=>[line.key,repeated(line.key)&&line.identity[0],line.source]));
  checks.shipping_lines_match=status(shippingMatches);
  checks.discount_codes_match=status(codesMatch);
 }
 return quantitiesMatch&&shippingMatches&&codesMatch&&equal(line=>[line.identity,line.source,line.amounts]);
}
