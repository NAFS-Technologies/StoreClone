import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareImport} from '../shopify-hosted/extensions/app-home/src/catalog.js';
import {readDestination,mergeCollectionMembers} from '../shopify-hosted/extensions/app-home/src/admin.js';
import {auditProduct,auditCollection} from '../shopify-hosted/extensions/app-home/src/catalog-audit.js';
import {previewMappedProduct,mappedProductAction} from '../shopify-hosted/extensions/app-home/src/mapped-updates.js';
import {connection,prepareWooImport} from '../shopify-hosted/extensions/app-home/src/woo.js';

const origin='https://source.example.com',domain='target.myshopify.com';
const productId='gid://shopify/Product/1',variantId='gid://shopify/ProductVariant/1',collectionId='gid://shopify/Collection/1';
const target=()=>({domain,currency:'BDT',products:new Map(),collections:new Map()});
const marker=JSON.stringify([origin,'woo:1']);

test('storefront scanning rejects partial page overlap and renamed duplicate source IDs',async()=>{
 const first=Array.from({length:250},(_,i)=>({id:i+1,handle:'item-'+i,title:'Item '+i}));
 for(const repeated of [{...first[0]}, {...first[0],handle:'renamed-item'}]){
  await assert.rejects(prepareImport(origin,100,target,async url=>{
   const u=new URL(url),body=u.pathname==='/collections.json'?{collections:[]}:
    {products:u.searchParams.get('page')==='1'?first:[repeated,{id:251,handle:'new-item',title:'New item'}]};
   return {ok:true,json:async()=>body};
  }),/pagination repeated or changed/);
 }
});

test('destination scan rejects duplicate handles and IDs across pages',async()=>{
 const first={id:productId,handle:'first'};
 for(const repeated of [{...first,id:'gid://shopify/Product/2'}, {...first,handle:'renamed'}]){
  await assert.rejects(readDestination(async(q,v)=>{
   if(q.startsWith('query Destination'))return {shop:{myshopifyDomain:domain,currencyCode:'BDT'}};
   if(q.startsWith('query CollectionHandles'))return {collections:{nodes:[],pageInfo:{hasNextPage:false}}};
   return {products:{nodes:[v.after?repeated:first],pageInfo:{hasNextPage:!v.after,endCursor:v.after?null:'next'}}};
  }),/Destination catalog changed/);
 }
});

test('reconciliation and collection merging never accept missing continuation cursors',async()=>{
 const connection={nodes:[],pageInfo:{hasNextPage:true,endCursor:null}};
 await assert.rejects(auditProduct({input:{variants:[]}},productId,async()=>({product:{id:productId,variants:connection}})),/pagination/);
 await assert.rejects(auditCollection({input:{}},collectionId,[],async()=>({collection:{id:collectionId,products:connection}})),/pagination/);
 let writes=0;
 await assert.rejects(mergeCollectionMembers({existingId:collectionId,sourceId:'woo:1'},origin,[productId],async q=>{
  if(q.startsWith('mutation'))writes++;
  return {collection:{id:collectionId,updatedAt:'2026-01-01',metafield:{value:marker},products:connection}};
 }),/membership audit/);
 assert.equal(writes,0);
});

test('paginated audits reject a resource edited between pages',async()=>{
 for(const kind of ['product','collection']){
  let page=0;
  const query=async()=>{
   page++;
   return {[kind]:{id:kind==='product'?productId:collectionId,updatedAt:'revision-'+page,
    [kind==='product'?'variants':'products']:{nodes:[],pageInfo:{hasNextPage:page===1,endCursor:page===1?'next':null}}}};
  };
  await assert.rejects(kind==='product'?auditProduct({input:{variants:[]}},productId,query):auditCollection({input:{}},collectionId,[],query),/changed during audit/);
 }
});

function mappedFixture(){
 const source={id:1,type:'simple',name:'New title',sku:'ONE',price:'15.00',regular_price:'20.00',meta_data:[{key:'_wc_cog_cost',value:'5.00'}]};
 const dest={id:productId,handle:'one',status:'DRAFT',title:'Old title',descriptionHtml:'',vendor:'',productType:'',updatedAt:'2026-01-01T00:00:00Z',metafield:{value:marker},
  variants:{nodes:[{id:variantId,sku:'ONE',price:'10.00',compareAtPrice:null,inventoryItem:{id:'gid://shopify/InventoryItem/1',unitCost:{amount:'2.00'}}}],pageInfo:{hasNextPage:false}}};
 let writes=0;
 return {source,dest,query:async q=>{if(q.startsWith('mutation'))writes++;return {product:structuredClone(dest)}},get writes(){return writes}};
}

test('mapped updates refuse changed before-values even when updatedAt is unchanged',async()=>{
 const edits=[p=>p.title='Merchant title',p=>p.variants.nodes[0].price='12.00',p=>p.variants.nodes[0].sku='MERCHANT',p=>p.variants.nodes[0].inventoryItem.unitCost.amount='3.00'];
 for(const edit of edits){
  const m=mappedFixture(),preview=await previewMappedProduct(m.source,origin,{id:productId},null,m.query);
  edit(m.dest);
  await assert.rejects(mappedProductAction(preview,m.query),/changed since preview/);
  assert.equal(m.writes,0);
 }
});

test('missing variants cannot silently replace unknown or shared source inventory with zero stock',async()=>{
 for(const sourceStock of [{manage_stock:true,stock_quantity:null},{manage_stock:'parent'}]){
  const m=mappedFixture();
  m.dest.options=[{id:'gid://shopify/ProductOption/1',name:'Size'}];
  m.dest.variants.nodes[0].selectedOptions=[{name:'Size',value:'Small'}];
  const source={...m.source,type:'variable',variations:[1,2],attributes:[{id:1,name:'Size',variation:true}]};
  const rows=[{id:1,sku:'ONE',price:'10',regular_price:'10',attributes:[{id:1,option:'Small'}]},
   {id:2,sku:'TWO',price:'15',regular_price:'20',attributes:[{id:1,option:'Large'}],...sourceStock}];
  await assert.rejects(previewMappedProduct(source,origin,{id:productId},async()=>({body:rows,total:'2',pages:'1'}),m.query,
   {location:'gid://shopify/Location/1',fields:{addVariants:true}}),/stock is unknown|Shared parent stock/);
  assert.equal(m.writes,0);
 }
});

test('shipping-only WooCommerce tax status does not enable product taxes and audits verify tax and stock policy',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const product={id:1,slug:'one',type:'simple',name:'One',price:'10',regular_price:'10',tax_status:'shipping'};
 const plan=await prepareWooImport(conn,{fields:{collections:false}},target,async url=>{
  const path=new URL(url).pathname,body=path.endsWith('/woocommerce_currency')?{value:'BDT'}:path.endsWith('/products')?[product]:[];
  return {ok:true,status:200,json:async()=>body,headers:{get:k=>Array.isArray(body)?String(k==='x-wp-total'?body.length:Math.ceil(body.length/100)):null}};
 });
 const variant=plan.products[0].input.variants[0];
 assert.equal(variant.taxable,false);
 const expected={...variant,inventoryPolicy:'CONTINUE'};
 const actual={...variant,inventoryPolicy:'DENY',taxable:true,id:variantId,selectedOptions:[{name:'Title',value:'Default Title'}]};
 const audit=await auditProduct({input:{variants:[expected]}},productId,async()=>({product:{id:productId,variants:{nodes:[actual],pageInfo:{hasNextPage:false}}}}));
 assert.ok(audit.issues.includes('taxable differs'));assert.ok(audit.issues.includes('inventoryPolicy differs'));
});
