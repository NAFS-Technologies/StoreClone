const PARTNER_VERSION='2026-10';
const SUBSCRIPTION_QUERY='query ActiveSubscription($appId:ID!,$shopId:ID!){activeSubscription(appId:$appId,shopId:$shopId){shop{id myshopifyDomain} billingPeriod cancelAtEndOfCycle trialEndsAt currentBillingCycle{startTime endTime} items{handle description price{__typename active currency ... on FlatRatePrice{amount}} usage{quantity cost{amount currencyCode}}}}}';
export function pricingConfig(env){
  const handle=String(env.SHOPIFY_APP_HANDLE||''),partnerId=String(env.SHOPIFY_PARTNER_ID||''),appId=String(env.SHOPIFY_PARTNER_APP_ID||''),token=String(env.SHOPIFY_PARTNER_ACCESS_TOKEN||'');
  const configured=/^[a-z0-9][a-z0-9-]{0,100}$/.test(handle)&&/^\d+$/.test(partnerId)&&/^gid:\/\/shopify\/App\/\d+$/.test(appId)&&!!token;
  return configured?{handle,partnerId,appId,token}:null;
}
export function pricingUrl(shop,handle){
  if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)||!/^[a-z0-9][a-z0-9-]{0,100}$/.test(handle))throw Error('Invalid pricing link');
  return 'https://admin.shopify.com/store/'+shop.replace(/\.myshopify\.com$/,'')+'/charges/'+handle+'/pricing_plans';
}
export async function subscriptionStatus(config,shop,shopId,{fetcher=fetch}={}){
  if(!config)return {status:'not_configured'};
  const url=pricingUrl(shop,config.handle);
  try{
    if(!/^gid:\/\/shopify\/Shop\/\d+$/.test(shopId))throw Error('Invalid shop');
    const response=await fetcher('https://partners.shopify.com/'+config.partnerId+'/api/'+PARTNER_VERSION+'/graphql.json',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),headers:{'Content-Type':'application/json','X-Shopify-Access-Token':config.token},body:JSON.stringify({query:SUBSCRIPTION_QUERY,variables:{appId:config.appId,shopId}})});
    if(!response.ok)throw Error('Partner API unavailable');
    const result=await response.json();if(result.errors?.length||!result.data||!Object.hasOwn(result.data,'activeSubscription'))throw Error('Partner API unavailable');
    const subscription=result.data.activeSubscription;if(subscription===null)return {status:'none',url};
    if(subscription.shop?.id!==shopId||subscription.shop?.myshopifyDomain!==shop)throw Error('Subscription shop mismatch');
    return {status:'active',url,billingPeriod:subscription.billingPeriod,cancelAtEndOfCycle:subscription.cancelAtEndOfCycle,trialEndsAt:subscription.trialEndsAt,cycle:subscription.currentBillingCycle,items:(subscription.items||[]).map(i=>({handle:i.handle,description:i.description,price:i.price,usage:i.usage}))};
  }catch{return {status:'unavailable',url}}
}
export function accountUsage(db,shop,now=Date.now()){
  const active=db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE shop=? AND status IN ('queued','running','stopping')").get(shop).n;
  const daily=db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE shop=? AND updated>=?').get(shop,now-86400000).n;
  const schedules=db.prepare('SELECT COUNT(*) AS n FROM schedules WHERE shop=?').get(shop).n;
  const drafts=db.prepare('SELECT COUNT(*) AS n FROM import_drafts WHERE shop=?').get(shop).n;
  return {active:{used:active,limit:3},daily:{used:daily,limit:50},schedules:{used:schedules,limit:10},drafts:{used:drafts,limit:50}};
}
