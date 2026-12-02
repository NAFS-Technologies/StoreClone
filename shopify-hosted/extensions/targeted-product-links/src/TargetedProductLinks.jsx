import {render} from 'preact';
import {useEffect,useRef,useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {applyProductLinks,parseProductLinkIds,parseProductLinkPage,previewProductLinks} from './targeted-product-links.js';

const reviewReasons=new Map([
 ['source_unavailable','This ID was unavailable in WooCommerce.'],
 ['source_unsupported','This WooCommerce product has unsupported or incomplete details.'],
 ['source_identity_conflict','This Shopify product has a conflicting source identity.'],
 ['shopify_product_missing','StoreClone could not find a Shopify product for this WooCommerce product.'],
 ['shopify_variant_limit','This Shopify product has more than 250 variants.'],
 ['variant_structure_mismatch','The complete WooCommerce and Shopify variant sets could not be matched.'],
 ['source_sku_duplicate','More than one variant on this WooCommerce product uses the same SKU.'],
 ['variant_options_mismatch','The WooCommerce and Shopify variant options differ.'],
 ['variant_sku_unverified','Each WooCommerce variant needs one exact SKU match on this Shopify product.'],
 ['source_variant_unsupported','A WooCommerce variant is disabled or downloadable.'],
 ['source_option_unverified','A WooCommerce variant has a missing or wildcard option.'],
 ['target_conflict','More than one selected WooCommerce product matches the same Shopify product.'],
 ['match_unverified','The Shopify product match could not be verified.'],
 ['link_unverified','The saved source identity could not be verified.'],
]);

export default async()=>render(<TargetedProductLinks/>,document.body);

function TargetedProductLinks(){
 const [source,setSource]=useState('');
 const [session,setSession]=useState(null);
 const [connection,setConnection]=useState(null);
 const [scope,setScope]=useState('ids');
 const [input,setInput]=useState('');
 const [page,setPage]=useState('1');
 const [sample,setSample]=useState(false);
 const [checkRenamedHandles,setCheckRenamedHandles]=useState(false);
 const [inputError,setInputError]=useState('');
 const [plan,setPlan]=useState(null);
 const [selected,setSelected]=useState(new Set());
 const [confirmed,setConfirmed]=useState(false);
 const [report,setReport]=useState(null);
 const [busy,setBusy]=useState('');
 const [progress,setProgress]=useState('');
 const [error,setError]=useState('');
 const active=useRef(true);
 const stop=useRef(false);
 const running=useRef(false);

 const ready=plan?.rows.filter(row=>row.status==='ready')??[];
 const linked=plan?.rows.filter(row=>row.status==='linked').length??0;
 const review=plan?.rows.filter(row=>row.status==='review').length??0;
 const reportReviews=report?.results.filter(row=>row.status==='review')??[];

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true};
 },[]);

 function reset(){
  setPlan(null);
  setSelected(new Set());
  setConfirmed(false);
  setReport(null);
  setInputError('');
  setError('');
 }

 async function run(mode,task){
  if(!connection||running.current)return;
  running.current=true;
  stop.current=false;
  setBusy(mode);
  setError('');
  setProgress(mode==='preview'?'Checking WooCommerce and Shopify products…':'Checking and saving source identities…');
  try{
   await task({
    stop:()=>stop.current,
    progress:(done,total)=>{if(active.current&&!stop.current)setProgress(`${done} of ${total} products checked`)},
   });
  }catch{
   if(active.current&&(mode==='apply'||!stop.current))setError(mode==='preview'?'Preview failed. Try again.':
    'Saving stopped before verification finished. Run a fresh preview to check the selected products.');
  }finally{
   running.current=false;
   if(active.current)setBusy('');
  }
 }

 function preview(){
  if(running.current)return;
  reset();
  let selection;
  try{selection=scope==='ids'?{productIds:parseProductLinkIds(input),checkRenamedHandles}:{page:parseProductLinkPage(page),sample}}
  catch(cause){setInputError(cause.message);return;}
  return run('preview',async options=>{
   const next=await previewProductLinks(connection,{...options,...selection});
   if(active.current&&!stop.current)setPlan(next);
  });
 }

 function apply(){
  if(!plan||!confirmed||!selected.size)return;
  const sourceIds=ready.filter(row=>selected.has(row.sourceId)).map(row=>row.sourceId);
  if(!sourceIds.length)return;
  return run('apply',async options=>{
   reset();
   const next=await applyProductLinks(plan,connection,{...options,sourceIds,confirmed:true});
   if(active.current)setReport({...next,selectedCount:sourceIds.length});
  });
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

 return <s-admin-action heading="Link WooCommerce products by ID">
  <s-stack gap="base">
   <s-paragraph>Preview matches, then save the WooCommerce source identity on selected Shopify products.</s-paragraph>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {!connection?<WooConnect disabled={!!busy} source={source} setSource={setSource}
    session={session} setSession={setSession} onConnect={setConnection}/>:<>
    <s-text>Source {plan?.origin??connection.url}</s-text>
    <s-select label="Products to preview" value={scope} disabled={!!busy} onChange={event=>{setScope(event.currentTarget.value);reset()}}>
     <s-option value="ids">Exact product IDs</s-option>
     <s-option value="page">Source page</s-option>
    </s-select>
    {scope==='ids'?<><s-text-area label="WooCommerce product IDs" rows={3} value={input} error={inputError} disabled={!!busy}
     details="Enter 1 to 25 product IDs separated by commas, spaces, or line breaks."
     onInput={event=>{setInput(event.currentTarget.value);reset()}}/>
     <s-checkbox label="Check products with a different Shopify handle" checked={checkRenamedHandles} disabled={!!busy}
      onChange={event=>{setCheckRenamedHandles(event.currentTarget.checked);reset()}}/>
    </>:<>
     <s-number-field label="WooCommerce source page" min={1} max={10000} value={page} error={inputError} disabled={!!busy}
      details="Each page contains up to 100 products." onInput={event=>{setPage(event.currentTarget.value);reset()}}/>
     <s-checkbox label="Sample five products" checked={sample} disabled={!!busy} onChange={event=>{setSample(event.currentTarget.checked);reset()}}/>
    </>}
    {busy&&<s-stack direction="inline" gap="small" alignItems="center">
     <s-spinner accessibilityLabel={busy==='preview'?'Preparing product preview':'Saving product links'}/>
     <s-text>{progress}</s-text>
     <s-button disabled={stop.current} onClick={()=>{stop.current=true;setProgress('Stopping…')}}>Stop</s-button>
    </s-stack>}
    {plan&&<>
     <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
     {plan.sourcePage&&<s-text>Source page {plan.sourcePage} of {Math.max(1,plan.pages)}</s-text>}
     <s-text type="strong">{ready.length} ready · {linked} already linked · {review} need review</s-text>
     {ready.length>1&&<s-checkbox label="Select all ready products" checked={selected.size===ready.length}
      indeterminate={selected.size>0&&selected.size<ready.length} onChange={event=>{
       setSelected(new Set(event.currentTarget.checked?ready.map(row=>row.sourceId):[]));
       setConfirmed(false);
      }}/>}
     {plan.rows.map(row=>{
      const label=`WooCommerce product ${row.sourceId}`;
      const details=row.sourceHandle?`${row.label} · WooCommerce handle ${row.sourceHandle} · Shopify handle ${row.targetHandle}. Title, variants and SKU ownership verified.`:row.label;
      return row.status==='ready'?<s-checkbox key={row.sourceId} label={`${label} · Ready`} details={details}
       checked={selected.has(row.sourceId)} onChange={event=>choose(row.sourceId,event.currentTarget.checked)}/>:
       <s-stack key={row.sourceId} gap="small">
        <s-text type="strong">{label} · {row.status==='linked'?'Already linked':'Review'}</s-text>
        {row.label&&<s-text>{row.label}</s-text>}
        {row.status==='review'&&<s-text>{reviewReasons.get(row.reason)??'The match needs review.'}</s-text>}
       </s-stack>;
     })}
     {!!selected.size&&<s-checkbox checked={confirmed}
      label={`I confirm saving ${selected.size} product link${selected.size===1?'':'s'}`}
      onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
    </>}
    {report&&<>
     <s-banner tone={report.stopped||reportReviews.length||report.results.length<report.selectedCount?'warning':'success'}
      heading={report.stopped?'Product linking stopped':'Product linking finished'}>
      {report.results.filter(row=>row.status==='linked').length} linked · {report.results.filter(row=>row.status==='already_linked').length} already linked · {reportReviews.length} need review.
      {report.results.length<report.selectedCount&&` ${report.selectedCount-report.results.length} selected products remain unchecked.`}
     </s-banner>
     {reportReviews.map(row=><s-text key={row.sourceId}>
      WooCommerce product {row.sourceId} · {reviewReasons.get(row.reason)??'The link needs review.'}
     </s-text>)}
    </>}
   </>}
  </s-stack>
  {connection&&(plan&&ready.length?<s-button slot="primary-action" variant="primary" onClick={apply}
   disabled={!confirmed||!selected.size}>Save product links</s-button>:
   <s-button slot="primary-action" variant="primary" disabled={!!busy} loading={!!busy} onClick={preview}>
    {busy==='apply'?'Saving product links':'Preview product links'}
   </s-button>)}
  <s-button slot="secondary-actions" onClick={()=>{stop.current=true;globalThis.shopify.close()}}>Close</s-button>
 </s-admin-action>;
}
