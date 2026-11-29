import { createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import ipaddr from 'ipaddr.js';

export function shopDomain(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(value)) throw Error('Invalid Shopify shop domain');
  return value.toLowerCase();
}
export function equal(a,b) {
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
export function verifySession(token,key,secret,now=Math.floor(Date.now()/1000)) {
  const parts=String(token||'').split('.');
  if(parts.length!==3) throw Error('Invalid session token');
  const [h,p,s]=parts;
  if(!equal(createHmac('sha256',secret).update(h+'.'+p).digest('base64url'),s)) throw Error('Invalid session signature');
  const header=JSON.parse(Buffer.from(h,'base64url')), claims=JSON.parse(Buffer.from(p,'base64url'));
  if(header.alg!=='HS256'||claims.aud!==key||!Number.isFinite(claims.exp)||!Number.isFinite(claims.nbf)||!Number.isFinite(claims.iat)||claims.exp<=now||claims.nbf>now+5||claims.iat>now+5||claims.exp-claims.iat>120||typeof claims.sub!=='string') throw Error('Expired or invalid session');
  const dest=new URL(claims.dest), shop=shopDomain(dest.hostname);
  if(dest.origin!=='https://'+shop||dest.pathname!=='/'||claims.iss!=='https://'+shop+'/admin') throw Error('Invalid session issuer');
  return {shop,user:claims.sub};
}
export function seal(value,key) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
  return [iv,cipher.getAuthTag(),encrypted].map(x=>x.toString('base64url')).join('.');
}
export function unseal(value,key) {
  const [iv,tag,data]=value.split('.').map(x=>Buffer.from(x,'base64url'));
  const cipher=createDecipheriv('aes-256-gcm',key,iv); cipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([cipher.update(data),cipher.final()]));
}
export function publicAddress(address) {
  try { return ipaddr.process(address).range()==='unicast'; } catch { return false; }
}
export function publicUrl(value) {
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname.includes('.')||url.hostname.endsWith('.')||ipaddr.isValid(url.hostname.replace(/^\[|\]$/g,''))) throw Error('Only public HTTPS hostnames are supported');
  return url;
}
export async function safeGet(value,{maxBytes=12_000_000,redirects=3,binary=false,authorization,responseHeaders=false}={}) {
  const url=publicUrl(value);
  if(authorization!==undefined&&(typeof authorization!=='string'||!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(authorization)||redirects!==0))throw Error('Authenticated source requests must not follow redirects');
  const addresses=await lookup(url.hostname,{all:true,verbatim:true});
  if(!addresses.length||addresses.some(x=>!publicAddress(x.address))) throw Error('Source resolves to a non-public network');
  const chosen=addresses.find(x=>x.family===4)||addresses[0];
  const result=await new Promise((resolve,reject)=>{
    const req=https.request(url,{method:'GET',agent:false,lookup:(_h,opts,cb)=>opts.all?cb(null,[chosen]):cb(null,chosen.address,chosen.family),headers:{'User-Agent':'StoreClone/0.1 catalog migration','Accept':binary?'image/jpeg,image/png,image/webp,image/gif':'application/json,text/html',...(authorization?{Authorization:authorization}:{})}},res=>{
      const code=res.statusCode;
      if(code>=300&&code<400){res.resume();return resolve({code,location:res.headers.location});}
      if(code!==200){res.resume();return reject(Error('Source returned HTTP '+code));}
      const chunks=[];let count=0;
      res.on('data',c=>{count+=c.length;if(count>maxBytes)req.destroy(Error('Source response exceeded size limit'));else chunks.push(c)});
      res.on('error',reject);res.on('end',()=>resolve({code,body:binary?Buffer.concat(chunks):Buffer.concat(chunks).toString('utf8'),totalPages:res.headers['x-wp-totalpages'],total:res.headers['x-wp-total']}));
    });
    const deadline=setTimeout(()=>req.destroy(Error('Source request timed out')),20000);
    req.on('close',()=>clearTimeout(deadline));req.on('error',reject);req.end();
  });
  if(result.code>=300&&result.code<400){
    if(!redirects||!result.location)throw Error('Source redirected too many times');
    return safeGet(new URL(result.location,url).href,{maxBytes,redirects:redirects-1,binary,responseHeaders});
  }
  return responseHeaders?{body:result.body,totalPages:result.totalPages,total:result.total}:result.body;
}
// Only Shopify-hosted public image URLs are passed to Shopify's remote file fetcher.
export function imageUrl(value,origin) {
  try {
    const u=publicUrl(new URL(value,origin).href);
    if(u.hostname==='cdn.shopify.com'||u.hostname==='cdn.shopifycdn.net')return u.href;
    if(u.hostname.endsWith('.myshopify.com')&&u.pathname.startsWith('/cdn/shop/'))return u.href;
    // Shopify custom-domain CDN assets can usually be served from the source shop,
    // but are not trusted until staged upload support is added.
    return null;
  } catch {return null;}
}
