import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional,scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {normalizeCustomerForImport} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {customerSourceTag} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {shopifyCustomerFixture} from './helpers/shopify-customer-fixture.mjs';

const conn=connection('https://exact-customers.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'exact-customers-target.myshopify.com',currencyCode:'BDT'};
const installation='gid://shopify/AppInstallation/1';
const customerId=id=>'gid://shopify/Customer/'+id;
const wooCustomer=id=>({id,email:'customer-'+id+'@example.com',first_name:'Fixture',last_name:String(id),
 date_modified_gmt:'2025-02-01T04:00:00',billing:{address_1:'10 Billing Street',city:'Dhaka',country:'BD',postcode:'1205',phone:'+880171234'+String(id).padStart(4,'0')},
 shipping:{address_1:'11 Shipping Street',city:'Chattogram',country:'BD',postcode:'4100'}});
const reply=(rows,{total=rows.length,status=200,headers={}}={})=>Response.json(rows,
 {status,headers:{'X-WP-Total':String(total),'X-WP-TotalPages':total?'1':'0',...headers}});

function fixture(count=3){
 const source=Array.from({length:count},(_,i)=>wooCustomer(i+101));
 const profiles=[],calls=[],reads=[],creates=[],createOptions=[];
 let journal=null;
 const model={source,profiles,calls,reads,creates,createOptions};
 const query=async(document,variables,options)=>{
  const operation=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='HistoryPermissions')return {shop,currentAppInstallation:{id:installation,accessScopes:[{handle:'write_customers'}]}};
  if(operation==='ReadAppField')return {currentAppInstallation:{id:installation,metafield:journal}};
  if(operation==='WriteAppField'){
   const [field]=variables.fields;
   assert.equal(field.key,'history_pending_v1');
   assert.equal(field.compareDigest,journal?.compareDigest??null);
   assert.doesNotMatch(field.value,/@example\.com|Billing Street|Shipping Street/);
   journal={value:field.value,compareDigest:String(calls.length)};
   if(JSON.parse(field.value).pending)await model.afterClaim?.();
   return {metafieldsSet:{metafields:[journal],userErrors:[]}};
  }
  if(operation==='HistoryCustomer'){
   const nodes=profiles.filter(profile=>[profile.defaultEmailAddress?.emailAddress,
    profile.defaultPhoneNumber?.phoneNumber,...profile.tags].some(value=>value&&variables.q.includes(JSON.stringify(value))));
   return {customers:model.lookup?.(nodes)??{nodes,pageInfo:{hasNextPage:false}}};
  }
  if(operation==='MergeCustomer')return {customer:structuredClone(profiles.find(profile=>profile.id===variables.id))};
  if(operation==='HistoryCustomerCreate'){
   const {input}=variables,id=customerId(1000+creates.length);
   creates.push(structuredClone(input));
   createOptions.push(options);
   const outcome=await model.createReply?.(input);
   if(outcome!==undefined)return outcome;
   const profile=shopifyCustomerFixture(id,input);
   model.changeCreated?.(profile);
   profiles.push(profile);
   return {customerCreate:{customer:{id},userErrors:[]}};
  }
  assert.fail('Unexpected operation '+operation);
 };
 const fetcher=async(url,init)=>{
  const {pathname,searchParams}=new URL(url);
  assert.equal(init.method,'GET');
  assert.equal(init.cache,'no-store');
  assert.equal(pathname,'/wp-json/wc/v3/customers');
  assert.equal(searchParams.get('page'),'1');
  assert.equal(searchParams.get('per_page'),'100');
  assert.equal(searchParams.get('orderby'),'id');
  assert.equal(searchParams.get('order'),'asc');
  const include=searchParams.get('include');
  reads.push(include);
  const rows=source.filter(row=>!include||include.split(',').includes(String(row.id)));
  return model.reply?.(rows)??reply(rows);
 };
 return Object.assign(model,{
  async existing(row,{linked=true,id=customerId(row.id)}={}){
   const {input,addresses}=normalizeCustomerForImport(row,await customerSourceTag(conn.url,row.id));
   const profile=shopifyCustomerFixture(id,{...input,addresses,...(!linked?{tags:[]}:{})});
   profiles.push(profile);
   return profile;
  },
  preview:(ids=source.map(r=>r.id),extra={})=>scanAdditional(conn,{entity:'customers',authorized:true,
   options:{exactCustomerIds:ids},...extra},query,fetcher),
  apply:(plan,extra={})=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,...extra}),
  journal:()=>JSON.parse(journal?.value??'null'),
 });
}

test('previews 29 exact customer IDs, writes only an approved row, and replays with verified addresses',async()=>{
 const m=fixture(29),ids=m.source.map(row=>row.id);
 const plan=await m.preview([...ids].reverse());
 assert.deepEqual(m.reads,[ids.join(',')]);
 assert.deepEqual(plan.options.exactCustomerIds,ids);
 assert.deepEqual(plan.records.map(row=>row.label),ids.map(id=>'WooCommerce customer '+id));
 assert.ok(plan.records.every(row=>row.payload&&!row.issue&&!row.skip));
 assert.ok(!m.calls.includes('WriteAppField'));
 const selected={...plan,records:[plan.records[28]]};
 assert.deepEqual(await m.apply(selected),[{position:29,status:'created',id:customerId(1000)}]);
 const [written]=m.creates;
 assert.equal(written.email,m.source[28].email);
 assert.equal(written.tags[0],await customerSourceTag(conn.url,ids[28]));
 assert.deepEqual(written.addresses.map(address=>address.address1),['10 Billing Street','11 Shipping Street']);
 assert.deepEqual(m.reads,Array(3).fill(ids.join(',')));
 assert.equal(m.journal().pending,null);
 const replay=await m.preview([ids[28]]);
 assert.equal(replay.records[0].skip,true);
 const priorClaims=m.calls.filter(operation=>operation==='WriteAppField').length;
 assert.deepEqual(await m.apply(replay),[{position:1,status:'skipped'}]);
 m.profiles[0].addressesV2.nodes.pop();
 assert.equal((await m.apply(replay))[0].status,'review');
 assert.equal(m.calls.filter(operation=>operation==='WriteAppField').length,priorClaims);
 assert.equal(m.creates.length,1);
});

test('exact customer preview checks existing markers, profiles and cohort contact collisions',async()=>{
 const m=fixture(8);
 await m.existing(m.source[0]);
 await m.existing(m.source[1],{linked:false});
 (await m.existing(m.source[2])).addressesV2.nodes[0].address1='Different Street';
 m.source[4].email=m.source[3].email.toUpperCase();
 m.source[5].billing.phone=m.source[6].billing.phone;
 const result=await m.preview();
 assert.deepEqual(result.records.map(row=>row.issue?'review':row.skip?'verified':'ready'),
  ['verified','review','review','review','review','review','review','ready']);
 assert.ok(!m.calls.includes('WriteAppField'));
 assert.equal(m.creates.length,0);
});

test('exact customer preview rejects unsupported options before any service read',async()=>{
 for(const [ids,extra] of [
  [[],{}],[null,{}],[[101,101],{}],[[0],{}],[['101'],{}],[[Number.MAX_SAFE_INTEGER+1],{}],
  [Array.from({length:51},(_,i)=>i+1),{}],[[101],{page:2}],[[101],{demo:true}],[[101],{entity:'customer_merge'}],
  [[101],{options:{exactCustomerIds:[101],exactProductIds:[101]}}],
  [[101],{options:{exactCustomerIds:[101],pairedCustomers:true}}],
 ]){
  const m=fixture();
  await assert.rejects(m.preview(ids,extra),/exact|distinct/i);
  assert.deepEqual(m.calls,[]);
  assert.deepEqual(m.reads,[]);
 }
});

test('exact customer preview rejects missing, substituted, unordered or partial WooCommerce responses',async t=>{
 for(const [name,handler] of [
  ['missing',rows=>reply(rows.slice(0,1))],
  ['substituted',rows=>reply([rows[0],{...rows[1],id:103}])],
  ['unordered',rows=>reply([...rows].reverse())],
  ['incorrect totals',rows=>reply(rows,{total:3})],
  ['partial status',rows=>reply(rows,{status:206})],
  ['content range',rows=>reply(rows,{headers:{'Content-Range':'items 0-1/2'}})],
 ])await t.test(name,async()=>{
  const m=fixture();
  m.reply=handler;
  await assert.rejects(m.preview([101,102]));
  assert.ok(!m.calls.includes('HistoryCustomer'));
  assert.ok(!m.calls.includes('WriteAppField'));
 });
});

test('exact customer confirmation requires the same raw WooCommerce rows and an approved position',async()=>{
 const m=fixture(),plan=await m.preview([101,102]);
 m.source[1].billing.address_2='New apartment';
 await assert.rejects(m.apply(plan),/source.*changed/i);
 delete m.source[1].billing.address_2;
 const [row]=plan.records;
 for(const records of [[{...row,position:2}],[{...row,position:'1'}],[row,row],
  [{...row,payload:{...row.payload,input:{...row.payload.input,email:'unapproved@example.com'}}}]]){
  await assert.rejects(m.apply({...plan,records}),/source.*changed/i);
 }
 assert.ok(!m.calls.includes('WriteAppField'));
 assert.equal(m.creates.length,0);
});

test('exact customer actions hold an incomplete owner lookup or a late conflicting owner',async()=>{
 const incomplete=fixture();
 incomplete.lookup=nodes=>({nodes,pageInfo:{}});
 const held=await incomplete.preview([101]);
 assert.equal(held.records[0].skip,undefined);
 assert.ok(held.records[0].issue);
 const m=fixture(),plan=await m.preview([101]);
 m.afterClaim=()=>m.existing(m.source[0],{linked:false});
 const result=await m.apply(plan);
 assert.deepEqual(result.map(row=>row.status),['review']);
 assert.ok(result[0].reason);
 assert.equal(m.journal().pending,null);
 assert.equal(m.creates.length,0);
});

test('failed exact customer address verification leaves the uncertain write claimed',async()=>{
 const m=fixture(),plan=await m.preview([101,102]);
 m.changeCreated=profile=>profile.addressesV2.nodes.pop();
 assert.deepEqual(await m.apply(plan),[{position:1,status:'review'}]);
 assert.equal(m.creates.length,1);
 assert.ok(m.journal().pending);
 await assert.rejects(m.apply(plan),/reconciliation/);
 assert.equal(m.creates.length,1);
});

const rejectedPhone=(...field)=>({customerCreate:{customer:null,userErrors:[{field}]}});

test('a definitive exact customer phone rejection verifies absence and continues without resending',async()=>{
 const m=fixture(),plan=await m.preview([101,102]),sequence=[];
 m.lookup=nodes=>{sequence.push('owner');return {nodes,pageInfo:{hasNextPage:false}};};
 m.createReply=()=>{sequence.push('create');return m.creates.length===1?rejectedPhone('phone'):undefined;};
 const result=await m.apply(plan);
 assert.deepEqual(result.map(row=>[row.position,row.status,row.id]),[[1,'review',undefined],[2,'created',customerId(1001)]]);
 assert.ok(result[0].reason);
 assert.doesNotMatch(JSON.stringify(result),/@example\.com|Billing Street|Shipping Street|\+880/);
 assert.deepEqual(sequence,['owner','create','owner','owner','create']);
 assert.deepEqual(m.createOptions,[{retryThrottles:false},{retryThrottles:false}]);
 assert.deepEqual(m.journal().recent,[plan.records[1].token]);
 assert.equal(m.journal().pending,null);
});

test('uncertain exact customer responses and owner evidence retain the claim without a retry',async t=>{
 for(const [label,createReply] of [
  ['transport failure',()=>{throw Error('fixture transport');}],
  ['partial rejection',()=>({customerCreate:{customer:null,userErrors:[{field:['phone']},{}]}})],
  ['unrecognized phone path',()=>rejectedPhone('input','phone')],
  ['unrelated rejection',()=>rejectedPhone('input','email')],
  ['returned customer alongside a phone error',()=>({customerCreate:{customer:{id:customerId(1000)},userErrors:[{field:['phone']}]}})],
  ['late contact owner',async m=>{await m.existing(m.source[0],{linked:false});return rejectedPhone('phone');}],
  ['late source marker owner',async m=>{await m.existing(m.source[0]);return rejectedPhone('phone');}],
  ['unreadable owner probe',m=>{m.lookup=()=>{throw Error('fixture owner probe');};return rejectedPhone('phone');}],
 ])await t.test(label,async()=>{
  const m=fixture(),plan=await m.preview([101,102]);
  m.createReply=()=>createReply(m);
  assert.deepEqual(await m.apply(plan),[{position:1,status:'review'}]);
  assert.equal(m.creates.length,1);
  assert.ok(m.journal().pending);
  await assert.rejects(m.apply(plan),/reconciliation/);
  assert.equal(m.creates.length,1);
 });
});

test('exact customer confirmation rechecks the full source roster after claiming each row',async t=>{
 for(const phase of ['after-claim','between-creates','stop-after-claim']) await t.test(phase,async()=>{
  const m=fixture(),plan=await m.preview([101,102]),completed=[];
  let stopped=false;
  if(phase==='after-claim')m.afterClaim=()=>{m.source[1].billing.address_2='Changed after claim';};
  if(phase==='between-creates')m.changeCreated=()=>{m.source[1].billing.address_2='Changed during first create';};
  if(phase==='stop-after-claim')m.afterClaim=()=>{stopped=true;};
  const ownerChecks=m.calls.filter(operation=>operation==='HistoryCustomer').length;
  await assert.rejects(m.apply(plan,{progress:rows=>completed.splice(0,completed.length,...rows),stop:()=>stopped}),
   phase==='stop-after-claim'?/stop|paused/i:/source.*changed/i);
  const created=phase==='between-creates'?1:0;
  assert.equal(m.creates.length,created);
  assert.equal(m.journal().pending,null);
  assert.equal(m.journal().recent.length,created);
  assert.equal(m.calls.filter(operation=>operation==='HistoryCustomer').length,ownerChecks+created);
  assert.deepEqual(completed,created?[{position:1,status:'created',id:customerId(1000)}]:[]);
 });
});

test('the exact customer callback runs once before fresh WooCommerce and Shopify owner checks',async()=>{
 const m=fixture(),plan=await m.preview([101]),events=[];
 m.reply=rows=>{events.push('WooCommerce');return reply(rows);};
 m.lookup=nodes=>{events.push('Shopify owner');return {nodes,pageInfo:{hasNextPage:false}};};
 const result=await m.apply({...plan,beforeAdditionalMutation:async()=>{
  assert.ok(m.journal().pending);
  events.push('write callback');
  await m.existing(m.source[0],{linked:false});
 }});
 assert.deepEqual(events,['WooCommerce','write callback','WooCommerce','Shopify owner']);
 assert.deepEqual(result.map(row=>row.status),['review']);
 assert.equal(m.journal().pending,null);
 assert.equal(m.creates.length,0);
});
