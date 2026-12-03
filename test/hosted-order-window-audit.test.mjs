import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {prepareOrderWindowAuditCsv} from '../shopify-hosted/extensions/order-audit/src/order-window-audit.js';

const conn = connection('https://orders.example.com/shop','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const range = {modifiedAfter:'2026-01-02T09:00:00.000Z',modifiedBefore:'2026-01-02T10:00:00.000Z'};
const datastore = 'Automattic\\WooCommerce\\Internal\\DataStores\\Orders\\OrdersTableDataStore';
const metadata = (version = '11.2.1', hpos = true, store = datastore) => ({
  environment:{version}, settings:{HPOS_enabled:hpos,order_datastore:store},
});
const projected = 'id,date_modified_gmt';
const row = (id, time) => ({id,date_modified_gmt:`2026-01-02T${time}`});
const cohort = [
  row(900,'10:01:00'),row(899,'10:00:00'),
  ...Array.from({length:97},(_,i)=>row(400-i,'09:30:00')),
  row(303,'09:00:00'),row(302,'09:00:00'),row(301,'08:59:59'),
  ...Array.from({length:99},(_,i)=>row(300-i,'08:30:00')),
];

function fixture(rows, {status = () => metadata(), alter} = {}) {
  const pages = [], includes = [], statuses = [];
  const fetcher = async (target, options) => {
    const url = new URL(target), params = Object.fromEntries(url.searchParams);
    assert.equal(url.origin, 'https://orders.example.com');
    assert.equal(options.method,'GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    if (url.pathname === '/shop/wp-json/wc/v3/system_status') {
      assert.deepEqual(params,{_fields:'environment.version,settings.HPOS_enabled,settings.order_datastore'});
      statuses.push(status(statuses.length + 1));
      return Response.json(statuses.at(-1));
    }
    assert.equal(url.pathname,'/shop/wp-json/wc/v3/orders');
    const page = Number(params.page);
    const ids = params.include?.split(',').map(Number);
    const perPage = ids?.length ?? 100;
    assert.deepEqual(params,{page:String(ids ? 1 : page),per_page:String(perPage),orderby:ids ? 'id' : 'modified',
      order:ids ? 'asc' : 'desc',...(ids ? {include:ids.join(',')} : {}),_fields:projected});
    const occurrence = ids ? includes.push(ids) : pages.filter(number=>number===page).length + 1;
    if (!ids) pages.push(page);
    const selected = ids ? rows.filter(record=>ids.includes(record.id)).sort((a,b)=>a.id-b.id) : rows;
    const body = selected.slice((page-1)*perPage,page*perPage);
    const headers = {'X-WP-Total':String(selected.length),'X-WP-TotalPages':String(Math.ceil(selected.length/perPage))};
    return alter?.({body,headers,page,ids,occurrence}) ?? Response.json(body,{headers});
  };
  return {fetcher,pages,includes,statuses};
}

function records(files) {
  return files.flatMap(({csv,rows})=>{
    const [header,...lines] = csv.trimEnd().split(/\r?\n/);
    assert.equal(header,'source_order_id,modified_utc');
    assert.equal(lines.length,rows);
    return lines.map(line=>line.split(',').map(value=>value.replace(/^"|"$/g,'')));
  });
}

test('ordered HPOS audit reads every equal lower revision before stopping at an older witness', async t => {
  const alternative = [
    ...cohort.slice(0,2), ...cohort.slice(2,99).toReversed(), cohort[100], cohort[99], ...cohort.slice(101),
  ];
  for (const [name, rows] of [['descending ID ties',cohort],['alternative stable ID ties',alternative]]) await t.test(name,async()=>{
    const woo = fixture(rows);
    const result = await prepareOrderWindowAuditCsv(conn,{...range,fetcher:woo.fetcher});
    assert.deepEqual([result.sourceTotal,result.pages,result.count],[201,2,99]);
    assert.equal(result.sourceVersion,'11.2.1');
    assert.deepEqual(woo.pages,[1,2,1,2]);
    assert.deepEqual(woo.statuses,[metadata(),metadata()]);
    const expected = rows.slice(2,101);
    assert.deepEqual(woo.includes,[expected.map(({id})=>id).toSorted((a,b)=>a-b)]);
    assert.deepEqual(records(result.files),
      expected.map(({id,date_modified_gmt})=>[String(id),new Date(date_modified_gmt+'Z').toISOString()]));
  });
});

test('completing the exact nonempty endpoint also proves the lower boundary', async () => {
  const woo = fixture([row(899,'10:00:00'),row(303,'09:00:00')]);
  const result = await prepareOrderWindowAuditCsv(conn,{...range,fetcher:woo.fetcher});
  assert.deepEqual([result.sourceTotal,result.pages,result.count],[2,1,1]);
  assert.deepEqual(woo.pages,[1,1]);
  assert.deepEqual(woo.includes,[[303]]);
  assert.deepEqual(records(result.files),[['303',range.modifiedAfter]]);
});

test('proven empty intervals still require a stable strictly older witness', async () => {
  const woo = fixture([row(899,'10:00:00'),row(301,'08:59:59')]);
  const result = await prepareOrderWindowAuditCsv(conn,{...range,fetcher:woo.fetcher});
  assert.deepEqual([result.sourceTotal,result.pages,result.count,result.files],[2,1,0,[]]);
  assert.deepEqual(woo.pages,[1,1]);
  assert.deepEqual(woo.includes,[]);
  const falseEmpty = fixture([]);
  await assert.rejects(prepareOrderWindowAuditCsv(conn,{...range,fetcher:falseEmpty.fetcher}),/did not return an order/);
  assert.deepEqual(falseEmpty.includes,[]);
});

test('requires a reviewed stable Woo release and the exact native HPOS datastore', async t => {
  const rows = [row(303,'09:00:00'),row(301,'08:59:59')];
  for (const version of ['10.4.0','10.9.0','11.0.0','11.3.1']) await t.test(version,async()=>{
    const woo = fixture(rows,{status:()=>metadata(version)});
    const result = await prepareOrderWindowAuditCsv(conn,{...range,fetcher:woo.fetcher});
    assert.equal(result.count,1);
    assert.equal(result.sourceVersion,version);
  });
  const untrusted = [
    metadata('10.3.6'),metadata('11.4.0'),metadata('12.0.0'),metadata('11.3.1-rc.1'),metadata('11.3'),
    metadata('11.2.1','true'),metadata('11.2.1',false),metadata('11.2.1',true,'WC_Order_Data_Store_CPT'),
  ];
  for (const status of untrusted) {
    const woo = fixture(rows,{status:()=>status});
    await assert.rejects(prepareOrderWindowAuditCsv(conn,{...range,fetcher:woo.fetcher}),/requires a verified WooCommerce HPOS datastore/);
    assert.deepEqual(woo.pages,[]);
  }
});

test('partial or unordered native pages and changes between reads cannot yield a window export', async t => {
  const incomplete = /complete order page/;
  const unordered = /order 303 at 2026-01-02T09:00:00.000Z \(page 1, row 1\) followed by order 304 at 2026-01-02T09:30:00.000Z \(page 1, row 2\)/;
  const changed = /order evidence changed/;
  const failures = [
    ['missing pagination',incomplete,({body})=>Response.json(body)],
    ['short page',incomplete,({body,headers})=>Response.json(body.slice(1),{headers})],
    ['HTTP 206 despite complete-looking headers',/206/,({body,headers})=>Response.json(body,{headers,status:206})],
    ['ignored timestamp order',unordered,({body,headers})=>Response.json(body.toReversed(),{headers})],
    ['time inversion across pages',/order 303 at 2026-01-02T09:00:00.000Z \(page 1, row 100\) followed by order 999 at 2026-01-02T09:01:00.000Z \(page 2, row 1\)/,({body,headers,page})=>page===2
      ? Response.json([row(999,'09:01:00'),...body.slice(1)],{headers}) : null],
    ['repeated ID across pages',/repeated an order ID on page 2 \(version 11\.2\.1\)/,({body,headers,page})=>page===2
      ? Response.json([cohort[99],...body.slice(1)],{headers}) : null],
    ['changed equal-time ID order',changed,({body,headers,page,ids,occurrence})=>!ids&&page===1&&occurrence===2
      ? Response.json([body[0],body[1],body[3],body[2],...body.slice(4)],{headers}) : null],
    ['changed stable page count',changed,({body,headers,page})=>page===2 ? Response.json(body,{headers:{...headers,'X-WP-Total':'202'}}) : null],
    ['different recheck ID with the same count',changed,({body,headers,page,ids,occurrence})=>!ids&&page===2&&occurrence===2
      ? Response.json([{...body[0],id:199},...body.slice(1)],{headers}) : null],
    ['changed exact include revision',changed,({body,headers,ids})=>ids
      ? Response.json([{...body[0],date_modified_gmt:'2026-01-02T09:00:01'},...body.slice(1)],{headers}) : null],
  ];
  for (const [name,error,alter] of failures) await t.test(name,async()=>{
    const woo = fixture(cohort,{alter});
    await assert.rejects(prepareOrderWindowAuditCsv(conn,{...range,fetcher:woo.fetcher}),error);
    if (name==='changed exact include revision') assert.equal(woo.includes.length,1);
    else assert.deepEqual(woo.includes,[]);
  });
  const switched = fixture(cohort,{status:attempt=>metadata(attempt===1 ? '11.2.1' : '11.3.1')});
  await assert.rejects(prepareOrderWindowAuditCsv(conn,{...range,fetcher:switched.fetcher}),changed);
  assert.equal(switched.statuses.length,2);
});
