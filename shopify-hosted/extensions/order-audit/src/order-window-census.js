import {exportCsv} from '../../app-home/src/history-normalize.js';
import {positiveId, sameJson} from '../../app-home/src/values.js';
import {connection, wooRead} from '../../app-home/src/woo.js';

const PAGE = 100;
const FIELDS = 'id,date_modified_gmt';
// WooCommerce only hydrates fee items when the top-level field is requested.
const FEE_FIELDS = FIELDS + ',fee_lines';
// Even with a 16-digit order ID, a part of 10,000 rows is under 512 KiB.
const CSV_PART_ROWS = 10_000;
const changed = () => Error('WooCommerce order IDs or revisions changed during the census.');
const stopped = () => Error('WooCommerce order census stopped.');
const RETRYABLE = new Set([429,502,503,504]);
class RecoverableFeeRead extends Error {
  constructor() { super('WooCommerce did not complete this fee census read.'); }
}
const countHeader = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;

function utcTime(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{3})?Z?$/.exec(value);
  if (!match) return NaN;
  const canonical = match[1] + (match[2] ?? '.000') + 'Z';
  const time = Date.parse(canonical);
  return Number.isFinite(time) && new Date(time).toISOString() === canonical ? time : NaN;
}

function orderReader(conn, fetcher, stop, fields, recover = false) {
  const source = connection(conn.url, conn.key, conn.secret);
  const checkStop = () => { if (stop()) throw stopped(); };
  const transportFor = mark => wooRead(source, async (url, options) => {
    mark?.(false);
    // Return a nonretryable status on stop so the transport does not start another read.
    if (stop()) return {ok:false,status:400};
    let response;
    try { response = await fetcher(url, {...options,cache:'no-store'}); }
    catch (error) { mark?.(true); throw error; }
    if (response.ok && response.headers?.has('content-range')) return {ok:false,status:206};
    if (response.ok && response.status !== 200) return {ok:false,status:response.status};
    mark?.(RETRYABLE.has(response.status));
    if (!mark || !response.ok) return response;
    return {ok:true,status:200,headers:response.headers,json:async()=>{
      if (typeof response.json !== 'function' || response.bodyUsed || response.body?.locked) return null;
      try { return await response.json(); }
      catch (error) {
        // A body can lose its connection after a successful response header.
        if (error instanceof TypeError || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          mark(true);
          throw error;
        }
        return null;
      }
    }};
  });
  const normalTransport = transportFor();
  async function readPage(page, size, order, ids) {
    checkStop();
    let response, transient = false;
    const transport = recover ? transportFor(value=>{transient=value;}) : normalTransport;
    try {
      response = await transport('orders', {page,per_page:size,orderby:'id',order,_fields:fields,
        ...(ids ? {include:ids.join(',')} : {})});
    } catch (error) {
      if (transient) throw new RecoverableFeeRead();
      throw error;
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

async function readPinnedCohort({readPage,checkStop}, progress, scanFees = false, onRetry) {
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
    const pending = [], drained = new Map();
    let page = 1, next = 1, active = 0, halted = false, scanned = 0, lastId = 0, lastTime, lastCommitted;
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
    function rememberPage(index, rows) {
      const previous = drained.get(index), start = (index - 1)*PAGE;
      const uncertain = previous?.uncertain ?? new Set();
      for (const [offset,row] of rows.entries()) {
        const [id] = row, earlier = previous?.rows[offset];
        const source = phase === 'verify' ? cohort[start+offset] : undefined;
        if (previous && earlier?.[0] !== id || phase === 'verify' && source?.[0] !== id) throw changed();
        if (earlier && feeState(earlier,row) === 'unverified' ||
            source && feeState(source,row) === 'unverified') uncertain.add(id);
      }
      // Keep the first projection and any disagreement within the bounded lookahead.
      drained.set(index,{rows:previous?.rows ?? rows,uncertain});
      return uncertain;
    }
    async function resume() {
      halted = true;
      const queued = await Promise.all(pending);
      checkStop();
      // A later request can already have disproved the cohort while the cursor's GET failed.
      let observedId = lastId;
      for (const [offset,[ok,value]] of queued.entries()) {
        if (!ok) {
          if (!(value instanceof RecoverableFeeRead)) throw value;
          continue;
        }
        const index = page + offset;
        if (value[0][0] <= observedId || index === pages && value.at(-1)[0] !== sourceUpperId) throw changed();
        rememberPage(index,value);
        observedId = value.at(-1)[0];
      }
      pending.length = 0;
      for (;;) {
        checkStop();
        if (await onRetry({phase,page,done:scanned,total:sourceTotal}) !== true) throw stopped();
        checkStop();
        try {
          if (lastCommitted && !sameJson(lastCommitted,await pinnedPage(page-1))) throw changed();
          break;
        } catch (error) {
          if (!(error instanceof RecoverableFeeRead)) throw error;
        }
      }
      next = page;
      halted = false;
    }
    try {
      while (page <= pages) {
        refill();
        const [ok,value] = await pending[0];
        checkStop();
        if (!ok) {
          if (!onRetry || !(value instanceof RecoverableFeeRead)) throw value;
          await resume();
          continue;
        }
        const uncertain = drained.has(page) ? rememberPage(page,value) : null;
        for (const row of value) {
          const [id,time] = row;
          if (id <= lastId) throw changed();
          if (phase === 'source') cohort.push(uncertain?.has(id) ? [...row,true] : row);
          else {
            const first = cohort[scanned];
            if (first?.[0] !== id || !scanFees && first[1] !== time) throw changed();
            if (scanFees) {
              const conflicting = uncertain?.has(id) || first[3] ||
                id === sourceUpperId && feeState(headFeeProjection,row) === 'unverified';
              cohort[scanned] = [id,conflicting ? 'unverified' : feeState(first,row)];
            }
          }
          lastId = id;
          lastTime = time;
          scanned++;
        }
        pending.shift();
        drained.delete(page);
        if (page === pages && (scanned !== sourceTotal || lastId !== sourceUpperId || !scanFees && lastTime !== upperTime)) throw changed();
        if (onRetry) lastCommitted = value;
        progress({phase,done:scanned,total:sourceTotal});
        page++;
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
  sourceIds, fetcher = fetch, stop = () => false, progress = () => {}, onRetry,
} = {}) {
  let ids;
  if (sourceIds !== undefined) {
    if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.length > PAGE ||
        ![...sourceIds].every(positiveId) || new Set(sourceIds).size !== sourceIds.length) {
      throw Error('Enter 1 to 100 distinct numeric WooCommerce order IDs.');
    }
    ids = [...sourceIds].sort((a,b)=>a-b);
  }
  const retry = !ids && typeof onRetry === 'function' ? onRetry : undefined;
  const reader = orderReader(conn,fetcher,stop,FEE_FIELDS,Boolean(retry));
  const {cohort,...scope} = ids ? await readSelectedFeeCohort(reader,ids,progress) : await readPinnedCohort(reader,progress,true,retry);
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
