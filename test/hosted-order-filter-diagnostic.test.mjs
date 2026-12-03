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
      return Response.json(readWp(metadata.filter(kind=>kind==='wordpress').length));
    }
    assert.match(new Headers(options.headers).get('Authorization') ?? '',/^Basic /);
    if (url.pathname === '/shop/wp-json/wc/v3/system_status') {
      assert.deepEqual(params,{_fields:statusFields});
      metadata.push('woocommerce');
      return Response.json(readStatus(metadata.filter(kind=>kind==='woocommerce').length));
    }
    assert.equal(url.pathname,'/shop/wp-json/wc/v3/orders');
    const {modified_after:after,modified_before:before} = params;
    const page = Number(params.page), perPage = Number(params.per_page);
    const ids = params.include?.split(',').map(Number);
    assert.equal(params.orderby,'id');
    assert.equal(params.order,'asc');
    assert.equal(params._fields,fields);
    assert.equal(options.cache,'no-store');
    assert.equal(params.dates_are_gmt,after||before?'true':undefined);
    for (const bound of [after,before].filter(Boolean)) assert.match(bound,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    const selected = rows.filter(({id,date_modified_gmt:time})=>
      (!ids||ids.includes(id))&&(!after||time>after)&&(!before||time<before)).toSorted((a,b)=>a.id-b.id);
    const body = selected.slice((page-1)*perPage,page*perPage);
    const headers = count => ({'X-WP-Total':String(count),'X-WP-TotalPages':String(Math.ceil(count/perPage))});
    const query = {after,before,page,perPage,ids,body,total:selected.length,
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
  const partitions = run.pages.filter(r=>!r.ids&&r.perPage===1);
  const expected = [[undefined,undefined,103],[undefined,lower,1],[lowerPrevious,upper,101],[upperPrevious,undefined,1]];
  assert.deepEqual(partitions.map(r=>[r.after,r.before,r.total]),[...expected,...expected]);
  const dataPages = run.pages.filter(r=>!r.ids&&r.perPage===100);
  assert.deepEqual(dataPages.map(r=>[r.after,r.before,r.page]),[1,2,1,2].map(page=>[lowerPrevious,upper,page]));
  const included = run.pages.filter(r=>r.ids&&!r.after&&!r.before);
  assert.deepEqual(included.at(-2).ids,windowRows.slice(0,100).map(({id})=>id));
  assert.deepEqual(included.at(-1).ids,[windowRows.at(-1).id]);
  assert.deepEqual(run.pages.filter(r=>r.ids&&(r.after||r.before)).map(r=>r.total),[1,0,0,1]);
  assert.doesNotMatch(JSON.stringify(report),/fixture-private|billing|ck_|cs_|authorization/i);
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
    await assert.rejects(prepareFilteredOrderWindowAuditCsv(conn,{...range,fetcher:run.fetcher}),/WooCommerce|WordPress|window/i);
    assert.equal(triggered,true);
  });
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
