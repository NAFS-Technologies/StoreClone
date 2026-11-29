import test from 'node:test';
import assert from 'node:assert/strict';
import {automaticScheduleRules,autoSyncDecision,operationTotals} from '../src/auto-sync.mjs';
import {pricingConfig,pricingUrl,subscriptionStatus,accountUsage} from '../src/account.mjs';
import {openDb,jobs} from '../src/db.mjs';
import {ledger,createSchedule,scheduleNext} from '../src/jobs-durable.mjs';
const target='gid://shopify/Product/123',op={kind:'product',action:'update',sourceId:'source-p',targetId:target,input:{},variantUpdates:[{id:'v',price:'22.00'}],quantityUpdates:[{quantity:4,changeFromQuantity:3}]};
const plan={rules:{mode:'merge',fields:['variants','inventory','images','tags'],variantFields:['price','sku'],products:'all',rights:true,currencyConfirmed:true,locationMap:{s:'d'}},health:{blocking:0,checks:[]},conflicts:[],warnings:[],operations:[op,{kind:'product',action:'create',sourceId:'new',input:{title:'New'}}]};
const consent={automatic:true,automaticConfirm:true};
test('auto schedule requires explicit consent and narrows to reviewed product identities and selected fields',()=>{
  assert.throws(()=>automaticScheduleRules(plan,{automatic:true}),/consent/);
  assert.throws(()=>automaticScheduleRules({...plan,rules:{...plan.rules,mode:'skip'}},consent),/Merge/);
  const rules=automaticScheduleRules(plan,consent);
  assert.deepEqual(rules.products,['source-p']);assert.deepEqual(rules.fields,['variants','inventory']);assert.deepEqual(rules.variantFields,['price']);assert.deepEqual(rules.autoTargets,{'source-p':target});
  assert.deepEqual(rules.collections,[]);assert.deepEqual(rules.assets,[]);
});
test('automatic sync fails closed for changed matches, conflicts, new products, unexpected fields or stale quantity inputs',()=>{
  const rules=automaticScheduleRules(plan,consent),current={...plan,operations:[op]};
  assert.equal(autoSyncDecision(current,rules).state,'ready');
  for(const p of [{...current,operations:[{...op,targetId:'gid://shopify/Product/999'}]},{...current,operations:[{...op,action:'create'}]},{...current,operations:[{...op,input:{title:'Changed'}}]},{...current,operations:[{...op,variantUpdates:[{id:'v',barcode:'abc'}]}]},{...current,operations:[{...op,quantityUpdates:[{quantity:2}]}]},{...current,conflicts:[{}]},{...current,health:{blocking:0,checks:[{key:'stock',count:1}]}}]){
    assert.equal(autoSyncDecision(p,rules).state,'blocked');
  }
  assert.equal(autoSyncDecision({...current,operations:[{...op,action:'skip',variantUpdates:[],quantityUpdates:[]}]},rules).state,'no_changes');
  assert.equal(autoSyncDecision({...current,operations:[{...op,variantUpdates:[{id:'v',compareAtPrice:'30'}]}]},rules).state,'blocked');
});
test('progress aggregation is bounded and tenant scoped',()=>{
  const db=openDb(':memory:'),store=jobs(db),l=ledger(db),id=store.create('shop','import',{}),job=store.get('shop',id);
  for(let i=0;i<40;i++){l.begin(job,i);l.finish(job,i,{kind:'product',title:'P'+i,status:i===0?'review_required':'verified'})}
  const result=l.summary(job,operationTotals({operations:Array(50).fill({kind:'product'})}));
  assert.equal(result.total,50);assert.equal(result.processed,40);assert.equal(result.recent.length,10);assert.equal(result.statuses.review_required,1);assert.equal(l.summary({id,shop:'other'},{}).processed,0);
  assert.equal(accountUsage(db,'shop').active.used,1);assert.equal(accountUsage(db,'other').active.used,0);db.close();
});
test('schedule does not overlap its existing active run',()=>{
  const db=openDb(':memory:'),store=jobs(db);db.prepare('INSERT INTO links VALUES(?,?)').run('dest','source');
  const id=createSchedule(db,'dest','source',{}, {name:'Test',intervalMinutes:60,confirm:true},100);
  scheduleNext(db,store,3600100);assert.equal(store.list('dest').length,1);
  db.prepare('UPDATE schedules SET next_at=0 WHERE id=?').run(id);scheduleNext(db,store,7200100);assert.equal(store.list('dest').length,1);db.close();
});
test('Shopify App Pricing reads the authorized shop only and fails without pretending there is no subscription',async()=>{
  assert.equal(pricingConfig({}),null);
  const config=pricingConfig({SHOPIFY_APP_HANDLE:'storeclone',SHOPIFY_PARTNER_ID:'123',SHOPIFY_PARTNER_APP_ID:'gid://shopify/App/4',SHOPIFY_PARTNER_ACCESS_TOKEN:'private'});
  const shop='dest.myshopify.com',id='gid://shopify/Shop/5';
  assert.equal(pricingUrl(shop,config.handle),'https://admin.shopify.com/store/dest/charges/storeclone/pricing_plans');
  let called=false;const active=await subscriptionStatus(config,shop,id,{fetcher:async(url,request)=>{called=true;assert.equal(url,'https://partners.shopify.com/123/api/2026-10/graphql.json');assert.equal(request.headers['X-Shopify-Access-Token'],'private');assert.deepEqual(JSON.parse(request.body).variables,{appId:config.appId,shopId:id});return {ok:true,json:async()=>({data:{activeSubscription:{shop:{id,myshopifyDomain:shop},billingPeriod:'EVERY_30_DAYS',items:[]}}})}}});
  assert.equal(called,true);assert.equal(active.status,'active');assert.equal(JSON.stringify(active).includes('private'),false);
  assert.equal((await subscriptionStatus(config,shop,id,{fetcher:async()=>({ok:false})})).status,'unavailable');
  assert.equal((await subscriptionStatus(config,shop,id,{fetcher:async()=>({ok:true,json:async()=>({data:{activeSubscription:null}})})})).status,'none');
  assert.equal((await subscriptionStatus(config,shop,id,{fetcher:async()=>({ok:true,json:async()=>({data:{activeSubscription:{shop:{id,myshopifyDomain:'other.myshopify.com'}}}})})})).status,'unavailable');
});
