import {exportCsv} from '../../app-home/src/history-normalize.js';
import {positiveId} from '../../app-home/src/values.js';
import {connection, wooRead} from '../../app-home/src/woo.js';

const PAGE = 100;
const FIELDS = 'id,date_modified_gmt';
// WooCommerce only hydrates fee items when the top-level field is requested.
const FEE_FIELDS = FIELDS + ',fee_lines';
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

function orderReader(conn, fetcher, stop, fields) {
  const source = connection(conn.url, conn.key, conn.secret);
  const checkStop = () => { if (stop()) throw Error('WooCommerce order census stopped.'); };
  const transport = wooRead(source, async (url, options) => {
    // Return a nonretryable status on stop so the transport does not start another read.
    if (stop()) return {ok:false,status:400};
    const response = await fetcher(url, {...options,cache:'no-store'});
    if (response.ok && response.headers?.has('content-range')) return {ok:false,status:206};
    return response.ok && response.status !== 200 ? {ok:false,status:response.status} : response;
  });
  async function readPage(page, size, order, ids) {
    checkStop();
    let response;
    try {
      response = await transport('orders', {page,per_page:size,orderby:'id',order,_fields:fields,
        ...(ids ? {include:ids.join(',')} : {})});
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
  return {readPage,checkStop};
}

function feeLineIdentity(lines) {
  if (!Array.isArray(lines)) return null;
  const ids = new Set();
  for (const line of lines) {
    if (!positiveId(line?.id) || ids.has(line.id)) return null;
    ids.add(line.id);
  }
  return [...ids].sort((a,b)=>a-b).join(',');
}

function feeProjection(row) {
  return [row.id,utcTime(row.date_modified_gmt),feeLineIdentity(row.fee_lines)];
}

function feeState([,startingTime,startingFees], [,time,fees]) {
  if (!Number.isFinite(time) || time !== startingTime || fees === null || fees !== startingFees) return 'unverified';
  return fees ? 'present' : 'absent';
}

async function readPinnedCohort({readPage,checkStop}, progress, scanFees = false) {
  const head = await readPage(1,1,'desc');
  const sourceTotal = head.total, sourceUpperId = head.body[0]?.id ?? 0;
  const upperTime = utcTime(head.body[0]?.date_modified_gmt);
  if (sourceTotal && (!positiveId(sourceUpperId) || sourceTotal > sourceUpperId || !Number.isFinite(upperTime))) {
    throw Error('WooCommerce did not return a valid starting order ID and revision.');
  }
  const pages = Math.ceil(sourceTotal / PAGE), cohort = [];
  const headFeeProjection = scanFees && sourceTotal ? feeProjection(head.body[0]) : null;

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
        const projection = scanFees ? feeProjection(row) : [id,utcTime(row.date_modified_gmt)];
        if (!scanFees && !Number.isFinite(projection[1])) throw Error('WooCommerce returned an invalid order revision.');
        rows.push(projection);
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
          else {
            const first = cohort[scanned];
            if (first?.[0] !== id || !scanFees && first[1] !== time) throw changed();
            if (scanFees) cohort[scanned] = [id,id === sourceUpperId && feeState(headFeeProjection,row) === 'unverified'
              ? 'unverified' : feeState(first,row)];
          }
          lastId = id;
          lastTime = time;
          scanned++;
        }
        pending.shift();
        if (page === pages && (scanned !== sourceTotal || lastId !== sourceUpperId || !scanFees && lastTime !== upperTime)) throw changed();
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
  return {cohort,sourceTotal,pages,sourceUpperId};
}

function writeCensusCsv(records, filename) {
  const files = [];
  let rows = [], count = 0;
  function flush() {
    files.push({name:`${filename}.csv`,csv:exportCsv(rows),rows:rows.length});
    rows = [];
  }
  for (const record of records) {
    rows.push(record);
    count++;
    if (rows.length === CSV_PART_ROWS) flush();
  }
  if (rows.length) flush();
  if (files.length > 1) files.forEach((file,index) => { file.name = `${filename}-${index+1}.csv`; });
  return {count,files};
}

export async function prepareExactOrderWindowAuditCsv(conn, {
  modifiedAfter, modifiedBefore, fetcher = fetch, stop = () => false, progress = () => {},
} = {}) {
  const after = utcTime(modifiedAfter), before = utcTime(modifiedBefore);
  if (!Number.isFinite(after) || !Number.isFinite(before) || !modifiedAfter.endsWith('Z') ||
      !modifiedBefore.endsWith('Z') || after >= before || before > Date.now()) {
    throw Error('Enter a closed UTC order window with an inclusive start and an exclusive end.');
  }
  const {cohort,...scope} = await readPinnedCohort(orderReader(conn,fetcher,stop,FIELDS),progress);
  function* records() {
    for (const [id,time] of cohort) if (time >= after && time < before) {
      yield {source_order_id:id,modified_utc:new Date(time).toISOString()};
    }
  }
  return {...scope,...writeCensusCsv(records(),'storeclone-pinned-order-window')};
}

async function readSelectedFeeCohort({readPage,checkStop}, ids, progress) {
  async function readExact(phase) {
    const {body,total} = await readPage(1,ids.length,'asc',ids);
    if (total !== ids.length || body.some((row,index)=>row?.id !== ids[index])) {
      throw Error('WooCommerce did not return every requested order ID exactly once.');
    }
    progress({phase,done:total,total});
    return body.map(feeProjection);
  }
  const starting = await readExact('source');
  const rechecked = await readExact('verify');
  checkStop();
  return {cohort:rechecked.map((row,index)=>[row[0],feeState(starting[index],row)]),
    sourceTotal:ids.length,pages:1,sourceUpperId:ids.at(-1)};
}

export async function prepareOrderFeeFootprintCsv(conn, {
  sourceIds, fetcher = fetch, stop = () => false, progress = () => {},
} = {}) {
  let ids;
  if (sourceIds !== undefined) {
    if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.length > PAGE ||
        ![...sourceIds].every(positiveId) || new Set(sourceIds).size !== sourceIds.length) {
      throw Error('Enter 1 to 100 distinct numeric WooCommerce order IDs.');
    }
    ids = [...sourceIds].sort((a,b)=>a-b);
  }
  const reader = orderReader(conn,fetcher,stop,FEE_FIELDS);
  const {cohort,...scope} = ids ? await readSelectedFeeCohort(reader,ids,progress) : await readPinnedCohort(reader,progress,true);
  const counts = {present:0,absent:0,unverified:0};
  function* records() {
    for (const [id,state] of cohort) {
      counts[state]++;
      yield {source_order_id:id,fee_state:state};
    }
  }
  const report = writeCensusCsv(records(),'storeclone-order-fee-footprint');
  return {...scope,...report,counts};
}
