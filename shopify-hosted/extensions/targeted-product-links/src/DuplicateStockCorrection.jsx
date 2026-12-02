import {useEffect,useRef,useState} from 'preact/hooks';
import {
 applyDuplicateStockCorrection,applyRetainedProductLink,parseDuplicateStockRequest,
 previewDuplicateStockCorrection,previewRetainedProductLink,
} from './duplicate-stock-correction.js';

export function DuplicateStockCorrection({connection,linkMode=false,running,stop,onBusyChange}){
 const [wooProductId,setWooProductId]=useState('');
 const [retainedVariantId,setRetainedVariantId]=useState('');
 const [duplicateVariantId,setDuplicateVariantId]=useState('');
 const [storedPlan,setPlan]=useState(null);
 const [confirmed,setConfirmed]=useState(false);
 const [result,setResult]=useState('');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState('');
 const active=useRef(true);
 const plan=storedPlan?.linkMode===linkMode?storedPlan.plan:null;

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true;};
 },[stop]);
 useEffect(()=>{reset();},[linkMode]);

 function reset(){
  setPlan(null);
  setConfirmed(false);
  setResult('');
  setError('');
 }

 function change(set,value){
  if(running.current)return;
  set(value);
  reset();
 }

 async function run(mode,operation){
  if(running.current)return;
  running.current=true;
  stop.current=false;
  setBusy(mode);
  onBusyChange(true);
  try{
   await operation(()=>stop.current);
  }catch(cause){
   if(active.current&&(mode==='apply'||!stop.current)){
    const fallback=linkMode
     ? mode==='apply'?'The saved link could not be verified. Run a fresh preview.':'The retained link preview could not be verified.'
     : mode==='apply'?'The tracking result could not be verified. Run a fresh preview.':'The correction preview could not be verified.';
    setError(cause?.message||fallback);
   }
  }finally{
   running.current=false;
   if(active.current){
    setBusy('');
    onBusyChange(false);
   }
  }
 }

 function preview(){
  if(running.current)return;
  reset();
  let input;
  try{input=parseDuplicateStockRequest(wooProductId,retainedVariantId,duplicateVariantId);}
  catch(cause){setError(cause.message);return;}
  return run('preview',async shouldStop=>{
   const check=linkMode?previewRetainedProductLink:previewDuplicateStockCorrection;
   const next=await check(connection,input,{stop:shouldStop});
   if(active.current&&!stop.current)setPlan({linkMode,plan:next});
  });
 }

 function apply(){
  if(running.current||!confirmed||plan?.state!=='ready')return;
  return run('apply',async shouldStop=>{
   reset();
   const save=linkMode?applyRetainedProductLink:applyDuplicateStockCorrection;
   const next=await save(plan,connection,{confirmed:true,stop:shouldStop});
   if(active.current)setResult(next.status);
  });
 }

 const ready=plan?.state==='ready';
 const applying=busy==='apply';
 const done=linkMode?'linked':'corrected';
 const alreadyDone=linkMode?'already_linked':'already_corrected';
 const alreadyMessage=linkMode?'The retained product already has this WooCommerce source identity.':
  'Inventory tracking is already enabled on the duplicate variant.';
 const applyLabel=linkMode?'Save retained product link':'Enable duplicate tracking';
 const previewLabel=linkMode?'Preview retained link':'Preview correction';
 return <>
  <s-stack gap="base">
   <s-paragraph>{linkMode?'Verify both Shopify variants before saving the WooCommerce source identity on the retained product.':
    'Check both Shopify SKU owners before enabling inventory tracking on one zero-stock duplicate variant.'}</s-paragraph>
   <s-text-field label="WooCommerce product ID" value={wooProductId} disabled={!!busy}
    onInput={event=>change(setWooProductId,event.currentTarget.value)}/>
   <s-text-field label="Retained Shopify variant ID" value={retainedVariantId} disabled={!!busy}
    onInput={event=>change(setRetainedVariantId,event.currentTarget.value)}/>
   <s-text-field label="Duplicate Shopify variant ID" value={duplicateVariantId} disabled={!!busy}
    onInput={event=>change(setDuplicateVariantId,event.currentTarget.value)}/>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {busy&&<s-stack direction="inline" gap="small" alignItems="center">
    <s-spinner accessibilityLabel={linkMode?(applying?'Saving retained product link':'Checking retained product link'):
     applying?'Enabling duplicate tracking':'Checking duplicate tracking'}/>
    <s-text>{busy==='stopping'?'Stopping…':linkMode
     ? applying?'Checking and saving the retained product link…':'Checking WooCommerce and both Shopify variants…'
     : applying?'Verifying and enabling inventory tracking…':'Checking WooCommerce stock and both Shopify variants…'}</s-text>
    {!applying&&<s-button disabled={busy==='stopping'} onClick={()=>{stop.current=true;setBusy('stopping');}}>Stop</s-button>}
   </s-stack>}
   {plan&&<s-stack gap="small">
    <s-text type="strong">WooCommerce product {plan.wooProductId} · SKU {plan.sku}</s-text>
    <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
    <s-text>Retained variant {plan.retained.id} · {plan.retained.handle}</s-text>
    <s-text>Duplicate variant {plan.duplicate.id} · {plan.duplicate.handle}</s-text>
    {ready?<s-checkbox label={linkMode?'I confirm saving the WooCommerce source identity on this retained Shopify product':
     'I confirm enabling inventory tracking on this duplicate variant'} checked={confirmed}
     onChange={event=>setConfirmed(event.currentTarget.checked)}/>:
     <s-banner tone="success">{alreadyMessage}</s-banner>}
   </s-stack>}
   {(result===done||result===alreadyDone)&&<s-banner tone="success">{result===alreadyDone?alreadyMessage:
    linkMode?'WooCommerce source identity saved on the retained product.':'Inventory tracking enabled on the duplicate variant.'}</s-banner>}
  </s-stack>
  <s-button slot="primary-action" variant="primary" loading={!!busy}
   disabled={!!busy||(ready?!confirmed:!wooProductId.trim()||!retainedVariantId.trim()||!duplicateVariantId.trim())}
   onClick={ready?apply:preview}>{ready||applying?applyLabel:previewLabel}</s-button>
 </>;
}
