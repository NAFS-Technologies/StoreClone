import {cents,ORDER_TOTAL_DISCREPANCIES,orderDiscountCodeFormat,proportionalOrderDiscount,wholeOrderUnitPrice} from '../../app-home/src/history-normalize.js';
import {boundedText,fingerprint,positiveId,sameJson,utf8} from '../../app-home/src/values.js';
import {connection,wooRead} from '../../app-home/src/woo.js';
import {ORDER_STATUSES,readReferenceBatch} from './order-audit.js';

const MAX_IDS=10;
const HEADER_MONEY=['discount_total','discount_tax','shipping_total','shipping_tax','total_tax','total'];
const FIELDS=['id','date_modified_gmt','status','currency','prices_include_tax',...HEADER_MONEY,
 'line_items','shipping_lines','coupon_lines','fee_lines','refunds'].join(',');
const COLUMNS=['source_order_id','source_modified_utc','currency','prices_include_tax','evidence_state','arithmetic_state','review_reason',
 'source_total_discrepancies','item_count','shipping_line_count','coupon_count','fee_count','refund_count','refund_evidence',
 'stored_discount','item_subtotal','item_total','recomputed_discount','discount_delta','stored_discount_tax','item_subtotal_tax',
 'coupon_discount','coupon_discount_tax','stored_shipping','shipping_line_total','shipping_delta','stored_shipping_tax',
 'item_tax','shipping_line_tax','stored_tax','recomputed_tax','tax_delta','stored_grand','recomputed_grand','grand_delta',
 'fee_total','fee_tax','refund_summary_total','fee_positive_count','fee_negative_count','fee_taxed_count','source_status',
 'discount_representation','discount_positive_amount','discount_single_coupon','discount_coupon_code_format',
 'discount_coupon_amount_match','discount_whole_minor_unit_gross','discount_proportional_line_allocation',
 'discount_ordered_lines_minor'];

const revisionPattern=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z?$/;
const missing=()=>Error('The source financial projection is incomplete.');
const checkStop=stop=>{if(stop())throw Error('The order money evidence check was stopped.');};
const signed=value=>typeof value==='string'&&value.startsWith('-')?-cents(value.slice(1)):cents(value);
const amount=value=>value===undefined?'':(value/100).toFixed(2);
const sum=(rows,column)=>rows.reduce((total,row)=>total+row[column],0);

function utcRevision(value){
 const parts=typeof value==='string'&&revisionPattern.exec(value);
 if(!parts)return null;
 const iso=parts[1]+'.'+(parts[2]??'').padEnd(3,'0')+'Z';
 const time=Date.parse(iso);
 return Number.isFinite(time)&&new Date(time).toISOString()===iso?time:null;
}

function subgroup(rows,project){
 if(!Array.isArray(rows)||rows.length>250)throw missing();
 const ids=new Set();
 return rows.map(row=>{
  const id=row?.id;
  if(!positiveId(id)||ids.has(id))throw missing();
  ids.add(id);
  return {id,...project(row)};
 }).sort((a,b)=>a.id-b.id);
}

async function projection(row){
 const revision=utcRevision(row.date_modified_gmt);
 if(revision===null)return {reason:'invalid_revision'};
 let refunds;
 try{
  refunds=subgroup(row.refunds,({total})=>{
   // Woo prefixes the formatted refund magnitude even for a zero-amount record.
   if(typeof total!=='string'||!total.startsWith('-'))throw missing();
   return {total:-cents(total.slice(1))};
  });
 }catch{return {reason:'unverified_refund_summary'};}
 try{
  if(typeof row.currency!=='string'||! /^[A-Z]{3}$/.test(row.currency)||typeof row.prices_include_tax!=='boolean')throw missing();
  const items=subgroup(row.line_items,line=>{
   if(!positiveId(line.quantity))throw missing();
   return {quantity:line.quantity,subtotal:cents(line.subtotal),total:cents(line.total),
    subtotalTax:cents(line.subtotal_tax),tax:cents(line.total_tax)};
  });
  if(!items.length)throw missing();
  const coupons=subgroup(row.coupon_lines,line=>({discount:cents(line.discount),tax:cents(line.discount_tax)}));
  const code=boundedText(row.coupon_lines[0]?.code);
  // Compare the normalized single code across reads without retaining it in the report.
  const couponIdentity=coupons.length===1
   ? {fingerprint:await fingerprint(code),format:orderDiscountCodeFormat(code)}
   : null;
  return {
   revision,status:ORDER_STATUSES.has(row.status)?row.status:'unknown',
   currency:row.currency,includesTax:row.prices_include_tax,
   stored:Object.fromEntries(HEADER_MONEY.map(key=>[key,cents(row[key])])),
   items,itemOrder:row.line_items.map(line=>line.id),
   shipping:subgroup(row.shipping_lines,line=>({total:cents(line.total),tax:cents(line.total_tax)})),
   coupons,couponIdentity,
   fees:subgroup(row.fee_lines,line=>({total:signed(line.total),tax:signed(line.total_tax)})),refunds,
  };
 }catch{return {reason:'missing_or_invalid_financial_fields'};}
}

function discountEvidence({stored,items,coupons,couponIdentity},lineNet){
 const discount=stored.discount_total;
 if(!discount&&!coupons.length)return {discount_representation:'not_applicable'};
 const gross=lineNet+discount;
 const status=matches=>matches?'passed':'failed';
 const checks={
  discount_positive_amount:status(discount>0),
  discount_single_coupon:status(coupons.length===1),
  discount_coupon_code_format:couponIdentity?status(couponIdentity.format):'',
  discount_coupon_amount_match:couponIdentity?status(coupons[0].discount===discount):'',
  discount_whole_minor_unit_gross:status(items.every(line=>wholeOrderUnitPrice(line.subtotal,line.quantity))),
  discount_proportional_line_allocation:status(items.every(line=>proportionalOrderDiscount(line.subtotal,line.total,gross,discount))),
 };
 return {discount_representation:Object.values(checks).every(value=>value==='passed')?'passed':'review',...checks};
}

function orderedLineDiscounts(items,order){
 const byId=new Map(items.map(line=>[line.id,line]));
 // Each tuple holds one-based position, quantity, gross minor units and discount minor units.
 return order.map((id,index)=>{
  const {quantity,subtotal,total}=byId.get(id);
  return [index+1,quantity,subtotal,subtotal-total].join(':');
 }).join('|');
}

function summarize(id,before,after){
 if(before.reason||after.reason)return {source_order_id:id,evidence_state:'unverified',review_reason:before.reason||after.reason};
 const {itemOrder:beforeOrder,...beforeTotals}=before,{itemOrder:afterOrder,...afterTotals}=after;
 if(!sameJson(beforeTotals,afterTotals))return {source_order_id:id,evidence_state:'changed',review_reason:'source_changed'};
 const {revision,status,currency,includesTax,stored,items,shipping,coupons,fees,refunds}=after;
 const subtotal=sum(items,'subtotal'),net=sum(items,'total'),itemTax=sum(items,'tax');
 const shippingNet=sum(shipping,'total'),shippingTax=sum(shipping,'tax');
 const hasFees=fees.length>0,feeTotal=sum(fees,'total'),feeTax=sum(fees,'tax');
 const result={source_order_id:id,source_modified_utc:new Date(revision).toISOString(),currency,
  prices_include_tax:includesTax,evidence_state:'verified',arithmetic_state:'review',
  item_count:items.length,shipping_line_count:shipping.length,coupon_count:coupons.length,
  fee_count:fees.length,refund_count:refunds.length,refund_evidence:refunds.length?'source_summary_only':'none_reported',
  stored_discount:amount(stored.discount_total),item_subtotal:amount(subtotal),item_total:amount(net),
  stored_discount_tax:amount(stored.discount_tax),item_subtotal_tax:amount(sum(items,'subtotalTax')),
  coupon_discount:amount(sum(coupons,'discount')),coupon_discount_tax:amount(sum(coupons,'tax')),
  stored_shipping:amount(stored.shipping_total),shipping_line_total:amount(shippingNet),stored_shipping_tax:amount(stored.shipping_tax),
  item_tax:amount(itemTax),shipping_line_tax:amount(shippingTax),stored_tax:amount(stored.total_tax),stored_grand:amount(stored.total),
  fee_total:amount(feeTotal),fee_tax:amount(feeTax),refund_summary_total:amount(sum(refunds,'total')),
  fee_positive_count:fees.filter(fee=>fee.total>0).length,fee_negative_count:fees.filter(fee=>fee.total<0).length,
  fee_taxed_count:fees.filter(fee=>fee.tax!==0).length,source_status:status,
 };
 if(!hasFees&&items.some(line=>line.subtotal<line.total))return {...result,review_reason:'unsupported_line_amounts'};
 if(!hasFees&&[...items,...shipping].some(line=>line.tax>0&&!line.total))return {...result,review_reason:'unsupported_tax_basis'};
 // Woo component totals exclude tax even when Woo prices were entered inclusive of tax.
 const discount=subtotal-net;
 const tax=itemTax+shippingTax+feeTax;
 const grand=net+shippingNet+feeTotal+tax;
 const deltas={shipping:stored.shipping_total-shippingNet,discount:stored.discount_total-discount,
  tax:stored.total_tax-tax,grand:stored.total-grand};
 const discrepancies=Object.keys(deltas).filter(key=>deltas[key]!==0).map(key=>ORDER_TOTAL_DISCREPANCIES[key]);
 const reconciled=!discrepancies.length&&!hasFees;
 const orderedLines=reconciled&&discount>0&&coupons.length===1&&coupons[0].discount===discount&&sameJson(beforeOrder,afterOrder)
  ? orderedLineDiscounts(items,afterOrder):'';
 return {...result,arithmetic_state:discrepancies.length?'different':hasFees?'review':'matched',
  review_reason:hasFees?'unsupported_order_fees':'',source_total_discrepancies:discrepancies.join('|'),
  recomputed_discount:amount(discount),discount_delta:amount(deltas.discount),shipping_delta:amount(deltas.shipping),
  recomputed_tax:amount(tax),tax_delta:amount(deltas.tax),recomputed_grand:amount(grand),grand_delta:amount(deltas.grand),
  ...(reconciled&&discountEvidence(after,net)),discount_ordered_lines_minor:orderedLines};
}

export async function prepareExactOrderMoneyEvidenceCsv(conn,{
 sourceIds,fetcher=fetch,stop=()=>false,progress=()=>{},
}={}){
 if(!Array.isArray(sourceIds)||!sourceIds.length||sourceIds.length>MAX_IDS||
   ![...sourceIds].every(positiveId)||new Set(sourceIds).size!==sourceIds.length)
  throw Error('Enter 1 to 10 distinct numeric WooCommerce order IDs.');
 checkStop(stop);
 const ids=[...sourceIds].sort((a,b)=>a-b),source=connection(conn?.url,conn?.key,conn?.secret);
 const read=wooRead(source,(url,options)=>stop()?{ok:false,status:400}:fetcher(url,{...options,cache:'no-store'}));
 async function readExact(phase){
  checkStop(stop);
  let rows;
  try{rows=await readReferenceBatch(read,ids,FIELDS);}
  catch{checkStop(stop);throw Error('WooCommerce did not return a verified financial order response.');}
  checkStop(stop);
  if(rows.length!==ids.length||rows.some((row,index)=>row.id!==ids[index]))
   throw Error('WooCommerce did not return every requested order ID exactly once.');
  progress({phase,done:ids.length,total:ids.length});
  checkStop(stop);
  const projected=await Promise.all(rows.map(projection));
  checkStop(stop);
  return projected;
 }
 const before=await readExact('source'),after=await readExact('verify');
 const rows=ids.map((id,index)=>summarize(id,before[index],after[index]));
 const counts={verified:0,changed:0,unverified:0,matched:0,different:0,review:0};
 for(const row of rows){
  counts[row.evidence_state]++;
  if(row.arithmetic_state)counts[row.arithmetic_state]++;
 }
 // All cells are numbers or fixed-format, allowlisted values. Keep signed
 // decimals machine-readable and never pass source text to the CSV formatter.
 const csv=[COLUMNS.join(','),...rows.map(row=>COLUMNS.map(key=>row[key]??'').join(','))].join('\r\n')+'\r\n';
 return {count:rows.length,counts,files:[{name:'storeclone-exact-order-money-evidence.csv',csv,rows:rows.length,bytes:utf8(csv).length}]};
}
