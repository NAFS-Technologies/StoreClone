import {translate} from './i18n.js';
import {fingerprint,utf8} from './values.js';
import {readAppField,writeAppField} from './app-storage.js';
import {WOO_WINDOW_VERSION} from './woo-window.js';
export {fingerprint} from './values.js';
// Shopify app-installation owned checkpoint: no credentials, raw records or
// consent flags. A fresh preview and explicit authorization are always required.
import {cutoverWindow,fullOrderAudit} from './fidelity.js';
const KEY='full_run_v2',MAX_BYTES=95000,LEASE=30*60*1000;
const statuses=new Set(['running','paused','interrupted','complete','review','pending','demo_excluded']);
export const orderedModules=['products','collections','product_updates','customers','customer_merge','orders','coupons','media','pages','posts','category_menu','redirects','reviews','refund_archive','configuration','orders_audit'];
export const defaultFields={images:true,description:true,vendor:true,tags:true,collections:true,metadata:true};
const allowedEntities=new Set([...orderedModules,'collection_merge']);
const safeId=v=>typeof v==='string'&&/^[a-f0-9-]{16,80}$/.test(v);
const hash=v=>/^[a-f0-9]{64}$/.test(v||'');
const clip=(v,n)=>String(v??'').slice(0,n);
const n=v=>Number.isSafeInteger(v)&&v>=0?v:0;
export const deltaEntities=['orders','orders_audit','product_updates'];
const counters=['processed','created','skipped','review','exported','verified'];
export const pageCounters=['processed','created','skipped','review','verified','exported','omittedExceptions'];
const resumable=state=>['running','paused','interrupted'].includes(state);
const productFields=['title','descriptionHtml','vendor','productType','seo','prices','cost'];
const productScopePattern=/^[123]:[01]{9}(?:1|[01]1)?:(?:gid:\/\/shopify\/Location\/\d+)?$/;
export function selectedProductFields(config,fields){
 const {description,vendor,metadata}=fields??{};
 const gates={descriptionHtml:description,vendor,seo:metadata,cost:metadata};
 const updates=Object.fromEntries(productFields.map(k=>[k,config.updateFields?.[k]!==false&&gates[k]!==false]));
 if(config.updateFields?.requiresShipping===true)updates.requiresShipping=true;
 if(config.updateFields?.inventoryPolicy===true)updates.inventoryPolicy=true;
 return updates;
}
function productUpdateScope(config){
 if(!config)return null;
 const {requiresShipping,inventoryPolicy,...fields}=selectedProductFields(config,config.fields);
 const variantScope=inventoryPolicy?`${Number(!!requiresShipping)}1`:requiresShipping?'1':'';
 const scope=WOO_WINDOW_VERSION+':'+Object.values(fields).concat(config.addVariants===true,config.fillImages===true&&config.fields?.images!==false).map(Number).join('')+variantScope+':'+(config.stock||'');
 return productScopePattern.test(scope)?scope:null;
}
const markedAt=(marks,entity,productScope)=>{
 const mark=marks?.[entity];
 const scope=entity==='product_updates'?productScope:WOO_WINDOW_VERSION;
 return scope&&mark?.scope===scope?mark.at:null;
};
const validTimestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
// Advance only completed, fully accounted-for modules. Interrupted, demo and
// gapped windows must not move the checkpoint. Keep the same source only.
export function advanceWatermarks(previous,report,window={},config){
 const marks={...previous};
 if(report.demo||!['complete','review'].includes(report.state))return marks;
 const scope=productUpdateScope(config);
 for(const m of report.modules){
  if(!deltaEntities.includes(m.entity)||m.state!=='complete'||m.review||m.auditMissing||m.processed!==m.total||m.entity==='orders_audit'&&m.verified!==m.total)continue;
  const product=m.entity==='product_updates';
  if(product&&!scope)continue;
  const bounds=fullOrderAudit(m.entity,config)?{}:window;
  const end=bounds.modified_before||report.startedAt,old=markedAt(marks,m.entity,scope);
  if(!validTimestamp(end)||bounds.modified_after&&(!old||Date.parse(bounds.modified_after)>Date.parse(old)))continue;
  if(!old||Date.parse(end)>Date.parse(old))marks[m.entity]={at:end,scope:product?scope:WOO_WINDOW_VERSION};
 }
 return marks;
}
export function savedChangeWindow(ledger,origin,selected,now=Date.now(),config){
 const scope=productUpdateScope(config);
 const dates=deltaEntities.filter(k=>selected.includes(k)&&!fullOrderAudit(k,config)).map(k=>markedAt(ledger?.watermarks,k,scope));
 if(ledger?.report.origin!==origin||!dates.length||dates.some(date=>!validTimestamp(date)))return null;
 const start=Math.min(...dates.map(date=>Date.parse(date)))-300000;
 return start<now?{modifiedAfter:new Date(start).toISOString(),modifiedBefore:new Date(now).toISOString()}:null;
}
const keyPattern=/(?:ck_|cs_)[a-f0-9]{40}/i;
function resumeSettings(c){
 const fx=Number(c.fx??1),stock=c.stock||'',blogHandle=c.blogHandle||'';
 if(!Number.isFinite(fx)||fx<=0||fx>1e6||stock&&!/^gid:\/\/shopify\/Location\/\d+$/.test(stock)||blogHandle&&!/^[a-z0-9][a-z0-9-]{0,254}$/.test(blogHandle))throw Error(translate('z4q'));
 return {selected:[...new Set((c.selected||[]).filter(k=>allowedEntities.has(k)))],fx,stock,blogHandle,window:cutoverWindow(c.window?.modified_after,c.window?.modified_before),...(c.cutover===true?{cutover:true}:{}),...(c.preserveCustomerDistricts===true?{preserveCustomerDistricts:true}:{}),...Object.fromEntries(['demo','bulk','addVariants','fillImages','mergeCollections'].map(k=>[k,c[k]===true])),fields:Object.fromEntries(Object.keys(defaultFields).map(k=>[k,c.fields?.[k]!==false])),updateFields:selectedProductFields(c)};
}
export async function customerSourceTag(origin,id){return 'scwoo-'+(await fingerprint([origin,'customers',id])).slice(0,48)}
async function catalogPageDigests(rows,includeFields){
 const pages=[];
 for(let i=0;i<rows.length;i+=100){
  pages.push(await fingerprint(rows.slice(i,i+100).map(row=>{
   // DRAFT is a creation policy, so an existing product's audit omits it.
   const {status,...fields}=includeFields?(row.input||row.expectedInput||{}):{};
   return [row.handle,row.sourceId,[...(row.handles||[])].sort(),fields];
  })));
 }
 return pages;
}
export async function previewFingerprint(p){
 const catalog=p.catalog?[await catalogPageDigests(p.catalog.products,p.config.selected.includes('products')),await catalogPageDigests(p.catalog.collections,true)]:null;
 return fingerprint([p.origin,p.target.domain,p.target.currency,p.sourceCurrency,p.config,p.counts.map(r=>r.windowFingerprint===undefined?[r.entity,r.total]:[r.entity,r.total,r.windowFingerprint]),catalog]);
}
export function compactReport(r){
 const out={origin:r.origin,destination:r.destination,startedAt:r.startedAt,finishedAt:r.finishedAt,demo:r.demo===true,state:r.state,modules:r.modules.map(m=>{
  const row={entity:m.entity,total:m.total??null,state:m.state};
  for(const k of [...counters,'mapped','auditMissing','nextPage','omittedExceptions'])row[k]=n(m[k]);
  row.exceptions=(m.exceptions||[]).slice(0,25).map(x=>({...(x.handle?{handle:clip(x.handle,255)}:{}),...(x.page?{page:n(x.page)}:{}),...(x.position?{position:n(x.position)}:{}),reason:[translate('z0'),translate('z1e'),translate('z43'),translate('y34'),translate('y3a'),translate('z73'),translate('bd2')].includes(x.reason)?x.reason:'Review source and destination.'}));
  row.omittedExceptions+=Math.max(0,(m.exceptions||[]).length-row.exceptions.length);
  if(m.pageBase)row.pageBase=Object.fromEntries(pageCounters.map(k=>[k,n(m.pageBase[k])]));
  for(const k of ['pageFingerprint','previousPageFingerprint','pageDependencyFingerprint'])if(m[k]!==undefined){if(!hash(m[k]))throw Error(translate('z4r'));row[k]=m[k]}
  return row;
 })};
 if(keyPattern.test(JSON.stringify(out)))throw Error(translate('z8f'));
 return out;
}
function validate(value){
 if(!value||value.version!==2||!safeId(value.id)||!hash(value.fingerprint)||!statuses.has(value.report?.state)||!Array.isArray(value.report.modules)||value.report.modules.length>20||value.report.modules.some(m=>!allowedEntities.has(m.entity)||!statuses.has(m.state)||!Array.isArray(m.exceptions)||m.exceptions.length>25)||value.lease!==null&&(!safeId(value.lease?.id)||!Number.isSafeInteger(value.lease?.updated)))throw Error(translate('z4t'));
 if(value.history&&(!Array.isArray(value.history)||value.history.length>5||value.history.some(r=>!statuses.has(r?.state)||!Array.isArray(r.modules)||r.modules.length>20||r.modules.some(m=>!allowedEntities.has(m.entity)||!statuses.has(m.state)))))throw Error(translate('z4u'));
 if(value.watermarks&&Object.entries(value.watermarks).some(([k,v])=>!deltaEntities.includes(k)||!validTimestamp(v)&&!(validTimestamp(v?.at)&&(k==='product_updates'?typeof v.scope==='string'&&productScopePattern.test(v.scope):v.scope==='2'||v.scope===WOO_WINDOW_VERSION))))throw Error(translate('z4r'));
 const raw=JSON.stringify(value);if(keyPattern.test(raw)||utf8(raw).byteLength>MAX_BYTES)throw Error(translate('z4w'));
 return value.settings?{...value,settings:resumeSettings(value.settings)}:value;
}
export async function readRunLedger(query){
 const a=await readAppField(query,KEY,'z12');
 return {ownerId:a.id,digest:a.metafield?.compareDigest??null,value:a.metafield?validate(JSON.parse(a.metafield.value)):null};
}
async function save(query,snapshot,value){
 const raw=JSON.stringify(validate(value));
 const digest=await writeAppField(query,KEY,snapshot.ownerId,snapshot.digest,raw,'z4y');
 return {ownerId:snapshot.ownerId,digest,value};
}
export function previousRunSummaries(previous){
 if(!previous)return [];
 const {report:r}=previous;
 const modules=r.modules.map(m=>({entity:m.entity,total:m.total,state:m.state,...Object.fromEntries(counters.map(k=>[k,m[k]])),auditMissing:m.auditMissing,omittedExceptions:(m.omittedExceptions||0)+(m.exceptions?.length||0),exceptions:[]}));
 return [{origin:r.origin,destination:r.destination,startedAt:r.startedAt,finishedAt:r.finishedAt,demo:r.demo,state:r.state,modules},...(previous.history||[])].slice(0,5);
}
export function cutoverReady(selected,demo,confirmed){return confirmed&&!demo&&['products','collections','product_updates','customers','orders','orders_audit'].every(k=>selected.includes(k));}
export async function openRunLedger(query,preview,report,{resume=false,now=Date.now()}={}){
 let snapshot=await readRunLedger(query);const previous=snapshot.value,signature=await previewFingerprint(preview);
 const lease={id:crypto.randomUUID(),updated:now};
 if(previous?.lease&&now-previous.lease.updated<LEASE)throw Error(translate('z4z'));
 let value;
 if(resume){
  if(previous&&!previous.settings)throw Error(translate('z2q'));
  if(!previous||previous.fingerprint!==signature||!resumable(previous.report.state))throw Error(translate('z50'));
  value={...previous,lease,report:{...previous.report,state:'running'}};
 }else{
  if(previous&&resumable(previous.report.state))throw Error(translate('z8v'));
  value={version:2,id:crypto.randomUUID(),fingerprint:signature,lease,settings:resumeSettings(preview.config),report:compactReport(report),watermarks:previous?.report.origin===report.origin?previous.watermarks||{}:{},history:previousRunSummaries(previous)};
 }
 snapshot=await save(query,snapshot,value);
 return {id:value.id,get report(){return structuredClone(snapshot.value.report)},async checkpoint(next,{finish=false}={}){
  const report=compactReport(next);
  snapshot=await save(query,snapshot,{...snapshot.value,lease:finish?null:{...lease,updated:Date.now()},report,...(finish?{watermarks:advanceWatermarks(snapshot.value.watermarks,report,preview.config.window,preview.config)}:{})});
 }};
}
export async function closeRunLedger(query,confirmed=false,now=Date.now()){
 if(!confirmed)throw Error(translate('z52'));
 const s=await readRunLedger(query);
 if(!s.value)return;
 if(s.value.lease&&now-s.value.lease.updated<LEASE)throw Error(translate('z53'));
 await save(query,s,{...s.value,lease:null,report:{...s.value.report,state:'review'}});
}
export function reportRows(report){
 const headers={source:report.origin,destination:report.destination,started_at:report.startedAt||'',finished_at:report.finishedAt||''};
 const row=(m,x)=>({...headers,module:m.entity,status:x?'exception':m.state,total:x?'':m.total??'',
  ...Object.fromEntries(counters.map(k=>[k,x?'':m[k]||0])),
  audit_gaps:x?'':m.auditMissing||0,omitted_exceptions:x?'':m.omittedExceptions||0,
  page:x?.page||'',position:x?.position||'',handle:x?.handle||'',reason:x?x.reason||'Review required':''});
 return report.modules.flatMap(m=>[row(m),...(m.exceptions||[]).map(x=>row(m,x))]);
}
