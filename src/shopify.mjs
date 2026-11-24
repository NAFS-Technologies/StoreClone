import { seal,unseal,shopDomain } from './security.mjs';
const VERSION='2026-10';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
export function shopify(db,{key,secret,encryptionKey}){
  const locks=new Map();
  async function locked(shop,fn){
    const before=locks.get(shop)||Promise.resolve();
    const task=before.catch(()=>{}).then(fn);locks.set(shop,task);
    try{return await task}finally{if(locks.get(shop)===task)locks.delete(shop)}
  }
  async function requestToken(shop,params){
    const response=await fetch('https://'+shopDomain(shop)+'/admin/oauth/access_token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:key,client_secret:secret,...params}),redirect:'error',signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw Error('Shopify token exchange failed ('+response.status+')');
    const token=await response.json();
    if(!token.access_token||!token.refresh_token||!Number.isFinite(token.expires_in))throw Error('Shopify did not return an expiring offline token');
    const data={access:token.access_token,refresh:token.refresh_token,expires:Date.now()+token.expires_in*1000};
    db.prepare('INSERT INTO shops VALUES(?,?) ON CONFLICT(shop) DO UPDATE SET token=excluded.token').run(shop,seal(data,encryptionKey));
    return data.access;
  }
  async function token(shop,session){
    return locked(shop,async()=>{
      const row=db.prepare('SELECT token FROM shops WHERE shop=?').get(shop);
      const stored=row?unseal(row.token,encryptionKey):null;
      if(stored&&stored.expires>Date.now()+60000)return stored.access;
      if(stored){
        try{return await requestToken(shop,{grant_type:'refresh_token',refresh_token:stored.refresh})}
        catch(e){if(!session)throw e}
      }
      if(!session)throw Error('Store must reopen StoreClone to authorize access');
      return requestToken(shop,{grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',subject_token:session,subject_token_type:'urn:ietf:params:oauth:token-type:id_token',requested_token_type:'urn:shopify:params:oauth:token-type:offline-access-token',expiring:'1'});
    });
  }
  async function gql(shop,query,variables={},session){
    const isRead=query.trimStart().startsWith('query');
    for(let attempt=0;attempt<5;attempt++){
      const access=await token(shop,session);
      const response=await fetch('https://'+shopDomain(shop)+'/admin/api/'+VERSION+'/graphql.json',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Shopify-Access-Token':access},body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(60000)});
      if(response.status===429||(isRead&&response.status>=500)){await wait(1000*2**attempt);continue;}
      if(!response.ok)throw Error('Shopify API returned HTTP '+response.status);
      const body=await response.json();
      if(body.errors?.length){
        if(body.errors.every(e=>e.extensions?.code==='THROTTLED')){await wait(1000*2**attempt);continue;}
        throw Error(body.errors.map(e=>e.message).join('; '));
      }
      if(!body.data)throw Error('Missing Shopify response data');
      const t=body.extensions?.cost?.throttleStatus;
      if(t&&t.currentlyAvailable<100&&t.restoreRate)await wait(Math.min(5000,Math.ceil((100-t.currentlyAvailable)/t.restoreRate*1000)));
      return body.data;
    }
    throw Error('Shopify API throttling retries exhausted');
  }
  return {token,gql};
}
export function checked(data,key){
  const result=data?.[key];
  if(!result)throw Error('Missing '+key+' response');
  if(result.userErrors?.length)throw Error(result.userErrors.map(e=>e.message).join('; '));
  return result;
}
export async function pages(fetchPage,limit=50000){
  const out=[];let after=null;
  do{
    const page=await fetchPage(after);
    if(!page||!Array.isArray(page.nodes)||!page.pageInfo)throw Error('Invalid Shopify connection');
    out.push(...page.nodes);
    if(out.length>limit)throw Error('Catalog exceeds configured scan limit');
    if(!page.pageInfo.hasNextPage)return out;
    if(!page.pageInfo.endCursor||page.pageInfo.endCursor===after)throw Error('Shopify pagination did not advance');
    after=page.pageInfo.endCursor;
  }while(true);
}
