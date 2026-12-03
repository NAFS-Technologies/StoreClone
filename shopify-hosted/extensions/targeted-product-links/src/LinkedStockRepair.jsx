import {useEffect,useRef,useState} from 'preact/hooks';
import {destinationLocations} from '../../app-home/src/admin.js';
import {applyLinkedStockRepair,previewLinkedStockRepair} from './linked-stock-repair.js';

export function LinkedStockRepair({connection,running,stop,onBusyChange}){
 const [wooProductId,setWooProductId]=useState('');
 const [shopifyVariantId,setShopifyVariantId]=useState('');
 const [locations,setLocations]=useState(null);
 const [locationId,setLocationId]=useState('');
 const [plan,setPlan]=useState(null);
 const [confirmed,setConfirmed]=useState(false);
 const [result,setResult]=useState(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState('');
 const active=useRef(true);

 useEffect(()=>{
  active.current=true;
  destinationLocations().then(rows=>{
   if(!active.current)return;
   setLocations(rows);
   if(rows.length===1)setLocationId(rows[0].id);
  }).catch(()=>{
   if(active.current){setLocations([]);setError('Shopify inventory locations could not be read. Reopen this task.');}
  });
  return ()=>{active.current=false;stop.current=true;};
 },[stop]);

 function change(set,value){
  if(running.current)return;
  set(value);
  setPlan(null);
  setConfirmed(false);
  setResult(null);
  setError('');
 }

 async function run(mode){
  if(running.current||mode==='apply'&&(!confirmed||plan?.state!=='ready'))return;
  running.current=true;
  stop.current=false;
  setBusy(mode);
  onBusyChange(true);
  setError('');
  setResult(null);
  setPlan(null);
  setConfirmed(false);
  try{
   const options={stop:()=>stop.current};
   if(mode==='apply'){
    const next=await applyLinkedStockRepair(plan,connection,{...options,confirmed:true});
    if(active.current)setResult(next);
   }else{
    const next=await previewLinkedStockRepair(connection,{wooProductId,shopifyVariantId,locationId},options);
    if(active.current&&!stop.current)setPlan(next);
   }
  }catch(cause){
   if(active.current&&(mode==='apply'||!stop.current))setError(cause?.message||'Shopify stock could not be verified. Preview again.');
  }finally{
   running.current=false;
   if(active.current){setBusy('');onBusyChange(false);}
  }
 }

 const ready=plan?.state==='ready';
 const complete=plan?.state==='already_corrected'||['corrected','already_corrected'].includes(result?.status);
 return <>
  <s-stack gap="base">
   <s-paragraph>Reconcile one linked, sold-out WooCommerce variant at its Shopify inventory location.</s-paragraph>
   <s-text-field label="WooCommerce product ID" value={wooProductId} disabled={!!busy} onInput={e=>change(setWooProductId,e.currentTarget.value)}/>
   <s-text-field label="Shopify variant ID" value={shopifyVariantId} disabled={!!busy} onInput={e=>change(setShopifyVariantId,e.currentTarget.value)}/>
   <s-select label="Shopify inventory location" value={locationId} disabled={!!busy||locations===null||!locations.length} onChange={e=>change(setLocationId,e.currentTarget.value)}>
    <s-option value="">Choose a location</s-option>
    {locations?.map(location=><s-option key={location.id} value={location.id}>{location.name}</s-option>)}
   </s-select>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {busy&&<s-stack direction="inline" gap="small" alignItems="center">
    <s-spinner accessibilityLabel={busy==='apply'?'Verifying the linked stock repair':'Checking linked stock'}/>
    {busy==='preview'&&<s-button onClick={()=>{stop.current=true;}}>Stop preview</s-button>}
   </s-stack>}
   {plan?.shop&&<s-text>Destination {plan.shop.myshopifyDomain}</s-text>}
   {plan?.sku&&<s-stack gap="small">
    <s-text type="strong">WooCommerce product {plan.wooProductId} · Variant {plan.wooVariantId} · SKU {plan.sku}</s-text>
    <s-text>Shopify variant {plan.shopifyVariantId.split('/').at(-1)} · {plan.location.name}</s-text>
    <s-text>WooCommerce available quantity {plan.quantity}</s-text>
    <s-text>Shopify available quantity {plan.available??'No level'} · {plan.tracked?'Tracked':'Untracked'}</s-text>
    {ready&&!plan.tracked&&<s-text>Enable inventory tracking.</s-text>}
    {ready&&plan.willActivate&&<s-text>Activate {plan.location.name} for this inventory item.</s-text>}
   </s-stack>}
   {(plan?.state==='held'||result?.status==='held')&&<s-banner tone="warning">{(result??plan).reason||'Review this variant before repairing stock.'}</s-banner>}
   {complete&&<s-banner tone="success">Linked stock matches WooCommerce.</s-banner>}
   {ready&&<s-checkbox label="I confirm the selected variant and inventory location" checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)}/>}
  </s-stack>
  <s-button slot="primary-action" variant="primary" loading={!!busy}
   disabled={!!busy||(ready?!confirmed:!wooProductId.trim()||!shopifyVariantId.trim()||!locationId)}
   onClick={()=>void run(ready?'apply':'preview')}>{ready||busy==='apply'?'Apply linked stock repair':'Preview linked stock'}</s-button>
 </>;
}
