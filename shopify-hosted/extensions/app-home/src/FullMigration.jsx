import {scanRunDrafts,executeAdditional} from './additional.js';
import {adminQuery} from './admin.js';
import {readRunLedger,closeRunLedger,reportRows} from './run-ledger.js';
import {exportCsv} from './history-normalize.js';
import {useEffect,useRef,useState} from 'preact/hooks';
import {connection} from './woo.js';
import {previewFullStore,executeFullStore,storeModules,initialModules} from './full-store.js';
const value=e=>e.currentTarget.value,checked=e=>e.currentTarget.checked;
const labels={pending:'Pending',running:'Running',complete:'Completed',review:'Requires review',interrupted:'Interrupted',paused:'Paused',demo_excluded:'Excluded from demo'};
const fieldLabels={images:'Product and collection images',description:'Descriptions',vendor:'Brand/vendor',tags:'Tags',metadata:'SEO, cost, weight, dimensions and supported custom metadata'};
function ModuleRow({row}){
 return <s-table-row><s-table-cell>{storeModules[row.entity]}</s-table-cell><s-table-cell>{row.total??'On scan'}</s-table-cell><s-table-cell>{row.state?labels[row.state]||row.state:row.blocked?'Blocked':row.export?'Export':'Ready to process'}</s-table-cell><s-table-cell>{row.state?<s-stack gap="small"><s-text>{row.processed} processed · {row.created} submitted · {row.skipped} skipped · {row.review} review</s-text>{row.verified>0&&<s-text>{row.verified} verified</s-text>}{row.exported>0&&<s-text>{row.exported} exported</s-text>}{row.auditMissing>0&&<s-text>{row.auditMissing} missing/unverified mappings</s-text>}</s-stack>:row.blocked?<s-text color="critical">{row.reason}</s-text>:row.eligible!=null?<s-text>{row.eligible} new · {row.existing} existing · {row.exceptions} source exceptions</s-text>:<s-text>Eligibility checked on processing</s-text>}</s-table-cell></s-table-row>
}
function ModuleTable({rows}){
 return <s-table><s-table-header-row><s-table-header>Data</s-table-header><s-table-header format="numeric">Source records</s-table-header><s-table-header>Status</s-table-header><s-table-header>Details</s-table-header></s-table-header-row><s-table-body>{rows.map(row=><ModuleRow key={row.entity} row={row}/>)}</s-table-body></s-table>
}
export function FullMigration({identity,locations=[],disabled=false}){
 const [step,setStep]=useState('connect'),[source,setSource]=useState(''),[key,setKey]=useState(''),[secret,setSecret]=useState('');
 const [authorized,setAuthorized]=useState(false),[confirmed,setConfirmed]=useState(false),[selected,setSelected]=useState(initialModules.filter(k=>k!=='posts'));
 const [bulk,setBulk]=useState(false),[addVariants,setAddVariants]=useState(false),[fillImages,setFillImages]=useState(false),[mergeCollections,setMergeCollections]=useState(false);
 const [stock,setStock]=useState(''),[fx,setFx]=useState('1'),[blogHandle,setBlogHandle]=useState(''),[demo,setDemo]=useState(false),[terminalOrders,setTerminalOrders]=useState(false),[reviewerIdentity,setReviewerIdentity]=useState(false);
 const [modifiedAfter,setModifiedAfter]=useState(''),[modifiedBefore,setModifiedBefore]=useState(''),[resume,setResume]=useState(false),[ledger,setLedger]=useState(null),[closeConfirmed,setCloseConfirmed]=useState(false),[showReport,setShowReport]=useState(false);
 const [rollback,setRollback]=useState(null),[archiveConsent,setArchiveConsent]=useState(false);
 const [fields,setFields]=useState({images:true,description:true,vendor:true,tags:true,metadata:true,collections:true});
 const [busy,setBusy]=useState(''),[status,setStatus]=useState(''),[error,setError]=useState(''),[preview,setPreview]=useState(null),[report,setReport]=useState(null),[exportPart,setExportPart]=useState(null),[storageError,setStorageError]=useState(false);
 const connRef=useRef(null),alive=useRef(true),stop=useRef(false),running=useRef(false),exportResolve=useRef(null);
 
 async function refreshLedger(){try{const l=await readRunLedger(adminQuery);if(alive.current){setLedger(l.value);}}catch{if(alive.current)setStorageError(true)}}
 useEffect(()=>{alive.current=true;void refreshLedger();return()=>{alive.current=false;stop.current=true;connRef.current=null;exportResolve.current?.(false);exportResolve.current=null}},[]);
 function reset(){
  if(running.current)return;
  connRef.current=null;setStep('connect');setKey('');setSecret('');setAuthorized(false);setConfirmed(false);setPreview(null);setReport(null);setExportPart(null);setError('');setStatus('');setResume(false);setShowReport(false);void refreshLedger();
 }
 function connect(){
  try{
   if(!authorized||disabled)return;
   const input=source.trim();connRef.current=connection(/^https:\/\//i.test(input)?input:'https://'+input,key.trim(),secret.trim());
   setKey('');setSecret('');setError('');setStep('configure');
  }catch(e){setError(e.message)}
 }
 function toggle(entity,on){setSelected(prev=>on?[...new Set([...prev,entity])]:prev.filter(k=>k!==entity))}
 async function scan(){
  if(running.current||disabled||!connRef.current||!selected.length)return;
  running.current=true;stop.current=false;setBusy('scan');setError('');setPreview(null);setConfirmed(false);
  try{
   const p=await previewFullStore(connRef.current,{selected,stock,fx,blogHandle,demo,terminalOrders,reviewerIdentity,fields,modifiedAfter,modifiedBefore,bulk,addVariants,fillImages,mergeCollections},{authorized:true,stop:()=>stop.current,progress:s=>{if(alive.current)setStatus(s)}});
   if(!alive.current)return;
   if(p.target.domain!==identity.myshopifyDomain)throw Error('Destination changed. Reopen StoreClone.');
   setPreview(p);setStep('review');
  }catch(e){if(alive.current)setError(e.message||'Source preview failed.')}
  finally{running.current=false;if(alive.current){setBusy('');setStatus('')}}
 }
 function exportPage(part){
  if(!alive.current||stop.current)return Promise.resolve(false);
  setExportPart(part);
  return new Promise(resolve=>{exportResolve.current=resolve});
 }
 function continueExport(go){
  const resolve=exportResolve.current;exportResolve.current=null;setExportPart(null);resolve?.(go);
 }
 function pause(){stop.current=true;continueExport(false)}
 async function execute(){
  if(running.current||disabled||!confirmed||!preview||!connRef.current||preview.counts.some(r=>r.blocked))return;
  running.current=true;stop.current=false;setBusy('run');setStep('activity');setError('');setReport(null);setStorageError(false);
  try{
   const result=await executeFullStore(preview,connRef.current,{confirmed:true,resume,stop:()=>stop.current,onExport:exportPage,progress:r=>{if(alive.current)setReport(r)}});
   if(alive.current)setReport(result);
  }catch(e){if(alive.current)setError(e.message||'Migration stopped. Inspect Shopify checkpoints before continuing.')}
  finally{connRef.current=null;running.current=false;exportResolve.current?.(false);exportResolve.current=null;if(alive.current){setExportPart(null);setPreview(null);setConfirmed(false);setBusy('');void refreshLedger()}}
 }
 async function rollbackDrafts(write=false){if(running.current||disabled||busy||write&&(!rollback||!archiveConsent))return;running.current=true;setBusy('rollback');setError('');try{if(write){const results=await executeAdditional(rollback,{confirmed:true});setStatus(results.filter(r=>r.status==='created').length+' archived; review other outcomes.');setRollback(null);setArchiveConsent(false)}else setRollback(await scanRunDrafts())}catch(e){setError(e.message)}finally{running.current=false;setBusy('')}}
 async function closePrevious(){if(!closeConfirmed||running.current)return;setBusy('close');try{await closeRunLedger(adminQuery,true);setCloseConfirmed(false);setResume(false);await refreshLedger()}catch(e){setError(e.message)}finally{setBusy('')}}
 const saved=ledger?.report,locked=!!busy||disabled;
 const unfinishedRun=ledger&&['running','paused','interrupted'].includes(ledger.report.state);
 return <s-page heading="WooCommerce full-store migration">
  <s-link slot="breadcrumb-actions" href="/migrations">Migrations</s-link>
  <s-section><s-stack gap="small"><s-text type="strong">Destination: {identity.name} · {identity.myshopifyDomain}</s-text><s-text color="subdued">1. Connect · 2. Configure · 3. Review · 4. Migrate and reconcile</s-text></s-stack></s-section>
  {disabled&&<s-banner tone="warning">Resolve any unfinished catalog migration before starting a full-store migration.</s-banner>}
  {error&&<s-banner tone="critical">{error}</s-banner>}
  {step==='connect'&&<>
   <s-section heading="Connect your WooCommerce store"><s-stack gap="base">
    <s-paragraph>Use read-only REST credentials, HTTPS CORS and exposed pagination headers. Credentials and personal records stay in memory.</s-paragraph>
    <s-text-field label="WooCommerce installation URL" value={source} disabled={locked} onInput={e=>setSource(value(e))}/>
    <s-text-field label="Consumer key" type="password" value={key} disabled={locked} onInput={e=>setKey(value(e))}/>
    <s-text-field label="Consumer secret" type="password" value={secret} disabled={locked} onInput={e=>setSecret(value(e))}/>
    <s-checkbox label="I own or am authorized to migrate this source store and its personal data where applicable" checked={authorized} disabled={locked} onChange={e=>setAuthorized(checked(e))}/>
    <s-button variant="primary" disabled={locked||!authorized||!source.trim()||!key.trim()||!secret.trim()} onClick={connect}>Continue to data selection</s-button>
   </s-stack></s-section>
   {unfinishedRun&&<s-section heading="Resume or close previous migration"><s-stack gap="base"><s-paragraph>Reconnect with the same source and settings to resume a saved checkpoint.</s-paragraph><s-button disabled={locked} onClick={()=>{setSource(ledger.report.origin);setSelected(ledger.report.modules.map(m=>m.entity));setDemo(ledger.report.demo);setResume(true)}}>Resume saved full migration</s-button>{resume&&<s-text>Resume selected. Re-enter the original options after connecting.</s-text>}<s-checkbox label="Close the previous full-run checkpoint without deleting any Shopify data" checked={closeConfirmed} disabled={locked} onChange={e=>setCloseConfirmed(checked(e))}/><s-button disabled={locked||!closeConfirmed} onClick={closePrevious}>Close previous full run</s-button></s-stack></s-section>}
   {saved&&<s-section heading="Previous full migration summary"><s-paragraph>{saved.origin} · {labels[saved.state]||saved.state} · {saved.finishedAt||saved.startedAt}</s-paragraph><ModuleTable rows={saved.modules}/><s-paragraph>To resume, first reconcile uncertain records in Migrations or Additional data, then reconnect to create a fresh preview. Completed records use duplicate checks.</s-paragraph>{!unfinishedRun&&<s-button disabled={locked} onClick={()=>rollbackDrafts()}>Preview latest run draft rollback</s-button>}</s-section>}
   {status&&<s-text>{status}</s-text>}{rollback&&<s-section heading="Archive imported drafts"><s-paragraph>{rollback.records.length} eligible drafts (maximum 100 per preview). Review handles; archive is reversible, not deletion. No orders, customers or existing active products are changed.</s-paragraph>{rollback.records.map(r=><s-text key={r.token}>{r.handle}</s-text>)}<s-checkbox label="Archive these previewed drafts" checked={archiveConsent} disabled={locked} onChange={e=>setArchiveConsent(checked(e))}/><s-button disabled={locked||!archiveConsent||!rollback.records.length} onClick={()=>rollbackDrafts(true)}>Archive selected batch</s-button><s-button disabled={locked} onClick={()=>setRollback(null)}>Discard</s-button></s-section>}
  </>}
  {step==='configure'&&<>
   <s-section heading="Data to migrate"><s-stack gap="base">
    <s-checkbox label="Select all initial migration modules" checked={initialModules.every(k=>selected.includes(k))} disabled={locked} onChange={e=>setSelected(old=>checked(e)?[...new Set([...old,...initialModules])]:old.filter(k=>!initialModules.includes(k)))}/>
    {initialModules.map(entity=><s-checkbox key={entity} label={storeModules[entity]} checked={selected.includes(entity)} disabled={locked} onChange={e=>toggle(entity,checked(e))}/>)}
    <s-divider/>
    <s-heading>Optional existing-record changes</s-heading><s-paragraph>Explicitly mapped product fields, exact SKU prices and cost can be updated. Customer merge fills missing names, phone and addresses; existing data and marketing permissions are preserved. Freeze destination edits and stock changes before using these controls.</s-paragraph>
    {['product_updates','customer_merge'].map(entity=><s-checkbox key={entity} label={storeModules[entity]} checked={selected.includes(entity)} disabled={locked} onChange={e=>toggle(entity,checked(e))}/>)}
   {selected.includes('product_updates')&&<><s-checkbox label="Add missing SKU variants to mapped drafts" checked={addVariants} disabled={locked} onChange={e=>setAddVariants(checked(e))}/><s-checkbox label="Fill empty mapped draft galleries" checked={fillImages} disabled={locked} onChange={e=>setFillImages(checked(e))}/></>}
    {selected.includes('collections')&&<s-checkbox label="Add missing members to mapped collections" checked={mergeCollections} disabled={locked} onChange={e=>setMergeCollections(checked(e))}/>}
   </s-stack></s-section>
   <s-section heading="Mappings and import settings"><s-stack gap="base">
    <s-number-field label="Currency multiplier for new catalog prices" min={0.000001} value={fx} disabled={locked} onInput={e=>setFx(value(e))}/>
    <s-select label="Inventory destination" value={stock||'none'} disabled={locked} onChange={e=>setStock(value(e)==='none'?'':value(e))}><s-option value="none">Do not import stock</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select>
    {Object.entries(fieldLabels).map(([k,label])=><s-checkbox key={k} label={label} checked={fields[k]} disabled={locked} onChange={e=>setFields(old=>({...old,[k]:checked(e)}))}/>)}
    <s-heading>Optional final cutover window</s-heading><s-paragraph>Both UTC timestamps are required. Orders, mapped product changes and order audit use the window. New products and customers are rescanned with duplicate checks.</s-paragraph><s-text-field label="Modified after (UTC)" value={modifiedAfter} placeholder="2026-11-01T00:00:00Z" disabled={locked} onInput={e=>setModifiedAfter(value(e))}/><s-text-field label="Modified before (UTC)" value={modifiedBefore} placeholder="2026-11-30T00:00:00Z" disabled={locked} onInput={e=>setModifiedBefore(value(e))}/>
    {selected.includes('posts')&&<s-text-field label="Existing destination blog handle (required for posts)" value={blogHandle} disabled={locked} onInput={e=>setBlogHandle(value(e))}/>}
    {selected.some(k=>['orders','orders_audit'].includes(k))&&<s-checkbox label="Enable experimental historical cancellations and refund transactions (development-store validated only)" checked={terminalOrders} disabled={locked} onChange={e=>setTerminalOrders(checked(e))}/>}
    {selected.includes('reviews')&&<s-checkbox label="Include reviewer name and email only with documented permission" checked={reviewerIdentity} disabled={locked} onChange={e=>setReviewerIdentity(checked(e))}/>}
    <s-checkbox label="Use Shopify Bulk API for destination catalog scan (read only; falls back to pagination)" checked={bulk} disabled={locked} onChange={e=>setBulk(checked(e))}/>
    <s-checkbox label="Demo migration (up to 20 products and 5 other records per module)" checked={demo} disabled={locked} onChange={e=>setDemo(checked(e))}/>
    <s-button variant="primary" loading={busy==='scan'} disabled={locked||!selected.length} onClick={scan}>Scan selected data</s-button>
    {busy==='scan'?<s-button onClick={pause}>Stop scan</s-button>:<s-button variant="secondary" onClick={reset}>Disconnect source</s-button>}
    {status&&<s-text>{status}</s-text>}
   </s-stack></s-section>
  </>}
  {step==='review'&&preview&&<>
   <s-section heading="Review migration"><s-stack gap="base">
    <s-paragraph>Source: {preview.origin} ({preview.sourceCurrency}) · Destination currency: {preview.target.currency}</s-paragraph>
    <ModuleTable rows={preview.counts}/>
    {preview.warnings.map((w,i)=><s-banner key={i} tone="warning">{w}</s-banner>)}
    {preview.catalog?.products.length>0&&<s-stack gap="small"><s-heading>Product sample</s-heading>{preview.catalog.products.slice(0,5).map(p=><s-text key={p.handle}>{p.title} · {p.issue?'Requires review':p.existingId?'Existing':'New draft'}</s-text>)}</s-stack>}
    <s-banner tone="warning">Freeze the source and destination. Disable external email, fulfillment and accounting automations. Confirm eligible records and selected updates; unrelated records stay untouched.</s-banner>
    <s-checkbox label="I verified the source and destination, understand the selected updates and exports, and authorize this migration" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(checked(e))}/>
    <s-stack direction="inline" gap="base"><s-button variant="primary" disabled={locked||!confirmed||preview.counts.some(r=>r.blocked)} onClick={execute}>{resume?'Resume full migration':demo?'Run demo migration':'Start full migration'}</s-button><s-button disabled={locked} onClick={()=>{setPreview(null);setConfirmed(false);setStep('configure')}}>Change selection</s-button><s-button disabled={locked} onClick={reset}>Disconnect</s-button></s-stack>
   </s-stack></s-section>
  </>}
  {step==='activity'&&<>
   {report&&<s-section heading="Migration activity"><s-stack gap="base"><s-text type="strong">{labels[report.state]||report.state}</s-text><ModuleTable rows={report.modules}/>{report.current&&<s-paragraph>Processing {storeModules[report.current.entity]}: page {report.current.page}, {report.current.pageProcessed}/{report.current.pageTotal} records</s-paragraph>}{report.modules.filter(m=>m.exceptions?.length).map(m=><s-stack key={m.entity} gap="small"><s-heading>{storeModules[m.entity]} — exceptions</s-heading>{m.exceptions.slice(0,20).map((r,i)=><s-text key={i}>{r.handle||('Page '+(r.page||1)+', record '+(r.position||'?'))}: {r.reason||'Inspect destination'}</s-text>)}{m.exceptions.length>20&&<s-text>{m.exceptions.length-20} additional listed exceptions; review the saved summary and source.</s-text>}{m.omittedExceptions>0&&<s-text>{m.omittedExceptions} further exceptions exceed the summary cap.</s-text>}</s-stack>)}</s-stack></s-section>}
   {storageError&&<s-banner tone="warning">Summary or checkpoint access needs review. Shopify per-record write checks remain active.</s-banner>}
   {report&&busy!=='run'&&<s-section heading="Consolidated migration report"><s-button onClick={()=>setShowReport(v=>!v)}>{showReport?'Hide report':'Prepare consolidated CSV'}</s-button>{showReport&&<s-stack gap="small"><s-paragraph>Copy the CSV to a UTF-8 file. Report contains summary counts and bounded exceptions, not raw customer/order data.</s-paragraph><s-text-area label="Migration report CSV" value={exportCsv(reportRows(report))} readOnly rows={12}/></s-stack>}</s-section>}
   {exportPart&&<s-section heading="Save export before continuing"><s-stack gap="base"><s-paragraph>{storeModules[exportPart.entity]} · Page {exportPart.page} of {exportPart.pages||1} · Part {exportPart.part}/{exportPart.parts} · {exportPart.records} records</s-paragraph><s-banner>Save UTF-8 CSV before continuing. Exports are in memory only; reviews require a compatible review app.</s-banner><s-text-area label="CSV contents" readOnly rows={10} value={exportPart.csv}/><s-button variant="primary" onClick={()=>continueExport(true)}>I saved this CSV — continue</s-button><s-button onClick={pause}>Pause without continuing</s-button></s-stack></s-section>}
   {busy==='run'?<s-section><s-button onClick={pause}>Pause after current record</s-button><s-paragraph>Keep StoreClone open. Closing the app stops foreground processing.</s-paragraph></s-section>:<s-section><s-stack direction="inline" gap="base"><s-button variant="primary" onClick={reset}>Start a fresh preview</s-button><s-link href="/additional">Reconcile additional data</s-link><s-link href="/migrations">Review catalog checkpoints</s-link></s-stack></s-section>}
  </>}
 </s-page>
}
