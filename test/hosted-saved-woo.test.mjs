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
