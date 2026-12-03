import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {closeRunLedger, openRunLedger} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {closeCustomerMigration, executeCustomerMigration, previewCustomerMigration, readCustomerMigration} from '../shopify-hosted/extensions/additional-data-action/src/customer-migration.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';

const conn=connection('https://shop.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'fixture.myshopify.com',currencyCode:'BDT'};
const RUN='full_run_v2', PROOF='customer_resume_v1', HISTORY='history_pending_v1';
const id=value=>`gid://shopify/Customer/${value}`;

function fixture(count) {
  const rows=Array.from({length:count},(_,index)=>({id:index+1,email:`c${index+1}@example.test`,first_name:'Fixture',last_name:'Customer',billing:{},shipping:{}}));
  const fields=new Map(), profiles=new Map(), writes=[], checkpoints=[];
  let revision=0, nextCustomer=1000, reject=null, afterClaim=null;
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
    assert.equal(url.pathname,'/wp-json/wc/v3/customers');
    assert.equal(options.cache,'no-store');
    assert.equal(options.method,'GET');
    return Response.json(rows.slice((page-1)*size,page*size),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/size))}});
  };
  const transport={query,fetcher}, get=field=>JSON.parse(fields.get(field).value);
  return {rows,fields,profiles,writes,checkpoints,query,get, rejectWhen:predicate=>{reject=predicate;},onClaim:callback=>{afterClaim=callback;},
    preview:options=>previewCustomerMigration(conn,{...transport,...options}),
    run:(preview,options)=>executeCustomerMigration(preview,conn,{...transport,confirmed:true,...options})};
}

test('native preview does not acquire a lease or authorize cloned plans',async()=>{
  const shop=fixture(1), preview=await shop.preview();
  assert.deepEqual(preview.counts,[{entity:'customers',total:1,previewed:1,eligible:1,skipped:0,review:0}]);
  assert.equal(shop.fields.size,0);
  await assert.rejects(shop.run(structuredClone(preview)),/Confirm the current/);
  await assert.rejects(shop.run(preview,{confirmed:false}),/Confirm the current/);
  const complete=await shop.run(preview);
  assert.equal(complete.state,'complete');
  assert.deepEqual(shop.get(PROOF).stages.map(stage=>stage.length),[0,1]);
  assert.equal(shop.get(HISTORY).cursor,null);
  assert.equal(shop.get(RUN).lease,null);
  assert.ok(shop.checkpoints.some(keys=>keys.join()===`${RUN},${PROOF},${HISTORY}`));
  assert.doesNotMatch(JSON.stringify(shop.get(PROOF)),/example|gid:\/\/|Fixture|Customer/);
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
  let stop=false;
  const first=await shop.run(await shop.preview({paired:true}),{stop:()=>stop,progress:({current})=>{
    if (current?.entity==='customers'&&current.done===1) stop=true;
  }});
  assert.equal(first.state,'paused');
  assert.deepEqual(shop.writes.map(([kind])=>kind),['tag','create']);
  assert.equal(shop.get(HISTORY).cursor.customerProof.kinds,'3');
  assert.deepEqual((await readCustomerMigration(shop.query)).current,{entity:'customers',page:1,done:1,total:2,phase:'execute'});
  const resumed=await shop.run(await shop.preview({resume:true}));
  assert.equal(resumed.state,'complete');
  assert.deepEqual(resumed.modules.map(({entity,processed})=>[entity,processed]),[['customer_merge',2],['customers',2]]);
  assert.deepEqual(shop.writes.map(([kind])=>kind),['tag','create']);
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
