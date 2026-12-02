import {useEffect,useRef,useState} from 'preact/hooks';
import {applyDuplicateStockCorrection,parseDuplicateStockRequest,previewDuplicateStockCorrection} from './duplicate-stock-correction.js';

export function DuplicateStockCorrection({connection,running,stop,onBusyChange}){
 const [wooProductId,setWooProductId]=useState('');
 const [retainedVariantId,setRetainedVariantId]=useState('');
 const [duplicateVariantId,setDuplicateVariantId]=useState('');
 const [plan,setPlan]=useState(null);
 const [confirmed,setConfirmed]=useState(false);
 const [result,setResult]=useState('');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState('');
 const active=useRef(true);

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true;};
 },[stop]);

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
    setError(cause?.message||(mode==='apply'?'The tracking result could not be verified. Run a fresh preview.':
     'The correction preview could not be verified.'));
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
   const next=await previewDuplicateStockCorrection(connection,input,{stop:shouldStop});
   if(active.current&&!stop.current)setPlan(next);
  });
 }

 function apply(){
  if(running.current||!confirmed||plan?.state!=='ready')return;
  return run('apply',async shouldStop=>{
   reset();
   const next=await applyDuplicateStockCorrection(plan,connection,{confirmed:true,stop:shouldStop});
   if(active.current)setResult(next.status);
  });
 }

 const ready=plan?.state==='ready';
 const applying=busy==='apply';
 return <>
  <s-stack gap="base">
   <s-paragraph>Check both Shopify SKU owners before enabling inventory tracking on one zero-stock duplicate variant.</s-paragraph>
   <s-text-field label="WooCommerce product ID" value={wooProductId} disabled={!!busy}
    onInput={event=>change(setWooProductId,event.currentTarget.value)}/>
   <s-text-field label="Retained Shopify variant ID" value={retainedVariantId} disabled={!!busy}
    onInput={event=>change(setRetainedVariantId,event.currentTarget.value)}/>
   <s-text-field label="Duplicate Shopify variant ID" value={duplicateVariantId} disabled={!!busy}
    onInput={event=>change(setDuplicateVariantId,event.currentTarget.value)}/>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {busy&&<s-stack direction="inline" gap="small" alignItems="center">
    <s-spinner accessibilityLabel={applying?'Enabling duplicate tracking':'Checking duplicate tracking'}/>
    <s-text>{applying?'Verifying and enabling inventory tracking…':busy==='stopping'?'Stopping…':'Checking WooCommerce stock and both Shopify variants…'}</s-text>
    {!applying&&<s-button disabled={busy==='stopping'} onClick={()=>{stop.current=true;setBusy('stopping');}}>Stop</s-button>}
   </s-stack>}
   {plan&&<s-stack gap="small">
    <s-text type="strong">WooCommerce product {plan.wooProductId} · SKU {plan.sku}</s-text>
    <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
    <s-text>Retained variant {plan.retained.id} · {plan.retained.handle}</s-text>
    <s-text>Duplicate variant {plan.duplicate.id} · {plan.duplicate.handle}</s-text>
    {ready?<s-checkbox label="I confirm enabling inventory tracking on this duplicate variant" checked={confirmed}
     onChange={event=>setConfirmed(event.currentTarget.checked)}/>:
     <s-banner tone="success">Inventory tracking is already enabled on the duplicate variant.</s-banner>}
   </s-stack>}
   {result&&<s-banner tone="success">{result==='corrected'?'Inventory tracking enabled on the duplicate variant.':
    'Inventory tracking is already enabled on the duplicate variant.'}</s-banner>}
  </s-stack>
  <s-button slot="primary-action" variant="primary" loading={!!busy}
   disabled={!!busy||(ready?!confirmed:!wooProductId.trim()||!retainedVariantId.trim()||!duplicateVariantId.trim())}
   onClick={ready?apply:preview}>{ready||applying?'Enable duplicate tracking':'Preview correction'}</s-button>
 </>;
}
