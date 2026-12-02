import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {readShopifyStockOwners} from '../shopify-hosted/extensions/catalog-audit/src/targeted-shopify-stock.js';

const gid=(type,id)=>`gid://shopify/${type}/${id}`;
const shop={id:gid('Shop',1),name:'Audit store',myshopifyDomain:'audit.myshopify.com',currencyCode:'BDT'};
const location={id:gid('Location',7),name:'Shop location',isActive:true};
const level=quantity=>({location:{id:location.id},quantities:[{name:'available',quantity}]});
const variant=(id,sku,quantity,{tracked=true,inventoryQuantity=27,status='ACTIVE',owner=id}={})=>({
 id:gid('ProductVariant',id),sku,inventoryQuantity,inventoryPolicy:'DENY',product:{id:gid('Product',owner),handle:`product-${owner}`,status},
 inventoryItem:{id:gid('InventoryItem',id),tracked,requiresShipping:true,inventoryLevel:quantity===null?null:level(quantity)},
});

function fixture(variants=[],alter=data=>data){
 const calls=[];
 const query=async(document,variables)=>{
  const [operation]=parse(document).definitions;
  assert.equal(operation.operation,'query');
  assert.equal(variables.location,location.id);
  const call={name:operation.name.value,variables,terms:[]};
  calls.push(call);
  const data={shop,location};
  if(call.name==='StoreCloneTargetedStockOwners'){
   assert.equal(variables.first,100);
   assert.match(document,/inventoryLevel\(locationId:\$location\)\{location\{id\} quantities\(names:\["available"\]\)/);
   const selectors=variables.q.match(/sku:"(?:\\.|[^"\\])*"/gu);
   assert.ok(selectors?.length&&selectors.length<=25);
   assert.equal(selectors.join(' OR '),variables.q);
   call.terms=selectors.map(token=>token.slice(5,-1).replace(/\\(.)/gu,'$1'));
   data.productVariants={nodes:variants.filter(row=>call.terms.some(sku=>row.sku?.trim().toLowerCase().includes(sku.toLowerCase()))),pageInfo:{hasNextPage:false}};
  }else assert.equal(call.name,'StoreCloneTargetedStockScope');
  return alter(structuredClone(data),call,calls);
 };
 const read=(skus,options={})=>readShopifyStockOwners(shop.myshopifyDomain,{skus,location:location.id,query,...options});
 return {read,calls};
}

test('reads all exact normalized SKU owners and keeps zero, negative, untracked and missing distinct',async()=>{
 const rows=[variant(1,' Shared ',9,{tracked:false,inventoryQuantity:null}),variant(2,'shared',0),variant(3,'shared-plus',99),
  variant(4,'Other',null),variant(5,'negative',-2,{status:'UNLISTED'})];
 const {read,calls}=fixture(rows,(data,_call,history)=>{
  if(history.length===2)data.productVariants.nodes.reverse();
  return data;
 });
 const progress=[];
 const report=await read(['shared','SHARED',' Other ','No Match','NEGATIVE'],{onProgress:event=>progress.push(event)});
 assert.deepEqual(report.shop,shop);
 assert.deepEqual(report.location,location);
 assert.deepEqual([...report.bySku.keys()],['shared','other','no match','negative']);
 assert.deepEqual(report.bySku.get('shared').map(row=>[row.id,row.available,row.inventoryItem.tracked]),[
  [rows[0].id,null,false],[rows[1].id,0,true],
 ]);
 assert.equal(report.bySku.get('shared')[1].inventoryQuantity,27);
 assert.equal(report.bySku.get('other')[0].available,null);
 assert.equal(report.bySku.get('other')[0].inventoryItem.tracked,true);
 assert.deepEqual(report.bySku.get('no match'),[]);
 assert.equal(report.bySku.get('negative')[0].available,-2);
 assert.deepEqual(calls.map(call=>call.terms),[['SHARED','Other','No Match','NEGATIVE'],['SHARED','Other','No Match','NEGATIVE']]);
 assert.deepEqual(progress.map(({done,total,pass})=>[done,total,pass]),[[4,4,'scan'],[4,4,'verify']]);
});

test('batches SKU terms, escapes an input that resembles search syntax, and checks an empty scope',async()=>{
 const suspicious='Lead") OR status:active*\\(literal)';
 const skus=[suspicious,...Array.from({length:25},(_,i)=>`SKU-${i}`)];
 const {read,calls}=fixture([variant(1,suspicious,5)]);
 const {bySku}=await read(skus);
 assert.equal(bySku.get(suspicious.toLowerCase())[0].available,5);
 assert.deepEqual(calls.map(call=>call.terms.length),[25,1,25,1]);
 assert.equal(calls[0].terms[0],suspicious);
 assert.match(calls[0].variables.q,/\\"\\\) OR status\\:active\\\*/);
 const empty=await read([]);
 assert.deepEqual(empty.location,location);
 assert.equal(empty.bySku.size,0);
 assert.equal(calls.at(-1).name,'StoreCloneTargetedStockScope');
 await assert.rejects(read(['valid\nother']),/valid SKUs/);
 await assert.rejects(read(['valid'],{location:'gid://shopify/Product/1'}),/Shopify shop and inventory location/);
 assert.equal(calls.length,5);
});

test('holds a partial owner page or invalid native IDs and stock evidence',async t=>{
 const row=variant(1,'sku',1);
 for(const [label,change,message] of [
  ['unread next page',data=>{data.productVariants.pageInfo.hasNextPage=true;},/complete SKU owner page/],
  ['missing pagination',data=>{delete data.productVariants.pageInfo;},/complete SKU owner page/],
  ['repeated owner',data=>{data.productVariants.nodes.push(row);},/repeated variant ID/],
  ['repeated inventory item',data=>{data.productVariants.nodes.push({...row,id:gid('ProductVariant',2)});},/repeated SKU owner or inventory item ID/],
  ['wrong variant GID type',data=>{data.productVariants.nodes[0].id=gid('Product',1);},/invalid variant ID/],
  ['wrong product GID type',data=>{data.productVariants.nodes[0].product.id=gid('InventoryItem',1);},/invalid SKU owner/],
  ['wrong inventory GID type',data=>{data.productVariants.nodes[0].inventoryItem.id=gid('Product',1);},/invalid SKU owner/],
  ['misdirected level',data=>{data.productVariants.nodes[0].inventoryItem.inventoryLevel.location.id=gid('Location',8);},/invalid available stock/],
  ['malformed quantity',data=>{data.productVariants.nodes[0].inventoryItem.inventoryLevel.quantities[0].quantity='0';},/invalid available stock/],
  ['unverified level',data=>{delete data.productVariants.nodes[0].inventoryItem.inventoryLevel;},/invalid available stock/],
  ['wrong store',data=>{data.shop.myshopifyDomain='other.myshopify.com';},/destination changed/],
  ['wrong location',data=>{data.location.id=gid('Location',8);},/selected inventory location/],
 ])await t.test(label,async()=>{
  const {read,calls}=fixture([row],data=>{change(data);return data;});
  await assert.rejects(read(['sku']),message);
  assert.equal(calls.length,1);
 });
});

test('rechecks stock, owner membership, captured fields and location identity at the end',async t=>{
 const row=variant(1,'sku',4);
 for(const [label,change] of [
  ['available quantity',data=>{data.productVariants.nodes[0].inventoryItem.inventoryLevel.quantities[0].quantity=5;}],
  ['new exact owner',data=>{data.productVariants.nodes.push(variant(2,'sku',4));}],
  ['shipping requirement',data=>{data.productVariants.nodes[0].inventoryItem.requiresShipping=false;}],
  ['renamed location',data=>{data.location.name='Renamed';}],
 ])await t.test(label,async()=>{
  const {read,calls}=fixture([row],(data,_call,history)=>{if(history.length===2)change(data);return data;});
  await assert.rejects(read(['sku']),/ownership or inventory changed/);
  assert.equal(calls.length,2);
 });
});

test('honors cancellation before scope reads and between owner passes',async()=>{
 const {read,calls}=fixture([variant(1,'sku',4)]);
 await assert.rejects(read([],{stop:()=>true}),/stock audit stopped/);
 assert.deepEqual(calls,[]);
 let stopping=false;
 await assert.rejects(read(['sku'],{stop:()=>stopping,onProgress:()=>{stopping=true;}}),/stock audit stopped/);
 assert.equal(calls.length,1);
});
