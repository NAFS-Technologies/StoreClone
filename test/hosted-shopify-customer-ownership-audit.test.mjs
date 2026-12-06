import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareMissingCustomerCsv} from '../shopify-hosted/extensions/app-home/src/customer-bulk.js';
import {prepareCustomerAuditCsv} from '../shopify-hosted/extensions/customer-audit/src/customer-audit.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';

const conn={url:'https://ownership-audit.example',key:'ck_'+'a'.repeat(40),secret:'cs_'+'b'.repeat(40)};
const shop={myshopifyDomain:'ownership-audit.myshopify.com',currencyCode:'BDT'};
const date='2026-12-06T01:00:00Z';
const gid=id=>`gid://shopify/Customer/${id}`;
const sourceHash=id=>fingerprint([conn.url,'customers',id]);
const shopifyHash=id=>fingerprint([shop.myshopifyDomain,'shopify-customers',gid(id)]);
const sourceTag=async id=>'scwoo-'+(await sourceHash(id)).slice(0,48);
const source=(id,email,phone)=>({
 id,email,first_name:'Private First',last_name:'Private Last',billing:{country:'BD',phone},
});
const profile=(id,email,phone,tags=[])=>({
 id:gid(id),updatedAt:date,firstName:'Private First',lastName:'Private Last',tags,
 defaultEmailAddress:email?{emailAddress:email}:null,defaultPhoneNumber:phone?{phoneNumber:phone}:null,
 defaultAddress:null,addressesV2:{nodes:[],pageInfo:{hasNextPage:false}},
});

function fixture(sourceRows,destination){
 const calls=[],identityRevisionReads=[];
 const m={sourceRows,destination,calls,identityRevisionReads};
 const query=async(document,{q,ids}={})=>{
  assert.match(document,/^query /);
  const operation=/^query (\w+)/.exec(document)?.[1];
  calls.push(operation);
  if(operation==='HistoryPermissions')return {shop,currentAppInstallation:{accessScopes:[{handle:'read_customers'},{handle:'write_customers'}]}};
  if(operation==='WooBulkCustomerLatest')return {customers:{nodes:destination.slice(-1)}};
  if(operation==='WooCustomerAuditProfiles'){
   const nodes=structuredClone(ids.map(id=>destination.find(row=>row.id===id)??null));
   m.afterProfiles?.(nodes);
   return {nodes};
  }
  assert.match(q,/^id:<=\d+(?: id:>\d+)?$/);
  const [upper,after=0]=q.match(/\d+/g).map(Number);
  const rows=destination.filter(row=>{
   const id=Number(row.id.split('/').at(-1));
   return id>after&&id<=upper;
  });
  if(operation==='WooBulkCustomerCount')return {customersCount:{count:rows.length,precision:'EXACT'}};
  assert.equal(operation,'WooBulkCustomerIdentities');
  const withRevision=/\bupdatedAt\b/.test(document);
  identityRevisionReads.push(withRevision);
  const nodes=rows.slice(0,250).map(({updatedAt,...row})=>withRevision?{...row,updatedAt}:row);
  return {customers:{nodes:structuredClone(nodes),pageInfo:{hasNextPage:rows.length>250}}};
 };
 const fetcher=async(url,init)=>{
  const u=new URL(url);
  assert.equal(u.origin,conn.url);
  assert.equal(u.pathname,'/wp-json/wc/v3/customers');
  assert.equal(init.method,'GET');
  const descending=u.searchParams.get('order')==='desc';
  const perPage=Number(u.searchParams.get('per_page'));
  return Response.json(descending?sourceRows.slice(-1):sourceRows,{
   headers:{'X-WP-Total':String(sourceRows.length),'X-WP-TotalPages':String(Math.ceil(sourceRows.length/perPage))},
  });
 };
 return Object.assign(m,{
  run:(options={})=>prepareCustomerAuditCsv(conn,{includeShopifyOwnership:true,query,fetcher,...options}),
  bulk:()=>prepareMissingCustomerCsv(conn,{query,fetcher}),
 });
}

const columns=['shopify_customer_hash','ownership_status','source_customer_hash','source_candidates','source_tag_count'];
function ownershipRows(report){
 return report.shopifyOwnership.files.flatMap(file=>{
  const [header,...rows]=file.csv.trim().split('\r\n');
  assert.deepEqual(header.split(','),columns);
  assert.equal(file.bytes,Buffer.byteLength(file.csv));
  assert.equal(file.rows,rows.length);
  return rows.map(line=>line.replaceAll('"','').split(','));
 });
}

test('reverse customer audit reports a sole Shopify source-link owner without changing the forward audit',async()=>{
 const email='private-tagged@example.test';
 const m=fixture([source(11,email)],[profile(101,email,null,[await sourceTag(11)])]);
 const report=await m.run();
 assert.ok(report.shopifyOwnership,'expected reverse Shopify ownership report');
 assert.deepEqual(report.shopifyOwnership.counts,{sourceLink:1,registrationEmail:0,review:0,noSourceMatch:0});
 assert.deepEqual(report.counts,{source:1,destination:1,matched:1,missing:0,review:0});
 assert.deepEqual(ownershipRows(report),[[await shopifyHash(101),'source_link',await sourceHash(11),'1','1']]);
 assert.deepEqual(m.identityRevisionReads,[false,true,true]);
 const forward=await m.run({includeShopifyOwnership:false});
 const {shopifyOwnership,...withForward}=report;
 assert.deepEqual(withForward,forward);
});

test('reverse ownership separates verified registration email, legacy tags, phone collisions and unmatched customers',async()=>{
 const tagged='private-tagged@example.test',email='private-email@example.test',legacy='private-legacy@example.test';
 const legacyTag=await sourceTag(999);
 const m=fixture([
  source(11,tagged),source(22,email),source(33,legacy),
  source(44,'private-first-phone@example.test','01711223344'),
  source(55,'private-second-phone@example.test','+8801711223344'),
 ],[
  profile(101,tagged,null,[await sourceTag(11)]),profile(102,email,null),
  profile(103,legacy,null,[legacyTag]),profile(104,'private-native-phone@example.test','+8801711223344'),
  profile(105,'private-unmatched@example.test',null,['newsletter']),
  profile(106,'private-marker-only@example.test',null,[await sourceTag(1000)]),
 ]);
 const report=await m.run();
 assert.deepEqual(report.shopifyOwnership.counts,{sourceLink:1,registrationEmail:1,review:3,noSourceMatch:1});
 const rows=new Map(ownershipRows(report).map(([hash,...fields])=>[hash,fields]));
 assert.equal(rows.size,m.destination.length);
 assert.deepEqual(rows.get(await shopifyHash(101)),['source_link',await sourceHash(11),'1','1']);
 assert.deepEqual(rows.get(await shopifyHash(102)),['registration_email',await sourceHash(22),'1','0']);
 assert.deepEqual(rows.get(await shopifyHash(103)),['review','','1','1']);
 assert.deepEqual(rows.get(await shopifyHash(104)),['review','','2','0']);
 assert.deepEqual(rows.get(await shopifyHash(105)),['no_source_match','','0','0']);
 assert.deepEqual(rows.get(await shopifyHash(106)),['review','','0','1']);
 assert.doesNotMatch(JSON.stringify(report),/example\.test|Private First|Private Last|8801711223344|gid:\/\/shopify\/Customer|scwoo-/i);
});

test('reverse ownership refuses stale profile reads and changed destination IDs, revisions, or contact keys',async t=>{
 for(const [name,change] of [
  ['stale direct profile revision',(_m,nodes)=>{nodes[0].updatedAt='2026-12-06T00:59:59Z';}],
  ['customer GID changed',m=>{m.destination[0].id=gid(102);}],
  ['indexed revision changed',m=>{m.destination[0].updatedAt='2026-12-06T01:00:01Z';}],
  ['registration email changed at same revision',m=>{m.destination[0].defaultEmailAddress.emailAddress='private-replaced@example.test';}],
 ])await t.test(name,async()=>{
  const email='private-drift@example.test';
  const m=fixture([source(11,email)],[profile(101,email,null,[await sourceTag(11)])]);
  m.afterProfiles=nodes=>change(m,nodes);
  await assert.rejects(m.run());
 });
});

test('reverse ownership rejects contradictory direct profile contact when its tag and both indexed revisions agree',async()=>{
 const email='private-original@example.test';
 const m=fixture([source(11,email)],[profile(101,email,null,[await sourceTag(11)])]);
 m.afterProfiles=nodes=>{nodes[0].defaultEmailAddress.emailAddress='private-contradictory@example.test';};
 await assert.rejects(m.run(),/pagination|scan limit/i);
});

test('combined reverse audit keeps a name-only Shopify profile on review and holds otherwise missing Woo profiles',async()=>{
 const proven='private-proven@example.test';
 const m=fixture([source(11,'private-not-found@example.test'),source(22,proven)],[
  profile(101,null,null),profile(102,proven,null,[await sourceTag(22)]),
 ]);
 const report=await m.run();
 assert.deepEqual(report.counts,{source:2,destination:2,matched:1,missing:0,review:1});
 assert.deepEqual(report.shopifyOwnership.counts,{sourceLink:1,registrationEmail:0,review:1,noSourceMatch:0});
 assert.deepEqual(ownershipRows(report),[
  [await shopifyHash(101),'review','','0','0'],
  [await shopifyHash(102),'source_link',await sourceHash(22),'1','1'],
 ]);
 const wouldBeMissing=await sourceHash(11);
 assert.match(report.files.map(file=>file.csv).join(''),new RegExp(`"${wouldBeMissing}","review"`));
 await assert.rejects(m.run({includeShopifyOwnership:false}),/pagination|scan limit/i);
 await assert.rejects(m.run({page:1}),/pagination|scan limit/i);
 await assert.rejects(m.bulk(),/pagination|scan limit/i);
});

test('source-page customer audits remain forward only when reverse ownership is requested',async()=>{
 const email='private-page@example.test';
 const m=fixture([source(11,email)],[profile(101,email,null,[await sourceTag(11)])]);
 const result=await m.run({page:1});
 assert.equal(result.shopifyOwnership,undefined);
 assert.equal(result.scope.sourceDuplicateEvidence,'page_only');
 assert.equal(result.files[0].rows,1);
 assert.deepEqual(m.identityRevisionReads,[false,true]);
});

test('reverse ownership splits Shopify-only profiles into complete CSV files within the byte cap',async()=>{
 const ids=Array.from({length:30},(_,index)=>101+index),maxBytes=1800;
 const m=fixture([],ids.map(id=>profile(id,`private-${id}@example.test`,null)));
 const report=await m.run({maxBytes});
 const {counts,files}=report.shopifyOwnership;
 assert.deepEqual(counts,{sourceLink:0,registrationEmail:0,review:0,noSourceMatch:30});
 assert.ok(files.length>1);
 assert.ok(files.every(file=>file.bytes<=maxBytes));
 assert.equal(files.reduce((total,file)=>total+file.rows,0),ids.length);
 const expected=await Promise.all(ids.map(async id=>[await shopifyHash(id),'no_source_match','','0','0']));
 assert.deepEqual(ownershipRows(report),expected);
});
