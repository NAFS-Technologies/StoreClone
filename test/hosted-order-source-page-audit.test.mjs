import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareWooOrderSourcePageAudit} from '../shopify-hosted/extensions/order-audit/src/order-source-page-audit.js';

const connection = {url:'https://source.example.com/woo',key:'ck_'+ 'a'.repeat(40),secret:'cs_'+ 'b'.repeat(40)};

test('probes the exact logical page, previous boundary, and both halves without repeating failed GETs', async () => {
  const requests = [];
  const report = await prepareWooOrderSourcePageAudit(connection, {page:2,fetcher:async (input,options)=>{
    const url = new URL(input);
    const {page,per_page,order,orderby,_fields,...other} = Object.fromEntries(url.searchParams);
    const rank = Number(page), size = Number(per_page);
    requests.push([rank,size]);
    assert.equal(url.origin,'https://source.example.com');
    assert.equal(url.pathname,'/woo/wp-json/wc/v3/orders');
    assert.deepEqual({order,orderby,_fields,other},{order:'asc',orderby:'id',_fields:'id,date_modified_gmt',other:{}});
    assert.equal(options.method,'GET');
    assert.equal(options.cache,'no-store');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Basic '+btoa(connection.key+':'+connection.secret));
    if (rank===2 && size===100) return new Response('private gateway page',{status:503});
    if (rank===3 && size===50) throw new DOMException('private network detail','TimeoutError');
    const total = 190, first = (rank-1)*size;
    const rows = Array.from({length:Math.min(size,total-first)},(_,index)=>({id:1000+first+index,date_modified_gmt:'2025-12-01T08:00:00',email:'private@example.test'}));
    return Response.json(rows,{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':String(Math.ceil(total/size))}});
  }});
  assert.deepEqual(requests,[[1,100],[1,50],[2,50],[2,100],[3,50],[4,50]]);
  assert.equal(report.verifiedPages,4);
  assert.equal(report.requestCount,6);
  assert.equal(report.files[0].name,'storeclone-woo-order-page-check.csv');
  assert.match(report.files[0].csv,/requested_page,per_page,result,http_status,elapsed_ms,total_orders,returned_rows,first_order_id,last_order_id,projection_hash/);
  assert.match(report.files[0].csv,/"2","100","http_error","503","\d+","","","","",""/);
  assert.match(report.files[0].csv,/"3","50","request_timeout","","\d+","","","","",""/);
  assert.match(report.files[0].csv,/"4","50","verified_page","200","\d+","190","40","1150","1189","[a-f0-9]{64}"/);
  assert.doesNotMatch(JSON.stringify(report),/private|example\.test|ck_|cs_/);
});

test('declines inconsistent count, malformed revisions, and partial HTTP as unverified without exposing response values', async () => {
  let request = 0;
  const report = await prepareWooOrderSourcePageAudit(connection,{page:1,fetcher:async()=>{
    request++;
    if (request===1) return Response.json([{id:90,date_modified_gmt:'2025-12-01T08:00:00'}],{headers:{'X-WP-Total':'private count','X-WP-TotalPages':'1'}});
    if (request===2) return Response.json([{id:90,date_modified_gmt:'private revision'}],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
    return new Response(null,{status:206,headers:{'Content-Range':'private range'}});
  }});
  assert.equal(report.verifiedPages,0);
  assert.equal(report.requestCount,3);
  assert.match(report.files[0].csv,/"1","100","invalid_page","200"/);
  assert.match(report.files[0].csv,/"1","50","invalid_page","200"/);
  assert.match(report.files[0].csv,/"2","50","unexpected_http_response","206"/);
  assert.doesNotMatch(report.files[0].csv,/private/);
  await assert.rejects(prepareWooOrderSourcePageAudit(connection,{page:0,fetcher:()=>assert.fail('unexpected source request')}),/source page/i);
});
