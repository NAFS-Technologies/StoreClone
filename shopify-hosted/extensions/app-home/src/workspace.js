import {utf8} from './values.js';
// Local extension storage contains summary-only migration history, never source credentials,
// customer data, raw orders, or source response bodies.
export const historyKey=shop=>'storeclone:history:v1:'+shop;
export function catalogCounts(plan){
 return {products:plan.products.length,collections:plan.collections.length,images:plan.products.reduce((a,r)=>a+(r.input?.files?.length||0),0)+plan.collections.filter(c=>c.input?.image).length,variants:plan.products.reduce((a,r)=>a+(r.input?.variants?.length||0),0)};
}
export function summarize(plan,results=[]){
 const counts=catalogCounts(plan);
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
 const collections=includeCollections?plan.collections.map(c=>c.input?{...c,handles:c.handles.filter(h=>included.has(h))}:c).filter(c=>!c.input||c.handles.length||c.emptySource):[];
 return {...plan,products,collections};
}
export function catalogDelta(previous,current){
 const p=new Map(previous.products.map(r=>[r.handle,r]));
 const c=new Map(current.products.map(r=>[r.handle,r]));
 return {newProducts:[...c.keys()].filter(h=>!p.has(h)).length,missingProducts:[...p.keys()].filter(h=>!c.has(h)).length,changedProducts:[...c].filter(([h,r])=>p.has(h)&&JSON.stringify(p.get(h).input)!==JSON.stringify(r.input)).length};
}

// Hosted storage contains a bounded, shop-scoped summary, not the import payload.
// Interrupted and closed sessions require a new scan, never a replay of uncertain writes.
export function migrationId(){return Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)}
export function migrationPath(id,section=''){return '/migrations/'+encodeURIComponent(id)+(section?'/'+section:'')}
export function readRoute(path){
  const clean=String(path||'/').split('?')[0].replace(/\/+$/,'')||'/';
  if(clean==='/'||clean==='/migrations')return {page:'index'};
  if(clean==='/migrations/new')return {page:'new'};
  if(clean==='/migrations/new/options')return {page:'options'};
  if(clean==='/catalogs')return {page:'catalogs'};
  if(clean==='/settings')return {page:'settings'};
  if(clean==='/additional')return {page:'additional'};
  if(clean==='/full-migration')return {page:'full-migration'};
  if(clean==='/incremental')return {page:'incremental'};
  if(clean==='/cutover')return {page:'cutover'};
  if(clean==='/migration-history')return {page:'migration-history'};
  const match=/^\/migrations\/([a-z0-9-]+)(?:\/(products|collections|images|review|activity)(?:\/([^/]+))?)?$/.exec(clean);
  if(!match)return {page:'notfound'};
  let handle;try{handle=match[3]?decodeURIComponent(match[3]):undefined}catch{return {page:'notfound'}}
  if(handle&&!['products','collections'].includes(match[2]))return {page:'notfound'};
  return {page:match[2]||'detail',id:match[1],handle};
}
export function migrationSummary(plan,id,state,results=[],time=Date.now()){
  const summary=summarize(plan,results);
  return {...summary,id,state,updated:time};
}
export function upsertMigration(rows,record){
  return [record,...rows.filter(r=>r.id!==record.id)].slice(0,30);
}
export async function persistMigration(storage,record){
  if(!record.id||!record.destination||!storage?.get||!storage?.set)return false;
  try{
    const key=historyKey(record.destination),old=await storage.get(key);
    await storage.set(key,upsertMigration(Array.isArray(old)?old:[],record));return true;
  }catch{return false}
}
export function normalizeHistory(rows,activeId){
  return rows.filter(r=>r&&typeof r.source==='string').map((r,i)=>({...r,id:r.id||'legacy-'+String(r.updated||0)+'-'+i,state:['running','paused'].includes(r.state)&&r.id!==activeId?'interrupted':r.state||(r.completed?'complete':'interrupted')}));
}
export function selectCatalog(plan,excludedProducts,excludedCollections,fields={}){
  const selected=selectionPlan(plan,excludedProducts,fields.collections!==false);
  const products=selected.products.map(row=>{
    if(!row.input)return row;
    const input={...row.input};
    for(const [field,key] of [['description','descriptionHtml'],['vendor','vendor'],['tags','tags'],['images','files']])if(fields[field]===false)delete input[key];
    if(fields.metadata===false){delete input.seo;delete input.metafields;if(input.variants)input.variants=input.variants.map(({taxable,inventoryItem,metafields,...v})=>{const {cost,requiresShipping,measurement,...inventory}=inventoryItem||{};return {...v,inventoryItem:inventory}});}
    if(fields.images===false&&input.variants)input.variants=input.variants.map(({file,...variant})=>variant);
    return {...row,input};
  });
  const collections=selected.collections.filter(c=>!excludedCollections.has(c.handle)).map(c=>{
    if(!c.input)return c;const input={...c.input};
    if(fields.description===false)delete input.descriptionHtml;
    if(fields.metadata===false)delete input.seo;
    if(fields.images===false)delete input.image;
    return {...c,input};
  });
  return {...selected,products,collections};
}
export function resourceStatus(row){return row.issue?'review':row.existingId?'existing':'new'}
export function filterResources(rows,query,status='all'){
  const q=String(query||'').trim().toLowerCase();
  return rows.filter(r=>(status==='all'||resourceStatus(r)===status)&&[r.title,r.handle,r.input?.vendor,r.input?.productType,...(r.input?.variants||[]).map(v=>v.inventoryItem?.sku||v.sku)].some(x=>String(x||'').toLowerCase().includes(q)));
}
export function changeSelection(excluded,rows,include){
  const next=new Set(excluded);for(const r of rows){if(include)next.delete(r.handle);else next.add(r.handle)}return next;
}
export function pageRows(rows,page,size=25){
  const last=Math.max(0,Math.ceil(rows.length/size)-1),index=Math.max(0,Math.min(last,Number(page)||0));
  return {rows:rows.slice(index*size,(index+1)*size),index,hasNext:index<last,hasPrevious:index>0};
}
export function csvDownloadUrl(csv){
  // Source truncation can split a surrogate pair. Replace invalid UTF-16 before
  // URI encoding so one damaged character cannot crash the whole export page.
  const text=new TextDecoder().decode(utf8(String(csv)));
  return 'data:text/csv;charset=utf-8,'+encodeURIComponent('\uFEFF'+text);
}
