import assert from 'node:assert/strict';
import test from 'node:test';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {compareOrderContact} from '../shopify-hosted/extensions/order-audit/src/order-contact-audit.js';
import {applyOrderContactRecovery,previewOrderContactRecovery} from '../shopify-hosted/extensions/order-contact-recovery/src/order-contact-recovery.js';

const conn=connection('https://recovery-fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={id:'gid://shopify/Shop/10',myshopifyDomain:'recovery-fixture.myshopify.com',currencyCode:'USD'};
const appId='gid://shopify/AppInstallation/10',customerId='gid://shopify/Customer/100';
const scopes=['read_orders','write_orders','read_all_orders','read_customers'].map(handle=>({handle}));
const email='private-recovery@example.invalid',phone='+12025550102',otherPhone='+12025550199';
const created='2020-01-01T09:00:00',paid='2020-01-01T09:01:00',completed='2020-01-02T09:00:00',sourceRevision='2020-02-03T09:00:00';
const before='2026-11-29T12:00:00Z',after='2026-11-29T13:00:00Z';
const shipping={firstName:'Jordan',lastName:'Synthetic',address1:'Private Recovery Shipping Road',city:'Austin',countryCode:'US',provinceCode:'TX',zip:'78701',phone};
const contactData=/Jordan|Synthetic|Private Recovery|private-recovery@example\.invalid|12025550102|12025550199|ck_[a-f]{40}|cs_[a-f]{40}/;
const gid=(kind,id)=>`gid://shopify/${kind}/${id}`;
const page=nodes=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});
const count=count=>({count,precision:'EXACT'});
const money=amount=>({shopMoney:{amount,currencyCode:shop.currencyCode}});
const contactNode=({totalOutstandingSet,taxLines,lineItems,shippingLines,fulfillmentsCount,fulfillments,fulfillmentOrders,refunds,...order})=>order;
const invariantNode=({id,updatedAt,totalOutstandingSet,taxLines,lineItems,shippingLines,fulfillmentsCount,fulfillments,fulfillmentOrders})=>
  ({id,updatedAt,totalOutstandingSet,taxLines,lineItems,shippingLines,fulfillmentsCount,fulfillments,fulfillmentOrders});

function sourceAddress(address_1){
  return {first_name:'Jordan',last_name:'Synthetic',address_1,city:'Austin',state:'TX',country:'US',postcode:'78701',phone};
}

function nativeAddress(input){
  const {countryCode,...fields}=input;
  return {company:null,address2:null,province:'Texas',...fields,countryCodeV2:countryCode};
}

async function fixture(orderCount=2){
  const sources=Array.from({length:orderCount},(_,index)=>41+index).map(id=>({
    id,number:String(id),customer_id:0,currency:shop.currencyCode,status:'completed',total:'10.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
    date_created_gmt:created,date_modified_gmt:sourceRevision,date_paid_gmt:paid,date_completed_gmt:completed,
    payment_method:'fixture',payment_method_title:'Fixture payment',refunds:[],
    line_items:[{name:'Fixture item',sku:'FIXTURE-1',product_id:9,variation_id:0,quantity:1,total:'10.00',subtotal:'10.00',total_tax:'0.00'}],
    billing:{...sourceAddress('Private Recovery Billing Road'),email},shipping:sourceAddress(shipping.address1),
  }));
  const orders=await Promise.all(sources.map(async source=>{
    const tag='scwoo-'+(await fingerprint([conn.url,'orders',source.id])).slice(0,48);
    return {
      id:gid('Order',1000+source.id),updatedAt:before,tags:['storeclone-woocommerce',tag],sourceIdentifier:tag,processedAt:created+'Z',
      closedAt:completed+'Z',closed:true,cancelledAt:null,currencyCode:shop.currencyCode,presentmentCurrencyCode:shop.currencyCode,
      displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',totalOutstandingSet:money('0.00'),
      totalPriceSet:money('10.00'),totalTaxSet:money('0.00'),currentTotalPriceSet:money('10.00'),currentTotalTaxSet:money('0.00'),
      totalReceivedSet:money('10.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('10.00'),
      transactionsCount:count(1),transactions:[{id:gid('OrderTransaction',source.id),kind:'SALE',status:'SUCCESS',gateway:'Fixture payment',
        manualPaymentGateway:false,processedAt:paid+'Z',amountSet:money('10.00')}],
      email,phone:null,billingAddress:null,shippingAddress:null,customer:{id:customerId,tags:[],defaultEmailAddress:{emailAddress:email}},
      customAttributes:[{key:'WooCommerce order number',value:source.number},{key:'WooCommerce payment method',value:'Fixture payment'},
        {key:'WooCommerce completed UTC',value:completed+'Z'},{key:'WooCommerce original modified date',value:sourceRevision}],
      taxLines:[],lineItems:page([{id:gid('LineItem',source.id),quantity:1,currentQuantity:1,requiresShipping:false,variant:{id:gid('ProductVariant',9)},
        originalUnitPriceSet:money('10.00'),discountAllocations:[],taxLines:[],customAttributes:[]}]),
      shippingLines:page([]),fulfillmentsCount:count(0),fulfillments:[],fulfillmentOrders:page([]),refunds:[],
    };
  }));
  const defaultAddress=nativeAddress({...shipping,id:gid('MailingAddress',100),phone:otherPhone,address1:'Private Recovery Profile Road'});
  const customer={id:customerId,updatedAt:before,firstName:'Jordan',lastName:'Synthetic',tags:[],defaultEmailAddress:{emailAddress:email},
    defaultPhoneNumber:{phoneNumber:otherPhone},defaultAddress:{id:defaultAddress.id},addressesV2:page([defaultAddress]),wooDistricts:null};
  const state={shop:{...shop},scopes,rejectField:null,afterClaim:()=>{},afterWrite:()=>{},onContactRead:nodes=>nodes,onInvariantRead:()=>{}};
  const wooReads=[],writes=[],writeOptions=[],journalWrites=[];
  let journal=null,revision=0;
  const fetcher=async(input,options)=>{
    const {origin,pathname,searchParams:params}=new URL(input);
    assert.equal(origin,conn.url);
    assert.equal(pathname,'/wp-json/wc/v3/orders');
    assert.deepEqual([options.method,options.credentials,options.redirect],['GET','omit','error']);
    const ids=params.get('include').split(',').map(Number);
    assert.deepEqual([params.get('page'),params.get('orderby'),params.get('order'),Number(params.get('per_page'))],['1','id','asc',ids.length]);
    wooReads.push(ids);
    const rows=sources.filter(row=>ids.includes(row.id));
    return Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Number(!!rows.length))}});
  };
  const readOrder=id=>orders.find(order=>order.id===id)??null;
  const query=async(document,variables,options)=>{
    const name=/^(query|mutation) (\w+)/.exec(document)?.[2];
    switch(name){
      case 'HistoryPermissions': return {shop:{...state.shop},currentAppInstallation:{id:appId,accessScopes:scopes}};
      case 'StoreCloneContactRecoveryPermissions': return {shop:{...state.shop},currentAppInstallation:{accessScopes:state.scopes}};
      case 'StoreCloneOrderContactOrders': return {nodes:structuredClone(state.onContactRead(variables.ids.map(id=>contactNode(readOrder(id)))))};
      case 'StoreCloneContactRecoveryInvariant':
        state.onInvariantRead(variables.id);
        return {order:structuredClone(invariantNode(readOrder(variables.id)))};
      case 'StoreCloneContactRecoveryFulfillmentLines': {
        const order=orders.find(row=>row.fulfillmentOrders.nodes.some(fulfillment=>fulfillment.id===variables.id));
        return {node:{id:variables.id,lineItems:page([{id:gid('FulfillmentOrderLineItem',1),totalQuantity:1,remainingQuantity:0,
          lineItem:{id:order.lineItems.nodes[0].id}}])}};
      }
      case 'MergeCustomer':
        assert.equal(variables.id,customer.id);
        return {customer:structuredClone(customer)};
      case 'ReadAppField':
        assert.equal(variables.key,'history_pending_v1');
        return {currentAppInstallation:{id:appId,metafield:journal}};
      case 'WriteAppField': {
        const [field]=variables.fields;
        assert.equal(variables.fields.length,1);
        assert.deepEqual([field.key,field.ownerId,field.compareDigest],['history_pending_v1',appId,journal?.compareDigest??null]);
        assert.doesNotMatch(field.value,contactData);
        journal={value:field.value,compareDigest:String(++revision)};
        const entry=JSON.parse(field.value);
        journalWrites.push(entry);
        if(entry.pending)state.afterClaim();
        return {metafieldsSet:{metafields:[journal],userErrors:[]}};
      }
      case 'StoreCloneOrderContactRecovery': {
        const {id,...patch}=variables.input;
        const [field]=Object.keys(patch);
        const native=readOrder(id);
        assert.ok(native);
        assert.deepEqual(Object.keys(patch),[field]);
        assert.ok(['phone','shippingAddress'].includes(field));
        assert.equal(native[field],null,'Only an explicitly null destination contact can be filled');
        assert.ok(journal&&JSON.parse(journal.value).pending,'A history CAS must precede any contact update');
        assert.deepEqual(patch[field],field==='phone'?phone:shipping);
        writes.push(structuredClone(variables.input));
        writeOptions.push(options);
        if(state.rejectField===field)return {orderUpdate:{order:null,userErrors:[{field:[field],message:'Synthetic rejected field'}]}};
        native[field]=field==='phone'?phone:nativeAddress(shipping);
        native.updatedAt=after;
        state.afterWrite(native,field);
        return {orderUpdate:{order:{id},userErrors:[]}};
      }
      default: assert.fail('Unexpected synthetic Shopify operation '+name);
    }
  };
  const loadReferences=async(_readOnlyQuery,target)=>{
    assert.equal(target.myshopifyDomain,shop.myshopifyDomain);
    const references=orders.map((order,i)=>({shopifyId:order.id,tag:order.sourceIdentifier,number:sources[i].id,updatedAt:order.updatedAt}));
    return {references,count:references.length,verify:async()=>{}};
  };
  const preview=options=>previewOrderContactRecovery(conn,{query,fetcher,loadReferences,...options});
  const apply=(plan,selections=[{sourceId:41,fields:['phone']}],options={})=>applyOrderContactRecovery(plan,conn,{query,fetcher,loadReferences,selections,confirmed:true,...options});
  return {orders,sources,customer,state,writes,writeOptions,wooReads,journalWrites,preview,apply};
}

test('recovery only updates the selected field and exact replay does not write again',async()=>{
  const f=await fixture(),customerBefore=structuredClone(f.customer);
  const plan=await f.preview();
  assert.deepEqual(plan.candidates.map(({sourceId,fields})=>[sourceId,fields]),[[41,['phone','shippingAddress']],[42,['phone','shippingAddress']]]);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.journalWrites,[]);
  assert.doesNotMatch(JSON.stringify(plan),contactData);
  assert.ok(f.wooReads.length>=2&&f.wooReads.every(ids=>ids.join(',')==='41,42'));
  const result=await f.apply(plan);
  assert.deepEqual(result.results,[{sourceId:41,fields:{phone:'verified'}}]);
  assert.equal(result.stopped,false);
  assert.equal(result.uncertain,false);
  assert.deepEqual(f.writes,[{id:f.orders[0].id,phone}]);
  assert.equal(f.orders[0].shippingAddress,null);
  assert.equal(f.orders[0].billingAddress,null);
  assert.equal(f.orders[1].phone,null);
  assert.deepEqual(f.customer,customerBefore);
  assert.equal(f.journalWrites.at(-1).pending,null);

  const journalWriteCount=f.journalWrites.length;
  assert.deepEqual((await f.apply(plan)).results,[{sourceId:41,fields:{phone:'already_verified'}}]);
  assert.equal(f.writes.length,1);
  assert.equal(f.journalWrites.length,journalWriteCount);
});

test('verified shipping recovery leaves buyer phone, billing and the customer profile untouched',async()=>{
  const f=await fixture(),customerBefore=structuredClone(f.customer);
  const order=f.orders[0];
  order.lineItems.nodes[0].requiresShipping=true;
  order.fulfillmentsCount=count(1);
  order.fulfillments=[{id:gid('Fulfillment',1),status:'SUCCESS',totalQuantity:1}];
  order.fulfillmentOrders=page([{id:gid('FulfillmentOrder',1),status:'CLOSED',assignedLocation:{location:{id:gid('Location',1),isFulfillmentService:false}}}]);
  const plan=await f.preview();
  const result=await f.apply(plan,[{sourceId:41,fields:['shippingAddress']}]);
  assert.deepEqual(result.results,[{sourceId:41,fields:{shippingAddress:'verified'}}]);
  assert.equal(result.uncertain,false);
  assert.deepEqual(f.writes,[{id:f.orders[0].id,shippingAddress:shipping}]);
  assert.deepEqual(f.orders[0].shippingAddress,nativeAddress(shipping));
  assert.equal(f.orders[0].phone,null);
  assert.equal(f.orders[0].billingAddress,null);
  assert.equal(f.orders[1].shippingAddress,null);
  assert.deepEqual(f.customer,customerBefore);
});

test('a nonblank invalid source address phone stays in review even when its normalized address looks matched',async t=>{
  for(const [role,field,verdictKey] of [
    ['shipping','shippingAddress','shipping_address'],
    ['billing','billingAddress','billing_address'],
  ])for(const populated of [false,true])await t.test(`${role} · ${populated?'native fields match after normalization':'no native address'}`,async()=>{
    const f=await fixture(),source=f.sources[0],order=f.orders[0];
    source[role].phone='invalid historical address phone';
    if(populated)order[field]=nativeAddress({...shipping,address1:source[role].address_1,phone:null});
    const reference={shopifyId:order.id,tag:order.sourceIdentifier,number:source.id,updatedAt:order.updatedAt};
    const verdict=await compareOrderContact(source,reference,contactNode(order),conn.url,shop);
    assert.equal(verdict[verdictKey],'review');
    if(role==='shipping'){
      assert.equal(verdict.buyer_phone,'eligible');
      assert.equal(verdict.billing_address,'native_write_unavailable');
    }else{
      assert.equal(verdict.buyer_phone,'review');
      assert.equal(verdict.shipping_address,'eligible');
    }
    const plan=await f.preview();
    assert.deepEqual(plan.candidates.find(row=>row.sourceId===source.id)?.fields,[role==='shipping'?'phone':'shippingAddress']);
    assert.deepEqual(f.writes,[]);
  });
});

test('an approved shipping recovery holds when the raw shipping phone changes to an invalid value',async()=>{
  const f=await fixture(),plan=await f.preview();
  assert.ok(plan.candidates[0].fields.includes('shippingAddress'));
  f.sources[0].shipping.phone='invalid historical address phone';
  const result=await f.apply(plan,[{sourceId:41,fields:['shippingAddress']}]);
  assert.deepEqual(result.results,[{sourceId:41,fields:{shippingAddress:'review'},reason:'source_changed'}]);
  assert.equal(f.orders[0].shippingAddress,null);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.journalWrites,[]);
});

test('confirmation, approved field selection and destination remain mandatory',async()=>{
  const f=await fixture(),plan=await f.preview();
  await assert.rejects(f.apply(plan,undefined,{confirmed:false}));
  for(const selections of [[],[{sourceId:43,fields:['phone']}],[{sourceId:41,fields:['billingAddress']}],
    [{sourceId:41,fields:['phone','phone']}],[{sourceId:41,fields:['phone']},{sourceId:41,fields:['shippingAddress']}]]){
    await assert.rejects(f.apply(plan,selections));
  }
  f.state.shop.myshopifyDomain='wrong-recovery.myshopify.com';
  await assert.rejects(f.apply(plan));
  f.state.shop.myshopifyDomain=shop.myshopifyDomain;
  f.state.scopes=scopes.filter(({handle})=>handle!=='write_orders');
  await assert.rejects(f.apply(plan));
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.journalWrites,[]);
});

test('source, native revision, financial, and populated contact changes cannot be overwritten',async()=>{
  const changes=[
    ['source drift',f=>{f.sources[0].billing.phone=otherPhone}],
    ['native revision drift',f=>{f.orders[0].updatedAt=after}],
    ['changed native totals',f=>{f.orders[0].currentTotalPriceSet=money('11.00')}],
    ['populated replacement',f=>{f.orders[0].phone=otherPhone}],
  ];
  for(const [description,change] of changes){
    const f=await fixture(),plan=await f.preview();
    change(f);
    const result=await f.apply(plan);
    assert.equal(result.results[0].fields.phone,'review',description);
    assert.equal(result.uncertain,false,description);
    assert.deepEqual(f.writes,[],description);
    assert.equal(f.journalWrites.at(-1)?.pending??null,null,description);
  }
});

test('outstanding fulfillment work blocks selected shipping before any mutation',async()=>{
  const f=await fixture(),plan=await f.preview();
  f.orders[0].lineItems.nodes[0].requiresShipping=true;
  const result=await f.apply(plan,[{sourceId:41,fields:['shippingAddress']}]);
  assert.deepEqual(result.results,[{sourceId:41,fields:{shippingAddress:'review'},reason:'fulfillment_unverified'}]);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.journalWrites,[]);
});

test('preview holds shipping with incomplete or unreadable fulfillment coverage and keeps phone selectable',async()=>{
  const f=await fixture(43),[uncovered,unreadable]=f.orders,reads=[];
  uncovered.lineItems.nodes[0].requiresShipping=true;
  f.state.onInvariantRead=id=>{
    reads.push(id);
    if(id===unreadable.id)throw Error('Synthetic invariant read failure');
  };
  const plan=await f.preview();
  assert.deepEqual(plan.candidates.filter(row=>row.fields.length===1).map(row=>[row.sourceId,row.fields]),[
    [41,['phone']],[42,['phone']],
  ]);
  assert.equal(plan.counts.phoneEligible,43);
  assert.equal(plan.counts.shippingEligible,41);
  assert.equal(plan.counts.held,2);
  assert.deepEqual(reads,f.orders.map(order=>order.id));
  await assert.rejects(f.apply(plan,[{sourceId:41,fields:['shippingAddress']}]),/Select fields from the current preview/);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.journalWrites,[]);
});

test('stopping during fulfillment proof aborts the preview before reading the next order',async()=>{
  const f=await fixture(),reads=[];
  f.state.onInvariantRead=id=>reads.push(id);
  await assert.rejects(f.preview({stop:()=>reads.length>0}));
  assert.deepEqual(reads,[f.orders[0].id]);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.journalWrites,[]);
});

test('recovery rechecks the first field source after claiming the order',async()=>{
  const f=await fixture(),plan=await f.preview();
  f.state.afterClaim=()=>{f.sources[0].billing.phone=otherPhone};
  assert.deepEqual((await f.apply(plan)).results,[{sourceId:41,fields:{phone:'review'},reason:'source_changed'}]);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.journalWrites.length,2);
  assert.equal(f.journalWrites.at(-1).pending,null);
});

test('a rejected shipping update preserves verified phone recovery and never combines fields',async()=>{
  const f=await fixture(),plan=await f.preview();
  f.state.rejectField='shippingAddress';
  const result=await f.apply(plan,[{sourceId:41,fields:['phone','shippingAddress']}]);
  assert.deepEqual(f.writes,[{id:f.orders[0].id,phone},{id:f.orders[0].id,shippingAddress:shipping}]);
  assert.deepEqual(result.results[0].fields,{phone:'verified',shippingAddress:'review'});
  assert.equal(f.orders[0].phone,phone);
  assert.equal(f.orders[0].shippingAddress,null);
  assert.equal(result.uncertain,false);
  assert.equal(f.journalWrites.at(-1).pending,null);
  assert.doesNotMatch(JSON.stringify(result),contactData);
});

test('contact recovery verifies a delayed commit with read-only retries even after a lost mutation reply',async()=>{
  const f=await fixture(),plan=await f.preview();
  const stale=contactNode(structuredClone(f.orders[0]));
  let readbacks=0;
  f.state.afterWrite=()=>{throw Error('Synthetic lost mutation reply');};
  f.state.onContactRead=nodes=>{
    if (!f.writes.length) return nodes;
    readbacks++;
    if (readbacks===1) throw Error(email);
    if (readbacks===2) return [stale];
    return nodes;
  };
  const result=await f.apply(plan);
  assert.deepEqual(result,{results:[{sourceId:41,fields:{phone:'verified'}}],stopped:false,uncertain:false});
  assert.equal(readbacks,3);
  assert.deepEqual(f.writes,[{id:f.orders[0].id,phone}]);
  assert.deepEqual(f.writeOptions,[{retryThrottles:false}]);
  assert.equal(f.journalWrites.at(-1).pending,null);
  assert.doesNotMatch(JSON.stringify(result),contactData);
});

test('unchanged post-mutation readback without an explicit rejection keeps the claim and stops the batch',async()=>{
  const f=await fixture(),plan=await f.preview();
  let readbacks=0;
  f.state.afterWrite=order=>{order.phone=null;order.updatedAt=before;};
  f.state.onContactRead=nodes=>{if (f.writes.length) readbacks++;return nodes;};
  const result=await f.apply(plan,[{sourceId:41,fields:['phone']},{sourceId:42,fields:['phone']}]);
  assert.equal(readbacks,3);
  assert.deepEqual(result,{results:[{sourceId:41,fields:{phone:'review'},reason:'write_unverified'}],stopped:true,uncertain:true});
  assert.deepEqual(f.writes,[{id:f.orders[0].id,phone}]);
  assert.ok(f.journalWrites.at(-1).pending);
});

test('an altered invariant after a native write stays uncertain and halts remaining selections',async()=>{
  const f=await fixture(),plan=await f.preview();
  f.state.afterWrite=order=>{order.lineItems.nodes[0].currentQuantity=0};
  const result=await f.apply(plan,[{sourceId:41,fields:['phone']},{sourceId:42,fields:['phone']}]);
  assert.equal(result.uncertain,true);
  assert.equal(result.stopped,true);
  assert.equal(result.results[0].fields.phone,'review');
  assert.deepEqual(f.writes,[{id:f.orders[0].id,phone}]);
  assert.equal(f.orders[1].phone,null);
  assert.ok(f.journalWrites.at(-1).pending);
  assert.doesNotMatch(JSON.stringify(result),contactData);
  const replay=await f.apply(plan);
  assert.equal(replay.uncertain,true);
  assert.deepEqual(replay.results,[{sourceId:41,fields:{phone:'review'},reason:'write_unverified'}]);
  assert.equal(f.writes.length,1);
  assert.equal(f.journalWrites.length,1);
});
