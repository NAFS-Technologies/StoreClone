import test from 'node:test';
import assert from 'node:assert/strict';
import {portableMetafield,planMetafields,resolveMetafield,quantityUpdates,setQuantities,collectionSources,verifyProductState} from '../src/fidelity.mjs';
import {executeRollback} from '../src/execute.mjs';
import {createPlan} from '../src/planner.mjs';

const m={namespace:'custom',key:'material',type:'single_line_text_field',value:'Cotton'};
test('metafield safety, namespace and compare digest',()=>{
  assert.equal(portableMetafield(m),true);
  for(const bad of [{...m,namespace:'app--42'},{...m,type:'file_reference'},{...m,value:'gid://shopify/Product/2'}])assert.equal(portableMetafield(bad),false);
  assert.deepEqual(planMetafields([m],[{...m,value:'Silk',compareDigest:'digest'}],'merge',[],'dress'),[]);
  const plan=planMetafields([m],[{...m,value:'Silk',compareDigest:'digest'}],'overwrite',[],'dress');
  assert.equal(plan[0].compareDigest,'digest');assert.equal(plan[0].before,'Silk');
});
test('reference metafields only use explicit mapped destination IDs',()=>{
  const m={namespace:'custom',key:'related',type:'list.product_reference',value:'["gid://shopify/Product/1","gid://shopify/Product/2"]',compareDigest:null};
  const ids=new Map([['gid://shopify/Product/1','gid://shopify/Product/51']]);
  assert.throws(()=>resolveMetafield(m,ids),/Unmapped/);
  ids.set('gid://shopify/Product/2','gid://shopify/Product/52');
  assert.deepEqual(JSON.parse(resolveMetafield(m,ids).value),['gid://shopify/Product/51','gid://shopify/Product/52']);
});
test('existing stock update is compare-and-swap with stable operation key',async()=>{
  const target={inventoryItem:{id:'item',tracked:true,inventoryLevels:{nodes:[{location:{id:'d'},quantities:[{name:'available',quantity:8}]}]}}};
  const source={tracked:true,inventory:[{location:'s',quantity:11}]};
  assert.throws(()=>quantityUpdates(source,target,[{id:'d'}],{}),/Map each/);
  const quantities=quantityUpdates(source,target,[{id:'d'}],{s:'d'});
  assert.deepEqual(quantities,[{inventoryItemId:'item',locationId:'d',quantity:11,changeFromQuantity:8}]);
  const calls=[];const api={gql:async(...args)=>{calls.push(args);return {inventorySetQuantities:{userErrors:[]}}}};
  await setQuantities(api,'dest',quantities,'job:product');await setQuantities(api,'dest',quantities,'job:product');
  assert.equal(calls[0][2].key,calls[1][2].key);assert.match(calls[0][1],/@idempotent/);
});
test('automated rules map only portable legacy conditions',()=>{
  const sources=collectionSources({appliedDisjunctively:false,rules:[{column:'TAG',relation:'EQUALS',condition:'summer'},{column:'TITLE',relation:'CONTAINS',condition:'dress'}]});
  assert.equal(sources[0].source.inclusion.matchType,'ALL');
  assert.equal(sources[0].source.inclusion.conditions[0].productTag.relation,'TAGGED_WITH');
  assert.equal(collectionSources({rules:[{column:'PRODUCT_METAFIELD_DEFINITION',relation:'EQUALS',condition:'gid://shopify/MetafieldDefinition/1'}]}),null);
});
test('price-only variant update does not overwrite SKU or barcode',()=>{
  const options=[{optionName:'Size',name:'M'}];
  const source={source:'https://source.example.com',currency:'USD',warnings:[],products:[{id:'s',title:'Dress',handle:'dress',tags:[],options:[],images:[],variants:[{sku:'SOURCE',barcode:'123',price:'20',compareAtPrice:'25',optionValues:options}]}],collections:[],assets:[]};
  const target={id:'d',handle:'dress',updatedAt:'now',variants:[{id:'v',sku:'LOCAL',barcode:'456',price:'100',optionValues:options}]};
  const dest={currency:'BDT',products:[target],collections:[],locations:[]};
  const plan=createPlan(source,{mode:'merge',fields:['variants'],variantFields:['price'],fxRate:120,pricePct:10,rights:true,currencyConfirmed:true,products:'all'},dest);
  assert.deepEqual(plan.operations[0].variantUpdates,[{id:'v',price:'2640.00'}]);
  assert.deepEqual(plan.operations[0].before.variants,[{id:'v',price:'100'}]);
});
test('reconciliation distinguishes mismatch and unselected fields',()=>{
  const product={title:'Dress',vendor:'Local',variants:[]};
  assert.equal(verifyProductState(product,{action:'update',input:{title:'Dress'}}),true);
  assert.equal(verifyProductState(product,{action:'update',input:{title:'Wrong'}}),false);
});
test('reconciliation accepts Shopify serialization of description HTML',()=>{
  const product={descriptionHtml:'<p>Shirt<br>Trouser</p>',variants:[]};
  assert.equal(verifyProductState(product,{action:'create',input:{descriptionHtml:'<p>Shirt<br />Trouser</p>'}}),true);
  assert.equal(verifyProductState(product,{action:'create',input:{descriptionHtml:'<p>Shirt<br />Skirt</p>'}}),false);
});
test('rollback refuses post-import edits before mutation',async()=>{
  const calls=[];const api={gql:async(shop,query)=>{calls.push(query);if(query.includes('query State'))return {product:{id:'p',updatedAt:'changed',title:'new'}};if(query.includes('query VariantState'))return {product:{variants:{nodes:[],pageInfo:{hasNextPage:false}}}};throw Error('Unexpected mutation')}};
  const r=await executeRollback(api,'dest',[{kind:'product',id:'p',title:'Dress',rollback:{afterUpdatedAt:'original',before:{product:{title:'old'},variants:[],quantities:[]},after:{product:{title:'new'},variants:[],quantities:[]}}}]);
  assert.equal(r[0].status,'review_required');assert.match(r[0].error,/changed after import/);assert.ok(calls.every(x=>x.startsWith('query')));
});
