import {render} from 'preact';
import {useEffect,useRef,useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {previewDistrictBackfill,executeDistrictBackfill} from './district-backfill.js';

const pageSize=25;
const reviewReasons=new Map([
 ['source_changed','The WooCommerce record changed or is unavailable.'],
 ['owner_changed','The customer link changed in Shopify.'],
 ['profile_changed','The Shopify profile or matching address changed.'],
 ['metadata_conflict','The Shopify customer has conflicting district metadata.'],
 ['write_unverified','The Shopify readback is unverified.'],
]);

export default async()=>render(<CustomerDistrictBackfill/>,document.body);

function PageNavigation({page,count,onPage}){
 const pages=Math.ceil(count/pageSize);
 if(pages<2)return null;
 return <s-stack direction="inline" gap="small" alignItems="center">
  <s-button disabled={page===0} onClick={()=>onPage(page-1)}>Previous page</s-button>
  <s-text>Page {page+1} of {pages}</s-text>
  <s-button disabled={page+1>=pages} onClick={()=>onPage(page+1)}>Next page</s-button>
 </s-stack>;
}

function CustomerDistrictBackfill(){
 const [source,setSource]=useState('');
 const [session,setSession]=useState(null);
 const [connection,setConnection]=useState(null);
 const [plan,setPlan]=useState(null);
 const [selected,setSelected]=useState(new Set());
 const [showSelected,setShowSelected]=useState(false);
 const [confirmed,setConfirmed]=useState(false);
 const [page,setPage]=useState(0);
 const [report,setReport]=useState(null);
 const [busy,setBusy]=useState('');
 const [progress,setProgress]=useState('');
 const [error,setError]=useState('');
 const active=useRef(true);
 const stop=useRef(false);
 const running=useRef(false);

 const eligible=plan?.eligible??[];
 const selectedRows=eligible.filter(row=>selected.has(row.sourceId));
 const rows=showSelected?selectedRows:eligible;
 const reviews=report?.results.filter(row=>row.status==='review')??[];
 const pageRows=(list,index)=>list.slice(index*pageSize,(index+1)*pageSize);
 const selectionPage=Math.max(0,Math.min(page,Math.ceil(rows.length/pageSize)-1));

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true};
 },[]);

 function reset(){
  setPlan(null);
  setSelected(new Set());
  setConfirmed(false);
  setShowSelected(false);
  setPage(0);
  setReport(null);
  setError('');
 }

 async function run(mode,task){
  if(!connection||running.current)return;
  running.current=true;
  stop.current=false;
  setBusy(mode);
  setError('');
  setProgress(mode==='preview'?'Reading WooCommerce and Shopify customers…':'Checking and saving district metadata…');
  try{
   await task();
  }catch{
   if(active.current&&(mode==='apply'||!stop.current))setError(mode==='preview'?'Preview failed. Run the preview again.':
    'The update stopped before verification finished. Run a fresh preview to check the remaining customers.');
  }finally{
   running.current=false;
   if(active.current)setBusy('');
  }
 }

 function preview(){
  return run('preview',async()=>{
   reset();
   const next=await previewDistrictBackfill(connection,{
    stop:()=>stop.current,
    sourceProgress:(done,total)=>{if(active.current&&!stop.current)setProgress(`${done} of ${total} WooCommerce customers read`)},
    progress:(done,total)=>{if(active.current&&!stop.current)setProgress(`${done} of ${total} customers checked`)},
   });
   if(active.current&&!stop.current)setPlan(next);
  });
 }

 function apply(){
  if(!plan||!confirmed||!selectedRows.length)return;
  const sourceIds=selectedRows.map(row=>row.sourceId);
  return run('apply',async()=>{
   setConfirmed(false);
   setPlan(null);
   setPage(0);
   const result=await executeDistrictBackfill(plan,connection,{
    sourceIds,confirmed:true,stop:()=>stop.current,
    progress:(done,total)=>{if(active.current&&!stop.current)setProgress(`${done} of ${total} selected customers processed`)},
   });
   if(active.current)setReport({...result,selectedCount:sourceIds.length});
  });
 }

 function selectAll(include){
  setSelected(new Set(include?eligible.map(row=>row.sourceId):[]));
  setConfirmed(false);
  setPage(0);
 }

 function choose(id,include){
  setSelected(current=>{
   const next=new Set(current);
   if(include)next.add(id);
   else next.delete(id);
   return next;
  });
  setConfirmed(false);
 }

 return <s-admin-action heading="Backfill WooCommerce districts">
  <s-stack gap="base">
   <s-paragraph>Review and save WooCommerce district metadata for linked Shopify customers.</s-paragraph>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {!connection?<WooConnect disabled={!!busy} source={source} setSource={setSource}
    session={session} setSession={setSession} onConnect={setConnection}/>:<>
    <s-text>Source {plan?.origin??connection.url}</s-text>
    {busy&&<s-stack gap="small" direction="inline" alignItems="center">
     <s-spinner accessibilityLabel={busy==='preview'?'Preparing preview':'Saving district metadata'}/>
     <s-text>{progress}</s-text>
     <s-button disabled={stop.current} onClick={()=>{
      stop.current=true;
      setProgress(busy==='preview'?'Stopping preview…':'Stopping after the current batch…');
     }}>Stop</s-button>
    </s-stack>}
    {plan&&<>
     <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
     <s-text type="strong">{plan.counts.eligible} eligible · {plan.counts.held} held for review</s-text>
     {!!eligible.length&&<>
      <s-stack direction="inline" gap="small">
       <s-button disabled={selectedRows.length===eligible.length} onClick={()=>selectAll(true)}>Select all eligible</s-button>
       <s-button disabled={!selectedRows.length} onClick={()=>selectAll(false)}>Clear selection</s-button>
       <s-button disabled={!showSelected&&!selectedRows.length} onClick={()=>{setShowSelected(!showSelected);setPage(0)}}>
        {showSelected?'Show all eligible':'Show selected'}
       </s-button>
      </s-stack>
      <s-text type="strong">{selectedRows.length} selected</s-text>
      {pageRows(rows,selectionPage).map(row=><s-checkbox key={row.sourceId} checked={selected.has(row.sourceId)}
       label={`WooCommerce customer ${row.sourceId} · ${row.roles.map(role=>role==='billing'?'Billing':'Shipping').join(' and ')}`}
       onChange={event=>choose(row.sourceId,event.currentTarget.checked)}/>)}
      <PageNavigation page={selectionPage} count={rows.length} onPage={setPage}/>
      {!!selectedRows.length&&<s-checkbox checked={confirmed}
       label={`I confirm saving district metadata for the ${selectedRows.length} selected customers`}
       onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
     </>}
    </>}
    {report&&<>
     <s-banner tone={reviews.length||report.stopped||report.results.length<report.selectedCount?'warning':'success'}
      heading={report.stopped?'District backfill stopped':'District backfill finished'}>
      {report.results.filter(row=>row.status==='verified').length} saved and verified · {report.results.filter(row=>row.status==='already_verified').length} already verified · {reviews.length} need review.
      {report.results.length<report.selectedCount&&` ${report.selectedCount-report.results.length} selected customers remain unchecked.`}
     </s-banner>
     {pageRows(reviews,page).map(row=><s-text key={row.sourceId}>
      WooCommerce customer {row.sourceId} · {reviewReasons.get(row.reason)??'District metadata needs review.'}
     </s-text>)}
     <PageNavigation page={page} count={reviews.length} onPage={setPage}/>
    </>}
   </>}
  </s-stack>
  {connection&&(plan&&eligible.length?<s-button slot="primary-action" variant="primary"
   disabled={!confirmed||!selectedRows.length} onClick={apply}>Save district metadata</s-button>:
   <s-button slot="primary-action" variant="primary" disabled={!!busy} loading={!!busy} onClick={preview}>
    {busy==='apply'?'Saving district metadata':report||plan?'Preview again':'Preview'}
   </s-button>)}
  <s-button slot="secondary-actions" onClick={()=>{stop.current=true;globalThis.shopify.close()}}>Close</s-button>
 </s-admin-action>;
}
