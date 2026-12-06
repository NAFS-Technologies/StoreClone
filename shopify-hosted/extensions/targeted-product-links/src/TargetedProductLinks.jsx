import {render} from 'preact';
import {useEffect,useRef,useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {csvDownloadUrl} from '../../app-home/src/workspace.js';
import {DuplicateStockCorrection} from './DuplicateStockCorrection.jsx';
import {LinkedStockRepair} from './LinkedStockRepair.jsx';
import {ProductMetadataRepair} from './ProductMetadataRepair.jsx';
import {applyDuplicateStockBatch,parseDuplicateStockBatch,previewDuplicateStockBatch,previewRetainedProductBatch} from './duplicate-stock-batch.js';
import {applyRetainedProductGroup} from './duplicate-stock-correction.js';
import {applyProductLinks,parseProductLinkIds,parseProductLinkPage,previewProductLinks,productLinkReviewText} from './targeted-product-links.js';

const metadataTasks=new Map([
 ['short-descriptions',{fieldKey:'short_description',label:'short descriptions',resultHeading:'Short description results'}],
 ['product-attributes',{fieldKey:'attributes',label:'product attributes',resultHeading:'Product attribute results'}],
 ['google-product-attributes',{fieldKey:'google_product_attributes',label:'Google product attributes',resultHeading:'Google product attribute results'}],
 ['google-variant-attributes',{fieldKey:'google_variant_attributes',label:'Google variant attributes',resultHeading:'Google variant attribute results'}],
 ['variant-weights',{fieldKey:'shipping_weight',label:'variant weights',resultHeading:'Variant weight results'}],
]);

export default async()=>render(<TargetedProductLinks/>,document.body);

function TargetedProductLinks(){
 const [source,setSource]=useState('');
 const [session,setSession]=useState(null);
 const [connection,setConnection]=useState(null);
 const [task,setTask]=useState('link');
 const [correctionBusy,setCorrectionBusy]=useState(false);
 const [scope,setScope]=useState('ids');
 const [input,setInput]=useState('');
 const [page,setPage]=useState('1');
 const [sample,setSample]=useState(false);
 const [checkRenamedHandles,setCheckRenamedHandles]=useState(false);
 const [batchInput,setBatchInput]=useState('');
 const [batchReport,setBatchReport]=useState(null);
 const [batchResult,setBatchResult]=useState(null);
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
 const stockBatch=task==='stock-batch';
 const selectedStockPairs=stockBatch&&batchReport&&selected.size>0;
 const retainedBatch=task==='retain-batch';
 const selectedRetained=retainedBatch&&batchReport?.products.find(product=>
  product.state==='ready'&&selected.has(product.wooProductId));
 const batch=stockBatch||retainedBatch;

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true};
 },[]);

 function reset(){
  setPlan(null);
  setSelected(new Set());
  setConfirmed(false);
  setReport(null);
  setBatchReport(null);
  setBatchResult(null);
  setInputError('');
  setError('');
 }

 async function run(mode,task){
  if(!connection||running.current)return;
  running.current=true;
  stop.current=false;
  setBusy(mode);
  setError('');
  const correctingStock=stockBatch&&mode==='apply';
  setProgress(mode==='preview'?(batch?'Checking WooCommerce and Shopify variant pairs…':'Checking WooCommerce and Shopify products…'):
   correctingStock?'Rechecking and enabling duplicate inventory tracking…':'Checking and saving source identities…');
  try{
   await task({
    stop:()=>stop.current,
    progress:(done,total)=>{if(active.current&&!stop.current)setProgress(retainedBatch?`${done} of ${total} variant checks complete`:
     correctingStock?`${done} of ${total} selected variant pairs processed`:`${done} of ${total} ${stockBatch?'variant pairs':'products'} checked`)},
   });
  }catch{
   if(active.current&&(mode==='apply'||!stop.current))setError(mode==='preview'?'Preview failed. Try again.':correctingStock?
    'Tracking changes could not be verified. Preview the selected pairs again.':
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

 function previewBatch(){
  if(running.current)return;
  reset();
  let requests;
  try{requests=parseDuplicateStockBatch(batchInput);}
  catch(cause){setInputError(cause.message);return;}
  return run('preview',async options=>{
   const verify=retainedBatch?previewRetainedProductBatch:previewDuplicateStockBatch;
   const result=await verify(connection,requests,options);
   if(active.current&&!stop.current)setBatchReport(result);
  });
 }

 function applyStockBatch(){
  if(!selectedStockPairs||!confirmed)return;
  const approved=batchReport,duplicateVariantIds=[...selected];
  return run('apply',async options=>{
   reset();
   const next=await applyDuplicateStockBatch(approved,connection,{...options,duplicateVariantIds,confirmed:true});
   if(active.current)setBatchResult(next);
  });
 }

 function saveRetainedGroup(){
  if(!selectedRetained||!confirmed)return;
  return run('apply',async options=>{
   reset();
   const result=await applyRetainedProductGroup(selectedRetained,connection,{...options,confirmed:true});
   if(active.current)setBatchResult({...result,product:selectedRetained});
  });
 }

 function choose(id,include){
  setSelected(current=>{
   const next=new Set(retainedBatch?[]:current);
   if(include)next.add(id);
   else next.delete(id);
   return next;
  });
  setConfirmed(false);
 }

 const retainedLink=task==='retain';
 const linkedRepair=task==='linked-stock';
 const metadataTask=metadataTasks.get(task);
 return <s-admin-action heading={task==='link'?'Link WooCommerce products by ID':linkedRepair?'Repair linked stock':metadataTask?'Fill missing '+metadataTask.label:stockBatch?'Correct duplicate stock in bulk':retainedBatch?'Verify retained products':retainedLink?
  'Link retained product after correction':'Correct duplicate stock tracking'}>
  <s-stack gap="base">
   {task==='link'&&<s-paragraph>Preview matches, then save the WooCommerce source identity on selected Shopify products.</s-paragraph>}
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {!connection?<WooConnect disabled={!!busy} source={source} setSource={setSource}
    session={session} setSession={setSession} onConnect={setConnection}/>:<>
    <s-text>Source {plan?.origin??connection.url}</s-text>
    <s-select label="Task" value={task} disabled={!!busy||correctionBusy} onChange={event=>{
     if(running.current||correctionBusy)return;
     setTask(event.currentTarget.value);reset();
    }}>
     <s-option value="link">Link products</s-option>
     <s-option value="linked-stock">Repair linked stock</s-option>
     {[...metadataTasks].map(([value,{label}])=><s-option key={value} value={value}>Fill missing {label}</s-option>)}
     <s-option value="correct">Correct duplicate stock tracking</s-option>
     <s-option value="stock-batch">Correct duplicate stock in bulk</s-option>
     <s-option value="retain-batch">Verify retained products</s-option>
     <s-option value="retain">Link retained product after correction</s-option>
    </s-select>
    {retainedBatch&&<s-paragraph>Check the retained product and its variants. After all duplicate stock corrections are verified, you can save one source link.</s-paragraph>}
    {batch&&<s-text-area label="Duplicate stock variant pairs" value={batchInput} rows={5} disabled={!!busy} error={inputError}
     details="Enter up to 25 lines with the WooCommerce product ID, retained Shopify variant ID and duplicate Shopify variant ID, in that order. Separate the three IDs with commas."
     onInput={event=>{setBatchInput(event.currentTarget.value);reset();}}/>}
    {task==='link'&&<>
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
    </>}
    {busy&&<s-stack direction="inline" gap="small" alignItems="center">
     <s-spinner accessibilityLabel={busy==='apply'?(stockBatch?'Enabling duplicate stock tracking':'Saving product links'):batch?'Checking variant pairs':'Preparing product preview'}/>
     <s-text>{progress}</s-text>
     <s-button disabled={stop.current} onClick={()=>{stop.current=true;setProgress('Stopping…')}}>{stockBatch&&busy==='apply'?'Stop after current pair':'Stop'}</s-button>
    </s-stack>}
    {stockBatch&&batchReport&&<>
     {batchReport.shop&&<s-text>Destination {batchReport.shop.myshopifyDomain}</s-text>}
     <s-text type="strong">{batchReport.counts.ready} ready · {batchReport.counts.alreadyCorrected} already corrected · {batchReport.counts.held} held</s-text>
     {batchReport.rows.map(row=>{
      const label=`WooCommerce product ${row.wooProductId} · Duplicate Shopify variant ${row.duplicateVariantId.split('/').at(-1)}`;
      return row.status==='ready'?<s-checkbox key={row.duplicateVariantId} label={`${label} · Ready`} details={`SKU ${row.sku}`}
       checked={selected.has(row.duplicateVariantId)} disabled={!!busy} onChange={event=>choose(row.duplicateVariantId,event.currentTarget.checked)}/>:
       <s-stack key={row.duplicateVariantId} gap="small">
        <s-text>{label} · {row.status==='already_corrected'?'Already corrected':'Held'}</s-text>
        {row.sku&&<s-text>{row.sku}</s-text>}
        {row.reason&&<s-text>{row.reason}</s-text>}
       </s-stack>;
     })}
     {selectedStockPairs&&<s-checkbox checked={confirmed}
      label={`I confirm enabling tracking on ${selected.size} selected zero-stock duplicate${selected.size===1?'':'s'}`}
      disabled={!!busy} onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
     <s-button href={csvDownloadUrl(exportCsv(batchReport.rows.map(row=>({
      woo_product_id:row.wooProductId,retained_variant_id:row.retainedVariantId,duplicate_variant_id:row.duplicateVariantId,
      sku:row.sku,status:row.status,reason:row.reason,
     }))))} download="storeclone-duplicate-stock-preview.csv">Download stock preview CSV</s-button>
    </>}
    {stockBatch&&batchResult&&<>
     <s-text>Destination {batchResult.shop.myshopifyDomain}</s-text>
     <s-banner heading="Duplicate stock tracking results" tone={batchResult.counts.held||batchResult.counts.notAttempted?'warning':'success'}>
      {batchResult.counts.corrected} corrected · {batchResult.counts.alreadyCorrected} already corrected · {batchResult.counts.held} held · {batchResult.counts.notAttempted} left unchecked
     </s-banner>
     {batchResult.results.map(row=><s-text key={row.duplicateVariantId}>{row.sku} · Duplicate Shopify variant {row.duplicateVariantId.split('/').at(-1)} · {
      row.status==='corrected'?'Tracking enabled':row.status==='already_corrected'?'Already corrected':row.status==='held'?'Held':'Left unchecked'}{row.reason?` · ${row.reason}`:''}</s-text>)}
    </>}
    {retainedBatch&&batchReport&&<>
     {batchReport.shop&&<s-text>Destination {batchReport.shop.myshopifyDomain}</s-text>}
     <s-text type="strong">{batchReport.products.filter(product=>product.fullProductVerified).length} verified · {batchReport.products.filter(product=>!product.fullProductVerified).length} need review</s-text>
     {batchReport.products.map(product=>{
      const pending=product.rows.filter(row=>row.status==='correction_required').length;
      return <s-stack key={product.wooProductId} gap="small">
      <s-text type="strong">WooCommerce product {product.wooProductId}{product.retained?` · Shopify product ${product.retained.id.split('/').at(-1)}`:''}</s-text>
      {product.fullProductVerified&&<s-text>{pending} {pending===1?'tracking correction':'tracking corrections'} pending{product.linked?' · Source link already saved':''}</s-text>}
      {product.state==='ready'&&<s-checkbox label={`Select retained product for WooCommerce product ${product.wooProductId}`}
       checked={selected.has(product.wooProductId)} disabled={!!busy}
       onChange={event=>choose(product.wooProductId,event.currentTarget.checked)}/>}
      {product.reason&&<s-text>{product.reason}</s-text>}
      {product.rows.map(row=><s-text key={row.duplicateVariantId}>
       {row.sku?`${row.sku} · `:''}Duplicate Shopify variant {row.duplicateVariantId.split('/').at(-1)} · {row.status==='already_corrected'?'Tracking enabled':row.status==='correction_required'?'Tracking correction pending':'Held'}{row.reason?` · ${row.reason}`:''}
      </s-text>)}
     </s-stack>})}
     {selectedRetained&&<s-checkbox label="I confirm saving the selected WooCommerce source link" checked={confirmed}
      disabled={!!busy} onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
     <s-button href={csvDownloadUrl(exportCsv(batchReport.products.flatMap(product=>product.rows.map(row=>({
      woo_product_id:product.wooProductId,retained_product_id:product.retained?.id??'',
      retained_variant_id:row.retainedVariantId,duplicate_variant_id:row.duplicateVariantId,sku:row.sku??'',
      product_status:product.state,full_product_verified:product.fullProductVerified,tracking_status:row.status,
      reason:row.reason??product.reason??'',
     })))))} download="storeclone-retained-product-preview.csv">Download retained product preview CSV</s-button>
    </>}
    {retainedBatch&&batchResult&&<s-banner tone="success"
     heading={batchResult.status==='linked'?'Retained product linked':'Source link already saved'}>
     WooCommerce product {batchResult.product.wooProductId} · Shopify product {batchResult.product.retained.id.split('/').at(-1)}
    </s-banner>}
    {task==='link'&&<>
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
        {row.status==='review'&&<s-text>{productLinkReviewText(row.reason)}</s-text>}
        {row.skuOwners&&<>
         <s-text>WooCommerce SKU {row.skuOwners.sku} · {row.skuOwners.matchCount} Shopify search matches</s-text>
         {row.skuOwners.expectedVariant&&<s-text>Expected Shopify variant {row.skuOwners.expectedVariant}</s-text>}
         {row.skuOwners.owners.map((owner,index)=><s-text key={`${owner.variant}-${index}`}>
          Shopify product {owner.product} · variant {owner.variant} · {owner.handle} · {owner.status}
          {owner.sku!==row.skuOwners.sku&&` · SKU ${owner.sku}`}
         </s-text>)}
         {row.skuOwners.matchCount>row.skuOwners.owners.length&&<s-text>Showing {row.skuOwners.owners.length} matching variants.</s-text>}
        </>}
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
      WooCommerce product {row.sourceId} · {productLinkReviewText(row.reason)}
     </s-text>)}
    </>}
    </>}
   </>}
  </s-stack>
  {connection&&(task==='correct'||retainedLink)&&<DuplicateStockCorrection connection={connection}
   linkMode={retainedLink} running={running} stop={stop} onBusyChange={setCorrectionBusy}/>}
  {connection&&linkedRepair&&<LinkedStockRepair connection={connection} running={running} stop={stop} onBusyChange={setCorrectionBusy}/>}
  {connection&&metadataTask&&<ProductMetadataRepair key={metadataTask.fieldKey} field={metadataTask} connection={connection}
   running={running} stop={stop} onBusyChange={setCorrectionBusy}/>}
  {connection&&batch&&(selectedStockPairs?<s-button slot="primary-action" variant="primary" disabled={!!busy||!confirmed}
   onClick={applyStockBatch}>Enable tracking on selected duplicates</s-button>:
   selectedRetained?<s-button slot="primary-action" variant="primary" disabled={!!busy||!confirmed}
    onClick={saveRetainedGroup}>Save retained product link</s-button>:
   <s-button slot="primary-action" variant="primary" loading={!!busy}
    disabled={!!busy||!batchInput.trim()} onClick={previewBatch}>{retainedBatch?'Verify retained products':'Preview stock pairs'}</s-button>)}
  {connection&&task==='link'&&(plan&&ready.length?<s-button slot="primary-action" variant="primary" onClick={apply}
   disabled={!confirmed||!selected.size}>Save product links</s-button>:
   <s-button slot="primary-action" variant="primary" disabled={!!busy} loading={!!busy} onClick={preview}>
    {busy==='apply'?'Saving product links':'Preview product links'}
   </s-button>)}
  <s-button slot="secondary-actions" disabled={batch&&busy==='apply'||metadataTask&&correctionBusy} onClick={()=>{stop.current=true;globalThis.shopify.close()}}>Close</s-button>
 </s-admin-action>;
}
