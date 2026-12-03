import {pageCheck,sourcePage} from '../../app-home/src/additional.js';
import {fingerprint} from '../../app-home/src/values.js';
import {connection} from '../../app-home/src/woo.js';

const PAGE=100, LIMIT=100_000, CONCURRENCY=4, VERSION=1;
const digits=/^(0|[1-9]\d*)$/, digest=/^[a-f0-9]{64}$/;
const decimal=value=>typeof value==='string' && digits.test(value);
const held=()=>Error('WooCommerce did not verify the original customer cohort.');
const stopped=()=>Error('The customer cohort check stopped.');
const invalidStatus=status=>({ok:false,status});

function validatePage(response,page,size=PAGE) {
  if (!decimal(response.total) || !decimal(response.pages)) throw held();
  try { return pageCheck(response,page,size).total; }
  catch { throw held(); }
}

function pinnedRows(response,page,total,upper) {
  const live=validatePage(response,page);
  const expected=Math.min(PAGE,Math.max(0,total-(page-1)*PAGE));
  const rows=response.body.slice(0,expected);
  if (live<total || rows.length!==expected || upper!==undefined && (
    rows.at(-1)?.id>upper || response.body[expected]?.id<=upper ||
    expected && page===Math.ceil(total/PAGE) && rows.at(-1).id!==upper
  )) throw held();
  return rows;
}

function uncached(fetcher,stop) {
  return async(url,options)=>{
    if (stop()) return invalidStatus(400);
    const response=await fetcher(url,{...options,cache:'no-store'});
    if (response.ok && response.headers?.has('content-range')) return invalidStatus(206);
    return response.ok && response.status!==200 ? invalidStatus(response.status) : response;
  };
}

function createScopedFetcher(conn,pin,upper,pages,fetcher,stop) {
  const endpoint=new URL(conn.url+'/wp-json/wc/v3/customers');
  const authorization='Basic '+btoa(conn.key+':'+conn.secret);
  const scopedPages=Math.ceil(pin.total/PAGE);
  return async(url,options)=>{
    const target=new URL(url), params=target.searchParams, page=Number(params.get('page'));
    if (stop() || target.origin!==endpoint.origin || target.pathname!==endpoint.pathname ||
        target.username || target.password || target.hash || options?.method!=='GET' ||
        options.credentials!=='omit' || options.redirect!=='error' ||
        new Headers(options.headers).get('authorization')!==authorization || params.size!==4 ||
        params.get('page')!==String(page) || !Number.isInteger(page) || page<1 || page>Math.max(1,scopedPages) ||
        params.get('orderby')!=='id' || params.get('order')!=='asc' || params.get('per_page')!==String(PAGE)) {
      return invalidStatus(400);
    }
    const response=await fetcher(url,options);
    if (!response.ok) return response;
    return {
      ok:true,status:200,
      headers:new Headers({'X-WP-Total':String(pin.total),'X-WP-TotalPages':String(scopedPages)}),
      async json() {
        // Let Woo's transport classify failures while downloading the body.
        const body=await response.json();
        try {
          const rows=pinnedRows({body,total:response.headers.get('x-wp-total'),
            pages:response.headers.get('x-wp-totalpages')},page,pin.total,upper);
          if (pin.total && await fingerprint(rows.map(row=>row.id))!==pages[page-1]) throw held();
          if (!stop()) return rows;
        } catch { /* The shared reader only receives a fixed proof failure. */ }
        return {code:'customer_cohort_unverified'};
      },
    };
  };
}

function validatePin(pin) {
  if (!pin || Object.keys(pin).length!==4 || pin.version!==VERSION || !Number.isInteger(pin.total) || pin.total<0 || pin.total>LIMIT ||
      typeof pin.head!=='string' || !digest.test(pin.head) || typeof pin.root!=='string' || !digest.test(pin.root)) throw held();
}

async function readCohort(conn,saved,{fetcher=fetch,stop=()=>false,progress=()=>{}}={}) {
  const source=connection(conn?.url,conn?.key,conn?.secret), raw=uncached(fetcher,stop);
  const active=()=>{ if (stop()) throw stopped(); };
  async function projectedPage(page,order='asc',size=PAGE) {
    active();
    try { return await sourcePage(source,'customers',page,raw,{order,_fields:'id'},size); }
    finally { active(); }
  }
  const head=await projectedPage(1,'desc',1);
  const liveTotal=validatePage(head,1,1), liveHead=head.body[0]?.id??0;
  const total=saved?.total??liveTotal;
  if (total>LIMIT || liveTotal<total || liveHead<liveTotal) throw held();

  let last=0, seen=0;
  const pages=[], pageCount=Math.ceil(total/PAGE), startingUpper=saved ? undefined : liveHead;
  for (let start=1; start<=pageCount; start+=CONCURRENCY) {
    const reads=Array.from({length:Math.min(CONCURRENCY,pageCount-start+1)},(_,index)=>projectedPage(start+index));
    const batch=await Promise.allSettled(reads);
    for (const [index,entry] of batch.entries()) {
      active();
      if (entry.status==='rejected') throw entry.reason;
      const rows=pinnedRows(entry.value,start+index,total,startingUpper);
      if (rows[0].id<=last) throw held();
      last=rows.at(-1).id;
      seen+=rows.length;
      pages.push(await fingerprint(rows.map(row=>row.id)));
      active();
      progress({done:seen,total});
    }
  }
  if (seen!==total || liveTotal===total && last!==liveHead || liveTotal>total && last>=liveHead) throw held();
  const headDigest=await fingerprint([VERSION,source.url,'customers',total,last]);
  const root=await fingerprint([VERSION,source.url,'customers',total,headDigest,pages]);
  active();
  if (saved && (saved.head!==headDigest || saved.root!==root)) throw held();
  const pin=Object.freeze({version:VERSION,total,head:headDigest,root});
  return {pin,fetcher:createScopedFetcher(source,pin,last,pages,raw,stop)};
}

export function pinCustomerCohort(conn,options) {
  return readCohort(conn,null,options);
}

export async function recheckCustomerCohort(conn,pin,options) {
  validatePin(pin);
  const saved={version:VERSION,total:pin.total,head:pin.head,root:pin.root};
  return readCohort(conn,saved,options);
}
