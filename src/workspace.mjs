import {normalizeRules} from './planner.mjs';
import {load} from 'cheerio';
function plainDescription(html){const $=load(String(html||'').slice(0,60000));$('script,style,noscript,iframe,object').remove();return $('body').text().trim().slice(0,30000)}
const MAX=50000;
export function installWorkspace(db){
  db.exec("CREATE TABLE IF NOT EXISTS import_drafts(scan_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,shop TEXT NOT NULL,rules TEXT NOT NULL,revision INTEGER NOT NULL,updated INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS import_drafts_shop ON import_drafts(shop,updated);");
}
export function assertScan(store,shop,id,linked){
  const scan=store.get(shop,id);
  if(scan?.kind!=='scan'||scan.status!=='complete')throw Error('Source catalog is no longer available');
  if(scan.data.sourceShop&&!linked(shop,scan.data.sourceShop))throw Error('Source authorization revoked');
  return scan;
}
export function getDraft(db,shop,id){
  const row=db.prepare('SELECT rules,revision,updated FROM import_drafts WHERE shop=? AND scan_id=?').get(shop,id);
  return row?{...row,rules:JSON.parse(row.rules)}:null;
}
export function saveDraft(db,shop,scan,raw,revision,now=Date.now()){
  if(!Number.isInteger(revision)||revision<0)throw Error('Invalid draft revision');
  const rules=normalizeRules({...raw,rights:false,currencyConfirmed:false});
  const json=JSON.stringify(rules);
  if(Buffer.byteLength(json)>1800000)throw Error('Draft exceeds storage limit');
  const prev=getDraft(db,shop,scan.id);
  if((prev?.revision||0)!==revision)throw Error('Draft changed in another session. Reopen the saved catalog before editing.');
  if(!prev){
    if(db.prepare('SELECT COUNT(*) AS n FROM import_drafts WHERE shop=?').get(shop).n>=50)throw Error('Maximum 50 saved import drafts per store');
    db.prepare('INSERT INTO import_drafts VALUES(?,?,?,?,?)').run(scan.id,shop,json,1,now);
  }else db.prepare('UPDATE import_drafts SET rules=?,revision=revision+1,updated=? WHERE shop=? AND scan_id=? AND revision=?').run(json,now,shop,scan.id,revision);
  return getDraft(db,shop,scan.id);
}
export function listCatalogs(db,shop,linked){
  const rows=db.prepare("SELECT j.id,j.updated,j.data,d.revision,d.updated AS draft_updated FROM jobs j LEFT JOIN import_drafts d ON d.scan_id=j.id AND d.shop=j.shop WHERE j.shop=? AND j.kind='scan' AND j.status='complete' ORDER BY COALESCE(d.updated,j.updated) DESC LIMIT 100").all(shop);
  return rows.flatMap(row=>{const data=JSON.parse(row.data);if(data.sourceShop&&!linked(shop,data.sourceShop))return [];return [{id:row.id,source:data.sourceLabel||data.sourceShop||data.url,platform:data.platform||'shopify',updated:row.updated,revision:row.revision||0,draftUpdated:row.draft_updated}]});
}
function cdn(url){
  try{const u=new URL(url);return u.protocol==='https:'&&(u.hostname==='cdn.shopify.com'||u.hostname==='cdn.shopifycdn.net'||u.hostname.endsWith('.myshopify.com')&&u.pathname.startsWith('/cdn/shop/'))?u.href:null}catch{return null}
}
const category=p=>p.category||p.productType;
export function catalogGroups(scan){
  const vendors=new Map(),categories=new Map();
  for(const p of scan.products){
    if(p.vendor){const v=vendors.get(p.vendor)||{id:p.vendor,title:p.vendor,products:0};v.products++;vendors.set(p.vendor,v)}
    const c=category(p);
    if(c){const v=categories.get(c)||{id:c,title:p.categoryName||p.productType||c,products:0};v.products++;categories.set(c,v)}
  }
  return {brands:[...vendors.values()].sort((a,b)=>a.title.localeCompare(b.title)),categories:[...categories.values()].sort((a,b)=>a.title.localeCompare(b.title))};
}
export function groupMembers(scan,kind,id){
  if(!['brands','categories'].includes(kind))throw Error('Unknown catalog group');
  return scan.products.filter(p=>!p.incomplete&&(kind==='brands'?p.vendor===id:category(p)===id)).slice(0,MAX).map(p=>p.id);
}
export function catalogDetail(scan,kind,id,page=1){
  page=Math.max(1,Math.min(10000,Number(page)||1));
  if(kind==='product'){
    const p=scan.products.find(p=>p.id===id);if(!p)throw Error('Product not found in source catalog');
    return {kind,id:p.id,title:p.title,handle:p.handle,description:plainDescription(p.descriptionHtml),vendor:p.vendor,productType:p.productType,category:p.categoryName||p.category,status:p.status,seo:p.seo,tags:p.tags||[],options:p.options||[],images:(p.images||[]).slice(0,100).map(i=>({url:cdn(i.url),alt:i.alt||''})),collections:scan.collections.filter(c=>(c.members||[]).includes(id)).map(c=>({id:c.id,title:c.title})),metafields:(p.metafields||[]).slice(0,100).map(m=>({namespace:m.namespace,key:m.key,type:m.type,value:String(m.value||'').slice(0,3000)})),variants:(p.variants||[]).slice((page-1)*25,page*25).map(v=>({id:v.id,sku:v.sku,barcode:v.barcode,price:v.price,compareAtPrice:v.compareAtPrice,options:v.optionValues,available:v.available,tracked:v.tracked,cost:v.cost,inventory:v.inventory})),variantCount:p.variants?.length||0,page,currency:scan.currency,incomplete:!!p.incomplete};
  }
  if(kind==='collection'){
    const c=scan.collections.find(c=>c.id===id);if(!c)throw Error('Collection not found');
    const ids=new Set(c.members||[]),members=scan.products.filter(p=>ids.has(p.id));
    return {kind,id:c.id,title:c.title,handle:c.handle,description:plainDescription(c.descriptionHtml),image:cdn(c.image?.url),automated:!!c.ruleSet,seo:c.seo,members:members.slice((page-1)*25,page*25).map(p=>({id:p.id,title:p.title,handle:p.handle})),memberCount:ids.size,page};
  }
  throw Error('Unknown catalog record');
}
export function jobProgress(job,plan,steps){
  if(job.kind!=='import'||!plan)return null;
  const totals={},processed={},statuses={};
  for(const op of plan.operations||[])totals[op.kind]=(totals[op.kind]||0)+1;
  for(const s of steps){if(s.state!=='done'||!s.record)continue;const r=s.record;processed[r.kind]=(processed[r.kind]||0)+1;statuses[r.status]=(statuses[r.status]||0)+1}
  return {total:plan.operations?.length||0,processed:Object.values(processed).reduce((a,b)=>a+b,0),totals,processedByKind:processed,statuses,recent:steps.filter(s=>s.record).slice(-10).map(s=>({kind:s.record.kind,title:s.record.title,status:s.record.status,error:s.record.error}))};
}
