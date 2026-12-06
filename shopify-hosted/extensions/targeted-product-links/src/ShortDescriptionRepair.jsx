import {useEffect,useRef,useState} from 'preact/hooks';
import {parseProductLinkIds} from './targeted-product-links.js';
import {applyShortDescriptions,previewShortDescriptions} from './short-description-repair.js';

const labels={present:'Already present',empty:'Source is empty',held:'Needs review',saved:'Saved'};
const productLabel=row=>`WooCommerce product ${row.sourceId}${row.shopifyProductId?` · Shopify product ${row.shopifyProductId.split('/').at(-1)}`:''}`;

export function ShortDescriptionRepair({connection,running,stop,onBusyChange}){
 const [input,setInput]=useState(''),[inputError,setInputError]=useState('');
 const [plan,setPlan]=useState(null),[result,setResult]=useState(null);
 const [selected,setSelected]=useState(new Set()),[confirmed,setConfirmed]=useState(false);
 const [error,setError]=useState(''),[busy,setBusy]=useState('');
 const active=useRef(true);

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true;};
 },[stop]);

 function invalidate(){
  setPlan(null);
  setResult(null);
  setSelected(new Set());
  setConfirmed(false);
  setError('');
 }

 function choose(id,checked){
  if(running.current)return;
  setSelected(current=>{
   const next=new Set(current);
   if(checked)next.add(id);
   else next.delete(id);
   return next;
  });
  setConfirmed(false);
 }

 async function run(mode){
  if(running.current)return;
  let sourceIds;
  if(mode==='apply'){
   if(!plan||!confirmed)return;
   sourceIds=plan.rows.filter(row=>row.status==='ready'&&selected.has(row.sourceId)).map(row=>row.sourceId);
   if(!sourceIds.length)return;
  }else{
   try{sourceIds=parseProductLinkIds(input);}
   catch(cause){setInputError(cause.message);return;}
  }
  running.current=true;
  stop.current=false;
  onBusyChange(true);
  setBusy(mode);
  setInputError('');
  invalidate();
  try{
   const options={sourceIds,stop:()=>stop.current};
   if(mode==='apply'){
    const next=await applyShortDescriptions(plan,connection,{...options,confirmed:true});
    if(active.current)setResult(next);
   }else{
    const next=await previewShortDescriptions(connection,options);
    if(active.current&&!stop.current)setPlan(next);
   }
  }catch(cause){
   if(active.current&&(mode==='apply'||!stop.current))setError(mode==='apply'
    ?'Saving stopped before verification finished. Run a fresh preview to check the selected products.'
    :cause?.message||'Short descriptions could not be previewed. Try again.');
  }finally{
   running.current=false;
   if(active.current){setBusy('');onBusyChange(false);}
  }
 }

 const ready=plan?.rows.filter(row=>row.status==='ready').length??0;
 const saving=ready>0||busy==='apply';
 const count=(rows,status)=>rows.filter(row=>row.status===status).length;
 return <>
  <s-stack gap="base">
   <s-text-area label="WooCommerce product IDs" rows={3} value={input} error={inputError} disabled={!!busy}
    details="Enter 1 to 25 product IDs separated by commas, spaces, or line breaks."
    onInput={event=>{if(!running.current){setInput(event.currentTarget.value);setInputError('');invalidate();}}}/>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {busy&&<s-stack direction="inline" gap="small" alignItems="center">
    <s-spinner accessibilityLabel={busy==='apply'?'Saving and verifying short descriptions':'Checking short descriptions'}/>
    {busy==='preview'&&<s-button onClick={()=>{stop.current=true;}}>Stop preview</s-button>}
   </s-stack>}
   {plan&&<s-section heading="Review short descriptions">
    <s-stack gap="small">
     <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
     <s-text type="strong">{ready} ready · {count(plan.rows,'present')} already present · {count(plan.rows,'empty')} source empty · {count(plan.rows,'held')} need review</s-text>
     {ready>1&&<s-checkbox label="Select all ready products" checked={selected.size===ready} disabled={!!busy}
      onChange={event=>{
       if(running.current)return;
       setSelected(new Set(event.currentTarget.checked?plan.rows.filter(row=>row.status==='ready').map(row=>row.sourceId):[]));
       setConfirmed(false);
      }}/>}
     {plan.rows.map(row=><s-stack key={row.sourceId} gap="small">
      {row.status==='ready'?<>
       <s-checkbox label={productLabel(row)} checked={selected.has(row.sourceId)} disabled={!!busy}
        onChange={event=>choose(row.sourceId,event.currentTarget.checked)}/>
       <s-paragraph>{row.value}</s-paragraph>
      </>:<s-text>{productLabel(row)} · {labels[row.status]}</s-text>}
      {row.reason&&<s-text>{row.reason}</s-text>}
     </s-stack>)}
     {!!selected.size&&<s-checkbox label="I confirm the selected short descriptions and Shopify destination" checked={confirmed} disabled={!!busy}
      onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
    </s-stack>
   </s-section>}
   {result&&<s-section heading="Short description results">
    <s-stack gap="small">
     <s-text>Destination {result.shop.myshopifyDomain}</s-text>
     <s-banner tone="success">
      {count(result.rows,'saved')} saved · {count(result.rows,'present')} already present
     </s-banner>
     {result.rows.map(row=><s-text key={row.sourceId}>{productLabel(row)} · {labels[row.status]}</s-text>)}
    </s-stack>
   </s-section>}
  </s-stack>
  <s-button slot="primary-action" variant="primary" loading={!!busy}
   disabled={!!busy||(saving?!confirmed||!selected.size:!input.trim())}
   onClick={()=>void run(saving?'apply':'preview')}>
   {saving?'Save selected short descriptions':'Preview short descriptions'}
  </s-button>
 </>;
}
