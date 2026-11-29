import {useEffect,useRef,useState} from 'preact/hooks';
import {connection} from './woo.js';
import {modules,scanAdditional,executeAdditional,executeAdditionalSeries,additionalCsv,readHistoryLock,clearHistoryLock,exportOnly as isExport} from './additional.js';

const value=e=>e.currentTarget.value;
const checked=e=>e.currentTarget.checked;
export function AdditionalMigration({identity,locations=[],disabled=false}){
 const [source,setSource]=useState(''),[key,setKey]=useState(''),[secret,setSecret]=useState('');
 const [entity,setEntity]=useState('customers'),[page,setPage]=useState('1'),[blog,setBlog]=useState(''),[demo,setDemo]=useState(false);
 const [authorized,setAuthorized]=useState(false),[confirmed,setConfirmed]=useState(false),[plan,setPlan]=useState(null);
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[results,setResults]=useState([]),[csv,setCsv]=useState(''),[pending,setPending]=useState(null),[unlock,setUnlock]=useState(false);
 const [previous,setPrevious]=useState(null),[excluded,setExcluded]=useState(new Set());
 const [modifiedAfter,setModifiedAfter]=useState(''),[modifiedBefore,setModifiedBefore]=useState(''),[location,setLocation]=useState(''),[reviewerIdentity,setReviewerIdentity]=useState(false),[terminalOrders,setTerminalOrders]=useState(false);
 const [updateFields,setUpdateFields]=useState({title:true,descriptionHtml:true,vendor:true,productType:true,seo:true,prices:true,cost:true});
 const [whole,setWhole]=useState(false),[series,setSeries]=useState(null),[savedSeries,setSavedSeries]=useState(null),[seriesProgress,setSeriesProgress]=useState(null);
 const credentialRef=useRef(null),storageKey='storeclone:additional-progress:v1:'+identity.myshopifyDomain;
 const stop=useRef(false),running=useRef(false),alive=useRef(true);
 useEffect(()=>{alive.current=true;void refreshLock();void (async()=>{try{const saved=await globalThis.shopify?.storage?.get(storageKey);if(alive.current&&saved&&saved.destination===identity.myshopifyDomain&&Object.hasOwn(modules,saved.entity)&&Number.isSafeInteger(saved.nextPage))setSavedSeries(saved)}catch{}})();return()=>{alive.current=false;stop.current=true;credentialRef.current=null}},[]);
 async function refreshLock(){try{const x=await readHistoryLock();if(alive.current)setPending(x.pending)}catch{if(alive.current)setError('Unable to verify the migration checkpoint. Reopen this page.');}}
 function reset(){credentialRef.current=null;setPlan(null);setConfirmed(false);setCsv('');setResults([]);setExcluded(new Set());setError('');setSeries(null);setSeriesProgress(null)}
 const exportOnly=isExport(entity),windowAllowed=['orders','orders_audit','product_updates'].includes(entity);
 const options={...(windowAllowed?{modifiedAfter,modifiedBefore}:{}),...(entity==='product_updates'?{location,updateFields}:{}),...(entity==='reviews'?{reviewerIdentity}:{}),...(['orders','orders_audit'].includes(entity)?{terminalOrders}:{})};
 async function scan(){
  if(running.current||disabled||!authorized)return;
  running.current=true;setBusy('scan');reset();stop.current=false;
  try{
   const input=source.trim(),conn=connection(/^https:\/\//i.test(input)?input:'https://'+input,key.trim(),secret.trim());
   const current=await scanAdditional(conn,{entity,page:Number(page),blogHandle:blog,demo,authorized,options,expectedTotal:previous?.origin===conn.url&&previous?.entity===entity?previous.total:undefined});
   if(!alive.current)return;
   if(current.shop.myshopifyDomain!==identity.myshopifyDomain)throw Error('Destination store changed. Reopen StoreClone.');
   if(whole&&!demo&&!exportOnly)credentialRef.current=conn;
   setPlan(current);setPrevious({origin:current.origin,entity,total:current.total,pages:current.pages});setAuthorized(false);
  }catch(e){if(alive.current)setError(e.message||'Scan did not complete.')}
  finally{running.current=false;if(alive.current){setKey('');setSecret('');setBusy('')}}
 }
 async function run(){
  if(running.current||disabled||!plan||!confirmed||pending&&!exportOnly)return;
  running.current=true;setBusy('import');setError('');setResults([]);stop.current=false;
  try{
   const selected={...plan,records:plan.records.filter(r=>!excluded.has(r.position))};
   if(exportOnly)setCsv(additionalCsv(selected,true));
   else if(whole){
    if(!credentialRef.current)throw Error('Source connection expired. Generate a fresh preview.');
    const done=await executeAdditionalSeries(selected,credentialRef.current,{confirmed:true,blogHandle:blog,stop:()=>stop.current,progress:r=>{if(alive.current)setSeriesProgress(r)},checkpoint:async r=>{if(alive.current)setSavedSeries(r);try{await globalThis.shopify?.storage?.set(storageKey,r)}catch{}}});
    if(!alive.current)return;setSeries(done);setSeriesProgress(null);
    if(done.state==='interrupted')setError('Full migration stopped on a source or destination error. Reconnect, inspect the checkpoint and preview the same source page.');
   }
   else {
    const done=await executeAdditional(selected,{confirmed:true,stop:()=>stop.current,progress:r=>{if(alive.current)setResults([...r])}});
    if(!alive.current)return;
    setResults(done);if(done.length<selected.records.length)setError('Batch stopped. Review the remaining records and reconnect for a fresh preview.');
   }
  }catch{if(alive.current)setError('Migration did not complete. Inspect Shopify and refresh the checkpoint before retrying.')}
  finally{running.current=false;credentialRef.current=null;if(alive.current){setPlan(null);setConfirmed(false);setBusy('');void refreshLock()}}
 }
 async function release(){
  if(running.current||!unlock||disabled)return;
  running.current=true;setBusy('unlock');
  try{await clearHistoryLock(undefined,true);setUnlock(false);await refreshLock();}
  catch(e){setError(e.message)}finally{running.current=false;setBusy('')}
 }
 const locked=!!busy||disabled;
 const valid=plan?.records.filter(r=>r.payload&&!r.issue&&!excluded.has(r.position)).length||0;
 const counts={created:results.filter(r=>r.status==='created').length,skipped:results.filter(r=>r.status==='skipped').length,review:results.filter(r=>r.status==='review').length};
 return <s-page heading="Additional WooCommerce data">
  <s-link slot="breadcrumb-actions" href="/migrations">Migrations</s-link>
  <s-section heading="Migration sequence"><s-paragraph>Import products first using Migrations. Then migrate customers before historical orders, followed by reviews, SEO redirects, discounts and content. Use a frozen source or reconcile each page before cutover.</s-paragraph><s-text>Destination: {identity.name} · {identity.myshopifyDomain}</s-text></s-section>
  {disabled&&<s-banner tone="warning">Finish or close the catalog migration before importing additional data.</s-banner>}
  {pending&&<s-banner tone="critical" heading="Uncertain previous write"><s-stack gap="base"><s-paragraph>Inspect the destination and close all other StoreClone sessions. Inspect the original source order number or mapped destination resource; the checkpoint identifier is {pending.token.slice(0,16)}. Clearing a checkpoint does not undo or retry a write.</s-paragraph><s-checkbox label="I inspected the previous write and closed other sessions" checked={unlock} onChange={e=>setUnlock(checked(e))} disabled={locked}/><s-button disabled={!unlock||locked} onClick={release}>Clear checkpoint after reconciliation</s-button></s-stack></s-banner>}
  {error&&<s-banner tone="critical">{error}</s-banner>}
  <s-section heading="Source and data type">
   <s-stack gap="base">
    <s-text-field label="WooCommerce installation URL" value={source} disabled={locked} onInput={e=>{setSource(value(e));setPrevious(null);setPage('1');reset()}}/>
    <s-text-field label="Read-only consumer key" type="password" value={key} disabled={locked} onInput={e=>setKey(value(e))}/>
    <s-text-field label="Consumer secret" type="password" value={secret} disabled={locked} onInput={e=>setSecret(value(e))}/>
    <s-select label="Data to migrate" value={entity} disabled={locked} onChange={e=>{setEntity(value(e));setModifiedAfter('');setModifiedBefore('');setLocation('');setReviewerIdentity(false);setTerminalOrders(false);setPage('1');setPrevious(null);setWhole(false);setAuthorized(false);reset()}}>{Object.entries(modules).map(([k,v])=><s-option key={k} value={k}>{v}</s-option>)}</s-select>
    {windowAllowed&&<s-section heading="Optional cutover window"><s-stack gap="small"><s-paragraph>Use both UTC timestamps to scan only modified records. Leave both empty for a full scan. New records are created; changed existing orders require reconciliation.</s-paragraph><s-text-field label="Modified after (UTC)" value={modifiedAfter} placeholder="2026-11-01T00:00:00Z" disabled={locked} onInput={e=>{setModifiedAfter(value(e));setPrevious(null);reset()}}/><s-text-field label="Modified before (UTC)" value={modifiedBefore} placeholder="2026-11-30T00:00:00Z" disabled={locked} onInput={e=>{setModifiedBefore(value(e));setPrevious(null);reset()}}/></s-stack></s-section>}
    {entity==='product_updates'&&<s-stack gap="small"><s-banner tone="warning">Only explicitly mapped products and exact SKUs are updated. Freeze destination edits and stock changes before cutover. No variants are created or deleted.</s-banner>{Object.entries({title:'Title',descriptionHtml:'Description',vendor:'Brand',productType:'Product type',seo:'SEO',prices:'Prices',cost:'Purchase cost'}).map(([k,label])=><s-checkbox key={k} label={label} checked={updateFields[k]} disabled={locked} onChange={e=>{setUpdateFields({...updateFields,[k]:checked(e)});reset()}}/>)}<s-select label="Optional exact stock location" value={location||'none'} disabled={locked} onChange={e=>{setLocation(value(e)==='none'?'':value(e));reset()}}><s-option value="none">Do not overwrite stock</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select></s-stack>}
    {['orders','orders_audit'].includes(entity)&&<s-stack gap="small"><s-checkbox label="Include supported historical cancellations and recorded refund transactions (experimental)" checked={terminalOrders} disabled={locked} onChange={e=>{setTerminalOrders(checked(e));reset()}}/><s-paragraph>Enable only after a development-store trial. No existing order is cancelled, and no refund payment is executed. Newly created unpaid cancellations are cancelled without restock or notification; the original date remains in attributes. Refund transactions must reconcile, but do not recreate return line items.</s-paragraph></s-stack>}
    {entity==='reviews'&&<s-checkbox label="Include reviewer name and email (only with documented permission)" checked={reviewerIdentity} disabled={locked} onChange={e=>{setReviewerIdentity(checked(e));reset()}}/>}
    {entity==='posts'&&<s-text-field label="Existing Shopify blog handle" value={blog} disabled={locked} onInput={e=>{setBlog(value(e));reset()}}/>}
    <s-number-field label="Source page (100 records per page)" value={page} min={1} max={2000} step={1} disabled={locked} onInput={e=>{setPage(value(e));reset()}}/>
    <s-checkbox label="Demo preview (up to 5 records)" checked={demo} disabled={locked} onChange={e=>{setDemo(checked(e));if(checked(e))setWhole(false);reset()}}/>
    {!demo&&!exportOnly&&<s-checkbox label="Migrate all remaining source pages after confirmation" checked={whole} disabled={locked} onChange={e=>{setWhole(checked(e));reset()}}/>}
    <s-banner tone="info">WooCommerce must permit authenticated REST requests and expose X-WP-Total and X-WP-TotalPages. Credentials and personal data are kept in memory only. {whole?'Keep this app open until the migration finishes; source credentials are cleared when the run ends or the preview is discarded.':'Re-enter credentials for each new page.'}</s-banner>
    <s-checkbox label="I am authorized to access and migrate this store's data, including personal data where applicable" checked={authorized} disabled={locked} onChange={e=>setAuthorized(checked(e))}/>
    <s-button variant="primary" loading={busy==='scan'} disabled={locked||!authorized||!source.trim()||!key.trim()||!secret.trim()} onClick={scan}>Scan source page</s-button>
   </s-stack>
  </s-section>
  {savedSeries&&savedSeries.nextPage<=savedSeries.pages&&!busy&&!plan&&<s-section heading="Resume a previous full migration"><s-paragraph>{modules[savedSeries.entity]} · Next source page {savedSeries.nextPage} of {savedSeries.pages}. Reconnect and inspect any uncertain writes before resuming. Previous results are a device-local summary, not proof of destination completeness.</s-paragraph><s-button disabled={locked} onClick={()=>{reset();setSource(savedSeries.origin);setEntity(savedSeries.entity);setBlog('');setModifiedAfter(savedSeries.options?.modifiedAfter||'');setModifiedBefore(savedSeries.options?.modifiedBefore||'');setLocation(savedSeries.options?.location||'');setTerminalOrders(savedSeries.options?.terminalOrders===true);if(savedSeries.options?.updateFields)setUpdateFields(savedSeries.options.updateFields);setPage(String(savedSeries.nextPage));setPrevious({origin:savedSeries.origin,entity:savedSeries.entity,total:savedSeries.total,pages:savedSeries.pages});setWhole(true);setDemo(false);setKey('');setSecret('');setAuthorized(false)}}>Resume from saved source page</s-button></s-section>}
  {previous&&<s-section heading="Source coverage"><s-paragraph>{previous.total} source records · {previous.pages} pages. Page numbering refers to the source, not completed imports.</s-paragraph>{Number(page)<previous.pages&&<s-button disabled={locked||!!plan} onClick={()=>{setPage(String(Number(page)+1));reset();setAuthorized(false)}}>Next source page</s-button>}</s-section>}
  {plan&&<s-section heading="Review migration batch">
   <s-stack gap="base">
    <s-paragraph>{modules[plan.entity]} · Page {plan.page} of {plan.pages||1} · {valid} eligible selected · {plan.records.filter(r=>r.issue).length} exceptions · {plan.records.filter(r=>r.skip).length} not applicable</s-paragraph>
    {plan.demo&&<s-banner>Demo preview only covers the first five records on this page.</s-banner>}
    {whole&&<s-banner tone="warning">This preview covers the first source page. Confirming will process all eligible records on the remaining {Math.max(0,plan.pages-plan.page)} pages without a separate confirmation, using the same conservative mapping rules. Freeze source writes first. Stop any time after the current record.</s-banner>}
    {plan.entity==='orders'&&<s-banner tone="warning">Disable fulfillment, marketing and third-party order automations before importing. Historical paid transactions are recorded, not charged. Inventory and Shopify receipts are bypassed. Existing customer association can affect the customer's default address. Unsupported terminal orders, fees and unreconciled totals require manual handling. Use the order audit CSV to preserve exceptions.</s-banner>}
    {exportOnly&&<s-banner>Export only. Reviews require a compatible review app and moderation. Refunds, audit and configuration exports do not modify Shopify. CSVs may contain personal data; handle them securely.</s-banner>}
    {plan.entity==='coupons'&&<s-banner>Supported unused coupons are scheduled for 2099; review and activate them manually.</s-banner>}
    {plan.records.map(r=><s-stack key={r.position} gap="small"><s-checkbox label={'Record '+r.position+(r.issue?' — requires review':r.skip?' — not applicable':r.payload?.changeCount!==undefined?' — '+r.payload.changeCount+' field/variant/stock changes':' — eligible')} disabled={locked||!!r.issue||r.skip} checked={!!r.payload&&!r.issue&&!excluded.has(r.position)} onChange={e=>{setExcluded(old=>{const n=new Set(old);if(checked(e))n.delete(r.position);else n.add(r.position);return n});setConfirmed(false)}}/>{r.issue&&<s-text color="subdued">{r.issue}</s-text>}</s-stack>)}
    <s-checkbox label={exportOnly?'I confirm the selected records may be exported securely':whole?'I confirm the selected first page and all eligible records on subsequent source pages':'I confirm this destination and the selected migration writes'} checked={confirmed} disabled={locked} onChange={e=>setConfirmed(checked(e))}/>
    <s-stack direction="inline" gap="base"><s-button variant="primary" loading={busy==='import'} disabled={locked||!confirmed||(!valid&&!(whole&&plan.page<plan.pages))||(!exportOnly&&!!pending)} onClick={run}>{exportOnly?'Prepare CSV':whole?'Start full migration':'Import selected records'}</s-button><s-button disabled={locked} onClick={reset}>Discard preview</s-button>{busy==='import'&&<s-button onClick={()=>{stop.current=true}}>Stop after current record</s-button>}</s-stack>
   </s-stack>
  </s-section>}
  {seriesProgress&&<s-section heading="Full migration progress"><s-paragraph>Source page {seriesProgress.page} of {seriesProgress.pages} · {seriesProgress.pageProcessed}/{seriesProgress.pageTotal} on current page · {seriesProgress.processed} previous records processed.</s-paragraph><s-paragraph>{seriesProgress.created} created · {seriesProgress.skipped} skipped · {seriesProgress.review} require review</s-paragraph><s-button disabled={busy!=='import'} onClick={()=>{stop.current=true}}>Pause after current record</s-button></s-section>}
  {series&&<s-section heading="Full migration results"><s-paragraph>{series.state} · {series.processed} processed · {series.created} created · {series.skipped} skipped · {series.review} require review</s-paragraph>{series.nextPage<=series.pages&&<s-paragraph>Reconnect and resume at source page {series.nextPage} after reconciling the current page.</s-paragraph>}{series.exceptions.length>0&&<s-text-area label="Exceptions (source page and record position)" value={['page,position',...series.exceptions.map(r=>r.page+','+r.position)].join('\n')} readOnly rows={8}/>}{series.omittedExceptions>0&&<s-paragraph>{series.omittedExceptions} additional exceptions not listed. Rescan source pages for details.</s-paragraph>}</s-section>}
  {results.length>0&&<s-section heading="Batch results"><s-paragraph>{counts.created} created · {counts.skipped} skipped · {counts.review} require review · {results.length} processed</s-paragraph>{results.filter(r=>r.status==='review').map(r=><s-text key={r.position}>Record {r.position}: inspect source and destination before retrying.</s-text>)}</s-section>}
  {csv&&<s-section heading="CSV export"><s-paragraph>Copy the CSV into a UTF-8 .csv file, review it and import it using the compatible app. Nothing has been written to Shopify. Clear this export after use.</s-paragraph><s-text-area label="CSV contents" value={csv} readOnly rows={8}/><s-button onClick={()=>setCsv('')}>Clear export</s-button></s-section>}
 </s-page>
}
