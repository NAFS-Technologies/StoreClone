import {render} from 'preact';
import {useEffect,useMemo,useRef,useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {prepareMissingCustomerCsv} from '../../app-home/src/customer-bulk.js';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {csvDownloadUrl} from '../../app-home/src/workspace.js';
import {prepareCustomerAuditCsv,readCustomerAuditPage} from './customer-audit.js';
import {prepareBangladeshPostcodeCoverage} from './postcode-audit.js';

export default async()=>render(<CustomerAudit/>,document.body);

function CustomerAudit(){
 const [source,setSource]=useState('');
 const [session,setSession]=useState(null);
 const [connection,setConnection]=useState(null);
 const [scope,setScope]=useState('all');
 const [page,setPage]=useState('1');
 const [demo,setDemo]=useState(false);
 const [preview,setPreview]=useState(null);
 const [excluded,setExcluded]=useState(new Set());
 const [report,setReport]=useState(null);
 const [part,setPart]=useState(0);
 const [ownershipPart,setOwnershipPart]=useState(0);
 const [busy,setBusy]=useState(false);
 const [progress,setProgress]=useState('');
 const [error,setError]=useState('');
 const active=useRef(true);
 const stop=useRef(false);
 const running=useRef(false);
 const pageMode=scope==='page',detailMode=scope==='page-details',missingMode=scope==='missing',postcodeMode=scope==='postcodes',pageNumber=Number(page);
 const pageScoped=pageMode||detailMode;
 const validPage=Number.isSafeInteger(pageNumber)&&pageNumber>=1&&pageNumber<=10000;
 const districtBackfill=report?.districtBackfill;
 const file=report?.files?.[part];
 const ownership=scope==='all'?report?.shopifyOwnership:null;
 const ownershipFile=ownership?.files?.[ownershipPart];
 const href=useMemo(()=>file?csvDownloadUrl(file.csv):'', [file]);
 const ownershipHref=useMemo(()=>ownershipFile?csvDownloadUrl(ownershipFile.csv):'', [ownershipFile]);
 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;stop.current=true};
 },[]);

 function resetReport(){
  setReport(null);
  setPreview(null);
  setPart(0);
  setOwnershipPart(0);
  setExcluded(new Set());
  setError('');
 }

 async function audit(){
  if(!connection||running.current||pageScoped&&!validPage)return;
  running.current=true;
  stop.current=false;
  setBusy(true);
  resetReport();
  setProgress('Reading customer records…');
  try{
   const options={
    stop:()=>stop.current,
    progress:(done,total)=>{if(active.current)setProgress(`${done} of ${total} customers checked`)},
    sourceProgress:(done,total)=>{if(active.current)setProgress(`${done} of ${total} WooCommerce customers read`)},
   };
   if(pageMode){
    const next=await readCustomerAuditPage(connection,{...options,page:pageNumber,demo});
    if(active.current&&!stop.current)setPreview(next);
   }else{
    const prepare=missingMode?prepareMissingCustomerCsv:postcodeMode?prepareBangladeshPostcodeCoverage:prepareCustomerAuditCsv;
    const next=await prepare(connection,detailMode?{...options,page:pageNumber}:scope==='all'?{...options,includeShopifyOwnership:true}:options);
    if(active.current&&!stop.current)setReport(next);
   }
  }catch(cause){
   if(active.current&&!stop.current)setError(cause instanceof Error?cause.message:'The customer audit could not finish.');
  }finally{
   running.current=false;
   if(active.current)setBusy(false);
  }
 }

 function choose(index,include){
  setExcluded(current=>{
   const next=new Set(current);
   if(include)next.delete(index);
   else next.add(index);
   return next;
  });
  setReport(null);
 }

 function prepareSelection(){
  if(!preview||running.current)return;
  const rows=preview.records.filter((_,index)=>!excluded.has(index));
  if(!rows.length)return;
  const file={name:`storeclone-customers_audit-page-${preview.page}.csv`,rows:rows.length,csv:exportCsv(rows)};
  setReport({files:[file]});
 }

 return <s-admin-action heading="StoreClone customer audit">
  <s-stack gap="base">
   <s-paragraph>{missingMode?'Prepare an import CSV for customers missing from this store. The CSV contains customer names and contact details.':postcodeMode?'Count postcodes in WooCommerce billing and shipping addresses for Bangladesh.':'Compare WooCommerce customer fields with this Shopify store. The CSV contains source hashes and match statuses.'}</s-paragraph>
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {!connection?<WooConnect disabled={busy} source={source} setSource={setSource} session={session} setSession={setSession} onConnect={setConnection}/>:<>
    <s-text>Source {connection.url}</s-text>
    <s-select label="Audit scope" value={scope} disabled={busy} onChange={event=>{setScope(event.currentTarget.value);resetReport()}}>
     <s-option value="all">All customers</s-option>
     <s-option value="page">Source page</s-option>
     <s-option value="page-details">Source page with address details</s-option>
     <s-option value="missing">Missing customers</s-option>
     <s-option value="postcodes">Bangladesh postcode coverage</s-option>
    </s-select>
    {pageScoped&&<>
     <s-number-field label="Source page" value={page} min={1} max={10000} disabled={busy} onInput={event=>{setPage(event.currentTarget.value);resetReport()}}/>
     {pageMode&&<s-checkbox label="Sample five records" checked={demo} disabled={busy} onChange={event=>{setDemo(event.currentTarget.checked);resetReport()}}/>}
    </>}
    {busy&&<s-text>{progress}</s-text>}
    {preview&&<>
     <s-text>Page {preview.page} of {preview.pages||1} · {preview.total} source records</s-text>
     <s-text>{preview.records.length-excluded.size} selected</s-text>
     {preview.records.map((record,index)=><s-checkbox key={record.source_customer_hash}
      label={`Record ${index+1} · ${record.match}`} checked={!excluded.has(index)}
      onChange={event=>choose(index,event.currentTarget.checked)}/>)}
     <s-button disabled={busy} onClick={audit}>Scan source page</s-button>
    </>}
    {report&&<>
     {report.groups&&<>
      <s-text>{report.sourceCustomers} WooCommerce customers checked</s-text>
      {Object.entries({dhaka:'Dhaka',outside:'Other known districts',unknown:'District unknown'}).map(([key,label])=>{
       const group=report.groups[key];
       return <s-text key={key}>{label} · {group.addresses} address records · {group.fourDigit} four-digit postcodes · {group.missing} missing · {group.invalid} other formats</s-text>;
      })}
      <s-text>Postcodes shared by Dhaka and other known districts · {report.overlap.postcodes}</s-text>
      <s-text>Address records with shared postcodes · Dhaka {report.overlap.dhakaAddresses} · Other known districts {report.overlap.outsideAddresses}</s-text>
     </>}
     {report.counts&&<>
      {report.scope?<>
       <s-text>Page {report.scope.page} of {report.scope.pages} · {report.counts.source} of {report.scope.sourcePopulation} WooCommerce customers · {report.counts.destination} in Shopify</s-text>
       <s-text>Source identity conflicts are checked within this page.</s-text>
      </>:<s-text>{report.counts.source} source · {report.counts.destination} in Shopify</s-text>}
      {missingMode?<>
       <s-text>{report.counts.eligible} ready · {report.counts.existing} existing</s-text>
       <s-text>{report.counts.conflicts} identity conflicts · {report.counts.multipleAddresses} with multiple addresses · {report.counts.invalid} unsupported</s-text>
       {report.eligibility&&<>
        <s-text>{report.eligibility.nativeEligible} missing customers pass StoreClone’s direct import prechecks.</s-text>
        <s-text>{report.eligibility.districtHold} have a Bangladesh district Shopify cannot preserve on a customer address · {report.eligibility.normalizationHold} have unsupported contact or address data</s-text>
        {!!report.eligibility.districtMetadataEligible&&<s-text>{report.eligibility.districtMetadataEligible} pass prechecks for Keep Bangladesh district metadata in Additional data → Customers.</s-text>}
        {!!report.eligibility.csvOnly.addressRecipient&&<s-text>{report.eligibility.csvOnly.addressRecipient} need direct import to preserve the address recipient’s name.</s-text>}
       </>}
      </>:<s-text>{report.counts.matched} matched · {report.counts.missing} missing · {report.counts.review} review</s-text>}
     </>}
     {districtBackfill&&Object.values(districtBackfill).some(Boolean)&&<s-stack gap="small">
      <s-text type="strong">{report.scope?'District address checks':'District metadata preview'}</s-text>
      {report.scope?<s-text>Matched district-free address and missing metadata · {districtBackfill.binding_verified}</s-text>:
       <s-text>Customers eligible for district metadata · {districtBackfill.eligible}</s-text>}
      {!!districtBackfill.address_missing&&<s-text>{districtBackfill.address_missing} lack an exact address match</s-text>}
      {!!districtBackfill.address_review&&<s-text>{districtBackfill.address_review} have ambiguous address matches</s-text>}
      {!!districtBackfill.metadata_present&&<s-text>{districtBackfill.metadata_present} have existing metadata to review</s-text>}
      {!!districtBackfill.metadata_unverified&&<s-text>{districtBackfill.metadata_unverified} have unverified metadata</s-text>}
     </s-stack>}
     {file&&<>
      {report.files.length>1&&<s-select label={missingMode?'Customer CSV file':'Audit CSV file'} value={String(part)} onChange={event=>setPart(Number(event.currentTarget.value))}>
       {report.files.map((row,index)=><s-option key={row.name} value={String(index)}>File {index+1} · {row.rows} customers</s-option>)}
      </s-select>}
      <s-button href={href} download={file.name}>{missingMode?'Download customer CSV':'Download audit CSV'}</s-button>
     </>}
     {ownership&&<s-section heading="Shopify customer ownership">
      <s-stack gap="small">
       <s-text>{ownership.counts.sourceLink} source links · {ownership.counts.registrationEmail} registration email matches · {ownership.counts.review} need review · {ownership.counts.noSourceMatch} no source match</s-text>
       {!!ownership.unidentifiedProfiles&&<s-text>{ownership.unidentifiedProfiles} Shopify profiles have no usable identity. Unmatched WooCommerce customers also need review.</s-text>}
       {ownershipFile&&<>
        <s-text>The CSV lists hashed identities and ownership results only.</s-text>
        {ownership.files.length>1&&<s-select label="Shopify ownership CSV file" value={String(ownershipPart)} onChange={event=>setOwnershipPart(Number(event.currentTarget.value))}>
         {ownership.files.map((row,index)=><s-option key={row.name} value={String(index)}>File {index+1} · {row.rows} customers</s-option>)}
        </s-select>}
        <s-button href={ownershipHref} download={ownershipFile.name}>Download Shopify ownership CSV</s-button>
       </>}
      </s-stack>
     </s-section>}
    </>}
   </>}
  </s-stack>
  {connection&&(preview?<s-button slot="primary-action" variant="primary"
    disabled={excluded.size>=preview.records.length||!!report} onClick={prepareSelection}>Prepare selected CSV</s-button>:
    <s-button slot="primary-action" variant="primary" disabled={busy||pageScoped&&!validPage}
      loading={busy} onClick={audit}>{pageMode?'Scan source page':detailMode?'Audit source page addresses':missingMode?'Prepare missing customer CSV':postcodeMode?'Check postcode coverage':'Audit all customers'}</s-button>)}
  <s-button slot="secondary-actions" onClick={()=>{stop.current=true;globalThis.shopify.close()}}>Close</s-button>
 </s-admin-action>;
}
