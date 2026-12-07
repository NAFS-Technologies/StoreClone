import assert from 'node:assert/strict';
import test from 'node:test';
import {createHistoricalOrderReviewer,preflightMissingHistoricalOrders} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {addressKey} from '../shopify-hosted/extensions/app-home/src/customer-districts.js';
import {normalizeOrder} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {historicalLineProperties} from '../shopify-hosted/extensions/app-home/src/order-amounts.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {fingerprint,sha256,utf8} from '../shopify-hosted/extensions/app-home/src/values.js';
import {prepareExactSourceOrderAuditCsv,prepareImportedOrderAuditCsv,prepareImportedOrderLineCsv,prepareOrderAuditCsv} from '../shopify-hosted/extensions/order-audit/src/order-audit.js';

const conn = connection('https://orders.example.com', 'ck_' + 'a'.repeat(40), 'cs_' + 'b'.repeat(40));
const shop = {myshopifyDomain: 'target.myshopify.com', currencyCode: 'BDT'};
const permissions = ['read_orders', 'read_all_orders'].map(handle => ({handle}));
const projectedFields = 'id,date_modified_gmt,number,date_created_gmt,total,currency,status';
const order = id => ({id, number:String(id), date_created_gmt:'2020-01-01T01:00:00', date_modified_gmt:'2020-02-02T03:04:05',
  total:'5.00',currency:'BDT',status:'pending',billing:{email:'buyer@example.com',phone:'+8801712345678',address_1:'Private buyer road'}});

function source(rows, transform = rows => rows) {
  const requests = [];
  const fetcher = async (url, options) => {
    const {origin, pathname, searchParams: params} = new URL(url);
    assert.equal(origin, conn.url);
    assert.equal(pathname, '/wp-json/wc/v3/orders');
    assert.equal(options.method, 'GET');
    assert.equal(params.get('orderby'), 'id');
    assert.equal(params.has('modified_after'), false);
    assert.equal(params.has('modified_before'), false);
    const page = +params.get('page'), perPage = +params.get('per_page');
    const fields = params.get('_fields'), include = params.get('include')?.split(',').map(Number);
    const direction = params.get('order');
    if (direction === 'desc') assert.deepEqual([page, perPage, fields, include], [1,1,'id',undefined]);
    else assert.equal(direction, 'asc');
    const request = {page, perPage, fields, include, direction};
    requests.push(request);
    const cohort = transform(rows, {...request, requests});
    const selected = direction === 'desc' ? cohort.toReversed() : include ? cohort.filter(row => include.includes(row.id)) : cohort;
    const pageRows = selected.slice((page - 1) * perPage, page * perPage);
    const body = fields ? pageRows.map(row => Object.fromEntries(fields.split(',').map(key => [key,row[key]]))) : pageRows;
    return new Response(JSON.stringify(body), {headers: {'X-WP-Total': String(selected.length), 'X-WP-TotalPages': String(Math.ceil(selected.length / perPage))}});
  };
  return {fetcher, requests};
}

function native() {
  const requests = [];
  const query = async document => {
    requests.push(document);
    assert.match(document, /^query /, 'No mutation can reach Shopify.');
    assert.match(document, /^query HistoryPermissions/);
    return {shop, currentAppInstallation: {accessScopes: permissions}};
  };
  return {query, requests};
}

const reviewMatched = ({rows}) => rows.map(({id}) => ({id, match: 'matched', order_summary_match: 'matched'}));

test('the order audit accepts compiled GraphQL query shorthand', async () => {
  const admin = native();
  const shorthand = '{shop{myshopifyDomain}}';
  const scopes = await prepareOrderAuditCsv(conn, {
    loadIdentity:null,
    fetcher: source([order(4)]).fetcher,
    query: (document, variables) => document === shorthand ? {shop} : admin.query(document, variables),
    reviewPage: async context => {
      assert.equal((await context.query(shorthand)).shop, shop);
      return reviewMatched(context);
    },
  });
  assert.equal(scopes.counts.matched, 1);
});
function readCsv(files) {
  const csv = files.map(file => file.csv.trimEnd().split('\r\n'));
  const keys = csv[0][0].split(',');
  return csv.flatMap(([header, ...lines]) => {
    assert.deepEqual(header.split(','), keys);
    return lines.map(line => Object.fromEntries(line.split(',').map((value, i) => [keys[i], value.slice(1,-1)])));
  });
}

test('the order audit verifies existing parent-only and retired receipt lines', async () => {
  const list = nodes => ({nodes,pageInfo:{hasNextPage:false}});
  const money = amount => ({shopMoney:{amount,currencyCode:'BDT'}});
  const orderId = 'gid://shopify/Order/401', productId = 'gid://shopify/Product/58';
  const updatedAt = '2026-12-01T09:50:00Z';
  const parent = {id:601,name:'Rose parent',sku:'ROSE',product_id:58,variation_id:0,
    quantity:1,total:'4.50',subtotal:'5.00',subtotal_tax:'0.00',total_tax:'0.00'};
  const retired = {...parent,id:602,name:'Retired shade',sku:'',product_id:88,variation_id:89,total:'9.00',subtotal:'10.00'};
  const ordinary = {...parent,id:603,name:'Linked shade',sku:'LINKED',product_id:88,variation_id:90};
  const woo = {...order(4),customer_id:0,billing:{},status:'completed',total:'13.50',total_tax:'0.00',
    date_paid_gmt:'2020-01-01T01:01:00',date_completed_gmt:'2020-01-01T01:02:00',
    discount_total:'1.50',shipping_total:'0.00',coupon_lines:[{code:'archived-qa',discount:'1.50'}],line_items:[parent,retired]};
  const tag = 'scwoo-'+(await fingerprint([conn.url,'orders',woo.id])).slice(0,48);
  const input = normalizeOrder(woo,tag,'BDT').input;
  const marker = {value:JSON.stringify([conn.url,'woo:58'])};
  const product = {id:productId,handle:'rose',metafield:marker};
  const actual = {id:orderId,updatedAt,tags:[tag],sourceIdentifier:tag,processedAt:input.processedAt,
    closedAt:input.closedAt,customer:null,currencyCode:'BDT',presentmentCurrencyCode:'BDT',
    displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',cancelledAt:null,
    email:null,phone:null,billingAddress:null,shippingAddress:null,customAttributes:input.customAttributes,
    totalPriceSet:money('13.50'),currentTotalPriceSet:money('13.50'),totalTaxSet:money('0.00'),currentTotalTaxSet:money('0.00'),
    totalReceivedSet:money('13.50'),totalRefundedSet:money('0.00'),netPaymentSet:money('13.50'),
    transactions:input.transactions,transactionsCount:{count:1,precision:'EXACT'},refunds:[],lineItems:list([{variant:null},{variant:null}])};
  const receipt = {id:orderId,updatedAt,tags:[tag],sourceIdentifier:tag,
    parentReceipt:{type:'json',jsonValue:{version:1,parent_only_items:[{woo_line:parent,native_product_id:productId,native_variant_id:null,
      source_parent_identity:marker.value,source_current_parent_virtual:false}]}},
    retiredReceipt:{type:'json',jsonValue:{retired_items:[{woo_line:retired,source_catalog_evidence:'parent_wp_post_absent',woo_requires_shipping_recorded:false}]}}};
  const rows = [parent,retired].map((line,index)=>({id:'gid://shopify/LineItem/'+(501+index),title:line.name,sku:line.sku,quantity:1,currentQuantity:1,
    product:index?null:{id:productId,metafield:marker},variant:null,requiresShipping:index===0,
    customAttributes:[...historicalLineProperties({sourceProductId:line.product_id,sourceVariationId:line.variation_id,originalSubtotal:line.subtotal})
      .map(({name:key,value})=>({key,value:key==='WooCommerce variation ID'&&!index?'0':value})),
      {key:'WooCommerce source order item ID',value:String(line.id)}],
    originalTotalSet:money(line.subtotal),discountAllocations:[{allocatedAmountSet:money(index?'1.00':'0.50')}],taxLines:[]}));
  const currentRetiredProduct={id:'gid://shopify/Product/88',handle:'returned',metafield:{value:JSON.stringify([conn.url,'woo:88'])}};
  let mode = 'verified', catalogReads = 0, retiredReads = 0, receiptReads = 0;
  const wooSource = source([woo],orders=>mode.startsWith('retired REST alias')||mode.startsWith('retired variation')?
    orders.map(row=>({...row,line_items:[parent,{...retired,product_id:mode.startsWith('retired variation')?88:0,
      variation_id:0,sku:mode==='retired variation wrong SKU'?'OTHER':mode.startsWith('retired variation')?'CURRENT-PARENT':null,
      subtotal:'10',subtotal_tax:'0',total:'9',total_tax:'0'},...row.line_items.slice(2)]})):orders);
  const fetcher = (url,options) => {
    const {pathname,searchParams} = new URL(url);
    if(mode.startsWith('retired variation')&&pathname.endsWith('/products/88/variations')){
      const include=searchParams.get('include');
      if(mode.startsWith('retired variation mixed')&&include!=='89,90'){
        const primary={id:90,parent_id:88,sku:'LINKED',virtual:false,attributes:[{name:'Shade',option:'Rose'}]};
        const variants=include==='90'?[primary]:[primary,{id:91,parent_id:88,sku:'OTHER',virtual:false,attributes:[]}];
        return Response.json(variants,{headers:{'X-WP-Total':String(variants.length),'X-WP-TotalPages':'1'}});
      }
      assert.equal(searchParams.get('include'),'89,90');
      assert.ok(searchParams.get('include_status').split(',').includes('trash'));
      const variants=[{id:90,parent_id:88,status:'publish'},...(mode==='retired variation returned'?[{id:89,parent_id:88,status:'trash'}]:[])];
      return Response.json(variants,{headers:{'X-WP-Total':String(variants.length),'X-WP-TotalPages':'1'}});
    }
    if(mode==='receipt conflicts with current variant'&&pathname.endsWith('/products/88/variations'))return Response.json([
      {id:89,sku:'MAPPED',virtual:false,attributes:[{name:'Shade',option:'Rose'}]}],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
    if(!pathname.endsWith('/products'))return wooSource.fetcher(url,options);
    const ids = searchParams.get('include').split(',').map(Number);
    const reappeared = mode==='retired returned'||mode==='retired REST alias drift'&&ids.includes(88)&&++retiredReads>1;
    const nowMapped=mode==='receipt conflicts with current variant';
    const catalog = [{id:58,name:'Rose',slug:'rose',sku:'ROSE',type:nowMapped?'simple':'variable',virtual:false},
      ...(nowMapped?[{id:88,name:'Returned',slug:'returned',sku:'',type:'variable',virtual:false}]:[]),
      ...(mode.startsWith('retired variation')?[{id:88,name:'Returned',slug:'returned',sku:'CURRENT-PARENT',type:'variable',virtual:false,variations:[90]}]:[]),
      ...(reappeared?[{id:88,name:'Returned',slug:'returned',sku:'',type:'simple',virtual:false}]:[])];
    const body = catalog.filter(product=>ids.includes(product.id));
    return Response.json(body,{headers:{'X-WP-Total':String(body.length),'X-WP-TotalPages':body.length?'1':'0'}});
  };
  const query = (document,variables) => {
    assert.match(document,/^query /);
    switch (document.match(/^query (\w+)/)[1]) {
      case 'HistoryPermissions': return {shop,currentAppInstallation:{accessScopes:permissions}};
      case 'ProductHandles': return {products:list([product,...(mode==='receipt conflicts with current variant'||mode.startsWith('retired variation')?[currentRetiredProduct]:[]),...(mode==='catalog drift'&&catalogReads++>0?
        [{...product,id:'gid://shopify/Product/585',handle:'rose-copy'}]:[])])};
      case 'OrderDuplicateIdentity': return {orders:list([{id:orderId,tags:[tag],sourceIdentifier:tag}])};
      case 'ImportedOrderMoney': return {order:{...actual,parentReceiptType:{type:'json'},retiredReceiptType:{type:'json'},
        ...(['archived district','detached guest'].includes(mode)?{email:woo.billing.email||null,
          billingAddress:{countryCodeV2:'BD',address1:'Audit address',lastName:'Buyer',city:'Dhaka'},
          wooAddressDistricts:{type:'json',jsonValue:{version:1,addresses:{billing:'BD-13'}}}}:{})}};
      case 'HistoryVariants': return {product:{...(variables.id===productId?product:currentRetiredProduct),hasOnlyDefaultVariant:true,
        variants:list([{id:'gid://shopify/ProductVariant/'+(variables.id===productId?'58':'89'),sku:variables.id===productId?'ROSE':'MAPPED',
          selectedOptions:[{name:'Shade',value:'Rose'}],inventoryItem:{requiresShipping:true}}])}};
      case 'ArchiveOrderReceipts': {
        if(mode==='receipt conflicts with current variant')receiptReads++;
        assert.equal(variables.id,orderId);
        const result=structuredClone(receipt);
        if(mode.startsWith('retired variation'))result.retiredReceipt.jsonValue.retired_items[0].source_catalog_evidence='variant_wp_post_absent';
        if(mode.startsWith('retired variation mixed'))result.retiredReceipt.jsonValue.native_catalog_links=[{
          sourceOrderItemId:603,product:currentRetiredProduct.id,variant:'gid://shopify/ProductVariant/90',
          ...(!mode.includes('legacy')?{wooProductId:88,wooVariantId:90,sku:'LINKED'}:{})}];
        if(mode==='missing receipt')result.retiredReceipt=null;
        if(mode==='changed receipt revision')result.updatedAt='2026-12-01T09:52:00Z';
        if(mode==='receipt drift'&&++receiptReads>1)result.retiredReceipt.jsonValue.retired_items[0].woo_line.sku='replaced';
        if(mode==='duplicate receipt ID')result.retiredReceipt.jsonValue.retired_items.push(result.retiredReceipt.jsonValue.retired_items[0]);
        return {order:result};
      }
      case 'HistoryCustomer': return {customers:list(mode==='detached guest'?[{
        id:'gid://shopify/Customer/90',tags:[],defaultEmailAddress:{emailAddress:woo.billing.email}}]:[])};
      case 'ArchivedReceiptVariant': return {productVariant:{id:variables.id,sku:'LINKED',product:currentRetiredProduct,
        selectedOptions:[{name:'Shade',value:mode==='retired variation mixed changed option'?'Changed':'Rose'}],inventoryItem:{requiresShipping:true}}};
      case 'ImportedOrderLineEvidence': {
        const detail=structuredClone(rows);
        if(mode==='retired REST alias changed product')detail[0].product.id='gid://shopify/Product/581';
        if(mode==='retired variation mixed legacy wrong item ID')detail[2].customAttributes[0].value='605';
        return {order:{id:orderId,updatedAt,sourceIdentifier:tag,tags:[tag],cancelledAt:null,
          parentReceiptType:{type:'json'},retiredReceiptType:{type:'json'},lineItems:list(detail)}};
      }
      case 'OrderLineAudit': {
        const details = structuredClone(rows);
        if(mode==='swapped product')details[0].product.id='gid://shopify/Product/585';
        if(mode==='retired variant')details[1].variant={id:'gid://shopify/ProductVariant/89'};
        if(mode==='retired shipping')details[1].requiresShipping=true;
        if(mode==='erased parent variation')details[0].customAttributes.splice(1,1);
        if(mode==='retired variation mixed legacy wrong item ID')details[2].customAttributes[0].value='605';
        if(mode==='wrong item ID')details[1].customAttributes.at(-1).value='601';
        if(mode==='swapped amount')details.reverse().forEach((line,index)=>{line.discountAllocations=[{allocatedAmountSet:money(index?'1.00':'0.50')}];});
        return {order:{id:orderId,updatedAt,discountCodes:['archived-qa'],shippingLines:list([]),lineItems:list(details)}};
      }
      default: assert.fail('Unexpected operation '+document);
    }
  };
  const audit = async () => readCsv((await prepareOrderAuditCsv(conn,{loadIdentity:null,fetcher,query})).files)[0];
  const exact = await audit();
  assert.equal(exact.match,'matched');
  assert.equal(exact.catalog_source_link_match,'matched');
  assert.equal(exact.line_items_match,'matched');
  mode='retired REST alias';
  assert.equal((await audit()).match,'matched');
  const auditLines=async()=>readCsv((await prepareImportedOrderLineCsv(conn,{query,fetcher,
    loadReferences:async()=>({references:[{shopifyId:orderId,tag,number:woo.id,updatedAt}],count:1,verify:async()=>{}})})).files);
  const details=await auditLines();
  assert.equal(details.length,2);
  assert.deepEqual(details.map(line=>[line.source_product_id,line.source_line_id,line.variant_link,line.catalog_source_link,
    line.historical_catalog_link,line.native_product_id,line.line_money_representation]),[
    ['58','601','not_applicable','matched','parent_only',productId,'native_exact'],
    ['88','602','not_applicable','matched','retired_unlinked','','native_exact'],
  ]);
  mode='retired REST alias changed product';
  const changedProduct=(await auditLines()).find(line=>line.source_line_id==='601');
  assert.equal(changedProduct.variant_link,'conflict');
  assert.equal(changedProduct.catalog_source_link,'review');
  mode='retired variation';
  assert.equal((await audit()).match,'matched');
  assert.deepEqual((await auditLines()).filter(line=>line.historical_catalog_link==='retired_unlinked').map(line=>[
    line.source_product_id,line.source_variation_id,line.line_money_representation]),[['88','89','native_exact']]);
  for(mode of ['retired variation wrong SKU','retired variation returned'])assert.equal((await audit()).match,'review',mode);
  mode='retired REST alias drift';
  assert.equal((await audit()).review_reason,'source_dependency_changed');
  for(mode of ['missing receipt','changed receipt revision','receipt drift','duplicate receipt ID','swapped product','retired variant','retired shipping',
    'erased parent variation','wrong item ID','swapped amount','retired returned','catalog drift']){
    assert.equal((await audit()).match,'review',mode);
  }
  mode='receipt conflicts with current variant';
  receiptReads=0;
  retired.sku='MAPPED';
  rows[0].variant={id:'gid://shopify/ProductVariant/58'};
  rows[1].variant={id:'gid://shopify/ProductVariant/89'};
  rows[1].sku='MAPPED';
  rows[1].requiresShipping=true;
  assert.equal((await audit()).match,'review');
  assert.equal(receiptReads,1);
  mode='archived district';
  woo.billing={country:'BD',address_1:'Audit address',last_name:'Buyer',city:'Dhaka',state:'BD-13'};
  retired.sku='';
  rows[0].variant=null;
  rows[1].variant=null;
  rows[1].sku='';
  rows[1].requiresShipping=false;
  const district=await audit();
  assert.equal(district.billing_address_match,'matched');
  assert.equal(district.match,'matched');
  mode='detached guest';
  woo.billing.email='historical-buyer@example.com';
  const guest=await audit();
  assert.equal(guest.buyer_email_match,'matched');
  assert.equal(guest.customer_link_match,'matched');
  assert.equal(guest.match,'matched');
  mode='retired variation mixed';
  woo.billing={};
  woo.line_items.push(ordinary);
  woo.total='18.00'; woo.discount_total='2.00'; woo.coupon_lines[0].discount='2.00';
  const mixed=normalizeOrder(woo,tag,'BDT').input;
  Object.assign(actual,{totalPriceSet:money('18.00'),currentTotalPriceSet:money('18.00'),totalReceivedSet:money('18.00'),
    netPaymentSet:money('18.00'),transactions:mixed.transactions,customAttributes:mixed.customAttributes});
  rows.push({...rows[0],id:'gid://shopify/LineItem/503',title:ordinary.name,sku:ordinary.sku,product:currentRetiredProduct,
    variant:{id:'gid://shopify/ProductVariant/90'},customAttributes:[
      {key:'WooCommerce source order item ID',value:'603'},{key:'WooCommerce product ID',value:'88'},
      {key:'WooCommerce variation ID',value:'90'},{key:'Original subtotal',value:'5.00'},
    ]});
  assert.equal((await audit()).match,'matched');
  const linked=(await auditLines()).find(line=>line.source_line_id==='603');
  assert.equal(linked.variant_link,'matched');
  assert.equal(linked.native_variant_id,'gid://shopify/ProductVariant/90');
  mode='retired variation mixed changed option';
  assert.equal((await audit()).match,'review');
  assert.equal((await auditLines()).find(line=>line.source_line_id==='603').variant_link,'unverified');
  mode='retired variation mixed legacy';
  assert.equal((await audit()).match,'matched');
  assert.equal((await auditLines()).find(line=>line.source_line_id==='603').variant_link,'matched');
  mode='retired variation mixed legacy wrong item ID';
  assert.equal((await audit()).match,'review');
  assert.equal((await auditLines()).find(line=>line.source_line_id==='603').variant_link,'unverified');
});

test('exact source order audit projects only the selected Woo IDs and verifies native Shopify evidence', async () => {
  const woo = source([
    {...order(4),customer_id:9238701},order(8),{...order(12),customer_id:0},order(16),
  ]);
  const destination = {...shop,id:'gid://shopify/Shop/12'};
  const installation = {id:'gid://shopify/AppInstallation/3',accessScopes:permissions};
  const hash = await fingerprint([conn.url,'orders',4]);
  const money = {amount:'1.00',currencyCode:'BDT'}, stamp = '2020-01-01T01:00:00Z';
  const owner = {id:'gid://shopify/Order/200',name:'#200',updatedAt:stamp,processedAt:stamp,
    sourceIdentifier:'scwoo-'+hash.slice(0,48),tags:[],
    totalPriceSet:{shopMoney:money,presentmentMoney:money},currentTotalPriceSet:{shopMoney:money,presentmentMoney:money}};
  let indexPages = 0;
  const query = async document => {
    assert.match(document,/^query /);
    if (document.startsWith('query HistoryPermissions')) return {shop:destination,currentAppInstallation:installation};
    if (document.startsWith('query StoreCloneOrderIndexCount')) return {shop:destination,currentAppInstallation:installation,
      ordersCount:{count:1,precision:'EXACT'}};
    assert.match(document,/^query StoreCloneOrderIndexPage/);
    indexPages++;
    return {shop:destination,orders:{nodes:[owner],pageInfo:{hasNextPage:false}}};
  };
  const result = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:[12,4],expectedDomain:shop.myshopifyDomain,query,fetcher:woo.fetcher,
    reviewPage:({rows})=>{
      assert.deepEqual(rows.map(row=>row.id),[4]);
      return rows.map(({id,billing})=>({id,destinationId:owner.id,match:'matched',buyer_email_match:'matched',
        billing_address_match:'matched',private_phone:billing.phone}));
    }});
  assert.deepEqual(result.sourceSelection,{requested:2});
  assert.deepEqual(result.counts,{source:2,audited:2,matched:1,review:0,missing:1,ambiguous:0});
  assert.deepEqual(result.coverage,{details:1,indexedMissing:1,sourceVerified:2,sourceChanged:0,sourceUnrechecked:0,complete:true});
  assert.equal(indexPages,2);
  assert.deepEqual(woo.requests.map(({include,fields})=>[include,fields]),[
    [[4,12],projectedFields],[[4],null],[[12],null],[[4,12],projectedFields],[[4,12],null],
  ]);
  assert.match(result.files[0].name,/^storeclone-exact-source-order-audit-1\.csv$/);
  assert.deepEqual(readCsv(result.files).map(row=>[row.source_order_id,row.match,row.buyer_email_match,row.billing_address_match,row.source_customer_type]),[
    ['4','matched','matched','matched','registered'],['12','missing','','','guest'],
  ]);
  assert.doesNotMatch(result.files[0].csv,/buyer@example\.com|Private buyer road|1712345678|9238701/);
});

test('order audit uses verified saved roles for exact registered buyers with ambiguous phone search', async () => {
  const list = nodes=>({nodes,pageInfo:{hasNextPage:false}});
  const money = amount=>({shopMoney:{amount,currencyCode:'BDT'}});
  const id='gid://shopify/Customer/19', orderId='gid://shopify/Order/4', updatedAt='2026-12-01T09:50:00Z';
  const tag='scwoo-'+(await fingerprint([conn.url,'orders',4])).slice(0,48);
  const buyerTag='scwoo-'+(await fingerprint([conn.url,'customers',19])).slice(0,48);
  const line={id:81,name:'Archive item',sku:'',product_id:0,variation_id:0,quantity:1,subtotal:'5.00',total:'5.00',total_tax:'0.00'};
  const phone='+8801812345678', email='archive-buyer@example.com';
  const source={...order(4),customer_id:19,status:'completed',date_paid_gmt:'2020-01-01T01:01:00',date_completed_gmt:'2020-01-01T01:02:00',
    billing:{first_name:'Archive',last_name:'Buyer',phone,email,country:'BD',address_1:'Bill address',city:'Dhaka'},
    shipping:{first_name:'Archive',last_name:'Buyer',country:'BD',address_1:'Ship address',city:'Dhaka'},
    line_items:[line],total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00'};
  const input=normalizeOrder(source,tag,'BDT').input;
  const saved={id:'gid://shopify/MailingAddress/91?model_name=CustomerAddress',address1:'Account address',city:'Dhaka',countryCodeV2:'BD',phone};
  const buyer={id,tags:[buyerTag],defaultEmailAddress:{emailAddress:email},defaultPhoneNumber:null,addressesV2:list([saved]),
    sourceId:{type:'id',value:'19'},savedPhoneRoles:{type:'json',jsonValue:{version:1,addresses:[['billing',await sha256(utf8(addressKey(saved)))]]}}};
  const actual={id:orderId,updatedAt,tags:[tag],sourceIdentifier:tag,processedAt:input.processedAt,closedAt:input.closedAt,
    customer:{id},currencyCode:'BDT',presentmentCurrencyCode:'BDT',displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',
    cancelledAt:null,email,phone,billingAddress:input.billingAddress,shippingAddress:input.shippingAddress,customAttributes:input.customAttributes,
    totalPriceSet:money('5.00'),currentTotalPriceSet:money('5.00'),totalTaxSet:money('0.00'),currentTotalTaxSet:money('0.00'),
    totalReceivedSet:money('5.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('5.00'),
    transactions:input.transactions,transactionsCount:{count:1,precision:'EXACT'},refunds:[],lineItems:list([{variant:null}])};
  let conflictingPhone=false, dualMarker=true, addressReads=0;
  const query=(document,variables)=>{
    assert.match(document,/^query /);
    switch(document.match(/^query (\w+)/)[1]){
      case 'ProductHandles': return {products:list([])};
      case 'OrderDuplicateIdentity': return {orders:list([{id:orderId,sourceIdentifier:tag,tags:[tag]}])};
      case 'ImportedOrderMoney': return {order:{...actual,tags:dualMarker?[tag]:[]}};
      case 'OrderLineAudit': return {order:{id:orderId,updatedAt,discountCodes:[],shippingLines:list([]),lineItems:list([{
        title:line.name,quantity:1,currentQuantity:1,variant:null,originalTotalSet:money('5.00'),discountAllocations:[],taxLines:[],
        customAttributes:historicalLineProperties({originalSubtotal:'5.00'}).map(({name:key,value})=>({key,value})),
      }])}};
      case 'HistoryCustomer': return {customers:list([buyer,{id:'gid://shopify/Customer/90',tags:[]}])};
      case 'ExactHistoricalRegisteredContacts':
        addressReads++;
        assert.equal(variables.sourceId,'19');
        return {sourceOwner:buyer,tagOwners:list([{id}]),emailOwner:{id},billingOwner:conflictingPhone?{id:'gid://shopify/Customer/90'}:null};
      default: assert.fail('Unexpected audit operation '+document);
    }
  };
  const read=async()=>assert.fail('No Woo dependencies are needed for this fixture');
  const scope={rows:[source],origin:conn.url,shop,read,query,stop:()=>false};
  const [preview]=await preflightMissingHistoricalOrders(scope);
  assert.equal(preview.customer_link_preflight,'passed');
  const audit=createHistoricalOrderReviewer(query);
  const [verified]=await audit(scope);
  assert.equal(verified.match,'matched');
  assert.equal(verified.customer_source_link_match,'matched');
  conflictingPhone=true;
  assert.equal((await preflightMissingHistoricalOrders(scope))[0].customer_link_preflight,'review');
  assert.equal((await audit(scope))[0].customer_link_match,'review');
  conflictingPhone=false;
  dualMarker=false;
  const before=addressReads;
  assert.equal((await audit(scope))[0].customer_link_match,'review');
  assert.equal(addressReads,before);
});

test('exact missing orders preflight actual links while keeping identity and unsupported data independent', async () => {
  const line = {name:'Exact item',sku:'SKU-59',product_id:58,variation_id:59,quantity:1,total:'5.00',subtotal:'5.00',total_tax:'0.00'};
  const guestLine = {...line,product_id:0,variation_id:0};
  const drafts = [4,8,12,16].map(id=>({...order(id),customer_id:0,billing:{},line_items:[guestLine],total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00'}));
  Object.assign(drafts[0],{customer_id:7,line_items:[line],billing:{...order(4).billing,first_name:'Private',last_name:'Buyer',city:'Dhaka',country:'BD'}});
  drafts[2].refunds=[{id:21,total:'-1.00'}];
  Object.assign(drafts[3],{discount_total:'1.00',line_items:[{...guestLine,subtotal:'6.00'}],coupon_lines:[{code:'Private coupon code',discount:'1.00'}]});
  const customerId = 'gid://shopify/Customer/70', productId = 'gid://shopify/Product/58', variantId = 'gid://shopify/ProductVariant/59';
  const customerTag = 'scwoo-'+(await fingerprint([conn.url,'customers',7])).slice(0,48);
  const marker = {value:JSON.stringify([conn.url,'woo:58'])}, list = nodes => ({nodes,pageInfo:{hasNextPage:false}});
  const customer = {id:customerId,firstName:'Private',lastName:'Buyer',tags:[customerTag],addressesV2:list([])};
  let requiresShipping = true;
  const query = async (document,variables) => {
    assert.match(document,/^query /);
    switch (document.match(/^query (\w+)/)[1]) {
      case 'HistoryPermissions': return native().query(document);
      case 'ProductHandles': return {products:list([{id:productId,handle:'exact-item',metafield:marker}])};
      case 'HistoryVariants':
        assert.equal(variables.id,productId);
        return {product:{id:productId,metafield:marker,variants:list([{id:variantId,sku:line.sku,
          selectedOptions:[{name:'Finish',value:'Matte'}],inventoryItem:{requiresShipping}}])}};
      case 'HistoryCustomer':
        assert.ok(variables.q.includes(customerTag));
        return {customers:list([customer])};
      case 'MergeCustomer':
        assert.equal(variables.id,customerId);
        return {customer};
      default: assert.fail('Unexpected audit operation '+document);
    }
  };
  const loadIdentity=async()=>({hasCandidate:()=>false,verify:async()=>{}});
  const fields = ['source_normalization_preflight','catalog_link_preflight','customer_link_preflight','refund_preflight','discount_preflight'];
  for (const [drift, conflictingShipping] of [[false,false],[false,true],[true,true]]) {
    requiresShipping = !conflictingShipping;
    const woo = source(drafts);
    let variations = 0;
    const fetcher = (url,options) => {
      if (!new URL(url).pathname.endsWith('/products/58/variations')) return woo.fetcher(url,options);
      assert.equal(options.method,'GET');
      const option = ++variations > 1 && drift ? 'Changed' : 'Matte';
      return Response.json([{id:59,sku:line.sku,virtual:false,attributes:[{name:'Finish',option}]}],
        {headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
    };
    const value = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:[4,8,12,16],fetcher,query,loadIdentity});
    assert.equal(value.coverage.complete,true);
    assert.equal(value.counts.missing,4);
    assert.equal(variations,2);
    const records = readCsv(value.files);
    assert.deepEqual(records.map(record=>fields.map(key=>record[key])),[
      drift ? Array(5).fill('unverified') : ['passed',conflictingShipping?'review':'passed','passed','passed','passed'],
      ['passed','not_applicable','guest','passed','passed'],
      ['review','unverified','unverified','review','unverified'],
      ['passed','not_applicable','guest','passed','review'],
    ]);
    assert.deepEqual(records.map(record=>record.source_normalization_reason),['','','unsupported_status_or_refunds','']);
    assert.deepEqual(records.map(record=>[
      record.catalog_mapping_issue,record.catalog_source_product_id,record.catalog_source_variation_id,record.catalog_mapping_match,
    ]),[
      conflictingShipping&&!drift ? ['shipping_requirement_conflict','58','59',''] : ['', '', '', ''],
      ['', '', '', ''], ['', '', '', ''], ['', '', '', ''],
    ]);
    assert.ok(records.every(row=>row.match==='missing'));
    assert.deepEqual(woo.requests.map(({include})=>include),Array.from({length:4},()=>[4,8,12,16]));
    assert.doesNotMatch(value.files[0].csv,/Private|buyer@example\.com|1712345678|gid:\/\//);
  }
});

test('exact missing orders export verified registered customer hold reasons and Woo IDs only', async () => {
  const modes = ['missing','contact','multiple','conflict','profile','unreadable','drift','matched','guest','invalid','withheld'];
  const billing = {...order(4).billing,first_name:'Private',last_name:'Buyer',city:'Dhaka',country:'BD'};
  const line = {name:'Exact item',product_id:0,variation_id:0,quantity:1,total:'5.00',subtotal:'5.00',total_tax:'0.00'};
  const rows = modes.map((mode,i)=>({...order(4*(i+1)),customer_id:mode==='guest'?0:71+i,
    billing:mode==='guest'?{}:billing,line_items:[line],total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
    ...(mode==='invalid'?{fee_lines:[{id:1}]}:{})}));
  const tags = await Promise.all(rows.map(async row=>'scwoo-'+(await fingerprint([conn.url,'customers',row.customer_id])).slice(0,48)));
  const lookupReads = [], profileReads = [];
  const list = nodes => ({nodes,pageInfo:{hasNextPage:false}});
  const customer = {id:'gid://shopify/Customer/70',firstName:'Private',lastName:'Buyer',
    tags:[],defaultEmailAddress:{emailAddress:billing.email},defaultPhoneNumber:{phoneNumber:billing.phone}};
  const query = async (document,variables) => {
    assert.match(document,/^query /);
    if(document.startsWith('query HistoryPermissions')) return native().query(document);
    if(document.startsWith('query HistoryCustomer')){
      const index = tags.findIndex(tag=>variables.q.includes(tag)), mode=modes[index];
      lookupReads.push(mode);
      if(mode==='unreadable') throw Error('Private raw read error '+billing.email);
      if(mode==='missing'||mode==='drift') return {customers:list([])};
      const owner={...customer,id:'gid://shopify/Customer/'+(70+index),tags:mode==='contact'?[]:[mode==='conflict'?tags[0]:tags[index]]};
      if(mode==='withheld')delete owner.tags;
      return {customers:list(mode==='multiple'?[owner,customer]:[owner])};
    }
    assert.match(document,/^query MergeCustomer/);
    const index=Number(variables.id.split('/').at(-1))-70;
    profileReads.push(modes[index]);
    return {customer:{...customer,id:variables.id,tags:[tags[index]],addressesV2:modes[index]==='profile'?
      {nodes:[],pageInfo:{hasNextPage:true}}:list([])}};
  };
  const woo = source(rows,(rows,{fields,requests})=>!fields&&requests.filter(row=>!row.fields).length===2
    ? rows.map((row,i)=>modes[i]==='drift'?{...row,customer_id:999}:row) : rows);
  const result = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:rows.map(row=>row.id),fetcher:woo.fetcher,query,
    loadIdentity:async()=>({hasCandidate:()=>false,verify:async()=>{}})});
  const csv = result.files[0].csv, records=readCsv(result.files);
  assert.deepEqual(csv.split('\r\n',1)[0].split(',').slice(-2),['customer_link_issue','source_customer_id']);
  assert.deepEqual(records.map(row=>[row.customer_link_preflight,row.customer_link_issue,row.source_customer_id]),[
    ['review','owner_missing','71'],['review','source_marker_missing','72'],['review','owner_conflict','73'],
    ['review','owner_conflict','74'],['review','profile_unverified','75'],['review','lookup_unverified','76'],
    ['','',''],['passed','',''],['guest','',''],['unverified','',''],['review','lookup_unverified','81'],
  ]);
  assert.equal(records[6].review_reason,'source_changed');
  assert.deepEqual(lookupReads,[...modes.slice(0,8),'withheld']);
  assert.deepEqual(profileReads,['profile','matched']);
  assert.doesNotMatch(csv,/Private|buyer@example\.com|1712345678|scwoo-|gid:\/\/|"999"/);
});

test('exact normalization reasons clear on source drift and classify unexpected failures without raw error output', async () => {
  const unsupported = {...order(4),status:'cancelled'};
  const fees = {...order(8),fee_lines:[{name:'Private fee line'}]};
  const malformed = {...order(12),billing:{},total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
    line_items:[null],customer_note:'Private unusual record'};
  const woo = source([unsupported,fees,malformed],(rows,{fields,requests})=>!fields&&requests.filter(row=>!row.fields).length===2
    ? [{...rows[0],customer_note:'Changed after normalization'},rows[1],rows[2]] : rows);
  const result = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:[4,8,12],fetcher:woo.fetcher,query:native().query,
    loadIdentity:async()=>({hasCandidate:()=>false,verify:async()=>{}})});
  assert.deepEqual(readCsv(result.files).map(row=>[row.match,row.review_reason,row.source_normalization_preflight,row.source_normalization_reason]),[
    ['review','source_changed','',''],
    ['missing','','review','unsupported_order_fees'],
    ['missing','','review','unclassified'],
  ]);
  assert.doesNotMatch(result.files[0].csv,/Private|Changed after normalization|Cannot read properties|Manually reconcile/);
});

test('exact aggregate failures report independent and combined cents-check categories without money values', async () => {
  const line = {name:'Private product',product_id:0,variation_id:0,quantity:1,total:'5.00',subtotal:'5.00',total_tax:'0.00'};
  const drafts = [
    {shipping_total:'1.75'}, {discount_total:'2.50'}, {total_tax:'3.75'}, {total:'7.50'},
    {shipping_total:'1.75',discount_total:'2.50',total_tax:'3.75',total:'7.50'}, {shipping_total:'1.75'},
    {}, {total_tax:'invalid private amount'},
  ].map((patch,i)=>({...order(4*(i+1)),customer_id:0,billing:{},line_items:[line],total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',...patch}));
  const woo = source(drafts,(rows,{fields,requests})=>!fields&&requests.filter(row=>!row.fields).length===2
    ? rows.map(row=>row.id===24 ? {...row,customer_note:'Private source changed'} : row) : rows);
  const result = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:drafts.map(row=>row.id),fetcher:woo.fetcher,query:native().query,
    loadIdentity:async()=>({hasCandidate:()=>false,verify:async()=>{}})});
  const records = readCsv(result.files);
  assert.deepEqual(records.map(row=>[row.match,row.review_reason,row.source_normalization_preflight,row.source_normalization_reason,row.source_total_discrepancies]),[
    ['missing','','review','unreconciled_order_totals','shipping_total_mismatch'],
    ['missing','','review','unreconciled_order_totals','discount_total_mismatch'],
    ['missing','','review','unreconciled_order_totals','tax_total_mismatch'],
    ['missing','','review','unreconciled_order_totals','grand_total_mismatch'],
    ['missing','','review','unreconciled_order_totals','shipping_total_mismatch|discount_total_mismatch|tax_total_mismatch|grand_total_mismatch'],
    ['review','source_changed','','',''],
    ['missing','','passed','',''],
    ['missing','','review','unsupported_money_precision',''],
  ]);
  assert.doesNotMatch(result.files[0].csv,/Private|invalid private|1\.75|2\.50|3\.75|7\.50|5\.00/);
});

test('exact normalization reasons hold ambiguous localized errors as unclassified', async () => {
  const {i18n} = globalThis.shopify, translate = i18n.translate;
  const collision = 'Private collision text';
  i18n.translate = (key,...args)=>['z59','z5b'].includes(key) ? collision : translate(key,...args);
  try {
    const woo = source([{...order(4),status:'cancelled'}]);
    const result = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:[4],fetcher:woo.fetcher,query:native().query,
      loadIdentity:async()=>({hasCandidate:()=>false,verify:async()=>{}})});
    assert.equal(readCsv(result.files)[0].source_normalization_reason,'unclassified');
    assert.ok(!result.files[0].csv.includes(collision));
  } finally { i18n.translate=translate; }
});

test('exact source order audit requires valid IDs, complete source projections and a verifiable destination index', async () => {
  const unexpected = ()=>assert.fail('Invalid IDs must stop before any request.');
  for (const sourceIds of [undefined,[],[4,4],[0],['4'],Array(1),Array.from({length:101},(_,i)=>i+1)]) {
    await assert.rejects(prepareExactSourceOrderAuditCsv(conn,{sourceIds,query:unexpected,fetcher:unexpected}),/1 to 100 different/);
  }
  for (const rows of [[order(4)],[order(4),{...order(8),date_modified_gmt:'2020-02-30T03:04:05'}],
    [order(4),{...order(8),total:5}]]) {
    const woo = source(rows);
    await assert.rejects(prepareExactSourceOrderAuditCsv(conn,{sourceIds:[4,8],fetcher:woo.fetcher,query:native().query,
      loadIdentity:()=>assert.fail('An incomplete source projection must stop before the index read.')}),{code:'SOURCE_CHANGED'});
    assert.deepEqual(woo.requests.map(({include})=>include),[[4,8]]);
  }
  await assert.rejects(prepareExactSourceOrderAuditCsv(conn,{sourceIds:[4],fetcher:source([order(4)]).fetcher,query:native().query,
    loadIdentity:async()=>({hasCandidate:()=>false})}),/verifiable Shopify identity/);
});

test('exact source order audit clears stale field verdicts and verifies the remaining selected records', async () => {
  const woo = source([{...order(4),customer_id:0},{...order(8),customer_id:'42'}],(rows,{fields,requests})=>
    fields===projectedFields&&requests.filter(row=>row.fields===projectedFields).length===2
      ? [{...rows[0],date_modified_gmt:'2020-02-02T03:04:06'},rows[1]] : rows);
  const result = await prepareExactSourceOrderAuditCsv(conn,{sourceIds:[4,8],fetcher:woo.fetcher,query:native().query,
    loadIdentity:async()=>({hasCandidate:()=>true,verify:async()=>{}}),reviewPage:reviewMatched});
  assert.deepEqual(result.coverage,{details:1,indexedMissing:0,sourceVerified:1,sourceChanged:1,sourceUnrechecked:0,complete:false});
  assert.deepEqual(readCsv(result.files).map(row=>[row.source_order_id,row.match,row.review_reason,row.order_summary_match,row.source_customer_type]),[
    ['4','review','source_changed','',''],['8','matched','','matched','unverified'],
  ]);
  assert.deepEqual(woo.requests.map(({include})=>include),[[4,8],[4,8],[4,8],[8]]);
});

test('read-only order audit pins every source ID, exports fixed verdicts, and excludes private fields', async () => {
  const orders = Array.from({length: 101}, (_, i) => order(4 * (i + 1)));
  orders[4].date_modified_gmt = '2020-02-30T03:04:05';
  const woo = source(orders), admin = native(), progress = [];
  const reviewPage = ({rows}) => rows.map(({id, billing}) => ({
    id,
    match: id === 8 ? 'missing' : id === 12 ? 'ambiguous' : id === 16 ? 'review' : 'matched',
    reason: id === 16 ? 'invalid_source' : billing.email,
    order_summary_match: id === 16 ? '' : id === 24 ? billing.address_1 : 'matched',
    buyer_email_match: id === 28 ? 'missing' : '',
    private_phone: billing.phone,
  }));
  const result = await prepareOrderAuditCsv(conn, {loadIdentity:null, fetcher:woo.fetcher, query:admin.query, reviewPage, maxBytes:4_096, progress:part=>progress.push(part)});
  assert.deepEqual(result.counts, {source: 101, audited: 101, matched: 95, review: 4, missing: 1, ambiguous: 1});
  assert.deepEqual(result.coverage,{details:100,indexedMissing:0,sourceVerified:100,sourceChanged:0,sourceUnrechecked:1,complete:false});
  assert.equal(result.shop, shop);
  assert.match(result.sourceFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(admin.requests.length, 2);
  assert.deepEqual(woo.requests.filter(row=>!row.include).map(({direction,page,perPage,fields}) => [direction,page,perPage,fields]), [
    ['desc',1,1,'id'], ['asc',1,100,projectedFields], ['asc',2,100,projectedFields], ['asc',2,100,'id'],
  ]);
  assert.deepEqual(woo.requests.filter(row=>row.include).map(({page,perPage,fields,include}) => [page,perPage,fields,include.length]), [
    [1,100,null,100], [1,1,null,1], [1,100,projectedFields,100], [1,1,projectedFields,1], [1,100,null,100], [1,1,null,1],
  ]);
  assert.deepEqual(woo.requests.filter(request => request.include&&request.fields).flatMap(request => request.include), orders.map(row => row.id));
  assert.ok(result.files.length > 1);
  assert.ok(result.files.every(file => file.bytes === Buffer.byteLength(file.csv) && file.bytes <= 4096));
  const records = readCsv(result.files);
  assert.equal(records[0].source_normalization_preflight,undefined);
  assert.equal(records[0].source_normalization_reason,undefined);
  assert.equal(records[0].source_total_discrepancies,undefined);
  assert.deepEqual(records.map(row => Number(row.source_order_id)), orders.map(row => row.id));
  assert.equal(records[0].source_order_hash, await fingerprint([conn.url,'orders',4]));
  assert.equal(records[0].order_summary_match, 'matched');
  assert.equal(records[3].review_reason, 'invalid_source');
  assert.equal(records[4].review_reason, 'unverifiable_revision');
  assert.equal(records[4].order_summary_match, '');
  assert.equal(records[5].order_summary_match, 'review');
  assert.equal(records[6].buyer_email_match, 'missing');
  assert.doesNotMatch(result.files.map(file => file.csv).join(''), /buyer@example\.com|Private buyer road|1712345678/);
  assert.deepEqual(progress.at(-1), {phase:'verify',done:101,total:101});
});

test('the starting order cohort survives appends across the census page boundary', async () => {
  for (const sourceCount of [101,100]) {
    const orders = Array.from({length:sourceCount},(_,i)=>order(2*(i+1)));
    const grown = [...orders,...Array.from({length:100},(_,i)=>order(2*(sourceCount+i+1)))];
    const woo = source(orders,(rows,{direction,page,fields,include})=>
      direction === 'desc' || !include && page === 1 && fields === projectedFields ? rows : grown);
    const loadIdentity=async()=>({hasCandidate:()=>false,verify:async()=>{}});
    const result=await prepareOrderAuditCsv(conn,{fetcher:woo.fetcher,query:native().query,loadIdentity});
    const startingIds = orders.map(row=>row.id);
    assert.deepEqual(readCsv(result.files).map(row=>Number(row.source_order_id)),startingIds);
    assert.deepEqual(woo.requests.flatMap(row=>row.include??[]),startingIds);
    assert.equal(result.counts.source,sourceCount);
    assert.equal(result.coverage.complete,true);
    assert.equal(result.coverage.sourceVerified,sourceCount);
    assert.deepEqual(woo.requests.filter(row=>!row.include&&row.direction==='asc').map(row=>row.page),sourceCount===100?[1,1]:[1,2,2]);
  }
});

test('the starting order cohort rejects a deletion masked by an equal-count append', async () => {
  const orders = Array.from({length:101},(_,i)=>order(2*(i+1)));
  const replacement = [...orders.slice(1),order(204)];
  const woo = source(orders,(rows,{direction})=>direction==='desc'?rows:replacement);
  const loadIdentity=async()=>assert.fail('An unstable starting census must stop before Shopify identity checks.');
  await assert.rejects(prepareOrderAuditCsv(conn,{fetcher:woo.fetcher,query:native().query,loadIdentity}),{code:'SOURCE_CHANGED'});
});

test('the starting order cohort rejects a lower-ID insert before the final boundary check', async () => {
  const orders = Array.from({length:101},(_,i)=>order(2*(i+1)));
  const grown = [order(1),...orders];
  const woo = source(orders,(rows,{direction,fields})=>direction==='asc'&&fields==='id'?grown:rows);
  const loadIdentity=async()=>({hasCandidate:()=>false,verify:async()=>{}});
  await assert.rejects(prepareOrderAuditCsv(conn,{fetcher:woo.fetcher,query:native().query,loadIdentity}),{code:'SOURCE_CHANGED'});
});

test('catalog diagnostics export only allowed codes and positive Woo IDs', async () => {
  const reviewPage = ({rows}) => rows.map(({id,billing}) => ({id,match:'review',
    catalog_mapping_match:'review',
    catalog_mapping_issue:id===8?billing.email:'source_variant_unverified',
    catalog_source_product_id:id===4?58:'=2+2',
    catalog_source_variation_id:id===4?59:-1,
  }));
  const result=await prepareOrderAuditCsv(conn,{
    loadIdentity:null,fetcher:source([order(4),order(8),order(12)]).fetcher,query:native().query,reviewPage,
  });
  const keys=['catalog_mapping_issue','catalog_source_product_id','catalog_source_variation_id'];
  assert.deepEqual(readCsv(result.files).map(row=>keys.map(key=>row[key])),[
    ['source_variant_unverified','58','59'],['','',''],['source_variant_unverified','',''],
  ]);
  assert.doesNotMatch(result.files.map(file=>file.csv).join(''),/buyer@example\.com|=2\+2/);
});

test('the indexed audit bounds Woo paging and fetches only exact candidates and inconclusive rows', async () => {
  const orders = Array.from({length:601},(_,i)=>order((i+1)*2));
  orders[2].status = 'custom-status';
  orders[3].number = null;
  orders[4].date_modified_gmt = null;
  const woo = source(orders), calls = [], reviewIds = [];
  const detailIds = [6,8,10,202,1202];
  let inFlight=0, peak=0, censusVerified=false;
  const fetcher = async (...args) => {
    peak=Math.max(peak,++inFlight);
    try {
      await new Promise(resolve=>setImmediate(resolve));
      return await woo.fetcher(...args);
    } finally {inFlight--;}
  };
  const loadIdentity = async ({origin,shop:target,query,progress}) => {
    assert.equal(origin,conn.url);
    assert.equal(target,shop);
    assert.equal((await query('query HistoryPermissions {shop{myshopifyDomain}}')).shop,shop);
    progress(3,3);
    return {
      async hasCandidate(row,hash){
        assert.match(hash,/^[a-f0-9]{64}$/);
        assert.equal(row.number,String(row.id));
        assert.equal(row.date_created_gmt,orders[0].date_created_gmt);
        assert.equal(row.total,'5.00');
        assert.equal(row.currency,'BDT');
        assert.equal(row.billing,undefined);
        calls.push(row.id);
        return detailIds.includes(row.id);
      },
      async verify(){
        assert.equal(woo.requests.filter(row=>row.fields===projectedFields).length,14);
        censusVerified=true;
      },
    };
  };
  const reviewPage = ({rows}) => rows.map(row => {
    reviewIds.push(row.id);
    return {id:row.id,match:row.id===6?'review':'matched',...(row.id===6?{reason:'invalid_source'}:{order_summary_match:'matched'})};
  });
  const result = await prepareOrderAuditCsv(conn,{fetcher,query:native().query,loadIdentity,reviewPage});
  assert.equal(peak,4);
  assert.equal(inFlight,0);
  assert.equal(censusVerified,true);
  assert.equal(calls.length,598);
  assert.deepEqual(reviewIds,detailIds);
  const rechecked=woo.requests.filter(row=>row.include&&row.fields).flatMap(row=>row.include);
  assert.deepEqual(rechecked,orders.map(row=>row.id));
  assert.deepEqual(woo.requests.filter(row=>row.include&&!row.fields).map(row=>row.include),[detailIds,[6,8,10],[202],[1202]]);
  assert.deepEqual(result.coverage,{details:4,indexedMissing:596,sourceVerified:600,sourceChanged:0,sourceUnrechecked:1,complete:false});
  assert.deepEqual(result.counts,{source:601,audited:601,matched:3,review:2,missing:596,ambiguous:0});
  const records = readCsv(result.files);
  assert.deepEqual(records.map(row=>Number(row.source_order_id)),orders.map(row=>row.id));
  assert.equal(records[0].match,'missing');
  assert.equal(records[0].order_summary_match,'');
  assert.equal(records[2].review_reason,'invalid_source');
  assert.equal(records[4].review_reason,'unverifiable_revision');
});

test('changes to indexed Shopify identity evidence block CSV release', async () => {
  const row=order(4), woo=source([row]);
  const loadIdentity=async()=>({
    async classify(value){return {hash:await fingerprint([conn.url,'orders',value.id]),candidate:false};},
    async verify(){throw Error('The Shopify historical order evidence changed.');},
  });
  await assert.rejects(prepareOrderAuditCsv(conn,{
    fetcher:woo.fetcher,query:native().query,loadIdentity,reviewPage:()=>assert.fail('An indexed absence needs no full source read.'),
  }),/Shopify.*changed/);
  assert.deepEqual(woo.requests.map(row=>row.fields),['id',projectedFields,'id',projectedFields]);
});

test('a proven Shopify marker with conflicting order detail stays in review', async () => {
  const rows = [4,8,12,16,20].map(order);
  const indexedShop = {...shop,id:'gid://shopify/Shop/12'};
  const stamp = '2020-01-01T01:00:00Z';
  const gid = id => 'gid://shopify/Order/'+id;
  const money = {amount:'1.00',currencyCode:'BDT'};
  const price = {shopMoney:money,presentmentMoney:money};
  const indexed = await Promise.all([[100,4],[101,8],[102,12],[103,12],[104,16]].map(async ([nativeId,wooId]) => ({
    id:gid(nativeId),name:'#'+nativeId,updatedAt:stamp,processedAt:stamp,
    sourceIdentifier:'scwoo-'+(await fingerprint([conn.url,'orders',wooId])).slice(0,48),tags:[],
    totalPriceSet:price,currentTotalPriceSet:price,
  })));
  const admin = native(), calls = [], reviewed = [];
  const query = (document,variables) => {
    assert.match(document,/^query /);
    if (document.startsWith('query HistoryPermissions')) return admin.query(document);
    calls.push(document);
    if (document.startsWith('query StoreCloneOrderIndexCount')) return {
      shop:indexedShop,ordersCount:{count:indexed.length,precision:'EXACT'},
      currentAppInstallation:{id:'gid://shopify/AppInstallation/3',accessScopes:permissions},
    };
    assert.match(document,/^query StoreCloneOrderIndexPage/);
    assert.deepEqual(variables,{first:250,after:null});
    return {shop:indexedShop,orders:{nodes:indexed,pageInfo:{hasNextPage:false}}};
  };
  const reviewPage = ({rows}) => rows.map(({id}) => {
    reviewed.push(id);
    if (id===4) return {id,match:'missing'};
    return {id,match:'matched',destinationId:gid(id===8?999:id===12?102:104),order_summary_match:'matched',buyer_email_match:'matched'};
  });
  const result = await prepareOrderAuditCsv(conn,{fetcher:source(rows).fetcher,query,reviewPage});
  assert.equal(calls.filter(document=>document.startsWith('query StoreCloneOrderIndexPage')).length,2);
  assert.ok(reviewed.includes(4)&&reviewed.includes(8)&&reviewed.includes(16)&&!reviewed.includes(20));
  assert.deepEqual(result.counts,{source:5,audited:5,matched:1,review:3,missing:1,ambiguous:0});
  assert.deepEqual(readCsv(result.files).map(row=>[row.source_order_id,row.match,row.review_reason,row.order_summary_match,row.buyer_email_match]),[
    ['4','review','destination_reference_mismatch','',''],
    ['8','review','destination_reference_mismatch','',''],
    ['12','review','destination_reference_mismatch','',''],
    ['16','matched','','matched','matched'],
    ['20','missing','','',''],
  ]);
});

async function importedReference(shopifyNumber, number, origin=conn.url){
  return {shopifyId:'gid://shopify/Order/'+shopifyNumber,tag:'scwoo-'+(await fingerprint([origin,'orders',number])).slice(0,48),number,updatedAt:'2026-12-01T09:50:00Z'};
}

test('imported audit uses exact proven Shopify references and reports every unresolvable order for review', async () => {
  const linked=await importedReference(100,41), absent=await importedReference(101,42);
  const custom={...await importedReference(102,43),number:null};
  const foreign=await importedReference(103,44,'https://diff.example.com');
  const wrongShopify=await importedReference(104,45);
  const duplicated=await importedReference(105,46), duplicateOwner={...duplicated,shopifyId:'gid://shopify/Order/106'};
  const invalidRevision={...await importedReference(107,47),updatedAt:null};
  const references=[linked,absent,custom,foreign,wrongShopify,duplicated,duplicateOwner,invalidRevision];
  const woo=source([order(41),order(45),order(46),order(47),order(48)]), admin=native();
  const reviewCalls=[];
  let verifies=0;
  const loadReferences=async(readOnlyQuery, claimedShop, {stop})=>{
    assert.equal(claimedShop,shop);
    assert.equal(stop(),false);
    await readOnlyQuery('query HistoryPermissions{shop{myshopifyDomain}}');
    return {references,count:references.length,verify:async()=>{assert.equal(woo.requests.length,2);verifies++;}};
  };
  const reviewPage=({rows})=>rows.map(({id,billing})=>{
    reviewCalls.push(id);
    return {id,destinationId:id===41?linked.shopifyId:'gid://shopify/Order/999',match:'matched',order_summary_match:'matched',privateEmail:billing.email};
  });
  const report=await prepareImportedOrderAuditCsv(conn,{query:admin.query,fetcher:woo.fetcher,loadReferences,reviewPage});
  assert.equal(verifies,1);
  assert.deepEqual(report.imported,{tagged:8,linked:1,unresolved:7});
  assert.deepEqual(report.counts,{source:8,audited:8,matched:1,review:7,missing:0,ambiguous:0});
  assert.deepEqual(reviewCalls,[41,45]);
  assert.deepEqual(woo.requests,[
    {page:1,perPage:3,fields:null,include:[41,42,45],direction:'asc'},{page:1,perPage:3,fields:null,include:[41,42,45],direction:'asc'},
  ]);
  const records=readCsv(report.files);
  assert.deepEqual(records.map(row=>row.destination_order_id),references.map(ref=>ref.shopifyId));
  assert.equal(records[0].source_order_hash,await fingerprint([conn.url,'orders',41]));
  assert.equal(records[0].order_summary_match,'matched');
  assert.deepEqual(records.map(row=>row.review_reason),[
    '', 'source_order_unavailable', 'unverified_reference', 'unverified_reference',
    'destination_reference_mismatch', 'unverified_reference', 'unverified_reference', 'unverified_reference',
  ]);
  assert.deepEqual(records.map(row=>row.source_order_id),['41','42','','','45','','','']);
  assert.ok(records.slice(1).every(row=>row.order_summary_match===''));
  assert.doesNotMatch(report.files.map(file=>file.csv).join(''),/buyer@example\.com|Private buyer road|1712345678|999/);
});

test('imported line audit matches exact provenance, preserves unmatched IDs and rechecks evidence', async () => {
  const ref=await importedReference(101,41), demo={...await importedReference(102,42),tag:null};
  const product='gid://shopify/Product/58', expected='gid://shopify/ProductVariant/59';
  const wrong='gid://shopify/ProductVariant/60', gid=id=>'gid://shopify/LineItem/'+id;
  const marker={value:JSON.stringify([conn.url,'woo:58'])};
  const line=(id,subtotal,total=subtotal)=>({id,name:'Private fixture',sku:'ROSE',product_id:58,variation_id:59,quantity:2,subtotal,total,total_tax:'0.00'});
  const sources=[line(1,'5.00','4.00'),line(2,'6.00','5.00'),line(3,'7.00','6.00'),line(4,'8.00'),line(5,'8.00'),line(6,'9.00')];
  const money=amount=>({shopMoney:{amount,currencyCode:'BDT'}});
  const nativeLine=(source,id,variant,amount=source.subtotal,discounts=[])=>({
    id:gid(id),title:source.name,sku:source.sku,quantity:2,currentQuantity:2,requiresShipping:true,variant,
    originalTotalSet:money(amount),discountAllocations:discounts.map(discount=>({allocatedAmountSet:money(discount)})),taxLines:[],
    customAttributes:historicalLineProperties({sourceProductId:58,sourceVariationId:59,originalSubtotal:source.subtotal})
      .map(({name:key,value})=>({key,value})),
  });
  const actual=[
    nativeLine(sources[2],13,{id:expected},'6.50',['0.50']),nativeLine(sources[0],11,null,'5.00',['0.25','0.75']),nativeLine(sources[4],15,null),
    nativeLine(sources[1],12,{id:wrong},'5.00'),nativeLine(sources[3],14,null),
  ];
  async function run(fault) {
    const woo=source([{...order(41),line_items:sources}]);
    let variationReads=0, catalogReads=0, firstLineReads=0;
    const productRecord={id:product,handle:'rose',title:'Rose',metafield:fault==='legacy'?null:marker};
    const query=async (document,{id,after}={})=>{
      const [operation]=document.match(/^query \w+/)??[];
      switch(operation) {
        case 'query HistoryPermissions': return {shop,currentAppInstallation:{accessScopes:permissions}};
        case 'query ProductHandles': return {products:{nodes:[productRecord],pageInfo:{hasNextPage:false}}};
        case 'query HistoryVariants': return {product:{...productRecord,id,variants:{nodes:[{
          id:++catalogReads>1&&fault==='catalog'?wrong:expected,sku:'ROSE',selectedOptions:[{name:'Shade',value:'Rose'}],
          inventoryItem:{requiresShipping:true},
        }],pageInfo:{hasNextPage:false}}}};
        case 'query StoreCloneLinkSkus': return {productVariants:{nodes:[{id:expected,sku:'ROSE'}],pageInfo:{hasNextPage:false}}};
        case 'query ImportedOrderLineEvidence': {
          const selected=id===ref.shopifyId?ref:demo;
          assert.equal(id,selected.shopifyId);
          let lines=id===demo.shopifyId?[nativeLine(sources[0],19,null)]:
            after ? (fault==='pagination'?[actual[0],actual[4]]:actual.slice(3)) : actual.slice(0,3);
          const more=id===ref.shopifyId&&!after;
          if (more && ++firstLineReads>1) {
            if (fault==='native') lines=[{...lines[0],variant:null},...lines.slice(1)];
            if (fault==='native-money') lines=[{...lines[0],originalTotalSet:money('6.51')},...lines.slice(1)];
          }
          if (more && fault==='unsafe-money') lines=[
            {...lines[0],originalTotalSet:{shopMoney:{amount:'6.50',currencyCode:'USD'}}},
            {...lines[1],discountAllocations:[{allocatedAmountSet:money('5.01')}]},
            ...lines.slice(2),
          ];
          return {order:{id,updatedAt:selected.updatedAt,sourceIdentifier:selected.tag,tags:[],cancelledAt:null,
            lineItems:{nodes:lines,pageInfo:{hasNextPage:more,endCursor:more?'next':null}}}};
        }
        default: assert.fail('Unexpected Shopify operation '+operation);
      }
    };
    const fetcher=(url,options)=>{
      const path=new URL(url).pathname;
      const response=rows=>new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
      if (path.endsWith('/products') && fault==='legacy') return response([{id:58,name:'Rose',slug:'rose',type:'variable'}]);
      if (!path.endsWith('/products/58/variations')) return woo.fetcher(url,options);
      assert.equal(options.method,'GET');
      const option=++variationReads>1&&fault==='source'?'Changed shade':'Rose';
      return response([{id:59,sku:'ROSE',virtual:false,attributes:[{name:'Shade',option}]}]);
    };
    return prepareImportedOrderLineCsv(conn,{query,fetcher,loadReferences:async()=>({references:[ref,demo],count:2,verify:async()=>{
      assert.equal(woo.requests.length,2);
      assert.ok(woo.requests.every(request=>request.include.join(',')==='41'));
    }})});
  }
  const report=await run();
  assert.deepEqual(report.imported,{tagged:2,linked:1,unresolved:1});
  assert.deepEqual(report.lineSummary,{nativeLines:6,sourceLines:6,matched:1,missing:1,conflict:1,unverified:6,not_applicable:0,fieldDiscrepancies:2,incompleteOrders:0});
  const rows=readCsv(report.files), byId=new Map(rows.map(row=>[row.destination_line_id,row]));
  const lineMoney=row=>[row.line_currency,row.woo_original_subtotal,row.woo_discount,row.woo_net_total,
    row.shopify_original_subtotal,row.shopify_discount_allocation,row.shopify_net_total,row.line_money_representation];
  const unverifiedMoney=['','','','','','','','unverified'];
  assert.deepEqual([byId.get(gid(11)).source_line_id,byId.get(gid(11)).variant_link,byId.get(gid(11)).expected_variant_id],['1','missing',expected]);
  assert.deepEqual([byId.get(gid(12)).variant_link,byId.get(gid(12)).native_variant_id,byId.get(gid(12)).subtotal_match],['conflict',wrong,'review']);
  assert.deepEqual([byId.get(gid(13)).variant_link,byId.get(gid(13)).catalog_source_link,byId.get(gid(13)).tax_match],['matched','matched','matched']);
  assert.deepEqual(lineMoney(byId.get(gid(11))),['BDT','5.00','1.00','4.00','5.00','1.00','4.00','native_exact']);
  assert.deepEqual(lineMoney(byId.get(gid(12))),['BDT','6.00','1.00','5.00','5.00','0.00','5.00','net_price_flattened']);
  assert.deepEqual(lineMoney(byId.get(gid(13))),['BDT','7.00','1.00','6.00','6.50','0.50','6.00','money_mismatch']);
  assert.equal(byId.get(gid(14)).line_identity,'ambiguous_line');
  assert.equal(byId.get(gid(14)).source_line_id,'');
  assert.ok(rows.some(row=>row.source_line_id==='6'&&row.line_identity==='destination_line_unverified'));
  assert.equal(byId.get(gid(19)).line_identity,'unverified_reference');
  for (const id of [14,15,19]) assert.deepEqual(lineMoney(byId.get(gid(id))),unverifiedMoney);
  assert.doesNotMatch(report.files.map(file=>file.csv).join(''),/Private fixture|ROSE|buyer@example\.com|Private buyer road/);
  await assert.rejects(run('catalog'),/catalog changed/i);
  await assert.rejects(run('native'),/order lines changed/i);
  await assert.rejects(run('native-money'),/order lines changed/i);
  const invalid=readCsv((await run('unsafe-money')).files);
  for (const id of [11,13]) {
    const row=invalid.find(item=>item.destination_line_id===gid(id));
    assert.equal(row.line_identity,'matched');
    assert.deepEqual(lineMoney(row),unverifiedMoney);
  }
  const provisional=readCsv((await run('legacy')).files).find(row=>row.destination_line_id===gid(11));
  assert.deepEqual([provisional.variant_link,provisional.expected_variant_id,provisional.provisional_variant_id,provisional.catalog_source_link],
    ['unverified','',expected,'missing']);
  const sourceDrift=readCsv((await run('source')).files);
  assert.equal(sourceDrift.filter(row=>row.line_identity==='source_dependency_changed').length,5);
  assert.ok(sourceDrift.every(row=>!row.expected_variant_id&&!row.source_line_id));
  const incomplete=await run('pagination'), repeated=readCsv(incomplete.files);
  assert.equal(incomplete.lineSummary.incompleteOrders,1);
  assert.equal(incomplete.imported.linked,0);
  assert.equal(repeated[0].line_identity,'destination_lines_unverified');
  assert.equal(repeated[0].destination_line_id,'');
});

test('imported audit withholds the report when the selected Woo source or native anchor changes', async () => {
  const ref=await importedReference(101,41);
  const row=order(41);
  const woo=source([row],(rows,state)=>state.requests.length>1?[{...rows[0],billing:{...row.billing,address_1:'Changed buyer road'}}]:rows);
  const reviewPage=({rows})=>rows.map(({id})=>({id,destinationId:ref.shopifyId,match:'matched',billing_address_match:'matched'}));
  const loadReferences=async()=>({references:[ref],count:1,verify:async()=>assert.fail('The changed source should stop before the final native check.')});
  await assert.rejects(prepareImportedOrderAuditCsv(conn,{query:native().query,fetcher:woo.fetcher,loadReferences,reviewPage}),{code:'SOURCE_CHANGED'});
  await assert.rejects(prepareImportedOrderAuditCsv(conn,{
    query:native().query,fetcher:source([row]).fetcher,reviewPage,
    loadReferences:async()=>({references:[ref],count:1,verify:async()=>{throw Error('Tagged Shopify orders changed.');}}),
  }),/Shopify orders changed/);
});

test('the pinned recheck keeps stable verdicts and clears stale fields after source edits or deletion', async () => {
  const orders = [4,8,12,16,20].map(order);
  const woo = source(orders,(rows,state)=>{
    if (!state.include || !state.fields && state.requests.filter(row=>row.include&&!row.fields).length===1) return rows;
    if (state.fields) return [rows[0],rows[1],{...rows[2],total:'6.00'},rows[4],order(24)];
    return [rows[0],{...rows[1],billing:{...rows[1].billing,address_1:'Changed buyer road'}},rows[4]];
  });
  const loadIdentity=async()=>({hasCandidate:row=>[4,8].includes(row.id),verify:async()=>{}});
  const reviewPage=({rows})=>rows.map(({id})=>({id,match:'matched',billing_address_match:'matched'}));
  const result=await prepareOrderAuditCsv(conn,{fetcher:woo.fetcher,query:native().query,loadIdentity,reviewPage});
  assert.deepEqual(result.counts,{source:5,audited:5,matched:1,review:3,missing:1,ambiguous:0});
  assert.deepEqual(result.coverage,{details:1,indexedMissing:1,sourceVerified:2,sourceChanged:3,sourceUnrechecked:0,complete:false});
  assert.deepEqual(woo.requests.flatMap(({include})=>include?[include]:[]),[[4,8],[4,8,12,16,20],[4,8]]);
  assert.deepEqual(readCsv(result.files).map(row=>[row.source_order_id,row.match,row.review_reason,row.billing_address_match]),[
    ['4','matched','','matched'],
    ['8','review','source_changed',''],
    ['12','review','source_changed',''],
    ['16','review','source_changed',''],
    ['20','missing','',''],
  ]);
  assert.doesNotMatch(result.files.map(file=>file.csv).join(''),/buyer road|buyer@example\.com/);
});

test('a changed detail payload during comparison leaves its stable sibling auditable', async () => {
  const orders = [order(4), order(8)], changed = {...order(8), date_modified_gmt:'2020-02-02T03:04:06'};
  const woo=source(orders,(rows,state)=>state.include&&!state.fields&&state.requests.filter(row=>row.include&&!row.fields).length===1?[rows[0],changed]:rows);
  const reviewPage=context=>{
    assert.deepEqual(context.rows.map(({id})=>id),[4]);
    return reviewMatched(context);
  };
  const result=await prepareOrderAuditCsv(conn,{loadIdentity:null,fetcher:woo.fetcher,query:native().query,reviewPage});
  assert.deepEqual(result.coverage,{details:1,indexedMissing:0,sourceVerified:1,sourceChanged:1,sourceUnrechecked:0,complete:false});
  assert.deepEqual(readCsv(result.files).map(row=>[row.source_order_id,row.match,row.review_reason,row.order_summary_match]),[
    ['4','matched','','matched'],['8','review','source_changed',''],
  ]);
});

test('a failed source recheck retains completed peers without marking unverified orders missing', async () => {
  const orders=Array.from({length:601},(_,i)=>order(i+1));
  const woo=source(orders), attempts=[];
  const fetcher=(url,options)=>{
    const include=new URL(url).searchParams.get('include');
    if (include) attempts.push(Number(include.split(',')[0]));
    if (include?.startsWith('101,')) throw Error('Private connection error from WooCommerce.');
    return woo.fetcher(url,options);
  };
  const loadIdentity=async()=>({hasCandidate:()=>false,verify:async()=>{}});
  const result=await prepareOrderAuditCsv(conn,{fetcher,query:native().query,loadIdentity});
  assert.deepEqual(attempts,[1,101,201,301,101,101,101]);
  assert.deepEqual(result.counts,{source:601,audited:601,matched:0,review:301,missing:300,ambiguous:0});
  assert.deepEqual(result.coverage,{details:0,indexedMissing:300,sourceVerified:300,sourceChanged:0,sourceUnrechecked:301,complete:false});
  const rows=readCsv(result.files);
  assert.deepEqual(rows.map(row=>Number(row.source_order_id)),orders.map(row=>row.id));
  for (const row of rows){
    const id=Number(row.source_order_id);
    const verified=id<=100||id>200&&id<=400;
    assert.deepEqual([row.match,row.review_reason,row.order_summary_match],verified?['missing','','']:['review','source_unrechecked','']);
  }
  assert.doesNotMatch(result.files.map(file=>file.csv).join(''),/Private connection error/);
});

test('cancellation and a reviewer mutation stop the audit without a partial export', async () => {
  const orders = [order(4), order(8)];
  const api = native();
  const mutate = ({query}) => query('mutation Unexpected { orderDelete { deletedId } }');
  await assert.rejects(prepareOrderAuditCsv(conn, {loadIdentity:null, fetcher:source(orders).fetcher, query:api.query, reviewPage:mutate}), /read.only/i);
  assert.equal(api.requests.length, 1);
  let stopped = false;
  const pending = source(orders);
  const cancel = payload => {stopped = true; return reviewMatched(payload);};
  await assert.rejects(prepareOrderAuditCsv(conn, {loadIdentity:null, fetcher:pending.fetcher, query:native().query, reviewPage:cancel, stop:()=>stopped}), /stopped/i);
  assert.deepEqual(pending.requests.filter(row=>row.include).map(row=>row.include),[[4,8]]);
});

test('the hosted reviewer exports missing billing and variant checks without writing the order', async () => {
  const money = amount => ({shopMoney:{amount,currencyCode:shop.currencyCode}});
  const list = nodes => ({nodes,pageInfo:{hasNextPage:false}});
  const productId = 'gid://shopify/Product/58', variantId = 'gid://shopify/ProductVariant/59';
  const marker = {value:JSON.stringify([conn.url,'woo:58'])};
  const line = {name:'Rose',sku:'SKU-59',product_id:58,variation_id:59,quantity:1,total:'5.00',subtotal:'5.00',total_tax:'0.00'};
  const rows = [4,8,12,16].map(id => ({
    ...order(id),
    billing:{...order(id).billing,first_name:'Private Buyer',city:'Dhaka',country:'BD'},
    date_created_gmt:'2020-01-01T01:00:00',currency:'BDT',status:id===16?'unsupported':'pending',
    total:'5.00',total_tax:'0.00',discount_total:'0.00',shipping_total:'0.00',
    line_items:[id===8?{...line,product_id:0,variation_id:0}:line],
  }));
  const tag = 'scwoo-' + (await fingerprint([conn.url,'orders',4])).slice(0,48);
  const input = normalizeOrder(rows[0],tag,'BDT').input;
  const id = 'gid://shopify/Order/4', updatedAt = '2026-12-01T09:50:00Z';
  const actual = {
    id,updatedAt,tags:[],sourceIdentifier:tag,processedAt:input.processedAt,customer:null,
    currencyCode:'BDT',presentmentCurrencyCode:'BDT',
    displayFinancialStatus:'PENDING',displayFulfillmentStatus:'UNFULFILLED',cancelledAt:null,closedAt:null,
    email:input.email,phone:input.phone,billingAddress:null,shippingAddress:null,customAttributes:input.customAttributes,
    totalPriceSet:money('5.00'),currentTotalPriceSet:money('5.00'),totalTaxSet:money('0.00'),currentTotalTaxSet:money('0.00'),
    totalReceivedSet:money('0.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('0.00'),
    transactions:[],transactionsCount:{count:0,precision:'EXACT'},refunds:[],lineItems:list([{variant:null}]),
  };
  const details = {
    id,updatedAt,discountCodes:[],shippingLines:list([]),lineItems:list([{
      title:line.name,sku:line.sku,quantity:1,currentQuantity:1,variant:null,requiresShipping:true,
      customAttributes:historicalLineProperties({sourceProductId:58,sourceVariationId:59,originalSubtotal:'5.00'}).map(({name:key,value})=>({key,value})),
      originalTotalSet:money('5.00'),discountAllocations:[],taxLines:[],
    }]),
  };
  const orderSource = source(rows);
  let variationReads=0, dependency='', catalogAvailable=true;
  const fetcher = (url, options) => {
    if(!new URL(url).pathname.endsWith('/products/58/variations'))return orderSource.fetcher(url,options);
    assert.equal(options.method,'GET');
    const reread=++variationReads>1;
    if(reread&&dependency==='unverified')throw Error('Private buyer road could not be verified.');
    const value=reread&&dependency==='changed'?'Other shade':'Rose';
    return new Response(JSON.stringify([{id:59,sku:line.sku,virtual:false,attributes:[{name:'Shade',option:value}]}]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  };
  let productReads = 0, destination = actual, exactOwner=true, customer;
  const customerQueries=[];
  const query = (document, variables) => {
    assert.match(document, /^query /);
    switch (document.match(/^query (\w+)/)[1]) {
      case 'HistoryPermissions': return {shop,currentAppInstallation:{accessScopes:permissions}};
      case 'ProductHandles': productReads++; return {products:list([{id:productId,handle:'rose',metafield:marker}])};
      case 'OrderDuplicateIdentity': return {orders:list(exactOwner&&variables.q.includes(tag)?[{id,tags:[],sourceIdentifier:tag}]:[])};
      case 'OrderDuplicateLegacy': return {orders:list(variables.q.includes('source_identifier:"12"')?[{id:'gid://shopify/Order/12',name:'#12'}]:[])};
      case 'ImportedOrderMoney':
        assert.match(document,/processedAt currencyCode presentmentCurrencyCode/);
        return {order:destination};
      case 'HistoryVariants': return {product:{id:productId,metafield:marker,variants:list(catalogAvailable?[{
        id:variantId,sku:line.sku,selectedOptions:[{name:'Shade',value:'Rose'}],inventoryItem:{requiresShipping:true},
      }]:[])}};
      case 'OrderLineAudit': return {order:details};
      case 'HistoryCustomer': customerQueries.push(variables.q); return {customers:list(customer?[customer]:[])};
      default: assert.fail('Unexpected audit operation '+document);
    }
  };
  const audit = await prepareOrderAuditCsv(conn,{loadIdentity:null,fetcher,query,expectedDomain:shop.myshopifyDomain});
  const [linked,missing,ambiguous,malformed] = readCsv(audit.files);
  assert.deepEqual(audit.counts,{source:4,audited:4,matched:0,review:2,missing:1,ambiguous:1});
  assert.equal(productReads,1);
  assert.equal(linked.order_summary_match,'matched');
  const summaryKeys = [
    'processed_at_match','currency_match','presentment_currency_match','grand_total_match','tax_total_match',
    'current_total_match','current_tax_total_match','total_received_match','total_refunded_match',
    'net_payment_match','financial_status_match','fulfillment_status_match','cancellation_match',
  ];
  for (const key of summaryKeys) assert.equal(linked[key],'matched',key);
  for (const key of summaryKeys) for (const unchecked of [missing,ambiguous,malformed]) assert.equal(unchecked[key],'',key);
  assert.equal(linked.catalog_mapping_match,'matched');
  assert.equal(linked.billing_address_match,'missing');
  assert.equal(linked.line_items_match,'review');
  assert.equal(linked.line_amounts_match,'matched');
  assert.equal(missing.match,'missing');
  assert.equal(ambiguous.match,'ambiguous');
  assert.equal(malformed.review_reason,'invalid_source');
  assert.doesNotMatch(audit.files.map(file=>file.csv).join(''),/Private Buyer|buyer@example\.com|1712345678|Private buyer road/);

  const billingPhone=rows[0].billing.phone;
  rows[0].shipping={last_name:'Private Buyer',address_1:'Private Shipping Road',country:'BD',postcode:78701};
  const compareContactLoss=async()=>{
    const report=await prepareOrderAuditCsv(conn,{loadIdentity:null,fetcher,query,expectedDomain:shop.myshopifyDomain});
    assert.doesNotMatch(report.files.map(file=>file.csv).join(''),/Private Buyer|buyer@example\.com|1712345678|Private Shipping Road|misleading tail/);
    return readCsv(report.files)[0];
  };
  const postal=await compareContactLoss();
  assert.deepEqual([postal.match,postal.shipping_address_match,postal.grand_total_match,
    postal.payment_ledger_match,postal.line_amounts_match,postal.customer_link_match],['review','review','matched','matched','matched','matched']);
  customerQueries.length=0;
  rows[0].billing.phone=billingPhone.padEnd(255,' ')+'misleading tail';
  const contact=await compareContactLoss();
  assert.deepEqual([contact.match,contact.billing_address_match,contact.buyer_phone_match,
    contact.buyer_email_match,contact.grand_total_match,contact.line_amounts_match,contact.customer_link_match],
    ['review','review','review','matched','matched','matched','review']);
  assert.deepEqual(customerQueries,[]);
  destination={...actual,sourceIdentifier:null};
  const unproved=await compareContactLoss();
  assert.deepEqual([unproved.match,unproved.customer_link_match,unproved.buyer_email_match,
    unproved.grand_total_match,unproved.line_amounts_match],['review','','','','']);
  exactOwner=false;
  const noOwner=await compareContactLoss();
  assert.deepEqual([noOwner.match,noOwner.buyer_phone_match,noOwner.grand_total_match],['review','review','']);
  exactOwner=true;
  rows[0].customer_id=71;
  const customerTag='scwoo-'+(await fingerprint([conn.url,'customers',71])).slice(0,48);
  customer={id:'gid://shopify/Customer/71',tags:[customerTag],defaultEmailAddress:{emailAddress:input.email}};
  destination={...actual,customer:{id:customer.id}};
  customerQueries.length=0;
  const registered=await compareContactLoss();
  assert.deepEqual([registered.match,registered.buyer_phone_match,registered.customer_link_match,
    registered.customer_source_link_match],['review','review','matched','matched']);
  assert.deepEqual(customerQueries,[`email:"${input.email}" OR tag:"${customerTag}"`]);
  rows[0].billing.phone=billingPhone;
  delete rows[0].shipping;
  delete rows[0].customer_id;
  customer=undefined;

  const checkSummary = async patch => {
    destination = {...actual,...patch};
    const review = await prepareOrderAuditCsv(conn,{loadIdentity:null,fetcher,query,expectedDomain:shop.myshopifyDomain});
    return readCsv(review.files)[0];
  };
  const changed = await checkSummary({
    processedAt:'2020-01-01T02:00:00Z',currencyCode:'USD',presentmentCurrencyCode:undefined,
    totalPriceSet:money('6.00'),totalTaxSet:null,currentTotalTaxSet:money('not a money amount'),
    totalReceivedSet:money('1.00'),displayFinancialStatus:'PAID',displayFulfillmentStatus:'FULFILLED',
  });
  for (const key of ['processed_at_match','currency_match','grand_total_match','current_tax_total_match','total_received_match','financial_status_match','fulfillment_status_match']) assert.equal(changed[key],'review',key);
  for (const key of ['presentment_currency_match','tax_total_match']) assert.equal(changed[key],'missing',key);
  for (const key of ['current_total_match','total_refunded_match','net_payment_match','cancellation_match']) assert.equal(changed[key],'matched',key);
  assert.equal(changed.order_summary_match,'review');

  const presentation = await checkSummary({presentmentCurrencyCode:'USD'});
  assert.equal(presentation.order_summary_match,'review');
  assert.equal(presentation.currency_match,'matched');
  assert.equal(presentation.presentment_currency_match,'review');
  const adjusted = await checkSummary({currentTotalPriceSet:money('6.00')});
  assert.equal(adjusted.grand_total_match,'matched');
  assert.equal(adjusted.current_total_match,'review');
  assert.equal(adjusted.current_tax_total_match,'matched');
  const refundMismatch = await checkSummary({totalRefundedSet:money('1.00'),netPaymentSet:money('1.00')});
  assert.equal(refundMismatch.total_refunded_match,'review');
  assert.equal(refundMismatch.net_payment_match,'review');
  assert.equal(refundMismatch.current_total_match,'');
  assert.equal(refundMismatch.current_tax_total_match,'');

  const changedIdentity = await checkSummary({sourceIdentifier:null});
  for (const key of summaryKeys) assert.equal(changedIdentity[key],'',key);

  catalogAvailable=false;
  const blocked=await checkSummary({});
  const diagnosticKeys=['catalog_mapping_issue','catalog_source_product_id','catalog_source_variation_id'];
  assert.deepEqual(diagnosticKeys.map(key=>blocked[key]),['shopify_variant_missing','58','59']);
  for (const mode of ['changed','unverified']){
    variationReads=0;dependency=mode;
    const options={loadIdentity:null,fetcher,query,expectedDomain:shop.myshopifyDomain};
    const report=mode==='changed'
      ?await prepareOrderAuditCsv(conn,options)
      :await prepareImportedOrderAuditCsv(conn,{...options,loadReferences:async()=>({
        references:[{shopifyId:id,tag,number:4,updatedAt}],count:1,verify:async()=>{},
      })});
    const [unverified,unaffected]=readCsv(report.files);
    assert.ok(variationReads>1,'Woo dependencies must be independently rechecked');
    assert.equal(unverified.match,'review');
    assert.equal(unverified.review_reason,'source_dependency_'+mode);
    assert.equal(unverified.source_order_id,'4');
    if(mode==='unverified')assert.equal(unverified.destination_order_id,id);
    else assert.deepEqual([unaffected.source_order_id,unaffected.match,unaffected.review_reason],['8','missing','']);
    for (const key of [...summaryKeys,...diagnosticKeys,'billing_address_match','catalog_mapping_match'])assert.equal(unverified[key],'',key);
    assert.doesNotMatch(report.files.map(file=>file.csv).join(''),/Private buyer road|buyer@example\.com/);
  }
  catalogAvailable=true;dependency='';
  rows[0].status='cancelled';
  const cancellation = await checkSummary({cancelledAt:'2020-02-02T03:04:05Z',displayFinancialStatus:'VOIDED'});
  assert.equal(cancellation.cancellation_match,'matched');
  assert.equal(cancellation.financial_status_match,'matched');
  assert.equal(cancellation.fulfillment_status_match,'');
  assert.equal(cancellation.current_total_match,'');
  assert.equal(cancellation.current_tax_total_match,'');
});
