import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceWatermarks,fingerprint,openRunLedger,previewFingerprint,readRunLedger,savedChangeWindow,previousRunSummaries,cutoverReady} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {normalizeCustomer,normalizedPhone} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {readRoute} from '../shopify-hosted/extensions/app-home/src/workspace.js';
import {sourcePage,sourceWindow} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
const start='2026-01-01T00:00:00.000Z',end='2026-01-02T00:00:00.000Z',later='2026-01-03T00:00:00.000Z',origin='https://source.example.com';
const module={entity:'orders',state:'complete',processed:10,total:10,review:0,auditMissing:0};
const report={origin,startedAt:start,state:'complete',modules:[module]};
const orderMark=at=>({at,scope:'3',reconciliation:'7'});
test('incremental checkpoints advance only fully reconciled contiguous source windows',()=>{
 assert.deepEqual(advanceWatermarks({},report),{orders:orderMark(start)});
 assert.deepEqual(advanceWatermarks({},report,{modified_after:start,modified_before:end}),{});
 const old={orders:orderMark(start)};
 assert.deepEqual(advanceWatermarks(old,report,{modified_after:start,modified_before:end}),{orders:orderMark(end)});
 assert.deepEqual(advanceWatermarks(old,report,{modified_after:end,modified_before:later}),old);
 for(const r of [{...report,demo:true},{...report,state:'running'},{...report,state:'paused'},{...report,state:'interrupted'},{...report,modules:[{...module,review:1}]},{...report,modules:[{...module,processed:9}]}])assert.deepEqual(advanceWatermarks(old,r,{modified_after:start,modified_before:end}),old);
 const orderAudit={...module,entity:'orders_audit',exported:10,verified:9};
 assert.deepEqual(advanceWatermarks({}, {...report,modules:[orderAudit]}),{});
 assert.deepEqual(advanceWatermarks({}, {...report,modules:[{...orderAudit,verified:10}]}),{orders_audit:orderMark(start)});
 const window={modified_after:start,modified_before:end},audits={...report,startedAt:later,modules:[module,{...orderAudit,verified:10}]};
 assert.deepEqual(advanceWatermarks(old,audits,window,{cutover:true}),{orders:orderMark(end),orders_audit:orderMark(later)});
 assert.deepEqual(advanceWatermarks(old,audits,window,{}),{orders:orderMark(end)});
});
test('cutover can rebaseline a missing or gapped order mark after a complete same-run historical audit',()=>{
 const cutover={cutover:true},window={modified_after:start,modified_before:end};
 const audit={...module,entity:'orders_audit',exported:10,verified:10};
 const finished={...report,startedAt:later,modules:[module,audit]};
 const fresh={orders:orderMark(later),orders_audit:orderMark(later)};
 for(const marks of [{},{orders:'2025-12-30T00:00:00.000Z'},{orders:orderMark('2025-12-31T00:00:00.000Z')}]){
  assert.deepEqual(advanceWatermarks(marks,finished,window,cutover),fresh);
  assert.deepEqual(advanceWatermarks(marks,finished,window),marks);
 }
 const now=Date.parse(later)+60_000;
 assert.deepEqual(savedChangeWindow({report:finished,watermarks:fresh},origin,['orders','orders_audit'],now),{
  modifiedAfter:'2026-01-02T23:55:00.000Z',modifiedBefore:'2026-01-03T00:01:00.000Z',
 });
 for(const source of [
  {...finished,demo:true},{...finished,state:'interrupted'},{...finished,state:'paused'},
  {...finished,modules:[module]},
  ...[{review:1},{auditMissing:1},{processed:9},{verified:9},{state:'review'}].map(changes=>({...finished,modules:[module,{...audit,...changes}]})),
 ]) assert.deepEqual(advanceWatermarks({},source,window,cutover),{});
 assert.deepEqual(advanceWatermarks({}, {...finished,modules:[{...module,processed:9},audit]},window,cutover),{orders_audit:orderMark(later)});
});
test('saved windows require a common same-source checkpoint and overlap five minutes',()=>{
 const ledger={report,watermarks:{orders:orderMark(start),orders_audit:orderMark(end)}};
 assert.deepEqual(savedChangeWindow(ledger,origin,['orders','orders_audit'],Date.parse(later)),{modifiedAfter:'2025-12-31T23:55:00.000Z',modifiedBefore:later});
 assert.deepEqual(savedChangeWindow({report,watermarks:{orders:orderMark(start)}},origin,['orders','orders_audit'],Date.parse(later),{cutover:true}),{modifiedAfter:'2025-12-31T23:55:00.000Z',modifiedBefore:later});
 assert.equal(savedChangeWindow(ledger,'https://other.example.com',['orders'],Date.parse(later)),null);
 assert.equal(savedChangeWindow(ledger,origin,['orders','product_updates'],Date.parse(later)).modifiedBefore,later);
 assert.equal(savedChangeWindow(ledger,origin,['product_updates'],Date.parse(later)),null);
 assert.deepEqual(readRoute('/incremental'),{page:'incremental'});
});
test('readable legacy marks require a fresh baseline before advancing a Woo change window',async()=>{
 const legacy={orders:start,orders_audit:start,product_updates:start};
 const valid={version:2,id:'a'.repeat(24),fingerprint:'b'.repeat(64),lease:null,report:{...report,modules:[{...module,exceptions:[]}]}};
 const read=watermarks=>readRunLedger(async()=>({currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:{value:JSON.stringify({...valid,watermarks}),compareDigest:'digest'}}}));
 const {value}=await read(legacy),now=Date.parse(later),productReport={...report,modules:[{...module,entity:'product_updates'}]};
 assert.deepEqual(value.watermarks,legacy);
 assert.equal(savedChangeWindow(value,origin,['orders'],now),null);
 assert.equal(savedChangeWindow(value,origin,['orders_audit'],now),null);
 assert.equal(savedChangeWindow(value,origin,['product_updates'],now,{}),null);
 const window={modified_after:start,modified_before:end};
 const auditReport={...report,modules:[module,{...module,entity:'orders_audit',exported:10,verified:10}]};
 assert.deepEqual(advanceWatermarks(legacy,auditReport,window),legacy);
 const refreshed=advanceWatermarks(legacy,auditReport,{});
 assert.deepEqual((await read(refreshed)).value.watermarks,refreshed);
 assert.equal(savedChangeWindow({report,watermarks:refreshed},origin,['orders','orders_audit'],now).modifiedBefore,later);
 const olderProof={orders:{...orderMark(start),reconciliation:'4'},orders_audit:{...orderMark(start),reconciliation:'4'}};
 const oldProofLedger=(await read(olderProof)).value;
 assert.deepEqual(oldProofLedger.watermarks,olderProof);
 assert.equal(savedChangeWindow(oldProofLedger,origin,['orders','orders_audit'],now),null);
 assert.deepEqual(advanceWatermarks(legacy,productReport,{modified_after:start,modified_before:end}),legacy);
 const scoped={...refreshed,product_updates:{at:start,scope:'3:111111100:'}};
 assert.deepEqual((await read(scoped)).value.watermarks,scoped);
 assert.equal(savedChangeWindow({report,watermarks:scoped},origin,['product_updates'],now),null);
 assert.equal(savedChangeWindow({report,watermarks:scoped},origin,['orders','product_updates'],now).modifiedBefore,later);
 assert.deepEqual(advanceWatermarks(scoped,productReport,{modified_after:start,modified_before:end}),scoped);
 assert.deepEqual(advanceWatermarks(scoped,{...productReport,startedAt:end}),scoped);
 for(const version of ['1','2','3']){
  const scope=version==='1'?'2':version;
  const oldScope={orders:{at:start,scope},orders_audit:{at:start,scope},product_updates:{at:start,scope:version+':111111100:'}};
  const oldLedger=(await read(oldScope)).value;
  assert.deepEqual(oldLedger.watermarks,oldScope);
  for(const entity of ['orders','orders_audit','product_updates'])assert.equal(savedChangeWindow(oldLedger,origin,[entity],now),null);
  assert.equal(savedChangeWindow({...oldLedger,watermarks:{...oldScope,orders:orderMark(start)}},origin,['orders'],now).modifiedBefore,later);
  assert.deepEqual(advanceWatermarks(oldScope,auditReport,window),oldScope);
  assert.deepEqual(advanceWatermarks(oldScope,auditReport),{...oldScope,orders:orderMark(start),orders_audit:orderMark(start)});
 }
 await assert.rejects(read({...scoped,product_updates:{...scoped.product_updates,scope:'bad-scope'}}));
 await assert.rejects(read({...scoped,orders:{at:start,scope:'bad-scope'}}));
});
for(const reconciliation of ['5','6'])test(`a legacy order run can resume without using its v${reconciliation} watermarks as a complete baseline`,async()=>{
 const watermarks=Object.fromEntries(['orders','orders_audit'].map(key=>[key,{at:start,scope:'3',reconciliation}]));
 const window={modified_after:start,modified_before:end};
 const config={selected:['orders','orders_audit'],window};
 const target={domain:'target.myshopify.com',currency:'BDT'};
 const counts=config.selected.map(entity=>({entity,total:0,windowFingerprint:'c'.repeat(64)}));
 const preview={origin,target,sourceCurrency:'BDT',config,counts};
 const modules=counts.map(({entity,total})=>({...module,entity,total,processed:0,verified:0,exceptions:[]}));
 const complete={...report,startedAt:later,modules};
 const persistedSignature=await fingerprint([origin,target.domain,target.currency,preview.sourceCurrency,config,
  counts.map(r=>[r.entity,r.total,r.windowFingerprint]),null,'5']);
 let stored={version:2,id:'a'.repeat(24),fingerprint:persistedSignature,lease:null,settings:config,
  report:{...complete,state:'paused'},watermarks};
 const query=async(document,variables)=>{
  if(document.startsWith('query ReadAppField'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',
   metafield:{value:JSON.stringify(stored),compareDigest:'digest'}}};
  assert.match(document,/^mutation WriteAppField/);
  stored=JSON.parse(variables.fields[0].value);
  return {metafieldsSet:{metafields:[{compareDigest:'digest'}],userErrors:[]}};
 };
 const {value}=await readRunLedger(query);
 assert.deepEqual(value.watermarks,watermarks);
 for(const entity of config.selected)assert.equal(savedChangeWindow(value,origin,[entity],Date.parse(later)),null);
 const resumed=await openRunLedger(query,preview,complete,{resume:true});
 assert.equal(resumed.id,stored.id);
 assert.equal(stored.fingerprint,persistedSignature);
 assert.ok(stored.lease);
 await resumed.checkpoint(complete,{finish:true});
 assert.deepEqual(stored.watermarks,watermarks);
 const fresh=advanceWatermarks(watermarks,complete);
 assert.deepEqual(fresh,Object.fromEntries(config.selected.map(key=>[key,orderMark(later)])));
 const cutover=advanceWatermarks(watermarks,complete,window,{cutover:true});
 assert.deepEqual(cutover,fresh);
});
test('fingerprints pin the order window and reject older field-check checkpoints',async()=>{
 const target={domain:'target.myshopify.com',currency:'BDT'},sourceCurrency='BDT',config={selected:['orders']};
 const row={entity:'orders',total:2};
 const preview={origin,target,sourceCurrency,config,counts:[row]};
 const prior=await fingerprint([origin,target.domain,target.currency,sourceCurrency,config,[[row.entity,row.total]],null]);
 assert.notEqual(await previewFingerprint(preview),prior);
 const revised=windowFingerprint=>({...preview,counts:[{...row,windowFingerprint}]});
 const a=revised('a'.repeat(64)),signature=await previewFingerprint(a);
 assert.notEqual(signature,prior);
 assert.notEqual(signature,await previewFingerprint(revised('b'.repeat(64))));
 for(const entity of ['product_updates','orders','orders_audit','media','pages','posts','refund_archive']){
  const config={selected:[entity]},counts=[{...row,entity}];
  const next={...preview,config,counts};
  const old=await fingerprint([origin,target.domain,target.currency,sourceCurrency,config,[[entity,row.total]],null]);
  if(entity==='refund_archive'){
   assert.equal(await previewFingerprint(next),old);
   continue;
  }
  assert.notEqual(await previewFingerprint(next),old);
  const previous={version:2,id:'a'.repeat(24),fingerprint:old,lease:null,settings:config,report:{...report,state:'paused',modules:[]}};
  const resume=async document=>{
   assert.match(document,/^query /);
   return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:{value:JSON.stringify(previous),compareDigest:'digest'}}};
  };
  await assert.rejects(openRunLedger(resume,next,report,{resume:true}),/resume with the same source/i);
  if(['media','pages','posts'].includes(entity)){
   previous.fingerprint=await fingerprint([origin,target.domain,target.currency,sourceCurrency,config,[[entity,row.total]],null,'4']);
   await assert.rejects(openRunLedger(resume,next,report,{resume:true}),/resume with the same source/i);
  }
 }
});
test('adjacent UTC order windows select an exact midnight update once',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const source={id:42,date_modified_gmt:end.slice(0,19),number:'42'};
 const requested=[],cacheModes=[];
 const fetcher=async(url,options)=>{
  const {pathname,searchParams}=new URL(url);
  assert.match(pathname,/\/orders$/);
  cacheModes.push(options.cache);
  for(const key of ['modified_after','modified_before','dates_are_gmt'])assert.equal(searchParams.has(key),false);
  const fields=searchParams.get('_fields');
  if(fields)assert.equal(fields,'id,date_modified_gmt');
  else {assert.equal(searchParams.get('include'),'42');requested.push(42);}
  return Response.json([fields?{id:42,date_modified_gmt:source.date_modified_gmt}:source],{headers:{'x-wp-total':'1','x-wp-totalpages':'1'}});
 };
 for(const [modified_after,modified_before,total] of [[start,end,0],[end,later,1]]){
  const bounds={modified_after,modified_before};
  const proof=await sourceWindow(conn,'orders',fetcher,bounds);
  const page=await sourcePage(conn,'orders',1,fetcher,bounds,100,proof);
  assert.equal(page.total,total);
  assert.deepEqual(page.body,total?[source]:[]);
 }
 assert.deepEqual(requested,[42]);
 assert.deepEqual(cacheModes,Array(7).fill('no-store'));
});
test('WooCommerce order window evidence requires complete HTTP 200 responses',async t=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const bounds={modified_after:start,modified_before:later};
 const row={id:42,date_modified_gmt:end.slice(0,19)};
 const response=(status=200,headers={})=>Response.json([row],{status,headers:{'x-wp-total':'1','x-wp-totalpages':'1',...headers}});
 const proof=await sourceWindow(conn,'orders',async()=>response(),bounds);
 const reads={
  census:fetcher=>sourceWindow(conn,'orders',fetcher,bounds),
  reread:fetcher=>sourcePage(conn,'orders',1,fetcher,bounds,100,proof),
 };
 for(const [kind,read] of Object.entries(reads))
  for(const [scenario,status,headers] of [
   ['HTTP 206',206,{}],['HTTP 201',201,{}],['Content-Range on HTTP 200',200,{'Content-Range':'bytes 0-127/256'}],
  ])await t.test(kind+' rejects '+scenario,async()=>{
   await assert.rejects(read(async()=>response(status,headers)),/WooCommerce returned HTTP /);
  });
});
test('WooCommerce order window cannot prove a future end',async()=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const bounds={modified_after:start,modified_before:new Date(Date.now()+30_000).toISOString()};
 let requests=0;
 const fetcher=async()=>{
  requests++;
  return Response.json([],{headers:{'x-wp-total':'0','x-wp-totalpages':'0'}});
 };
 await assert.rejects(sourceWindow(conn,'orders',fetcher,bounds),/Source page changed/);
 assert.equal(requests,0);
});
test('WooCommerce closed order windows tolerate only verified post-cutoff appends',async t=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const bounds={modified_after:start,modified_before:later};
 const original=Array.from({length:201},(_,i)=>({
  id:10+3*i,date_modified_gmt:i===100?end.slice(0,19):'2025-12-31T00:00:00',
 }));
 for(const scenario of ['post-cutoff tail','backdated tail','masked removal','duplicate boundary','changed starting revision','unread tail','contradictory count'])await t.test(scenario,async()=>{
  const tail=Array.from({length:105},(_,i)=>({
   id:1001+i,date_modified_gmt:scenario==='backdated tail'&&i===102?end.slice(0,19):later.slice(0,19),
  }));
  const requests=[];
  let source=original,headReads=0;
  const fetcher=async url=>{
   const params=new URL(url).searchParams, page=Number(params.get('page')),size=Number(params.get('per_page'));
   const head=params.get('order')==='desc';
   requests.push({head,page,size});
   let rows=source;
   if(head){
    headReads++;
    if(headReads===2&&scenario==='unread tail')rows=[...rows,{id:2000,date_modified_gmt:end.slice(0,19)}];
   }else if(page===3&&scenario==='changed starting revision'){
    rows=rows.map(r=>r.id===original.at(-1).id?{...r,date_modified_gmt:end.slice(0,19)}:r);
   }else if(page===2&&scenario==='duplicate boundary'){
    rows=rows.map((r,i)=>i===100?rows[i-1]:r);
   }else if(page===4&&scenario==='contradictory count'){
    rows=rows.slice(0,-1);
   }
   const selected=head?rows.toReversed():rows;
   const body=selected.slice((page-1)*size,page*size);
   if(!head&&page===1)source=scenario==='masked removal'?[...original.slice(1),tail[0]]:[...original,...tail];
   return Response.json(body,{headers:{'x-wp-total':String(rows.length),'x-wp-totalpages':String(Math.ceil(rows.length/size))}});
  };
  if(scenario==='post-cutoff tail'){
   const proof=await sourceWindow(conn,'orders',fetcher,bounds);
   assert.deepEqual(proof.rows,[[310,Date.parse(end)]]);
   assert.equal(requests.filter(r=>r.head).length,2);
   assert.equal(requests.some(r=>!r.head&&r.page===4),true);
  }else await assert.rejects(sourceWindow(conn,'orders',fetcher,bounds),/Source page changed|order response/i);
 });
});
test('WooCommerce order window pages are bounded and consumed in ascending ID order',async t=>{
 const conn=connection(origin,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
 const bounds={modified_after:start,modified_before:later},sourceCount=501;
 const failures={
  'count drift':/Source page changed/,
  'repeated boundary ID':/Source page changed/,
  'failed page':/500/,
  'stopped wave':/Scan stopped/,
 };
 for(const scenario of ['out-of-order responses',...Object.keys(failures)])await t.test(scenario,async()=>{
  const requested=[],completed=[],progress=[];
  let active=0,peak=0,stopped=false;
  const fetcher=async url=>{
   const {pathname,searchParams:params}=new URL(url),page=Number(params.get('page'));
   assert.match(pathname,/\/orders$/);
   if(params.get('order')==='desc'){
    assert.deepEqual(Object.fromEntries(params),{page:'1',per_page:'1',orderby:'id',order:'desc',_fields:'id,date_modified_gmt'});
    return Response.json([{id:sourceCount,date_modified_gmt:end.slice(0,19)}],
     {headers:{'x-wp-total':String(sourceCount),'x-wp-totalpages':String(sourceCount)}});
   }
   assert.deepEqual(Object.fromEntries(params),{page:String(page),per_page:'100',orderby:'id',order:'asc',_fields:'id,date_modified_gmt'});
   requested.push(page);
   peak=Math.max(peak,++active);
   if(page===2)await new Promise(resolve=>setImmediate(resolve));
   else await Promise.resolve();
   active--;
   completed.push(page);
   if(page===2&&scenario==='stopped wave')stopped=true;
   if(page===2&&scenario==='failed page')return Response.json(null,{status:500});
   const count=page===3&&scenario==='count drift'?sourceCount-1:sourceCount;
   const offset=(page-1)*100,first=offset+(page===3&&scenario==='repeated boundary ID'?0:1);
   const rows=Array.from({length:Math.min(100,count-offset)},(_,i)=>({id:first+i,date_modified_gmt:end.slice(0,19)}));
   return Response.json(rows,{headers:{'x-wp-total':String(count),'x-wp-totalpages':String(Math.ceil(count/100))}});
  };
  const proof=sourceWindow(conn,'orders',fetcher,bounds,()=>stopped,(page,pages)=>progress.push([page,pages]));
  if(failures[scenario]){
   await assert.rejects(proof,failures[scenario]);
   assert.deepEqual(requested,[1,2,3,4,5]);
   assert.deepEqual(completed,[1,3,4,5,2]);
  }else{
   assert.deepEqual((await proof).rows,Array.from({length:sourceCount},(_,i)=>[i+1,Date.parse(end)]));
   assert.deepEqual(requested,[1,2,3,4,5,6]);
   assert.deepEqual(completed,[1,3,4,5,2,6]);
  }
  const checked=scenario==='out-of-order responses'?6:
   ['count drift','repeated boundary ID'].includes(scenario)?2:1;
  assert.deepEqual(progress,Array.from({length:checked},(_,i)=>[i+1,6]));
  assert.equal(peak,4);
 });
});
test('normalize known Bangladesh numbers without guessing the country',()=>{
 for(const p of ['01712345678','+8801712345678','8801712345678','008801712345678','01712-345678'])assert.equal(normalizedPhone(p,'BD'),'+8801712345678');
 assert.equal(normalizedPhone('01712345678','US'),undefined);
 assert.equal(normalizedPhone('01712345678',''),undefined);
 const p=normalizeCustomer({billing:{country:'BD',phone:'01712345678'}},'scwoo-source');
 assert.equal(p.input.phone,'+8801712345678');assert.equal(p.input.email,undefined);
 assert.throws(()=>normalizeCustomer({billing:{phone:'01712345678'}},'tag'),/no usable/);
});


test('prior full run history is bounded, summarized and free of raw exceptions',()=>{
 const previous={report:{...report,modules:[{...module,exceptions:[{reason:'not retained'}],omittedExceptions:1}]},history:Array.from({length:5},()=>report)};
 const h=previousRunSummaries(previous);assert.equal(h.length,5);assert.deepEqual(h[0].modules[0].exceptions,[]);assert.equal(h[0].modules[0].omittedExceptions,2);assert.ok(!JSON.stringify(h).includes('not retained'));
 assert.deepEqual(previousRunSummaries(null),[]);
});
test('final cutover requires a non-demo frozen source and key reconciliation modules',()=>{
 const modules=['products','collections','product_updates','customers','orders','orders_audit'];
 assert.equal(cutoverReady(modules,false,true),true);assert.equal(cutoverReady(modules,true,true),false);assert.equal(cutoverReady(modules,false,false),false);assert.equal(cutoverReady(modules.slice(0,-1),false,true),false);
 assert.equal(cutoverReady(modules.filter(key=>key!=='collections'),false,true),false);
 assert.deepEqual(readRoute('/cutover'),{page:'cutover'});assert.deepEqual(readRoute('/migration-history'),{page:'migration-history'});
});
