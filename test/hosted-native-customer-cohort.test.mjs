import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {pageCheck,sourcePage,sourcePageFingerprint} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {pinCustomerCohort,recheckCustomerCohort} from '../shopify-hosted/extensions/additional-data-action/src/customer-cohort.js';

const source=site('https://cohort.example.com/shop');
const contactFields='id,email,billing,shipping';
const customers=count=>Array.from({length:count},(_,index)=>({
  id:(index+1)*7,first_name:'Fixture',email:`fixture-${index+1}@example.test`,billing:{city:'Initial'},shipping:{},
}));
function site(url) { return connection(url,'ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40)); }

function woo(initial,{conn=source,alter=()=>{}}={}) {
  let rows=initial, active=0, peak=0;
  const reads=[];
  const fetcher=async(target,options)=>{
    const url=new URL(target), params=Object.fromEntries(url.searchParams);
    assert.equal(url.href.split('?')[0],(conn.apiUrl??conn.url)+'/wp-json/wc/v3/customers');
    assert.equal(options.method,'GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(new Headers(options.headers).get('authorization'),'Basic '+btoa(conn.key+':'+conn.secret));
    const page=Number(params.page), size=Number(params.per_page), head=params.order==='desc', thin=params._fields!==undefined;
    assert.deepEqual(params,{
      page:String(page),per_page:head?'1':'100',orderby:'id',order:head?'desc':'asc',
      ...(head?{_fields:'id'}:thin?{_fields:contactFields}:{}),
    });
    if (head) assert.equal(page,1);
    const fields=params._fields?.split(',');
    function reply(values=rows,{headers={},status=200}={}) {
      const list=head?values.slice(-1):values.slice((page-1)*size,page*size);
      const body=fields?list.map(row=>Object.fromEntries(fields.map(field=>[field,row[field]]))):list;
      return Response.json(body,{status,headers:{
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

test('pins and resumes the same canonical customer cohort through the approved API host',async()=>{
  const rows=customers(2);
  const original=await pinCustomerCohort(source,{fetcher:woo(rows).fetcher});
  const routed={...source,apiUrl:'https://legacy.cohort.example.com/shop'};
  const resumed=await recheckCustomerCohort(routed,original.pin,{fetcher:woo(rows,{conn:routed}).fetcher});
  assert.deepEqual(resumed.pin,original.pin);
  assert.deepEqual((await sourcePage(routed,'customers',1,resumed.fetcher)).body,rows);
});

test('accepts appended registrations while retaining the exact initial cohort across both customer stages and resume',async()=>{
  const initial=customers(101), appended=customers(112);
  const run=woo(initial), progress=[];
  const {pin,fetcher,conflicts}=await pinCustomerCohort(source,{fetcher:run.fetcher,progress:value=>progress.push(value)});
  assert.deepEqual(Object.keys(pin),['version','total','head','root']);
  assert.equal(pin.version,2);
  assert.equal(pin.total,101);
  assert.match(pin.head,/^[a-f0-9]{64}$/);
  assert.match(pin.root,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(pin),/ck_|cs_|Fixture|Initial|fixture-1@example\.test/);
  assert.deepEqual(conflicts,new Set());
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
  assert.deepEqual(run.reads.filter(read=>!read.thin).map(read=>read.page),[1,2,2]);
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

test('accepts address-only changes in the contact pin and preserves them for the writer',async()=>{
  const initial=customers(2), run=woo(initial);
  const {pin,fetcher}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  const before=(await sourcePage(source,'customers',1,fetcher)).body;
  run.update([{...initial[0],billing:{...initial[0].billing,city:'Changed'}},initial[1]]);
  assert.deepEqual((await recheckCustomerCohort(source,pin,{fetcher:run.fetcher})).pin,pin);
  const after=(await sourcePage(source,'customers',1,fetcher)).body;
  assert.deepEqual(after.map(({id,email})=>({id,email})),before.map(({id,email})=>({id,email})));
  assert.equal(after[0].billing.city,'Changed');
  assert.notEqual(await sourcePageFingerprint('customers',before),await sourcePageFingerprint('customers',after));
});

test('holds a changed canonical contact on a late page during pin recheck and full execution',async t=>{
  const initial=customers(305);
  const index=302;
  initial[index].billing.email='billing-before@example.test';
  initial[index].shipping={country:'BD',phone:'01712-345678'};
  for (const [label,change] of [
    ['top-level email',row=>({...row,email:'customer-changed@example.test'})],
    ['billing email',row=>({...row,billing:{...row.billing,email:'billing-changed@example.test'}})],
    ['shipping phone',row=>({...row,shipping:{...row.shipping,phone:'01712-345679'}})],
  ]) await t.test(label,async()=>{
    const run=woo(initial);
    const {pin,fetcher}=await pinCustomerCohort(source,{fetcher:run.fetcher});
    run.update(initial.map((row,position)=>position===index?change(row):row));

    await assert.rejects(recheckCustomerCohort(source,pin,{fetcher:run.fetcher}),/original customer cohort/);
    await assert.rejects(sourcePage(source,'customer_merge',4,fetcher));
    assert.equal(run.reads.at(-1).page,4);
    assert.equal(run.reads.at(-1).thin,false);
  });
});

test('reports every customer with equivalent emails or Bangladesh phones across pages',async()=>{
  const initial=customers(205);
  initial[2].email='  Shared@Example.test  ';
  initial[104].billing.email='shared@example.test';
  initial[201].billing.email='SHARED@example.test';
  initial[5].billing={...initial[5].billing,country:'BD',phone:'01712-345678'};
  initial[202].shipping={country:'BD',phone:' +880 (1712) 345-678 '};
  initial[6].billing.email=initial[6].email.toUpperCase();
  const expected=new Set([2,5,104,201,202].map(index=>initial[index].id));
  const run=woo(initial);
  const {pin,conflicts,fetcher}=await pinCustomerCohort(source,{fetcher:run.fetcher});
  assert.deepEqual(conflicts,expected);
  assert.doesNotMatch(JSON.stringify(pin),/shared|345678/i);

  run.update(initial.map((row,index)=>index===2?{...row,email:'shared@example.test'}:row));
  const resumed=await recheckCustomerCohort(source,pin,{fetcher:run.fetcher});
  assert.deepEqual(resumed.pin,pin);
  assert.deepEqual(resumed.conflicts,expected);
  assert.equal((await sourcePage(source,'customers',1,fetcher)).body[2].email,'shared@example.test');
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
  await assert.rejects(recheckCustomerCohort(source,{...pin,version:1},{fetcher:run.fetcher}),/original customer cohort/);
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

const unavailable=()=>new Response(null,{status:503});
const projectedPages=run=>run.reads.filter(({head,thin})=>!head&&thin).map(({page})=>page);

test('retains the pin and verified prefix through an asynchronous Retry in either thin read', {concurrency:2,timeout:12_000},async t=>{
  await Promise.all(['pin','recheck'].map(phase=>t.test(phase,async()=>{
    const initial=customers(915), original=await pinCustomerCohort(source,{fetcher:woo(initial).fetcher});
    const exhausted=Promise.withResolvers(), delayed=Promise.withResolvers(), released=Promise.withResolvers(),
      offered=Promise.withResolvers(), answer=Promise.withResolvers();
    let attempts=0, resumed=false, settled=false;
    const run=woo(initial,{alter:({head,page,reply})=>{
      if (head||resumed) return;
      if (page===6) {
        if (++attempts===4) exhausted.resolve();
        if (phase==='pin') throw TypeError('Synthetic lost network');
        return unavailable();
      }
      if (page===7) { delayed.resolve(); return released.promise.then(()=>reply()); }
    }});
    const progress=[];
    const options={fetcher:run.fetcher,progress:value=>progress.push(value),onRetry(details){offered.resolve(details);return answer.promise;}};
    const result=phase==='pin'?pinCustomerCohort(source,options):recheckCustomerCohort(source,original.pin,options);
    const outcome=result.then(()=>{settled=true;},()=>{settled=true;});
    try {
      await Promise.race([Promise.all([exhausted.promise,delayed.promise]),outcome]);
      await turn();
      assert.equal(settled,false);
      assert.equal(await Promise.race([offered.promise,turn().then(()=>null)]),null);
      released.resolve();
      assert.deepEqual(await Promise.race([offered.promise,outcome]),{phase,page:6,done:500,total:915});
      assert.equal(settled,false);
      assert.deepEqual(progress.map(({done})=>done),[100,200,300,400,500]);
      resumed=true;
      run.update(customers(925));
      answer.resolve(true);
      const verified=await result;
      assert.deepEqual(verified.pin,original.pin);
      const pages=projectedPages(run);
      assert.equal(run.reads.filter(({head})=>head).length,1);
      assert.equal(run.peak,4);
      for (const [page,count] of [[1,1],[2,1],[3,1],[4,1],[5,2],[6,5],[7,2]]) {
        assert.equal(pages.filter(value=>value===page).length,count);
      }
      assert.deepEqual(progress.map(({done})=>done),[100,200,300,400,500,600,700,800,900,915]);
      const tail=await sourcePage(source,'customers',10,verified.fetcher);
      assert.deepEqual(tail.body,initial.slice(900));
      assert.deepEqual(pageCheck(tail,10),{total:915,pages:10});
    } finally {
      released.resolve();
      answer.resolve(false);
      await outcome;
    }
  })));
});

test('holds exact boundary or previously observed lookahead drift after Retry', {concurrency:2,timeout:10_000},async t=>{
  await Promise.all([[410,'boundary'],[620,'lookahead']].map(([rowIndex,label])=>t.test(label,async()=>{
    const initial=customers(915), offers=[];
    let resumed=false;
    const run=woo(initial,{alter:({head,page})=>!head&&page===6&&!resumed?unavailable():undefined});
    await assert.rejects(pinCustomerCohort(source,{
      fetcher:run.fetcher,
      async onRetry(details) {
        offers.push(details);
        resumed=true;
        run.update(initial.map((row,index)=>index===rowIndex?{...row,id:row.id+1}:row));
        return true;
      },
    }),/original customer cohort/);
    assert.deepEqual(offers,[{phase:'pin',page:6,done:500,total:915}]);
    const pages=projectedPages(run);
    assert.equal(pages.filter(page=>page===5).length,2);
    assert.equal(pages.filter(page=>page===6).length,label==='boundary'?4:5);
    assert.equal(pages.filter(page=>page===7).length,label==='boundary'?1:2);
    assert.equal(run.reads.filter(({head})=>head).length,1);
    assert.ok(!pages.includes(10));
  })));
});

test('a temporary boundary failure keeps the same Retry position and original prefix', {timeout:12_000},async()=>{
  const initial=customers(615), offers=[], progress=[];
  const run=woo(initial,{alter:({head,page})=>{
    if (!head && (page===6 && !offers.length || page===5 && offers.length===1)) return unavailable();
  }});
  const result=await pinCustomerCohort(source,{
    fetcher:run.fetcher,progress:value=>progress.push(value),
    onRetry:async details=>{offers.push(details);return true;},
  });
  assert.equal(result.pin.total,615);
  assert.deepEqual(offers,Array.from({length:2},()=>({phase:'pin',page:6,done:500,total:615})));
  assert.deepEqual(progress.map(({done})=>done),[100,200,300,400,500,600,615]);
  assert.equal(run.reads.filter(({head})=>head).length,1);
  const pages=projectedPages(run);
  for (const [page,count] of [[1,1],[2,1],[3,1],[4,1],[5,6],[6,5]]) {
    assert.equal(pages.filter(value=>value===page).length,count);
  }
});

test('concurrent hard proof failure defeats an exhausted transient page without offering Retry', {timeout:10_000},async()=>{
  const initial=customers(715), exhausted=Promise.withResolvers(), delayed=Promise.withResolvers(),
    released=Promise.withResolvers();
  let attempts=0, offered=0, settled=false;
  const run=woo(initial,{alter:({head,page,reply})=>{
    if (head) return;
    if (page===2) { if (++attempts===4) exhausted.resolve(); return unavailable(); }
    if (page===3) {
      delayed.resolve();
      return released.promise.then(()=>reply(initial,{headers:{'X-WP-Total':'0715'}}));
    }
  }});
  const result=pinCustomerCohort(source,{fetcher:run.fetcher,onRetry:async()=>{offered++;return true;}});
  const outcome=result.then(()=>{settled=true;},()=>{settled=true;});
  try {
    await Promise.race([Promise.all([exhausted.promise,delayed.promise]),outcome]);
    await turn();
    assert.equal(settled,false);
    assert.equal(offered,0);
  } finally { released.resolve(); }
  await assert.rejects(result,/original customer cohort/);
  assert.equal(offered,0);
  assert.ok(!projectedPages(run).includes(5));
});

test('a declined Retry or cancellation aborts without an adapter or another wave', {concurrency:2,timeout:10_000},async t=>{
  await Promise.all([false,true].map(stopping=>t.test(stopping?'stop while Retry is pending':'decline Retry',async()=>{
    const offers=[];
    let stop=false;
    const run=woo(customers(715),{alter:({head,page})=>!head&&page===2?unavailable():undefined});
    const result=pinCustomerCohort(source,{
      fetcher:run.fetcher,stop:()=>stop,onRetry:async details=>{
        offers.push(details);
        await turn();
        stop=stopping;
        return stopping;
      },
    });
    await assert.rejects(result,/customer cohort check stopped/);
    assert.deepEqual(offers,[{phase:'pin',page:2,done:100,total:715}]);
    assert.equal(projectedPages(run).filter(page=>page===1).length,1);
    assert.ok(!projectedPages(run).includes(5));
  })));
});

test('Retry distinguishes HTTP and response-body interruptions from received hard failures', {concurrency:4,timeout:10_000},async t=>{
  const cases=[
    ['body aborted',new DOMException('fixture-private abort','AbortError'),true],
    ['body stream failure',new TypeError('fixture-private interrupted response'),true],
    ['malformed body',new SyntaxError('fixture-private invalid JSON'),false],
    ['permission failure',403,false],
  ];
  await Promise.all(cases.map(([label,error,recoverable])=>t.test(label,async()=>{
    const initial=customers(210), offers=[];
    let attempts=0, resumed=false;
    const run=woo(initial,{alter:({head,page,reply})=>{
      if (head||page!==2||resumed) return;
      attempts++;
      if (typeof error==='number') return new Response(null,{status:error});
      const response=reply();
      response.json=async()=>{await turn();throw error;};
      return response;
    }});
    const result=pinCustomerCohort(source,{
      fetcher:run.fetcher,onRetry:async details=>{offers.push(details);resumed=true;return true;},
    });
    if (recoverable) {
      assert.equal((await result).pin.total,210);
      assert.deepEqual(offers,[{phase:'pin',page:2,done:100,total:210}]);
      assert.equal(attempts,4);
    } else {
      await assert.rejects(result,cause=>{assert.doesNotMatch(cause.message,/fixture-private/);return true;});
      assert.deepEqual(offers,[]);
      assert.equal(attempts,1);
    }
  })));
});
