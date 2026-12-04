import {exportCsv} from '../../app-home/src/history-normalize.js';
import {fingerprint, positiveId} from '../../app-home/src/values.js';
import {connection, wooRead} from '../../app-home/src/woo.js';
import {parseWooOrderRevision} from './order-window-census.js';

const PAGE = 100;
const stopRetry = () => ({ok:false,status:400});
const count = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;

async function inspectPage(source, rank, size, fetcher) {
  const start = Date.now();
  const row = {requested_page:rank,per_page:size,result:'invalid_page',http_status:'',elapsed_ms:0,
    total_orders:'',returned_rows:'',first_order_id:'',last_order_id:'',projection_hash:''};
  const read = wooRead(source,async (url,options)=>{
    let response;
    try { response = await fetcher(url,options); }
    catch (error) {
      row.result = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'request_timeout' : 'source_unreachable';
      return stopRetry();
    }
    const status = response.status;
    if (Number.isInteger(status) && status >= 100 && status <= 599) row.http_status = status;
    if (!response.ok || status !== 200 || response.headers?.has('content-range')) {
      row.result = response.ok ? 'unexpected_http_response' : 'http_error';
      return stopRetry();
    }
    return {ok:true,headers:response.headers,json:async()=>{
      try { return await response.json(); }
      catch { row.result = 'body_unavailable'; return null; }
    }};
  });

  try {
    // Keep each diagnostic read independent so WooCommerce retry backoff cannot hide its status.
    const {body,total,pages} = await read('orders',{page:rank,per_page:size,orderby:'id',order:'asc',_fields:'id,date_modified_gmt'});
    const totalOrders = count(total), pageCount = count(pages);
    if (!Number.isSafeInteger(totalOrders) || totalOrders > 1_000_000 || pageCount !== Math.ceil(totalOrders/size) ||
        rank > Math.max(1,pageCount) || !Array.isArray(body) || body.length !== Math.min(size,Math.max(0,totalOrders-(rank-1)*size))) return row;
    const projection = [];
    for (const record of body) {
      const id = record?.id, revision = parseWooOrderRevision(record?.date_modified_gmt);
      if (!positiveId(id) || id <= (projection.at(-1)?.[0] ?? 0) || !Number.isFinite(revision)) return row;
      projection.push([id,revision]);
    }
    Object.assign(row,{result:'verified_page',total_orders:totalOrders,returned_rows:projection.length,
      first_order_id:projection[0]?.[0] ?? '',last_order_id:projection.at(-1)?.[0] ?? '',projection_hash:await fingerprint(projection)});
  } catch { /* Keep only the classified status, never upstream body or error text. */ }
  finally { row.elapsed_ms = Math.max(0,Date.now()-start); }
  return row;
}

export async function prepareWooOrderSourcePageAudit(conn,{page,fetcher=fetch,stop=()=>false,progress=()=>{}}={}) {
  if (!positiveId(page) || page > 10_000) throw Error('Enter a WooCommerce source page from 1 to 10,000.');
  const source = connection(conn.url,conn.key,conn.secret);
  const logicalPages = page === 1 ? [1] : [page-1,page];
  const requests = logicalPages.flatMap(rank=>[[rank,PAGE],[rank*2-1,PAGE/2],[rank*2,PAGE/2]]);
  const rows = [];
  for (const [rank,size] of requests) {
    if (stop()) throw Error('WooCommerce source page check stopped.');
    rows.push(await inspectPage(source,rank,size,fetcher));
    if (stop()) throw Error('WooCommerce source page check stopped.');
    progress({phase:'source-page',done:rows.length,total:requests.length});
  }
  return {verifiedPages:rows.filter(row=>row.result==='verified_page').length,requestCount:rows.length,
    files:[{name:'storeclone-woo-order-page-check.csv',csv:exportCsv(rows),rows:rows.length}]};
}
