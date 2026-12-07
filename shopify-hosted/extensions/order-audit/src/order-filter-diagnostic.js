import {exportCsv} from '../../app-home/src/history-normalize.js';
import {positiveId, sameJson} from '../../app-home/src/values.js';
import {wooApiConnection, wooApiOrigin, wooRead} from '../../app-home/src/woo.js';

const ORDER_FIELDS = 'id,date_modified_gmt';
const STATUS_FIELDS = 'environment.version,environment.wp_version,settings.HPOS_enabled,settings.order_datastore';
const HPOS_ORDER_STORE = 'Automattic\\WooCommerce\\Internal\\DataStores\\Orders\\OrdersTableDataStore';
const WORDPRESS = new Set(['6.8.5','6.9','6.9.1','6.9.2','6.9.3','6.9.4','6.9.5','7.0','7.0.1','7.0.2','7.0.3','7.0.4','7.1','7.1.5']);
const PAGE = 100, MAX_CANDIDATES = 1_000, MAX_REQUESTS = 60;
const SECOND = 1_000, WEEK = 604_800_000, MODERN_DHAKA = Date.UTC(2010,0,2);
const fullCensus = 'Use the full order census to verify coverage.';
const changed = () => Object.assign(Error('WooCommerce filtered order evidence changed during the diagnostic. ' + fullCensus),{code:'FILTER_SOURCE_CHANGED'});
const rankHold = () => Error('WooCommerce could not verify the order window against its unfiltered modification order. ' + fullCensus);
const timestamp = time => new Date(time).toISOString();
const literal = time => timestamp(time).slice(0,19);

function utcTime(value, explicit) {
  if (typeof value !== 'string' || !(explicit
    ? /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
    : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.000)?Z?$/).test(value)) return NaN;
  const time = Date.parse(explicit ? value : value.slice(0,19) + 'Z');
  return Number.isFinite(time) && literal(time) === value.slice(0,19) ? time : NaN;
}

function timezoneProof(value, after) {
  const {timezone_string:zone,gmt_offset:offset} = value ?? {};
  const minutes = (typeof offset === 'number' || typeof offset === 'string' && /^[+-]?\d{1,2}(?:\.\d{1,2})?$/.test(offset))
    ? Number(offset) * 60 : NaN;
  if (Number.isInteger(minutes) && Math.abs(minutes) <= 840 && minutes % 15 === 0) {
    const formatted = (minutes < 0 ? '-' : '+') + String(Math.floor(Math.abs(minutes) / 60)).padStart(2,'0') + ':' + String(Math.abs(minutes) % 60).padStart(2,'0');
    if (zone === '' || zone === formatted || zone === 'UTC' && minutes === 0) return {timezone:minutes ? formatted : 'UTC', zone, minutes};
    if (zone === 'Asia/Dhaka' && minutes === 360 && after >= MODERN_DHAKA) return {timezone:zone, zone, minutes};
  }
  throw Error('The diagnostic requires a verified UTC or supported fixed WordPress timezone. ' + fullCensus);
}

function dateFilter(after, before, offsetMinutes) {
  // The optional local probe uses HPOS's separate local-wall-clock conversion to GMT.
  const wall = time => literal(time + (offsetMinutes ?? 0) * 60_000);
  return {dates_are_gmt:offsetMinutes === undefined, ...(after === undefined ? {} : {modified_after:wall(after)}),
    ...(before === undefined ? {} : {modified_before:wall(before)})};
}

function countHeader(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;
}

function metadataError(sourceVersion, wordpressVersion, {HPOS_enabled:enabled,order_datastore:datastore}) {
  const version = value => typeof value === 'string' && /^\d{1,2}\.\d{1,2}(?:\.\d{1,3})?$/.test(value) ? value : 'unavailable';
  const hpos = enabled === true ? 'enabled' : enabled === false ? 'disabled' : 'unverified';
  const storage = datastore === HPOS_ORDER_STORE ? 'native' : datastore === 'WC_Order_Data_Store_CPT' ? 'legacy' : 'unverified';
  return Error('The diagnostic requires reviewed WooCommerce and WordPress versions with the native HPOS datastore. ' + fullCensus +
    ` WooCommerce ${version(sourceVersion)}, WordPress ${version(wordpressVersion)}, HPOS ${hpos}, datastore ${storage}.`);
}

async function readPage(read, filter, page = 1, size = 1) {
  const result = await read('orders', {page, per_page:size, orderby:'id', order:'asc', _fields:ORDER_FIELDS,...filter});
  const total = countHeader(result.total), pages = countHeader(result.pages);
  if (!Number.isSafeInteger(total) || total > 1_000_000 || pages !== Math.ceil(total / size) ||
      page > Math.max(1,pages) || !Array.isArray(result.body) ||
      result.body.length !== Math.min(size,Math.max(0,total - (page - 1) * size))) {
    throw Error('WooCommerce did not return a complete order page with exact counts. ' + fullCensus);
  }
  let last = 0;
  const rows = result.body.map(row => {
    const time = utcTime(row?.date_modified_gmt,false);
    if (!positiveId(row?.id) || row.id <= last || !Number.isFinite(time)) {
      throw Error('WooCommerce did not return valid order revisions in the requested order. ' + fullCensus);
    }
    last = row.id;
    return [row.id,time];
  });
  return {total,rows};
}

async function exactRows(read, expected, filter = {}, include = expected) {
  const checks = include.map(([id]) => id).join(',');
  const observed = await readPage(read,{...filter,include:checks},1,include.length);
  if (observed.total !== expected.length || !sameJson(observed.rows,expected)) throw changed();
}

function boundaryControls(time, filter = dateFilter) {
  return {
    afterPreviousSecond:[filter(time - SECOND),true], afterSameSecond:[filter(time),false],
    beforeSameSecond:[filter(undefined,time),false], beforeNextSecond:[filter(undefined,time + SECOND),true],
  };
}

function headRevision(observed, id, time) {
  if (observed?.total === 0) return 'missing';
  if (observed?.total !== 1 || observed.rows[0]?.[0] !== id) return 'unverified';
  return observed.rows[0][1] === time ? 'matched' : 'revision_changed';
}

function partitionHold(evidence, after, before) {
  const summary = (label, mode) => {
    const counts = mode.counts && Object.entries(mode.counts).map(([bin,count])=>`${bin} ${count}`).join(', ');
    const heads = mode.heads && Object.entries(mode.heads).map(([bin,verdict])=>`${bin} ${verdict}`).join(', ');
    const matched = mode.controls && Object.values(mode.controls).filter(verdict=>verdict === 'matched').length;
    return `${label} counts ${counts ?? 'unavailable'}. ${label} first rows ${heads ?? 'unavailable'}. ` +
      `${label} exact boundary controls ${matched === null ? 'unverified' : `${matched} of 4 matched`}.`;
  };
  const outside = evidence.outsideRows.map(row=>
    `${row.mode} ${row.bin} order ${row.sourceId} had UTC revision ${row.modifiedUtc}. ` +
    `Unfiltered reread ${row.unfiltered.replace('_',' ')}. Partition reread ${row.inBin.replace('_',' ')}.`).join(' ');
  const csv = exportCsv(evidence.outsideRows.map(({sourceId,modifiedUtc,bin,mode,unfiltered,inBin})=>({
    source_order_id:sourceId,modified_utc:modifiedUtc,partition:bin,filter_mode:mode,
    from_utc_inclusive:timestamp(after),before_utc_exclusive:timestamp(before),
    unfiltered_reread:unfiltered,partition_reread:inBin,
  })));
  const witnessFile = csv ? {name:'storeclone-order-filter-mismatch-witness.csv',csv,rows:evidence.outsideRows.length} : undefined;
  return Object.assign(Error('WooCommerce did not corroborate the order interval with its surrounding counts. ' +
    `${summary('GMT',evidence.gmt)} ${evidence.local ? summary('Local',evidence.local) : 'Local comparison unavailable.'} ` +
    `WordPress UTC offset ${evidence.offsetMinutes} minutes. Source metadata recheck ${evidence.metadataRecheck}.` + (outside ? ' ' + outside : '') + ' ' + fullCensus),
    {code:'FILTER_PARTITION_UNCORROBORATED',evidence,witnessFile});
}

export async function prepareFilteredOrderWindowAuditCsv(conn, {
  modifiedAfter, modifiedBefore, fetcher = fetch, stop = () => false, progress = () => {},
} = {}) {
  const after = utcTime(modifiedAfter,true), before = utcTime(modifiedBefore,true);
  if (!Number.isFinite(after) || !Number.isFinite(before) || after >= before || before > Date.now() || before - after > WEEK) {
    throw Error('Enter a closed UTC window of up to seven days.');
  }
  const source = wooApiConnection(conn);
  const checkStop = () => { if (stop()) throw Error('WooCommerce filtered order diagnostic stopped.'); };
  let reads = 0;
  const request = async (url,options) => {
    checkStop();
    if (++reads > MAX_REQUESTS) return {ok:false,status:400};
    const response = await fetcher(url,{...options,cache:'no-store'});
    checkStop();
    if (response.ok && response.headers?.has('content-range')) return {ok:false,status:206};
    return response.ok && response.status !== 200 ? {ok:false,status:response.status} : response;
  };
  const woo = wooRead(source,request);
  const read = async (...args) => {
    checkStop();
    try { return await woo(...args); }
    catch { throw Error('WooCommerce order evidence could not be read. ' + fullCensus); }
    finally { checkStop(); }
  };
  async function readMetadata() {
    let status;
    try { ({body:status} = await read('system_status',{_fields:STATUS_FIELDS})); }
    catch { checkStop(); throw Error('The WooCommerce order datastore could not be verified. ' + fullCensus); }
    const sourceVersion = status?.environment?.version, wordpressVersion = status?.environment?.wp_version;
    const settings = status?.settings ?? {};
    if (sourceVersion !== '11.2.1' || !WORDPRESS.has(wordpressVersion) ||
        settings.HPOS_enabled !== true || settings.order_datastore !== HPOS_ORDER_STORE) {
      throw metadataError(sourceVersion,wordpressVersion,settings);
    }
    const index = new URL(wooApiOrigin(source) + '/wp-json/');
    index.searchParams.set('_fields','gmt_offset,timezone_string');
    let timezone;
    try {
      const response = await request(index.href,{method:'GET',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
        headers:{Accept:'application/json'},signal:AbortSignal.timeout(30_000)});
      if (!response.ok) throw Error();
      timezone = await response.json();
    } catch { checkStop(); throw Error('The WordPress timezone could not be verified. ' + fullCensus); }
    checkStop();
    return {sourceVersion,wordpressVersion,...timezoneProof(timezone,after)};
  }

  // HPOS revisions have whole-second precision and the date filters are strict.
  const startSecond = Math.ceil(after / SECOND) * SECOND, endSecond = Math.ceil(before / SECOND) * SECOND;
  const filters = offset => ({all:{},older:dateFilter(undefined,startSecond,offset),
    window:dateFilter(startSecond - SECOND,endSecond,offset),newer:dateFilter(endSecond - SECOND,undefined,offset)});
  const gmtFilters = filters(), windowFilter = gmtFilters.window;
  const within = time => time >= after && time < before;
  const side = time => time < after ? -1 : time < before ? 0 : 1;
  const outsideRevisions = new Set();
  function compareWitnesses(previous, current, mismatch = changed) {
    if (previous.length !== current.length) throw mismatch();
    for (const [index,[id,time]] of previous.entries()) {
      const [seen,revision] = current[index];
      if (id !== seen) throw mismatch();
      if (time === revision) continue;
      const bin = side(time);
      if (!bin || side(revision) !== bin) throw mismatch();
      outsideRevisions.add(id);
    }
  }
  function anchorRows(partition, ranks) {
    const anchors = new Map();
    for (const row of [...ranks,...Object.values(partition).flatMap(({rows})=>rows)]) {
      if (anchors.has(row[0]) && !sameJson(anchors.get(row[0]),row)) throw changed();
      anchors.set(row[0],row);
    }
    return [...anchors.values()].sort((a,b)=>a[0]-b[0]);
  }
  async function rereadWitnesses(points) {
    if (!points.length) return [];
    const ids = points.map(([id])=>id).join(',');
    const observed = await readPage(read,{include:ids},1,points.length);
    if (observed.total !== points.length) throw changed();
    compareWitnesses(points,observed.rows);
    return observed.rows;
  }
  async function observePartition(criteria) {
    const bins = Object.entries(criteria);
    const observed = await Promise.allSettled(bins.map(([,filter])=>readPage(read,filter)));
    return Object.fromEntries(observed.map((result,index)=>{
      if (result.status === 'rejected') throw result.reason;
      return [bins[index][0],result.value];
    }));
  }
  function partitionEvidence(partition) {
    const fits = {older:time=>time < after,window:within,newer:time=>time >= before};
    if (!partition) return {counts:null,heads:null};
    return {counts:Object.fromEntries(Object.entries(partition).map(([bin,{total}])=>[bin,total])),
      heads:Object.fromEntries(Object.entries(fits).map(([bin,accept])=>{
        const time = partition[bin].rows[0]?.[1];
        return [bin,time === undefined ? 'empty' : accept(time) ? 'inside' : 'outside'];
      }))};
  }
  const controlPoint = (points, metadata) => points.filter(([,time])=>metadata.zone !== 'Asia/Dhaka' || time >= MODERN_DHAKA)
    .sort((a,b)=>Math.abs(a[1]-after)-Math.abs(b[1]-after))[0];
  async function optional(probe) {
    try { return await probe(); }
    catch { checkStop(); return null; }
  }
  async function probeBoundaries(control, filter) {
    const point = [control], checks = Object.entries(boundaryControls(control[1],filter));
    const results = await Promise.allSettled(checks.map(([, [params,wanted]])=>exactRows(read,wanted ? point : [],params,point)));
    checkStop();
    return Object.fromEntries(results.map((result,index)=>[checks[index][0],result.status === 'fulfilled' ? 'matched' :
      result.reason?.code === 'FILTER_SOURCE_CHANGED' ? 'different' : 'unverified']));
  }
  async function probeOutsideHeads(modes) {
    const details = [], unfiltered = new Map();
    const reread = (id, filter = {}) => reads < MAX_REQUESTS
      ? optional(()=>readPage(read,{...filter,include:String(id)})) : null;
    for (const [mode,observed,heads,criteria] of modes) {
      for (const [bin,verdict] of Object.entries(heads ?? {})) {
        if (verdict !== 'outside') continue;
        const [id,time] = observed[bin].rows[0];
        if (!unfiltered.has(id)) unfiltered.set(id,await reread(id));
        const inBin = await reread(id,criteria[bin]);
        details.push({mode,bin,sourceId:id,modifiedUtc:timestamp(time),unfiltered:headRevision(unfiltered.get(id),id,time),
          inBin:headRevision(inBin,id,time)});
      }
    }
    checkStop();
    return details;
  }
  async function readPartition(metadata) {
    const partition = await observePartition(gmtFilters), gmt = partitionEvidence(partition);
    const {all,older,window,newer} = gmt.counts;
    if (all && all === older + window + newer && !Object.values(gmt.heads).includes('outside')) return partition;

    const localFilters = filters(metadata.minutes), alternate = await optional(()=>observePartition(localFilters));
    const points = [partition,alternate].filter(Boolean).flatMap(observed=>Object.values(observed).flatMap(({rows})=>rows));
    const control = controlPoint(points,metadata);
    const confirmed = control && await optional(async()=>{ await exactRows(read,[control]); return true; });
    const recheck = await optional(readMetadata);
    const gmtControls = confirmed ? await probeBoundaries(control,dateFilter) : null;
    const localControls = confirmed ? await probeBoundaries(control,(a,b)=>dateFilter(a,b,metadata.minutes)) : null;
    const local = partitionEvidence(alternate);
    const outsideRows = await probeOutsideHeads([['GMT',partition,gmt.heads,gmtFilters],['Local',alternate,local.heads,localFilters]]);
    throw partitionHold({offsetMinutes:metadata.minutes,metadataRecheck:recheck ? sameJson(metadata,recheck) ? 'matched' : 'changed' : 'unverified',
      gmt:{...gmt,controls:gmtControls},local:alternate || localControls ? {...local,controls:localControls} : null,outsideRows},after,before);
  }

  async function readBoundaryRanks(partition) {
    const total = partition.all.total;
    const newer = partition.newer.total, throughWindow = newer + partition.window.total;
    // Count from the newest end. Equal revisions have an ID tie-breaker in the reviewed REST controller.
    const checks = [[newer,before,true],[newer+1,before,false],[throughWindow,after,true],[throughWindow+1,after,false]]
      .filter(([rank])=>rank > 0 && rank <= total);
    const ranks = [...new Set(checks.map(([rank])=>rank))].sort((a,b)=>a-b);
    const results = await Promise.allSettled(ranks.map(rank=>readPage(read,{orderby:'modified',order:'desc'},rank)));
    checkStop();
    const rows = new Map(), ids = new Set();
    let previous;
    for (const [i,result] of results.entries()) {
      if (result.status==='rejected'||result.value.total!==total) throw rankHold();
      const [row] = result.value.rows;
      if (ids.has(row[0]) || previous && (row[1]>previous[1] || row[1]===previous[1]&&row[0]>=previous[0])) throw rankHold();
      rows.set(ranks[i],row);
      ids.add(row[0]);
      previous = row;
    }
    if (checks.some(([rank,bound,atOrAfter])=>(rows.get(rank)[1]>=bound)!==atOrAfter)) throw rankHold();
    return [...rows.values()];
  }

  async function readCandidates(partition, phase) {
    const total = partition.window.total;
    const rows = [];
    for (let page = 1; page <= Math.ceil(total / PAGE); page++) {
      const result = await readPage(read,windowFilter,page,PAGE);
      if (result.total !== total || rows.length && result.rows[0]?.[0] <= rows.at(-1)[0] ||
          result.rows.some(([,time])=>!within(time))) throw changed();
      rows.push(...result.rows);
      progress({phase,done:rows.length,total});
    }
    if (!sameJson(rows.slice(0,1),partition.window.rows)) throw changed();
    return rows;
  }

  const metadata = await readMetadata(), first = await readPartition(metadata);
  if (first.window.total > MAX_CANDIDATES) throw Error('The window exceeds 1,000 candidate orders. Use a shorter interval or the full order census.');
  const firstRanks = await readBoundaryRanks(first);
  const candidates = await readCandidates(first,'source');
  const candidateTimes = new Map(candidates);
  if (firstRanks.some(([id,time])=>within(time)&&candidateTimes.get(id)!==time)) throw rankHold();
  const witnessed = await rereadWitnesses(anchorRows(first,firstRanks));
  const control = controlPoint(witnessed.filter(([,time])=>within(time)),metadata) ?? controlPoint(witnessed,metadata);
  if (!control) throw Error('WooCommerce did not return a suitable order for checking exact date boundaries. ' + fullCensus);
  const point = [control];
  for (const [params,wanted] of Object.values(boundaryControls(control[1]))) await exactRows(read,wanted ? point : [],params,point);

  const final = await readPartition(metadata);
  for (const [bin,observed] of Object.entries(final)) {
    if (observed.total !== first[bin].total) throw changed();
    compareWitnesses(first[bin].rows,observed.rows);
  }
  const finalRanks = await readBoundaryRanks(final);
  compareWitnesses(firstRanks,finalRanks,rankHold);
  const finalPoints = anchorRows(final,finalRanks);
  compareWitnesses(witnessed,finalPoints);

  const verified = await readCandidates(final,'verify');
  if (!sameJson(candidates,verified)) throw changed();
  for (let start = 0; start < candidates.length; start += PAGE) {
    await exactRows(read,candidates.slice(start,start + PAGE));
    progress({phase:'details',done:Math.min(start + PAGE,candidates.length),total:candidates.length});
  }
  await exactRows(read,finalPoints);
  const closingWindow = await readPage(read,windowFilter);
  if (!sameJson(closingWindow,final.window)) throw changed();
  if (!sameJson(metadata,await readMetadata())) throw changed();
  checkStop();

  const csv = exportCsv(candidates.map(([id,time])=>({source_order_id:id,modified_utc:timestamp(time)})));
  return {state:'corroborated',count:candidates.length,sourceTotal:first.all.total,pages:Math.ceil(candidates.length / PAGE),
    counts:{older:first.older.total,window:first.window.total,newer:first.newer.total},
    outsideRevisionsVerified:outsideRevisions.size,
    sourceVersion:metadata.sourceVersion,wordpressVersion:metadata.wordpressVersion,timezone:metadata.timezone,
    scopeLimitation:'This read-only check corroborates window boundaries against unfiltered order ranks. ' + fullCensus,
    files:csv ? [{name:'storeclone-order-filter-diagnostic.csv',csv,rows:candidates.length}] : []};
}
