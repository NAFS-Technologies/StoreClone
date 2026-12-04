import {batches,sourceIdentity} from './values.js';
import {translate} from './i18n.js';
import {reviewManifest} from './review-delta.js';
import {openRunLedger,readRunLedger,fingerprint,selectedProductFields,orderedModules,defaultFields,deltaEntities,pageCounters} from './run-ledger.js';
import {cutoverWindow,fullOrderAudit} from './fidelity.js';
import {auditProduct,auditCollection} from './catalog-audit.js';
import {catalogFields} from './catalog.js';
import {developmentRepairs} from './order-lifecycle.js';
import {prepareWooImport,wooRead} from './woo.js';
import {adminQuery,readDestination,readOrderCatalog,importCatalog,supportsBulkQueries,wooDuplicateMatch} from './admin.js';
import {readState,beginSession,unfinished,releaseFullRunBatch} from './state.js';
import {scanAdditional,executeAdditional,additionalCsv,exportOnly,modules,sourcePage,sourcePageFingerprint,sourceWindow,pageCheck,verifyAccess,verifyAdditionalSource,readHistoryLock,resolveBlog,wooMenuCategories} from './additional.js';
import {createShopifyOrderMarkerGuard} from './shopify-order-markers.js';

export const storeModules={products:translate('z3t'),collections:translate('tp'),...modules};
export {orderedModules,defaultFields};
export const initialModules=orderedModules.filter(entity=>entity!=='product_updates'&&entity!=='customer_merge');
const special=new Set(['category_menu','configuration']);
const sourceKey=(origin,row)=>sourceIdentity(origin,row.sourceId??row.handle);
const catalogEntity=entity=>entity==='products'||entity==='collections';
const windowed=(entity,c)=>deltaEntities.includes(entity)&&!fullOrderAudit(entity,c);
export function additionalOptions(entity,c,auditExisting=false){
 const options={};
 if(windowed(entity,c)){
  const modifiedAfter=c.window?.modified_after??c.modifiedAfter,modifiedBefore=c.window?.modified_before??c.modifiedBefore;
  if(modifiedAfter||modifiedBefore)Object.assign(options,{modifiedAfter,modifiedBefore});
 }
 if(entity==='product_updates')Object.assign(options,{location:c.stock,updateFields:{...c.updateFields,addVariants:c.addVariants,fillImages:c.fillImages}});
 if((typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME)&&entity==='collection_merge')options.categorySlug=c.categorySlug;
 if(entity==='reviews')Object.assign(options,{reviewerIdentity:c.reviewerIdentity,reviewBaseline:c.reviewBaseline});
 if(entity==='coupons'&&c.updateCoupons)options.updateCoupons=true;
 if(entity==='customers'&&c.preserveCustomerDistricts)options.preserveCustomerDistricts=true;
 if(auditExisting&&(entity==='customers'||entity==='customer_merge')&&c.selected?.includes(entity==='customers'?'customer_merge':'customers'))options.pairedCustomers=true;
 if(entity==='orders')options.terminalOrders=c.terminalOrders;
 if(developmentRepairs&&entity==='orders')for(const k of ['recordManualPayments','recordLifecycle'])if(c[k])options[k]=true;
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
 const fields=catalogFields(input.fields);
 const config={selected,fx,window,...(input.cutover===true?{cutover:true}:{}),stock:input.stock||'',blogHandle:selected.includes('posts')?input.blogHandle:'',addVariants:input.addVariants===true,fillImages:input.fillImages===true&&fields.images};
 for(const key of ['mergeCollections','bulk','demo','terminalOrders'])config[key]=input[key]===true;
 for(const key of ['updateCoupons','preserveCustomerDistricts'])if(input[key]===true)config[key]=true;
 if(developmentRepairs)for(const key of ['recordManualPayments','recordLifecycle'])if(input[key]===true)config[key]=true;
 if(selected.includes('reviews')&&input.reviewBaseline)config.reviewBaseline=input.reviewBaseline;
 return {...config,reviewerIdentity:input.reviewerIdentity===true,fields,updateFields:selectedProductFields(input,fields)};
}
function sourceWindows(conn,config,fetcher,stop,progress){
 let proof;
 return entity=>{
  if(config.window.modified_after&&windowed(entity,config))
   return proof??=sourceWindow(conn,'orders',fetcher,config.window,stop,(page,pages)=>
    progress?.('Checking WooCommerce order pages '+page+' / '+pages));
 };
}
async function previewSourcePage(conn,entity,fetcher,config,proof,stop){
 if(entity==='category_menu'){
  const rows=await wooMenuCategories(wooRead(conn,fetcher),stop);
  return {total:rows.length,firstSourceFingerprint:await fingerprint(rows)};
 }
 const size=proof?100:1,window=proof?config.window:{};
 const response=await sourcePage(conn,entity,1,fetcher,window,size,proof);
 const {total}=pageCheck(response,1,size);
 return {total,...(proof?{windowFingerprint:proof.fingerprint,firstSourceFingerprint:await sourcePageFingerprint(entity,response.body)}:{})};
}
export async function previewFullStore(conn,input,{query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false,authorized=false}={}){
 if(!authorized)throw Error(translate('zf'));
 const config=fullStoreConfig(input);
 const selected=new Set(config.selected),counts=[],warnings=[];
 const target=await readDestination(query,{inventory:!!config.stock,wooDuplicates:selected.has('products')||selected.has('collections'),bulk:config.bulk,bulkOptions:{stop,...(supportsBulkQueries?{fetcher,progress:(kind,n)=>progress('Shopify bulk '+kind+': '+n),onFallback:kind=>progress('Bulk '+kind+translate('z40'))}:{})}});
 if(config.stock&&!target.locations.some(l=>l.id===config.stock))throw Error(translate('z41'));
 const read=wooRead(conn,fetcher),sourceCurrency=(await read('settings/general/woocommerce_currency')).body.value;
 const readWindow=sourceWindows(conn,config,fetcher,stop,progress);
 if(!/^[A-Z]{3}$/.test(sourceCurrency||''))throw Error(translate('z42'));
 let catalog=null;
 if(selected.has('products')||selected.has('collections')){
  progress(translate('tq'));
  catalog=await prepareWooImport(conn,{percentage:100,fx:config.fx,location:config.stock,demo:config.demo,auditExisting:true,fields:{...config.fields,collections:selected.has('collections')},stop,onPage:(name,n,t)=>progress(name+' '+n+(t!=null?' / '+t:''))},()=>target,fetcher);
  for(const entity of ['products','collections'])if(selected.has(entity)){
   const rows=catalog[entity];
   counts.push({entity,total:entity==='products'?catalog.sourceProductCount:rows.length,
    eligible:rows.filter(r=>r.input&&!r.issue).length,exceptions:rows.filter(r=>r.issue).length,existing:rows.filter(r=>r.existingId).length});
  }
  warnings.push(...catalog.warnings);
  if(!config.demo&&selected.has('products')){
   const sourceKeys=new Set(catalog.products.map(row=>sourceKey(conn.url,row)));
   catalog.missingSourceProducts=[...(target.productMappings||new Map())].filter(([key,value])=>value&&JSON.parse(key)[0]===conn.url&&JSON.parse(key)[1]?.startsWith('woo:')&&!sourceKeys.has(key)).map(([,value])=>value.handle);
   if(catalog.missingSourceProducts.length)warnings.push(catalog.missingSourceProducts.length+' · '+translate('z43'));
  }
 }
 for(const entity of config.selected.filter(k=>!catalogEntity(k))){
  if(stop())throw Error(translate('y1t'));
  progress('Checking '+storeModules[entity]);
  try{
   await verifyAccess(query,entity);
   if(['orders','product_updates'].includes(entity)&&sourceCurrency!==target.currency)throw Error(translate('z45'));
   if(entity==='posts')await resolveBlog(query,config.blogHandle);
   const source=entity==='configuration'?{total:null}:await previewSourcePage(conn,entity,fetcher,config,await readWindow(entity),stop);
   counts.push({entity,...source,export:exportOnly(entity)});
  }catch(e){counts.push({entity,blocked:true,reason:e.message||translate('z48')})}
 }
 if(config.demo)warnings.push(translate('z49'));
 if(selected.has('redirects'))warnings.push(translate('z4a'));
 if(selected.has('media'))warnings.push(translate('z4b'));
 if(config.window.modified_after)warnings.push(translate('z4c'));
 if(config.terminalOrders)warnings.push(translate('z4d'));
 if(selected.has('customers')&&config.preserveCustomerDistricts)warnings.push(translate('bd2'));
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
async function verifyCatalogMappings(plan,query,summary,progress,stop,mergeCollections){
 const dest=await readDestination(query,{inventory:false});
 const products=summary.entity==='products';
 const rows=plan[summary.entity],mapping=products?dest.productMappings:dest.collectionMappings;
 const byHandle=new Map(plan.products.map(p=>[p.handle,dest.productMappings.get(sourceKey(plan.origin,p))?.id]));
 // Count each catalog row once from the final readback, including previously verified writes.
 summary.mapped=0;
 summary.verified=0;
 summary.auditMissing=rows.length;
 for(const row of rows){
  if(stop())return false;
  if(row.issue)continue;
  const current=mapping.get(sourceKey(plan.origin,row));
  let reason=translate('z4e');
  if(current?.id)try{
   summary.mapped++;
   const result=products?await auditProduct(row,current.id,query):await auditCollection(mergeCollections?{...row,mergeMembers:true}:row,current.id,(row.handles||[]).map(h=>byHandle.get(h)),query);
   reason=result.issues?.join('; ')??translate('z4f');
  }catch{reason=translate('z4f')}
  if(reason)addException(summary,{handle:row.handle,reason});
  else{summary.verified++;summary.auditMissing--}
  progress();
 }
 if(products)for(const handle of plan.missingSourceProducts||[]){summary.auditMissing++;addException(summary,{handle,reason:translate('z43')})}
 progress();
 return true;
}
async function runCatalogRows(plan,entity,config,summary,query,stop,progress,save=async()=>{},runId){
 const products=entity==='products',rows=plan[entity];
 // Avoid linking existing handles that lack an explicit source mapping.
 const target=await readDestination(query,{wooDuplicates:entity,bulkOptions:{stop}});
 const mappings=products?target.productMappings:target.collectionMappings;
 const review=(row,reason)=>summaryRecord(summary,{handle:row.handle,reason},'review');
 const deps=new Map();
 if(!products){
  for(const p of plan.products){
   const m=target.productMappings.get(sourceKey(plan.origin,p));
   if(m?.id)deps.set(p.handle,{handle:p.handle,destinationHandle:m.handle,existingId:m.id,sourceId:p.sourceId});
  }
 }
 const eligible=[];
 for(const row of rows){
  if(row.issue){review(row,row.issue);continue}
  const m=mappings.get(sourceKey(plan.origin,row));
  if(m?.id){
   if(!products&&config.mergeCollections&&row.expectedInput){
    if(row.handles.some(h=>!deps.has(h))){review(row,translate('z4h'));continue}
    eligible.push({...row,existingId:m.id,destinationHandle:m.handle,input:row.expectedInput,mergeMembers:true});
   }
   else summaryRecord(summary,{handle:row.handle},'skipped');
   continue;
  }
  if(target[entity].get(row.handle)||row.existingId){review(row,translate('z4g'));continue}
  if(wooDuplicateMatch(target.wooDuplicates,products?'product':'collection',row)){review(row,translate('woo_duplicate'));continue}
  if(!row.input||!products&&row.handles.some(h=>!deps.has(h))){review(row,translate('z4h'));continue}
  eligible.push(row);
 }
 for(const batch of batches(eligible,100)){
  if(stop())return false;
  const sub={...plan,products:products?batch:[],collections:products?[]:batch,dependencies:products?[]:[...deps.values()]};
  const session=await beginSession(query,sub,{platform:'woocommerce',source:plan.origin,percentage:100,fx:config.fx,stock:config.stock,demo:config.demo,fields:config.fields,collectionOnly:!products},{fullRunId:runId});
  const results=await importCatalog(sub,()=>{},query,{persistent:true,deduplicate:true,adaptive:true,latestTarget:target,prior:session.prior,stop,claim:r=>session.claim(r),checkpoint:async(_all,batch)=>session.finish(batch)});
  for(const r of results)summaryRecord(summary,{handle:r.handle,reason:r.detail||translate('to')},r.status);
  progress();await save();
  // Review or retryable write results are never blindly followed by a new batch.
  if(unfinished(session.state.active)||results.some(r=>r.status==='review'||r.status==='retryable')||results.length!==batch.length)return false;
 }
 if(products&&!config.demo&&config.selected.includes('product_updates')){
  summary.auditMissing=rows.length;
  return true;
 }
 return verifyCatalogMappings(plan,query,summary,progress,stop,config.mergeCollections);
}
// A durable page commit stores only outcomes and source positions. The
// per-record cursor is atomically advanced with the historical write lock;
// a lost response keeps the claim pending for operator reconciliation.
async function previousPage(conn,entity,page,summary,fetcher,config,windowProof){
 if(page===1||special.has(entity))return;
 const r=await sourcePage(conn,entity,page-1,fetcher,windowProof?config.window:{},100,windowProof);
 const {total}=pageCheck(r,page-1);
 if(summary.total!=null&&total!==summary.total||!summary.previousPageFingerprint||await sourcePageFingerprint(entity,r.body)!==summary.previousPageFingerprint)throw Error(translate('z4k'));
 return r.body.at(-1)?.id;
}
async function verifyAuditSource(conn,audit,fetcher,config,windowProof,stop){
 let digest;
 for(let page=1;page<audit.nextPage;page++){
  if(stop())return;
  const r=await sourcePage(conn,audit.entity,page,fetcher,windowProof?config.window:{},100,windowProof);
  if(pageCheck(r,page).total!==audit.total)throw Error(translate('z4k'));
  digest=await fingerprint([digest,await sourcePageFingerprint(audit.entity,r.body)]);
 }
 if(digest!==audit.orderSourceFingerprint)throw Error(translate('z4k'));
}
async function verifySettledOrders(conn,summary,config,shop,{query,fetcher,stop,windowProof,orderGuard}){
 const options=additionalOptions('orders',config,true);
 let matched=0,previousLastId,orderSourceFingerprint;
 try{
  const held=new Set(summary.exceptions.filter(row=>row.position&&row.page&&row.page<summary.nextPage).map(row=>row.page+':'+row.position));
  if(held.size!==summary.review)throw Error(translate('z4k'));
  for(let page=1;page<summary.nextPage;page++){
   if(stop())return false;
   const plan=await scanAdditional(conn,{entity:'orders',page,authorized:true,crossCheck:true,stop,options,
    expectedTotal:summary.total,previousLastId,windowProof,orderGuard},query,fetcher);
   if(plan.shop.myshopifyDomain!==shop.myshopifyDomain||plan.shop.currencyCode!==shop.currencyCode)throw Error(translate('z6h'));
   if(plan.records.some(row=>(row.issue||!row.skip)&&!held.has(page+':'+row.position))||page===summary.nextPage-1&&plan.sourceFingerprint!==summary.previousPageFingerprint)throw Error(translate('z4k'));
   matched+=plan.records.length;
   previousLastId=plan.lastSourceId;
   orderSourceFingerprint=await fingerprint([orderSourceFingerprint,plan.sourceFingerprint]);
  }
  if(matched!==summary.processed||summary.orderSourceFingerprint&&orderSourceFingerprint!==summary.orderSourceFingerprint)throw Error(translate('z4k'));
  if(!stop()){
   await orderGuard.verify();
   if(!stop())summary.orderSourceFingerprint=orderSourceFingerprint;
  }
 }catch(error){
  if(!stop()){
   summary.state='interrupted';
   throw error;
  }
 }
 return !stop();
}
async function runDurablePages(first,conn,summary,config,{query,fetcher,stop,progress,onExport,save,runId,windowProof,orderGuard}){
 let plan=first;
 const start=first.page;
 for(let page=start;page<=Math.max(1,first.pages);page++){
  if(stop())return false;
  if(page!==start)plan=await scanAdditional(conn,{entity:first.entity,page,blogHandle:config.blogHandle,authorized:true,expectedTotal:first.total,previousLastId:await previousPage(conn,first.entity,page,summary,fetcher,config,windowProof),mappedProducts:first.mapping,windowProof,orderGuard,options:first.options},query,fetcher);
  if(plan.shop.myshopifyDomain!==first.shop.myshopifyDomain||plan.shop.currencyCode!==first.shop.currencyCode)throw Error(translate('z6h'));
  if(first.entity==='orders_audit'){
   const observed=await orderGuard.fingerprint();
   if(summary.orderAuditFingerprint&&observed!==summary.orderAuditFingerprint)throw Error(translate('z4k'));
   if(observed)summary.orderAuditFingerprint=observed;
  }
  const dependencyFingerprint=plan.sourceChecks&&await fingerprint(plan.sourceChecks);
  if(summary.pageFingerprint&&(summary.pageFingerprint!==plan.sourceFingerprint||summary.pageDependencyFingerprint!==dependencyFingerprint))throw Error(translate('z4k'));
  summary.pageFingerprint=plan.sourceFingerprint;
  summary.pageDependencyFingerprint=dependencyFingerprint;
  summary.nextPage=page;
  const base=summary.pageBase||Object.fromEntries(pageCounters.map(k=>[k,summary[k]||0]));
  summary.pageBase=base;await save();
  if(exportOnly(first.entity)){
   // Revisit the current export page if an acknowledgment was interrupted.
   // No export is retained in app storage.
   const orderAudit=first.entity==='orders_audit';
   const finalAuditPage=orderAudit&&(page>=first.pages||config.demo);
   if(finalAuditPage)await orderGuard.verify();
   const records=plan.records,valid=records.filter(r=>r.payload&&!r.issue&&!r.skip);
   const parts=[...batches(valid,100)];for(let i=0;i<parts.length;i++){if(stop())return false;const csv=additionalCsv({...plan,records:parts[i]},true);if(!await onExport({entity:first.entity,page,pages:first.pages,part:i+1,parts:parts.length,records:parts[i].length,csv,...(first.entity==='reviews'?{manifest:reviewManifest(parts[i])}:{})}))return false;}
   if(orderAudit){
    if(stop())return false;
    await verifyAdditionalSource(plan,conn,fetcher,windowProof,stop);
    if(finalAuditPage)await orderGuard.verify();
   }
   for(const r of records){if(r.issue)summaryRecord(summary,{page,position:r.position,reason:r.issue===translate('y34')?r.issue:translate('tr')},'review');else if(r.skip)summaryRecord(summary,{page,position:r.position},'skipped');else {summary.processed++;summary.exported++;if(first.entity==='orders_audit'){if(r.payload.match==='matched')summary.verified++;else {summary.review++;addException(summary,{page,position:r.position,reason:translate('q2h')})}}}}
  }else{
   const resumeKey=await fingerprint([runId,summary.entity,page]);
   const results=await executeAdditional(plan,{query,fetcher,sourceConnection:conn,windowProof,orderGuard,confirmed:true,stop,resumeKey,progress:r=>progress({page,pageProcessed:r.length,pageTotal:plan.records.length})});
   const lock=await readHistoryLock(query);
   if(lock.pending||results.length!==plan.records.length)return false;
   for(const r of results)summaryRecord(summary,{page,position:r.position,reason:r.reason||translate('ts')},r.status);
  }
  if(deltaEntities.includes(first.entity)&&(page===1||summary.orderSourceFingerprint))
   summary.orderSourceFingerprint=await fingerprint([summary.orderSourceFingerprint,plan.sourceFingerprint]);
  summary.previousPageFingerprint=summary.pageFingerprint;delete summary.pageFingerprint;
  delete summary.pageDependencyFingerprint;
  delete summary.pageBase;summary.nextPage=page+1;await save();progress();
  if(config.demo)break;
 }
 return true;
}
export async function executeFullStore(preview,conn,{confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},onSourceProgress,onExport=async()=>false,checkpoint=async()=>{},resume=false}={}){
 if(!confirmed||preview.origin!==conn.url||preview.counts.some(r=>r.blocked))throw Error(translate('z4l'));
 const {config}=preview;
 const {shop}=await query('query FullStoreIdentity{shop{myshopifyDomain currencyCode}}');
 if(shop.myshopifyDomain!==preview.target.domain||shop.currencyCode!==preview.target.currency)throw Error(translate('z6h'));
 const readWindow=sourceWindows(conn,config,fetcher,stop,onSourceProgress);
 const windows=preview.counts.filter(row=>row.entity==='category_menu'&&!config.demo||config.window.modified_after&&windowed(row.entity,config));
 for(const expected of windows){
  if(stop())throw Error(translate('y1t'));
  const current=await previewSourcePage(conn,expected.entity,fetcher,config,await readWindow(expected.entity),stop);
  if(current.total!==expected.total||current.windowFingerprint!==expected.windowFingerprint||current.firstSourceFingerprint!==expected.firstSourceFingerprint)throw Error(translate('z4k'));
 }
 const active=(await readState(query)).value.active;
 if(unfinished(active)&&(!resume||!active.fullRunId||active.fullRunId!==(await readRunLedger(query)).value?.id||active.rows.some(r=>['started','archive_started'].includes(r.state)))||(await readHistoryLock(query)).pending)throw Error(translate('z92'));
 let report={origin:preview.origin,destination:preview.target.domain,startedAt:new Date().toISOString(),demo:config.demo,state:'running',modules:preview.counts.map(r=>newModule(r.entity,r.total))};
 const ledger=await openRunLedger(query,preview,report,{resume});report=ledger.report;
 const productAudit=!config.demo&&config.selected.includes('product_updates')&&report.modules.find(m=>m.entity==='products');
 const orders=report.modules.find(m=>m.entity==='orders');
 let audit=report.modules.find(m=>m.entity==='orders_audit');
 const orderGuardFor=(entity,verifyAtStart=entity==='orders')=>createShopifyOrderMarkerGuard({query,shop,stop,verifyAtStart});
 const publish=async(finish=false)=>{const snapshot=structuredClone(report);await ledger.checkpoint(snapshot,{finish});progress(snapshot);await checkpoint(snapshot);};
 try{
  if(unfinished(active))await releaseFullRunBatch(query,ledger.id);
  if(resume&&!config.demo&&!stop()&&audit?.nextPage>1&&!audit.orderSourceFingerprint){
   // Older audit checkpoints only prove the last exported page. Re-export
   // the read-only audit while keeping the other modules' committed results.
   if(audit.previousPageFingerprint)
    await previousPage(conn,audit.entity,audit.nextPage,audit,fetcher,config,await readWindow(audit.entity));
   report.modules[report.modules.indexOf(audit)]=audit=newModule(audit.entity,audit.total);
  }
  for(const summary of report.modules){
   const catalog=catalogEntity(summary.entity);
   const settled=summary.state==='complete'||summary.state==='review';
   const orderGuard=deltaEntities.includes(summary.entity)?orderGuardFor(summary.entity):undefined;
   if(resume&&!config.demo&&summary.entity==='orders'&&summary.processed){
    // Committed pages have left the per-page write cursor. Reconcile them before resuming writes or skipping the module.
    const windowProof=await readWindow(summary.entity);
    if(!await verifySettledOrders(conn,summary,config,shop,{query,fetcher,stop,windowProof,orderGuard})){
     report.state='paused';break;
    }
   }
   if(resume&&summary.entity==='category_menu'&&summary.processed&&!summary.review){
    const menu=await scanAdditional(conn,{entity:summary.entity,authorized:true,crossCheck:true,stop},query,fetcher);
    if(menu.sourceFingerprint!==summary.previousPageFingerprint||!menu.records[0]?.skip){report.state='interrupted';break}
   }
   if(resume&&catalog&&settled&&!summary.review){
    if(summary===productAudit){
     const {productMappings}=await readOrderCatalog(query),plan=preview.catalog;
     if(plan.missingSourceProducts?.length||plan.products.some(row=>{
      const mapped=productMappings.get(sourceKey(plan.origin,row));
      return !mapped?.id||mapped.handle!==(row.destinationHandle||row.handle)||row.existingId&&mapped.id!==row.existingId;
     })){report.state='interrupted';break}
    }else{
     Object.assign(summary,{verified:0,exceptions:[],omittedExceptions:0,state:'review'});
     if(!await verifyCatalogMappings(preview.catalog,query,summary,()=>{},stop,config.mergeCollections)){report.state='paused';break}
     if(summary.auditMissing){report.state='interrupted';break}
     summary.state='complete';
    }
   }
   if(settled||summary.state==='demo_excluded')continue;
   if(stop()){report.state='paused';break;}
   if(config.demo&&['collections','category_menu','redirects','product_updates','customer_merge','configuration'].includes(summary.entity)){summary.state='demo_excluded';await publish();continue;}
   if(catalog&&summary.state!=='pending'){
    // Re-scan catalog identities and re-audit; catalog journal still guards
    // uncertain writes. Counts for a resumed catalog describe the fresh scan.
    Object.assign(summary,newModule(summary.entity,summary.total));
   }
   summary.state='running';await publish();
   const moduleProgress=current=>{const snapshot=structuredClone(report);progress(current?{...snapshot,current:{entity:summary.entity,...current}}:snapshot);};
   if(catalog){
    const ok=await runCatalogRows(preview.catalog,summary.entity,config,summary,query,stop,moduleProgress,()=>publish(),ledger.id);
    summary.state=ok?(summary.review||summary.auditMissing?'review':'complete'):'interrupted';
    if(!ok){report.state=stop()?'paused':'interrupted';await publish();break;}
   }else{
    const options=additionalOptions(summary.entity,config,true);
    const page=Math.max(1,summary.nextPage||1);
    if(page>1&&special.has(summary.entity)){summary.state=summary.review?'review':'complete';await publish();continue;}
    if(summary.total!=null&&!special.has(summary.entity)&&page>Math.max(1,Math.ceil(summary.total/100))){summary.state=summary.review?'review':'complete';await publish();continue;}
    const windowProof=await readWindow(summary.entity);
    const first=await scanAdditional(conn,{entity:summary.entity,page,blogHandle:config.blogHandle,authorized:true,demo:config.demo,options,windowProof,orderGuard,previousLastId:await previousPage(conn,summary.entity,page,summary,fetcher,config,windowProof),...(!special.has(summary.entity)&&summary.total!=null?{expectedTotal:summary.total}:{})},query,fetcher);
    if(first.shop.myshopifyDomain!==preview.target.domain||first.shop.currencyCode!==preview.target.currency)throw Error(translate('z6h'));
    const firstSourceFingerprint=preview.counts.find(row=>row.entity===summary.entity)?.firstSourceFingerprint;
    if(page===1&&firstSourceFingerprint&&first.sourceFingerprint!==firstSourceFingerprint)throw Error(translate('z4k'));
    const ok=await runDurablePages(first,conn,summary,config,{query,fetcher,stop,progress:moduleProgress,onExport,save:()=>publish(),runId:ledger.id,windowProof,orderGuard});
    summary.state=ok?(summary.review?'review':'complete'):'interrupted';
    if(!ok){report.state=stop()?'paused':'interrupted';await publish();break;}
   }
   await publish();
  }
  if(report.state==='running'&&productAudit){
   // Keep processing holds when resuming a report that already recorded catalog audit exceptions.
   productAudit.exceptions=productAudit.exceptions.slice(0,productAudit.review);
   productAudit.omittedExceptions=productAudit.review-productAudit.exceptions.length;
   if(!await verifyCatalogMappings(preview.catalog,query,productAudit,()=>progress(structuredClone(report)),stop,config.mergeCollections))report.state='paused';
   else productAudit.state=productAudit.review||productAudit.auditMissing?'review':'complete';
  }
  if(report.state==='running'){
   try{
    if(!stop()){
     const finalWindow=sourceWindows(conn,config,fetcher,stop,onSourceProgress);
     for(const row of windows)if((await finalWindow(row.entity)).fingerprint!==row.windowFingerprint)throw Error(translate('z4k'));
     const audited=audit?.orderAuditFingerprint&&audit.state==='complete'&&audit.verified===audit.total;
     if(!stop()&&!config.demo&&orders?.state==='complete'&&orders.processed&&!audited){
      const windowProof=await finalWindow('orders');
      await verifySettledOrders(conn,orders,config,shop,{query,fetcher,stop,windowProof,orderGuard:orderGuardFor('orders',false)});
     }
     if(!stop()&&audit?.orderSourceFingerprint)
      await verifyAuditSource(conn,audit,fetcher,config,await finalWindow(audit.entity),stop);
     if(!stop()&&audit?.orderAuditFingerprint)await orderGuardFor('orders_audit').verify(audit.orderAuditFingerprint);
    }
   }catch(error){if(!stop())throw error;}
   report.state=stop()?'paused':report.modules.some(x=>x.review||x.auditMissing||x.state==='review')?'review':'complete';
  }
 }catch{report.state='interrupted';const active=report.modules.find(x=>x.state==='running');if(active){active.state='interrupted';addException(active,{reason:translate('z4p')})}}
 report.finishedAt=new Date().toISOString();await publish(true);return report;
}
