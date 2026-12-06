import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {closeRunLedger, customerSourceTag, openRunLedger} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {closeCustomerMigration, executeCustomerMigration, previewCustomerMigration, readCustomerMigration} from '../shopify-hosted/extensions/additional-data-action/src/customer-migration.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';

const conn=connection('https://shop.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'fixture.myshopify.com',currencyCode:'BDT'};
const RUN='full_run_v2', PROOF='customer_resume_v1', HISTORY='history_pending_v1';
const CONTACT_FIELDS='id,email,billing,shipping';
const id=value=>`gid://shopify/Customer/${value}`;

function fixture(count) {
  const customer=number=>({id:number,email:`c${number}@example.test`,first_name:'Fixture',last_name:'Customer',billing:{},shipping:{}});
  const rows=Array.from({length:count},(_,index)=>customer(index+1));
  const fields=new Map(), profiles=new Map(), writes=[], checkpoints=[], requests=[];
  let revision=0, nextCustomer=1000, reject=null, afterClaim=null, projectedFailures=0;
  const ownerId='gid://shopify/AppInstallation/1';
  const query=async (document,variables)=>{
    if (document.startsWith('query ReadAppField')) return {currentAppInstallation:{id:ownerId,metafield:fields.get(variables.key)??null}};
    if (document.startsWith('query HistoryPermissions')) return {shop,currentAppInstallation:{id:ownerId,accessScopes:[{handle:'write_customers'}]}};
    if (document.startsWith('mutation WriteAppField')) {
      const pending=variables.fields;
      assert.ok(pending.every(field=>field.ownerId===ownerId&&field.namespace==='storeclone'));
      if (reject?.(pending) || pending.some(field=>field.compareDigest!==(fields.get(field.key)?.compareDigest??null))) {
        return {metafieldsSet:{metafields:[],userErrors:[{code:'STALE_OBJECT'}]}};
      }
      checkpoints.push(pending.map(field=>field.key));
      const metafields=pending.map(({key,value})=>{
        const stored={value,compareDigest:`r${++revision}`};
        fields.set(key,stored);
        return {compareDigest:stored.compareDigest};
      });
      const claimed=pending.find(field=>field.key===HISTORY);
      if (claimed && JSON.parse(claimed.value).pending) afterClaim?.(JSON.parse(claimed.value).pending);
      return {metafieldsSet:{metafields,userErrors:[]}};
    }
    if (document.startsWith('query HistoryCustomer')) {
      const {q}=variables;
      const nodes=[...profiles.values()].filter(profile=>q.includes('email:'+JSON.stringify(profile.defaultEmailAddress?.emailAddress))||
        profile.tags.some(tag=>q.includes('tag:'+JSON.stringify(tag))));
      return {customers:{nodes:structuredClone(nodes),pageInfo:{hasNextPage:false}}};
    }
    if (document.startsWith('query MergeCustomer')) return {customer:structuredClone(profiles.get(variables.id))};
    if (document.startsWith('mutation HistoryCustomerCreate')) {
      assert.ok(![...profiles.values()].some(profile=>profile.defaultEmailAddress.emailAddress===variables.input.email));
      const customer={...shopifyCustomerFixture(id(nextCustomer++),variables.input),updatedAt:'2026-12-01T00:00:00Z'};
      profiles.set(customer.id,customer);
      writes.push(['create',customer.id]);
      return {customerCreate:{customer:{id:customer.id},userErrors:[]}};
    }
    if (document.startsWith('mutation MergeCustomerIdentity')) {
      profiles.get(variables.id).tags.push(...variables.tags);
      writes.push(['tag',variables.id]);
      return {tagsAdd:{node:{id:variables.id},userErrors:[]}};
    }
    throw Error('Unexpected test operation '+document);
  };
  const fetcher=async (target,options)=>{
    const url=new URL(target), page=Number(url.searchParams.get('page')), size=Number(url.searchParams.get('per_page'));
    const order=url.searchParams.get('order'), fields=url.searchParams.get('_fields');
    assert.equal(url.origin,new URL(conn.url).origin);
    assert.equal(url.pathname,'/wp-json/wc/v3/customers');
    assert.equal(options.cache,'no-store');
    assert.equal(options.method,'GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(new Headers(options.headers).get('authorization'),'Basic '+btoa(`${conn.key}:${conn.secret}`));
    assert.equal(url.searchParams.get('orderby'),'id');
    assert.ok(fields===null || fields==='id' || fields===CONTACT_FIELDS);
    if (order==='desc') assert.deepEqual([size,page,fields],[1,1,'id']);
    else assert.deepEqual([order,size],['asc',100]);
    requests.push({order,page,fields});
    if (order==='asc' && fields!==null && projectedFailures>0) {
      projectedFailures--;
      return new Response(null,{status:503});
    }
    const sorted=rows.toSorted((a,b)=>order==='desc'?b.id-a.id:a.id-b.id);
    const body=sorted.slice((page-1)*size,page*size).map(row=>{
      if(fields==='id')return {id:row.id};
      if(fields===CONTACT_FIELDS){
        const {id,email,billing,shipping}=row;
        return {id,email,billing,shipping};
      }
      return row;
    });
    return Response.json(body,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/size))}});
  };
  const transport={query,fetcher}, get=field=>JSON.parse(fields.get(field).value);
  return {rows,fields,profiles,writes,checkpoints,requests,query,get,append:number=>rows.push(customer(number)),
    rejectWhen:predicate=>{reject=predicate;},onClaim:callback=>{afterClaim=callback;},
    failProjectedRead:()=>{projectedFailures=4;},
    preview:options=>previewCustomerMigration(conn,{...transport,...options}),
    run:(preview,options)=>executeCustomerMigration(preview,conn,{...transport,confirmed:true,...options})};
}

test('native preview does not acquire a lease or authorize cloned plans',async()=>{
  const shop=fixture(1), preview=await shop.preview();
  assert.deepEqual(preview.counts,[{entity:'customers',total:1,previewed:1,eligible:1,skipped:0,review:0,reviewReasons:{}}]);
  assert.ok(!Object.hasOwn(preview,'reviewOverlap'));
  assert.equal(shop.fields.size,0);
  await assert.rejects(shop.run(structuredClone(preview)),/Confirm the current/);
  await assert.rejects(shop.run(preview,{confirmed:false}),/Confirm the current/);
  await assert.rejects(executeCustomerMigration(preview,{...conn,url:'https://different.example.com'},
    {confirmed:true,query:shop.query,fetcher:()=>assert.fail('Sent authorization to another source')}),/Confirm the current/);
  const complete=await shop.run(preview);
  assert.equal(complete.state,'complete');
  assert.deepEqual(shop.get(PROOF).stages.map(stage=>stage.length),[0,1]);
  assert.equal(shop.get(HISTORY).cursor,null);
  assert.equal(shop.get(RUN).lease,null);
  assert.ok(shop.checkpoints.some(keys=>keys.join()===`${RUN},${PROOF},${HISTORY}`));
  assert.doesNotMatch(JSON.stringify(shop.get(PROOF)),/example|gid:\/\/|Fixture|Customer/);
});

test('native preview groups safe reasons and compares the same source positions across both activities',async()=>{
  const shop=fixture(5);
  shop.rows[0].email='invalid source email';
  shop.rows[1].billing={phone:'cannot be normalized'};
  for(const row of shop.rows.slice(2,4)){
    const tags=row.id===3?[await customerSourceTag(conn.url,row.id)]:[];
    const profile=shopifyCustomerFixture(id(row.id),{email:row.email,firstName:row.first_name,lastName:row.last_name,tags});
    shop.profiles.set(profile.id,profile);
  }
  let exactReads=0;
  const query=(document,variables)=>{
    assert.match(document,/^query /);
    if(document.startsWith('query MergeCustomer') && variables.id===id(3) && ++exactReads===1){
      throw Error('Private profile read details for synthetic-contact@example.test');
    }
    return shop.query(document,variables);
  };
  const preview=await shop.preview({paired:true,query});
  assert.deepEqual(preview.counts.map(row=>[row.entity,row.total,row.previewed,row.eligible,row.skipped,row.review]),[
    ['customer_merge',5,5,1,1,3],['customers',5,5,1,1,3],
  ]);
  assert.deepEqual(preview.counts.map(row=>Object.entries(row.reviewReasons)),[
    [['unusable_contact',1],['source_or_native_address_review',1],['other_review',1]],
    [['unusable_contact',1],['unsupported_source_data',1],['profile_or_native_address_review',1]],
  ]);
  assert.deepEqual(preview.reviewOverlap,{both:2,matchOnly:1,importOnly:1});
  assert.doesNotMatch(JSON.stringify(preview),/@example\.test|gid:\/\/|Private profile|Fixture|cannot be normalized|position|token/);
  assert.deepEqual(shop.checkpoints,[]);
  assert.deepEqual(shop.writes,[]);
});

test('pins the preview roster through confirmation and reports thin checks without exporting customer IDs',async()=>{
  const shop=fixture(101), previewProgress=[], confirmationProgress=[];
  const preview=await shop.preview({cohortProgress:value=>previewProgress.push(value)});
  const progress=[{done:100,total:101},{done:101,total:101}];
  assert.deepEqual(previewProgress,progress);
  shop.append(102);
  const report=await shop.run(preview,{cohortProgress:value=>confirmationProgress.push(value)});
  assert.deepEqual(confirmationProgress,progress);
  assert.equal(report.state,'complete');
  assert.equal(report.modules[0].total,101);
  assert.equal(shop.writes.length,101);
  assert.ok(![...shop.profiles.values()].some(p=>p.defaultEmailAddress.emailAddress==='c102@example.test'));
  const pin=shop.get(RUN).customerCohort;
  assert.deepEqual(Object.keys(pin),['version','total','head','root']);
  assert.deepEqual([pin.version,pin.total],[2,101]);
  assert.deepEqual(shop.requests.filter(request=>request.fields===CONTACT_FIELDS).map(({order,page})=>[order,page]),
    [['asc',1],['asc',2],['asc',1],['asc',2]]);
  for (const digest of [pin.head,pin.root]) assert.match(digest,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(pin),/example|gid:\/\/|Fixture|Customer/);
});

test('native migration holds both normalized Woo email owners across pages without creating the first',async()=>{
  const shop=fixture(101);
  for(const row of shop.rows.slice(1,-1))row.email='invalid source email '+row.id;
  shop.rows[0].email='shared-owner@example.test';
  shop.rows[100].email='SHARED-OWNER@example.test';
  const preview=await shop.preview();
  const report=await shop.run(preview);
  assert.deepEqual(shop.writes,[]);
  assert.deepEqual(report.modules.map(({processed,created,skipped,review})=>({processed,created,skipped,review})),
    [{processed:101,created:0,skipped:0,review:101}]);
  assert.deepEqual(preview.counts.map(({eligible,review})=>({eligible,review})),[{eligible:0,review:100}]);
  assert.equal(preview.contactOverlapCount,2);
  assert.equal(preview.counts[0].reviewReasons.identity_conflict_or_unavailable,1);
});

test('pauses pin and confirmation on transient cohort failures before acquiring a lease',async()=>{
  const shop=fixture(1), attempts=[];
  shop.failProjectedRead();
  const preview=await shop.preview({onCohortRetry:async details=>{
    attempts.push(details);
    assert.equal(shop.checkpoints.length,0);
    return true;
  }});
  shop.failProjectedRead();
  await assert.rejects(shop.run(preview,{onCohortRetry:async details=>{
    attempts.push(details);
    assert.equal(shop.checkpoints.length,0);
    return false;
  }}),/customer cohort check stopped/);
  assert.deepEqual(attempts,[{phase:'pin',page:1,done:0,total:1},{phase:'recheck',page:1,done:0,total:1}]);
  assert.equal(shop.fields.size,0);
  assert.equal(shop.writes.length,0);
});

test('a signup between processed pages stays outside the pinned run',async()=>{
  const shop=fixture(101);
  let appended=false;
  const report=await shop.run(await shop.preview(),{progress:({report})=>{
    if (appended || report.modules[0].nextPage!==2) return;
    shop.append(102);
    appended=true;
  }});
  assert.equal(appended,true);
  assert.equal(report.state,'complete');
  assert.equal(report.modules[0].processed,101);
  assert.equal(shop.writes.length,101);
  assert.ok(![...shop.profiles.values()].some(p=>p.defaultEmailAddress.emailAddress==='c102@example.test'));
});

test('holds a later page changed during dispatch before making any additional customer writes',async()=>{
  const shop=fixture(201);
  let replaced=false;
  await assert.rejects(shop.run(await shop.preview(),{progress:({report})=>{
    if (replaced || report.modules[0].nextPage!==2) return;
    shop.rows.splice(150,1);
    shop.append(202);
    replaced=true;
  }}),/evidence did not match/);
  assert.equal(replaced,true);
  assert.equal(shop.writes.length,100);
  assert.equal(shop.get(RUN).report.modules[0].nextPage,2);
  assert.equal(shop.get(HISTORY).cursor,null);
});

test('confirmation rejects a deletion or same-count replacement outside the preview sample before acquiring a lease',async t=>{
  for (const replace of [false,true]) await t.test(replace?'same-count replacement':'later page deletion',async()=>{
    const shop=fixture(201), preview=await shop.preview();
    shop.rows.splice(150,1);
    if (replace) shop.append(202);
    await assert.rejects(shop.run(preview),/original customer cohort/);
    assert.equal(shop.fields.size,0);
    assert.deepEqual(shop.writes,[]);
  });
});

test('confirmation rejects Woo contact movement on a later page before acquiring a lease',async()=>{
  const shop=fixture(102);
  for(const row of shop.rows.slice(0,100))row.email='invalid source email '+row.id;
  const [first,second]=shop.rows.slice(-2);
  first.billing={country:'BD',phone:'01712345678'};
  second.billing={country:'BD',phone:'+8801812345678'};
  const preview=await shop.preview();
  [first.billing,second.billing]=[second.billing,first.billing];
  await assert.rejects(shop.run(preview),/original customer cohort/);
  assert.equal(shop.fields.size,0);
  assert.deepEqual(shop.checkpoints,[]);
  assert.deepEqual(shop.writes,[]);
});

test('confirmation rejects a same-customer registration and billing email swap on a later page',async()=>{
  const shop=fixture(101);
  for(const row of shop.rows.slice(0,100))row.email='invalid source email '+row.id;
  const customer=shop.rows[100];
  customer.email='registration@example.test';
  customer.billing.email='billing@example.test';
  const preview=await shop.preview();
  [customer.email,customer.billing.email]=[customer.billing.email,customer.email];
  await assert.rejects(shop.run(preview),/original customer cohort/);
  assert.equal(shop.fields.size,0);
  assert.deepEqual(shop.checkpoints,[]);
  assert.deepEqual(shop.writes,[]);
});

test('a drifted later unprocessed page holds both resume preview and confirmation',async t=>{
  for (const previewFirst of [false,true]) await t.test(previewFirst?'at resumed confirmation':'at resumed preview',async()=>{
    const shop=fixture(201);
    let stop=false;
    const paused=await shop.run(await shop.preview(),{stop:()=>stop,progress:({report})=>{
      if (report.modules[0].nextPage===2) stop=true;
    }});
    assert.equal(paused.state,'paused');
    const preview=previewFirst ? await shop.preview({resume:true}) : null;
    const saved=shop.fields.get(RUN);
    shop.rows.splice(150,1);
    shop.append(202);
    await assert.rejects(previewFirst ? shop.run(preview) : shop.preview({resume:true}),/original customer cohort/);
    assert.equal(shop.fields.get(RUN),saved);
    assert.equal(shop.writes.length,100);
  });
});

test('exact committed-page replay rejects an earlier replaced owner and permits recovery with the original one',async()=>{
  const shop=fixture(201);
  let stop=false;
  const first=await shop.run(await shop.preview(),{stop:()=>stop,progress:({report})=>{
    if (report.modules[0].nextPage===3) stop=true;
  }});
  assert.equal(first.state,'paused');
  assert.equal(first.modules[0].processed,200);
  assert.equal((await readCustomerMigration(shop.query)).runId,shop.get(RUN).id);
  const original=shop.profiles.get(id(1000));
  shop.profiles.delete(original.id);
  shop.profiles.set(id(455),{...original,id:id(455)});
  await assert.rejects(shop.run(await shop.preview({resume:true})),/evidence did not match/);
  assert.equal(shop.writes.length,200);
  shop.profiles.delete(id(455));
  shop.profiles.set(original.id,original);
  assert.equal((await shop.run(await shop.preview({resume:true}))).state,'complete');
  assert.equal(shop.writes.length,201);
});

test('holds a changed earlier WooCommerce page with equivalent row counts before any more writes',async()=>{
  const shop=fixture(201);
  let stop=false;
  await shop.run(await shop.preview(),{stop:()=>stop,progress:({report})=>{if (report.modules[0].nextPage===3) stop=true;}});
  shop.rows[0].first_name='Source changed';
  await assert.rejects(shop.run(await shop.preview({resume:true})),/evidence did not match/);
  assert.equal(shop.writes.length,200);
});

test('paired phases resume through a partial create page with its original no-owner deferral',async()=>{
  const shop=fixture(2), existing={...shopifyCustomerFixture(id(4),{email:shop.rows[1].email,firstName:'Fixture',lastName:'Customer'}),updatedAt:'2026-12-01T00:00:00Z'};
  shop.profiles.set(existing.id,existing);
  let stop=false,appended=false;
  const first=await shop.run(await shop.preview({paired:true}),{stop:()=>stop,progress:({report,current})=>{
    if (!appended && report.modules[0].nextPage===2) { shop.append(3); appended=true; }
    if (current?.entity==='customers'&&current.done===1) stop=true;
  }});
  assert.equal(first.state,'paused');
  assert.equal(appended,true);
  assert.deepEqual(shop.writes.map(([kind])=>kind),['tag','create']);
  assert.equal(shop.get(HISTORY).cursor.customerProof.kinds,'3');
  assert.deepEqual((await readCustomerMigration(shop.query)).current,{entity:'customers',page:1,done:1,total:2,phase:'execute'});
  const pinned=shop.get(RUN).customerCohort;
  shop.append(4);
  const preview=await shop.preview({resume:true});
  shop.append(5);
  const resumed=await shop.run(preview);
  assert.equal(resumed.state,'complete');
  assert.deepEqual(resumed.modules.map(({entity,processed})=>[entity,processed]),[['customer_merge',2],['customers',2]]);
  assert.deepEqual(shop.writes.map(([kind])=>kind),['tag','create']);
  assert.deepEqual(shop.get(RUN).customerCohort,pinned);
});

test('the same lookup used for writes holds a paired owner that changed after page verification',async t=>{
  for (const replace of [false,true]) await t.test(replace?'replaced owner':'deleted owner',async()=>{
    const shop=fixture(1), existing={...shopifyCustomerFixture(id(4),{email:shop.rows[0].email,firstName:'Fixture',lastName:'Customer'}),updatedAt:'2026-12-01T00:00:00Z'};
    shop.profiles.set(existing.id,existing);
    let changed=false;
    shop.onClaim(({entity})=>{
      if (entity!=='customers' || changed) return;
      changed=true;
      shop.profiles.delete(existing.id);
      if (replace) shop.profiles.set(id(5),{...existing,id:id(5)});
    });
    await assert.rejects(shop.run(await shop.preview({paired:true})),/evidence did not match/);
    assert.equal(changed,true);
    assert.deepEqual(shop.writes,[['tag',existing.id]]);
    assert.equal(shop.get(HISTORY).pending,null);
    assert.equal(shop.get(HISTORY).cursor.outcomes,'');
  });
});

test('a changed lease after the history claim prevents the native customer write',async()=>{
  const shop=fixture(1);
  shop.onClaim(()=>{
    const run=shop.get(RUN);
    run.lease={id:'b'.repeat(24),updated:Date.now()};
    shop.fields.set(RUN,{value:JSON.stringify(run),compareDigest:'another-session'});
  });
  await assert.rejects(shop.run(await shop.preview()),/evidence did not match/);
  assert.equal(shop.get(HISTORY).pending,null);
  assert.equal(shop.get(HISTORY).cursor.outcomes,'');
  assert.deepEqual(shop.writes,[]);
});

test('a missing active cursor or proof cannot restart a native run or enter the legacy runner',async()=>{
  const shop=fixture(2);
  let stop=false;
  await shop.run(await shop.preview(),{stop:()=>stop,progress:({current})=>{if (current?.done===1) stop=true;}});
  await assert.rejects(openRunLedger(shop.query,{origin:conn.url,target:{domain:shop.get(RUN).report.destination,currency:'BDT'},
    config:{selected:['customers']},counts:[{entity:'customers',total:2}]},{},{resume:true}),/Resume with the same/i);
  const saved=shop.fields.get(HISTORY);
  shop.fields.delete(HISTORY);
  await assert.rejects(shop.run(await shop.preview({resume:true})),/evidence did not match/);
  shop.fields.set(HISTORY,saved);
  shop.fields.delete(PROOF);
  await assert.rejects(shop.run(await shop.preview({resume:true})),/evidence did not match/);
  assert.equal(shop.writes.length,1);
});

test('a failed atomic page checkpoint never advances report or proof independently of the cursor',async()=>{
  const shop=fixture(1);
  shop.rejectWhen(items=>items.length===3&&JSON.parse(items[0].value).report.modules[0].nextPage===2);
  await assert.rejects(shop.run(await shop.preview()),/evidence did not match/);
  assert.equal(shop.get(RUN).report.modules[0].nextPage,1);
  assert.equal(shop.get(PROOF).stages[1].length,0);
  assert.equal(shop.get(HISTORY).cursor.outcomes,'c');
  assert.equal(shop.writes.length,1);
});

test('closing a paused native job clears only its verified cursor and preserves proof',async()=>{
  const shop=fixture(2);
  let stop=false;
  await shop.run(await shop.preview(),{stop:()=>stop,progress:({current})=>{if (current?.done===1) stop=true;}});
  const {runId}=await readCustomerMigration(shop.query), proof=shop.fields.get(PROOF), history=shop.fields.get(HISTORY);
  await assert.rejects(closeCustomerMigration(runId,{query:shop.query}),/Confirm closing/);
  await assert.rejects(closeCustomerMigration('a'.repeat(24),{confirmed:true,query:shop.query}),/evidence did not match/);
  const lock=shop.get(HISTORY);
  shop.fields.set(HISTORY,{...history,value:JSON.stringify({...lock,pending:{entity:'customers',token:'a'.repeat(64)}})});
  await assert.rejects(closeCustomerMigration(runId,{confirmed:true,query:shop.query}),/uncertain write/);
  shop.fields.set(HISTORY,history);
  const closed=await closeCustomerMigration(runId,{confirmed:true,query:shop.query});
  assert.equal(closed.state,'review');
  assert.equal(shop.get(HISTORY).cursor,null);
  assert.equal(shop.fields.get(PROOF),proof);
  assert.equal(await readCustomerMigration(shop.query),null);
  assert.equal(shop.writes.length,1);
  assert.equal((await shop.run(await shop.preview())).state,'complete');
  assert.equal(shop.writes.length,2);
});

test('a pre-pin native job can be safely closed without guessing its original population',async()=>{
  const shop=fixture(2);
  let stop=false;
  await shop.run(await shop.preview(),{stop:()=>stop,progress:({current})=>{if (current?.done===1) stop=true;}});
  const run=shop.get(RUN), stored=shop.fields.get(RUN);
  delete run.customerCohort;
  shop.fields.set(RUN,{...stored,value:JSON.stringify(run)});
  shop.append(3);
  const saved=await readCustomerMigration(shop.query), requests=shop.requests.length;
  assert.equal(saved.needsClose,true);
  assert.equal(saved.current.done,1);
  await assert.rejects(shop.preview({resume:true}),/Close the saved customer run/);
  assert.equal(shop.requests.length,requests);
  assert.equal(shop.writes.length,1);
  assert.equal((await closeCustomerMigration(saved.runId,{confirmed:true,query:shop.query})).state,'review');
  assert.equal(shop.writes.length,1);
  assert.equal(shop.get(HISTORY).cursor,null);
  assert.equal(await readCustomerMigration(shop.query),null);
});

test('a legacy v1 contact-blind cohort only permits closing its existing saved customer run',async()=>{
  const shop=fixture(2);
  let stop=false;
  const paused=await shop.run(await shop.preview(),{stop:()=>stop,progress:({current})=>{
    if(current?.done===1)stop=true;
  }});
  assert.equal(paused.state,'paused');
  const run=shop.get(RUN),stored=shop.fields.get(RUN);
  const {total,head,root}=run.customerCohort;
  const legacy={version:1,total,head,root};
  shop.fields.set(RUN,{...stored,value:JSON.stringify({...run,customerCohort:legacy})});
  const priorRun=shop.fields.get(RUN),priorProof=shop.fields.get(PROOF),priorHistory=shop.fields.get(HISTORY);
  const settled=structuredClone([...shop.profiles]);
  const requests=shop.requests.length;
  const saved=await readCustomerMigration(shop.query);
  assert.equal(saved.needsClose,true);
  assert.equal(saved.current.done,1);
  await assert.rejects(shop.preview({resume:true}),/Close the saved customer run/);
  assert.equal(shop.requests.length,requests);
  assert.equal(shop.fields.get(RUN),priorRun);
  assert.equal(shop.fields.get(PROOF),priorProof);
  assert.equal(shop.fields.get(HISTORY),priorHistory);
  assert.equal((await closeCustomerMigration(saved.runId,{confirmed:true,query:shop.query})).state,'review');
  assert.deepEqual(shop.get(RUN).customerCohort,legacy);
  assert.equal(shop.fields.get(PROOF),priorProof);
  assert.equal(shop.get(HISTORY).cursor,null);
  assert.deepEqual([...shop.profiles],settled);
  assert.equal(shop.writes.length,1);
});

test('the native action safely clears an exact orphan cursor after a generic App Home close',async()=>{
  const shop=fixture(2);
  let stop=false;
  await shop.run(await shop.preview(),{stop:()=>stop,progress:({current})=>{if (current?.done===1) stop=true;}});
  const cursor=shop.get(HISTORY).cursor, proof=shop.fields.get(PROOF);
  await closeRunLedger(shop.query,true);
  assert.equal(shop.get(RUN).report.state,'review');
  assert.deepEqual(shop.get(HISTORY).cursor,cursor);
  assert.equal(shop.writes.length,1);
  const abandoned=await readCustomerMigration(shop.query);
  assert.equal(abandoned.needsClose,true);
  await assert.rejects(shop.preview({resume:true}),/evidence did not match/);
  await assert.rejects(shop.run(await shop.preview()),/Close the saved customer checkpoint/);
  assert.equal(shop.writes.length,1);
  assert.equal((await closeCustomerMigration(abandoned.runId,{confirmed:true,query:shop.query})).state,'review');
  assert.equal(shop.get(HISTORY).cursor,null);
  assert.equal(shop.fields.get(PROOF),proof);
  assert.equal((await shop.run(await shop.preview())).state,'complete');
  assert.equal(shop.writes.length,2);
});
