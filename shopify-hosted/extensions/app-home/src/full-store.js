import {translate} from './i18n.js';
import {reviewManifest} from './review-delta.js';
import {openRunLedger,readRunLedger,fingerprint} from './run-ledger.js';
import {cutoverWindow} from './fidelity.js';
import {auditProduct,auditCollection} from './catalog-audit.js';
import {prepareWooImport,wooRead} from './woo.js';
import {adminQuery,readDestination,importCatalog,wooDuplicateMatch} from './admin.js';
import {readState,beginSession,unfinished,releaseFullRunBatch} from './state.js';
import {scanAdditional,executeAdditional,additionalCsv,exportOnly,modules,sourcePage,sourcePageFingerprint,verifyAccess,readHistoryLock} from './additional.js';

export const storeModules={products:translate('z3t'),collections:translate('tp'),...modules};
export const initialModules=['products','collections','customers','orders','coupons','pages','posts','media','category_menu','redirects','reviews','refund_archive','configuration','orders_audit'];
export const orderedModules=['products','collections','product_updates','customers','customer_merge','orders','coupons','pages','posts','media','category_menu','redirects','reviews','refund_archive','configuration','orders_audit'];
const configFields={images:true,description:true,vendor:true,tags:true,collections:true,metadata:true};
const special=new Set(['category_menu','configuration']);
const chunks=(rows,n)=>Array.from({length:Math.ceil(rows.length/n)},(_,i)=>rows.slice(i*n,(i+1)*n));
const sourceKey=(origin,row)=>JSON.stringify([origin,row.sourceId??row.handle]);
const updateFields=['title','descriptionHtml','vendor','productType','seo','prices','cost'];
export function additionalOptions(entity,c,auditExisting=false){
 const options={};
 if(['orders','orders_audit','product_updates'].includes(entity)){
  const modifiedAfter=c.window?.modified_after??c.modifiedAfter,modifiedBefore=c.window?.modified_before??c.modifiedBefore;
  if(modifiedAfter||modifiedBefore)Object.assign(options,{modifiedAfter,modifiedBefore});
 }
 if(entity==='product_updates')Object.assign(options,{location:c.stock,updateFields:{...c.updateFields,addVariants:c.addVariants,fillImages:c.fillImages}});
 if(entity==='reviews')Object.assign(options,{reviewerIdentity:c.reviewerIdentity,reviewBaseline:c.reviewBaseline});
 if(entity==='coupons'&&c.updateCoupons)options.updateCoupons=true;
 if(entity==='orders'||entity==='orders_audit')options.terminalOrders=c.terminalOrders;
 if(entity==='orders')for(const k of ['recordManualPayments','recordLifecycle'])if(c[k])options[k]=true;
 if(entity==='orders'&&auditExisting)options.auditExisting=true;
 return options;
}
export function fullStoreConfig(input){
 const selected=orderedModules.filter(k=>input.selected?.includes(k));
 if(!selected.length)throw Error(translate('z3u'));
 const fx=Number(input.fx||1);if(!Number.isFinite(fx)||fx<=0||fx>1e6)throw Error(translate('z7u'));
 if(input.stock&&!/^gid:\/\/shopify\/Location\/\d+$/.test(input.stock))throw Error(translate('z3w'));
 if(selected.includes('posts')&&!/^[a-z0-9][a-z0-9-]{0,254}$/.test(input.blogHandle||''))throw Error(translate('z3x'));
 const window=cutoverWindow(input.modifiedAfter,input.modifiedBefore);
 const fields={...configFields,...Object.fromEntries(Object.keys(configFields).map(k=>[k,input.fields?.[k]!==false]))};
 return {selected,fx,window,stock:input.stock||'',blogHandle:selected.includes('posts')?input.blogHandle:'',addVariants:input.addVariants===true,fillImages:input.fillImages===true&&fields.images,mergeCollections:input.mergeCollections===true,bulk:input.bulk===true,demo:input.demo===true,terminalOrders:input.terminalOrders===true,...(input.recordManualPayments===true?{recordManualPayments:true}:{}),...(input.recordLifecycle===true?{recordLifecycle:true}:{}),...(input.updateCoupons===true?{updateCoupons:true}:{}),...(selected.includes('reviews')&&input.reviewBaseline?{reviewBaseline:input.reviewBaseline}:{}),reviewerIdentity:input.reviewerIdentity===true,fields,updateFields:Object.fromEntries(updateFields.map(k=>[k,input.updateFields?.[k]!==false&&({descriptionHtml:fields.description,vendor:fields.vendor,seo:fields.metadata,cost:fields.metadata}[k]??true)]))};
}
async function totalFor(conn,entity,fetcher,window={}){
 const response=await sourcePage(conn,entity,1,fetcher,window,1);
 const total=Number(response.total);
 if(response.total==null||response.pages==null||!Number.isSafeInteger(total)||total<0||total>1000000||Number(response.pages)!==total||!Array.isArray(response.body)||response.body.length!==Math.min(total,1))throw Error(translate('z3y'));
 return total;
}
export async function previewFullStore(conn,input,{query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false,authorized=false}={}){
 if(!authorized)throw Error(translate('zf'));
 const config=fullStoreConfig(input);
 const selected=new Set(config.selected),counts=[],warnings=[];
 const target=await readDestination(query,{inventory:!!config.stock,wooDuplicates:selected.has('products')||selected.has('collections'),bulk:config.bulk,bulkOptions:{fetcher,stop,progress:(kind,n)=>progress('Shopify bulk '+kind+': '+n),onFallback:kind=>progress('Bulk '+kind+translate('z40'))}});
 if(config.stock&&!target.locations.some(l=>l.id===config.stock))throw Error(translate('z41'));
 const read=wooRead(conn,fetcher),sourceCurrency=(await read('settings/general/woocommerce_currency')).body.value;
 if(!/^[A-Z]{3}$/.test(sourceCurrency||''))throw Error(translate('z42'));
 let catalog=null;
 if(selected.has('products')||selected.has('collections')){
  progress(translate('tq'));
  catalog=await prepareWooImport(conn,{percentage:100,fx:config.fx,location:config.stock,demo:config.demo,auditExisting:true,fields:{...config.fields,collections:selected.has('collections')},stop,onPage:(name,n,t)=>progress(name+' '+n+(t!=null?' / '+t:''))},()=>target,fetcher);
  if(selected.has('products'))counts.push({entity:'products',total:catalog.sourceProductCount,eligible:catalog.products.filter(r=>r.input&&!r.issue).length,exceptions:catalog.products.filter(r=>r.issue).length,existing:catalog.products.filter(r=>r.existingId).length});
  if(selected.has('collections'))counts.push({entity:'collections',total:catalog.collections.length,eligible:catalog.collections.filter(r=>r.input&&!r.issue).length,exceptions:catalog.collections.filter(r=>r.issue).length,existing:catalog.collections.filter(r=>r.existingId).length});
  warnings.push(...catalog.warnings);
  if(!config.demo&&selected.has('products')){
   const sourceKeys=new Set(catalog.products.map(row=>sourceKey(conn.url,row)));
   catalog.missingSourceProducts=[...(target.productMappings||new Map())].filter(([key,value])=>value&&JSON.parse(key)[0]===conn.url&&JSON.parse(key)[1]?.startsWith('woo:')&&!sourceKeys.has(key)).map(([,value])=>value.handle);
   if(catalog.missingSourceProducts.length)warnings.push(catalog.missingSourceProducts.length+' · '+translate('z43'));
  }
 }
 for(const entity of config.selected.filter(k=>!['products','collections'].includes(k))){
  if(stop())throw Error(translate('y1t'));
  progress('Checking '+storeModules[entity]);
  try{
   await verifyAccess(query,entity);
   if(['orders','product_updates'].includes(entity)&&sourceCurrency!==target.currency)throw Error(translate('z45'));
   if(entity==='posts'){
    const {blogs}=await query('query FullStoreBlogs{blogs(first:100){nodes{id handle} pageInfo{hasNextPage}}}');
    if(blogs.pageInfo.hasNextPage||blogs.nodes.filter(b=>b.handle===config.blogHandle).length!==1)throw Error(translate('z46'));
   }
   const total=entity==='configuration'?null:await totalFor(conn,entity,fetcher,['orders','orders_audit','product_updates'].includes(entity)?config.window:{});
   if(entity==='category_menu'&&total>250)throw Error(translate('y31'));
   counts.push({entity,total,export:exportOnly(entity)});
  }catch(e){counts.push({entity,blocked:true,reason:e.message||translate('z48')})}
 }
 if(config.demo)warnings.push(translate('z49'));
 if(selected.has('redirects'))warnings.push(translate('z4a'));
 if(selected.has('media'))warnings.push(translate('z4b'));
 if(config.window.modified_after)warnings.push(translate('z4c'));
 if(config.terminalOrders)warnings.push(translate('z4d'));
 return {origin:conn.url,target,sourceCurrency,config,counts,catalog,warnings};
}
function newModule(entity,total){
 return {entity,total,processed:0,created:0,skipped:0,review:0,exported:0,verified:0,mapped:0,auditMissing:0,state:'pending',exceptions:[],omittedExceptions:0};
}
function addException(summary,record){
 if(summary.exceptions.length<500)summary.exceptions.push(record);
 else summary.omittedExceptions++;
}
function summaryRecord(summary,row,result){
 summary.processed++;
 if(result==='created'||result==='verified')summary[result]++;
 else if(result==='skipped')summary.skipped++;
 else {summary.review++;addException(summary,row)}
}
async function verifyCatalogMappings(plan,query,summary,progress,stop){
 const dest=await readDestination(query,{inventory:false});
 const rows=summary.entity==='products'?plan.products:plan.collections;
 const mapping=summary.entity==='products'?dest.productMappings:dest.collectionMappings;
 const byHandle=new Map(plan.products.map(p=>[p.handle,dest.productMappings.get(sourceKey(plan.origin,p))?.id]));
 for(const row of rows){
  if(stop())return false;
  if(row.issue)continue;
  const current=mapping.get(sourceKey(plan.origin,row));
  if(!current?.id){summary.auditMissing++;addException(summary,{handle:row.handle,reason:translate('z4e')});continue}
  summary.mapped++;
  try{
   const result=summary.entity==='products'?await auditProduct(row,current.id,query):await auditCollection(row,current.id,(row.handles||[]).map(h=>byHandle.get(h)),query);
   if(result.identityOnly)continue;
   if(result.issues.length){summary.auditMissing++;addException(summary,{handle:row.handle,reason:result.issues.join('; ')});}else summary.verified++;
  }catch{summary.auditMissing++;addException(summary,{handle:row.handle,reason:translate('z4f')})}
  progress({...summary});
 }
 progress({...summary});
 return true;
}
async function runCatalogRows(plan,entity,config,summary,query,stop,progress,save=async()=>{},runId){
 const rows=entity==='products'?plan.products:plan.collections;
 // Avoid linking existing handles that lack an explicit source mapping.
 const target=await readDestination(query,{wooDuplicates:entity,bulkOptions:{stop}});
 const deps=new Map();
 if(entity==='collections'){
  for(const p of plan.products){
   const m=target.productMappings.get(sourceKey(plan.origin,p));
   if(m?.id&&!p.issue)deps.set(p.handle,{handle:p.handle,destinationHandle:m.handle,existingId:m.id,sourceId:p.sourceId});
  }
 }
 const eligible=[];
 for(const row of rows){
  if(row.issue){summaryRecord(summary,{handle:row.handle,reason:row.issue},'review');continue}
  const m=(entity==='products'?target.productMappings:target.collectionMappings).get(sourceKey(plan.origin,row));
  if(m?.id){if(entity==='collections'&&config.mergeCollections&&row.expectedInput&&!row.handles.some(h=>!deps.has(h))){eligible.push({...row,existingId:m.id,destinationHandle:m.handle,input:row.expectedInput,mergeMembers:true});continue}summaryRecord(summary,{handle:row.handle},'skipped');continue}
  const existing=(entity==='products'?target.products:target.collections).get(row.handle);
  if(existing||row.existingId){summaryRecord(summary,{handle:row.handle,reason:translate('z4g')},'review');continue}
  if(wooDuplicateMatch(target.wooDuplicates,entity==='products'?'product':'collection',row)){summaryRecord(summary,{handle:row.handle,reason:translate('woo_duplicate')},'review');continue}
  if(!row.input||entity==='collections'&&row.handles.some(h=>!deps.has(h))){summaryRecord(summary,{handle:row.handle,reason:translate('z4h')},'review');continue}
  eligible.push(row);
 }
 for(const batch of chunks(eligible,100)){
  if(stop())return false;
  const sub={...plan,products:entity==='products'?batch:[],collections:entity==='collections'?batch:[],dependencies:entity==='collections'?[...deps.values()]:[]};
  const session=await beginSession(query,sub,{platform:'woocommerce',source:plan.origin,percentage:100,fx:config.fx,stock:config.stock,demo:config.demo,fields:config.fields,collectionOnly:entity==='collections'},{fullRunId:runId});
  const results=await importCatalog(sub,()=>{},query,{persistent:true,deduplicate:true,adaptive:true,latestTarget:target,prior:session.prior,stop,claim:r=>session.claim(r),checkpoint:async(_all,batch)=>session.finish(batch)});
  for(const r of results)summaryRecord(summary,{handle:r.handle,reason:r.detail||translate('to')},r.status);
  progress({...summary});await save();
  // Review or retryable write results are never blindly followed by a new batch.
  if(unfinished(session.state.active)||results.some(r=>r.status==='review'||r.status==='retryable')||results.length!==batch.length)return false;
 }
 if(entity==='products')for(const handle of plan.missingSourceProducts||[]){summary.auditMissing++;addException(summary,{handle,reason:translate('z43')})}
 return await verifyCatalogMappings(plan,query,summary,progress,stop);
}
// A durable page commit stores only outcomes and source positions. The
// per-record cursor is atomically advanced with the historical write lock;
// a lost response keeps the claim pending for operator reconciliation.
async function previousPage(conn,entity,page,summary,fetcher,window){
 if(page===1||special.has(entity))return;
 const r=await sourcePage(conn,entity,page-1,fetcher,['orders','orders_audit','product_updates'].includes(entity)?window:{});
 if(!summary.previousPageFingerprint||!Array.isArray(r.body)||await sourcePageFingerprint(entity,r.body)!==summary.previousPageFingerprint)throw Error(translate('z4k'));
 return r.body.at(-1)?.id;
}
async function runDurablePages(first,conn,summary,config,{query,fetcher,stop,progress,onExport,save,runId}){
 let plan=first;
 const start=first.page;
 for(let page=start;page<=Math.max(1,first.pages);page++){
  if(stop())return false;
  if(page!==start)plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle:config.blogHandle,authorized:true,expectedTotal:first.total,previousLastId:await previousPage(conn,first.entity,page,summary,fetcher,config.window),mappedProducts:first.mapping,options:first.options},query,fetcher);
  if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error(translate('z6h'));
  if(summary.pageFingerprint&&summary.pageFingerprint!==plan.sourceFingerprint)throw Error(translate('z4k'));
  summary.pageFingerprint=plan.sourceFingerprint;
  summary.nextPage=page;
  const base=summary.pageBase||Object.fromEntries(['processed','created','skipped','review','verified','exported','omittedExceptions'].map(k=>[k,summary[k]||0]));
  summary.pageBase=base;await save();
  if(exportOnly(first.entity)){
   // Revisit the current export page if an acknowledgment was interrupted.
   // No export is retained in app storage.
   const records=plan.records,valid=records.filter(r=>r.payload&&!r.issue&&!r.skip);
   const parts=chunks(valid,100);for(let i=0;i<parts.length;i++){if(stop())return false;const csv=additionalCsv({...plan,records:parts[i]},true);if(!await onExport({entity:first.entity,page,pages:first.pages,part:i+1,parts:parts.length,records:parts[i].length,csv,...(first.entity==='reviews'?{manifest:reviewManifest(parts[i])}:{})}))return false;}
   for(const r of records){if(r.issue)summaryRecord(summary,{page,position:r.position,reason:r.issue===translate('y34')?r.issue:translate('tr')},'review');else if(r.skip)summaryRecord(summary,{page,position:r.position},'skipped');else {summary.processed++;summary.exported++;if(first.entity==='orders_audit'){if(r.payload.match==='matched')summary.verified++;else {summary.review++;addException(summary,{page,position:r.position,reason:translate('q2h')})}}}}
  }else{
   const resumeKey=await fingerprint([runId,summary.entity,page]);
   const results=await executeAdditional(plan,{query,confirmed:true,stop,resumeKey,progress:r=>progress({...summary,current:{page,pageProcessed:r.length,pageTotal:plan.records.length}})});
   const lock=await readHistoryLock(query);
   if(lock.pending||results.length!==plan.records.length)return false;
   for(const r of results)summaryRecord(summary,{page,position:r.position,reason:r.reason||translate('ts')},r.status);
  }
  summary.previousPageFingerprint=summary.pageFingerprint;delete summary.pageFingerprint;
  delete summary.pageBase;summary.nextPage=page+1;await save();progress({...summary});
  if(config.demo)break;
 }
 return true;
}
export async function executeFullStore(preview,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},onExport=async()=>false,checkpoint=async()=>{},resume=false}={}){
 if(!confirmed||preview.origin!==conn.url||preview.counts.some(r=>r.blocked))throw Error(translate('z4l'));
 const {config}=preview;
 const {shop}=await query('query FullStoreIdentity{shop{myshopifyDomain currencyCode}}');
 if(shop.myshopifyDomain!==preview.target.domain||shop.currencyCode!==preview.target.currency)throw Error(translate('z6h'));
 const active=(await readState(query)).value.active;
 if(unfinished(active)&&(!resume||!active.fullRunId||active.fullRunId!==(await readRunLedger(query)).value?.id||active.rows.some(r=>['started','archive_started'].includes(r.state)))||(await readHistoryLock(query)).pending)throw Error(translate('z92'));
 let report={origin:preview.origin,destination:preview.target.domain,startedAt:new Date().toISOString(),demo:config.demo,state:'running',modules:preview.counts.map(r=>newModule(r.entity,r.total))};
 const ledger=await openRunLedger(query,preview,report,{resume});report=ledger.report;
 const publish=async(finish=false)=>{const snapshot=structuredClone(report);await ledger.checkpoint(snapshot,{finish});progress(snapshot);await checkpoint(snapshot);};
 try{
  if(unfinished(active))await releaseFullRunBatch(query,ledger.id);
  for(const summary of report.modules){
   if(['complete','review','demo_excluded'].includes(summary.state))continue;
   if(stop()){report.state='paused';break;}
   if(config.demo&&['collections','category_menu','redirects','product_updates','customer_merge','configuration'].includes(summary.entity)){summary.state='demo_excluded';await publish();continue;}
   if(['products','collections'].includes(summary.entity)&&summary.state!=='pending'){
    // Re-scan catalog identities and re-audit; catalog journal still guards
    // uncertain writes. Counts for a resumed catalog describe the fresh scan.
    Object.assign(summary,newModule(summary.entity,summary.total));
   }
   summary.state='running';await publish();
   const moduleProgress=s=>{const current=s.current;delete s.current;Object.assign(summary,s);progress({...structuredClone(report),...(current?{current:{entity:summary.entity,...current}}:{})})};
   if(['products','collections'].includes(summary.entity)){
    const ok=await runCatalogRows(preview.catalog,summary.entity,config,summary,query,stop,moduleProgress,()=>publish(),ledger.id);
    summary.state=ok?(summary.review||summary.auditMissing?'review':'complete'):'interrupted';
    if(!ok){report.state=stop()?'paused':'interrupted';await publish();break;}
   }else{
    const options=additionalOptions(summary.entity,config,true);
    const page=Math.max(1,summary.nextPage||1);
    if(page>1&&special.has(summary.entity)){summary.state=summary.review?'review':'complete';await publish();continue;}
    if(summary.total!=null&&!special.has(summary.entity)&&page>Math.max(1,Math.ceil(summary.total/100))){summary.state=summary.review?'review':'complete';await publish();continue;}
    const first=await scanAdditional(conn,{entity:summary.entity,page,blogHandle:config.blogHandle,authorized:true,demo:config.demo,options,previousLastId:await previousPage(conn,summary.entity,page,summary,fetcher,config.window),...(!special.has(summary.entity)&&summary.total!=null?{expectedTotal:summary.total}:{})},query,fetcher);
    if(first.shop.myshopifyDomain!==preview.target.domain||first.shop.currencyCode!==preview.target.currency)throw Error(translate('z6h'));
    const ok=await runDurablePages(first,conn,summary,config,{query,fetcher,stop,progress:moduleProgress,onExport,save:()=>publish(),runId:ledger.id});
    summary.state=ok?(summary.review?'review':'complete'):'interrupted';
    if(!ok){report.state=stop()?'paused':'interrupted';await publish();break;}
   }
   await publish();
  }
  if(report.state==='running')report.state=report.modules.some(x=>x.review||x.auditMissing||x.state==='review')?'review':'complete';
 }catch{report.state='interrupted';const active=report.modules.find(x=>x.state==='running');if(active){active.state='interrupted';addException(active,{reason:translate('z4p')})}}
 report.finishedAt=new Date().toISOString();await publish(true);return report;
}
