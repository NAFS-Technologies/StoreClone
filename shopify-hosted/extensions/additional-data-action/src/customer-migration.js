import {adminQuery} from '../../app-home/src/admin.js';
import {executeAdditional, pageCheck, readCustomerResumeOwner, readHistoryLock, scanAdditional, sourcePage, sourcePageFingerprint} from '../../app-home/src/additional.js';
import {readAppField} from '../../app-home/src/app-storage.js';
import {PROOF_KEY, commitCustomerProof, newCustomerProof, startCustomerProof, validateCustomerProof,
  verifyCommittedCustomerProof, verifyCustomerCoverage, verifyPartialCustomerProof} from '../../app-home/src/customer-resume-proof.js';
import {translate} from '../../app-home/src/i18n.js';
import {compactReport, previousRunSummaries, readRunLedger} from '../../app-home/src/run-ledger.js';
import {readState, unfinished} from '../../app-home/src/state.js';
import {fingerprint, sameJson, utf8} from '../../app-home/src/values.js';
import {connection} from '../../app-home/src/woo.js';
import {CUSTOMER_COHORT_VERSION,pinCustomerCohort,recheckCustomerCohort} from './customer-cohort.js';

const MODE = 'native-customer-v1', RUN = 'full_run_v2', HISTORY = 'history_pending_v1';
const PAGE = 100, LEASE = 30 * 60_000, HEARTBEAT = LEASE/3, MAX_PROOF = 128 * 1024;
const ongoing = new Set(['running','paused','interrupted']);
const previews = new WeakMap();
const held = () => Error('The saved customer migration evidence did not match current records.');
const missingPin = () => Error('Close the saved customer run before starting a migration with a pinned source cohort.');
const checkStop = stop => { if (stop()) throw Error('Customer migration paused.'); };
const stages = paired => paired ? ['customer_merge','customers'] : ['customers'];
const optionsFor = (entity,config) => ({...(config.paired ? {pairedCustomers:true} : {}),
  ...(entity==='customers' && config.preserveCustomerDistricts ? {preserveCustomerDistricts:true} : {})});

export const customerReviewLabels = {
  unsupported_address_country:'Unsupported address country',
  unusable_contact:'No usable email or phone',
  unsupported_source_data:'Unsupported source contact or address',
  identity_conflict_or_unavailable:'Identity conflict or protected fields unavailable',
  phone_identity_conflict:'Phone matches a different identity',
  email_unverified:'Exact email could not be verified',
  incomplete_address_lookup:'Shopify address lookup incomplete',
  source_or_native_address_review:'Source fields or native address need review',
  profile_or_native_address_review:'Shopify profile or native address needs review',
  district_metadata_native_review:'District metadata verified. Native address needs review',
  other_review:'Other customer review',
};
const reviewIssueKeys = {
  z56:'unsupported_address_country', z57:'unusable_contact', zz:'identity_conflict_or_unavailable',
  zq:'phone_identity_conflict', z6x:'email_unverified', z6w:'incomplete_address_lookup', bd2:'district_metadata_native_review',
};

function summarizePreview(plans) {
  const knownIssues=new Map(Object.entries(reviewIssueKeys).map(([key,reason])=>[translate(key),reason]));
  const fieldIssue=translate('z73'), reviewPositions=[];
  const counts=plans.map(({entity,total,records})=>{
    const groups=new Map(), positions=new Set();
    reviewPositions.push(positions);
    let eligible=0, skipped=0;
    for(const row of records){
      if(row.issue){
        let reason=knownIssues.get(row.issue)??'other_review';
        if(row.issue===fieldIssue)reason=entity==='customer_merge'?'source_or_native_address_review':
          row.payload?'profile_or_native_address_review':'unsupported_source_data';
        groups.set(reason,(groups.get(reason)??0)+1);
        positions.add(row.position);
      }else if(row.skip)skipped++;
      else if(row.payload)eligible++;
    }
    const reviewReasons=Object.fromEntries(Object.keys(customerReviewLabels).filter(reason=>groups.has(reason)).map(reason=>[reason,groups.get(reason)]));
    return {entity,total,previewed:records.length,eligible,skipped,review:positions.size,reviewReasons};
  });
  if(reviewPositions.length===1)return {counts};
  const [matching,importing]=reviewPositions;
  const both=[...matching].filter(position=>importing.has(position)).length;
  return {counts,reviewOverlap:{both,matchOnly:matching.size-both,importOnly:importing.size-both}};
}

function savedConfig(value,allowClosed=false) {
  if (value?.mode!==MODE || !ongoing.has(value.report.state) && !(allowClosed && value.report.state==='review')) return null;
  const selected = value.settings?.selected;
  const paired = selected?.includes('customer_merge') === true;
  if (!sameJson(selected,stages(paired)) || value.report.demo || value.settings.demo ||
      !sameJson(value.report.modules.map(row=>row.entity),selected)) throw held();
  return {paired,preserveCustomerDistricts:value.settings.preserveCustomerDistricts===true};
}

export async function readCustomerMigration(query=adminQuery) {
  const {value,ownerId} = await readRunLedger(query), config=savedConfig(value,true);
  if (!config) return null;
  const summary=activePage(value.report);
  let current, hasCursor=false;
  if (summary) {
    const {cursor,ownerId:historyOwner}=await readHistoryLock(query), {entity,nextPage:page}=summary;
    const total=Math.min(PAGE,Math.max(0,summary.total-(page-1)*PAGE));
    const expected=await startCustomerProof(value.id,entity,page,summary.pageFingerprint);
    const mask=cursor?.customerProof?.kinds, kinds=entity==='customer_merge'?'rssc':'rrsc';
    hasCursor=historyOwner===ownerId && await sameCursor(cursor,summary,value.id);
    if (hasCursor && cursor.customerProof?.source===expected.source && typeof mask==='string' && /^[0-3]{0,100}$/.test(mask) &&
        cursor.outcomes===[...mask].map(kind=>kinds[kind]).join('') && mask.length<=total) {
      current={entity,page,done:mask.length,total,phase:'execute'};
    }
  }
  const closed=value.report.state==='review';
  if (closed && !hasCursor) return null;
  const needsClose=closed || value.customerCohort?.version!==CUSTOMER_COHORT_VERSION;
  return {runId:value.id,origin:value.report.origin,destination:value.report.destination,
    ...config,report:value.report,...(current?{current}:{}),...(needsClose?{needsClose:true}:{})};
}

function fitProof(total,paired) {
  // Every full page carries two 43-character digests and a 36-character packed outcome string.
  const pageBytes = JSON.stringify([PAGE,'a'.repeat(43),'a'.repeat(36),'a'.repeat(43)]).length+1;
  if (100 + Math.max(1,Math.ceil(total/PAGE))*stages(paired).length*pageBytes > MAX_PROOF) {
    throw Error('This customer migration is too large to checkpoint safely.');
  }
}

async function scan(conn,entity,page,config,{query,fetcher,stop,conflicts,sourceIds},scope={}) {
  checkStop(stop);
  const result=await scanAdditional(conn,{entity,page,authorized:true,stop,options:optionsFor(entity,config),...scope},query,fetcher);
  checkStop(stop);
  // The scoped reader verifies the same ordered IDs and contact keys before exposing this page.
  const offset=(page-1)*PAGE;
  const expected=Math.min(PAGE,sourceIds.length-offset);
  if(result.records.length!==expected||result.records.some((row,index)=>row.position!==index+1))throw held();
  for(const row of result.records){
    if(!conflicts.has(sourceIds[offset+row.position-1]))continue;
    row.issue=translate('zz');
    delete row.payload;
    delete row.skip;
  }
  return result;
}

function assertPlan(plan,target) {
  if (plan.shop.myshopifyDomain!==target.domain || plan.shop.currencyCode!==target.currency) throw held();
}

export async function previewCustomerMigration(conn, {
  paired=false,preserveCustomerDistricts=false,resume=false,query=adminQuery,fetcher=fetch,stop=()=>false,cohortProgress=()=>{},onCohortRetry,
}={}) {
  conn=connection(conn?.url,conn?.key,conn?.secret);
  const snapshot=await readRunLedger(query), saved=savedConfig(snapshot.value);
  if (resume && (!saved || snapshot.value.report.origin!==conn.url)) throw held();
  if (resume && snapshot.value.customerCohort?.version!==CUSTOMER_COHORT_VERSION) throw missingPin();
  if (!resume && ongoing.has(snapshot.value?.report.state)) throw Error('Finish or close the current migration before starting another.');
  const config=resume ? saved : {paired:paired===true,preserveCustomerDistricts:preserveCustomerDistricts===true};
  const sourceOptions={fetcher,stop,progress:cohortProgress,onRetry:onCohortRetry};
  const cohort=resume ? await recheckCustomerCohort(conn,snapshot.value.customerCohort,sourceOptions) : await pinCustomerCohort(conn,sourceOptions);
  const transport={...cohort,query,stop};
  fitProof(cohort.pin.total,config.paired);
  const plans=[];
  for (const entity of stages(config.paired)) plans.push(await scan(conn,entity,1,config,transport,{crossCheck:true,expectedTotal:cohort.pin.total}));
  const first=plans[0], target={domain:first.shop.myshopifyDomain,currency:first.shop.currencyCode};
  for (const plan of plans) {
    assertPlan(plan,target);
    if (plan.total!==first.total || plan.sourceFingerprint!==first.sourceFingerprint) throw held();
  }
  const preview={origin:conn.url,target,...summarizePreview(plans),contactOverlapCount:cohort.conflicts.size,resume:resume===true,...config};
  previews.set(preview,{...structuredClone(preview),ownerId:snapshot.ownerId,runId:resume?snapshot.value.id:null,
    first:first.sourceFingerprint,customerCohort:cohort.pin});
  return preview;
}

async function putFields(query,ownerId,items) {
  const fields=items.map(item=>({ownerId,namespace:'storeclone',type:'json',...item}));
  const {metafieldsSet:result}=await query('mutation WriteAppField($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code field message}}}',{fields});
  const values=result?.metafields;
  if (result?.userErrors?.length || values?.length!==fields.length || values.some(row=>typeof row?.compareDigest!=='string')) throw held();
  return values.map(row=>row.compareDigest);
}

function runValue(record) {
  const value=JSON.stringify(record);
  if (utf8(value).byteLength>95_000 || /(?:ck_|cs_)[a-f0-9]{40}/i.test(value)) throw held();
  return value;
}

function historyItem(lock,cursor) {
  return {key:HISTORY,compareDigest:lock.compareDigest,
    value:JSON.stringify({pending:null,recent:lock.recent,cursor,...(lock.orderAt?{orderAt:lock.orderAt}:{})})};
}

function activePage(report) {
  const pages=report.modules.filter(row=>row.pageFingerprint!==undefined);
  if (pages.length>1) throw held();
  return pages[0];
}

async function sameCursor(cursor,summary,runId) {
  return !!(cursor && summary && cursor.key===await fingerprint([runId,summary.entity,summary.nextPage]));
}

async function inspectCursor(lock,record) {
  if (lock.pending) throw Error('Reconcile the previous uncertain write before resuming customer migration.');
  const active=activePage(record.report);
  if (active) {
    if (!lock.cursor?.customerProof || !await sameCursor(lock.cursor,active,record.id)) throw held();
  } else if (lock.cursor) throw held();
  return active;
}

export async function closeCustomerMigration(runId,{confirmed=false,query=adminQuery,now=Date.now()}={}) {
  if (confirmed!==true) throw Error('Confirm closing the saved customer migration first.');
  const snapshot=await readRunLedger(query), prior=snapshot.value;
  if (!savedConfig(prior,true) || prior.id!==runId) throw held();
  if (prior.lease && now-prior.lease.updated<LEASE) throw Error('The customer migration is running in another session.');
  const lock=await readHistoryLock(query), current=activePage(prior.report);
  if (lock.ownerId!==snapshot.ownerId || lock.pending) throw Error('Reconcile the previous uncertain write before closing customer migration.');
  if (lock.cursor && !await sameCursor(lock.cursor,current,runId)) throw held();
  if (prior.report.state==='review' && !lock.cursor) return prior.report;
  const report=prior.report.state==='review' ? prior.report : compactReport({...prior.report,state:'review',finishedAt:new Date(now).toISOString()});
  await putFields(query,snapshot.ownerId,[{key:RUN,compareDigest:snapshot.digest,value:runValue({...prior,lease:null,report})},historyItem(lock,null)]);
  return report;
}

async function openNative(query, preview, stop) {
  const snapshot=await readRunLedger(query), prior=snapshot.value, now=Date.now();
  if (snapshot.ownerId!==preview.ownerId || prior?.lease && now-prior.lease.updated<LEASE) throw held();
  if (unfinished((await readState(query)).value.active)) throw Error('Finish or reconcile the current catalog migration first.');
  const proofField=await readAppField(query,PROOF_KEY,'z4r');
  const history=await readHistoryLock(query);
  if (proofField.id!==snapshot.ownerId || history.ownerId!==snapshot.ownerId || history.pending) throw held();
  const signature=await fingerprint([MODE,preview.origin,preview.target,preview.paired,preview.preserveCustomerDistricts,preview.customerCohort,
    preview.counts.map(row=>[row.entity,row.total])]);
  let record, data;
  const lease={id:crypto.randomUUID(),updated:now};
  if (preview.resume) {
    if (!savedConfig(prior) || prior.id!==preview.runId || prior.fingerprint!==signature || !proofField.metafield ||
        !sameJson(prior.customerCohort,preview.customerCohort)) throw held();
    try { data=JSON.parse(proofField.metafield.value); }
    catch { throw held(); }
    validateCustomerProof(data,prior.id);
    await inspectCursor(history,prior);
    await verifyCustomerCoverage(data,prior.id,prior.report,history.cursor);
    record={...prior,lease,report:{...prior.report,state:'running'}};
  } else {
    if (ongoing.has(prior?.report.state)) throw held();
    if (prior?.mode===MODE && await sameCursor(history.cursor,activePage(prior.report),prior.id)) {
      throw Error('Close the saved customer checkpoint before starting a new migration.');
    }
    const id=crypto.randomUUID();
    data=newCustomerProof(id);
    record={version:2,mode:MODE,id,fingerprint:signature,customerCohort:preview.customerCohort,lease,settings:{selected:stages(preview.paired),
      preserveCustomerDistricts:preview.preserveCustomerDistricts},
      report:{origin:preview.origin,destination:preview.target.domain,startedAt:new Date(now).toISOString(),demo:false,state:'running',
        modules:preview.counts.map(({entity,total})=>({entity,total,state:'pending',nextPage:1,exceptions:[]}))},
      watermarks:prior?.report.origin===preview.origin ? prior.watermarks||{} : {},history:previousRunSummaries(prior)};
  }
  let runDigest=snapshot.digest, proofDigest=proofField.metafield?.compareDigest??null, failed=false;
  const report=compactReport(record.report);
  async function checkpoint({finish=false,lock,cursor}={}) {
    record.report=compactReport(report);
    record.lease=finish ? null : {...lease,updated:Date.now()};
    const items=[{key:RUN,compareDigest:runDigest,value:runValue(record)},
      {key:PROOF_KEY,compareDigest:proofDigest,value:validateCustomerProof(data,record.id)}];
    if (lock) {
      if (lock.ownerId!==snapshot.ownerId || lock.pending) throw held();
      items.push(historyItem(lock,cursor));
    }
    try { [runDigest,proofDigest]=await putFields(query,snapshot.ownerId,items); }
    catch (error) { failed=true; throw error; }
  }
  async function heartbeat() {
    if (failed) throw held();
    if (Date.now()-record.lease.updated>=HEARTBEAT) await checkpoint();
  }
  async function beforeMutation() {
    checkStop(stop);
    const live=await readRunLedger(query);
    if (live.ownerId!==snapshot.ownerId || live.digest!==runDigest || live.value?.lease?.id!==lease.id ||
        Date.now()-live.value.lease.updated>=LEASE) throw held();
    await heartbeat();
    checkStop(stop);
  }
  checkStop(stop);
  const cursor=preview.resume ? history.cursor : null;
  await checkpoint({lock:history,cursor});
  return {id:record.id,report,cursor,checkpoint,heartbeat,beforeMutation,get failed(){return failed;},
    get proof(){return data;},set proof(proof){data=proof;}};
}

async function verifySaved(conn,job,preview,transport,progress) {
  const {report,proof,cursor}=job, current=activePage(report);
  const end=Math.max(proof.stages[0].length,proof.stages[1].length,current?.nextPage||0);
  let previousLastId;
  for (let page=1;page<=end;page++) {
    const customers=await scan(conn,'customers',page,preview,transport,{expectedTotal:preview.counts[0].total,previousLastId});
    assertPlan(customers,preview.target);
    previousLastId=customers.lastSourceId;
    const partial=current?.nextPage===page ? cursor : null;
    if (partial && current.pageFingerprint!==customers.sourceFingerprint) throw held();
    await verifyPage(conn,proof,customers,preview,transport,partial,current?.entity);
    await job.heartbeat();
    progress({report:structuredClone(report),current:{entity:current?.entity??'customers',page,done:page,total:end,phase:'verify'}});
  }
}

async function verifyPage(conn,proof,customers,preview,transport,partial,entity) {
  const {page}=customers;
  const completedMerge=proof.stages[0][page-1];
  let merge;
  if (completedMerge || partial && entity==='customer_merge') {
    merge=await scan(conn,'customer_merge',page,preview,transport,{expectedTotal:customers.total});
    assertPlan(merge,preview.target);
    if (merge.sourceFingerprint!==customers.sourceFingerprint) throw held();
  }
  const resolve=(row,stage,kind)=>{
    checkStop(transport.stop);
    const plan=stage==='customers' ? customers : merge;
    return readCustomerResumeOwner(plan,plan.records[row.position-1],kind,{...transport,customerRow:customers.records[row.position-1]});
  };
  const owners=await verifyCommittedCustomerProof(proof,page,customers,resolve,entity==='customers' ? partial : null);
  if (partial && entity==='customer_merge') await verifyPartialCustomerProof(proof.runId,entity,page,merge,partial,resolve);
  return owners;
}

async function previousId(conn,summary,transport) {
  if (summary.nextPage<=1) return undefined;
  const page=summary.nextPage-1, source=await sourcePage(conn,summary.entity,page,transport.fetcher);
  if (pageCheck(source,page).total!==summary.total || await sourcePageFingerprint(summary.entity,source.body)!==summary.previousPageFingerprint) throw held();
  return source.body.at(-1)?.id;
}

export async function executeCustomerMigration(preview,conn,{
  confirmed=false,query=adminQuery,fetcher=fetch,stop=()=>false,progress=()=>{},cohortProgress=()=>{},onCohortRetry,
}={}) {
  const approved=previews.get(preview);
  if (confirmed!==true || !approved || conn?.url!==approved.origin) throw Error('Confirm the current customer migration preview first.');
  conn=connection(conn?.url,conn?.key,conn?.secret);
  previews.delete(preview);
  const cohort=await recheckCustomerCohort(conn,approved.customerCohort,{fetcher,stop,progress:cohortProgress,onRetry:onCohortRetry});
  const transport={...cohort,query,stop};
  const first=await scan(conn,approved.counts[0].entity,1,approved,transport,{expectedTotal:approved.counts[0].total});
  assertPlan(first,approved.target);
  if (first.sourceFingerprint!==approved.first) throw held();
  const job=await openNative(query,approved,stop), {report,id}=job;
  let summary, checkpointFailed=false;
  async function checkpointPage(lock,cursor) {
    try { await job.checkpoint({lock,cursor}); }
    catch (error) { checkpointFailed=true; throw error; }
  }
  try {
    const history=await readHistoryLock(query);
    if (history.ownerId!==approved.ownerId || history.pending || !sameJson(history.cursor,job.cursor)) throw held();
    if (approved.resume) await verifySaved(conn,job,approved,transport,progress);
    for (summary of report.modules) {
      if (summary.state==='complete' || summary.state==='review') continue;
      summary.state='running';
      for (;summary.nextPage<=Math.max(1,Math.ceil(summary.total/PAGE));) {
        checkStop(stop);
        const page=summary.nextPage;
        const plan=await scan(conn,summary.entity,page,approved,transport,{expectedTotal:summary.total,
          previousLastId:await previousId(conn,summary,transport)});
        assertPlan(plan,approved.target);
        if (summary.pageFingerprint && summary.pageFingerprint!==plan.sourceFingerprint) throw held();
        const resumeKey=await fingerprint([id,summary.entity,page]);
        let lock=await readHistoryLock(query);
        if (summary.pageFingerprint) {
          if (lock.cursor?.key!==resumeKey || !lock.cursor.customerProof || lock.pending) throw held();
        } else {
          if (lock.pending || lock.cursor) throw held();
          const signature=await fingerprint(plan.records.map(row=>[row.position,row.token,row.revision||'']));
          const customerProof=await startCustomerProof(id,summary.entity,page,plan.sourceFingerprint);
          summary.pageFingerprint=plan.sourceFingerprint;
          await checkpointPage(lock,{key:resumeKey,fingerprint:signature,outcomes:'',customerProof});
        }
        let pairedCustomerOwners;
        if (approved.paired && summary.entity==='customers') {
          pairedCustomerOwners=await verifyPage(conn,job.proof,plan,approved,transport,lock.cursor?.key===resumeKey ? lock.cursor : null,'customers');
          if (!pairedCustomerOwners) throw held();
        }
        const results=await executeAdditional({...plan,pairedCustomerOwners,beforeAdditionalMutation:job.beforeMutation,
          settledCustomerWitness:{runId:id,requireExistingCursor:true}},
          {...transport,sourceConnection:conn,confirmed:true,resumeKey,progress:rows=>progress({report:structuredClone(report),
            current:{entity:summary.entity,page,done:rows.length,total:plan.records.length,phase:'execute'}})});
        lock=await readHistoryLock(query);
        if (results.length!==plan.records.length || lock.pending) {
          if (stop() && !lock.pending) checkStop(stop);
          throw held();
        }
        const cursor=lock.cursor;
        if (cursor?.key!==resumeKey || !cursor.customerProof || cursor.outcomes.length!==plan.records.length) throw held();
        job.proof=commitCustomerProof(job.proof,summary.entity,page,cursor.customerProof,plan.records.length);
        for (const row of results) {
          summary.processed++;
          summary[row.status]++;
          if (row.status==='review') summary.exceptions.push({page,position:row.position,reason:row.reason});
        }
        if (summary.exceptions.length>25) {
          summary.omittedExceptions+=summary.exceptions.length-25;
          summary.exceptions.length=25;
        }
        summary.previousPageFingerprint=plan.sourceFingerprint;
        delete summary.pageFingerprint;
        summary.nextPage++;
        await checkpointPage(lock,null);
        progress({report:structuredClone(report)});
      }
      summary.state=summary.review ? 'review' : 'complete';
    }
    report.state=report.modules.some(row=>row.review) ? 'review' : 'complete';
  } catch (cause) {
    if (checkpointFailed || job.failed) throw held();
    const paused=stop() && cause.message==='Customer migration paused.';
    report.state=paused ? 'paused' : 'interrupted';
    if (summary?.state==='running') summary.state=report.state;
    report.finishedAt=new Date().toISOString();
    await job.checkpoint({finish:true});
    if (!paused) throw held();
    return report;
  }
  report.finishedAt=new Date().toISOString();
  await job.checkpoint({finish:true});
  return report;
}
