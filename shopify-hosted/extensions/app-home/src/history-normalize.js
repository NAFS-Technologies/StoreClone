import {translate} from './i18n.js';
import {list as rows,boundedText as text,positiveId as integer,sameJson} from './values.js';
// Browser-safe migration normalization; adapted from src/woo-history.mjs.
export const customerSourceTags=tags=>rows(tags).filter(t=>/^scwoo-[a-f0-9]{48}$/i.test(t)).map(t=>t.toLowerCase());
export const customerSourceConflict=(tags,expected)=>!!expected&&customerSourceTags(tags).some(t=>t!==expected);
// Shopify's customer address writes discard WooCommerce's Bangladesh district.
export const unsupportedCustomerAddress=a=>a.countryCode==='BD'&&!!a.provinceCode;
const omitEmpty=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined&&v!==''));
const postalFields=['address_1','address_2','city','state','postcode'];
function missingContact(raw,value,limit=255){
 if(typeof raw!=='string')return raw!=null;
 const length=raw.trim().length;
 return length>0&&(!value||length>limit);
}
const missingOrderAddress=(source,address)=>source&&(
 address?.countryCode==='BD'&&address.zip&&!/^\d{4}$/.test(address.zip)||
 missingContact(source.company,address)||
 postalFields.some(key=>missingContact(source[key],address,key==='state'||key==='postcode'?30:undefined))||
 address&&(missingContact(source.first_name,address)||missingContact(source.last_name,address)));
export function orderContactLoss({billing,shipping},input){
 const buyerEmail=missingContact(billing?.email,input.email),buyerPhone=missingContact(billing?.phone,input.phone);
 const shippingPhone=missingContact(shipping?.phone,input.shippingAddress?.phone);
 const billingAddress=missingOrderAddress(billing,input.billingAddress)||input.billingAddress&&buyerPhone;
 const shippingAddress=missingOrderAddress(shipping,input.shippingAddress)||shippingPhone;
 if(buyerEmail||buyerPhone||shippingPhone||billingAddress||shippingAddress){
  return {buyerEmail,buyerPhone,shippingPhone,billingAddress,shippingAddress};
 }
}
const email=x=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(x))?text(x).toLowerCase():'';
const date=x=>{if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)?$/.test(x))return undefined;const d=new Date(/Z$|[+-]\d\d:\d\d$/.test(x)?x:x+'Z'),calendar=new Date(x.slice(0,19)+'Z');return Number.isFinite(d.getTime())&&Number.isFinite(calendar.getTime())&&calendar.toISOString().slice(0,19)===x.slice(0,19)?d.toISOString():undefined};
export function normalizedPhone(value,country){
 let p=text(value).replace(/[\s().-]/g,'');
 if(country==='BD'){
  const local=/^(?:(?:00)?88)?(01[3-9]\d{8})$/.exec(p);
  if(local)p='+88'+local[1];
 }
 return /^\+[1-9]\d{6,14}$/.test(p)?p:undefined;
}
export const cents=x=>{if(typeof x!=='string'||! /^\d+(\.\d{1,2})?$/.test(x))throw Error(translate('z54'));const [w,f='']=x.split('.');const n=Number(w)*100+Number(f.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n>99999999999)throw Error(translate('z55'));return n};
const amount=n=>(n/100).toFixed(2);
const bag=(n,currency)=>({shopMoney:{amount:amount(n),currencyCode:currency}});
export const ORDER_TOTAL_DISCREPANCIES={shipping:'shipping_total_mismatch',discount:'discount_total_mismatch',
 tax:'tax_total_mismatch',grand:'grand_total_mismatch'};
function address(a){
  if(!a||!text(a.address_1)||!text(a.country))return undefined;
  if(!/^[A-Z]{2}$/.test(a.country))throw Error(translate('z56'));
  return omitEmpty({firstName:text(a.first_name),lastName:text(a.last_name),company:text(a.company),address1:text(a.address_1),address2:text(a.address_2),city:text(a.city),countryCode:a.country,provinceCode:text(a.state,30),zip:text(a.postcode,30),phone:normalizedPhone(a.phone,a.country)});
}
function customerAddress(source){
 const input=address(source);
 if(!input&&source?.country==='BD'&&text(source.state))throw Error(translate('z73'));
 return input;
}
export function orderAddressName(input){
  if(!input?.firstName||input.lastName)return input;
  // Shopify drops an order address without a last name. Preserve the full displayed name.
  const {firstName,...fields}=input;
  return {...fields,lastName:firstName};
}
function orderAddress(source){
  const input=address(source);
  if(input&&!input.firstName&&!input.lastName)throw Error(translate('z1g'));
  return orderAddressName(input);
}
export function normalizeCustomer(c,tag){
  const mail=email(c.email),phone=normalizedPhone(c.billing?.phone,c.billing?.country);
  if(!mail&&!phone)throw Error(translate('z57'));
  const billing=customerAddress(c.billing),shipping=customerAddress(c.shipping);
  const addresses=[billing,shipping].filter(Boolean).filter((value,index,rows)=>rows.findIndex(row=>sameJson(row,value))===index);
  return {input:omitEmpty({email:mail,firstName:text(c.first_name),lastName:text(c.last_name),phone,tags:[tag,'storeclone-woocommerce']}),addresses,roles:[billing,shipping]};
}
export function unmappedCustomerAuditFields(source,{input,roles}){
 const checks={};
 if(text(source.email)&&!input.email)checks.email_match='review';
 if(text(source.billing?.phone)&&!input.phone)checks.phone_match='review';
 for(const [i,role] of ['billing','shipping'].entries()){
  const raw=source[role],address=roles[i];
  if(!raw)continue;
  const incomplete=address?text(raw.phone)&&!address.phone:
   postalFields.some(key=>text(raw[key]))||role==='shipping'&&text(raw.phone);
  if(incomplete){
   checks.addresses_match='review';
   checks[`${role}_address_match`]='review';
  }
 }
 return checks;
}
export function normalizeCustomerForImport(source,tag){
 const payload=normalizeCustomer(source,tag);
 if(Object.keys(unmappedCustomerAuditFields(source,payload)).length)throw Error(translate('z73'));
 return payload;
}
export function shipmentHistory(o){
 const raw=rows(o.meta_data).find(m=>m.key==='_wc_shipment_tracking_items')?.value;
 return rows(raw).slice(0,20).map(x=>({provider:text(x?.custom_tracking_provider||x?.tracking_provider,60),number:text(x?.tracking_number,100),date:String(x?.date_shipped??'').slice(0,30)})).filter(x=>/^[\w -]{1,100}$/.test(x.number)&&/^[\p{L}\p{N} ._()-]{1,60}$/u.test(x.provider)&&(!x.date||/^\d{4}-\d\d-\d\d$|^\d{9,10}$/.test(x.date)));
}
export const orderDiscountCodeFormat=code=>/^[a-z0-9_-]{1,64}$/i.test(code);
export const wholeOrderUnitPrice=(subtotal,quantity)=>subtotal%quantity===0;
export const proportionalOrderDiscount=(subtotal,net,gross,discount)=>
 BigInt(subtotal-net)*BigInt(gross)===BigInt(discount)*BigInt(subtotal);

export function normalizeOrder(o,tag,currency,{terminal=false,refundDetails=[],completeContact}={}){
  if(o.currency!==currency)throw Error(translate('z58'));
  const cancellation=['cancelled','failed'].includes(o.status),refunds=rows(o.refunds);
  if(!['completed','processing','on-hold','pending'].includes(o.status)&&!(terminal&&(cancellation||o.status==='refunded'))||refunds.length&&!terminal)throw Error(translate('z59'));
  if(cancellation&&(o.date_paid_gmt||refunds.length))throw Error(translate('z5a'));
  if(rows(o.fee_lines).length)throw Error(translate('z5b'));
  const processedAt=date(o.date_created_gmt);
  if(!processedAt)throw Error(translate('z5c'));
  const paidAt=date(o.date_paid_gmt),paid=!!paidAt,completedAt=date(o.date_completed_gmt);
  if(o.date_paid_gmt&&!paidAt||(o.date_completed_gmt||o.status==='completed')&&!completedAt||paidAt&&paidAt<processedAt||completedAt&&completedAt<processedAt||[processedAt,paidAt,completedAt].some(d=>d&&Date.parse(d)>Date.now()))throw Error(translate('z5d'));
  const sourceTotal=cents(o.total);
  if(o.status==='completed'&&!paid&&sourceTotal>0)throw Error(translate('z5e'));
  const sourceTax=cents(o.total_tax),sourceDiscount=cents(o.discount_total),sourceShipping=cents(o.shipping_total);
  let lineTotal=0,shippingTotal=0,discountTotal=0,taxTotal=0;
  const tax=(value,net,title)=>{const n=cents(value);taxTotal+=n;if(!n)return [];if(!net)throw Error(translate('z5f'));return [{title,rate:(n/net).toFixed(8),priceSet:bag(n,currency)}]};
  const sourceLines=rows(o.line_items).map(l=>{
    if(!integer(l.quantity)||!text(l.name))throw Error(translate('z5g'));
    const net=cents(l.total),subtotal=cents(l.subtotal);
    if(subtotal<net)throw Error(translate('z5h'));
    discountTotal+=subtotal-net;lineTotal+=net;
    const taxLines=tax(l.total_tax,net,'WooCommerce item tax');
    return {title:text(l.name),sku:text(l.sku)||undefined,quantity:l.quantity,taxable:taxLines.length>0,taxLines,sourceProductId:l.product_id,sourceVariationId:l.variation_id,net,subtotal};
  });
  if(!sourceLines.length||sourceLines.length>250)throw Error(translate('z5i'));
  const shippingLines=rows(o.shipping_lines).map(l=>{const net=cents(l.total);shippingTotal+=net;return {title:text(l.method_title)||'Shipping',priceSet:bag(net,currency),taxLines:tax(l.total_tax,net,'WooCommerce shipping tax')}});
  if(shippingTotal!==sourceShipping||discountTotal!==sourceDiscount||taxTotal!==sourceTax||lineTotal+shippingTotal+taxTotal!==sourceTotal){
   if(typeof STORECLONE_ORDER_AUDIT==='undefined'||STORECLONE_ORDER_AUDIT){
    const {shipping,discount,tax,grand}=ORDER_TOTAL_DISCREPANCIES;
    throw Object.assign(Error(translate('z5j')),{orderTotalDiscrepancies:[
     shippingTotal!==sourceShipping&&shipping,discountTotal!==sourceDiscount&&discount,
     taxTotal!==sourceTax&&tax,lineTotal+shippingTotal+taxTotal!==sourceTotal&&grand,
    ].filter(Boolean)});
   }
   throw Error(translate('z5j'));
  }
  const coupons=rows(o.coupon_lines),couponCodes=coupons.map(c=>text(c.code)),gross=lineTotal+sourceDiscount;
  // A single fixed deduction has exact allocations only when each share is proportional to the gross line amount.
  const nativeDiscount=sourceDiscount>0&&coupons.length===1&&orderDiscountCodeFormat(couponCodes[0])&&Number(coupons[0].discount)===sourceDiscount/100&&
    sourceLines.every(({subtotal,net,quantity})=>wholeOrderUnitPrice(subtotal,quantity)&&proportionalOrderDiscount(subtotal,net,gross,sourceDiscount));
  const needsExactNet=sourceLines.some(({net,quantity})=>net%quantity!==0);
  if(needsExactNet&&!nativeDiscount)throw Error(translate('z5h'));
  // Shopify can allocate a native discount across an exact gross unit price even when the net cannot be divided into cents per unit.
  const lineItems=sourceLines.map(({net,subtotal,...line})=>({...line,
    priceSet:bag((net%line.quantity===0?net:subtotal)/line.quantity,currency),originalSubtotal:amount(subtotal)}));
  const mail=email(o.billing?.email);
  const phone=normalizedPhone(o.billing?.phone,o.billing?.country);
  let financialStatus=paid?'PAID':'PENDING',refundTotal=0;
  const refundTransactions=[];
  if(refunds.length||o.status==='refunded'){
   if(!terminal||!paid||!refunds.length||refundDetails.length!==refunds.length||refunds.some(r=>!integer(r.id))||new Set(refunds.map(r=>r.id)).size!==refunds.length||o.status==='pending')throw Error(translate('z5k'));
   for(const r of refunds){const d=refundDetails.find(x=>x.id===r.id),when=date(d?.date_created_gmt);if(!d||!when||when<paidAt||Date.parse(when)>Date.now()||typeof r.total!=='string'||!r.total.startsWith('-'))throw Error(translate('z5l'));const n=cents(r.total.slice(1));if(n<=0||cents(d.amount)!==n)throw Error(translate('z5n'));refundTotal+=n;refundTransactions.push({kind:'REFUND',status:'SUCCESS',gateway:'Imported WooCommerce history',processedAt:when,amountSet:bag(n,currency)});}
   if(refundTotal>sourceTotal||o.status==='refunded'&&refundTotal!==sourceTotal)throw Error(translate('z5n'));
   financialStatus=refundTotal===sourceTotal?'REFUNDED':'PARTIALLY_REFUNDED';
  }
  const attributes=[{key:'WooCommerce order number',value:text(String(o.number||o.id))},{key:'WooCommerce status',value:o.status},{key:'WooCommerce payment method',value:text(o.payment_method_title||o.payment_method)},{key:'WooCommerce original discount',value:amount(sourceDiscount)}];
  if(completedAt)attributes.push({key:'WooCommerce completed UTC',value:completedAt});
  if(cancellation||refundTotal)attributes.push({key:'WooCommerce terminal history',value:o.status},{key:'WooCommerce original modified date',value:text(o.date_modified_gmt)||processedAt});
  if(refundTotal)attributes.push({key:'WooCommerce recorded refund total',value:amount(refundTotal)});
  if(rows(o.coupon_lines).length)attributes.push({key:'WooCommerce coupon codes',value:rows(o.coupon_lines).map(c=>text(c.code,50)).join(', ').slice(0,255)});
  const shipment=shipmentHistory(o);
  const input=omitEmpty({...(shipment.length?{metafields:[{namespace:'storeclone_history',key:'shipments',type:'json',value:JSON.stringify(shipment)}]}:{}),currency,presentmentCurrency:currency,processedAt,sourceIdentifier:tag,tags:[tag,'storeclone-woocommerce'],note:text(o.customer_note,5000)||undefined,email:mail||undefined,phone,billingAddress:orderAddress(o.billing),shippingAddress:orderAddress(o.shipping),financialStatus,fulfillmentStatus:o.status==='completed'?'FULFILLED':undefined,closedAt:o.status==='completed'?completedAt:undefined,taxesIncluded:false,customAttributes:attributes,shippingLines,transactions:paid&&sourceTotal>0?[{kind:'SALE',status:'SUCCESS',gateway:refundTotal?'Imported WooCommerce history':text(o.payment_method_title||o.payment_method)||'WooCommerce',processedAt:paidAt,amountSet:bag(sourceTotal,currency)},...refundTransactions]:undefined});
  if(nativeDiscount)input.discountCode={itemFixedDiscountCode:{code:couponCodes[0],amountSet:bag(sourceDiscount,currency)}};
  if(completeContact){
   if(o.customer_id!==0&&!integer(o.customer_id))throw Error(translate('z11'));
   if(orderContactLoss(o,input))throw Error(translate('z1g'));
  }
  return {input,lineItems,...(needsExactNet?{lineNetTotals:sourceLines.map(line=>line.net)}:{}),couponCodes,expectedDiscount:sourceDiscount,expectedTotal:sourceTotal,expectedTax:sourceTax,expectedReceived:paid?sourceTotal:0,financialStatus,expectedRefund:refundTotal,cancellation,sourceCustomerId:integer(o.customer_id)?o.customer_id:null,mail};
}
export function normalizeCoupon(c,currency,sourceCurrency,mapping){
  const products=rows(c.product_ids),collections=rows(c.product_categories);
  // Never broaden exclusions, mixed scopes, email restrictions or prior usage.
  if(!['percent','fixed_cart','fixed_product'].includes(c.discount_type)||c.free_shipping||c.exclude_sale_items||c.individual_use===false||['excluded_product_ids','excluded_product_categories','email_restrictions'].some(k=>rows(c[k]).length)||Number(c.maximum_amount)>0||Number(c.limit_usage_to_x_items)>0||Number(c.usage_count)>0||Number(c.usage_limit_per_user)>1||products.length&&collections.length)throw Error(translate('z5o'));
  // AutomateWoo attribution needs the original campaign and buyer rules.
  if(rows(c.meta_data).some(m=>/^_(is_aw_coupon|aw_(customer|workflow|workflow_log)_id)$/.test(m?.key)))throw Error(translate('z5o'));
  if((products.length||collections.length)&&(!mapping||products.length!==rows(mapping.productIds).length||collections.length!==rows(mapping.collectionIds).length||products.length>250||collections.length>250))throw Error(translate('z5p'));
  if(c.discount_type==='fixed_cart'&&(products.length||collections.length))throw Error(translate('z5q'));
  const code=text(c.code,100),value=cents(c.amount);
  if(!code||value<=0||c.discount_type==='percent'&&value>10000||c.discount_type!=='percent'&&sourceCurrency!==currency)throw Error(translate('z5r'));
  const endsAt=date(c.date_expires_gmt);
  if(c.date_expires_gmt!=null&&c.date_expires_gmt!==''&&(!endsAt||new Date(endsAt)<=new Date()))throw Error(translate('z5s'));
  const startsAt='2099-01-01T00:00:00.000Z';
  const items=products.length?{products:{productsToAdd:mapping.productIds}}:collections.length?{collections:{add:mapping.collectionIds}}:{all:true};
  const input={title:code,code,startsAt,customerSelection:{all:true},customerGets:{items,value:c.discount_type==='percent'?{percentage:value/10000}:{discountAmount:{amount:amount(value),appliesOnEachItem:c.discount_type==='fixed_product'}}},appliesOncePerCustomer:Number(c.usage_limit_per_user)===1};
  // WooCommerce minimum spend can include tax. Preserve it as review metadata
  // on an inactive discount instead of silently claiming identical eligibility.
  if(Number(c.minimum_amount)>0){
   if(!mapping||sourceCurrency!==currency||products.length||collections.length)throw Error(translate('z5t'));
   input.minimumRequirement={subtotal:{greaterThanOrEqualToSubtotal:amount(cents(c.minimum_amount))}};
   input.tags=['storeclone-review-minimum-subtotal'];
  }
  if(Number.isSafeInteger(c.usage_limit)&&c.usage_limit>0)input.usageLimit=c.usage_limit;
  if(endsAt)input.tags=[...(input.tags||[]),'storeclone-original-expiry-'+endsAt.slice(0,10)];
  return {input,originalEndsAt:endsAt};
}

// Keep review export values safe for spreadsheets and omit identity by default.
export function reviewExport(r,handle){
 if(r.status!=='approved'||!Number.isInteger(r.rating)||r.rating<1||r.rating>5||!handle)throw Error(translate('z5u'));
 const d=date(r.date_created_gmt);if(!d)throw Error(translate('z5v'));
 const body=text(String(r.review||'').replace(/<[^>]*>/g,' '),5000);
 if(!body)throw Error(translate('z5w'));
 return {product_handle:handle,title:'',body,rating:r.rating,review_date:d.slice(0,10).split('-').reverse().join('/'),reviewer_name:'',reviewer_email:'',curated:'not-yet'};
}
export function refundExport(o){
 if(!rows(o.refunds).length)throw Error(translate('z5x'));
 const refunded=rows(o.refunds).reduce((n,r)=>{if(typeof r.total!=='string'||!r.total.startsWith('-'))throw Error(translate('z5y'));return n+cents(r.total.slice(1))},0);
 if(refunded>cents(o.total)||!/^[A-Z]{3}$/.test(o.currency))throw Error(translate('z5n'));
 return {order_number:String(o.number||o.id),source_order_id:o.id,currency:o.currency,order_total:o.total,refund_total:amount(refunded),source_status:o.status,refund_ids:o.refunds.map(r=>r.id).join('|')};
}
export function exportCsv(records){
 if(!records.length)return '';
 const keys=Object.keys(records[0]);
 const cell=v=>{let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'};
 return [keys.join(','),...records.map(r=>keys.map(k=>cell(r[k])).join(','))].join('\r\n')+'\r\n';
}
