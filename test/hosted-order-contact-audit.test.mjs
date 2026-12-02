import assert from 'node:assert/strict';
import test from 'node:test';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {prepareOrderContactAuditCsv} from '../shopify-hosted/extensions/order-audit/src/order-audit.js';

const conn=connection('https://contact-fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={id:'gid://shopify/Shop/1',myshopifyDomain:'contact-fixture.myshopify.com',currencyCode:'BDT'};
const permissions=['read_orders','read_all_orders','read_customers'].map(handle=>({handle}));
const updatedAt='2026-11-01T09:50:00Z',createdAt='2020-01-01T09:00:00',paidAt='2020-01-01T09:01:00',completedAt='2020-01-02T09:00:00';
const email='protected-buyer@example.invalid', phone='+12025550101';
const header='destination_order_id,source_order_id,source_order_hash,match,review_reason,buyer_phone,shipping_address,billing_address';
const fixtureData=/Casey|Synthetic|Protected (Billing|Shipping) Route|Different Route|(?:protected|different)-buyer@example\.invalid|12025550101|12025550199|ck_[a-f]{40}|cs_[a-f]{40}/;
const money=amount=>({shopMoney:{amount,currencyCode:shop.currencyCode}});

function sourceAddress(address_1){
  return {first_name:'Casey',last_name:'Synthetic',address_1,city:'Austin',state:'TX',country:'US',postcode:'78701',phone};
}

function order(id,status='completed'){
  return {
    id,number:String(id),customer_id:0,currency:shop.currencyCode,status,total:'10.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
    date_created_gmt:createdAt,date_modified_gmt:'2020-02-02T03:04:05',date_paid_gmt:paidAt,date_completed_gmt:status==='completed'?completedAt:null,
    payment_method:'fixture-cash',payment_method_title:'Fixture cash',refunds:[],
    line_items:[{name:'Fixture reference item',sku:'FIXTURE-1',product_id:1,variation_id:0,quantity:1,total:'10.00',subtotal:'10.00',total_tax:'0.00'}],
    billing:{...sourceAddress('Protected Billing Route'),email},shipping:sourceAddress('Protected Shipping Route'),
  };
}

function exactNativeAddress(address1){
  return {firstName:'Casey',lastName:'Synthetic',company:null,address1,address2:null,city:'Austin',provinceCode:'TX',province:'Texas',countryCodeV2:'US',zip:'78701',phone};
}

async function fixture(rows=[order(41)]){
  const references=[],nodes=[];
  for(const row of rows){
    const shopifyId='gid://shopify/Order/'+(1000+row.id);
    const tag='scwoo-'+(await fingerprint([conn.url,'orders',row.id])).slice(0,48);
    references.push({shopifyId,tag,number:row.id,updatedAt});
    const fulfilled=row.status==='completed';
    nodes.push({
      id:shopifyId,updatedAt,tags:['storeclone-woocommerce',tag],sourceIdentifier:tag,processedAt:createdAt+'Z',
      closedAt:fulfilled?completedAt+'Z':null,closed:fulfilled,cancelledAt:null,merchantEditable:!fulfilled,
      currencyCode:shop.currencyCode,presentmentCurrencyCode:shop.currencyCode,
      displayFinancialStatus:'PAID',displayFulfillmentStatus:fulfilled?'FULFILLED':'UNFULFILLED',
      totalPriceSet:money('10.00'),totalTaxSet:money('0.00'),currentTotalPriceSet:money('10.00'),currentTotalTaxSet:money('0.00'),
      totalReceivedSet:money('10.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('10.00'),
      transactionsCount:{count:1,precision:'EXACT'},transactions:[{id:'gid://shopify/OrderTransaction/'+row.id,
        kind:'SALE',status:'SUCCESS',gateway:'Fixture cash',processedAt:paidAt+'Z',parentTransaction:null,amountSet:money('10.00')}],refunds:[],
      email,phone:null,billingAddress:null,shippingAddress:null,
      customer:{id:'gid://shopify/Customer/1',tags:[],defaultEmailAddress:{emailAddress:email}},
      customAttributes:[{key:'WooCommerce order number',value:row.number},{key:'WooCommerce payment method',value:'Fixture cash'},
        {key:'WooCommerce completed UTC',value:fulfilled?completedAt+'Z':''},{key:'WooCommerce original modified date',value:row.date_modified_gmt}],
    });
  }

  const state={sourceOnRead:row=>row,shopOnRead:()=>shop};
  const wooReads=[],nativeReads=[],progress=[];
  let permissionReads=0,verifies=0;
  const fetcher=async(url,options)=>{
    const {origin,pathname,searchParams:params}=new URL(url);
    assert.equal(origin,conn.url);
    assert.equal(pathname,'/wp-json/wc/v3/orders');
    assert.deepEqual([options.method,options.credentials,options.redirect],['GET','omit','error']);
    assert.equal(options.headers.Authorization,'Basic '+btoa(`${conn.key}:${conn.secret}`));
    assert.deepEqual([params.get('page'),params.get('orderby'),params.get('order'),params.get('_fields')],['1','id','asc',null]);
    const ids=params.get('include').split(',').map(Number);
    assert.equal(Number(params.get('per_page')),ids.length);
    wooReads.push(ids);
    const selected=rows.filter(row=>ids.includes(row.id)).map(row=>state.sourceOnRead(row,wooReads.length));
    return Response.json(selected,{headers:{'X-WP-Total':String(selected.length),'X-WP-TotalPages':String(Number(!!selected.length))}});
  };
  const query=async(document,variables)=>{
    const name=/^query (\w+)/.exec(document)?.[1];
    assert.ok(name,'Only read-only queries can reach the synthetic Shopify Admin');
    assert.doesNotMatch(document,/\b(?:mutation|subscription)\b/);
    nativeReads.push({name,variables});
    if(name==='HistoryPermissions')return {shop:{...state.shopOnRead(++permissionReads)},currentAppInstallation:{accessScopes:permissions}};
    if(name==='StoreCloneOrderContactOrders'){
      assert.match(document,/customer\s*\{[^}]*defaultEmailAddress\s*\{\s*emailAddress/);
      assert.match(document,/transactionsCount\s*\{\s*count\s+precision/);
      return {shop,nodes:structuredClone(variables.ids.map(id=>nodes.find(row=>row.id===id)??null))};
    }
    assert.fail('Unexpected contact audit read '+name);
  };
  const loadReferences=async(_readOnlyQuery,target)=>{
    assert.equal(target.myshopifyDomain,shop.myshopifyDomain);
    return {references,count:references.length,verify:async()=>{verifies++;}};
  };
  const run=options=>prepareOrderContactAuditCsv(conn,{query,fetcher,loadReferences,progress:value=>progress.push(value),...options});
  return {run,state,nodes,references,wooReads,nativeReads,progress,verifies:()=>verifies};
}

function reportRows(files){
  const keys=header.split(',');
  return files.flatMap(file=>{
    const [columns,...lines]=file.csv.trimEnd().split('\r\n');
    assert.equal(columns,header);
    assert.equal(file.rows,lines.length);
    assert.equal(file.bytes,Buffer.byteLength(file.csv));
    assert.doesNotMatch(file.csv,fixtureData);
    return lines.map(line=>{
      const values=[...line.matchAll(/"([^"\r\n]*)"(?:,|$)/g)].map(match=>match[1]);
      assert.equal(values.length,keys.length);
      return Object.fromEntries(keys.map((key,index)=>[key,values[index]]));
    });
  });
}
const contactCells=row=>[row.buyer_phone,row.shipping_address,row.billing_address];

test('exact paid guest references classify contact eligibility and export only order IDs and fixed verdicts',async()=>{
  const f=await fixture([order(41),order(42,'processing'),order(43)]);
  Object.assign(f.nodes[2],{phone,shippingAddress:exactNativeAddress('Protected Shipping Route'),billingAddress:exactNativeAddress('Protected Billing Route')});
  const result=await f.run({expectedDomain:shop.myshopifyDomain});
  assert.deepEqual(result.imported,{tagged:3,linked:3,unresolved:0});
  assert.deepEqual(result.contacts,{phoneEligible:2,shippingEligible:1,billingUnavailable:2,shippingTaxReview:1,held:0,phoneMatched:1,shippingMatched:1});
  assert.equal(f.verifies(),1);
  assert.deepEqual(f.wooReads,[[41,42,43],[41,42,43]]);
  assert.ok(f.nativeReads.filter(entry=>entry.name==='StoreCloneOrderContactOrders').length>=1);
  const records=reportRows(result.files);
  assert.deepEqual(records.map(row=>row.destination_order_id),f.references.map(ref=>ref.shopifyId));
  assert.deepEqual(records.map(row=>row.source_order_id),['41','42','43']);
  assert.equal(records[0].source_order_hash,await fingerprint([conn.url,'orders',41]));
  assert.deepEqual(records.map(contactCells),[
    ['eligible','eligible','native_write_unavailable'],['eligible','tax_review','native_write_unavailable'],['matched','matched','matched'],
  ]);
  assert.deepEqual(records.map(row=>row.match),['review','review','matched']);
  assert.doesNotMatch(JSON.stringify(result),fixtureData);
});

test('protected fields withheld by Shopify and populated conflicts cannot count as eligible',async()=>{
  const f=await fixture([order(41),order(42)]);
  Object.assign(f.nodes[0],{phone:'+12025550199',shippingAddress:exactNativeAddress('Different Route'),billingAddress:exactNativeAddress('Different Route')});
  delete f.nodes[1].phone;
  delete f.nodes[1].shippingAddress;
  delete f.nodes[1].billingAddress;
  const result=await f.run();
  assert.deepEqual(reportRows(result.files).map(contactCells),[['review','review','review'],['review','review','review']]);
  assert.equal(result.contacts.phoneEligible,0);
  assert.equal(result.contacts.shippingEligible,0);
  assert.equal(result.contacts.held,2);
});

test('customer email, financial totals, payment ledger and completion time guard eligibility',async()=>{
  const f=await fixture([41,42,43,44].map(id=>order(id)));
  f.nodes[0].customer.defaultEmailAddress={emailAddress:'different-buyer@example.invalid'};
  f.nodes[1].currentTotalPriceSet=money('11.00');
  f.nodes[2].transactionsCount.precision='AT_LEAST';
  f.nodes[3].closedAt='2020-01-02T10:00:00Z';
  const result=await f.run();
  const rows=reportRows(result.files);
  assert.deepEqual(rows.slice(0,3).map(row=>row.review_reason),[
    'customer_link_unverified','financial_state_unverified','financial_state_unverified',
  ]);
  assert.ok(rows.slice(0,3).every(row=>contactCells(row).every(value=>value!=='eligible')));
  assert.notEqual(rows[3].shipping_address,'eligible');
  assert.equal(result.contacts.shippingEligible,0);
});

test('source and destination drift reject the entire contact CSV',async()=>{
  const changed=await fixture();
  changed.state.sourceOnRead=(row,request)=>request===1?row:{...row,shipping:{...row.shipping,address_1:'Changed after first source read'}};
  await assert.rejects(changed.run(),{code:'SOURCE_CHANGED'});
  assert.deepEqual(changed.wooReads,[[41],[41]]);

  const wrongShop=await fixture();
  await assert.rejects(wrongShop.run({expectedDomain:'other.myshopify.com'}));
  assert.deepEqual(wrongShop.wooReads,[]);
  const changedShop=await fixture();
  changedShop.state.shopOnRead=attempt=>attempt===1?shop:{...shop,myshopifyDomain:'other.myshopify.com'};
  await assert.rejects(changedShop.run());
  assert.deepEqual(changedShop.wooReads,[[41],[41]]);
});

test('the contact audit read wrapper blocks a mutation from reference loading',async()=>{
  const f=await fixture();
  await assert.rejects(f.run({loadReferences:query=>query('mutation Unexpected { orderDelete { deletedId } }')}),/read.only/i);
  assert.deepEqual(f.nativeReads.map(row=>row.name),['HistoryPermissions']);
  assert.deepEqual(f.wooReads,[]);
});
