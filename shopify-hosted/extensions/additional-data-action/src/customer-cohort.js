import {pageCheck,sourcePage} from '../../app-home/src/additional.js';
import {emailKey,phoneKey} from '../../app-home/src/customer-bulk.js';
import {fingerprint} from '../../app-home/src/values.js';
import {wooApiConnection, wooApiOrigin} from '../../app-home/src/woo.js';

const PAGE=100, LIMIT=100_000, CONCURRENCY=4;
export const CUSTOMER_COHORT_VERSION=2;
const digits=/^(0|[1-9]\d*)$/, digest=/^[a-f0-9]{64}$/;
const decimal=value=>typeof value==='string' && digits.test(value);
const held=()=>Error('WooCommerce did not verify the original customer cohort.');
const stopped=()=>Error('The customer cohort check stopped.');
const invalidStatus=status=>({ok:false,status});
const retryableStatuses=new Set([429,502,503,504]);
class RecoverableCustomerRead extends Error {
  constructor() { super('WooCommerce did not complete the customer cohort read.'); }
}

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

function contactMembers(rows){
  return rows.map(row=>{
    const {billing,shipping}=row;
    if(typeof row.email!=='string'||!billing||typeof billing!=='object'||!shipping||typeof shipping!=='object'||
       Array.isArray(billing)||Array.isArray(shipping))throw held();
    const keys=[emailKey(row.email),emailKey(billing.email),phoneKey(billing.phone,billing.country),phoneKey(shipping.phone,shipping.country)];
    return [row.id,keys];
  });
}

function uncached(fetcher,stop,mark) {
  return async(url,options)=>{
    mark?.(false);
    if (stop()) return invalidStatus(400);
    let response;
    try { response=await fetcher(url,{...options,cache:'no-store'}); }
    catch (error) { mark?.(true); throw error; }
    if (response.ok && response.headers?.has('content-range')) return invalidStatus(206);
    if (response.ok && response.status!==200) return invalidStatus(response.status);
    mark?.(retryableStatuses.has(response.status));
    if (!mark || !response.ok) return response;
    return {ok:true,status:200,headers:response.headers,async json() {
      if (typeof response.json!=='function' || response.bodyUsed || response.body?.locked) return null;
      try { return await response.json(); }
      catch (error) {
        if (error instanceof TypeError || error?.name==='AbortError' || error?.name==='TimeoutError') {
          mark(true);
          throw error;
        }
        // A received malformed payload is hard evidence failure.
        return null;
      }
    }};
  };
}

function createScopedFetcher(conn,pin,upper,pages,fetcher,stop) {
  const endpoint=new URL(wooApiOrigin(conn)+'/wp-json/wc/v3/customers');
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
          if (pin.total && await fingerprint(contactMembers(rows))!==pages[page-1]) throw held();
          if (!stop()) return rows;
        } catch { /* The shared reader only receives a fixed proof failure. */ }
        return {code:'customer_cohort_unverified'};
      },
    };
  };
}

function validatePin(pin) {
  if (!pin || Object.keys(pin).length!==4 || pin.version!==CUSTOMER_COHORT_VERSION || !Number.isInteger(pin.total) || pin.total<0 || pin.total>LIMIT ||
      typeof pin.head!=='string' || !digest.test(pin.head) || typeof pin.root!=='string' || !digest.test(pin.root)) throw held();
}

async function readCohort(conn,saved,{fetcher=fetch,stop=()=>false,progress=()=>{},onRetry}={}) {
  const source=wooApiConnection(conn), raw=uncached(fetcher,stop);
  const canRetry=typeof onRetry==='function';
  const active=()=>{ if (stop()) throw stopped(); };
  async function projectedPage(page,order='asc',size=PAGE) {
    active();
    let transient=false;
    const transport=canRetry && order==='asc' ? uncached(fetcher,stop,value=>{transient=value;}) : raw;
    try { return await sourcePage(source,'customers',page,transport,{order,_fields:order==='desc'?'id':'id,email,billing,shipping'},size); }
    catch (error) {
      if (transient) throw new RecoverableCustomerRead();
      throw error;
    }
    finally { active(); }
  }
  const head=await projectedPage(1,'desc',1);
  const liveTotal=validatePage(head,1,1), liveHead=head.body[0]?.id??0;
  const total=saved?.total??liveTotal;
  if (total>LIMIT || liveTotal<total || liveHead<liveTotal) throw held();

  let last=0, seen=0, cursor=1;
  const pages=[], observed=new Map(), pageCount=Math.ceil(total/PAGE), startingUpper=saved ? undefined : liveHead;
  const owners=new Map(),conflicts=new Set(),sourceIds=[];
  async function pageEvidence(page) {
    const rows=pinnedRows(await projectedPage(page),page,total,startingUpper);
    const members=contactMembers(rows);
    return {first:rows[0].id,last:rows.at(-1).id,count:rows.length,hash:await fingerprint(members),members};
  }
  async function resume() {
    for (;;) {
      active();
      if (await onRetry({phase:saved?'recheck':'pin',page:cursor,done:seen,total})!==true) throw stopped();
      active();
      if (cursor===1) return;
      try {
        if ((await pageEvidence(cursor-1)).hash!==pages.at(-1)) throw held();
        return;
      } catch (error) {
        if (!(error instanceof RecoverableCustomerRead)) throw error;
      }
    }
  }
  while (cursor<=pageCount) {
    const start=cursor;
    const reads=Array.from({length:Math.min(CONCURRENCY,pageCount-start+1)},(_,index)=>pageEvidence(start+index));
    const batch=await Promise.allSettled(reads);
    let failed, previous=last;
    for (const [index,entry] of batch.entries()) {
      active();
      const page=start+index, earlier=observed.get(page);
      if (entry.status==='rejected') {
        if (!(entry.reason instanceof RecoverableCustomerRead)) throw entry.reason;
        failed??=page;
      }
      const current=entry.status==='fulfilled'?entry.value:earlier;
      if (!current) continue;
      // Successful lookahead remains binding even if an earlier page interrupted the wave.
      if (current.first<=previous || earlier && current.hash!==earlier.hash) throw held();
      observed.set(page,current);
      previous=current.last;
    }
    for (;cursor<(failed??start+batch.length);cursor++) {
      const current=observed.get(cursor);
      last=current.last;
      seen+=current.count;
      pages.push(current.hash);
      for(const [id,keys] of current.members){
        sourceIds.push(id);
        for(const key of keys){
          if(!key)continue;
          const owner=owners.get(key);
          if(owner===undefined)owners.set(key,id);
          else if(owner!==id){conflicts.add(owner);conflicts.add(id);}
        }
      }
      observed.delete(cursor);
      active();
      progress({done:seen,total});
    }
    if (failed) await resume();
  }
  if (seen!==total || liveTotal===total && last!==liveHead || liveTotal>total && last>=liveHead) throw held();
  const version=CUSTOMER_COHORT_VERSION;
  const headDigest=await fingerprint([version,source.url,'customers',total,last]);
  const root=await fingerprint([version,source.url,'customers',total,headDigest,pages]);
  active();
  if (saved && (saved.head!==headDigest || saved.root!==root)) throw held();
  const pin=Object.freeze({version,total,head:headDigest,root});
  return {pin,conflicts,sourceIds,fetcher:createScopedFetcher(source,pin,last,pages,raw,stop)};
}

export function pinCustomerCohort(conn,options) {
  return readCohort(conn,null,options);
}

export async function recheckCustomerCohort(conn,pin,options) {
  validatePin(pin);
  const saved={version:CUSTOMER_COHORT_VERSION,total:pin.total,head:pin.head,root:pin.root};
  return readCohort(conn,saved,options);
}
