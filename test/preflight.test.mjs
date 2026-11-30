import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSchema} from 'graphql';
import {collectDocuments,repositoryDocuments,validateDocuments,missingScopes,requiredScopes,readConfig,readOnlyGql} from '../scripts/shopify-preflight.mjs';

test('collects actual repository GraphQL documents including concatenated fields',()=>{
  const docs=repositoryDocuments();
  assert.ok(docs.length>=25);
  assert.ok(docs.some(d=>d.query.includes('mutation Set(')));
  assert.ok(docs.some(d=>d.query.includes('query Source(')&&d.query.includes('descriptionHtml')));
  assert.ok(docs.some(d=>d.query.includes('query Menus(')&&d.query.includes('resourceId')));
});
test('static document collection fails closed when query is dynamic',()=>{
  assert.throws(()=>collectDocuments({'x.mjs':'api.gql(shop, getQuery())'}),/Cannot statically resolve/);
  const docs=collectDocuments({'x.mjs':"export const FIELDS='name';", 'y.mjs':"api.gql(shop,'query Shop { shop {'+FIELDS+'} }')"});
  const schema=buildSchema('type Query { shop: Shop } type Shop { name: String }');
  assert.deepEqual(validateDocuments(schema,docs),[]);
  assert.equal(validateDocuments(buildSchema('type Query { shop: String }'),docs).length,1);
});
test('scope checks and distinct test shop configuration',()=>{
  assert.deepEqual(requiredScopes('[access_scopes]\nscopes = "read_products,write_products"'),['read_products','write_products']);
  assert.deepEqual(missingScopes(['read_products','write_inventory'],['write_products']),['write_inventory']);
  const env={STORECLONE_TEST_SOURCE_SHOP:'a.myshopify.com',STORECLONE_TEST_SOURCE_TOKEN:'x',STORECLONE_TEST_DESTINATION_SHOP:'b.myshopify.com',STORECLONE_TEST_DESTINATION_TOKEN:'y'};
  assert.equal(readConfig(env).length,2);
  assert.throws(()=>readConfig({...env,STORECLONE_TEST_DESTINATION_SHOP:'a.myshopify.com'}),/distinct/);
  assert.throws(()=>readConfig({...env,STORECLONE_TEST_DESTINATION_TOKEN:''}),/Missing/);
});
test('preflight prohibits writes and verifies returned API version',async()=>{
  let calls=0;const fetcher=async()=>{calls++;return {ok:true,headers:{get:()=> '2026-07'},json:async()=>({data:{shop:{}}})}};
  const shop={domain:'a.myshopify.com',token:'example'};
  await assert.rejects(readOnlyGql(shop,'mutation M { productDelete }',{fetcher}),/read-only/);
  assert.equal(calls,0);
  await assert.rejects(readOnlyGql(shop,'query Q { shop { name } }',{fetcher}),/Unexpected Shopify API version/);
  assert.equal(calls,1);
});


test('hosted live schema preflight refuses non-development or mismatched stores before schema introspection',async()=>{
 const {verifyDevelopmentShop}=await import('../scripts/hosted-preflight.mjs');
 const config={domain:'fixture.myshopify.com',token:'not-a-real-token'};
 for(const [domain,partnerDevelopment,valid] of [['fixture.myshopify.com',true,true],['fixture.myshopify.com',false,false],['different.myshopify.com',true,false]]){
  let calls=0;const options={fetcher:async(url,req)=>{calls++;assert.match(JSON.parse(req.body).query,/^query HostedDevelopmentGuard/);assert.equal(req.redirect,'error');return {ok:true,headers:{get:()=> '2026-10'},json:async()=>({data:{shop:{myshopifyDomain:domain,plan:{partnerDevelopment}}}})}}};
  if(valid)assert.equal(await verifyDevelopmentShop(config,options),true);else await assert.rejects(verifyDevelopmentShop(config,options),/development store/);
  assert.equal(calls,1);
 }
});
