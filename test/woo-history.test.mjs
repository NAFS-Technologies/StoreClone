import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeCustomer,normalizeOrder,normalizeCoupon,historyOptions,requiredWooScopes} from '../src/woo-history.mjs';
const order={id:123,number:'123',currency:'BDT',status:'completed',date_created_gmt:'2025-01-01T10:00:00',date_paid_gmt:'2025-01-02T10:00:00',date_completed_gmt:'2025-01-03T10:00:00',total:'190.00',total_tax:'0.00',discount_total:'20.00',shipping_total:'10.00',payment_method:'cod',payment_method_title:'Cash on delivery',billing:{email:'a@example.com'},line_items:[{name:'Dress',sku:'D',product_id:1,variation_id:0,quantity:2,total:'180.00',subtotal:'200.00',total_tax:'0.00'}],shipping_lines:[{method_title:'Courier',total:'10.00',total_tax:'0.00'}],fee_lines:[],refunds:[]};
test('historical order preserves reconciled totals, date, COD and historical transaction',()=>{
 const p=normalizeOrder(order,'migration-tag','BDT');assert.equal(p.expectedTotal,19000);assert.equal(p.input.financialStatus,'PAID');assert.equal(p.input.fulfillmentStatus,'FULFILLED');assert.equal(p.input.transactions[0].gateway,'Cash on delivery');assert.equal(p.input.transactions[0].amountSet.shopMoney.amount,'190.00');assert.equal(p.lineItems[0].priceSet.shopMoney.amount,'90.00');assert.equal(p.input.processedAt,'2025-01-01T10:00:00.000Z');
 const unpaid=normalizeOrder({...order,status:'pending',date_paid_gmt:null},'migration-tag','BDT');assert.equal(unpaid.input.financialStatus,'PENDING');assert.equal(unpaid.input.transactions,undefined);
});
test('refunds, unreconciled totals, unknown paid status and currency fail closed',()=>{
 for(const x of [{...order,refunds:[{id:1}]},{...order,total:'191.00'},{...order,date_paid_gmt:null},{...order,currency:'USD'},{...order,fee_lines:[{id:1}]}])assert.throws(()=>normalizeOrder(x,'tag','BDT'));
});
test('customer normalization excludes credentials and marketing subscriptions',()=>{
 const c=normalizeCustomer({email:'A@example.com',first_name:'A',password:'secret',billing:{address_1:'Road',country:'BD',phone:'01700000000'}},'tag');
 assert.equal(c.input.email,'a@example.com');assert.equal(c.addresses[0].countryCode,'BD');assert.equal(JSON.stringify(c).includes('secret'),false);assert.equal(c.input.emailMarketingConsent,undefined);
});
test('protected data opt-in and optional scopes enforced',()=>{
 assert.throws(()=>historyOptions({entities:['orders'],rights:true,personalDataConsent:true}));
 assert.throws(()=>historyOptions({entities:['orders'],rights:true},{protectedEnabled:true}));
 assert.deepEqual(historyOptions({entities:['orders','customers'],rights:true,personalDataConsent:true,demo:true},{protectedEnabled:true}).entities,['customers','orders']);
 assert.ok(requiredWooScopes(['orders']).includes('read_all_orders'));
});
test('coupon support is restricted and never immediately activated',()=>{
 const c=normalizeCoupon({code:'SALE',discount_type:'percent',amount:'10.00',individual_use:true,usage_count:0},'BDT','BDT');
 assert.equal(c.input.customerGets.value.percentage,.1);assert.equal(c.input.startsAt,'2099-01-01T00:00:00.000Z');
 assert.throws(()=>normalizeCoupon({code:'SALE',discount_type:'percent',amount:'10.00',product_ids:[1]},'BDT','BDT'));
});
