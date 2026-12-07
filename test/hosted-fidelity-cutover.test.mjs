import test from 'node:test';
import assert from 'node:assert/strict';
import {shippingMetadata,sourceSeo,reviewExtras,orderArchive,cutoverWindow,assertWindow,categoryMenu,publicMedia} from '../shopify-hosted/extensions/app-home/src/fidelity.js';
import {normalizeOrder,normalizeCoupon} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {previewMappedProduct,mappedProductAction,mappedGroups,selectMappedGroups,previewCustomerMerge,customerMergeAction} from '../shopify-hosted/extensions/app-home/src/mapped-updates.js';
const origin='https://source.example.com',productId='gid://shopify/Product/1',variantId='gid://shopify/ProductVariant/1',itemId='gid://shopify/InventoryItem/1',location='gid://shopify/Location/1';
const product={id:1,type:'simple',name:'Cleanser',sku:'C1',price:'80',regular_price:'100',manage_stock:true,stock_quantity:12,description:'<p>Cleanser</p>',categories:[{name:'Skincare'}],brands:[{name:'Brand'}]};
const order={id:10,number:'1001',currency:'BDT',status:'completed',date_created_gmt:'2020-01-01T00:00:00',date_paid_gmt:'2020-01-01T00:10:00',date_completed_gmt:'2020-01-02T00:00:00',total:'100.00',total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00',line_items:[{name:'Item',quantity:1,total:'100.00',subtotal:'100.00',total_tax:'0.00'}],shipping_lines:[],refunds:[]};
test('weights require verified units; dimensions remain explicit metadata and SEO templates are omitted',()=>{
 const p={weight:'0.2',dimensions:{length:'10',width:'5',height:'3'},shipping_class:'fragile',tax_class:'reduced'};
 const result=shippingMetadata(p,p,{weight:'kg',dimension:'cm'});
 assert.deepEqual(result.inventoryItem.measurement.weight,{value:.2,unit:'KILOGRAMS'});assert.equal(JSON.parse(result.metafields[0].value).unit,'cm');
 assert.equal(shippingMetadata(p,p).inventoryItem.measurement,undefined);
 assert.deepEqual(sourceSeo({meta_data:[{key:'_yoast_wpseo_title',value:'%%title%%'},{key:'rank_math_description',value:'Real description'}]}),{description:'Real description'});
});
test('category hierarchy uses mapped collections, rejects missing links and tracks overflow',()=>{
 const data=[{id:1,parent:0,name:'Skincare'},{id:2,parent:1,name:'Cleanser'}];
 const mappings=new Map(data.map(r=>[JSON.stringify([origin,'woo:category:'+r.id]),{id:'gid://shopify/Collection/'+r.id}]));
 assert.equal(categoryMenu(data,mappings,origin).items[0].items[0].title,'Cleanser');
 mappings.delete(JSON.stringify([origin,'woo:category:2']));assert.deepEqual(categoryMenu(data,mappings,origin).issues,[2]);
});
test('review media accepts only direct source image URLs and identity requires consent',()=>{
 const r={reviewer:'Demo',reviewer_email:'review@example.com',images:[{src:origin+'/a.jpg'},{src:'https://other.example.com/b.jpg'},{src:origin+'/c.jpg?token=secret'},origin+'/d.png']};
 assert.deepEqual(reviewExtras(r,origin),{picture_urls:origin+'/a.jpg,'+origin+'/d.png'});
 assert.equal(reviewExtras(r,origin,{reviewerIdentity:true}).reviewer_email,'review@example.com');
 assert.throws(()=>publicMedia({media_type:'image',mime_type:'image/png',source_url:origin+'/a.png?token=x'},origin),/direct public/);
});
test('cutover windows fail closed if source does not honor UTC modified filter',()=>{
 const params=cutoverWindow('2020-01-01T00:00:00Z','2020-02-01T00:00:00Z');
 assertWindow([{date_modified_gmt:'2020-01-02T00:00:00'}],params);
 assert.throws(()=>assertWindow([{date_modified_gmt:'2019-01-02T00:00:00'}],params),/did not honor/);
 assert.throws(()=>cutoverWindow('2020-01-01T00:00:00Z',''),/both UTC/);
});
test('cutover windows reject a nonexistent lower UTC calendar day',()=>{
 assert.throws(()=>cutoverWindow('2021-02-29T00:00:00Z','2021-03-02T00:00:00Z'),/Invalid cutover window/);
});
test('cutover windows reject a nonexistent upper UTC calendar day',()=>{
 assert.throws(()=>cutoverWindow('2020-04-30T00:00:00Z','2020-04-31T00:00:00Z'),/Invalid cutover window/);
});
test('cutover windows preserve a valid UTC leap day and normalize fractional seconds',()=>{
 assert.deepEqual(cutoverWindow('2020-02-29T12:34:56Z','2020-02-29T12:34:56.1Z'),{
  modified_after:'2020-02-29T12:34:56.000Z',modified_before:'2020-02-29T12:34:56.100Z',dates_are_gmt:true,
 });
});
test('historical terminal order data is opt-in and refunds must reconcile exactly',()=>{
 const r={...order,status:'refunded',refunds:[{id:1,total:'-100.00'}]};
 assert.throws(()=>normalizeOrder(r,'tag','BDT'),/reconciliation/);
 const normalized=normalizeOrder(r,'tag','BDT',{terminal:true,refundDetails:[{id:1,amount:'100.00',date_created_gmt:'2020-01-03T00:00:00'}]});
 assert.equal(normalized.financialStatus,'REFUNDED');assert.equal(normalized.expectedRefund,10000);assert.deepEqual(normalized.input.transactions.map(x=>x.kind),['SALE','REFUND']);
 assert.throws(()=>normalizeOrder(r,'tag','BDT',{terminal:true,refundDetails:[{id:1,amount:'99.00',date_created_gmt:'2020-01-03T00:00:00'}]}),/reconcile/);
 const cancelled=normalizeOrder({...order,status:'cancelled',date_paid_gmt:null},'tag','BDT',{terminal:true});
 assert.equal(cancelled.cancellation,true);assert.equal(cancelled.input.transactions,undefined);
 assert.throws(()=>normalizeOrder({...order,status:'cancelled'},'tag','BDT',{terminal:true}),/Paid cancelled/);
 const archived=orderArchive({...r,billing:{email:'private@example.com'}},'manual review');
 assert.equal(archived.refund_total,'100.00');assert.ok(!JSON.stringify(archived).includes('private@example.com'));
});
test('restricted discount targets are mapped without activating the coupon',()=>{
 const c={code:'sample',discount_type:'percent',amount:'10.00',product_ids:[1],individual_use:true};
 assert.throws(()=>normalizeCoupon(c,'BDT','BDT'),/mapping/);
 const result=normalizeCoupon(c,'BDT','BDT',{productIds:[productId],collectionIds:[]});
 assert.deepEqual(result.input.customerGets.items,{products:{productsToAdd:[productId]}});
 assert.equal(result.input.startsAt,'2099-01-01T00:00:00.000Z');
});
function mockProduct(){
 let quantity=5,writes=0;
 const dest={id:productId,handle:'cleanser',updatedAt:'2020-01-01T00:00:00Z',title:'Old',descriptionHtml:'<p>Old</p>',vendor:'Old',productType:'Old',seo:{title:'',description:''},metafield:{value:JSON.stringify([origin,'woo:1'])},variants:{nodes:[{id:variantId,sku:'C1',price:'90.00',compareAtPrice:null,inventoryItem:{id:itemId,tracked:true,requiresShipping:false,unitCost:{amount:'10.00'}}}],pageInfo:{hasNextPage:false}}};
 const query=async(q,v)=>{
  if(q.startsWith('query CutoverProduct'))return {product:structuredClone(dest)};
  if(q.startsWith('query CutoverStock')){assert.deepEqual(v.ids,[itemId]);return {nodes:[{id:itemId,tracked:true,inventoryLevel:{quantities:[{name:'available',quantity}]}}]}}
  if(q.startsWith('mutation CutoverScalars')){writes++;Object.assign(dest,v.product);return {productUpdate:{product:{id:productId},userErrors:[]}}}
  if(q.startsWith('mutation CutoverPrices')){
   writes++;
   const {inventoryItem,...fields}=v.variants[0],variant=dest.variants.nodes[0];
   Object.assign(variant,fields);
   if(inventoryItem){
    const {cost,...settings}=inventoryItem;
    Object.assign(variant.inventoryItem,settings);
    if(cost!=null)variant.inventoryItem.unitCost={amount:cost};
   }
   return {productVariantsBulkUpdate:{productVariants:[{id:variantId}],userErrors:[]}};
  }
  if(q.startsWith('mutation CutoverInventory')){writes++;assert.equal(v.input.quantities[0].changeFromQuantity,quantity);assert.ok(v.key);quantity=v.input.quantities[0].quantity;return {inventorySetQuantities:{inventoryAdjustmentGroup:{changes:[]},userErrors:[]}}}
  throw Error('Unexpected query '+q);
 };
 return {query,dest,get writes(){return writes},changeStock:q=>quantity=q};
}
test('mapped updates are preview-only until confirmed, preserve variant identity and compare stock',async()=>{
 const m=mockProduct(),p=await previewMappedProduct(product,origin,{id:productId},null,m.query,{location});
 assert.equal(m.writes,0);assert.equal(p.patches[0].price,'80.00');assert.equal(p.quantities[0].changeFromQuantity,5);
 const write=await mappedProductAction(p,m.query);await write();assert.equal(m.writes,3);
 const next=await previewMappedProduct(product,origin,{id:productId},null,m.query,{location});assert.equal(next.changeCount,0);
 assert.equal(await mappedProductAction(next,m.query),null);assert.equal(m.writes,3);
 const stale=mockProduct(),preview=await previewMappedProduct(product,origin,{id:productId},null,stale.query,{location});stale.changeStock(8);
 await assert.rejects(mappedProductAction(preview,stale.query),/stock changed/);assert.equal(stale.writes,0);
});
test('no-change previews recheck matching inventory and prices before marking the product skipped',async()=>{
 const m=mockProduct();
 const p=await previewMappedProduct({...product,price:'90.00',regular_price:'90.00',stock_quantity:5},origin,{id:productId},null,m.query,{location,fields:{prices:true}});
 assert.equal(p.changeCount,0);
 m.changeStock(8);
 await assert.rejects(mappedProductAction(p,m.query),/stock changed/);
 m.changeStock(5);
 m.dest.variants.nodes[0].price='91.00';
 await assert.rejects(mappedProductAction(p,m.query),/changed since preview/);
 assert.equal(m.writes,0);
});
test('shipping sync previews exact variants, isolates approval from cost and verifies readback',async()=>{
 const m=mockProduct(),variant=m.dest.variants.nodes[0];
 const source={...product,virtual:false,meta_data:[{key:'_wc_cog_cost',value:'12'}]};
 const preview=(sourceRow=source,query=m.query)=>previewMappedProduct(sourceRow,origin,{id:productId},null,query,{fields:{requiresShipping:true,cost:true}});
 const p=await preview();
 assert.equal(m.writes,0);
 assert.ok(mappedGroups(p).includes('requiresShipping'));
 assert.deepEqual(p.patches,[{id:variantId,inventoryItem:{requiresShipping:true,cost:'12.00'}}]);
 assert.deepEqual(selectMappedGroups(p,k=>k==='cost').patches,[{id:variantId,inventoryItem:{cost:'12.00'}}]);
 const shipping=selectMappedGroups(p,k=>k==='requiresShipping');
 assert.deepEqual(shipping.patches,[{id:variantId,inventoryItem:{requiresShipping:true}}]);
 variant.inventoryItem.requiresShipping=true;
 await assert.rejects(mappedProductAction(shipping,m.query),/changed since preview/);
 assert.equal(m.writes,0);
 variant.inventoryItem.requiresShipping=false;
 await (await mappedProductAction(shipping,m.query))();
 assert.equal(variant.inventoryItem.requiresShipping,true);
 assert.equal(variant.inventoryItem.unitCost.amount,'10.00');
 const replay=selectMappedGroups(await preview(),k=>k==='requiresShipping');
 m.dest.updatedAt='2020-01-01T00:00:01Z';
 assert.equal(await mappedProductAction(replay,m.query),null);
 variant.inventoryItem.requiresShipping=false;
 await assert.rejects(mappedProductAction(replay,m.query),/changed since preview/);
 variant.inventoryItem.requiresShipping=true;
 await assert.rejects(preview({...source,virtual:undefined}),/Variant structure differs/);
 const ignored=async(query,vars)=>{
  const response=await m.query(query,vars);
  if(query.startsWith('mutation CutoverPrices'))variant.inventoryItem.requiresShipping=true;
  return response;
 };
 const digital=selectMappedGroups(await preview({...source,virtual:true}),k=>k==='requiresShipping');
 await assert.rejects(await mappedProductAction(digital,ignored),/Variant reconciliation failed/);
 await (await mappedProductAction(digital,m.query))();
 assert.equal(variant.inventoryItem.requiresShipping,false);
});
test('an approved price update detects drift in stock that matched at preview',async()=>{
 const m=mockProduct();
 const query=async(q,v)=>{
  const result=await m.query(q,v);
  if(q.startsWith('mutation CutoverPrices'))m.changeStock(4);
  return result;
 };
 const preview=await previewMappedProduct({...product,stock_quantity:5},origin,{id:productId},null,query,{location,fields:{prices:true}});
 assert.equal(preview.changeCount,1);
 await assert.rejects(await mappedProductAction(preview,query),/Inventory reconciliation failed/);
 assert.equal(m.writes,1);
});
test('backorder policy requires explicit selection, rejects drift and verifies replay',async()=>{
 const m=mockProduct(),variant=m.dest.variants.nodes[0];
 variant.inventoryPolicy='DENY';
 const preview=(backorders='notify')=>previewMappedProduct({...product,backorders},origin,{id:productId},null,m.query,{fields:{prices:true,inventoryPolicy:true}});
 const p=await preview();
 assert.equal(m.writes,0);
 assert.ok(mappedGroups(p).includes('inventoryPolicy'));
 assert.deepEqual(selectMappedGroups(p,k=>k==='prices').patches,[{id:variantId,price:'80.00',compareAtPrice:'100.00'}]);
 const policy=selectMappedGroups(p,k=>k==='inventoryPolicy');
 assert.deepEqual(policy.patches,[{id:variantId,inventoryPolicy:'CONTINUE'}]);
 variant.inventoryPolicy='CONTINUE';
 await assert.rejects(mappedProductAction(policy,m.query),/changed since preview/);
 assert.equal(m.writes,0);
 variant.inventoryPolicy='DENY';
 await (await mappedProductAction(policy,m.query))();
 assert.equal(variant.inventoryPolicy,'CONTINUE');
 assert.equal(variant.price,'90.00');
 assert.equal(await mappedProductAction(selectMappedGroups(await preview('yes'),k=>k==='inventoryPolicy'),m.query),null);
 assert.equal(m.writes,1);
 await assert.rejects(preview('constructor'),/Variant structure differs/);
 const deny=selectMappedGroups(await preview('no'),k=>k==='inventoryPolicy');
 const ignored=async(q,v)=>{
  const response=await m.query(q,v);
  if(q.startsWith('mutation CutoverPrices'))variant.inventoryPolicy='CONTINUE';
  return response;
 };
 await assert.rejects(await mappedProductAction(deny,ignored),/Variant reconciliation failed/);
});
test('mapped product changes reject unrelated handles and ambiguous SKU matching',async()=>{
 const m=mockProduct();m.dest.metafield.value='["https://another.example.com","woo:1"]';
 await assert.rejects(previewMappedProduct(product,origin,{id:productId},null,m.query),/not explicitly mapped/);
 const n=mockProduct();await assert.rejects(previewMappedProduct({...product,sku:'unknown'},origin,{id:productId},null,n.query),/ambiguous/);
});
test('customer merge fills only missing fields and refuses stale previews',async()=>{
 const c={id:'gid://shopify/Customer/1',updatedAt:'2020-01-01T00:00:00Z',firstName:'Existing',lastName:'',defaultEmailAddress:{emailAddress:'demo@example.com'},defaultPhoneNumber:null};
 const q=async(query,v)=>query.startsWith('query')?{customer:{...c}}:(Object.assign(c,v.input),{customerUpdate:{customer:{...c,defaultPhoneNumber:{phoneNumber:v.input.phone}},userErrors:[]}});
 const p=await previewCustomerMerge({input:{email:'demo@example.com',firstName:'Different',lastName:'Last',phone:'+8801700000000'}},c.id,q);
 assert.deepEqual(p.patch,{lastName:'Last',phone:'+8801700000000'});const w=await customerMergeAction(p,q);await w();assert.equal(c.firstName,'Existing');
 await assert.rejects(customerMergeAction(p,q),/no longer empty/);
});

test('customer merge rechecks the source tag even when the preview had no changes',async()=>{
 const tag='scwoo-'+'a'.repeat(48),other='scwoo-'+'b'.repeat(48),id='gid://shopify/Customer/1';
 const customer={id,updatedAt:'2020-01-01T00:00:00Z',tags:[tag],defaultEmailAddress:{emailAddress:'demo@example.com'}};
 const query=async(q)=>{assert.match(q,/^query MergeCustomer/);return {customer}};
 const input={email:'demo@example.com',tags:[tag]};
 const approved=await previewCustomerMerge({input},id,query);
 assert.equal(await customerMergeAction(approved,query),null);
 customer.tags.push(other);
 await assert.rejects(customerMergeAction(approved,query),/identity conflict/i);
 await assert.rejects(previewCustomerMerge({input},id,query),/identity conflict/i);
});

test('customer merge appends only missing addresses and source tag, preserving default',async()=>{
 const addr={firstName:'Demo',lastName:'User',address1:'Road 1',city:'Dhaka',countryCode:'BD'},next={...addr,address1:'Road 2'};
 const tag='scwoo-'+ 'a'.repeat(48);
 const c={id:'gid://shopify/Customer/1',updatedAt:'2020-01-01',firstName:'Demo',lastName:'User',defaultEmailAddress:{emailAddress:'demo@example.com'},defaultPhoneNumber:null,tags:['merchant'],defaultAddress:{id:'gid://shopify/MailingAddress/1'},addressesV2:{nodes:[{...addr,countryCodeV2:'BD'}],pageInfo:{hasNextPage:false}}};
 const calls=[];
 const q=async(query,v)=>{
  if(query.startsWith('query MergeCustomer'))return {customer:structuredClone(c)};
  calls.push([query,v]);
  if(query.startsWith('mutation MergeCustomerAddress')){assert.ok(query.includes('setAsDefault:false'));c.addressesV2.nodes.push(v.address);return {customerAddressCreate:{address:{id:'gid://shopify/MailingAddress/2'},userErrors:[]}}}
  if(query.startsWith('mutation MergeCustomerIdentity')){c.tags.push(...v.tags);return {tagsAdd:{node:{id:c.id},userErrors:[]}}}
  throw Error('unexpected mutation');
 };
 const source={input:{email:'demo@example.com',firstName:'Different',lastName:'User',tags:[tag,'marketing']},addresses:[addr,next,next]};
 const p=await previewCustomerMerge(source,c.id,q);assert.deepEqual(p.addresses,[next]);assert.deepEqual(p.tags,[tag]);assert.equal(calls.length,0);
 await (await customerMergeAction(p,q))();assert.equal(calls.length,2);assert.equal(c.defaultAddress.id,'gid://shopify/MailingAddress/1');assert.equal(c.firstName,'Demo');assert.deepEqual(c.tags,['merchant',tag]);
 const repeat=await previewCustomerMerge(source,c.id,q);assert.equal(await customerMergeAction(repeat,q),null);
});
test('fill gallery only on explicitly mapped drafts with empty media',async()=>{
 const m=mockProduct();m.dest.status='DRAFT';m.dest.media={nodes:[]};
 const source={...product,images:[{src:origin+'/photo.png',alt:'Product'},{src:'https://other.example.com/x.png'},{src:origin+'/photo.png'}]};
 const fields={fillImages:true};const p=await previewMappedProduct(source,origin,{id:productId},null,m.query,{fields});
 assert.equal(p.images.length,1);assert.equal(p.images[0].originalSource,origin+'/photo.png');assert.equal(m.writes,0);
 m.dest.media.nodes.push({id:'gid://shopify/MediaImage/1'});await assert.rejects(mappedProductAction(p,m.query),/Gallery changed/);
 const repeat=await previewMappedProduct(source,origin,{id:productId},null,m.query,{fields});assert.equal(repeat.images.length,0);
});

test('mapped draft galleries send approved upload URLs to Shopify with canonical product ownership',async()=>{
 const m=mockProduct();m.dest.status='DRAFT';m.dest.media={nodes:[]};
 const upload='/wp-content/uploads/2026/12/photo.png',apiUrl='https://legacy.source.example.com';
 const source={...product,images:[{src:origin+upload,alt:'Product'},{src:'https://other.example.com'+upload}]};
 const query=async(document,variables)=>{
  if(document.startsWith('mutation FillMappedGallery')){
   assert.deepEqual(variables.media,[{originalSource:apiUrl+upload,mediaContentType:'IMAGE',alt:'Product'}]);
   m.dest.media.nodes.push({id:'gid://shopify/MediaImage/1'});
   return {productUpdate:{product:{id:productId},userErrors:[]}};
  }
  return m.query(document,variables);
 };
 const plan=await previewMappedProduct(source,origin,{id:productId},null,query,{
  fields:{fillImages:true},sourceConnection:{url:origin,apiUrl},
 });
 assert.equal(plan.origin,origin);
 assert.equal(plan.images[0].originalSource,apiUrl+upload);
 await (await mappedProductAction(plan,query))();
 assert.equal(m.dest.media.nodes.length,1);
});

test('targeted mapped edits can preserve Shopify field groups',async()=>{
 const m=mockProduct(),p=await previewMappedProduct(product,origin,{id:productId},null,m.query,{location});
 assert.ok(mappedGroups(p).includes('title'));assert.ok(mappedGroups(p).includes('stock'));
 const selected=selectMappedGroups(p,k=>k==='title');assert.deepEqual(Object.keys(selected.scalar),['title']);assert.equal(selected.patches.length,0);assert.equal(selected.quantities.length,0);
 await (await mappedProductAction(selected,m.query))();assert.equal(m.writes,1);assert.equal(m.dest.title,product.name);assert.equal(m.dest.variants.nodes[0].price,'90.00');
});
test('historical shipment metadata preserves safe references, not URLs or unrelated secrets',()=>{
 const source={...order,meta_data:[{key:'api_token',value:'secret-token'},{key:'_wc_shipment_tracking_items',value:[{tracking_provider:'Pathao',tracking_number:'ABC-123',date_shipped:'2020-01-02',tracking_link:'https://carrier.example/private?token=secret'},{tracking_provider:'https://bad.example',tracking_number:'https://bad.example'}]}]};
 const p=normalizeOrder(source,'tag','BDT');
 assert.deepEqual(JSON.parse(p.input.metafields[0].value),[{provider:'Pathao',number:'ABC-123',date:'2020-01-02'}]);
 assert.ok(!JSON.stringify(p).includes('secret'));assert.equal(JSON.parse(orderArchive(source,'review').shipment_history).length,1);
});
