import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleAction,linesMatch} from '../shopify-hosted/extensions/app-home/src/order-lifecycle.js';
const money=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
const p={input:{sourceIdentifier:'scwoo-source',currency:'BDT',fulfillmentStatus:'FULFILLED'},lineItems:[{sourceProductId:1,sourceVariationId:2,sku:'X',quantity:1,priceSet:money('100.00')}],expectedTotal:10000,expectedReceived:10000,expectedRefund:0,cancellation:false,financialStatus:'PAID'};
const line={id:'line',sku:'X',quantity:1,currentQuantity:1,originalUnitPriceSet:money('100.00'),customAttributes:[{key:'WooCommerce product ID',value:'1'},{key:'WooCommerce variation ID',value:'2'}]};
const items={nodes:[line],pageInfo:{hasNextPage:false}};
const actual={id:'order',sourceIdentifier:'scwoo-source',cancelledAt:null,currentTotalPriceSet:money('100.00'),lineItems:items,displayFinancialStatus:'PAID',displayFulfillmentStatus:'UNFULFILLED',transactions:[{kind:'SALE',status:'SUCCESS'}]};
const matches=(p,a)=>a.displayFinancialStatus===p.financialStatus&&a.displayFulfillmentStatus===(p.input.fulfillmentStatus||'UNFULFILLED')&&!!a.cancelledAt===p.cancellation;
test('line guard refuses altered source IDs, quantity, price, or incomplete pages',()=>{
 assert.equal(linesMatch(p,items),true);
 for(const change of [{currentQuantity:0},{sku:'Other'},{originalUnitPriceSet:money('99.00')},{customAttributes:[]}])assert.equal(linesMatch(p,{...items,nodes:[{...line,...change}]}),false);
 assert.equal(linesMatch(p,{...items,pageInfo:{hasNextPage:true}}),false);
});
test('existing order fulfillment is restricted to a development store and merchant location',async()=>{
 for(const dev of [false,true])for(const external of [false,true]){
  let state=structuredClone(actual),writes=0;
  const query=async(q,v)=>{
   if(q.startsWith('query LifecyclePermissions'))return {shop:{plan:{partnerDevelopment:dev}},currentAppInstallation:{accessScopes:[{handle:'write_merchant_managed_fulfillment_orders'}]}};
   if(q.startsWith('query LifecycleOrder'))return {order:state};
   if(q.startsWith('query LifecycleFulfillment'))return {order:{fulfillmentOrders:{pageInfo:{hasNextPage:false},nodes:[{id:'fo',status:'OPEN',requestStatus:'UNSUBMITTED',assignedLocation:{location:{isFulfillmentService:external}},supportedActions:[{action:'CREATE_FULFILLMENT'}],lineItems:{pageInfo:{hasNextPage:false},nodes:[{id:'fo-line',totalQuantity:1,remainingQuantity:1,lineItem:{id:'line'}}]}}]}}};
   if(q.startsWith('mutation ImportHistoricalFulfillment')){writes++;assert.equal(v.input.notifyCustomer,false);assert.deepEqual(v.input.lineItemsByFulfillmentOrder,[{fulfillmentOrderId:'fo',fulfillmentOrderLineItems:[{id:'fo-line',quantity:1}]}]);state={...state,displayFulfillmentStatus:'FULFILLED'};return {fulfillmentCreate:{fulfillment:{id:'f'},userErrors:[]}}}
   throw Error(q);
  };
  const action=await lifecycleAction(p,actual,query,matches,()=>{throw Error('not cancellation')});
  if(dev&&!external){assert.ok(action);await action();assert.equal(writes,1)}else{assert.equal(action,null);assert.equal(writes,0)}
 }
});
test('unpaid cancellation rejects prior authorization and is never restocked by lifecycle helper',async()=>{
 const canceled={...p,input:{...p.input,fulfillmentStatus:undefined},expectedReceived:0,financialStatus:'PENDING',cancellation:true};
 for(const hasTransaction of [true,false]){
  const before={...actual,displayFinancialStatus:'PENDING',transactions:hasTransaction?[{kind:'AUTHORIZATION'}]:[]};
  let calls=0;
  const query=async q=>q.startsWith('query LifecyclePermissions')?{shop:{plan:{partnerDevelopment:true}},currentAppInstallation:{accessScopes:[]}}:{order:before};
  const action=await lifecycleAction(canceled,before,query,matches,async(q,id)=>{assert.equal(id,'order');calls++});
  if(hasTransaction)assert.equal(action,null);else await action();
  assert.equal(calls,hasTransaction?0:1);
 }
});
test('offline refund refuses actual gateways and uses explicit backdated idempotent manual transaction',async()=>{
 const date='2020-02-01T00:00:00.000Z';
 const sale={kind:'SALE',status:'SUCCESS',gateway:'cod',processedAt:'2020-01-15T00:00:00.000Z',amountSet:money('100.00')};
 const expectedRefund={kind:'REFUND',status:'SUCCESS',gateway:'cod',processedAt:date,amountSet:money('30.00')};
 const customAttributes=[{key:'WooCommerce payment method',value:'Cash on delivery'}];
 const refund={...p,input:{...p.input,fulfillmentStatus:undefined,transactions:[sale,expectedRefund],customAttributes},expectedRefund:3000,financialStatus:'PARTIALLY_REFUNDED'};
 for(const [manual,transactionDate] of [[false,date],[true,date],[true,'2026-12-03T11:39:57Z']]){
  const nativeSale={...sale,id:'sale',gateway:manual?'manual':'shopify_payments',manualPaymentGateway:manual};
  let state={...actual,transactions:[nativeSale],transactionsCount:{precision:'EXACT',count:1},customAttributes},writes=0;
  const query=async(q,v)=>{
   if(q.startsWith('query LifecyclePermissions'))return {shop:{plan:{partnerDevelopment:true}},currentAppInstallation:{accessScopes:[]}};
   if(q.startsWith('query LifecycleOrder'))return {order:state};
   if(q.startsWith('mutation ImportOfflineRefund')){
    writes++;
    assert.equal(v.input.notify,false);
    assert.equal(v.input.processedAt,date);
    assert.equal(v.input.transactions[0].gateway,'manual');
    assert.equal(v.input.transactions[0].parentId,'sale');
    assert.match(v.key,/^[a-f0-9]{64}$/);
    const nativeRefund={...expectedRefund,id:'refund-transaction',gateway:'manual',manualPaymentGateway:true,processedAt:transactionDate};
    state={...state,displayFinancialStatus:'PARTIALLY_REFUNDED',transactions:[nativeSale,nativeRefund],transactionsCount:{precision:'EXACT',count:2}};
    return {refundCreate:{refund:{id:'refund',processedAt:date},userErrors:[]}};
   }
   throw Error(q);
  };
  const action=await lifecycleAction(refund,state,query,matches,()=>{});
  if(!manual)assert.equal(action,null);
  else if(transactionDate===date)assert.deepEqual(await action(),{id:'order'});
  else{
   await assert.rejects(action);
   assert.equal(await lifecycleAction(refund,state,query,matches,()=>{}),null);
  }
  assert.equal(writes,manual?1:0);
 }
});
