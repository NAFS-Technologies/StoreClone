import {exportCsv} from '../../app-home/src/history-normalize.js';
import {positiveId} from '../../app-home/src/values.js';
import {connection, wooRead} from '../../app-home/src/woo.js';

const PAGE = 100;
const FIELDS = 'id,date_modified_gmt';
// Even with a 16-digit order ID, a part of 10,000 rows is under 512 KiB.
const CSV_PART_ROWS = 10_000;
const changed = () => Error('WooCommerce order IDs or revisions changed during the census.');
const countHeader = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;

function utcTime(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{3})?Z?$/.exec(value);
  if (!match) return NaN;
  const canonical = match[1] + (match[2] ?? '.000') + 'Z';
  const time = Date.parse(canonical);
  return Number.isFinite(time) && new Date(time).toISOString() === canonical ? time : NaN;
}

export async function prepareExactOrderWindowAuditCsv(conn, {
  modifiedAfter, modifiedBefore, fetcher = fetch, stop = () => false, progress = () => {},
} = {}) {
  const after = utcTime(modifiedAfter), before = utcTime(modifiedBefore);
  if (!Number.isFinite(after) || !Number.isFinite(before) || !modifiedAfter.endsWith('Z') ||
      !modifiedBefore.endsWith('Z') || after >= before || before > Date.now()) {
    throw Error('Enter a closed UTC order window with an inclusive start and an exclusive end.');
  }
  const source = connection(conn.url, conn.key, conn.secret);
  const checkStop = () => { if (stop()) throw Error('WooCommerce order census stopped.'); };
  const transport = wooRead(source, async (url, options) => {
    // Return a nonretryable status on stop so the transport does not start another read.
    if (stop()) return {ok:false,status:400};
    const response = await fetcher(url, {...options,cache:'no-store'});
    if (response.ok && response.headers?.has('content-range')) return {ok:false,status:206};
    return response.ok && response.status !== 200 ? {ok:false,status:response.status} : response;
  });
  async function readPage(page, size, order) {
    checkStop();
    let response;
    try {
      response = await transport('orders', {page,per_page:size,orderby:'id',order,_fields:FIELDS});
    } finally { checkStop(); }
    const total = countHeader(response.total), pages = countHeader(response.pages);
    const {body} = response;
    if (!Number.isSafeInteger(total) || total > 1_000_000 || pages !== Math.ceil(total / size) ||
        page > Math.max(1,pages) || !Array.isArray(body) ||
        body.length !== Math.min(size,Math.max(0,total - (page - 1)*size))) {
      throw Error('WooCommerce did not return a complete order page with exact counts.');
    }
    return {body,total};
  }

  const head = await readPage(1,1,'desc');
  const sourceTotal = head.total, sourceUpperId = head.body[0]?.id ?? 0;
  const upperTime = utcTime(head.body[0]?.date_modified_gmt);
  if (sourceTotal && (!positiveId(sourceUpperId) || sourceTotal > sourceUpperId || !Number.isFinite(upperTime))) {
    throw Error('WooCommerce did not return a valid starting order ID and revision.');
  }
  const pages = Math.ceil(sourceTotal / PAGE), cohort = [];

  async function pinnedPage(page) {
    const {body,total} = await readPage(page,PAGE,'asc');
    const expected = Math.min(PAGE,sourceTotal - (page - 1)*PAGE);
    if (total < sourceTotal || body.length < expected) throw changed();
    const rows = [];
    let previous = 0;
    for (const [index,row] of body.entries()) {
      const id = row?.id;
      if (!positiveId(id) || id <= previous || (id <= sourceUpperId) !== (index < expected)) throw changed();
      previous = id;
      if (index < expected) {
        const time = utcTime(row.date_modified_gmt);
        if (!Number.isFinite(time)) throw Error('WooCommerce returned an invalid order revision.');
        rows.push([id,time]);
      }
    }
    return rows;
  }

  async function scan(phase) {
    const pending = [];
    let page = 1, next = 1, active = 0, halted = false, scanned = 0, lastId = 0, lastTime;
    function refill() {
      while (!halted && next <= pages && active < 4 && pending.length < 8) pending.push(request(next++));
    }
    async function request(index) {
      active++;
      try { return [true,await pinnedPage(index)]; }
      catch (error) { halted = true; return [false,error]; }
      finally {
        active--;
        if (index !== page) refill();
      }
    }
    try {
      for (;page <= pages;page++) {
        refill();
        const [ok,value] = await pending[0];
        checkStop();
        if (!ok) throw value;
        for (const row of value) {
          const [id,time] = row;
          if (id <= lastId) throw changed();
          if (phase === 'source') cohort.push(row);
          else if (cohort[scanned]?.[0] !== id || cohort[scanned][1] !== time) throw changed();
          lastId = id;
          lastTime = time;
          scanned++;
        }
        pending.shift();
        if (page === pages && (scanned !== sourceTotal || lastId !== sourceUpperId || lastTime !== upperTime)) throw changed();
        progress({phase,done:scanned,total:sourceTotal});
      }
      if (!pages) progress({phase,done:0,total:0});
    } finally {
      halted = true;
      await Promise.all(pending);
    }
  }

  await scan('source');
  await scan('verify');
  checkStop();
  const files = [];
  let rows = [], count = 0;
  function flush() {
    files.push({name:'storeclone-pinned-order-window.csv', csv:exportCsv(rows), rows:rows.length});
    rows = [];
  }
  for (const [id,time] of cohort) {
    if (time < after || time >= before) continue;
    rows.push({source_order_id:id,modified_utc:new Date(time).toISOString()});
    count++;
    if (rows.length === CSV_PART_ROWS) flush();
  }
  if (rows.length) flush();
  if (files.length > 1) files.forEach((file,index) => { file.name = `storeclone-pinned-order-window-${index+1}.csv`; });
  return {count,sourceTotal,pages,sourceUpperId,files};
}
