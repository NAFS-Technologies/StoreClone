import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {verifySession,seal,unseal,publicAddress,publicUrl,imageUrl,shopDomain} from '../src/security.mjs';
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(claims,secret='secret'){
  const h=b64({alg:'HS256',typ:'JWT'}),p=b64(claims);
  return h+'.'+p+'.'+createHmac('sha256',secret).update(h+'.'+p).digest('base64url');
}
test('valid Shopify session and invalid audience/signature/issuer/expiry',()=>{
  const now=10000,base={aud:'app',iss:'https://demo.myshopify.com/admin',dest:'https://demo.myshopify.com',exp:now+60,nbf:now-1,iat:now-1,sub:'123'};
  assert.deepEqual(verifySession(jwt(base),'app','secret',now),{shop:'demo.myshopify.com',user:'123'});
  for(const bad of [{aud:'other'},{iss:'https://wrong.myshopify.com/admin'},{exp:now-1},{dest:'https://evil.example.com'}])assert.throws(()=>verifySession(jwt({...base,...bad}),'app','secret',now));
  assert.throws(()=>verifySession(jwt(base,'wrong'),'app','secret',now));
});
test('AES GCM storage round trip and wrong key rejected',()=>{
  const key=randomBytes(32),value={access:'sensitive',refresh:'secret'};
  const encrypted=seal(value,key);assert.ok(!encrypted.includes('sensitive'));
  assert.deepEqual(unseal(encrypted,key),value);
  assert.throws(()=>unseal(encrypted,randomBytes(32)));
});
test('SSRF: nonpublic addresses and non-HTTPS hosts denied',()=>{
  for(const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.1.1','172.16.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','100.64.0.1'])assert.equal(publicAddress(ip),false,ip);
  assert.equal(publicAddress('8.8.8.8'),true);
  for(const url of ['http://demo.example.com','https://127.0.0.1','https://[::1]','https://2130706433','https://a.example.com:8443','https://user@a.example.com','https://localhost'])assert.throws(()=>publicUrl(url),undefined,url);
  assert.equal(imageUrl('https://evil.example.com/a.png','https://demo.example.com'),null);
  assert.equal(imageUrl('//cdn.shopify.com/s/files/a.png','https://demo.example.com'),'https://cdn.shopify.com/s/files/a.png');
  assert.throws(()=>shopDomain('example.com'));
});
