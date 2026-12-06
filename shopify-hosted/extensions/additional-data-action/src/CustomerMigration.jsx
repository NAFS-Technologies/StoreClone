import {useEffect,useRef,useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {closeCustomerMigration,customerReviewLabels,executeCustomerMigration,previewCustomerMigration,readCustomerMigration} from './customer-migration.js';

const phaseLabel=entity=>entity==='customer_merge'?'Match existing customers':'Import customers';

function CustomerProgress({report,current}){
 if(!report)return null;
 const {modules,state}=report;
 return <s-section heading="Customer migration progress">
  <s-stack gap="small">
   {state==='complete'&&<s-text type="strong">Customer migration complete</s-text>}
   {(state==='paused'||state==='interrupted')&&<s-text type="strong">Customer migration paused</s-text>}
   {state==='review'&&<s-text type="strong">Customer migration needs review</s-text>}
   {modules?.map(row=><s-text key={row.entity}>{phaseLabel(row.entity)} · {row.processed} of {row.total} processed · {row.created} saved · {row.skipped} skipped · {row.review} for review</s-text>)}
   {current?.page&&<s-text>{current.phase==='verify'?'Rechecking':'Processing'} source page {current.page} · {current.done} of {current.total} checked</s-text>}
  </s-stack>
 </s-section>;
}

export function CustomerMigration({identity,disabled,wooSession,setWooSession,onBack}){
 const [saved,setSaved]=useState(undefined),[source,setSource]=useState(''),[connected,setConnected]=useState(false);
 const [paired,setPaired]=useState(true),[districts,setDistricts]=useState(true),[preview,setPreview]=useState(null);
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState('');
 const [report,setReport]=useState(null),[current,setCurrent]=useState(null),[status,setStatus]=useState(''),[attempt,retry]=useState(0);
 const [closing,setClosing]=useState(false),[closeConfirmed,setCloseConfirmed]=useState(false);
 const [pausedRead,setPausedRead]=useState(null);
 const active=useRef(true),running=useRef(false),stop=useRef(false),connection=useRef(null);
 const retryDecision=useRef(null);

 useEffect(()=>{
  active.current=true;
  readCustomerMigration().then(value=>{
   if(!active.current)return;
   setSaved(value);setSource(value?.origin??'');
   if(value){setPaired(value.paired);setDistricts(value.preserveCustomerDistricts);}
  },()=>{if(active.current)setError('The saved customer migration could not be read.');});
  return()=>{active.current=false;stop.current=true;connection.current=null;settleRead(false);};
 },[attempt]);

 function connect(value){
  connection.current=value;setSource(value.url);setConnected(true);setError('');
 }

 function cohortProgress({done,total}){
  if(active.current&&!stop.current)setStatus(`Checking WooCommerce customer IDs · ${done} of ${total}`);
 }

 function settleRead(continueRead){
  const resolve=retryDecision.current;
  retryDecision.current=null;
  resolve?.(continueRead);
 }

 function onCohortRetry(checkpoint){
  return new Promise(resolve=>{
   if(!active.current||stop.current){resolve(false);return;}
   retryDecision.current=resolve;
   setPausedRead(checkpoint);
  });
 }

 function retryRead(){
  if(!retryDecision.current||!pausedRead||stop.current)return;
  setStatus(`Retrying customer ID page ${pausedRead.page}`);
  setPausedRead(null);
  settleRead(true);
 }

 function pauseRun(){
  stop.current=true;
  settleRead(false);
  setPausedRead(null);
  setStatus('Pausing customer migration');
 }

 async function work(mode,run){
  if(disabled&&mode!=='close'||running.current)return;
  running.current=true;stop.current=false;setBusy(mode);setError('');
  try{await run();}
  catch(cause){if(active.current&&(!stop.current||cause.message!=='The customer cohort check stopped.'))
   setError(cause.message||'The customer migration could not continue.');}
  finally{running.current=false;settleRead(false);if(active.current){setBusy('');setStatus('');setPausedRead(null);}}
 }

 async function closeSaved(){
  if(!saved||!closeConfirmed)return;
  await work('close',async()=>{
   const result=await closeCustomerMigration(saved.runId,{confirmed:true});
   if(!active.current)return;
   setSaved(null);setReport(result);setCurrent(null);setPreview(null);setConnected(false);connection.current=null;
   setClosing(false);setCloseConfirmed(false);setConfirmed(false);
  });
 }

 async function review(){
  if(!connection.current)return;
  await work('preview',async()=>{
   setPreview(null);setConfirmed(false);setStatus('Checking the source and Shopify destination');
   const next=await previewCustomerMigration(connection.current,{resume:!!saved,paired,preserveCustomerDistricts:districts,
    stop:()=>stop.current,cohortProgress,onCohortRetry});
   if(next.target.domain!==identity.myshopifyDomain)throw Error('The Shopify destination changed. Reopen the customer migration.');
   if(active.current&&!stop.current)setPreview(next);
  });
 }

 async function apply(){
  if(!confirmed||!preview||!connection.current)return;
  await work('run',async()=>{
   const plan=preview;setPreview(null);setConfirmed(false);setStatus('Verifying the saved customer evidence');
   try{
    const result=await executeCustomerMigration(plan,connection.current,{confirmed:true,stop:()=>stop.current,cohortProgress,onCohortRetry,
     progress:value=>{if(active.current){if(!stop.current)setStatus('');setReport(value.report);setCurrent(value.current??null);}}});
    if(active.current)setReport(result);
   }finally{
    if(active.current){
     setConnected(false);setCurrent(null);connection.current=null;
     setSaved(undefined);retry(n=>n+1);
    }
   }
  });
 }

 return <s-admin-action heading="Customer migration">
  <s-stack gap="base">
   <s-text type="strong">{identity.name} · {identity.myshopifyDomain}</s-text>
   {disabled&&<s-banner tone="warning">Finish the active catalog migration before continuing.</s-banner>}
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {saved?.needsClose&&<s-banner tone="warning">Close the saved checkpoint before starting a new customer run.</s-banner>}
   <CustomerProgress report={report??saved?.report} current={current??saved?.current}/>
   {saved===undefined&&!busy&&(error
    ? <s-button onClick={()=>{setError('');retry(n=>n+1);}}>Retry</s-button>
    : <s-spinner accessibilityLabel="Reading customer migration history"/>)}
   {saved&&!busy&&!connected&&(closing?<s-section heading="Close saved customer migration">
    <s-stack gap="small">
     <s-checkbox label="I confirm the saved run can be closed and completed records kept" checked={closeConfirmed} onChange={e=>setCloseConfirmed(e.currentTarget.checked)}/>
     <s-button disabled={!closeConfirmed} onClick={closeSaved}>Close saved run</s-button>
     <s-button onClick={()=>{setClosing(false);setCloseConfirmed(false);}}>Cancel</s-button>
    </s-stack>
   </s-section>:<s-button onClick={()=>setClosing(true)}>Close saved run</s-button>)}
   {saved!==undefined&&!connected&&!closing&&!saved?.needsClose&&<>
    {saved&&<s-text>Reconnect to {saved.origin} to review the saved run before resuming.</s-text>}
    <WooConnect disabled={disabled||!!busy} source={source} setSource={setSource} resume={!!saved}
     session={wooSession} setSession={setWooSession} onConnect={connect}/>
   </>}
   {connected&&<s-text>Source {source}</s-text>}
   {connected&&!saved&&!preview&&busy!=='run'&&<>
    <s-checkbox label="Match existing Shopify customers first" checked={paired} disabled={!!busy||disabled} onChange={e=>setPaired(e.currentTarget.checked)}/>
    <s-checkbox label="Preserve WooCommerce address districts" checked={districts} disabled={!!busy||disabled} onChange={e=>setDistricts(e.currentTarget.checked)}/>
   </>}
   {connected&&!preview&&busy!=='run'&&<s-button variant="primary" disabled={!!busy||disabled} onClick={review}>Review customer migration</s-button>}
   {preview&&<s-section heading="Review customer migration">
    <s-stack gap="small">
     <s-text>New WooCommerce registrations stay outside this run. Changes to an included customer can pause it for review.</s-text>
     <s-text>Source customers sharing an email or phone · {preview.contactOverlapCount}</s-text>
     {preview.counts.map(row=><s-stack key={row.entity} gap="small">
      <s-text type="strong">{phaseLabel(row.entity)} · {row.total} source customers</s-text>
      {!saved&&<>
       <s-text>Page 1 preview · {row.eligible} eligible · {row.skipped} skipped · {row.review} for review</s-text>
       {Object.entries(row.reviewReasons).map(([reason,count])=><s-text key={reason}>{customerReviewLabels[reason]} · {count}</s-text>)}
      </>}
     </s-stack>)}
     {!saved&&preview.reviewOverlap&&preview.counts.some(row=>row.review>0)&&<s-text>Page 1 review overlap · {preview.reviewOverlap.both} in both activities · {preview.reviewOverlap.matchOnly} in matching only · {preview.reviewOverlap.importOnly} in import only</s-text>}
     <s-checkbox label="I confirm this source and Shopify destination" checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)}/>
     <s-button variant="primary" disabled={!confirmed||disabled} onClick={apply}>{saved?'Resume customer migration':'Start customer migration'}</s-button>
     <s-button onClick={()=>{setPreview(null);setConfirmed(false);}}>Back</s-button>
    </s-stack>
   </s-section>}
   {pausedRead&&<s-banner tone="warning" heading="Customer ID check paused">
    <s-stack gap="small">
     <s-text>{pausedRead.done} of {pausedRead.total} customer IDs checked. Retry to continue from page {pausedRead.page}.</s-text>
     <s-button onClick={retryRead}>Retry customer ID check</s-button>
    </s-stack>
   </s-banner>}
   {status&&!pausedRead&&<s-text>{status}</s-text>}
   {busy==='run'&&<s-button disabled={stop.current} onClick={pauseRun}>Pause migration</s-button>}
  </s-stack>
  <s-button slot="secondary-actions" disabled={!!busy} onClick={onBack}>Single-page migration</s-button>
  <s-button slot="secondary-actions" disabled={busy==='run'||busy==='close'} onClick={()=>{stop.current=true;settleRead(false);globalThis.shopify.close();}}>Close</s-button>
 </s-admin-action>;
}
