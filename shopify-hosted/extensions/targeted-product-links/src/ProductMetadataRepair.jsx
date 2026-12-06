import {useEffect,useRef,useState} from 'preact/hooks';
import {parseProductLinkIds} from './targeted-product-links.js';
import {applyProductMetadata,parseWooVariantMetadataIds,previewProductMetadata} from './product-metadata-repair.js';

const labels={present:'Already present',empty:'Source is empty',held:'Needs review',saved:'Saved'};
const weightUnits={GRAMS:'g',KILOGRAMS:'kg',POUNDS:'lb',OUNCES:'oz'};
const productLabel=row=>`WooCommerce product ${row.sourceId}${row.shopifyProductId?` · Shopify product ${row.shopifyProductId.split('/').at(-1)}`:''}`;
function variantLabel(row){
 const [parent,variation]=row.sourceId.split(':');
 return `WooCommerce parent ${parent} · WooCommerce variation ${variation}${row.shopifyVariantId?` · Shopify variant ${row.shopifyVariantId.split('/').at(-1)}`:''}`;
}

function attributeEntries(fieldKey,value){
 const attributes=JSON.parse(value);
 if(fieldKey==='attributes'){
  if(Array.isArray(attributes)&&attributes.length&&attributes.every(row=>row&&Object.keys(row).length===2&&
   typeof row.name==='string'&&Array.isArray(row.values)&&row.values.every(value=>typeof value==='string')))return attributes;
 }else if(attributes&&typeof attributes==='object'&&!Array.isArray(attributes)){
  const entries=Object.entries(attributes);
  if(entries.length&&entries.every(([,value])=>typeof value==='string'))return entries.map(([name,value])=>({name,values:[value]}));
 }
 throw Error('The planned attributes could not be displayed.');
}

function weightText(weight){
 if(!Object.hasOwn(weightUnits,weight?.unit)||!Number.isFinite(weight.value)||weight.value<0)return '';
 return `${weight.value} ${weightUnits[weight.unit]}`;
}

function reviewRows(fieldKey,rows){
 if(fieldKey==='short_description')return rows;
 return rows.map(row=>{
  if(row.status!=='ready')return row;
  if(fieldKey==='shipping_weight'){
   const previous=row.currentWeight===null?'unset':weightText(row.currentWeight);
   const proposed=weightText(row.value);
   return previous&&proposed?{...row,weightChange:`Weight ${previous} → ${proposed}`}:
    {...row,status:'held',reason:'The planned weight could not be displayed.'};
  }
  try{return {...row,entries:attributeEntries(fieldKey,row.value)};}
  catch{return {...row,status:'held',reason:'The planned attributes could not be displayed.'};}
 });
}

export function ProductMetadataRepair({connection,running,stop,onBusyChange,field:{fieldKey,label,resultHeading}}){
 const [input,setInput]=useState(''),[inputError,setInputError]=useState('');
 const [review,setReview]=useState(null),[result,setResult]=useState(null);
 const [selected,setSelected]=useState(new Set()),[confirmed,setConfirmed]=useState(false);
 const [error,setError]=useState(''),[busy,setBusy]=useState('');
 const active=useRef(true);
 const plan=review?.plan,rows=review?.rows??[];
 const readyRows=rows.filter(row=>row.status==='ready');
 const weightRepair=fieldKey==='shipping_weight';
 const variants=weightRepair||fieldKey==='google_variant_attributes';
 const rowLabel=variants?variantLabel:productLabel;

 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true;};
 },[stop]);

 function invalidate(){
  setReview(null);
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
   sourceIds=readyRows.filter(row=>selected.has(row.sourceId)).map(row=>row.sourceId);
   if(!sourceIds.length)return;
  }else{
   try{sourceIds=(variants?parseWooVariantMetadataIds:parseProductLinkIds)(input);}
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
    const next=await applyProductMetadata(plan,connection,{...options,confirmed:true});
    if(active.current)setResult(next);
   }else{
    const next=await previewProductMetadata(connection,{...options,fieldKey});
    if(active.current&&!stop.current)setReview({plan:next,rows:reviewRows(fieldKey,next.rows)});
   }
  }catch(cause){
   if(active.current&&(mode==='apply'||!stop.current))setError(mode==='apply'
    ?`Saving stopped before verification finished. Run a fresh preview to check the selected ${variants?'variants':'products'}.`
    :cause?.message||`${label[0].toUpperCase()+label.slice(1)} could not be previewed. Try again.`);
  }finally{
   running.current=false;
   if(active.current){setBusy('');onBusyChange(false);}
  }
 }

 const ready=readyRows.length;
 const saving=ready>0||busy==='apply';
 const count=(rows,status)=>rows.filter(row=>row.status===status).length;
 return <>
  <s-stack gap="base">
   {weightRepair&&<s-paragraph>Fill weights on variants that require shipping and have an unset or zero Shopify weight.</s-paragraph>}
   <s-text-area label={variants?'WooCommerce parent and variation IDs':'WooCommerce product IDs'} rows={3} value={input} error={inputError} disabled={!!busy}
    details={variants?'Enter 1 to 25 parentId:variationId pairs, such as 175877:179069. Separate pairs with commas, spaces, or line breaks.':'Enter 1 to 25 product IDs separated by commas, spaces, or line breaks.'}
    onInput={event=>{if(!running.current){setInput(event.currentTarget.value);setInputError('');invalidate();}}}/>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {busy&&<s-stack direction="inline" gap="small" alignItems="center">
    <s-spinner accessibilityLabel={(busy==='apply'?'Saving and verifying ':'Checking ')+label}/>
    {busy==='preview'&&<s-button onClick={()=>{stop.current=true;}}>Stop preview</s-button>}
   </s-stack>}
   {plan&&<s-section heading={'Review '+label}>
    <s-stack gap="small">
     <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
     <s-text type="strong">{ready} ready · {count(rows,'present')} already present · {count(rows,'empty')} source empty · {count(rows,'held')} need review</s-text>
     {ready>1&&<s-checkbox label={variants?'Select all ready variants':'Select all ready products'} checked={selected.size===ready} disabled={!!busy}
      onChange={event=>{
       if(running.current)return;
       setSelected(new Set(event.currentTarget.checked?readyRows.map(row=>row.sourceId):[]));
       setConfirmed(false);
      }}/>}
     {rows.map(row=><s-stack key={row.sourceId} gap="small">
      {row.status==='ready'?<>
       <s-checkbox label={rowLabel(row)} checked={selected.has(row.sourceId)} disabled={!!busy}
        onChange={event=>choose(row.sourceId,event.currentTarget.checked)}/>
       {fieldKey==='short_description'?<s-paragraph>{row.value}</s-paragraph>:weightRepair?<s-paragraph>{row.weightChange}</s-paragraph>:row.entries.map(({name,values},index)=>
        <s-stack key={index} gap="small">
         <s-text type="strong">{name}</s-text>
         {values.length>0&&<s-paragraph>{values.join(', ')}</s-paragraph>}
        </s-stack>)}
      </>:<s-text>{rowLabel(row)} · {labels[row.status]}</s-text>}
      {row.reason&&<s-text>{row.reason}</s-text>}
     </s-stack>)}
     {!!selected.size&&<s-checkbox label={`I confirm the selected ${label} and Shopify destination`} checked={confirmed} disabled={!!busy}
      onChange={event=>setConfirmed(event.currentTarget.checked)}/>}
    </s-stack>
   </s-section>}
   {result&&<s-section heading={resultHeading}>
    <s-stack gap="small">
     <s-text>Destination {result.shop.myshopifyDomain}</s-text>
     <s-banner tone="success">
      {count(result.rows,'saved')} saved · {count(result.rows,'present')} already present
     </s-banner>
     {result.rows.map(row=><s-text key={row.sourceId}>{rowLabel(row)} · {labels[row.status]}</s-text>)}
    </s-stack>
   </s-section>}
  </s-stack>
  <s-button slot="primary-action" variant="primary" loading={!!busy}
   disabled={!!busy||(saving?!confirmed||!selected.size:!input.trim())}
   onClick={()=>void run(saving?'apply':'preview')}>
   {(saving?'Save selected ':'Preview ')+label}
  </s-button>
 </>;
}
