// Local extension storage contains summary-only migration history, never source credentials,
// customer data, raw orders, or source response bodies.
export const historyKey=shop=>'storeclone:history:v1:'+shop;
export function summarize(plan,results=[]){
 const counts={products:plan.products.length,collections:plan.collections.length,images:plan.products.reduce((a,r)=>a+(r.input?.files?.length||0),0),variants:plan.products.reduce((a,r)=>a+(r.input?.variants?.length||0),0)};
 const outcomes={created:0,verified:0,skipped:0,review:0,retryable:0,archived:0};
 for(const r of results)if(Object.hasOwn(outcomes,r.status))outcomes[r.status]++;
 return {platform:plan.platform||'shopify',source:plan.origin,destination:plan.target.domain,currency:plan.target.currency,demo:!!plan.demo,counts,outcomes,processed:results.length,total:counts.products+counts.collections,sourceProductCount:plan.sourceProductCount,completed:results.length===counts.products+counts.collections,updated:Date.now()};
}
export async function saveHistory(storage,summary){
 if(!storage?.get||!storage?.set)return false;
 try{const key=historyKey(summary.destination),prev=await storage.get(key);await storage.set(key,[summary,...(Array.isArray(prev)?prev:[])].slice(0,30));return true}catch{return false}
}
export async function readHistory(storage,shop){if(!storage?.get)return [];try{const x=await storage.get(historyKey(shop));return Array.isArray(x)?x:[]}catch{return []}}
export function selectionPlan(plan,excluded,includeCollections=true){
 const products=plan.products.filter(p=>!excluded.has(p.handle));
 const included=new Set(products.filter(p=>!p.issue).map(p=>p.handle));
 const collections=includeCollections?plan.collections.map(c=>c.input?{...c,handles:c.handles.filter(h=>included.has(h))}:c).filter(c=>!c.input||c.handles.length):[];
 return {...plan,products,collections};
}
export function catalogDelta(previous,current){
 const p=new Map(previous.products.map(r=>[r.handle,r]));
 const c=new Map(current.products.map(r=>[r.handle,r]));
 return {newProducts:[...c.keys()].filter(h=>!p.has(h)).length,missingProducts:[...p.keys()].filter(h=>!c.has(h)).length,changedProducts:[...c].filter(([h,r])=>p.has(h)&&JSON.stringify(p.get(h).input)!==JSON.stringify(r.input)).length};
}
