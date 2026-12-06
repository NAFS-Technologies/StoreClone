import {translate} from './i18n.js';
import {useContext,useEffect,useRef,useState} from 'preact/hooks';
import {WooConnect} from './WooConnect.jsx';
import {forgetWooBrowser} from './saved-woo.js';
import {adminQuery,supportsBulkQueries} from './admin.js';
import {executeAdditional,scanAdditional,modules,readHistoryLock,clearHistoryLock,additionalCsv,exportOnly} from './additional.js';
import {readRunLedger,closeRunLedger,reportRows,savedChangeWindow,cutoverReady} from './run-ledger.js';
import {exportCsv} from './history-normalize.js';
import {previewFullStore,executeFullStore,storeModules,initialModules,additionalOptions,defaultFields} from './full-store.js';
import {CsvExport} from './CsvExport.jsx';
import {readReviewManifests,reviewManifest} from './review-delta.js';
import {mappedGroups,selectExactMappedGroups,selectMappedGroups} from './mapped-updates.js';
import {developmentRepairs} from './order-lifecycle.js';
import {readState,unfinished as catalogUnfinished} from './state.js';
import {NativeAdditionalContext} from './native-additional-context.js';
export const labels={pending:'Pending',running:'Running',complete:translate('rg'),review:translate('rh'),interrupted:translate('ri'),paused:'Paused',demo_excluded:translate('rj')};
const defaults={source:'',selected:initialModules.filter(k=>k!=='posts'),fields:defaultFields,stock:'',fx:'1',blogHandle:'',modifiedAfter:'',modifiedBefore:'',entity:'customers',page:'1',categorySlug:'',updateFields:{title:true,descriptionHtml:true,vendor:true,productType:true,seo:true,prices:true,cost:true}};
const fieldLabels={images:translate('z1x'),description:translate('rk'),vendor:translate('rl'),tags:'Tags',metadata:translate('z1y')};
const updateLabels={title:translate('rm'),descriptionHtml:translate('rn'),vendor:'Vendor',productType:translate('ro'),seo:translate('z1z'),prices:translate('rp'),cost:translate('rq'),requiresShipping:'Requires shipping',inventoryPolicy:'Backorder policy'};
function mappedGroupLabel(key,payload){
 const label=updateLabels[key]||key;
 if(key==='inventoryPolicy'){
  const policies=payload.patches.filter(v=>v.inventoryPolicy);
  const allow=policies.filter(v=>v.inventoryPolicy==='CONTINUE').length;
  return `${label} · Allow ${allow} · Deny ${policies.length-allow}`;
 }
 return label+(key in payload.scalar?' · '+JSON.stringify([payload.before[key],payload.scalar[key]]).slice(0,200):'');
}
function exactWooIds(value,limit,entity){
 const valid=value.length<=1000&&/^[1-9]\d*(?:(?:\s*,\s*|\s+)[1-9]\d*)*$/.test(value);
 const ids=valid?value.split(/[\s,]+/).map(Number):[];
 if(!ids.length||ids.length>limit||!ids.every(Number.isSafeInteger)||new Set(ids).size!==ids.length)throw Error(`Enter up to ${limit} different WooCommerce ${entity} IDs.`);
 return ids.sort((a,b)=>a-b);
}
const stockSelectionKey=(position,itemId)=>position+':stock:'+itemId;
const variantSelectionKey=(position,id)=>position+':variant:'+id;
function exactVariantChanges({payload,position},locked,excluded,choose){
 const patches=new Map(payload.patches.map(patch=>[patch.id,patch]));
 const quantities=new Map(payload.quantities.map(quantity=>[quantity.inventoryItemId,quantity]));
 const selectStock=payload.quantities.filter(q=>q.quantity!==q.changeFromQuantity).length>1;
 const hasStock=q=>q&&q.quantity!==q.changeFromQuantity;
 const selectVariants=patches.size>0&&payload.variantBefore.filter(v=>patches.has(v.id)||hasStock(quantities.get(v.inventoryItemId))).length>1;
 const productSelected=!excluded.has(position);
 return payload.variantBefore.flatMap(variant=>{
  const patch=patches.get(variant.id),item=patch?.inventoryItem,stock=quantities.get(variant.inventoryItemId);
  const selectQuantity=selectStock&&hasStock(stock);
  const variantLabel=['Shopify variant '+variant.id.split('/').at(-1),variant.sku].filter(Boolean).join(' · ');
  const changes=[['Price',variant.price,patch?.price],['Compare-at price',variant.compareAtPrice,patch?.compareAtPrice],
   ['Cost',variant.cost,item?.cost],['Requires shipping',variant.requiresShipping,item?.requiresShipping],
   ['Backorder policy',variant.inventoryPolicy,patch?.inventoryPolicy],['Available quantity',stock?.changeFromQuantity,selectQuantity?undefined:stock?.quantity]]
   .filter(([,before,after])=>after!==undefined&&before!==after)
   .map(([label,before,after])=>`${label} ${before??'None'} → ${after??'None'}`);
  if(!changes.length&&!selectQuantity)return [];
  const selectVariant=selectVariants&&(patch||!selectQuantity);
  if(!selectVariant&&!selectQuantity)return <s-text key={variant.id}>{[variantLabel,...changes].join(' · ')}</s-text>;
  const variantKey=variantSelectionKey(position,variant.id);
  const variantSelected=productSelected&&!excluded.has(variantKey);
  const stockSelected=variantSelected&&!excluded.has(position+':stock');
  const stockKey=stockSelectionKey(position,variant.inventoryItemId);
  return <s-stack key={variant.id} gap="small">
   {selectVariant&&<s-checkbox label={`Include changes for ${variantLabel}`} checked={variantSelected}
    disabled={locked||!productSelected} onChange={e=>choose(variantKey,e.currentTarget.checked)}/>}
   {selectQuantity&&<s-checkbox label={`${variantLabel} · Available quantity ${stock.changeFromQuantity} → ${stock.quantity}`}
    checked={stockSelected&&!excluded.has(stockKey)} disabled={locked||!stockSelected} onChange={e=>choose(stockKey,e.currentTarget.checked)}/>}
   {changes.length>0&&<s-text>{changes.join(' · ')}</s-text>}
  </s-stack>;
 });
}
function CollectionMemberPreview({members,collectionId}){
 const labels={add:'To add',present:'Already present',unmapped:'Review source link'};
 return <s-stack gap="small">
  {collectionId&&<s-link href={'shopify:admin/collections/'+collectionId}>Shopify collection {collectionId}</s-link>}
  {members.slice(0,25).map(({sourceId,shopifyId,handle,state})=><s-text key={sourceId}>
   WooCommerce product {sourceId}{shopifyId&&handle?' · '+handle:''} · {labels[state]}
  </s-text>)}
  {members.length>25&&<s-text>Showing 25 of {members.length} products.</s-text>}
  {!!members.length&&<CsvExport label="Collection member preview" name="storeclone-collection-member-preview.csv"
   downloadLabel="Download member preview" csv={exportCsv(members)}/>}
 </s-stack>;
}
const groups={'Catalog':['products','collections','product_updates'],'Customers and sales':['customers','customer_merge','orders','coupons'],'Content and navigation':['pages','posts','media','category_menu','redirects'],'CSV exports':['reviews','refund_archive','configuration','orders_audit']};
const resultPaths={collection_merge:'collections',customers:'customers',orders:'orders',coupons:'discounts',pages:'pages',posts:'articles'};
const updateOnlyEntities=['collection_merge','product_updates','customer_merge'];
export function ModuleTable({rows}){
 return <s-table><s-table-header-row>{['Data',translate('te'),'Status','Details'].map(t=><s-table-header key={t}>{t}</s-table-header>)}</s-table-header-row><s-table-body>{rows.map(r=><s-table-row key={r.entity}><s-table-cell>{storeModules[r.entity]}</s-table-cell><s-table-cell>{r.total??'On scan'}</s-table-cell><s-table-cell>{labels[r.state]||(r.blocked?'Blocked':r.export?'Export':'Ready')}</s-table-cell><s-table-cell>{r.state?<s-stack gap="small"><s-text>{r.processed} processed · {r.created} submitted · {r.skipped} skipped · {r.review} review</s-text>{['verified','exported','auditMissing','omittedExceptions'].filter(k=>r[k]>0).map(k=><s-text key={k}>{r[k]} {k==='auditMissing'?'audit gaps':k==='omittedExceptions'?translate('tf'):k}</s-text>)}</s-stack>:r.blocked?r.reason:r.eligible!=null?r.eligible+' new · '+r.existing+' existing · '+r.exceptions+' exceptions':translate('z20')}</s-table-cell></s-table-row>)}</s-table-body></s-table>
}
export function FullMigration({identity,locations=[],disabled=false,targeted:targetedProp=false,action=false,incremental=false,cutover=false,catalogPending=false,onSettled,wooSession,setWooSession}){
 const targeted=typeof STORECLONE_SINGLE_PAGE==='undefined'?targetedProp:STORECLONE_SINGLE_PAGE;
 const nativeAction=typeof STORECLONE_SINGLE_PAGE==='undefined'?action:STORECLONE_SINGLE_PAGE;
 const nativeControls=nativeAction?useContext(NativeAdditionalContext):null;
 const initial=incremental?{...defaults,selected:['products','collections','product_updates','customers','customer_merge','orders','orders_audit',...(cutover?['reviews','refund_archive']:[])],mergeCollections:true}:defaults;
 const [form,setForm]=useState(initial),[step,setStep]=useState('connect'),[busy,setBusy]=useState(''),[status,setStatus]=useState(''),[error,setError]=useState('');
 const [ledger,setLedger]=useState(null),[preview,setPreview]=useState(null),[report,setReport]=useState(null),[part,setPart]=useState(null),[showReport,setShowReport]=useState(false),[pending,setPending]=useState(null),[excluded,setExcluded]=useState(new Set()),[results,setResults]=useState([]);
 const conn=useRef(null),alive=useRef(true),stop=useRef(false),running=useRef(false),resolve=useRef(null);
 const locked=disabled||!!busy,previous=ledger?.report,unfinished=previous&&['running','paused','interrupted'].includes(previous.state),selected=new Set(form.selected);
 const includes=k=>targeted?form.entity===k:selected.has(k);
 const exactProducts=nativeAction&&(includes('product_updates')||includes('redirects'));
 const exactMappedInput=exactProducts?(form.exactMappedInput??'').trim():'';
 const exactRecordType=nativeAction&&(includes('customers')?'customer':includes('coupons')?'coupon':'');
 const exactRecordLimit=exactRecordType==='customer'?50:25;
 const exactRecordInput=exactRecordType?(form.exactRecordInput??'').trim():'';
 const exactCustomerInput=exactRecordType==='customer'&&exactRecordInput;
 const exactCouponInput=exactRecordType==='coupon'&&exactRecordInput;
 const exactInput=nativeAction&&(exactMappedInput||exactRecordInput);
 const brandCollection=nativeAction&&includes('collection_merge')&&form.linkedCollectionMembers&&form.collectionTermType==='brand';
 const createCategory=nativeAction&&includes('collection_merge')&&form.linkedCollectionMembers&&!brandCollection&&form.createMissingUnpublished;
 const categoryIdText=createCategory?(form.categoryId??'').trim():'';
 const categoryBound=!createCategory||/^[1-9]\d*$/.test(categoryIdText)&&Number.isSafeInteger(Number(categoryIdText))&&!!form.categorySlug.trim();
 const updateAllowed=k=>targeted||form.fields[{descriptionHtml:'description',vendor:'vendor',seo:'metadata',cost:'metadata'}[k]]!==false;
 const set=(key,value)=>setForm(old=>({...old,[key]:value}));
 const toggle=(key,on)=>setForm(old=>({...old,selected:on?[...new Set([...old.selected,key])]:old.selected.filter(k=>k!==key)}));
 const choose=(id,on)=>{setExcluded(old=>{const n=new Set(old);on?n.delete(id):n.add(id);return n});set('confirmed',false)};
 const text=(key,label,type)=><s-text-field label={label} value={form[key]} type={type} disabled={locked} onInput={e=>set(key,e.currentTarget.value)}/>;
 const check=(key,label,off=false)=><s-checkbox label={label} checked={!!form[key]&&!off} disabled={locked||off} onChange={e=>set(key,e.currentTarget.checked)}/>;
 const button=(label,onClick,off=false,primary=false)=><s-button variant={primary?'primary':'secondary'} disabled={locked||off} onClick={onClick}>{label}</s-button>;
 async function refresh(){try{if(targeted){const l=await readHistoryLock();if(alive.current)setPending(l.pending)}else{const l=await readRunLedger(adminQuery);if(alive.current)setLedger(l.value)}}catch{if(alive.current)setError(translate('z21'))}}
 function endExport(go){resolve.current?.(go);resolve.current=null;if(alive.current)setPart(null)}
 function pause(){stop.current=true;endExport(false)}
 useEffect(()=>{alive.current=true;void refresh();return()=>{alive.current=false;stop.current=true;conn.current=null;endExport(false)}},[]);
 function reset(){if(running.current)return;conn.current=null;setForm({...initial,source:form.source});setStep('connect');setPreview(null);setReport(null);setPart(null);setShowReport(false);setResults([]);setExcluded(new Set());setError('');setStatus('');void refresh()}
 async function disconnect(){
  if(locked||running.current)return;
  running.current=true;setBusy('disconnect');
  await forgetWooBrowser(wooSession?.browser);
  running.current=false;setBusy('');setWooSession(null);reset();
 }
 function connect(value){conn.current=value;set('source',value.url);setStep('configure');setError('')}
 async function work(mode,fn){if(locked||running.current)return;running.current=true;stop.current=false;setBusy(mode);setError('');globalThis.shopify?.loading?.(true);try{await fn()}catch(e){if(alive.current)setError(e.message||translate('z22'))}finally{running.current=false;globalThis.shopify?.loading?.(false);if(alive.current)setBusy('')}}
 const updateStatus=s=>{if(alive.current)setStatus(s)};
 const checkpointWindow=()=>savedChangeWindow(ledger,conn.current?.url,form.selected,Date.now(),{...form,cutover});
 async function scan(){
 if(cutover&&!cutoverReady(form.selected,form.demo,form.frozen)||!conn.current||!targeted&&!form.selected.length||!categoryBound)return;
 if(form.savedWindowAfter&&form.savedWindowAfter===form.modifiedAfter){
  const window=checkpointWindow();
  if(!window||Date.parse(window.modifiedAfter)<Date.parse(form.modifiedAfter)){
   setForm(old=>({...old,savedWindowAfter:'',modifiedAfter:'',modifiedBefore:''}));setError(translate('z38'));return;
  }
 }
 let exactRecordIds;
 if(nativeAction&&exactRecordInput){
  try{exactRecordIds=exactWooIds(exactRecordInput,exactRecordLimit,exactRecordType)}
  catch(e){set('exactRecordError',e.message);return}
 }
 await work('scan',async()=>{
 const entity=form.entity,linkedCollection=nativeAction&&entity==='collection_merge'&&form.linkedCollectionMembers===true;
 const options=targeted?{
  ...(nativeAction&&exactCouponInput?{exactCouponIds:exactRecordIds}:additionalOptions(entity,form)),
  ...(nativeAction&&exactMappedInput?{exactProductIds:exactWooIds(exactMappedInput,25,'product')}:{}),
  ...(nativeAction&&exactCustomerInput?{exactCustomerIds:exactRecordIds}:{}),
  ...(linkedCollection?{linkedCollectionMembers:true}:{}),
  ...(brandCollection?{collectionTermType:'brand',categorySlug:form.brandSlug}:{}),
  ...(createCategory?{createMissingUnpublished:true,categoryId:Number(categoryIdText)}:{}),
 }:undefined;
 const p=targeted?await scanAdditional(conn.current,{entity,page:exactInput?1:Number(form.page),blogHandle:form.blogHandle,demo:nativeAction&&(exactInput||linkedCollection)?false:form.demo,authorized:true,crossCheck:true,stop:()=>stop.current,options}):await previewFullStore(conn.current,{...form,cutover},{authorized:true,stop:()=>stop.current,progress:updateStatus});
 if(!alive.current)return;
 if((targeted?p.shop.myshopifyDomain:p.target.domain)!==identity.myshopifyDomain)throw Error(translate('z6h'));
 setPreview(p);setExcluded(new Set());set('confirmed',false);setStep('review');setStatus('');
 })}

 async function run(){if(cutover&&!cutoverReady(form.selected,form.demo,form.frozen))return;if(!form.confirmed||!preview||!conn.current||(targeted?pending&&!exportOnly(form.entity):preview.counts.some(r=>r.blocked)))return;await work('run',async()=>{setStep('activity');try{
  if(targeted){
   const p={...preview,records:preview.records.filter(r=>!excluded.has(r.position)).map(r=>form.entity==='product_updates'&&r.payload?{...r,payload:nativeAction&&exactMappedInput?
    selectExactMappedGroups(r.payload,k=>!excluded.has(r.position+':'+k),itemId=>!excluded.has(stockSelectionKey(r.position,itemId)),id=>!excluded.has(variantSelectionKey(r.position,id))):
    selectMappedGroups(r.payload,k=>!excluded.has(r.position+':'+k),undefined)}:r)};
   if(nativeAction&&p.options.linkedCollectionMembers){
    const holds=p.records.flatMap(r=>r.collectionMembers??[]).filter(member=>member.state==='unmapped').length;
    if(holds)setStatus(`${holds} source ${holds===1?'product needs':'products need'} verified links.`);
   }
   if(exportOnly(form.entity))setPart({csv:additionalCsv(p,true),entity:form.entity,page:form.page,...(form.entity==='reviews'?{manifest:reviewManifest(p.records)}:{})});
   else {
    if(nativeAction&&catalogUnfinished((await readState(adminQuery)).value.active))throw Error(translate('z92'));
    if(nativeAction)await nativeControls?.checkWrite();
    if(!stop.current)await executeAdditional(nativeAction&&nativeControls?{...p,beforeAdditionalMutation:nativeControls.checkWrite}:p,
     {confirmed:true,sourceConnection:conn.current,stop:()=>stop.current,progress:r=>{if(alive.current)setResults([...r])}});
   }
   return;
  }
  const r=await executeFullStore(preview,conn.current,{confirmed:true,resume:form.resume,stop:()=>stop.current,progress:p=>{if(alive.current){setReport(p);setStatus('')}},onSourceProgress:updateStatus,onExport:p=>{if(!alive.current||stop.current)return false;setPart(p);return new Promise(r=>{resolve.current=r})}});
  if(alive.current)setReport(r)
 }finally{conn.current=null;if(!targeted)endExport(false);await onSettled?.();if(alive.current){setPreview(null);void refresh()}}})}
 const section=(heading,children)=><s-section heading={heading}><s-stack gap="base">{children}</s-stack></s-section>;
 const csv=(label,rows,name,downloadLabel)=><CsvExport label={label} csv={rows} name={name} downloadLabel={downloadLabel}/>;
 const content=<>
 {!nativeAction&&<s-link slot="breadcrumb-actions" href="/migrations">{translate('rr')}</s-link>}
 {targeted&&<><s-link slot={nativeAction?undefined:'secondary-actions'} href="shopify:admin/customers">Open Customers for customer audits</s-link><s-link slot={nativeAction?undefined:'secondary-actions'} href="shopify:admin/products">Open Products to link WooCommerce products</s-link></>}
 {section('Destination',<><s-text type="strong">{identity.name} · {identity.myshopifyDomain}</s-text></>)}
 {disabled&&<s-banner tone="warning">{translate('z92')}</s-banner>}{error&&<s-banner tone="critical">{error}</s-banner>}
 {catalogPending&&!disabled&&<s-banner tone="warning">{translate('z2d')}</s-banner>}
 {targeted&&pending&&section(translate('z2e'),<><s-paragraph>{translate('z2f')}{pending.token.slice(0,16)}</s-paragraph>{check('unlock',translate('z2g'))}{button(translate('z2h'),()=>work('clear',async()=>{await clearHistoryLock(undefined,true);set('unlock',false);await refresh()}),!form.unlock)}</>)}
 {step==='connect'&&<>
 {section(translate('z2i'),<WooConnect key={String(form.resume)} disabled={locked} source={form.source} setSource={value=>set('source',value)} resume={form.resume} session={wooSession} setSession={setWooSession} onConnect={connect}/>)}
 {unfinished&&section(translate('z2n'),<><s-text>{translate('z2o')}</s-text>{button(translate('z2p'),()=>setForm({...defaults,...ledger.settings,fx:String(ledger.settings?.fx??1),source:previous.origin,selected:previous.modules.map(m=>m.entity),demo:previous.demo,modifiedAfter:ledger.settings?.window?.modified_after||'',modifiedBefore:ledger.settings?.window?.modified_before||'',resume:true}),!ledger.settings)}{!ledger.settings&&<s-text>{translate('z2q')}</s-text>}{form.resume&&<s-text>{translate('z2r')}</s-text>}{check("closeConfirmed",translate('z2s'))}{button(translate('q1a'),()=>work('close',async()=>{await closeRunLedger(adminQuery,true);set('resume',false);set('closeConfirmed',false);await refresh()}),!form.closeConfirmed)}</>)}
 {previous&&section(translate('z2t'),<><s-text>{previous.origin} · {labels[previous.state]}</s-text><ModuleTable rows={previous.modules}/>{!unfinished&&<s-link href="/settings">{translate('z2u')}</s-link>}{button(showReport?'Hide report':translate('z2v'),()=>setShowReport(x=>!x))}{showReport&&csv(translate('q18'),exportCsv(reportRows(previous)))}</>)}
 {status&&<s-text>{status}</s-text>}</>}
 {incremental&&!cutover&&<s-banner>{translate('z2w')}</s-banner>}{cutover&&<s-banner tone="warning">{translate('z2x')}</s-banner>}
 {step==='configure'&&<>
 {section(translate('q1b'),targeted?<><s-select label={translate('q1b')} value={form.entity} disabled={locked} onChange={e=>setForm(old=>({...old,entity:e.currentTarget.value,page:'1',modifiedAfter:'',modifiedBefore:'',...(nativeAction?{exactMappedInput:'',exactRecordInput:'',exactRecordError:'',createMissingUnpublished:false,categoryId:''}:{})}))}>{Object.entries(modules).map(([k,v])=><s-option key={k} value={k}>{v}</s-option>)}</s-select>{exactProducts&&<s-text-field label="WooCommerce product IDs" details="Separate up to 25 IDs with commas or spaces. Leave blank to scan a source page." value={form.exactMappedInput??''} disabled={locked} onInput={e=>set('exactMappedInput',e.currentTarget.value)}/>}
 {exactRecordType&&<s-text-area label={`WooCommerce ${exactRecordType} IDs`} details={`Separate up to ${exactRecordLimit} IDs with commas, spaces, or new lines. Leave blank to scan a source page.`}
  rows={3} value={form.exactRecordInput??''} error={form.exactRecordError} disabled={locked}
  onInput={e=>{const value=e.currentTarget.value;setForm(old=>({...old,exactRecordInput:value,exactRecordError:''}))}}/>}
 {includes('collection_merge')?<>
  {nativeAction&&form.linkedCollectionMembers&&<s-select label="WooCommerce collection type" value={brandCollection?'brand':'category'} disabled={locked}
   onChange={e=>setForm(old=>({...old,collectionTermType:e.currentTarget.value,createMissingUnpublished:false,categoryId:''}))}>
   <s-option value="category">Category</s-option>
   <s-option value="brand">Brand</s-option>
  </s-select>}
  {brandCollection?<s-text-field key="brandSlug" label="WooCommerce brand slug" value={form.brandSlug??''} disabled={locked}
   onInput={e=>set('brandSlug',e.currentTarget.value)}/>:text('categorySlug',translate('z331'))}
  {nativeAction&&<s-checkbox label="Add only verified members" checked={!!form.linkedCollectionMembers} disabled={locked}
   onChange={e=>setForm(old=>({...old,linkedCollectionMembers:e.currentTarget.checked,createMissingUnpublished:false,categoryId:''}))}/>}
  {nativeAction&&form.linkedCollectionMembers&&!brandCollection&&check('createMissingUnpublished','Create missing unpublished category')}
  {createCategory&&<s-text-field label="WooCommerce category ID" value={form.categoryId??''} disabled={locked}
   onInput={e=>set('categoryId',e.currentTarget.value)}/>}
 </>:exactInput?null:<s-number-field label={translate('z2y')} value={form.page} min={1} max={10000} disabled={locked} onInput={e=>set('page',e.currentTarget.value)}/>}</>:<><s-checkbox label={translate('z2z')} checked={initialModules.every(k=>selected.has(k))} disabled={locked} onChange={e=>set('selected',e.currentTarget.checked?[...new Set([...form.selected,...initialModules])]:form.selected.filter(k=>!initialModules.includes(k)))}/>{Object.entries(groups).map(([heading,keys])=><s-stack key={heading} gap="small"><s-heading>{heading}</s-heading>{keys.map(k=><s-checkbox key={k} label={storeModules[k]} checked={selected.has(k)} disabled={locked} onChange={e=>toggle(k,e.currentTarget.checked)}/>)}</s-stack>)}</>)}
 {section(translate('z30'),<>{!targeted&&<><s-number-field label={translate('z31')} value={form.fx} min={0.000001} disabled={locked} onInput={e=>set('fx',e.currentTarget.value)}/>{Object.entries(fieldLabels).map(([k,label])=><s-checkbox key={k} label={label} checked={form.fields[k]} disabled={locked} onChange={e=>set('fields',{...form.fields,[k]:e.currentTarget.checked})}/>)}{supportsBulkQueries&&check('bulk',translate('z32'))}{selected.has('collections')&&check("mergeCollections",translate('z33'))}</>}
 {includes('customers')&&check('preserveCustomerDistricts',translate('bd1'))}
 {includes('product_updates')&&<s-stack gap="small"><s-heading>{translate('z34')}</s-heading>{Object.entries(updateLabels).map(([k,label])=><s-checkbox key={k} label={label} checked={form.updateFields[k]&&updateAllowed(k)} disabled={locked||!updateAllowed(k)} onChange={e=>set('updateFields',{...form.updateFields,[k]:e.currentTarget.checked})}/>)}</s-stack>}
 {includes('product_updates')&&<>{check('addVariants',translate('z35'))}{check('fillImages',translate('z36'),!targeted&&form.fields.images===false)}</>}{(!targeted||includes('product_updates'))&&<s-select label={translate('yy9')} value={form.stock||'none'} disabled={locked} onChange={e=>set('stock',e.currentTarget.value==='none'?'':e.currentTarget.value)}><s-option value="none">{translate('ql')}</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select>}
 {(includes('orders')||includes('orders_audit'))&&<>{incremental&&button(translate('z37'),()=>{const window=checkpointWindow();if(window)setForm(old=>({...old,...window,savedWindowAfter:window.modifiedAfter}));else setError(translate('z38'))})}{text("modifiedAfter",translate('z39'))}{text("modifiedBefore",translate('z3a'))}</>}
 {includes('posts')&&text('blogHandle',translate('z3b'))}{includes('orders')&&<>{check("terminalOrders",translate('z3c'))}{developmentRepairs&&<>{check("recordManualPayments",translate('z3d'))}{check("recordLifecycle",translate('z3e'))}</>}</>}{includes('coupons')&&!(nativeAction&&exactCouponInput)&&check("updateCoupons",translate('y35'))}{includes('reviews')&&<>{check("reviewerIdentity",translate('z3f'))}<s-paragraph>{translate('y36')}</s-paragraph><s-drop-zone label={translate('y37')} accept=".csv" multiple disabled={locked} onChange={e=>{const files=[...e.currentTarget.files];void work('baseline',async()=>{set('reviewBaseline',undefined);set('reviewBaseline',await readReviewManifests(files,identity.myshopifyDomain))})}}/>{form.reviewBaseline&&<s-text>{Object.keys(form.reviewBaseline).length} · {translate('y38')}</s-text>}</>}{!cutover&&!includes('collection_merge')&&!exactInput&&check('demo',targeted?translate('th'):translate('z49'))}{cutover&&<>{check('frozen',translate('z3h'))}<s-text>{translate('z3i')}</s-text></>}{button(createCategory?'Preview unpublished category':nativeAction&&exactMappedInput?'Preview selected products':nativeAction&&exactRecordInput?'Preview selected '+exactRecordType+'s':targeted?translate('ti'):translate('tj'),scan,!categoryBound||!targeted&&!form.selected.length||cutover&&!cutoverReady(form.selected,form.demo,form.frozen),true)}{busy==='scan'?<s-button onClick={pause}>{translate('rs')}</s-button>:button(translate('q1k'),disconnect)}{status&&<s-text>{status}</s-text>}</>)}</>}
 {targeted&&step==='review'&&preview&&section(translate('q1l'),<>{!includes('collection_merge')&&(nativeAction&&exactMappedInput?<s-text>{preview.total} selected source products</s-text>:nativeAction&&exactRecordInput?<s-text>{preview.total} selected source {exactRecordType}s</s-text>:<s-text>Page {preview.page} of {preview.pages||1} · {preview.total} source records</s-text>)}<s-text>{preview.records.filter(r=>r.payload&&!r.issue&&!r.skip&&!excluded.has(r.position)).length} selected · {preview.records.filter(r=>r.skip).length} skipped · {preview.records.filter(r=>r.issue).length} review</s-text>
 {nativeAction&&form.entity==='customers'&&button('Clear customer selection',()=>{
  setExcluded(new Set(preview.records.map(record=>record.position)));
  set('confirmed',false);
 },!preview.records.some(r=>r.payload&&!r.issue&&!r.skip&&!excluded.has(r.position)))}
 {(form.entity==='orders'||preview.options.preserveCustomerDistricts)&&<s-banner tone="warning">{translate(form.entity==='orders'?'z3j':'bd2')}</s-banner>}{preview.records.map(r=><s-stack key={r.position}><s-checkbox label={'Record '+r.position+(r.label?' · '+r.label:'')+(r.issue?' — review':r.skip?' — skipped':' — eligible')} disabled={locked||!!r.issue||r.skip} checked={!r.issue&&!r.skip&&!excluded.has(r.position)} onChange={e=>choose(r.position,e.currentTarget.checked)}/>{r.issue&&<s-text>{r.issue}</s-text>}{nativeAction&&form.entity==='redirects'&&exactMappedInput&&r.payload&&<s-text>{r.payload.input.path} → {r.payload.input.target}</s-text>}{createCategory&&r.categoryId&&<s-text>WooCommerce category {r.categoryId} · {preview.options.categorySlug}</s-text>}{nativeAction&&r.collectionMembers&&<CollectionMemberPreview members={r.collectionMembers} collectionId={r.payload?.row?.existingId?.split('/').at(-1)}/>}{form.entity==='product_updates'&&r.payload&&<><s-text>{nativeAction&&exactMappedInput?'Shopify product '+r.payload.id.split('/').at(-1)+' · ':''}{r.payload.handle}</s-text>{nativeAction&&exactMappedInput&&exactVariantChanges(r,locked,excluded,choose)}{mappedGroups(r.payload).map(k=>{
  const payload=nativeAction&&exactMappedInput&&k==='inventoryPolicy'
   ?{...r.payload,patches:r.payload.patches.filter(variant=>!excluded.has(variantSelectionKey(r.position,variant.id)))}
   :r.payload;
  return <s-checkbox key={k} label={mappedGroupLabel(k,payload)} disabled={locked||excluded.has(r.position)}
   checked={!excluded.has(r.position+':'+k)} onChange={e=>choose(r.position+':'+k,e.currentTarget.checked)}/>;
 })}</>}</s-stack>)}{check('confirmed',createCategory?'I confirm this unpublished collection and its members':nativeAction&&preview.options.linkedCollectionMembers?'I confirm this collection and its proposed additions':translate('z3k'))}{button(exportOnly(form.entity)?'Prepare CSV':form.entity==='collection_merge'?createCategory?'Create unpublished collection':nativeAction&&preview.options.linkedCollectionMembers?'Add verified members':translate('z33'):nativeAction&&exactMappedInput?(form.entity==='redirects'?'Create selected redirects':'Update selected products'):nativeAction&&exactCouponInput?'Create selected inactive coupons':translate('tk'),run,!form.confirmed||!!pending&&!exportOnly(form.entity)||!preview.records.some(r=>r.payload&&!r.issue&&!r.skip&&!excluded.has(r.position)),true)}{button(translate('q1m'),reset)}</>)}
 {!targeted&&step==='review'&&preview&&section(translate('qd'),<><s-text>{preview.origin} ({preview.sourceCurrency}) → {preview.target.currency}</s-text><ModuleTable rows={preview.counts}/>{preview.warnings.map((w,i)=><s-banner key={i} tone="warning">{w}</s-banner>)}{preview.catalog?.products.slice(0,5).map(p=><s-text key={p.handle}>{p.title} · {p.issue?'Review':p.existingId?'Existing':'Draft'}</s-text>)}<s-banner tone="warning">{translate('z3l')}</s-banner>{check('confirmed',translate('z3m'))}{button(form.resume?translate('tl'):form.demo?translate('tm'):cutover?translate('z29'):translate('tn'),run,!form.confirmed||preview.counts.some(r=>r.blocked),true)}{button(translate('q1n'),()=>{set('confirmed',false);setPreview(null);setStep('configure')})}{button(translate('q1k'),disconnect)}</>)}
 {step==='activity'&&<>
 {targeted&&results.length>0&&section('Results',<>
 {nativeAction&&form.entity==='collection_merge'&&form.linkedCollectionMembers&&status&&<s-text>{status}</s-text>}
 <s-text>{['created','skipped','review'].map(k=>{
  const exactCustomerSave=nativeAction&&exactCustomerInput&&k==='created';
  const count=results.filter(r=>r.status===k||exactCustomerSave&&r.status==='review'&&r.id&&r.reason).length;
  const label=exactCustomerSave?'saved':k==='created'&&!createCategory&&updateOnlyEntities.includes(form.entity)?'updated':k;
  return count+' '+label;
 }).join(' · ')}</s-text>
 {results.filter(r=>r.status==='review').map(r=><s-text key={r.position}>Record {r.position} · {nativeAction&&exactCustomerInput&&r.id&&r.reason?'Saved · ':''}{r.reason||translate('to')}</s-text>)}
 {resultPaths[form.entity]&&results.filter(r=>r.id).map(r=><s-link key={r.position} href={'shopify:admin/'+resultPaths[form.entity]+'/'+r.id.split('/').at(-1)}>Record {r.position} in Shopify</s-link>)}
 </>)}
 {report&&section(translate('yy15'),<><s-text type="strong">{labels[report.state]}</s-text><ModuleTable rows={report.modules}/>{report.current&&<s-text>Page {report.current.page} · {report.current.pageProcessed}/{report.current.pageTotal}</s-text>}{report.modules.flatMap(m=>(m.exceptions||[]).slice(0,10).map((r,i)=><s-text key={m.entity+i}>{storeModules[m.entity]} · {r.handle||('Page '+(r.page||1)+', record '+(r.position||'?'))}: {r.reason||'Review'}</s-text>))}</>)}
 {part&&section(targeted?'CSV export':translate('z3n'),<>{!targeted&&<><s-text>{storeModules[part.entity]} · Page {part.page} · Part {part.part}/{part.parts} · {part.records} records</s-text><s-banner>{translate('z3o')}</s-banner></>}{csv(translate('q1o'),part.csv,'storeclone-'+part.entity+'-page-'+part.page+(targeted?'':'-part-'+part.part)+'.csv')}{part.manifest&&csv(translate('y39'),part.manifest,'storeclone-review-manifest-'+part.page+(targeted?'':'-'+part.part)+'.csv',translate('y39'))}{targeted?button(translate('q1p'),()=>setPart(null)):<s-button variant="primary" onClick={()=>endExport(true)}>{translate('z3p')}</s-button>}</>)}
 {busy==='run'?section('Controls',<><s-button onClick={pause}>{translate('z3q')}</s-button><s-text>{!targeted&&status&&status+' · '}{translate('q1s')}</s-text></>):section('Results',<>{report&&button(showReport?'Hide report':translate('z2v'),()=>setShowReport(x=>!x))}{showReport&&report&&csv(translate('q18'),exportCsv(reportRows(report)))}{button(translate('q1q'),reset,false,true)}{!nativeAction&&<><s-link href="/additional">{translate('z3r')}</s-link><s-link href="/migrations">{translate('z3s')}</s-link></>}</>)}</>}
 </>;
 if(nativeAction)return <s-admin-action heading={translate('z28')}><s-stack gap="base">{nativeControls&&<s-stack direction="inline" gap="small">
  <s-button disabled={!!busy||disabled} onClick={nativeControls.open}>Customer migration</s-button>
  <s-button disabled={!!busy||disabled} onClick={nativeControls.openOrderPilot}>Historical order pilot</s-button>
  <s-button disabled={!!busy} onClick={nativeControls.openCatalogRecovery}>Catalog recovery</s-button>
  <s-button disabled={!!busy} onClick={nativeControls.openHistory}>{translate('z25')}</s-button>
 </s-stack>}{content}</s-stack><s-button slot="secondary-actions" onClick={()=>{pause();globalThis.shopify.close()}}>Close</s-button></s-admin-action>;
 return <s-page heading={targeted?translate('z28'):cutover?translate('z29'):incremental?translate('z2a'):translate('z2b')} inlineSize="large">{content}</s-page>;
}
