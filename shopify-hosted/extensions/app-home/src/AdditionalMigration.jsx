import {useEffect,useRef,useState} from 'preact/hooks';
import {connection} from './woo.js';
import {modules,scanAdditional,executeAdditional,additionalCsv,readHistoryLock,clearHistoryLock,exportOnly as isExport} from './additional.js';
const value=e=>e.currentTarget.value,checked=e=>e.currentTarget.checked;
export function AdditionalMigration({identity,locations=[],disabled=false}){
 const [source,setSource]=useState(''),[key,setKey]=useState(''),[secret,setSecret]=useState(''),[entity,setEntity]=useState('customers'),[page,setPage]=useState('1');
 const [blog,setBlog]=useState(''),[after,setAfter]=useState(''),[before,setBefore]=useState(''),[location,setLocation]=useState(''),[demo,setDemo]=useState(false),[terminalOrders,setTerminal]=useState(false),[reviewerIdentity,setReviewer]=useState(false);
 const [fields,setFields]=useState({title:true,descriptionHtml:true,vendor:true,productType:true,seo:true,prices:true,cost:true,addVariants:false,fillImages:false});
 const [authorized,setAuthorized]=useState(false),[confirmed,setConfirmed]=useState(false),[plan,setPlan]=useState(null),[results,setResults]=useState([]),[csv,setCsv]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState(null),[unlock,setUnlock]=useState(false),[excluded,setExcluded]=useState(new Set());
 const alive=useRef(true),stop=useRef(false),running=useRef(false);
 const exporting=isExport(entity),locked=busy||disabled,windowed=['orders','orders_audit','product_updates'].includes(entity);
 async function refresh(){try{const l=await readHistoryLock();if(alive.current)setPending(l.pending)}catch{if(alive.current)setError('Checkpoint unavailable. Reopen StoreClone.')}}
 useEffect(()=>{alive.current=true;void refresh();return()=>{alive.current=false;stop.current=true}},[]);
 function reset(){setPlan(null);setResults([]);setCsv('');setConfirmed(false);setExcluded(new Set());setError('')}
 async function scan(){
  if(running.current||locked||!authorized)return;
  running.current=true;setBusy(true);reset();
  try{
   const conn=connection(/^https:\/\//i.test(source.trim())?source.trim():'https://'+source.trim(),key.trim(),secret.trim());
   const p=await scanAdditional(conn,{entity,page:Number(page),blogHandle:blog,demo,authorized,options:{...(windowed?{modifiedAfter:after,modifiedBefore:before}:{}),...(entity==='product_updates'?{location,updateFields:fields}:{}),...(entity==='reviews'?{reviewerIdentity}:{}),...(['orders','orders_audit'].includes(entity)?{terminalOrders}:{})}});
   if(!alive.current)return;
   if(p.shop.myshopifyDomain!==identity.myshopifyDomain)throw Error('Destination changed.');
   setPlan(p);setAuthorized(false);
  }catch(e){if(alive.current)setError(e.message||'Scan failed.')}
  finally{running.current=false;if(alive.current){setKey('');setSecret('');setBusy(false)}}
 }
 async function run(){
  if(running.current||locked||!plan||!confirmed||pending&&!exporting)return;
  running.current=true;stop.current=false;setBusy(true);
  try{
   const p={...plan,records:plan.records.filter(r=>!excluded.has(r.position))};
   if(exporting)setCsv(additionalCsv(p,true));
   else await executeAdditional(p,{confirmed:true,stop:()=>stop.current,progress:r=>{if(alive.current)setResults([...r])}});
  }catch{if(alive.current)setError('Migration stopped. Inspect Shopify before retrying.')}
  finally{running.current=false;if(alive.current){setPlan(null);setConfirmed(false);setBusy(false);void refresh()}}
 }
 async function release(){if(running.current||!unlock||locked)return;setBusy(true);try{await clearHistoryLock(undefined,true);setUnlock(false);await refresh()}catch(e){setError(e.message)}finally{setBusy(false)}}
 const input=(label,v,set,Field='s-text-field')=> <Field label={label} value={v} disabled={locked} onInput={e=>{set(value(e));reset()}}/>;
 const check=(label,v,set)=><s-checkbox label={label} checked={v} disabled={locked} onChange={e=>{set(checked(e));reset()}}/>;
 return <s-page heading="Additional WooCommerce data">
  <s-link slot="breadcrumb-actions" href="/full-migration">Full migration</s-link>
  <s-section><s-paragraph>Review or reprocess one source page. Use Full migration for durable multi-page imports. Destination: {identity.myshopifyDomain}.</s-paragraph></s-section>
  {error&&<s-banner tone="critical">{error}</s-banner>}
  {pending&&<s-banner tone="critical" heading="Uncertain previous write"><s-stack gap="base"><s-paragraph>Inspect the destination and close other sessions. Checkpoint {pending.token.slice(0,16)}. Clearing it does not undo or retry writes.</s-paragraph><s-checkbox label="I inspected the previous write and closed other sessions" checked={unlock} disabled={locked} onChange={e=>setUnlock(checked(e))}/><s-button disabled={locked||!unlock} onClick={release}>Clear checkpoint after reconciliation</s-button></s-stack></s-banner>}
  <s-section heading="Source and data"><s-stack gap="base">
   {input('WooCommerce installation URL',source,setSource)}
   {input('Read-only consumer key',key,setKey,'s-password-field')}{input('Consumer secret',secret,setSecret,'s-password-field')}
   <s-select label="Data to migrate" value={entity} disabled={locked} onChange={e=>{setEntity(value(e));setPage('1');setAfter('');setBefore('');setAuthorized(false);reset()}}>{Object.entries(modules).map(([k,v])=><s-option key={k} value={k}>{v}</s-option>)}</s-select>
   {windowed&&<>{input('Modified after (UTC)',after,setAfter)}{input('Modified before (UTC)',before,setBefore)}</>}
   {entity==='posts'&&input('Existing Shopify blog handle',blog,setBlog)}
   {entity==='product_updates'&&<s-stack gap="small">{Object.keys(fields).map(k=><s-checkbox key={k} label={k} checked={fields[k]} disabled={locked} onChange={e=>{setFields({...fields,[k]:checked(e)});reset()}}/>)}<s-select label="Stock location" value={location||'none'} disabled={locked} onChange={e=>{setLocation(value(e)==='none'?'':value(e));reset()}}><s-option value="none">No stock overwrite</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select></s-stack>}
   {['orders','orders_audit'].includes(entity)&&check('Experimental terminal orders (development-store validated only)',terminalOrders,setTerminal)}
   {entity==='reviews'&&check('Include reviewer identity only with documented permission',reviewerIdentity,setReviewer)}
   <s-number-field label="Source page (100 records)" value={page} min={1} max={2000} disabled={locked} onInput={e=>{setPage(value(e));reset()}}/>
   {check('Demo: five records',demo,setDemo)}
   <s-checkbox label="I am authorized to migrate this source and its personal data" checked={authorized} disabled={locked} onChange={e=>setAuthorized(checked(e))}/>
   <s-button variant="primary" disabled={locked||!authorized||!source||!key||!secret} onClick={scan}>Scan source page</s-button>
  </s-stack></s-section>
  {plan&&<s-section heading="Review migration batch"><s-stack gap="base">
   <s-paragraph>Page {plan.page} of {plan.pages||1} · {plan.total} source records</s-paragraph>
   <s-banner tone="warning">Historical orders require disabled external automations. Exports do not change Shopify. Unsupported records require reconciliation.</s-banner>
   {plan.records.map(r=><s-stack key={r.position} gap="small"><s-checkbox label={'Record '+r.position+(r.issue?' — review':r.skip?' — skipped':' — eligible')} disabled={locked||!!r.issue||r.skip} checked={!r.issue&&!r.skip&&!excluded.has(r.position)} onChange={e=>{setExcluded(old=>{const n=new Set(old);if(checked(e))n.delete(r.position);else n.add(r.position);return n});setConfirmed(false)}}/>{r.issue&&<s-text>{r.issue}</s-text>}</s-stack>)}
   <s-checkbox label="I confirm this destination and selected records" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(checked(e))}/>
   <s-stack direction="inline" gap="base"><s-button variant="primary" disabled={locked||!confirmed||!!pending&&!exporting||!plan.records.some(r=>r.payload&&!r.issue&&!excluded.has(r.position))} onClick={run}>{exporting?'Prepare CSV':'Import selected records'}</s-button><s-button disabled={locked} onClick={reset}>Discard preview</s-button>{busy&&<s-button onClick={()=>{stop.current=true}}>Stop after current record</s-button>}</s-stack>
  </s-stack></s-section>}
  {results.length>0&&<s-section heading="Results"><s-paragraph>{['created','skipped','review'].map(k=>results.filter(r=>r.status===k).length+' '+k).join(' · ')}</s-paragraph>{results.filter(r=>r.status==='review').map(r=><s-text key={r.position}>Record {r.position}: inspect destination.</s-text>)}</s-section>}
  {csv&&<s-section heading="CSV export"><s-paragraph>Save securely as UTF-8 CSV, then clear the export.</s-paragraph><s-text-area label="CSV contents" value={csv} readOnly rows={8}/><s-button onClick={()=>setCsv('')}>Clear export</s-button></s-section>}
 </s-page>
}
