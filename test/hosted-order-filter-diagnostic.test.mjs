import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {prepareFilteredOrderWindowAuditCsv} from '../shopify-hosted/extensions/order-audit/src/order-filter-diagnostic.js';

const conn = connection('https://filter.example.com/shop','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const lower = '2026-01-02T00:00:00', upper = '2026-01-02T00:15:00';
const lowerPrevious = '2026-01-01T23:59:59', upperPrevious = '2026-01-02T00:14:59';
const range = {modifiedAfter:lower+'.000Z',modifiedBefore:upper+'.000Z'};
const fields = 'id,date_modified_gmt';
const statusFields = 'environment.version,environment.wp_version,settings.HPOS_enabled,settings.order_datastore';
const wpFields = 'gmt_offset,timezone_string';
const datastore = 'Automattic\\WooCommerce\\Internal\\DataStores\\Orders\\OrdersTableDataStore';
const status = (version = '11.2.1', hpos = true, wpVersion = '6.9.1') => ({
  environment:{version,wp_version:wpVersion,home_url:'https://fixture-private.test'},
  settings:{HPOS_enabled:hpos,order_datastore:datastore},
});
const wp = {gmt_offset:6,timezone_string:'Asia/Dhaka',name:'fixture-private'};
const row = (id,time) => ({id,date_modified_gmt:time,billing:{email:'fixture-private@example.test'}});
const older = row(71,lowerPrevious), newer = row(74,upper);
const windowRows = [row(4,lower),...Array.from({length:100},(_,i)=>row(101+i,i===99?upperPrevious:'2026-01-02T00:06:00'))];
const cohort = [older,newer,...windowRows];

function fixture(rows, {readStatus = () => status(), readWp = () => wp, alter} = {}) {
  const metadata = [], pages = [];
  let timezone;
  const fetcher = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin,'https://filter.example.com');
    assert.equal(options.method ?? 'GET','GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    const params = Object.fromEntries(url.searchParams);
    if (url.pathname === '/shop/wp-json/') {
      assert.deepEqual(params,{_fields:wpFields});
      assert.equal(new Headers(options.headers).has('Authorization'),false);
      metadata.push('wordpress');
      timezone = readWp(metadata.filter(kind=>kind==='wordpress').length);
      return Response.json(timezone);
    }
    assert.match(new Headers(options.headers).get('Authorization') ?? '',/^Basic /);
    if (url.pathname === '/shop/wp-json/wc/v3/system_status') {
      assert.deepEqual(params,{_fields:statusFields});
      metadata.push('woocommerce');
      return Response.json(readStatus(metadata.filter(kind=>kind==='woocommerce').length));
    }
    assert.equal(url.pathname,'/shop/wp-json/wc/v3/orders');
    const {modified_after:after,modified_before:before,dates_are_gmt:gmt} = params;
    const page = Number(params.page), perPage = Number(params.per_page);
    const ids = params.include?.split(',').map(Number);
    const rank = params.orderby === 'modified';
    assert.equal(params.orderby,rank?'modified':'id');
    assert.equal(params.order,rank?'desc':'asc');
    if (rank) {
      assert.equal(perPage,1);
      assert.ok(!after&&!before&&!ids);
    }
    assert.equal(params._fields,fields);
    assert.equal(options.cache,'no-store');
    if (after||before) assert.ok(['true','false'].includes(gmt));
    else assert.equal(gmt,undefined);
    for (const bound of [after,before].filter(Boolean)) assert.match(bound,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    const utc = time => gmt === 'false' && time
      ? new Date(Date.parse(time+'Z')-Number(timezone.gmt_offset)*3_600_000).toISOString().slice(0,19) : time;
    const afterUtc = utc(after), beforeUtc = utc(before);
    const selected = rows.filter(({id,date_modified_gmt:time})=>
      (!ids||ids.includes(id))&&(!afterUtc||time>afterUtc)&&(!beforeUtc||time<beforeUtc)).toSorted((a,b)=>rank?b.date_modified_gmt.localeCompare(a.date_modified_gmt)||b.id-a.id:a.id-b.id);
    const body = selected.slice((page-1)*perPage,page*perPage);
    const headers = count => ({'X-WP-Total':String(count),'X-WP-TotalPages':String(Math.ceil(count/perPage))});
    const query = {after,before,gmt,page,perPage,ids,rank,body,total:selected.length,
      reply:(records=body,count=selected.length)=>Response.json(records,{headers:headers(count)})};
    pages.push(query);
    return alter?.(query,pages) ?? query.reply();
  };
  return {fetcher,metadata,pages};
}

function resultIds(report) {
  return report.files.flatMap(({name,csv,rows})=>{
    assert.match(name,/^storeclone-order-filter-diagnostic\.csv$/);
    const [header,...lines] = csv.trimEnd().split(/\r?\n/);
    assert.equal(header,'source_order_id,modified_utc');
    assert.equal(rows,lines.length);
    return lines.map(line=>{
      const match = /^"([1-9]\d*)","(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z)"$/.exec(line);
      assert.ok(match);
      return Number(match[1]);
    });
  });
}

test('the filtered diagnostic proves all partition counts, UTC seconds and exact candidate IDs', async () => {
  const run = fixture(cohort);
  const report = await prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher});
  assert.equal(report.state,'corroborated');
  assert.equal(report.count,101);
  assert.equal(report.counts.window,101);
  assert.deepEqual(resultIds(report),windowRows.map(({id})=>id));
  assert.deepEqual(run.metadata,['woocommerce','wordpress','woocommerce','wordpress']);
  const partitions = run.pages.filter(r=>!r.rank&&!r.ids&&r.perPage===1);
  const expected = [[undefined,undefined,103],[undefined,lower,1],[lowerPrevious,upper,101],[upperPrevious,undefined,1]];
  assert.deepEqual(partitions.map(r=>[r.after,r.before,r.total]),[...expected,...expected]);
  assert.deepEqual(run.pages.filter(r=>r.rank).map(r=>r.page),[1,2,102,103,1,2,102,103]);
  const exactRead = run.pages.findIndex(r=>r.ids?.length===100&&!r.after&&!r.before);
  assert.equal(run.pages.slice(0,exactRead).filter(r=>r.rank).length,4);
  assert.equal(run.pages.slice(exactRead).filter(r=>r.rank).length,4);
  assert.match(report.scopeLimitation,/read-only.*full order census/i);
  assert.equal(run.metadata.length+run.pages.length,31);
  const dataPages = run.pages.filter(r=>!r.ids&&r.perPage===100);
  assert.deepEqual(dataPages.map(r=>[r.after,r.before,r.page]),[1,2,1,2].map(page=>[lowerPrevious,upper,page]));
  const included = run.pages.filter(r=>r.ids&&!r.after&&!r.before);
  assert.deepEqual(included.at(-2).ids,windowRows.slice(0,100).map(({id})=>id));
  assert.deepEqual(included.at(-1).ids,[windowRows.at(-1).id]);
  assert.deepEqual(run.pages.filter(r=>r.ids&&(r.after||r.before)).map(r=>r.total),[1,0,0,1]);
  assert.ok(!run.pages.some(r=>r.gmt==='false'));
  assert.doesNotMatch(JSON.stringify(report),/fixture-private|billing|ck_|cs_|authorization/i);
});

test('balanced partitions cannot hide a stable omission behind a valid newer head', async () => {
  const omitted = windowRows.at(-1);
  const run = fixture([older,newer,windowRows[0],omitted],{alter:query=>{
    if (query.ids||query.gmt!=='true') return;
    if (query.after===lowerPrevious&&query.before===upper) {
      return query.reply(query.body.filter(({id})=>id!==omitted.id),1);
    }
    if (query.after===upperPrevious&&!query.before) return query.reply(query.body,2);
  }});
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),/full order census/i);
  assert.ok(run.pages.some(query=>query.rank&&query.page===2));
});

test('fractional UTC endpoints preserve the inclusive start and exclusive end', async () => {
  const run = fixture(cohort);
  const report = await prepareFilteredOrderWindowAuditCsv(conn,{
    modifiedAfter:lower+'.001Z',modifiedBefore:upper+'.5Z',fetcher:run.fetcher,
  });
  assert.deepEqual(resultIds(report),[newer.id,...windowRows.slice(1).map(({id})=>id)]);
  assert.deepEqual(report.counts,{older:2,window:101,newer:0});
  assert.ok(run.pages.some(r=>!r.ids&&r.after===lower&&r.before==='2026-01-02T00:15:01'));
  assert.deepEqual(run.pages.filter(r=>r.rank).map(r=>r.page),[1,101,102,1,101,102]);
});

test('rank evidence must stay complete and stable after exact rereads', async t => {
  for (const [name,override] of [
    ['same-count changed revision',query=>query.reply([{...query.body[0],date_modified_gmt:'2026-01-02T00:14:58'}])],
    ['contradictory total',query=>query.reply(query.body,query.total-1)],
    ['partial HTTP response',query=>Response.json(query.body,{status:206})],
  ]) await t.test(name,async()=>{
    const run = fixture(cohort,{alter:(query,pages)=>query.rank&&query.page===2&&
      pages.some(r=>r.ids?.length===100) ? override(query) : null});
    await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>{
      assert.match(error.message,/full order census/i);
      assert.doesNotMatch(error.message,/fixture-private|billing|ck_|cs_|authorization/i);
      assert.equal(error.witnessFile,undefined);
      return true;
    });
    assert.equal(run.pages.filter(r=>r.rank&&r.page===2).length,2);
  });
});

test('stopping a rank check does not proceed to candidate reads or a report', async () => {
  let stopped = false;
  const run = fixture(cohort,{alter:query=>{if (query.rank) stopped = true;}});
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher,stop:()=>stopped}),/stopped/i);
  assert.ok(run.pages.some(r=>r.rank));
  assert.ok(!run.pages.some(r=>r.perPage===100));
});

test('a balanced empty window is corroborated only when exact boundary controls work', async () => {
  const run = fixture([older,newer]);
  const report = await prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher});
  assert.equal(report.count,0);
  assert.equal(report.state,'corroborated');
  assert.deepEqual(report.files,[]);
  assert.deepEqual(run.pages.filter(r=>r.ids&&(r.after||r.before)).map(r=>r.total),[1,0,0,1]);

  const broken = fixture([older,newer],{alter:query=>query.ids&&query.after&&query.total===0
    ? query.reply([older,newer].filter(({id})=>query.ids.includes(id)),1) : null});
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:broken.fetcher}),/WooCommerce|WordPress|boundary/i);
  assert.ok(broken.pages.some(r=>r.ids&&r.after&&r.total===0));

  const noAnchor = fixture([]);
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:noAnchor.fetcher}),/WooCommerce|WordPress|anchor/i);
  assert.ok(noAnchor.pages.some(r=>r.total===0));
});

test('rejects inconsistent bins, candidate replacement, and drift during an exact ID reread', async t => {
  const scenarios = [
    ['partition count gap',query=>!query.ids&&query.perPage===1&&query.after===lowerPrevious&&query.before===upper
      ? query.reply(query.body,100) : null],
    ['same-count changed candidate set',(query,pages)=>!query.ids&&query.perPage===100&&query.page===1&&
      pages.filter(r=>!r.ids&&r.perPage===100&&r.page===1).length===2
      ? query.reply([{...query.body[0],id:5},...query.body.slice(1)]) : null],
    ['selected row revision changed by exact ID',query=>query.ids?.length===100&&!query.after&&!query.before
      ? query.reply([{...query.body[0],date_modified_gmt:'2026-01-02T00:00:01'},...query.body.slice(1)]) : null],
  ];
  for (const [name,alter] of scenarios) await t.test(name,async()=>{
    let triggered = false;
    const run = fixture(cohort,{alter:(query,pages)=>{
      const override = alter(query,pages);
      if (override) triggered=true;
      return override;
    }});
    await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>{
      assert.match(error.message,/WooCommerce|WordPress|window/i);
      assert.equal(error.witnessFile,undefined);
      return true;
    });
    assert.equal(triggered,true);
  });
});

test('partition failure reports safe GMT and local evidence while holding a passing local comparison', async () => {
  const run = fixture(cohort,{alter:query=>{
    if (query.gmt==='true'&&!query.ids&&query.after===lowerPrevious&&query.before===upper) return query.reply([older]);
    if (query.gmt==='true'&&query.ids&&query.after===lower&&query.total===0) return query.reply([windowRows[0]],1);
  }});
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>{
    assert.equal(error.code,'FILTER_PARTITION_UNCORROBORATED');
    assert.equal(error.evidence.offsetMinutes,360);
    assert.equal(error.evidence.metadataRecheck,'matched');
    const counts = {all:103,older:1,window:101,newer:1};
    const controls = {afterPreviousSecond:'matched',afterSameSecond:'matched',beforeSameSecond:'matched',beforeNextSecond:'matched'};
    assert.deepEqual(error.evidence.gmt,{counts,heads:{older:'inside',window:'outside',newer:'inside'},
      controls:{...controls,afterSameSecond:'different'}});
    assert.deepEqual(error.evidence.local,{counts,heads:{older:'inside',window:'inside',newer:'inside'},controls});
    assert.match(error.message,/GMT counts all 103, older 1, window 101, newer 1/);
    assert.match(error.message,/GMT first rows older inside, window outside, newer inside/);
    assert.match(error.message,/GMT exact boundary controls 3 of 4 matched/);
    assert.match(error.message,/Local exact boundary controls 4 of 4 matched/);
    assert.deepEqual(error.evidence.outsideRows,[{mode:'GMT',bin:'window',sourceId:older.id,modifiedUtc:lowerPrevious+'.000Z',
      unfiltered:'matched',inBin:'missing'}]);
    assert.match(error.message,/GMT window order 71 had UTC revision 2026-01-01T23:59:59\.000Z\. Unfiltered reread matched\. Partition reread missing/);
    const disclosed = (error.message+JSON.stringify(error.evidence)).replaceAll(lowerPrevious+'.000Z','');
    assert.doesNotMatch(disclosed,/2026-|fixture-private|billing|ck_|cs_|authorization/i);
    return true;
  });
  assert.deepEqual(run.pages.filter(r=>!r.ids&&r.gmt==='false').map(r=>[r.after,r.before]),[
    [undefined,'2026-01-02T06:00:00'],['2026-01-02T05:59:59','2026-01-02T06:15:00'],['2026-01-02T06:14:59',undefined],
  ]);
  assert.ok(run.pages.some(r=>r.ids?.length===1&&r.ids[0]===windowRows[0].id&&!r.gmt));
  assert.ok(!run.pages.some(r=>r.perPage===100));
});

test('a shared out-of-range head is reread once unfiltered and separately inside each native bin', async () => {
  const anomaly = windowRows.at(-1);
  const run = fixture(cohort,{alter:query=>{
    const newerFilter = !query.before&&(query.gmt==='true'&&query.after===upperPrevious||
      query.gmt==='false'&&query.after==='2026-01-02T06:14:59');
    if (!newerFilter) return;
    if (!query.ids) return query.reply([anomaly]);
    if (query.ids[0]===anomaly.id) return query.reply([query.gmt==='false' ? {...anomaly,date_modified_gmt:upper} : anomaly],1);
  }});
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>{
    const point = {bin:'newer',sourceId:anomaly.id,modifiedUtc:upperPrevious+'.000Z',unfiltered:'matched'};
    assert.equal(error.code,'FILTER_PARTITION_UNCORROBORATED');
    assert.deepEqual(error.evidence.outsideRows,[{mode:'GMT',...point,inBin:'matched'},
      {mode:'Local',...point,inBin:'revision_changed'}]);
    assert.deepEqual(error.witnessFile,{
      name:'storeclone-order-filter-mismatch-witness.csv',
      rows:2,
      csv:'source_order_id,modified_utc,partition,filter_mode,from_utc_inclusive,before_utc_exclusive,unfiltered_reread,partition_reread\r\n' +
        `"${anomaly.id}","${upperPrevious}.000Z","newer","GMT","${new Date(range.modifiedAfter).toISOString()}","${new Date(range.modifiedBefore).toISOString()}","matched","matched"\r\n` +
        `"${anomaly.id}","${upperPrevious}.000Z","newer","Local","${new Date(range.modifiedAfter).toISOString()}","${new Date(range.modifiedBefore).toISOString()}","matched","revision_changed"\r\n`,
    });
    return true;
  });
  assert.deepEqual(run.pages.filter(r=>r.ids?.length===1&&r.ids[0]===anomaly.id).map(r=>r.gmt),[undefined,'true','false']);
});

test('late partition disambiguation stays within the existing 60-read budget', async () => {
  const rows = [older,newer,...Array.from({length:1000},(_,i)=>row(101+i,lower))];
  const run = fixture(rows,{alter:(query,pages)=>!query.ids&&query.perPage===1&&query.gmt==='true'&&query.after===lowerPrevious&&
    query.before===upper&&pages.filter(r=>!r.ids&&r.perPage===1&&r.gmt==='true'&&r.after===lowerPrevious&&r.before===upper).length===2
    ? query.reply([older],999) : null});
  await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>{
    assert.equal(error.code,'FILTER_PARTITION_UNCORROBORATED');
    assert.deepEqual(error.evidence.gmt.counts,{all:1002,older:1,window:999,newer:1});
    assert.deepEqual(error.evidence.local.counts,{all:1002,older:1,window:1000,newer:1});
    assert.equal(error.evidence.metadataRecheck,'matched');
    assert.deepEqual(error.evidence.outsideRows,[{mode:'GMT',bin:'window',sourceId:older.id,modifiedUtc:lowerPrevious+'.000Z',
      unfiltered:'unverified',inBin:'unverified'}]);
    return true;
  });
  assert.equal(run.metadata.length+run.pages.length,60);
});

test('rejects changed WooCommerce or WordPress metadata after the proofs', async t => {
  for (const [name,options] of [
    ['WooCommerce HPOS',{readStatus:pass=>status('11.2.1',pass===1)}],
    ['WordPress timezone',{readWp:pass=>pass===1?wp:{gmt_offset:0,timezone_string:'UTC'}}],
  ]) await t.test(name,async()=>{
    const run = fixture(cohort,options);
    await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),/WooCommerce|WordPress|timezone|changed/i);
    assert.ok(run.metadata.length>2);
    assert.deepEqual(run.pages.filter(r=>r.ids&&!r.after&&!r.before).at(-1).ids,[windowRows.at(-1).id]);
  });
});

test('accepts the exact reviewed WordPress 7.1.5 release', async () => {
  const run = fixture(cohort,{readStatus:()=>status('11.2.1',true,'7.1.5')});
  const report = await prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher});
  assert.equal(report.wordpressVersion,'7.1.5');
  assert.equal(report.count,101);
  assert.deepEqual(resultIds(report),windowRows.map(({id})=>id));
});

test('unsupported metadata holds all order reads and exposes only sanitized diagnostics', async t => {
  const privateValue = 'https://fixture-private.test/?key=ck_secret';
  const scenarios = [
    ['unreviewed WordPress patch',status('11.2.1',true,'7.1.6'),
      'WooCommerce 11.2.1, WordPress 7.1.6, HPOS enabled, datastore native.'],
    ['malformed values',{environment:{version:privateValue,wp_version:'7.1.5-'+privateValue},
      settings:{HPOS_enabled:'true',order_datastore:privateValue}},
      'WooCommerce unavailable, WordPress unavailable, HPOS unverified, datastore unverified.'],
    ['missing metadata',{},'WooCommerce unavailable, WordPress unavailable, HPOS unverified, datastore unverified.'],
    ['legacy datastore',{environment:{version:'11.2.1',wp_version:'7.1.5'},
      settings:{HPOS_enabled:false,order_datastore:'WC_Order_Data_Store_CPT'}},
      'WooCommerce 11.2.1, WordPress 7.1.5, HPOS disabled, datastore legacy.'],
  ];
  for (const [name,value,diagnostics] of scenarios) await t.test(name,async()=>{
    const run = fixture(cohort,{readStatus:()=>value});
    await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),error=>{
      assert.ok(error.message.endsWith(' '+diagnostics),error.message);
      assert.doesNotMatch(error.message,/fixture-private|ck_secret|WC_Order_Data_Store_CPT/);
      return true;
    });
    assert.deepEqual(run.metadata,['woocommerce']);
    assert.deepEqual(run.pages,[]);
  });
});
