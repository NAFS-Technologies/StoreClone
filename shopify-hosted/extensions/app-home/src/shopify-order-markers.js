import {scanShopifyOrderPages} from './shopify-order-census.js';
import {orderNumberKey, orderSourceTagPattern} from './order-reconcile.js';

// App Home reports these failures through its existing order review message.
const detailedErrors = typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME;
const PAGE = `query StoreCloneOrderMarkerPage($first:Int!,$after:String){
  shop{id myshopifyDomain currencyCode}
  orders(first:$first,after:$after,sortKey:ID){
    nodes{id updatedAt name sourceIdentifier tags}
    pageInfo{hasNextPage endCursor}
  }
}`;

// A foreground run uses one starting ownership census and keeps its proof in memory.
export function createShopifyOrderMarkerGuard({verifyAtStart=true,...options}) {
  const owners = new Map(), names = new Map(), sourceNumbers = new Set();
  let snapshot;
  const scan = collect => scanShopifyOrderPages(options,PAGE,rows=>rows.map(row=>{
    const {id,updatedAt,name,sourceIdentifier,tags}=row;
    if (typeof name!=='string'||sourceIdentifier!==null&&typeof sourceIdentifier!=='string'||
        !Array.isArray(tags)||tags.some(value=>typeof value!=='string')) throw Error(detailedErrors?'Shopify order markers could not be verified.':undefined);
    const normalizedTags=tags.map(value=>value.trim().toLowerCase()).sort();
    const source=orderNumberKey(sourceIdentifier);
    if(collect){
      for(const marker of [...normalizedTags,source]){
        if(!orderSourceTagPattern.test(marker))continue;
        const previous=owners.get(marker);
        owners.set(marker,previous===undefined||previous===id?id:null);
      }
      const key=orderNumberKey(name);
      names.set(key,names.has(key)?null:id);
      sourceNumbers.add(source);
    }
    return [id,updatedAt,name,sourceIdentifier,normalizedTags];
  }));
  async function verifyFingerprint(expected) {
    if ((await scan(false)).fingerprint!==expected) throw Error(detailedErrors?'The Shopify historical order evidence changed during the audit.':undefined);
  }
  async function lookup(tag, number, sourceId, distinct) {
    snapshot ??= scan(true).then(async initial=>{
      if(verifyAtStart)await verifyFingerprint(initial.fingerprint);
      return initial.fingerprint;
    });
    await snapshot;
    if (options.stop()) throw Error(detailedErrors?'Order lookup stopped.':undefined);
    const key=orderNumberKey(number);
    const nameOwner=names.get(key);
    const nameCandidate=distinct?nameOwner!==distinct.id||owners.get(distinct.tag)!==nameOwner:key&&nameOwner!==undefined;
    return {owner:owners.get(tag),numberCandidate:Boolean(nameCandidate||key&&sourceNumbers.has(key)||sourceId&&sourceNumbers.has(String(sourceId)))};
  }
  return {
    lookup,
    async fingerprint() { return snapshot; },
    async verify(expected) {
      const proof=expected??await snapshot;
      if(proof)await verifyFingerprint(proof);
    },
  };
}
