import {fingerprint,positiveId,utf8} from '../../app-home/src/values.js';

const PAGE = 100, HALF_PAGE = PAGE / 2, LOOKAHEAD = 8;
const MAX_ORDERS = 1_000_000;
// Admin extensions share a 5 MiB store entry. Leave room for other app data.
const MAX_BYTES = 2 * 1024 * 1024;
const FIRST_TIME = Date.parse('0000-01-01T00:00:00.000Z');
const LAST_TIME = Date.parse('9999-12-31T23:59:59.999Z');
const invalid = () => Object.assign(Error('The order census checkpoint is invalid.'),{code:'ORDER_CENSUS_CHECKPOINT_CORRUPT'});
const capacity = () => Error('The order census checkpoint exceeds browser storage capacity.');
const storageError = () => Error('Browser storage could not access the order census checkpoint.');
const validTime = value => Number.isSafeInteger(value) && value >= FIRST_TIME && value <= LAST_TIME;

function parseBound(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) return NaN;
  const iso = value.length === 20 ? value.slice(0,-1)+'.000Z' : value;
  const time = Date.parse(iso);
  return validTime(time) && new Date(time).toISOString() === iso ? time : NaN;
}

function validOrigin(origin) {
  if (typeof origin !== 'string' || origin.length > 1000) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      /^(?:\/[A-Za-z0-9_.~-]+)*\/?$/.test(url.pathname) && origin === url.origin + url.pathname.replace(/\/+$/,'');
  } catch { return false; }
}

function validScope(scope) {
  return Array.isArray(scope) && scope.length === 3 && validOrigin(scope[0]) &&
    validTime(scope[1]) && validTime(scope[2]) && scope[1] < scope[2];
}

function revisionMatches(oldTime, time, after, before) {
  return oldTime === time || oldTime < after && time < after || oldTime >= before && time >= before;
}

function orderedIds(ids, max, limit) {
  if (!Array.isArray(ids) || ids.length > limit) throw invalid();
  let previous = 0;
  for (const id of ids) {
    if (!positiveId(id) || id <= previous || id > max) throw invalid();
    previous = id;
  }
}

function validate(state, [,after,before]) {
  const {sourceTotal,sourceUpperId,upperTime,phase,page,cohort,boundary,outsideChanges,splitPages,lookahead = []} = state;
  if (!positiveId(sourceTotal) || sourceTotal > MAX_ORDERS || !positiveId(sourceUpperId) ||
      sourceUpperId < sourceTotal || !validTime(upperTime)) throw invalid();
  const pages = Math.ceil(sourceTotal / PAGE);
  if (!positiveId(page) || page > pages+1 || !['source','verify'].includes(phase)) throw invalid();
  if (phase === 'verify' && page > pages) throw invalid();
  const boundaryStart = Math.max(0,(page-2)*PAGE);
  const committed = Math.min(sourceTotal,(page-1)*PAGE);
  const expectedPrefix = phase === 'source' ? committed : sourceTotal;

  function validateRows(rows, count, start, prior = 0, reference) {
    if (!Array.isArray(rows) || rows.length !== count) throw invalid();
    for (const [offset,row] of rows.entries()) {
      if (!Array.isArray(row) || row.length !== 2) throw invalid();
      const [id,time] = row, index = start+offset;
      if (!positiveId(id) || id <= prior || !validTime(time)) throw invalid();
      if (index === sourceTotal-1 ? id !== sourceUpperId || !revisionMatches(upperTime,time,after,before) : id >= sourceUpperId) throw invalid();
      if (reference && (reference[index]?.[0] !== id || !revisionMatches(reference[index][1],time,after,before))) throw invalid();
      prior = id;
    }
    return prior;
  }

  validateRows(cohort,expectedPrefix,0);
  validateRows(boundary,committed-boundaryStart,boundaryStart,0,cohort);
  orderedIds(outsideChanges,sourceUpperId,sourceTotal);
  orderedIds(splitPages,pages,pages);
  if (!Array.isArray(lookahead) || lookahead.length > LOOKAHEAD) throw invalid();
  let previousPage = page-1, prior = cohort[committed-1]?.[0] ?? 0;
  for (const entry of lookahead) {
    if (!Array.isArray(entry) || entry.length !== 2) throw invalid();
    const [logicalPage,rows] = entry;
    if (!positiveId(logicalPage) || logicalPage <= previousPage || logicalPage >= page+LOOKAHEAD || logicalPage > pages || !Array.isArray(rows)) throw invalid();
    const start = (logicalPage-1)*PAGE, limit = Math.min(PAGE,sourceTotal-start);
    if (rows.length !== limit && (rows.length !== HALF_PAGE || !splitPages.includes(logicalPage))) throw invalid();
    prior = validateRows(rows,rows.length,start,prior,phase === 'verify' ? cohort : undefined);
    previousPage = logicalPage;
  }
  return {sourceTotal,sourceUpperId,upperTime,phase,page,cohort,boundary,outsideChanges,splitPages,lookahead};
}

function fromBase36(token) {
  const number = Number.parseInt(token,36);
  if (!Number.isSafeInteger(number) || number.toString(36) !== token) throw invalid();
  return number;
}

function tokens(value) {
  if (typeof value !== 'string') throw invalid();
  return value ? value.split(',') : [];
}

function numberPair(token) {
  const parts = token.split(':');
  if (parts.length !== 2) throw invalid();
  return parts.map(fromBase36);
}

function packRows(rows) {
  let previous = 0;
  return rows.map(([id,time])=>{
    const delta = id-previous;
    previous = id;
    return delta.toString(36)+':'+time.toString(36);
  }).join(',');
}

function unpackRows(value) {
  let id = 0;
  return tokens(value).map(token=>{
    const [delta,time] = numberPair(token);
    if (!positiveId(delta)) throw invalid();
    id += delta;
    return [id,time];
  });
}

function packIds(ids) {
  let previous = 0;
  return ids.map(id=>{
    const delta = id-previous;
    previous = id;
    return delta.toString(36);
  }).join(',');
}

function unpackIds(value) {
  let id = 0;
  return tokens(value).map(token=>{
    const delta = fromBase36(token);
    if (!positiveId(delta)) throw invalid();
    id += delta;
    return id;
  });
}

function packRevisions(rows, cohort, start) {
  return rows.flatMap(([,time],index)=>time === cohort[start+index][1] ? [] :
    [index.toString(36)+':'+time.toString(36)]).join(',');
}

function unpackRevisions(value, cohort, start, count) {
  if (!Number.isSafeInteger(count) || count < 0 || count > PAGE || start+count > cohort.length) throw invalid();
  const rows = cohort.slice(start,start+count);
  let previous = -1;
  for (const token of tokens(value)) {
    const [index,time] = numberPair(token);
    if (index <= previous || index >= rows.length) throw invalid();
    rows[index] = [rows[index][0],time];
    previous = index;
  }
  return rows;
}

function pack(state) {
  const {cohort,boundary,outsideChanges,splitPages,lookahead,...header} = state;
  const boundaryStart = Math.max(0,(state.page-2)*PAGE);
  // The verification pass keeps the source cohort. Store only changes to its timestamps.
  return {...header,cohort:packRows(cohort),boundary:packRevisions(boundary,cohort,boundaryStart),splitPages:[...splitPages],
    outsideChanges:packIds(outsideChanges),lookahead:lookahead.map(([page,rows])=>state.phase === 'source' ?
      [page,packRows(rows)] : [page,rows.length,packRevisions(rows,cohort,(page-1)*PAGE)])};
}

function unpack(payload, scope) {
  const {sourceTotal,sourceUpperId,upperTime,phase,page,splitPages} = payload;
  const cohort = unpackRows(payload.cohort);
  const start = Math.max(0,(page-2)*PAGE);
  if (!positiveId(page) || !positiveId(sourceTotal) || !Array.isArray(payload.lookahead) || payload.lookahead.length > LOOKAHEAD) throw invalid();
  const boundary = unpackRevisions(payload.boundary,cohort,start,Math.min(sourceTotal,(page-1)*PAGE)-start);
  const lookahead = payload.lookahead.map(entry=>{
    if (!Array.isArray(entry) || entry.length !== (phase === 'source' ? 2 : 3) || !positiveId(entry[0])) throw invalid();
    const [page,count,revisions] = entry;
    if (phase === 'source') return [page,unpackRows(count)];
    if (!positiveId(count) || count > PAGE) throw invalid();
    return [page,unpackRevisions(revisions,cohort,(page-1)*PAGE,count)];
  });
  return validate({sourceTotal,sourceUpperId,upperTime,phase,page,cohort,boundary,outsideChanges:unpackIds(payload.outsideChanges),splitPages,lookahead},scope);
}

export function createOrderCensusCheckpoint(browser, origin, modifiedAfter, modifiedBefore) {
  const account = /^storeclone:woo-browser:v1:([A-Za-z0-9+/]{43}=)$/.exec(browser?.slot)?.[1];
  const storage = browser?.storage;
  const scope = [origin,parseBound(modifiedAfter),parseBound(modifiedBefore)];
  if (!account || !/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(browser.ownerId) ||
      !validScope(scope) || typeof storage?.get !== 'function' || typeof storage.set !== 'function' || typeof storage.delete !== 'function') return null;
  const key = 'storeclone:order-census:v1:'+account;
  const matches = value => scope.every((part,index)=>part === value[index]);
  const checkSize = record => {
    if (utf8(JSON.stringify(record)).byteLength > MAX_BYTES) throw capacity();
  };
  async function read() {
    try { return await storage.get(key); }
    catch { throw storageError(); }
  }
  return {
    async load() {
      const record = await read();
      if (record == null) return null;
      if (!validScope(record.scope)) throw invalid();
      if (!matches(record.scope)) return null;
      checkSize(record);
      if (!record.payload || record.digest !== await fingerprint([key,scope,record.payload])) throw invalid();
      return unpack(record.payload,scope);
    },
    async save(state) {
      if (!state || typeof state !== 'object') throw invalid();
      const payload = pack(validate(state,scope));
      const record = {scope,payload,digest:await fingerprint([key,scope,payload])};
      checkSize(record);
      try { await storage.set(key,record); }
      catch (error) { throw error?.name === 'StorageExceededError' ? capacity() : storageError(); }
    },
    async clear() {
      const record = await read();
      if (record == null || validScope(record.scope) && !matches(record.scope)) return;
      try { await storage.delete(key); }
      catch { throw storageError(); }
    },
  };
}
