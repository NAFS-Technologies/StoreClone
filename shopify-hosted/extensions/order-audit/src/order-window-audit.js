import {cutoverWindow} from '../../app-home/src/fidelity.js';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {positiveId, sameJson} from '../../app-home/src/values.js';
import {wooRead} from '../../app-home/src/woo.js';

const PAGE = 100;
const MAX_PAGES = 30;
const MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const ORDER_FIELDS = 'id,date_modified_gmt';
const STATUS_FIELDS = 'environment.version,settings.HPOS_enabled,settings.order_datastore';
const HPOS_ORDER_STORE = 'Automattic\\WooCommerce\\Internal\\DataStores\\Orders\\OrdersTableDataStore';
const sourceChanged = () => Error('WooCommerce order evidence changed during the diagnostic.');

function hposVersion(status) {
  const version = status?.environment?.version;
  // WooCommerce 10.4 introduced the stable order-ID tie-breaker for HPOS.
  if (status?.settings?.HPOS_enabled !== true || status.settings.order_datastore !== HPOS_ORDER_STORE ||
      typeof version !== 'string' || !/^(?:10\.[4-9]|11\.[0-3])\.(?:0|[1-9]\d*)$/.test(version)) {
    const reportedVersion = typeof version === 'string' && /^\d{1,2}\.\d{1,2}\.\d{1,3}$/.test(version) ? ' Source version ' + version + '.' : '';
    throw Error('The diagnostic requires a verified WooCommerce HPOS datastore and supported version.' + reportedVersion);
  }
  return version;
}

function utcMillis(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{3})?Z?$/.exec(value);
  if (!match) return NaN;
  const canonical = match[1] + (match[2] ?? '.000') + 'Z';
  const time = Date.parse(canonical);
  return Number.isFinite(time) && new Date(time).toISOString() === canonical ? time : NaN;
}

function readOrderPage(response, page, size) {
  const count = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;
  const total = count(response.total), pages = count(response.pages);
  if (!Number.isSafeInteger(total) || total > 1_000_000 || pages !== Math.ceil(total / size) ||
      page > Math.max(1, pages) || !Array.isArray(response.body) ||
      response.body.length !== Math.min(size, Math.max(0, total - (page - 1) * size))) {
    throw Error('WooCommerce did not return a complete order page with exact counts.');
  }
  const rows = response.body.map(row => {
    const time = utcMillis(row?.date_modified_gmt);
    if (!positiveId(row?.id) || !Number.isFinite(time)) throw Error('WooCommerce returned an invalid order ID or modification date.');
    return [row.id,time];
  });
  return {total,rows};
}

async function readPrefix(read, after, version, reportProgress) {
  const rows = [], ids = new Set();
  let total, previous;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const observed = readOrderPage(await read('orders', {
      page, per_page:PAGE, orderby:'modified', order:'desc', _fields:ORDER_FIELDS,
    }), page, PAGE);
    if (total !== undefined && observed.total !== total) throw sourceChanged();
    total = observed.total;
    for (const row of observed.rows) {
      const [id,time] = row;
      if (ids.has(id)) throw Error(`WooCommerce repeated an order ID on page ${page} (version ${version}).`);
      if (previous && time > previous[1]) {
        const point = ([orderId, revision], index) =>
          `order ${orderId} at ${new Date(revision).toISOString()} (page ${Math.floor(index / PAGE) + 1}, row ${index % PAGE + 1})`;
        throw Error(`WooCommerce did not return descending modification order on page ${page} (version ${version}). ` +
          `Observed ${point(previous, rows.length - 1)} followed by ${point(row, rows.length)}.`);
      }
      ids.add(id);
      rows.push(row);
      previous = row;
    }
    reportProgress(rows.length, Math.min(total, MAX_PAGES * PAGE));
    if (previous && (previous[1] < after || rows.length === total)) return {rows,total,pages:page};
    if (total === 0) throw Error('WooCommerce did not return an order to verify modification sorting.');
  }
  throw Error('The diagnostic did not reach an order older than the window within its 30-page limit.');
}

export async function prepareOrderWindowAuditCsv(conn, {
  modifiedAfter, modifiedBefore, fetcher = fetch, stop = () => false, progress = () => {},
} = {}) {
  const window = cutoverWindow(modifiedAfter, modifiedBefore);
  const after = utcMillis(modifiedAfter), before = utcMillis(modifiedBefore);
  if (!window.modified_after || !Number.isFinite(after) || !Number.isFinite(before) || before - after > MAX_WINDOW_MS) {
    throw Error('Enter exact UTC dates covering a window of up to seven days.');
  }
  const checkStop = () => { if (stop()) throw Error('WooCommerce order window diagnostic stopped.'); };
  const transport = wooRead(conn, async (url, options) => {
    const response = await fetcher(url, {...options,cache:'no-store'});
    if (response.ok && response.headers?.has('content-range')) return {ok:false,status:206};
    return response.ok && response.status !== 200 ? {ok:false,status:response.status} : response;
  });
  const read = async (...args) => {
    checkStop();
    const response = await transport(...args);
    checkStop();
    return response;
  };
  async function readVersion() {
    let result;
    try { result = await read('system_status', {_fields:STATUS_FIELDS}); }
    catch {
      checkStop();
      throw Error('The WooCommerce order datastore could not be verified.');
    }
    return hposVersion(result.body);
  }
  const version = await readVersion();
  const observe = phase => readPrefix(read, after, version, (done,total) => progress({phase,done,total}));
  // Equal timestamps may arrive in either ID order. Recheck the entire prefix before accepting those ties.
  const first = await observe('source'), second = await observe('verify');
  if (first.total !== second.total || !sameJson(first.rows,second.rows)) throw sourceChanged();
  const candidates = first.rows.filter(([,time]) => time >= after && time < before);
  for (let offset = 0; offset < candidates.length; offset += PAGE) {
    const expected = candidates.slice(offset, offset + PAGE).sort((a,b) => a[0] - b[0]);
    const confirmed = readOrderPage(await read('orders', {
      page:1, per_page:expected.length, orderby:'id', order:'asc',
      include:expected.map(([id]) => id).join(','), _fields:ORDER_FIELDS,
    }), 1, expected.length);
    if (confirmed.total !== expected.length || !sameJson(confirmed.rows,expected)) throw sourceChanged();
    progress({phase:'details',done:Math.min(offset + PAGE,candidates.length),total:candidates.length});
  }
  if (await readVersion() !== version) throw sourceChanged();
  const csv = exportCsv(candidates.map(([id,time]) => ({source_order_id:id,modified_utc:new Date(time).toISOString()})));
  return {count:candidates.length,sourceTotal:first.total,pages:first.pages,sourceVersion:version,
    files:csv ? [{name:'storeclone-order-window-diagnostic.csv',csv,rows:candidates.length}] : []};
}
