import test from 'node:test';
import assert from 'node:assert/strict';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {forgetWooBrowser,openWooConnection,readWooConnection,rememberWooBrowser,restoreWooBrowser,sealWooConnection,wooBrowserContext,writeWooConnection} from '../shopify-hosted/extensions/app-home/src/saved-woo.js';

const ownerId='gid://shopify/AppInstallation/1';
const conn=connection('https://example.com/woo','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const passphrase='A dedicated test passphrase';

test('saved WooCommerce credentials authenticate the ciphertext and Shopify installation',async()=>{
 const sealed=await sealWooConnection(ownerId,conn,passphrase);
 const another=await sealWooConnection(ownerId,conn,passphrase);
 assert.notEqual(sealed[0],another[0]);assert.notEqual(sealed[1],another[1]);
 assert.deepEqual(await openWooConnection(ownerId,sealed,passphrase),conn);
 await assert.rejects(openWooConnection(ownerId,sealed,'A different test passphrase'),/Check your passphrase/);
 await assert.rejects(openWooConnection('gid://shopify/AppInstallation/2',sealed,passphrase),/Check your passphrase/);
 const [salt,iv,data]=sealed;
 const changed=(data[0]==='a'?'b':'a')+data.slice(1);
 await assert.rejects(openWooConnection(ownerId,[salt,iv,changed],passphrase),/Check your passphrase/);
 await assert.rejects(sealWooConnection(ownerId,conn,'short'),/Passphrase/);
});

test('Shopify stores only encrypted connection data with a compare-and-set digest',async()=>{
 let metafield=null;
 const query=async(q,variables)=>{
  if((q.startsWith('query ReadAppField')&&variables.key==='woo_connection_v1'))return {currentAppInstallation:{id:ownerId,metafield}};
  if((q.startsWith('query ReadAppField')&&variables.key==='woo_api_route_v1'))return {currentAppInstallation:{id:ownerId,metafield:null}};
  const [field]=variables.fields;
  assert.equal(field.ownerId,ownerId);assert.equal(field.key,'woo_connection_v1');
  for(const value of [...Object.values(conn),passphrase])assert.ok(!field.value.includes(value));
  if(field.compareDigest!==(metafield?.compareDigest??null))return {metafieldsSet:{userErrors:[{code:'STALE_OBJECT'}]}};
  metafield={value:field.value,compareDigest:field.value};
  return {metafieldsSet:{metafields:[metafield],userErrors:[]}};
 };
 const empty=await readWooConnection(query);
 const sealed=await sealWooConnection(ownerId,conn,passphrase);
 const saved=await writeWooConnection(query,empty,sealed);
 assert.deepEqual(await readWooConnection(query),saved);
 await assert.rejects(writeWooConnection(query,empty,null),/saved connection/);
 await writeWooConnection(query,saved,null);
 assert.equal((await readWooConnection(query)).value,null);
});

test('browser reuse needs the same Shopify account, installation and current encrypted vault',async()=>{
 const browser=new Map();
 const storage={get:k=>browser.get(k),set:(k,v)=>browser.set(k,v),delete:k=>browser.delete(k)};
 const auth=sub=>({idToken:async()=>['header',btoa(JSON.stringify({sub})), 'signature'].join('.')});
 const runtime={auth:auth('staff-1'),storage};
 const snapshot={ownerId,digest:'revision-1',value:await sealWooConnection(ownerId,conn,passphrase)};
 const scope=await wooBrowserContext(ownerId,runtime);
 assert.equal(await rememberWooBrowser(scope,snapshot,conn),true);
 const stored=JSON.stringify([...browser.values()]);
 for(const value of [...Object.values(conn),passphrase,...snapshot.value])assert.ok(!stored.includes(value));
 assert.deepEqual(await restoreWooBrowser(scope,snapshot),conn);
 assert.equal(await restoreWooBrowser(await wooBrowserContext(ownerId,{...runtime,auth:auth('staff-2')}),snapshot),null);
 assert.equal(await restoreWooBrowser(scope,{...snapshot,ownerId:'gid://shopify/AppInstallation/2'}),null);
 assert.equal(await restoreWooBrowser(scope,{...snapshot,value:null}),null);
 assert.equal(await restoreWooBrowser(scope,{...snapshot,digest:'revision-2'}),null);
 assert.equal(await restoreWooBrowser(scope,{...snapshot,value:await sealWooConnection(ownerId,conn,passphrase)}),null);
 await forgetWooBrowser(scope);
 assert.equal(browser.size,0);
 assert.equal(await restoreWooBrowser(scope,snapshot),null);
});

test('saved WooCommerce route changes preserve the encrypted vault and remembered browser unlock',async()=>{
 const encrypted=await sealWooConnection(ownerId,conn,passphrase);
 const route={canonicalUrl:conn.url,apiUrl:'https://woo-legacy.example.com/woo'};
 let metafield={value:JSON.stringify({encrypted}),compareDigest:'direct'};
 let routeField=null;
 const query=async(q,{key,fields})=>{
  if(q.startsWith('query'))return {currentAppInstallation:{id:ownerId,metafield:key==='woo_connection_v1'?metafield:routeField}};
  const [field]=fields;
  assert.equal(field.key,'woo_connection_v1');
  assert.equal(field.compareDigest,metafield.compareDigest);
  metafield={value:field.value,compareDigest:'saved'};
  return {metafieldsSet:{metafields:[metafield],userErrors:[]}};
 };
 const slots=new Map();
 const browser={ownerId,scope:'locked',slot:'test',storage:{get:k=>slots.get(k),set:(k,v)=>slots.set(k,v)}};
 const direct=await readWooConnection(query);
 assert.equal(direct.route,undefined);
 assert.ok(await rememberWooBrowser(browser,direct,conn));
 routeField={value:JSON.stringify({route}),compareDigest:'routed'};
 const routed=await readWooConnection(query);
 assert.deepEqual(routed.route,route);
 assert.deepEqual(routed.value,encrypted);
 assert.equal(routed.digest,direct.digest);
 assert.deepEqual(await restoreWooBrowser(browser,routed),conn);
 const saved=await writeWooConnection(query,routed,encrypted);
 assert.deepEqual(JSON.parse(metafield.value),{encrypted});
 await writeWooConnection(query,saved,null);
 assert.deepEqual(JSON.parse(metafield.value),{encrypted:null});
 assert.deepEqual((await readWooConnection(query)).route,route);
 for(const value of [{},{route:{...route,apiUrl:'https://unrelated.example.net/woo'}}]){
  routeField={...routeField,value:JSON.stringify(value)};
  await assert.rejects(readWooConnection(query));
 }
});

test('WooCommerce uses only the validated HTTPS transport while keeping the purchase source identity', async()=>{
 const {wooApiConnection,wooApiOrigin,wooProductKey,wooRead}=await import('../shopify-hosted/extensions/app-home/src/woo.js');
 const {normalizeWooRoute,routeWooConnection}=await import('../shopify-hosted/extensions/app-home/src/woo-origin.js');
 const route={canonicalUrl:conn.url,apiUrl:'https://woo-legacy.example.com/woo'};
 const routed=routeWooConnection(conn,route);
 assert.equal(routed.url,conn.url);
 assert.deepEqual(wooApiConnection(routed),routed);
 assert.deepEqual(wooApiConnection(conn),conn);
 assert.equal(wooApiOrigin(conn),conn.url);
 assert.equal(wooApiOrigin(routed),route.apiUrl);
 assert.equal(wooProductKey(routed.url,123),wooProductKey(conn.url,123));
 await wooRead(routed,async(url,options)=>{
  assert.equal(url,route.apiUrl+'/wp-json/wc/v3/orders?include=123');
  assert.equal(options.headers.Authorization,'Basic '+btoa(conn.key+':'+conn.secret));
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  return Response.json([{id:123}]);
 })('orders',{include:123});
 assert.throws(()=>routeWooConnection(connection(route.apiUrl,conn.key,conn.secret),route));
 assert.throws(()=>wooRead({...conn,apiUrl:'https://other.example.net/woo'},()=>assert.fail('Unexpected request')));
 for(const apiUrl of [
  'http://woo-legacy.example.com/woo','https://example.com/woo','https://woo-legacy.example.com.evil.net/woo',
  'https://woo-legacy.example.com/other','https://woo-legacy.example.com:443/woo',
  'https://user:password@woo-legacy.example.com/woo','https://woo-legacy.example.com/woo?',
  'https://woo-legacy.example.com/woo#',
 ]) assert.throws(()=>normalizeWooRoute({...route,apiUrl}),apiUrl);
});
