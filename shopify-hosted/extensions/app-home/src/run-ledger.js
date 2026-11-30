import {translate} from './i18n.js';
// Shopify app-installation owned checkpoint: no credentials, raw records or
// consent flags. A fresh preview and explicit authorization are always required.
import {cutoverWindow} from './fidelity.js';
const KEY='full_run_v2',MAX_BYTES=95000,LEASE=30*60*1000;
const statuses=new Set(['running','paused','interrupted','complete','review','pending','demo_excluded']);
const allowedEntities=new Set(['products','collections','product_updates','collection_merge','customers','customer_merge','orders','coupons','pages','posts','media','category_menu','redirects','reviews','refund_archive','configuration','orders_audit']);
const safeId=v=>typeof v==='string'&&/^[a-f0-9-]{16,80}$/.test(v);
const hash=v=>/^[a-f0-9]{64}$/.test(v||'');
const clip=(v,n)=>String(v??'').slice(0,n);
const n=v=>Number.isSafeInteger(v)&&v>=0?v:0;
const deltaEntities=['orders','orders_audit','product_updates'];
// Advance only completed, fully accounted-for modules. Interrupted, demo and
// gapped windows must not move the checkpoint. Keep the same source only.
export function advanceWatermarks(previous,report,window={}){
 const marks={...previous};
 if(report.demo||report.state==='interrupted'||report.state==='paused')return marks;
 for(const m of report.modules){
  if(!deltaEntities.includes(m.entity)||m.state!=='complete'||m.review||m.auditMissing||m.processed!==m.total)continue;
  const end=window.modified_before||report.startedAt,old=marks[m.entity];
  if(!Number.isFinite(Date.parse(end))||old&&window.modified_after&&Date.parse(window.modified_after)>Date.parse(old))continue;
  if(!old||Date.parse(end)>Date.parse(old))marks[m.entity]=end;
 }
 return marks;
}
export function savedChangeWindow(ledger,origin,selected,now=Date.now()){
 const keys=deltaEntities.filter(k=>selected.includes(k)),marks=ledger?.watermarks;
 if(ledger?.report.origin!==origin||!keys.length||keys.some(k=>!Number.isFinite(Date.parse(marks?.[k]))))return null;
 const start=Math.min(...keys.map(k=>Date.parse(marks[k])))-300000;
 return start<now?{modifiedAfter:new Date(start).toISOString(),modifiedBefore:new Date(now).toISOString()}:null;
}
const keyPattern=/(?:ck_|cs_)[a-f0-9]{40}/i;
function resumeSettings(c){
 const fx=Number(c.fx??1),stock=c.stock||'',blogHandle=c.blogHandle||'';
 if(!Number.isFinite(fx)||fx<=0||fx>1e6||stock&&!/^gid:\/\/shopify\/Location\/\d+$/.test(stock)||blogHandle&&!/^[a-z0-9][a-z0-9-]{0,254}$/.test(blogHandle))throw Error(translate('e_run__73'));
 return {selected:[...new Set((c.selected||[]).filter(k=>allowedEntities.has(k)))],fx,stock,blogHandle,window:cutoverWindow(c.window?.modified_after,c.window?.modified_before),...Object.fromEntries(['demo','bulk','addVariants','fillImages','mergeCollections'].map(k=>[k,c[k]===true])),fields:Object.fromEntries(['images','description','vendor','tags','collections','metadata'].map(k=>[k,c.fields?.[k]!==false])),updateFields:Object.fromEntries(['title','descriptionHtml','vendor','productType','seo','prices','cost'].map(k=>[k,c.updateFields?.[k]!==false]))};
}
export async function fingerprint(value){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('')}
export async function previewFingerprint(p){
 // Stable source identities, selected settings and source totals. Catalog
 // destination-dependent preview fields deliberately excluded.
 return fingerprint([p.origin,p.target.domain,p.target.currency,p.sourceCurrency,p.config,p.counts.map(r=>[r.entity,r.total]),p.catalog?await fingerprint([p.catalog.products.map(r=>[r.handle,r.sourceId]),p.catalog.collections.map(r=>[r.handle,r.sourceId,[...(r.handles||[])].sort()])]):null]);
}
export function compactReport(r){
 const out={origin:r.origin,destination:r.destination,startedAt:r.startedAt,finishedAt:r.finishedAt,demo:r.demo===true,state:r.state,modules:r.modules.map(m=>{
  const row={entity:m.entity,total:m.total??null,state:m.state};
  for(const k of ['processed','created','skipped','review','exported','verified','mapped','auditMissing','nextPage','omittedExceptions'])row[k]=n(m[k]);
  row.exceptions=(m.exceptions||[]).slice(0,25).map(x=>({...(x.handle?{handle:clip(x.handle,255)}:{}),...(x.page?{page:n(x.page)}:{}),...(x.position?{position:n(x.position)}:{}),reason:[translate('historical_order_address'),translate('incremental_existing_order'),translate('incremental_missing_source')].includes(x.reason)?x.reason:'Review source and destination.'}));
  row.omittedExceptions+=Math.max(0,(m.exceptions||[]).length-row.exceptions.length);
  if(m.pageBase)row.pageBase=Object.fromEntries(['processed','created','skipped','review','verified','exported','omittedExceptions'].map(k=>[k,n(m.pageBase[k])]));
  for(const k of ['pageFingerprint','previousPageFingerprint'])if(m[k]!==undefined){if(!hash(m[k]))throw Error(translate('e_run__74'));row[k]=m[k]}
  return row;
 })};
 if(keyPattern.test(JSON.stringify(out)))throw Error(translate('checkpoint_may_contain'));
 return out;
}
function validate(value){
 if(!value||value.version!==2||!safeId(value.id)||!hash(value.fingerprint)||!statuses.has(value.report?.state)||!Array.isArray(value.report.modules)||value.report.modules.length>20||value.report.modules.some(m=>!allowedEntities.has(m.entity)||!statuses.has(m.state)||!Array.isArray(m.exceptions)||m.exceptions.length>25)||value.lease!==null&&(!safeId(value.lease?.id)||!Number.isSafeInteger(value.lease?.updated)))throw Error(translate('stored_full_migration'));
 if(value.history&&(!Array.isArray(value.history)||value.history.length>5||value.history.some(r=>!statuses.has(r?.state)||!Array.isArray(r.modules)||r.modules.length>20||r.modules.some(m=>!allowedEntities.has(m.entity)||!statuses.has(m.state)))))throw Error(translate('e_run__75'));
 if(value.watermarks&&Object.entries(value.watermarks).some(([k,v])=>!deltaEntities.includes(k)||typeof v!=='string'||!Number.isFinite(Date.parse(v))))throw Error(translate('e_run__76'));
 const raw=JSON.stringify(value);if(keyPattern.test(raw)||new TextEncoder().encode(raw).byteLength>MAX_BYTES)throw Error(translate('full_migration_checkpoint'));
 return value.settings?{...value,settings:resumeSettings(value.settings)}:value;
}
export async function readRunLedger(query){
 const {currentAppInstallation:a}=await query('query FullRunLedger{currentAppInstallation{id metafield(namespace:"storeclone",key:"full_run_v2"){value compareDigest}}}');
 if(!/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(a?.id||'')||a.metafield&&typeof a.metafield.compareDigest!=='string')throw Error(translate('shopify_full_run'));
 return {ownerId:a.id,digest:a.metafield?.compareDigest??null,value:a.metafield?validate(JSON.parse(a.metafield.value)):null};
}
async function save(query,snapshot,value){
 const raw=JSON.stringify(validate(value));
 const {metafieldsSet:r}=await query('mutation FullRunSave($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code field}}}',{fields:[{ownerId:snapshot.ownerId,namespace:'storeclone',key:KEY,type:'json',value:raw,compareDigest:snapshot.digest}]});
 if(r?.userErrors?.length||typeof r?.metafields?.[0]?.compareDigest!=='string')throw Error(translate('another_session_changed'));
 return {ownerId:snapshot.ownerId,digest:r.metafields[0].compareDigest,value};
}
export function previousRunSummaries(previous){
 if(!previous)return [];
 const {report:r}=previous;
 const modules=r.modules.map(m=>({entity:m.entity,total:m.total,state:m.state,processed:m.processed,created:m.created,skipped:m.skipped,review:m.review,exported:m.exported,verified:m.verified,auditMissing:m.auditMissing,omittedExceptions:(m.omittedExceptions||0)+(m.exceptions?.length||0),exceptions:[]}));
 return [{origin:r.origin,destination:r.destination,startedAt:r.startedAt,finishedAt:r.finishedAt,demo:r.demo,state:r.state,modules},...(previous.history||[])].slice(0,5);
}
export function cutoverReady(selected,demo,confirmed){return confirmed&&!demo&&['products','product_updates','customers','orders','orders_audit'].every(k=>selected.includes(k));}
export async function openRunLedger(query,preview,report,{resume=false,now=Date.now()}={}){
 let snapshot=await readRunLedger(query);const previous=snapshot.value,signature=await previewFingerprint(preview);
 const lease={id:crypto.randomUUID(),updated:now};
 if(previous?.lease&&now-previous.lease.updated<LEASE)throw Error(translate('another_full_migration'));
 let value;
 if(resume){
  if(previous&&!previous.settings)throw Error(translate('older_checkpoint'));
  if(!previous||previous.fingerprint!==signature||!['running','paused','interrupted'].includes(previous.report.state))throw Error(translate('resume_requires_the'));
  value={...previous,lease,report:{...previous.report,state:'running'}};
 }else{
  if(previous&&['running','paused','interrupted'].includes(previous.report.state))throw Error(translate('an_unfinished_full'));
  value={version:2,id:crypto.randomUUID(),fingerprint:signature,lease,settings:resumeSettings(preview.config),report:compactReport(report),watermarks:previous?.report.origin===report.origin?previous.watermarks||{}:{},history:previousRunSummaries(previous)};
 }
 snapshot=await save(query,snapshot,value);
 return {id:value.id,get report(){return structuredClone(snapshot.value.report)},async checkpoint(next,{finish=false}={}){
  const report=compactReport(next);
  snapshot=await save(query,snapshot,{...snapshot.value,lease:finish?null:{...lease,updated:Date.now()},report,...(finish?{watermarks:advanceWatermarks(snapshot.value.watermarks,report,preview.config.window)}:{})});
 }};
}
export async function closeRunLedger(query,confirmed=false,now=Date.now()){
 if(!confirmed)throw Error(translate('confirm_closing_the'));
 const s=await readRunLedger(query);
 if(!s.value)return;
 if(s.value.lease&&now-s.value.lease.updated<LEASE)throw Error(translate('a_full_migration'));
 await save(query,s,{...s.value,lease:null,report:{...s.value.report,state:'review'}});
}
export function reportRows(report){
 const headers={source:report.origin,destination:report.destination,started_at:report.startedAt||'',finished_at:report.finishedAt||''};
 return report.modules.flatMap(m=>[{...headers,module:m.entity,status:m.state,total:m.total??'',processed:m.processed||0,created:m.created||0,skipped:m.skipped||0,review:m.review||0,verified:m.verified||0,exported:m.exported||0,audit_gaps:m.auditMissing||0,omitted_exceptions:m.omittedExceptions||0,page:'',position:'',handle:'',reason:''},...(m.exceptions||[]).map(x=>({...headers,module:m.entity,status:'exception',total:'',processed:'',created:'',skipped:'',review:'',verified:'',exported:'',audit_gaps:'',omitted_exceptions:'',page:x.page||'',position:x.position||'',handle:x.handle||'',reason:x.reason||'Review required'}))]);
}
