import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {pageCheck,sourcePage,sourcePageFingerprint} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {pinCustomerCohort,recheckCustomerCohort} from '../shopify-hosted/extensions/additional-data-action/src/customer-cohort.js';

const source=site('https://cohort.example.com/shop');
const customers=count=>Array.from({length:count},(_,index)=>({id:(index+1)*7,first_name:'Fixture',billing:{city:'Initial'}}));
function site(url) { return connection(url,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40)); }

function woo(initial,{conn=source,alter=()=>{}}={}) {
  let rows=initial, active=0, peak=0;
  const reads=[];
  const fetcher=async(target,options)=>{
    const url=new URL(target), params=Object.fromEntries(url.searchParams);
    assert.equal(url.href.split('?')[0],conn.url+'/wp-json/wc/v3/customers');
    assert.equal(options.method,'GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(new Headers(options.headers).get('authorization'),'Basic '+btoa(conn.key+':'+conn.secret));
    const page=Number(params.page), size=Number(params.per_page), head=params.order==='desc', thin=params._fields==='id';
    assert.deepEqual(params,{page:String(page),per_page:head?'1':'100',orderby:'id',order:head?'desc':'asc',...(thin?{_fields:'id'}:{})});
    if (head) assert.ok(thin && page===1);
    function reply(values=rows,{headers={},status=200}={}) {
      const list=head?values.slice(-1):values.slice((page-1)*size,page*size);
      return Response.json(thin?list.map(({id})=>({id})):list,{status,headers:{
        'X-WP-Total':String(values.length),'X-WP-TotalPages':String(Math.ceil(values.length/size)),...headers,
      }});
    }
    const read={page,size,head,thin,reply};
    reads.push(read);
    active++;
    peak=Math.max(peak,active);
    try {
      await turn();
      return await (alter(read)??reply());
    } finally { active--; }
  };
  return {fetcher,reads,update(values){rows=values;},get peak(){return peak;}};
}

test('accepts appended registrations while retaining the exact initial cohort across both customer stages and resume',async()=>{
  const initial=customers(101), appended=customers(112);
  const run=woo(initial), progress=[];
  const {pin,fetcher}=await pinCustomerCohort(source,{fetcher:run.fetcher,progress:value=>progress.push(value)});
  assert.deepEqual(Object.keys(pin),['version','total','head','root']);
  assert.equal(pin.total,101);
  assert.match(pin.head,/^[a-f0-9]{64}$/);
  assert.match(pin.root,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(pin),/ck_|cs_|Fixture|Initial/);
  assert.deepEqual(progress,[{done:100,total:101},{done:101,total:101}]);

  run.update(appended);
  const first=await sourcePage(source,'customers',1,fetcher);
  assert.deepEqual(pageCheck(first,1),{total:101,pages:2});
  assert.deepEqual(first.body,initial.slice(0,100));
  const last=await sourcePage(source,'customer_merge',2,fetcher);
  assert.deepEqual(pageCheck(last,2),{total:101,pages:2});
  assert.deepEqual(last.body,initial.slice(-1));

  const resumed=await recheckCustomerCohort(source,JSON.parse(JSON.stringify(pin)),{fetcher:run.fetcher});
  assert.deepEqual(resumed.pin,pin);
  assert.deepEqual((await sourcePage(source,'customers',2,resumed.fetcher)).body,last.body);
  assert.equal(run.reads.filter(read=>read.head).length,2);
});

test('holds deleted or replaced pinned customer IDs despite a plausible live count and head',async t=>{
  const initial=customers(205), run=woo(initial);
  const {pin,fetcher}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  for (const [label,latest] of [
    ['missing former tail compensated by a new registration',[...initial.slice(0,-1),...customers(206).slice(-1)]],
    ['same count and head with a different in-range identity',initial.map((row,index)=>index===175?{...row,id:row.id+1}:row)],
    ['source count shrank',initial.slice(1)],
  ]) await t.test(label,async()=>{
    run.update(latest);
    await assert.rejects(recheckCustomerCohort(source,pin,{fetcher:run.fetcher}),/original customer cohort/);
    const page=label.startsWith('missing former tail')?3:label.startsWith('same count')?2:1;
    await assert.rejects(sourcePage(source,'customers',page,fetcher));
  });
});

test('keeps membership proof separate from the shared writer’s exact raw page fingerprint',async()=>{
  const initial=customers(2), run=woo(initial);
  const {fetcher}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  const before=(await sourcePage(source,'customers',1,fetcher)).body;
  run.update([{...initial[0],billing:{city:'Changed'}},initial[1]]);
  const after=(await sourcePage(source,'customers',1,fetcher)).body;
  assert.deepEqual(after.map(({id})=>id),before.map(({id})=>id));
  assert.notEqual(await sourcePageFingerprint('customers',before),await sourcePageFingerprint('customers',after));
});

test('rejects partial HTTP bodies, noncanonical counts, and duplicated IDs across pages',async t=>{
  const initial=customers(205);
  for (const [label,alter] of [
    ['partial content',({head,reply})=>head?reply(initial,{headers:{'Content-Range':'bytes 0-8/20'}}):undefined],
    ['noncanonical count',({head,reply})=>head?reply(initial,{headers:{'X-WP-Total':'0205'}}):undefined],
    ['duplicate across pages',({page,head,reply})=>!head&&page===2?reply(initial.map((row,index)=>index===100?initial[99]:row)):undefined],
    ['extra low ID after pinned head',({head,reply})=>!head?reply([{...initial[0],id:1},...initial]):undefined],
  ]) await t.test(label,async()=>{
    const run=woo(initial,{alter});
    await assert.rejects(pinCustomerCohort(source,{fetcher:run.fetcher}));
  });
});

test('an empty saved cohort stays empty and the adapter refuses arbitrary scope and credentials',async()=>{
  const run=woo([]);
  const {pin}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  run.update(customers(2));
  const resumed=await recheckCustomerCohort(source,pin,{fetcher:run.fetcher});
  const response=await sourcePage(source,'customers',1,resumed.fetcher);
  assert.deepEqual(pageCheck(response,1),{total:0,pages:0});
  assert.deepEqual(response.body,[]);
  const before=run.reads.length;
  const headers={authorization:'Basic '+btoa(source.key+':'+source.secret)};
  const valid=source.url+'/wp-json/wc/v3/customers?page=1&per_page=100&orderby=id&order=asc';
  const options={method:'GET',credentials:'omit',redirect:'error',headers};
  for (const [url,overrides] of [
    [valid.replace('/customers?','/orders?'),{}],
    [valid.replace('cohort.example.com','other.example.com'),{}],
    [valid+'&include=7',{}],
    [valid+'&page=1',{}],
    [valid.replace('page=1&','page=2&'),{}],
    [valid,{method:'POST'}],
    [valid,{headers:{authorization:'Basic invalid'}}],
  ]) assert.equal((await resumed.fetcher(url,{...options,...overrides})).status,400);
  assert.equal(run.reads.length,before);
});

test('binds a persisted pin to its Woo origin and holds missing or altered proof',async()=>{
  const initial=customers(2), run=woo(initial);
  const {pin}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  const another=site('https://cohort.example.com/other');
  await assert.rejects(recheckCustomerCohort(another,pin,{fetcher:woo(initial,{conn:another}).fetcher}),/original customer cohort/);
  await assert.rejects(recheckCustomerCohort(source,{...pin,root:'e'.repeat(64)},{fetcher:run.fetcher}),/original customer cohort/);
  const before=run.reads.length;
  await assert.rejects(recheckCustomerCohort(source,undefined,{fetcher:run.fetcher}),/original customer cohort/);
  assert.equal(run.reads.length,before);
});

test('constructs a constant-size pin for 36,501 customers with at most four thin requests in flight',async()=>{
  const initial=customers(36_501), run=woo(initial);
  const {pin}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  assert.equal(pin.total,36_501);
  assert.equal(run.peak,4);
  assert.equal(run.reads.length,367);
  assert.ok(run.reads.every(read=>read.thin));
  assert.ok(Buffer.byteLength(JSON.stringify(pin))<200);
  run.update(customers(36_510));
  assert.deepEqual((await recheckCustomerCohort(source,pin,{fetcher:run.fetcher})).pin,pin);
  assert.equal(run.reads.length,734);
});
