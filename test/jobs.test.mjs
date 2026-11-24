import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb,jobs,purgeShop} from '../src/db.mjs';
import {executePlan} from '../src/execute.mjs';
test('durable job state, tenant isolation, claim and recovery',()=>{
  const db=openDb(':memory:'),j=jobs(db);
  const id=j.create('a','scan',{url:'https://example.com'});
  assert.equal(j.get('b',id),null);assert.equal(j.cancel('b',id),false);
  const job=j.next();assert.equal(j.claim(job),true);assert.equal(j.claim(job),false);
  j.recover();assert.equal(j.get('a',id).status,'interrupted');
  purgeShop(db,'a');assert.equal(j.get('a',id),null);db.close();
});
test('approved import creates product and associates collection via mocked API',async()=>{
  const calls=[],records=[],mappings=[];
  const api={gql:async(shop,query,variables)=>{
    calls.push({shop,query,variables});
    if(query.includes('productByIdentifier'))return {productByIdentifier:null};
    if(query.includes('productSet'))return {productSet:{product:{id:'product-id'},userErrors:[]}};
    if(query.includes('collectionByIdentifier'))return {collectionByIdentifier:null};
    if(query.includes('collectionCreate'))return {collectionCreate:{collection:{id:'collection-id'},userErrors:[]}};
    if(query.includes('CollectionCheck'))return {collection:{id:'collection-id',ruleSet:null}};
    if(query.includes('Membership'))return {collection:{products:{nodes:[],pageInfo:{hasNextPage:false}}}};
    if(query.includes('collectionAddProducts'))return {collectionAddProducts:{collection:{id:'collection-id'},userErrors:[]}};
    throw Error('Unexpected mutation: '+query);
  }};
  const plan={source:'source',operations:[{kind:'product',action:'create',sourceId:'p',title:'Dress',handle:'dress',input:{title:'Dress',status:'DRAFT'},variantUpdates:[]},{kind:'collection',action:'create',sourceId:'c',title:'Dresses',handle:'dresses',input:{title:'Dresses'},memberIds:['p']}]};
  const r=await executePlan(api,'destination',plan,{checkpoint:x=>records.push(x.length),mapping:(...x)=>mappings.push(x)});
  assert.deepEqual(r.map(x=>x.status),['submitted','submitted']);assert.deepEqual(records,[1,2]);assert.deepEqual(mappings,[['source','p','product-id']]);assert.deepEqual(calls.at(-1).variables.productIds,['product-id']);
});
test('stale destination is rejected before mutation',async()=>{
  const calls=[];
  const api={gql:async(shop,query)=>{calls.push(query);return {product:{id:'p',updatedAt:'different'}}}};
  const plan={operations:[{kind:'product',action:'update',targetId:'p',expected:'previous',title:'Dress',sourceId:'p',input:{title:'Changed'}}]};
  const r=await executePlan(api,'destination',plan);
  assert.equal(r[0].status,'review_required');assert.equal(calls.length,1);assert.match(r[0].error,/changed since preview/);
});
