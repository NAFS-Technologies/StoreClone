import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {createOrderCensusCheckpoint} from '../shopify-hosted/extensions/order-audit/src/order-census-checkpoint.js';
import {prepareExactOrderWindowAuditCsv,prepareOrderFeeFootprintCsv} from '../shopify-hosted/extensions/order-audit/src/order-window-census.js';

const conn = connection('https://order-census.example.com/shop','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const beforeWindow = '2026-01-01T23:59:59', start = '2026-01-02T00:00:00';
const inside = '2026-01-02T00:11:12.345', end = '2026-01-02T00:15:00';
const range = {modifiedAfter:start+'Z',modifiedBefore:end+'Z'};
const row = (id,time) => ({id,date_modified_gmt:time,billing:{email:'fixture-private@example.test'}});
const records = (count, time = start) => Array.from({length:count},(_,i)=>row((i+1)*3,time));
const feeFields = 'id,date_modified_gmt,fee_lines';

function fixture(initial, alter = () => {}, fields = 'id,date_modified_gmt') {
  const reads = [];
  const fetcher = (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin,'https://order-census.example.com');
    assert.equal(url.pathname,'/shop/wp-json/wc/v3/orders');
    assert.equal(options.method,'GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(new Headers(options.headers).get('Authorization'),'Basic '+btoa(conn.key+':'+conn.secret));
    const params = Object.fromEntries(url.searchParams);
    const page = Number(params.page), size = Number(params.per_page);
    const head = params.order === 'desc';
    assert.deepEqual(params,{page:String(page),per_page:head?'1':'100',orderby:'id',order:head?'desc':'asc',_fields:fields});
    if (head) assert.equal(page,1);
    const pass = head ? 0 : Math.floor((reads.length-1)/Math.ceil(initial.length/100))+1;
    function reply(values = initial, headers = {}) {
      const body = head ? values.slice(-1) : values.slice((page-1)*size,page*size);
      return Response.json(body,{headers:{'X-WP-Total':String(values.length),'X-WP-TotalPages':String(Math.ceil(values.length/size)),...headers}});
    }
    const info = {head,pass,page,reply};
    reads.push(info);
    return alter(info) ?? reply();
  };
  return {fetcher,reads};
}

test('pins the sparse ascending ID cohort, verifies all revisions and excludes higher appended orders', async () => {
  const initial = records(230,beforeWindow);
  initial[0] = row(3,start);
  initial[101] = row(306,inside);
  initial[196] = row(591,end);
  initial[228] = row(687,start+'Z');
  const appended = [...initial,row(702,start),row(708,beforeWindow)];
  const run = fixture(initial,({pass,reply})=>pass===2?reply(appended):undefined);
  const progress = [];
  const report = await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher,progress:value=>progress.push(value)});
  assert.deepEqual(report,{count:3,sourceTotal:230,pages:3,sourceUpperId:690,files:[{
    name:'storeclone-pinned-order-window.csv',rows:3,
    csv:'source_order_id,modified_utc\r\n"3","2026-01-02T00:00:00.000Z"\r\n"306","2026-01-02T00:11:12.345Z"\r\n"687","2026-01-02T00:00:00.000Z"\r\n',
  }]});
  assert.deepEqual(run.reads.map(({pass,page})=>[pass,page]),[[0,1],[1,1],[1,2],[1,3],[2,1],[2,2],[2,3]]);
  assert.deepEqual(progress,['source','verify'].flatMap(phase=>[100,200,230].map(done=>({phase,done,total:230}))));
});

test('accepts and counts distinct orders whose revisions stay outside the closed window', async () => {
  const initial = records(210,beforeWindow);
  initial[1] = row(6,start);
  initial[2] = row(9,end);
  initial[209] = row(630,end);
  const revised = initial.map((entry,index)=>index===0 ? row(3,'2026-01-01T23:55:00') :
    index===2 || index===209 ? row(entry.id,'2026-01-02T00:16:00') : entry);
  const run = fixture(initial,({pass,reply})=>pass===1 ? reply(revised) : undefined);
  const report = await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher});
  assert.equal(report.outsideWindowRevisionChanges,3);
  assert.equal(report.count,1);
  assert.match(report.files[0].csv,/"6","2026-01-02T00:00:00.000Z"/);
});

function driftWitness(error, reason, phase, ordinal, ...evidence) {
  assert.equal(error.code,'ORDER_CENSUS_DRIFT');
  assert.equal(error.files,undefined);
  const {name,rows,csv} = error.witnessFile;
  assert.equal(name,'storeclone-order-census-drift.csv');
  assert.equal(rows,1);
  assert.ok(csv.includes([reason,phase,ordinal,...evidence].map(value=>`"${value}"`).join(',')),csv);
  assert.doesNotMatch(csv,/fixture-private|@example|ck_|cs_/i);
  return true;
}

test('witnesses membership crossings and changed in-window revisions without releasing result rows', async t => {
  for (const [initialTime,revisedTime,reason] of [
    [beforeWindow,start,'window_membership_changed'],
    [inside,end,'window_membership_changed'],
    [beforeWindow,end,'window_membership_changed'],
    [start,inside,'in_window_revision_changed'],
  ]) await t.test(`${initialTime} to ${revisedTime}`,async()=>{
    const initial = [row(3,initialTime),row(6,beforeWindow)];
    const revised = [row(3,revisedTime),initial[1]];
    const run = fixture(initial,({pass,reply})=>pass===2 ? reply(revised) : undefined);
    await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>
      driftWitness(error,reason,'verify',1,3,3,new Date(initialTime+'Z').toISOString(),new Date(revisedTime+'Z').toISOString()));
  });
});

test('rejects incomplete pages, invalid revisions and same-count cohort drift', async t => {
  const initial = records(210,beforeWindow);
  const edited = (index,value) => initial.map((entry,i)=>i===index?value:entry);
  for (const [label,alter,error] of [
    ['inexact pages',({head,reply})=>head?reply(initial,{'X-WP-TotalPages':'0210'}):undefined,/complete order page/],
    ['missing count',({head})=>head?Response.json([initial.at(-1)]):undefined,/complete order page/],
    ['partial HTTP response',({head})=>head?new Response(null,{status:206}):undefined,/206/],
    ['duplicated ID across pages',({pass,page,reply})=>pass===1&&page===2?reply(edited(100,initial[99])):undefined,/changed/],
    ['replacement preserving count and maximum',({pass,page,reply})=>pass===2&&page===1?reply(edited(0,row(4,beforeWindow))):undefined,
      error=>driftWitness(error,'order_id_changed','verify',1,3,4)],
    ['revision at highest starting ID changed',({head,reply})=>head?reply(edited(209,row(630,start))):undefined,
      error=>driftWitness(error,'window_membership_changed','source',210,630,630)],
    ['invalid calendar date',({pass,page,reply})=>pass===1&&page===1?reply(edited(0,row(3,'2026-02-31T00:00:00'))):undefined,
      error=>driftWitness(error,'invalid_revision','source',1,'',3,'','')],
    ['count shrinkage',({pass,page,reply})=>pass===2&&page===1?reply(initial.slice(1)):undefined,
      error=>driftWitness(error,'starting_count_shrank','verify',1,'','','','',210,209)],
    ['extra ID below pinned ceiling',({pass,reply})=>pass===1?reply([row(2,start),...initial]):undefined,/changed/],
  ]) await t.test(label,async()=>{
    const run = fixture(initial,alter);
    await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error);
  });
});

test('refills around a slow page, bounds queued responses, and drains on stop', async () => {
  const waiting = new Map();
  let stopped = false, settled = false, peak = 0;
  const progress = [];
  const run = fixture(records(1_010),({head,page,reply})=>head?undefined:new Promise(resolve=>{
    waiting.set(page,()=>{waiting.delete(page);resolve(reply());});
    peak = Math.max(peak,waiting.size);
  }));
  const result = prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher,stop:()=>stopped,progress:value=>progress.push(value)});
  const rejected = assert.rejects(result,/census stopped/).then(()=>{settled=true;});
  try {
    await turn();
    assert.deepEqual([...waiting.keys()],[1,2,3,4]);
    for (let page=2;page<=7;page++) { waiting.get(page)(); await turn(); }
    assert.equal(peak,4);
    assert.deepEqual([...waiting.keys()],[1,8]);
    assert.deepEqual(run.reads.slice(1).map(({page})=>page),[1,2,3,4,5,6,7,8]);
    assert.deepEqual(progress,[]);
    stopped = true;
    waiting.get(1)();
    await turn();
    assert.equal(settled,false);
  } finally {
    stopped = true;
    for (const resolve of waiting.values()) resolve();
    await rejected;
  }
  assert.equal(run.reads.length,9);
  assert.deepEqual(progress,[]);
});

test('halts page dispatch after a failed read and waits for remaining reads', async () => {
  const waiting = new Map(), initial = records(710);
  const run = fixture(initial,({head,page,reply})=>head?undefined:new Promise(resolve=>{
    waiting.set(page,(response = reply())=>{waiting.delete(page);resolve(response);});
  }));
  let settled = false;
  const result = prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher});
  const rejected = assert.rejects(result,/500/).then(()=>{settled=true;});
  try {
    await turn();
    waiting.get(3)(new Response(null,{status:500}));
    await turn();
    waiting.get(2)();
    await turn();
    assert.equal(run.reads.length,5);
    waiting.get(1)();
    await turn();
    assert.equal(settled,false);
  } finally {
    for (const resolve of waiting.values()) resolve();
    await rejected;
  }
  assert.equal(run.reads.length,5);
});

test('exports large results in bounded CSV parts and reports an empty source', async () => {
  const rows = Array.from({length:10_001},(_,i)=>row(Number.MAX_SAFE_INTEGER-10_000+i,start));
  const large = fixture(rows);
  const report = await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:large.fetcher});
  assert.equal(report.count,10_001);
  assert.deepEqual(report.files.map(({name,rows})=>[name,rows]),[
    ['storeclone-pinned-order-window-1.csv',10_000],['storeclone-pinned-order-window-2.csv',1],
  ]);
  assert.ok(report.files.every(({csv})=>Buffer.byteLength(csv)<=512*1024));
  assert.match(report.files[1].csv,/"9007199254740991"/);
  const empty = fixture([]), progress = [];
  assert.deepEqual(await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:empty.fetcher,progress:value=>progress.push(value)}),
    {count:0,sourceTotal:0,pages:0,sourceUpperId:0,files:[]});
  assert.deepEqual(progress,['source','verify'].map(phase=>({phase,done:0,total:0})));
  await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{...range,modifiedAfter:start+'+00:00',fetcher:empty.fetcher}),/closed UTC/);
  assert.equal(empty.reads.length,1);
});

function selectedFees(passes, ids) {
  let reads = 0;
  return {
    get reads() { return reads; },
    fetcher(target,options) {
      const url = new URL(target);
      assert.equal(url.origin,'https://order-census.example.com');
      assert.equal(url.pathname,'/shop/wp-json/wc/v3/orders');
      assert.equal(options.method,'GET');
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      assert.equal(options.cache,'no-store');
      assert.deepEqual(Object.fromEntries(url.searchParams),{
        page:'1',per_page:String(ids.length),orderby:'id',order:'asc',_fields:feeFields,include:ids.join(','),
      });
      const body = passes[reads++];
      assert.ok(body,'Ran an unexpected WooCommerce operation');
      return Response.json(body,{headers:{'X-WP-Total':String(body.length),'X-WP-TotalPages':body.length?'1':'0'}});
    },
  };
}

test('selected fee footprint needs stable explicit fee IDs or an empty list', async () => {
  const initial = [
    {...row(11,start),fee_lines:[{id:87711},{id:87712}]},
    {...row(13,start),fee_lines:[]},
    row(17,start),
    {...row(19,start),fee_lines:[{id:87719,name:'fixture-private-fee'}]},
    {...row(23,start),fee_lines:[{id:87723},{id:87723}]},
    {...row(29,start),fee_lines:{id:87729}},
  ];
  const ids = initial.map(entry=>entry.id);
  const same = [{...initial[0],fee_lines:[...initial[0].fee_lines].reverse()},...initial.slice(1)];
  const run = selectedFees([initial,same],ids), progress = [];
  const report = await prepareOrderFeeFootprintCsv(conn,{
    sourceIds:[...ids].reverse(),fetcher:run.fetcher,progress:value=>progress.push(value),
  });
  assert.deepEqual(report,{sourceTotal:6,pages:1,sourceUpperId:29,count:6,counts:{present:2,absent:1,unverified:3},files:[{
    name:'storeclone-order-fee-footprint.csv',rows:6,
    csv:'source_order_id,fee_state\r\n"11","present"\r\n"13","absent"\r\n"17","unverified"\r\n"19","present"\r\n"23","unverified"\r\n"29","unverified"\r\n',
  }]});
  assert.doesNotMatch(report.files[0].csv,/fixture-private|87719/);
  assert.equal(run.reads,2);
  assert.deepEqual(progress,['source','verify'].map(phase=>({phase,done:6,total:6})));
});

test('selected fee footprint holds changed fees and revisions and rejects nonexact selection', async t => {
  const initial = [
    {...row(11,start),fee_lines:[{id:87711}]},
    {...row(13,start),fee_lines:[]},
    {...row(17,start),fee_lines:[]},
    {...row(19,start),fee_lines:[{id:87719}]},
  ];
  const ids = initial.map(entry=>entry.id);
  const updated = [{...initial[0],fee_lines:[{id:87712}]},{...initial[1],date_modified_gmt:inside},initial[2],row(19,start)];
  const run = selectedFees([initial,updated],ids);
  const report = await prepareOrderFeeFootprintCsv(conn,{sourceIds:ids,fetcher:run.fetcher});
  assert.deepEqual(report.counts,{present:0,absent:1,unverified:3});
  assert.equal(report.files[0].csv,'source_order_id,fee_state\r\n"11","unverified"\r\n"13","unverified"\r\n"17","absent"\r\n"19","unverified"\r\n');

  for (const [label,body] of [
    ['missing ID',initial.slice(1)],
    ['duplicate ID',[initial[0],initial[0],...initial.slice(2)]],
    ['foreign ID',[...initial.slice(0,3),row(23,start)]],
  ]) await t.test(label,async()=>{
    const read = selectedFees([initial,body],ids);
    await assert.rejects(prepareOrderFeeFootprintCsv(conn,{sourceIds:ids,fetcher:read.fetcher}),/every requested order ID/);
    assert.equal(read.reads,2);
  });
  const invalid = selectedFees([],ids);
  for (const sourceIds of [[],[11,11],[11,,13],[0],['11'],Array.from({length:101},(_,i)=>i+1)]) {
    await assert.rejects(prepareOrderFeeFootprintCsv(conn,{sourceIds,fetcher:invalid.fetcher}),/distinct numeric/);
  }
  assert.equal(invalid.reads,0);
  const stopped = selectedFees([initial],ids);
  let stop = false;
  await assert.rejects(prepareOrderFeeFootprintCsv(conn,{
    sourceIds:ids,fetcher:stopped.fetcher,stop:()=>stop,progress:()=>{stop=true;},
  }),/census stopped/);
  assert.equal(stopped.reads,1);
});

test('full fee footprint rechecks the starting ID cohort and holds only uncertain fee rows', async () => {
  const initial = records(101).map(entry=>({...entry,fee_lines:[]}));
  initial[0].fee_lines = [{id:87711}];
  delete initial[1].fee_lines;
  const newer = [...initial.slice(0,100),{...initial[100],date_modified_gmt:inside},
    {...row(309,inside),fee_lines:[{id:87712}]}];
  const run = fixture(initial,({pass,reply})=>pass===2?reply(newer):undefined,feeFields);
  const report = await prepareOrderFeeFootprintCsv(conn,{fetcher:run.fetcher});
  assert.equal(report.sourceUpperId,303);
  assert.equal(report.pages,2);
  assert.equal(report.count,101);
  assert.deepEqual(report.counts,{present:1,absent:98,unverified:2});
  assert.match(report.files[0].csv,/^source_order_id,fee_state\r\n"3","present"\r\n"6","unverified"/);
  assert.match(report.files[0].csv,/"303","unverified"\r\n$/);
  assert.doesNotMatch(report.files[0].csv,/fixture-private|87711|87712|2026-01|"309"/);
  assert.deepEqual(run.reads.map(({pass,page})=>[pass,page]),[[0,1],[1,1],[1,2],[2,1],[2,2]]);

  const differentCohort = [{...initial[0],id:4},...initial.slice(1)];
  const changed = fixture(initial,({pass,reply})=>pass===2?reply(differentCohort):undefined,feeFields);
  await assert.rejects(prepareOrderFeeFootprintCsv(conn,{fetcher:changed.fetcher}),/IDs or revisions changed/);
});

const feeRows = count => records(count).map(entry=>({...entry,fee_lines:[]}));

function resumableCensusFixture(initial, alter = () => {}, fields = feeFields) {
  const reads = [], progress = [];
  let phase = 'source';
  return {
    reads,progress,
    onProgress(value) {
      progress.push(value);
      if (value.phase==='source' && value.done===initial.length) phase='verify';
    },
    fetcher(target,options) {
      const url = new URL(target), params = Object.fromEntries(url.searchParams);
      assert.equal(url.origin,'https://order-census.example.com');
      assert.equal(url.pathname,'/shop/wp-json/wc/v3/orders');
      assert.equal(options.method,'GET');
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      assert.equal(options.cache,'no-store');
      assert.equal(params.orderby,'id');
      assert.equal(params._fields,fields);
      assert.ok(['asc','desc'].includes(params.order));
      const page = Number(params.page), size = Number(params.per_page);
      const ids = params.include?.split(',').map(Number);
      const kind = ids ? 'include' : params.order === 'desc' ? 'head' : 'page';
      const logicalPage = kind==='page' ? Math.floor((page - 1)*size/100) + 1 : null;
      function reply(values = initial, headers = {}) {
        const matching = ids ? values.filter(entry=>ids.includes(entry.id)) : values;
        const body = kind==='head' ? matching.slice(-size).reverse() : matching.slice((page-1)*size,page*size);
        return Response.json(body,{headers:{'X-WP-Total':String(matching.length),'X-WP-TotalPages':String(Math.ceil(matching.length/size)),...headers}});
      }
      const read = {phase,kind,page,size,logicalPage,ids,reply};
      reads.push(read);
      return alter(read) ?? reply();
    },
  };
}

const retryableResponse = () => new Response(null,{status:503});

function censusCheckpoint() {
  let current;
  const writes = [];
  let clears = 0;
  return {
    writes,
    get clears() { return clears; },
    async load() { return structuredClone(current) ?? null; },
    async save(state) { current=structuredClone(state); writes.push(current); },
    async clear() { current=undefined; clears++; },
  };
}

async function interruptExactCensus(initial,checkpoint,phase) {
  const run = resumableCensusFixture(initial,undefined,'id,date_modified_gmt');
  let stop = false;
  await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{
    ...range,fetcher:run.fetcher,checkpoint,checkpointPages:20,stop:()=>stop,
    progress(event) {
      run.onProgress(event);
      if(event.phase===phase && event.done===200) stop=true;
    },
  }),/census stopped/);
}

test('reopens the source prefix or verification cursor without replaying earlier pages',async t=>{
  for(const phase of ['source','verify']) await t.test(phase,async()=>{
    const initial = records(310,beforeWindow);
    initial[103] = row(312,inside);
    initial[302] = row(909,start);
    const checkpoint = censusCheckpoint();
    await interruptExactCensus(initial,checkpoint,phase);
    const saved = await checkpoint.load();
    assert.equal(saved.phase,phase);
    assert.equal(saved.page,3);
    assert.equal(saved.cohort.length,phase==='source'?200:310);
    assert.equal(saved.boundary.length,100);
    assert.deepEqual(saved.boundary[3],[312,Date.parse(inside+'Z')]);
    assert.doesNotMatch(JSON.stringify(saved),/fixture-private|@example|ck_|cs_/i);
    const appended = [...initial,row(933,end)];
    const run = resumableCensusFixture(appended,undefined,'id,date_modified_gmt');
    const report = await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher,checkpoint});
    assert.deepEqual(run.reads.map(({kind,page})=>[kind,page]),[
      ['head',1],['page',2],['page',3],['page',4],
      ...(phase==='source'?[1,2,3,4].map(page=>['page',page]):[]),
    ]);
    assert.equal(report.sourceTotal,310);
    assert.equal(report.sourceUpperId,930);
    assert.equal(report.count,2);
    assert.equal(report.resumedPass,phase);
    assert.equal(report.resumedOrderCount,200);
    assert.match(report.files[0].csv,/"312","2026-01-02T00:11:12.345Z"/);
    assert.match(report.files[0].csv,/"909","2026-01-02T00:00:00.000Z"/);
    assert.ok(checkpoint.writes.every(({phase,page})=>phase!=='verify'||page<=4));
    assert.equal(await checkpoint.load(),null);
  });
});

test('clears the scoped browser snapshot after exporting and does not replay a finished report from storage',async()=>{
  const values=new Map();
  const browser={ownerId:'gid://shopify/AppInstallation/17',slot:`storeclone:woo-browser:v1:${'a'.repeat(43)}=`,storage:{
    get:async key=>structuredClone(values.get(key)),
    set:async(key,value)=>values.set(key,structuredClone(value)),
    delete:async key=>values.delete(key),
  }};
  const open=()=>createOrderCensusCheckpoint(browser,conn.url,range.modifiedAfter,range.modifiedBefore);
  const initial=records(205,beforeWindow);
  initial[1]=row(6,inside);
  const first=fixture(initial);
  const report=await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:first.fetcher,checkpoint:open(),checkpointPages:1});
  const storage=open();
  assert.equal(await storage.load(),null);
  const resumed=fixture(initial);
  assert.deepEqual(await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:resumed.fetcher,checkpoint:storage}),report);
  assert.deepEqual(resumed.reads.map(({head,page})=>[head,page]),[
    [true,1],[false,1],[false,2],[false,3],[false,1],[false,2],[false,3],
  ]);
});

test('rejects a legacy completed cursor and rebuilds from the current source',async()=>{
  const initial=records(310,beforeWindow);
  initial[1]=row(6,inside);
  const checkpoint=censusCheckpoint(), errors=[];
  await interruptExactCensus(initial,checkpoint,'verify');
  const saved=await checkpoint.load();
  await checkpoint.save({...saved,page:5,boundary:saved.cohort.slice(300)});
  const revised=initial.map((entry,i)=>i===1?row(6,end):entry);
  const run=fixture(revised);
  const report=await prepareExactOrderWindowAuditCsv(conn,{
    ...range,fetcher:run.fetcher,checkpoint,onCheckpointError:operation=>errors.push(operation),
  });
  assert.deepEqual(errors,['load']);
  assert.deepEqual(run.reads.map(({head,page})=>[head,page]),[
    [true,1],[false,1],[false,2],[false,3],[false,4],[false,1],[false,2],[false,3],[false,4],
  ]);
  assert.equal(report.resumedPass,undefined);
  assert.equal(report.count,0);
  assert.equal(await checkpoint.load(),null);
});

test('holds a changed saved boundary or head and clears the invalid checkpoint',async t=>{
  const cases = [
    ['boundary',initial=>initial.map((o,i)=>i===100?row(o.id,inside):o),
      error=>driftWitness(error,'in_window_revision_changed','verify',101,303,303),[1,2]],
    ['smaller count',initial=>initial.slice(0,-1),
      error=>driftWitness(error,'starting_count_shrank','head',310,'','','','',310,309),[1]],
    ['replaced high ID',initial=>initial.map((o,i)=>i===309?row(o.id-1,beforeWindow):o),
      error=>driftWitness(error,'order_id_changed','head',310,930,929),[1]],
    ['higher ID with no increase',initial=>initial.map((o,i)=>i===309?row(o.id+3,beforeWindow):o),
      error=>driftWitness(error,'order_id_changed','head',310,930,933),[1]],
  ];
  for(const [label,edit,error,pages] of cases) await t.test(label,async()=>{
    const initial = records(310,beforeWindow);
    initial[100] = row(303,start);
    const checkpoint = censusCheckpoint();
    await interruptExactCensus(initial,checkpoint,'verify');
    const run = resumableCensusFixture(edit(initial),undefined,'id,date_modified_gmt');
    await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher,checkpoint}),error);
    assert.deepEqual(run.reads.map(read=>read.page),pages);
    assert.equal(checkpoint.clears,1);
    assert.equal(await checkpoint.load(),null);
  });
});

test('preserves earlier drained rows when a retry is stopped and reopened', {timeout:10_000}, async()=>{
  const initial = records(310,beforeWindow);
  const revised = initial.map((o,i)=>i===200?row(o.id,inside):o);
  const checkpoint = censusCheckpoint();
  const run = resumableCensusFixture(initial,({kind,page,reply})=>{
    if(kind==='page' && page===2)return retryableResponse();
    if(kind==='page' && page===3)return reply(revised);
  },'id,date_modified_gmt');
  await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{
    ...range,fetcher:run.fetcher,checkpoint,onRetry:async({page,done})=>{
      assert.deepEqual([page,done],[2,100]);
      const saved = await checkpoint.load();
      assert.equal(saved.page,2);
      assert.deepEqual(saved.splitPages,[2]);
      assert.deepEqual(saved.lookahead.find(([index])=>index===3)[1][0],[603,Date.parse(inside+'Z')]);
      return false;
    },
  }),/census stopped/);
  assert.equal(checkpoint.clears,0);
  const resumed = resumableCensusFixture(initial,undefined,'id,date_modified_gmt');
  await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:resumed.fetcher,checkpoint}),error=>
    driftWitness(error,'window_membership_changed','source',201,603,603));
  assert.equal(checkpoint.clears,1);
});

test('invalidates a stopped verification when a prefetched response contradicts its saved source cohort',async t=>{
  for(const delivered of ['before stop','after stop']) await t.test(delivered,async()=>{
    const initial=records(310,beforeWindow);
    initial[204]=row(615,start);
    const revised=initial.map((entry,i)=>i===204?row(615,inside):entry);
    const checkpoint=censusCheckpoint(), blocking=Promise.withResolvers(), pending=Promise.withResolvers();
    const observed=Promise.withResolvers();
    let stop=false;
    const run=resumableCensusFixture(initial,({phase,kind,page,reply})=>{
      if (phase!=='verify'||kind!=='page') return;
      if (page===2) return blocking.promise.then(()=>reply());
      if (page===3) {
        observed.resolve();
        return pending.promise.then(()=>reply(revised));
      }
    },'id,date_modified_gmt');
    const result=prepareExactOrderWindowAuditCsv(conn,{
      ...range,fetcher:run.fetcher,checkpoint,checkpointPages:1,stop:()=>stop,progress:run.onProgress,
    });
    const rejected=assert.rejects(result,error=>driftWitness(error,'in_window_revision_changed','verify',205,615,615));
    try {
      await observed.promise;
      if (delivered==='before stop') pending.resolve();
      await turn();
      const saved=await checkpoint.load();
      assert.equal(saved.phase,'verify');
      stop=true;
    } finally {
      pending.resolve();
      blocking.resolve();
    }
    await rejected;
    assert.equal(checkpoint.clears,1);
    assert.equal(await checkpoint.load(),null);
  });
});

test('falls back to the in-tab census when checkpoint storage fails',async()=>{
  const initial = records(310);
  const checkpoint = censusCheckpoint(), failures = [];
  await interruptExactCensus(initial,checkpoint,'verify');
  const saved = await checkpoint.load();
  const run = resumableCensusFixture(initial,undefined,'id,date_modified_gmt');
  let attempts = 0;
  let stop=false;
  checkpoint.save = async()=>{attempts++;throw Error('storage quota details');};
  await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{
    ...range,fetcher:run.fetcher,checkpoint,checkpointPages:1,onCheckpointError:operation=>failures.push(operation),
    stop:()=>stop,progress:({done})=>{if(done===310)stop=true;},
  }),/census stopped/);
  assert.equal(attempts,1);
  assert.deepEqual(failures,['save']);
  assert.equal(checkpoint.clears,0);
  assert.deepEqual(await checkpoint.load(),saved);
});

test('leaves a prior valid checkpoint in place after a transient load error and stopped in-tab fallback',async()=>{
  const initial=records(310,beforeWindow), checkpoint=censusCheckpoint(), failures=[];
  await interruptExactCensus(initial,checkpoint,'verify');
  const readSaved=checkpoint.load;
  const saved=await readSaved();
  checkpoint.load=async()=>{throw Error('transient storage error');};
  const run=fixture(initial);
  let stop=false;
  await assert.rejects(prepareExactOrderWindowAuditCsv(conn,{
    ...range,fetcher:run.fetcher,checkpoint,onCheckpointError:operation=>failures.push(operation),
    stop:()=>stop,progress:({done})=>{if(done===100)stop=true;},
  }),/census stopped/);
  assert.deepEqual(failures,['load']);
  assert.equal(checkpoint.clears,0);
  assert.deepEqual(await readSaved(),saved);
});

test('resumes the exact census and checks drained revisions before and after Retry', {concurrency:6,timeout:12_000}, async t => {
  await Promise.all(['source','verify'].flatMap(failingPhase=>['stable','older','crossed'].map(caseName=>
    t.test(`${failingPhase} ${caseName}`,async()=>{
      const initial = records(410,beforeWindow);
      initial[0] = row(3,inside);
      const revised = initial.map((entry,index)=>index===300 ? row(entry.id,caseName==='older' ? '2026-01-01T23:55:00' : inside) : entry);
      const prefix = Promise.withResolvers(), offers = [];
      const run = resumableCensusFixture(initial,({phase,kind,page,size,reply})=>{
        if (phase!==failingPhase || kind!=='page' || size!==100 || offers.length) return;
        if (page===3) return prefix.promise.then(retryableResponse);
        if (page===4 && caseName!=='stable') return reply(revised);
      },'id,date_modified_gmt');
      const result = prepareExactOrderWindowAuditCsv(conn,{
        ...range,fetcher:run.fetcher,
        progress(value) {
          run.onProgress(value);
          if (value.phase===failingPhase && value.done===200) prefix.resolve();
        },
        onRetry:async details=>{offers.push(details);return true;},
      });
      const expectedOffer = {phase:failingPhase,page:3,done:200,total:410};
      if (caseName==='crossed') {
        await assert.rejects(result,error=>driftWitness(error,'window_membership_changed',failingPhase,301,903,903));
        assert.deepEqual(offers,failingPhase==='source' ? [expectedOffer] : []);
        return;
      }
      const report = await result;
      assert.deepEqual(offers,[expectedOffer]);
      assert.equal(report.sourceTotal,410);
      assert.equal(report.sourceUpperId,1230);
      assert.equal(report.count,1);
      assert.equal(report.outsideWindowRevisionChanges,caseName==='older' ? 1 : undefined);
      assert.match(report.files[0].csv,/"3","2026-01-02T00:11:12.345Z"/);
      assert.equal(run.reads.filter(read=>read.kind==='head').length,1);
      assert.deepEqual(run.reads.filter(read=>read.phase===failingPhase && read.size===50).map(read=>read.page),[5,6]);
    }))));
});

test('checks committed boundaries and retains the first half of an interrupted split', {concurrency:3,timeout:12_000}, async t => {
  await Promise.all(['same side','boundary changed','split changed'].map(outcome=>t.test(outcome,async()=>{
    const initial = records(211,beforeWindow);
    initial[1] = row(6,start);
    const revised = initial.slice();
    revised[0] = row(3,'2026-01-01T23:55:00');
    if (outcome==='boundary changed') revised[1] = row(6,inside);
    revised[100] = row(303,outcome==='split changed' ? inside : '2026-01-01T23:55:00');
    const offers = [];
    const run = resumableCensusFixture(initial,({phase,kind,page,size,reply})=>{
      if (phase!=='source' || kind!=='page') return;
      if (size===100 && page===2 && !offers.length || size===50 && page===4 && offers.length===1) return retryableResponse();
      if (size===100 && page===1 && offers.length || size===50 && page===3 && offers.length===1) return reply(revised);
    },'id,date_modified_gmt');
    const result = prepareExactOrderWindowAuditCsv(conn,{
      ...range,fetcher:run.fetcher,progress:run.onProgress,onRetry:async details=>{offers.push(details);return true;},
    });
    if (outcome==='boundary changed') {
      await assert.rejects(result,error=>driftWitness(error,'in_window_revision_changed','source',2,6,6));
      assert.equal(offers.length,1);
    } else if (outcome==='split changed') {
      await assert.rejects(result,error=>driftWitness(error,'window_membership_changed','source',101,303,303));
      assert.equal(offers.length,2);
    } else {
      const report = await result;
      assert.equal(report.outsideWindowRevisionChanges,2);
      assert.equal(report.count,1);
      assert.equal(offers.length,2);
    }
  })));
});

test('resumes both full fee footprint passes at the same pinned cohort after temporary loss', {timeout:15_000}, async () => {
  const initial = feeRows(510);
  initial[400].fee_lines = [{id:80001,name:'synthetic private fee'}];
  const appended = [...initial,{...row(1533,inside),fee_lines:[]}];
  const phases = ['source','verify'];
  const checkpoints = Object.fromEntries(phases.map((phase,index)=>[phase,{
    failedPage:3+index,
    prefix:Promise.withResolvers(),offered:Promise.withResolvers(),answer:Promise.withResolvers(),
  }]));
  let values=initial, settled=false;
  const run = resumableCensusFixture(initial, ({phase,kind,page,size,reply}) => {
    const checkpoint = checkpoints[phase];
    if (kind==='page' && size===100 && page===checkpoint.failedPage && !checkpoint.resumed) return checkpoint.prefix.promise.then(()=>{
      if (phase==='source') throw TypeError('Synthetic lost network');
      return retryableResponse();
    });
    return reply(values);
  });
  const result = prepareOrderFeeFootprintCsv(conn,{
    fetcher:run.fetcher,
    progress(value) {
      run.onProgress(value);
      if (value.done===(checkpoints[value.phase].failedPage - 1)*100) checkpoints[value.phase].prefix.resolve();
    },
    onRetry(details) {
      const checkpoint = checkpoints[details.phase];
      checkpoint.offered.resolve(details);
      return checkpoint.answer.promise;
    },
  });
  const outcome = result.then(report=>{settled=true;return {report};},error=>{settled=true;return {error};});
  try {
    for (const phase of phases) {
      const checkpoint = checkpoints[phase];
      const details = await Promise.race([checkpoint.offered.promise,outcome]);
      assert.deepEqual(details,{phase,page:checkpoint.failedPage,done:(checkpoint.failedPage - 1)*100,total:510});
      assert.equal(settled,false,'A paused audit cannot expose an export');
      checkpoint.resumeIndex=run.reads.length;
      checkpoint.resumed=true;
      values=appended;
      checkpoint.answer.resolve(true);
    }
    const report = await result;
    assert.equal(report.sourceTotal,510);
    assert.equal(report.sourceUpperId,1530);
    assert.equal(report.count,510);
    assert.deepEqual(report.counts,{present:1,absent:509,unverified:0});
    assert.match(report.files[0].csv,/"1203","present"/);
    assert.doesNotMatch(report.files[0].csv,/"1533"|synthetic private fee|80001/);
    assert.equal(run.reads.filter(read=>read.kind==='head').length,1);
    for (const phase of phases) {
      const {resumeIndex,failedPage}=checkpoints[phase];
      const resumed = run.reads.slice(resumeIndex).filter(read=>read.phase===phase);
      const boundaryReads=phase==='source'?[[2,100]]:[[5,50],[6,50]];
      assert.deepEqual(resumed.slice(0,boundaryReads.length).map(({page,size})=>[page,size]),boundaryReads);
      assert.deepEqual(resumed.filter(read=>read.logicalPage===failedPage).map(({page,size})=>[page,size]),
        [[failedPage*2-1,50],[failedPage*2,50]]);
      assert.ok(resumed.every(read=>read.kind!=='page' || read.logicalPage>=failedPage-1));
      assert.deepEqual(run.progress.filter(event=>event.phase===phase).map(event=>event.done),[100,200,300,400,500,510]);
    }
  } finally {
    for (const checkpoint of Object.values(checkpoints)) {
      checkpoint.prefix.resolve();
      checkpoint.answer.resolve(false);
    }
    await outcome;
  }
});

test('drains in-flight proof pages before offering a retry and rejects simultaneous hard drift', {timeout:10_000}, async () => {
  const initial = feeRows(510);
  const altered = initial.map((entry,index)=>index===300?{...entry,id:entry.id+1}:entry);
  const prefix = Promise.withResolvers(), temporary = Promise.withResolvers(), hard = Promise.withResolvers();
  let attempts=0;
  const run = resumableCensusFixture(initial,({phase,kind,page,reply})=>{
    if (phase!=='verify' || kind!=='page') return;
    if (page===3) return prefix.promise.then(()=>{
      if (++attempts===4) temporary.resolve();
      return retryableResponse();
    });
    if (page===4) return hard.promise.then(()=>reply(altered));
  });
  let settled=false, offered=0;
  const result = prepareOrderFeeFootprintCsv(conn,{
    fetcher:run.fetcher,
    progress(value) {
      run.onProgress(value);
      if (value.phase==='verify' && value.done===200) prefix.resolve();
    },
    onRetry:async()=>{offered++;return false;},
  });
  const outcome = result.then(report=>{settled=true;return {report};},error=>{settled=true;return {error};});
  try {
    await Promise.race([temporary.promise,outcome]);
    await turn();
    assert.equal(offered,0);
    assert.equal(settled,false);
  } finally {
    prefix.resolve();
    hard.resolve();
    await outcome;
  }
  await assert.rejects(result,/IDs or revisions changed/);
  assert.equal(offered,0);
});

test('preserves conflicting fee evidence from drained pages after a clean retry', {concurrency:2, timeout:10_000}, async t => {
  await Promise.all(['source','verify'].map(failingPhase=>t.test(failingPhase,async()=>{
    const initial = feeRows(410);
    initial[300].fee_lines = [{id:84001}];
    initial[302].fee_lines = [{id:84003}];
    const conflicted = initial.map((entry,index)=>index===300?{...entry,fee_lines:[{id:84002}]}:
      index===301?{...entry,date_modified_gmt:inside}:entry);
    const prefix = Promise.withResolvers(), exhausted = Promise.withResolvers(), drained = Promise.withResolvers();
    const offers=[];
    let attempts=0, changedReads=0;
    const run = resumableCensusFixture(initial,({phase,kind,page,reply})=>{
      if (phase!==failingPhase || kind!=='page' || offers.length) return;
      if (page===3) return prefix.promise.then(()=>{
        if (++attempts===4) exhausted.resolve();
        return retryableResponse();
      });
      if (page===4) return drained.promise.then(()=>{changedReads++;return reply(conflicted);});
    });
    const result = prepareOrderFeeFootprintCsv(conn,{
      fetcher:run.fetcher,
      progress(value) {
        run.onProgress(value);
        if (value.phase===failingPhase && value.done===200) prefix.resolve();
      },
      onRetry:async details=>{offers.push(details);return true;},
    });
    const settled = result.then(()=>true,()=>true);
    try {
      await Promise.race([exhausted.promise,settled]);
      await turn();
      assert.deepEqual(offers,[],'The Retry prompt must wait for the conflicting page');
    } finally {
      prefix.resolve();
      drained.resolve();
    }
    const report = await result;
    assert.equal(changedReads,1);
    assert.deepEqual(offers,[{phase:failingPhase,page:3,done:200,total:410}]);
    assert.equal(report.sourceTotal,410);
    assert.equal(report.sourceUpperId,1230);
    assert.equal(report.count,410);
    assert.deepEqual(report.counts,{present:1,absent:407,unverified:2});
    assert.match(report.files[0].csv,/"903","unverified"\r\n"906","unverified"\r\n"909","present"/);
    assert.doesNotMatch(report.files[0].csv,/84001|84002|84003|2026-/);
    assert.equal(run.reads.filter(read=>read.kind==='head').length,1);
    const resumedPhase = run.reads.filter(read=>read.phase===failingPhase && read.kind==='page');
    for (const [page,expected] of [[1,1],[2,2],[3,4],[4,2]]) {
      assert.equal(resumedPhase.filter(read=>read.page===page && read.size===100).length,expected);
    }
    assert.deepEqual(resumedPhase.filter(read=>read.size===50).map(({page})=>page),[5,6]);
    for (const phase of ['source','verify']) {
      assert.deepEqual(run.progress.filter(event=>event.phase===phase).map(event=>event.done),[100,200,300,400,410]);
    }
  })));
});

test('retries interrupted 200 response bodies but holds received malformed JSON', {concurrency:3, timeout:10_000}, async t => {
  const variants = [
    [new DOMException('fixture-private interruption','AbortError'),true],
    [new DOMException('fixture-private interruption','TimeoutError'),true],
    [new TypeError('fixture-private interruption'),true],
    [new SyntaxError('fixture-private invalid JSON'),false],
    [new Error('fixture-private unrecognized response failure'),false],
  ];
  await Promise.all(variants.map(([cause,recoverable])=>t.test(cause.name,async()=>{
    const initial = feeRows(210), prefix = Promise.withResolvers(), offers=[];
    let attempts=0;
    const run = resumableCensusFixture(initial,({phase,kind,page,reply})=>{
      if (phase!=='source' || kind!=='page' || page!==2 || offers.length) return;
      const response=reply();
      response.json=async()=>{
        await prefix.promise;
        attempts++;
        throw cause;
      };
      return response;
    });
    const result = prepareOrderFeeFootprintCsv(conn,{
      fetcher:run.fetcher,
      progress(value) {
        run.onProgress(value);
        if (value.phase==='source' && value.done===100) prefix.resolve();
      },
      onRetry:async details=>{offers.push(details);return true;},
    });
    if (recoverable) {
      const report=await result;
      assert.deepEqual(offers,[{phase:'source',page:2,done:100,total:210}]);
      assert.deepEqual(report.counts,{present:0,absent:210,unverified:0});
      assert.equal(attempts,4);
    } else {
      await assert.rejects(result,error=>{
        assert.doesNotMatch(error.message,/fixture-private/);
        return true;
      });
      assert.deepEqual(offers,[]);
      assert.equal(attempts,1);
    }
  })));
});

test('rejects a changed committed boundary or a declined retry without exposing an export', {concurrency:2, timeout:10_000}, async t => {
  await Promise.all([true,false].map(accepted=>t.test(accepted?'boundary changed':'retry declined',async()=>{
    const initial = feeRows(310);
    const shifted = initial.map((entry,index)=>index===12?{...entry,fee_lines:[{id:83012}]}:entry);
    const prefix = Promise.withResolvers(), offers=[];
    let decision=-1;
    const run = resumableCensusFixture(initial,({kind,page,reply})=>{
      if (kind==='page' && page===2 && decision<0) return prefix.promise.then(retryableResponse);
      if (decision>=0) return reply(shifted);
    });
    const result = prepareOrderFeeFootprintCsv(conn,{
      fetcher:run.fetcher,
      progress(value) {
        run.onProgress(value);
        if (value.done===100) prefix.resolve();
      },
      onRetry:async details=>{
        offers.push(details);
        decision=run.reads.length;
        return accepted;
      },
    });
    await assert.rejects(result,accepted?/IDs or revisions changed/:/census stopped/);
    assert.deepEqual(offers,[{phase:'source',page:2,done:100,total:310}]);
    assert.deepEqual(run.reads.slice(decision).map(({kind,page})=>[kind,page]),accepted?[['page',1]]:[]);
    assert.deepEqual(run.progress,[{phase:'source',done:100,total:310}]);
  })));
});

test('retains ordinary transient transport retries for selected fees and exact windows', async()=>{
  const onRetry=()=>assert.fail('Resuming a whole fee scan is only available in the full fee scope');
  const initial = feeRows(1);
  let requests=0;
  const selected = selectedFees([initial,initial],[3]);
  const fees = await prepareOrderFeeFootprintCsv(conn,{
    sourceIds:[3],onRetry,
    fetcher:(...args)=>++requests===1?retryableResponse():selected.fetcher(...args),
  });
  assert.equal(requests,3);
  assert.deepEqual(fees.counts,{present:0,absent:1,unverified:0});

  const run = fixture(initial,({head})=>head&&run.reads.length===1?retryableResponse():undefined);
  const window = await prepareExactOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher,onRetry});
  assert.equal(window.count,1);
  assert.deepEqual(run.reads.map(({head,page})=>[head,page]),[[true,1],[true,1],[false,1],[false,1]]);
});

test('splits a transient retry boundary and reads only the needed half of the pinned 42-row tail', {timeout:15_000}, async()=>{
  const initial=feeRows(242);
  initial.at(-1).fee_lines=[{id:81500}];
  const appended=[...initial,...Array.from({length:12},(_,index)=>({...row(729+index*3,inside),fee_lines:[]}))];
  const offers=[];
  let resumeIndex=-1;
  const run=resumableCensusFixture(initial,({phase,kind,page,size,reply})=>{
    if (kind==='page' && size===100 && phase==='source' && (page===3 || page===2 && offers.length)) {
      return retryableResponse();
    }
    return reply(offers.length?appended:initial);
  });
  const report=await prepareOrderFeeFootprintCsv(conn,{
    fetcher:run.fetcher,progress:run.onProgress,
    onRetry:async details=>{offers.push(details);resumeIndex=run.reads.length;return true;},
  });
  assert.deepEqual(offers,[{phase:'source',page:3,done:200,total:242}]);
  assert.deepEqual(run.reads.slice(resumeIndex).filter(read=>read.phase==='source').map(({page,size})=>[page,size]),
    [[2,100],[2,100],[2,100],[2,100],[3,50],[4,50],[5,50]]);
  assert.deepEqual(run.reads.filter(read=>read.phase==='verify' && read.size===50).map(({page})=>page).sort((a,b)=>a-b),[3,4,5]);
  assert.equal(run.reads.filter(read=>read.kind==='head').length,1);
  assert.equal(report.sourceTotal,242);
  assert.equal(report.sourceUpperId,726);
  assert.deepEqual(report.counts,{present:1,absent:241,unverified:0});
  assert.match(report.files[0].csv,/"726","present"\r\n$/);
  assert.doesNotMatch(report.files[0].csv,/"729"|81500/);
});

test('holds count shrinkage, a duplicated split seam, or a shifted verify ID', {concurrency:3, timeout:10_000}, async t=>{
  const cases=[
    ['shrinking split total','source',3,initial=>initial.slice(0,-1)],
    ['duplicated split seam','source',4,initial=>initial.map((entry,index)=>index===150?{...entry,id:initial[149].id}:entry)],
    ['shifted verification ID','verify',4,initial=>initial.map((entry,index)=>index===159?{...entry,id:entry.id+1}:entry)],
  ];
  await Promise.all(cases.map(([label,targetPhase,targetPage,alter])=>t.test(label,async()=>{
    const initial=feeRows(211), shifted=alter(initial), offers=[];
    let shiftedReads=0;
    const run=resumableCensusFixture(initial,({phase,kind,page,size,reply})=>{
      if (kind==='page' && phase==='source' && page===2 && size===100) return retryableResponse();
      if (kind==='page' && phase===targetPhase && page===targetPage && size===50) { shiftedReads++;return reply(shifted); }
    });
    await assert.rejects(prepareOrderFeeFootprintCsv(conn,{
      fetcher:run.fetcher,progress:run.onProgress,onRetry:async details=>{offers.push(details);return true;},
    }),/IDs or revisions changed/);
    assert.deepEqual(offers,[{phase:'source',page:2,done:100,total:211}]);
    assert.equal(shiftedReads,1);
    assert.equal(run.reads.filter(read=>read.kind==='head').length,1);
  })));
});

test('preserves conflicting first-half evidence when the second half also needs a Retry', {timeout:15_000}, async()=>{
  const initial=feeRows(211), conflicting=initial.map((entry,index)=>index===110?{...entry,fee_lines:[{id:81234}]}:entry);
  const offers=[];
  const run=resumableCensusFixture(initial,({phase,kind,page,size,reply})=>{
    if (kind!=='page' || phase!=='source') return;
    if (size===100 && page===2 || size===50 && page===4 && offers.length===1) return retryableResponse();
    if (size===50 && page===3 && offers.length===1) return reply(conflicting);
  });
  const report=await prepareOrderFeeFootprintCsv(conn,{
    fetcher:run.fetcher,progress:run.onProgress,onRetry:async details=>{offers.push(details);return true;},
  });
  assert.deepEqual(offers,Array.from({length:2},()=>({phase:'source',page:2,done:100,total:211})));
  assert.equal(run.reads.filter(read=>read.kind==='head').length,1);
  assert.deepEqual(report.counts,{present:0,absent:210,unverified:1});
  assert.match(report.files[0].csv,/"330","absent"\r\n"333","unverified"\r\n"336","absent"/);
  assert.doesNotMatch(report.files[0].csv,/81234/);
});
