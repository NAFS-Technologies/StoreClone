import {openRunLedger,fingerprint} from './run-ledger.js';
import {cutoverWindow} from './fidelity.js';
import {auditProduct,auditCollection} from './catalog-audit.js';
import {prepareWooImport,wooRead} from './woo.js';
import {adminQuery,readDestination,importCatalog} from './admin.js';
import {readState,beginSession,unfinished} from './state.js';
import {scanAdditional,executeAdditional,executeAdditionalSeries,additionalCsv,exportOnly,modules,sourcePage,verifyAccess,readHistoryLock} from './additional.js';

export const storeModules={products:'Products, variants, images and inventory',collections:'Categories and brands',...modules};
export const initialModules=['products','collections','customers','orders','coupons','pages','posts','media','category_menu','redirects','reviews','refund_archive','configuration','orders_audit'];
export const orderedModules=['products','collections','product_updates','customers','customer_merge','orders','coupons','pages','posts','media','category_menu','redirects','reviews','refund_archive','configuration','orders_audit'];
const configFields={images:true,description:true,vendor:true,tags:true,collections:true,metadata:true};
const special=new Set(['category_menu','configuration']);
const chunks=(rows,n)=>Array.from({length:Math.ceil(rows.length/n)},(_,i)=>rows.slice(i*n,(i+1)*n));
const sourceKey=(origin,row)=>JSON.stringify([origin,row.sourceId??row.handle]);
export function fullStoreConfig(input){
 const selected=orderedModules.filter(k=>input.selected?.includes(k));
 if(!selected.length)throw Error('Select at least one module.');
 const fx=Number(input.fx||1);if(!Number.isFinite(fx)||fx<=0||fx>1e6)throw Error('Enter a valid currency multiplier.');
 if(input.stock&&!/^gid:\/\/shopify\/Location\/\d+$/.test(input.stock))throw Error('Select an existing Shopify stock location.');
 if(selected.includes('posts')&&!/^[a-z0-9][a-z0-9-]{0,254}$/.test(input.blogHandle||''))throw Error('Choose an existing destination blog handle or exclude posts.');
 const window=cutoverWindow(input.modifiedAfter,input.modifiedBefore);
 return {selected,fx,window,stock:input.stock||'',blogHandle:selected.includes('posts')?input.blogHandle:'',bulk:input.bulk===true,demo:input.demo===true,terminalOrders:input.terminalOrders===true,reviewerIdentity:input.reviewerIdentity===true,fields:{...configFields,...Object.fromEntries(Object.keys(configFields).map(k=>[k,input.fields?.[k]!==false]))}};
}
async function totalFor(conn,entity,fetcher,window={}){
 const response=await sourcePage(conn,entity,1,fetcher,window,1);
 const total=Number(response.total);
 if(response.total==null||response.pages==null||!Number.isSafeInteger(total)||total<0||total>200000||Number(response.pages)!==total||!Array.isArray(response.body)||response.body.length!==Math.min(total,1))throw Error('Source count is not reliable; expose WooCommerce pagination headers.');
 return total;
}
export async function previewFullStore(conn,input,{query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false,authorized=false}={}){
 if(!authorized)throw Error('Confirm authorization to access the source.');
 const config=fullStoreConfig(input);
 const target=await readDestination(query,{inventory:!!config.stock,bulk:config.bulk,bulkOptions:{fetcher,stop,progress:(kind,n)=>progress('Shopify bulk '+kind+': '+n),onFallback:kind=>progress('Bulk '+kind+' unavailable; using regular pagination')}});
 if(config.stock&&!target.locations.some(l=>l.id===config.stock))throw Error('Stock location is not active.');
 const read=wooRead(conn,fetcher),sourceCurrency=(await read('settings/general/woocommerce_currency')).body.value;
 if(!/^[A-Z]{3}$/.test(sourceCurrency||''))throw Error('Source currency could not be verified.');
 const selected=new Set(config.selected),counts=[],warnings=[];
 let catalog=null;
 if(selected.has('products')||selected.has('collections')){
  progress('Scanning products and collections');
  catalog=await prepareWooImport(conn,{percentage:100,fx:config.fx,location:config.stock,demo:config.demo,auditExisting:true,fields:{...config.fields,collections:selected.has('collections')},stop,onPage:(name,n,t)=>progress(name+' '+n+(t!=null?' / '+t:''))},()=>target,fetcher);
  if(selected.has('products'))counts.push({entity:'products',total:catalog.sourceProductCount,eligible:catalog.products.filter(r=>r.input&&!r.issue).length,exceptions:catalog.products.filter(r=>r.issue).length,existing:catalog.products.filter(r=>r.existingId).length});
  if(selected.has('collections'))counts.push({entity:'collections',total:catalog.collections.length,eligible:catalog.collections.filter(r=>r.input&&!r.issue).length,exceptions:catalog.collections.filter(r=>r.issue).length,existing:catalog.collections.filter(r=>r.existingId).length});
  warnings.push(...catalog.warnings);
 }
 for(const entity of config.selected.filter(k=>!['products','collections'].includes(k))){
  if(stop())throw Error('Scan stopped. Reconnect and start a fresh preview.');
  progress('Checking '+storeModules[entity]);
  try{
   await verifyAccess(query,entity);
   if(['orders','product_updates'].includes(entity)&&sourceCurrency!==target.currency)throw Error('Historical orders and mapped updates require identical store currencies.');
   if(entity==='posts'){
    const {blogs}=await query('query FullStoreBlogs{blogs(first:100){nodes{id handle} pageInfo{hasNextPage}}}');
    if(blogs.pageInfo.hasNextPage||blogs.nodes.filter(b=>b.handle===config.blogHandle).length!==1)throw Error('Destination blog not found.');
   }
   const total=entity==='configuration'?null:await totalFor(conn,entity,fetcher,['orders','orders_audit','product_updates'].includes(entity)?config.window:{});
   if(entity==='category_menu'&&total>250)throw Error('Category menu exceeds 250 terms; split manually.');
   counts.push({entity,total,export:exportOnly(entity)});
  }catch(e){counts.push({entity,blocked:true,reason:e.message||'Source or destination access unavailable.'})}
 }
 if(config.demo)warnings.push('Demo uses up to 20 products and 5 records per other module. Collections, navigation, redirects, mapped updates and configuration are skipped in demo.');
 if(selected.has('redirects'))warnings.push('Product redirects require mapped active products. Draft products are not published automatically; run redirects again after publication.');
 if(selected.has('media'))warnings.push('Media writes submit public images; file processing and theme placement require merchant review.');
 if(config.window.modified_after)warnings.push('Cutover window applies to orders, mapped product updates and order audit. New products and customers are rescanned in full with duplicate protection.');
 if(config.terminalOrders)warnings.push('Terminal history is experimental; only enable following live development-store validation.');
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
  if(!current?.id){summary.auditMissing++;addException(summary,{handle:row.handle,reason:'No verified app-owned destination mapping.'});continue}
  summary.mapped++;
  try{
   const result=summary.entity==='products'?await auditProduct(row,current.id,query):await auditCollection(row,current.id,(row.handles||[]).map(h=>byHandle.get(h)),query);
   if(result.identityOnly)continue;
   if(result.issues.length){summary.auditMissing++;addException(summary,{handle:row.handle,reason:result.issues.join('; ')});}else summary.verified++;
  }catch{summary.auditMissing++;addException(summary,{handle:row.handle,reason:'Destination field reconciliation could not be completed.'})}
  progress({...summary});
 }
 progress({...summary});
 return true;
}
async function runCatalogRows(plan,entity,config,summary,query,stop,progress,save=async()=>{}){
 const rows=entity==='products'?plan.products:plan.collections;
 // Avoid linking existing handles that lack an explicit source mapping.
 const target=await readDestination(query,{inventory:false});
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
  if(m?.id){summaryRecord(summary,{handle:row.handle},'skipped');continue}
  const existing=(entity==='products'?target.products:target.collections).get(row.handle);
  if(existing||row.existingId){summaryRecord(summary,{handle:row.handle,reason:'Existing handle lacks explicit source mapping. No overwrite.'},'review');continue}
  if(!row.input||entity==='collections'&&row.handles.some(h=>!deps.has(h))){summaryRecord(summary,{handle:row.handle,reason:'Missing mapped source record or collection members.'},'review');continue}
  eligible.push(row);
 }
 for(const batch of chunks(eligible,100)){
  if(stop())return false;
  const sub={...plan,products:entity==='products'?batch:[],collections:entity==='collections'?batch:[],dependencies:entity==='collections'?[...deps.values()]:[]};
  const session=await beginSession(query,sub,{platform:'woocommerce',source:plan.origin,percentage:100,fx:config.fx,stock:config.stock,demo:config.demo,fields:config.fields,collectionOnly:entity==='collections'});
  const results=await importCatalog(sub,()=>{},query,{persistent:true,deduplicate:true,adaptive:true,prior:session.prior,stop,claim:r=>session.claim(r),checkpoint:async(_all,batch)=>session.finish(batch)});
  for(const r of results)summaryRecord(summary,{handle:r.handle,reason:r.detail||'Inspect destination.'},r.status);
  progress({...summary});await save();
  // Review or retryable write results are never blindly followed by a new batch.
  if(unfinished(session.state.active)||results.some(r=>r.status==='review'||r.status==='retryable')||results.length!==batch.length)return false;
 }
 return await verifyCatalogMappings(plan,query,summary,progress,stop);
}
async function processExport(first,conn,summary,config,{query,fetcher,stop,progress,onExport}){
 let plan=first;
 for(let page=1;page<=Math.max(1,first.pages);page++){
  if(stop())return false;
  if(page!==1){
   plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle:config.blogHandle,authorized:true,expectedTotal:first.total,previousLastId:plan.lastSourceId,mappedProducts:first.mapping,options:first.options},query,fetcher);
   if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error('Destination changed during export.');
  }
  const records=config.demo?plan.records.slice(0,5):plan.records;
  for(const row of records){
   if(row.issue)summaryRecord(summary,{page,position:row.position,reason:'Source record could not be exported.'},'review');
   else if(row.skip)summaryRecord(summary,{page,position:row.position},'skipped');
  }
  const valid=records.filter(r=>r.payload&&!r.issue&&!r.skip);
  const parts=chunks(valid,100);
  for(let i=0;i<parts.length;i++){
   if(stop())return false;
   const csv=additionalCsv({...plan,records:parts[i]},true);
   if(!await onExport({entity:first.entity,page,pages:first.pages,part:i+1,parts:parts.length,records:parts[i].length,csv}))return false;
   summary.exported+=parts[i].length;summary.processed+=parts[i].length;
   if(first.entity==='orders_audit')for(const r of parts[i])if(r.payload.match==='matched')summary.verified++;else{summary.review++;addException(summary,{page,position:r.position,reason:'Order audit mismatch or unsupported order.'})}
   progress({...summary});
  }
  if(config.demo)break;
 }
 return true;
}
// A durable page commit stores only outcomes and source positions. The
// per-record cursor is atomically advanced with the historical write lock;
// a lost response keeps the claim pending for operator reconciliation.
async function runDurablePages(first,conn,summary,config,{query,fetcher,stop,progress,onExport,save,runId}){
 let plan=first;
 const start=first.page;
 for(let page=start;page<=Math.max(1,first.pages);page++){
  if(stop())return false;
  if(page!==start)plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle:config.blogHandle,authorized:true,expectedTotal:first.total,previousLastId:plan.lastSourceId,mappedProducts:first.mapping,options:first.options},query,fetcher);
  if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error('Destination changed during migration.');
  summary.nextPage=page;
  const base=summary.pageBase||Object.fromEntries(['processed','created','skipped','review','verified','exported','omittedExceptions'].map(k=>[k,summary[k]||0]));
  summary.pageBase=base;await save();
  if(exportOnly(first.entity)){
   // Revisit the current export page if an acknowledgment was interrupted.
   // No export is retained in app storage.
   const records=plan.records,valid=records.filter(r=>r.payload&&!r.issue&&!r.skip);
   const csv=valid.length?additionalCsv({...plan,records:valid},true):'';
   if(csv&&!await onExport({entity:first.entity,page,pages:first.pages,part:1,parts:1,records:valid.length,csv}))return false;
   for(const r of records){if(r.issue)summaryRecord(summary,{page,position:r.position,reason:'Export exception'},'review');else if(r.skip)summaryRecord(summary,{page,position:r.position},'skipped');else {summary.processed++;summary.exported++;if(first.entity==='orders_audit'){if(r.payload.match==='matched')summary.verified++;else {summary.review++;addException(summary,{page,position:r.position,reason:'Order reconciliation exception'})}}}}
  }else{
   const resumeKey=await fingerprint([runId,summary.entity,page]);
   const results=await executeAdditional(plan,{query,confirmed:true,stop,resumeKey,progress:r=>progress({...summary,current:{page,pageProcessed:r.length,pageTotal:plan.records.length}})});
   const lock=await readHistoryLock(query);
   if(lock.pending||results.length!==plan.records.length)return false;
   for(const r of results)summaryRecord(summary,{page,position:r.position,reason:'Inspect source and destination.'},r.status);
  }
  delete summary.pageBase;summary.nextPage=page+1;await save();progress({...summary});
  if(config.demo)break;
 }
 return true;
}
export async function executeFullStore(preview,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},onExport=async()=>false,checkpoint=async()=>{},durable=false,resume=false}={}){
 if(!confirmed||preview.origin!==conn.url||preview.counts.some(r=>r.blocked))throw Error('Confirm an unblocked migration preview.');
 const {config}=preview;
 const {shop}=await query('query FullStoreIdentity{shop{myshopifyDomain currencyCode}}');
 if(shop.myshopifyDomain!==preview.target.domain||shop.currencyCode!==preview.target.currency)throw Error('Destination changed. Rescan.');
 if(unfinished((await readState(query)).value.active)||(await readHistoryLock(query)).pending)throw Error('Resolve existing migration checkpoints before starting.');
 let report={origin:preview.origin,destination:preview.target.domain,startedAt:new Date().toISOString(),demo:config.demo,state:'running',modules:preview.counts.map(r=>newModule(r.entity,r.total))};
 const ledger=durable?await openRunLedger(query,preview,report,{resume}):null;
 if(ledger)report=ledger.report;
 const publish=async(finish=false)=>{const snapshot=structuredClone(report);if(ledger)await ledger.checkpoint(snapshot,{finish});progress(snapshot);await checkpoint(snapshot);};
 try{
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
    const ok=await runCatalogRows(preview.catalog,summary.entity,config,summary,query,stop,moduleProgress,()=>publish());
    summary.state=ok?(summary.review||summary.auditMissing?'review':'complete'):'interrupted';
    if(!ok){report.state=stop()?'paused':'interrupted';await publish();break;}
   }else{
    const options={...(summary.entity==='product_updates'?{location:config.stock,updateFields:{title:true,descriptionHtml:config.fields.description,vendor:config.fields.vendor,productType:true,seo:config.fields.metadata,prices:true,cost:config.fields.metadata}}:{}),...(summary.entity==='orders'?{auditExisting:true}:{}),...(summary.entity==='reviews'?{reviewerIdentity:config.reviewerIdentity}:{}),...(['orders','orders_audit'].includes(summary.entity)?{terminalOrders:config.terminalOrders}:{}),...(['orders','orders_audit','product_updates'].includes(summary.entity)&&config.window.modified_after?{modifiedAfter:config.window.modified_after,modifiedBefore:config.window.modified_before}:{})};
    const page=ledger?Math.max(1,summary.nextPage||1):1;
    if(ledger&&summary.total!=null&&!special.has(summary.entity)&&page>Math.max(1,Math.ceil(summary.total/100))){summary.state=summary.review?'review':'complete';await publish();continue;}
    const first=await scanAdditional(conn,{entity:summary.entity,page,blogHandle:config.blogHandle,authorized:true,demo:config.demo,options,...(!special.has(summary.entity)&&summary.total!=null?{expectedTotal:summary.total}:{})},query,fetcher);
    if(first.shop.myshopifyDomain!==preview.target.domain||first.shop.currencyCode!==preview.target.currency)throw Error('Destination changed during migration.');
    if(ledger&&!special.has(summary.entity)){
     const ok=await runDurablePages(first,conn,summary,config,{query,fetcher,stop,progress:moduleProgress,onExport,save:()=>publish(),runId:ledger.id});
     summary.state=ok?(summary.review?'review':'complete'):'interrupted';
     if(!ok){report.state=stop()?'paused':'interrupted';await publish();break;}
    }else if(exportOnly(summary.entity)){
     const ok=await processExport(first,conn,summary,config,{query,fetcher,stop,progress:moduleProgress,onExport});
     summary.state=ok?(summary.review?'review':'complete'):'paused';if(!ok){report.state='paused';await publish();break;}
    }else if(config.demo||first.pages<=1){
     const results=await executeAdditional(first,{query,confirmed:true,stop});
     for(const r of results)summaryRecord(summary,{page:1,position:r.position,reason:'Inspect source and destination.'},r.status);
     const lock=await readHistoryLock(query);
     if(lock.pending||results.length!==first.records.length){summary.state='interrupted';report.state=stop()?'paused':'interrupted';await publish();break;}
     summary.state=summary.review?'review':'complete';
    }else{
     const run=await executeAdditionalSeries(first,conn,{query,fetcher,confirmed:true,stop,blogHandle:config.blogHandle,progress:r=>{progress({...structuredClone(report),current:{entity:summary.entity,page:r.page,pageProcessed:r.pageProcessed,pageTotal:r.pageTotal}})},checkpoint:async r=>{Object.assign(summary,{processed:r.processed,created:r.created,skipped:r.skipped,review:r.review,nextPage:r.nextPage,exceptions:r.exceptions,omittedExceptions:r.omittedExceptions});await publish()}});
     summary.state=run.state;
     if(run.nextPage<=run.pages||['paused','interrupted'].includes(run.state)){report.state=run.state==='paused'?'paused':'interrupted';await publish();break;}
    }
   }
   await publish();
  }
  if(report.state==='running')report.state=report.modules.some(x=>x.review||x.auditMissing||x.state==='review')?'review':'complete';
 }catch{report.state='interrupted';const active=report.modules.find(x=>x.state==='running');if(active){active.state='interrupted';addException(active,{reason:'Source, permission or destination verification failed; rescan and inspect checkpoints.'})}}
 report.finishedAt=new Date().toISOString();await publish(true);return report;
}
