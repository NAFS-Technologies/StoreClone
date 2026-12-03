import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMissingCustomerCsv} from '../shopify-hosted/extensions/app-home/src/customer-bulk.js';
import {prepareCustomerAuditCsv,readCustomerAuditPage} from '../shopify-hosted/extensions/customer-audit/src/customer-audit.js';
import {prepareBangladeshPostcodeCoverage} from '../shopify-hosted/extensions/customer-audit/src/postcode-audit.js';
import {normalizeCustomer} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {addressKey} from '../shopify-hosted/extensions/app-home/src/mapped-updates.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';

const conn={url:'https://merchant.example',key:'fixture-key',secret:'fixture-secret'};
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const tag=async id=>'scwoo-'+(await fingerprint([conn.url,'customers',id])).slice(0,48);
const destination=(id,email,phone,tags=[])=>({id:`gid://shopify/Customer/${id}`,tags,defaultEmailAddress:email?{emailAddress:email}:null,defaultPhoneNumber:phone?{phoneNumber:phone}:null});
const shopQuery=(rows,{reported,precision='EXACT'}={})=>async(q,{q:filter}={})=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
  if(q.startsWith('query WooBulkCustomerLatest'))return {customers:{nodes:rows.slice(-1)}};
  assert.match(filter,/^id:<=\d+(?: id:>\d+)?$/);
  const [upper,after=0]=filter.match(/\d+/g).map(Number);
  const next=rows.filter(row=>{
    const id=Number(row.id.split('/').at(-1));
    return id>after&&id<=upper;
  });
  if(q.startsWith('query WooBulkCustomerCount'))return {customersCount:{count:reported??next.length,precision}};
  assert.match(q,/^query WooBulkCustomerIdentities/);
  return {customers:{nodes:next.slice(0,250),pageInfo:{hasNextPage:next.length>250}}};
};
const wooResponse=(rows,total=rows.length,perPage=100)=>new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':String(Math.ceil(total/perPage))}});
const initialPage=url=>new URL(url).searchParams.get('order')==='desc';
const customerResponse=(url,rows)=>initialPage(url)?wooResponse(rows.slice(-1),rows.length,1):wooResponse(rows);
const customer=(id,email,number)=>({id,email,billing:{country:'BD',phone:number}});
const districtCsvColumns=[
 'billing_district_metadata_match','shipping_district_metadata_match',
 'billing_district_address_match','shipping_district_address_match','district_metadata_backfill'
];

test('customer CSV holds shared identity groups and preserves matching Shopify profiles',async()=>{
  const rows=[
    customer(1,'existing@example.test'),customer(2,'duplicate-a@example.test','01711111111'),
    customer(3,'duplicate-b@example.test','+8801711111111'),customer(4,'other@example.test','01722222222'),
    {...customer(5,'addresses@example.test'),billing:{country:'BD',address_1:'First street'},shipping:{country:'BD',address_1:'Second street'}},
    {...customer(6,'invalid@example.test'),first_name:'=1+1',last_name:'Test'},
    {...customer(7,'ready@example.test','01733333333'),first_name:'মিনা',last_name:'দাস',billing:{first_name:'মিনা',last_name:'দাস',country:'BD',phone:'01733333333',city:'Dhaka',address_1:'Street 3'}},
    {...customer(8,'another@example.test'),first_name:'Another',last_name:'Customer'},customer(9,'changed@example.test'),
    {...customer(10,'first-only@example.test'),first_name:'First'},
    {...customer(11,'nameless@example.test'),billing:{country:'BD',city:'Dhaka',address_1:'Street 11'}},
    {...customer(12,'link@example.test'),first_name:'https://example.test',last_name:'Link'},
    {...customer(13,'district@example.test'),first_name:'District',last_name:'Example',billing:{country:'BD',address_1:'District street',state:'BD-13'}},
    customer(14,'invalid contact'),
    {...customer(15,'multi-district@example.test'),first_name:'District',last_name:'Example',
      billing:{country:'BD',address_1:'District street',state:'BD-13'},shipping:{country:'BD',address_1:'Second street'}},
    {...customer(16,'incomplete-district@example.test'),first_name:'District',last_name:'Example',billing:{country:'BD',state:'BD-13'}},
    {...customer(17,'recipient@example.test'),first_name:'Profile',last_name:'Example',billing:{first_name:'Recipient',last_name:'Example',country:'BD',address_1:'Street 17'}},
  ];
  const seen=[];
  const result=await prepareMissingCustomerCsv(conn,{
    query:shopQuery([destination(1,'existing@example.test','+8801722222222'),destination(2,'old@example.test',null,[await tag(9)])]),
    fetcher:async(url,options)=>{assert.match(url,/\/wp-json\/wc\/v3\/customers\?/);assert.equal(options.credentials,'omit');return customerResponse(url,rows)},
    progress:(read,total)=>seen.push([read,total]),maxBytes:520,
  });
  assert.deepEqual(seen,[[17,17]]);
  assert.deepEqual(result.counts,{source:17,destination:2,existing:2,conflicts:3,multipleAddresses:2,invalid:6,eligible:4});
  assert.deepEqual(result.eligibility,{
    nativeEligible:8,normalizationHold:2,districtHold:2,districtMetadataEligible:2,
    csvOnly:{multipleAddresses:1,addressRecipient:1,urlNames:1,formulaText:1}
  });
  assert.ok(result.files.length>1);
  assert.equal(result.files.reduce((total,file)=>total+file.rows,0),4);
  assert.ok(result.files.every(file=>file.bytes===Buffer.byteLength(file.csv)&&file.bytes<=520));
  const text=result.files.map(file=>file.csv).join('');
  assert.match(text,/First Name,Last Name,Email,Phone,Accepts Email Marketing,Accepts SMS Marketing/);
  assert.match(text,/"মিনা","দাস","ready@example.test","\+8801733333333","no","no"/);
  assert.match(text,new RegExp(await tag(7)));
  assert.match(text,/"First","","first-only@example.test"/);
  assert.match(text,/"","","nameless@example.test".*,"Street 11",/);
  assert.doesNotMatch(text,/"(?:existing@|duplicate-|other@|addresses@|invalid@|changed@|link@|district@|multi-district@|incomplete-district@|recipient@)|fixture-secret/);
});

test('customer CSV rejects incomplete inventory and a repeated source ID',async()=>{
  await assert.rejects(prepareMissingCustomerCsv(conn,{query:shopQuery([],{reported:1}),fetcher:()=>assert.fail('must validate Shopify first')}));
  await assert.rejects(prepareMissingCustomerCsv(conn,{query:shopQuery([],{precision:'AT_LEAST'}),fetcher:()=>assert.fail('must validate exact count first')}));
  await assert.rejects(prepareMissingCustomerCsv(conn,{query:shopQuery([]),fetcher:async url=>{
    if(initialPage(url))return wooResponse([{id:101}],101,1);
    const page=new URL(url).searchParams.get('page');
    return page==='1'?wooResponse(Array.from({length:100},(_,i)=>customer(i+1,`c${i}@example.test`)),101):wooResponse([customer(100,'repeated@example.test')],101);
  }}));
});

test('district metadata prechecks exclude invalid mappings and existing identities',async()=>{
 const address={country:'BD',address_1:'Street',postcode:'1207',state:'BD-13'};
 const rows=[
  {...customer(1,'recoverable@example.test'),billing:address},
  {...customer(2,'invalid-district@example.test'),billing:{...address,state:'BD-99'}},
  {...customer(3,'ambiguous-district@example.test'),billing:address,shipping:{...address,state:'BD-47'}},
  {...customer(4,'existing@example.test'),billing:address},
 ];
 const result=await prepareMissingCustomerCsv(conn,{
  query:shopQuery([destination(1,rows[3].email)]),fetcher:async url=>customerResponse(url,rows),
 });
 assert.equal(result.counts.existing,1);
 assert.equal(result.eligibility.districtHold,3);
 assert.equal(result.eligibility.districtMetadataEligible,1);
 assert.deepEqual(result.files,[]);
});

test('missing-customer CSV holds omitted contact data after checking all identities',async()=>{
 const names={first_name:'Test',last_name:'Customer'};
 const rows=[
  customer(1,'existing@example.test','invalid phone'),
  customer(2,'held-phone@example.test','invalid phone'),
  {...customer(3,'held-address@example.test'),shipping:{address_1:'Street without a country'}},
  customer(4,'conflict@example.test','invalid phone'),
  customer(5,'conflict@example.test'),
  customer(6,'ready@example.test','01733333333'),
 ].map(row=>({...row,...names}));
 const result=await prepareMissingCustomerCsv(conn,{
  query:shopQuery([destination(1,'existing@example.test')]),fetcher:async url=>customerResponse(url,rows),
 });
 assert.deepEqual(result.counts,{source:6,destination:1,existing:1,conflicts:2,multipleAddresses:0,invalid:2,eligible:1});
 assert.equal(result.eligibility.nativeEligible,1);
 assert.equal(result.eligibility.normalizationHold,2);
 assert.equal(result.files[0].rows,1);
 assert.match(result.files[0].csv,/"ready@example.test","\+8801733333333"/);
 assert.doesNotMatch(result.files[0].csv,/existing@|held-|conflict@|Street without a country/);
});

test('customer CSV refreshes the destination before exporting',async()=>{
  let query=shopQuery([]);
  const result=await prepareMissingCustomerCsv(conn,{
    query:(q,v)=>query(q,v),
    fetcher:async url=>{
      query=shopQuery([destination(1,'newly-matched@example.test')]);
      return customerResponse(url,[customer(1,'newly-matched@example.test')]);
    },
  });
  assert.equal(result.counts.existing,1);
  assert.equal(result.counts.eligible,0);
  assert.deepEqual(result.files,[]);
});

test('destination refresh verifies only its starting Shopify customer IDs across pages',async()=>{
  const rows=Array.from({length:251},(_,i)=>destination(i+1,`c${i+1}@example.test`));
  let finalScan=false;
  const query=shopQuery(rows);
  const source={...customer(1,'missing@example.test'),first_name:'Fixture',last_name:'Customer'};
  const result=await prepareMissingCustomerCsv(conn,{
    fetcher:async url=>{finalScan=true;return customerResponse(url,[source])},
    query:async(q,v)=>{
      const response=await query(q,v);
      if(finalScan&&q.startsWith('query WooBulkCustomerIdentities')&&v.q==='id:<=251'){
        rows.push(destination(252,'new-signup@example.test'));
        assert.equal(response.customers.nodes.length,250);
        assert.equal(response.customers.pageInfo.hasNextPage,true);
      }
      return response;
    },
  });
  assert.equal(rows.length,252);
  assert.equal(result.counts.destination,251);
  assert.equal(result.counts.eligible,1);
});

test('customer CSV holds when Shopify omits a starting ID or returns an out-of-range ID',async()=>{
  for(const replacement of [[],[destination(252,'out-of-range@example.test')]]){
    const query=shopQuery(Array.from({length:251},(_,i)=>destination(i+1,`c${i+1}@example.test`)));
    await assert.rejects(prepareMissingCustomerCsv(conn,{
      fetcher:async()=>assert.fail('must validate Shopify first'),
      query:(q,v)=>v?.q==='id:<=251 id:>250'
        ?{customers:{nodes:replacement,pageInfo:{hasNextPage:false}}}
        :query(q,v),
    }),/pagination exceeds scan limit/i);
  }
});

test('customer CSV reports conflicting source tags even when email or a second tag matches',async()=>{
  const other=await tag(91);
  const rows=[customer(1,'wrong-source@example.test'),customer(2,'two-sources@example.test'),customer(3,'current@example.test')];
  const query=shopQuery([
    destination(1,rows[0].email,null,[other]),
    destination(2,rows[1].email,null,[await tag(2),other]),
    destination(3,rows[2].email,null,[(await tag(3)).toUpperCase()]),
  ]);
  const result=await prepareMissingCustomerCsv(conn,{query,fetcher:async url=>customerResponse(url,rows)});
  assert.equal(result.counts.existing,1);
  assert.equal(result.counts.conflicts,2);
  assert.deepEqual(result.files,[]);
});

test('customer CSV covers its starting IDs when new accounts register during pagination',async()=>{
 const rows=Array.from({length:101},(_,i)=>({...customer(i+1,`c${i+1}@example.test`),first_name:'Fixture',last_name:'Customer'}));
 const newcomer={...customer(102,'new-arrival@example.test'),first_name:'New',last_name:'Customer'};
 const run=(sourceRows)=>prepareMissingCustomerCsv(conn,{query:shopQuery([]),fetcher:async url=>{
  if(initialPage(url))return wooResponse([{id:101}],101,1);
  const page=Number(new URL(url).searchParams.get('page'));
  return wooResponse(sourceRows.slice((page-1)*100,page*100),sourceRows.length);
 }});
 const result=await run([...rows,newcomer]);
 assert.equal(result.counts.source,101);
 assert.equal(result.counts.eligible,101);
 assert.doesNotMatch(result.files[0].csv,/new-arrival@example\.test/);
 await assert.rejects(run([...rows.slice(1),newcomer]));
});

test('both bulk customer CSVs overlap four WooCommerce reads and export in source order', {timeout:3000},async()=>{
 const rows=Array.from({length:401},(_,i)=>({...customer(i+1,`cohort-${i+1}@example.test`),first_name:'Fixture',last_name:'Customer'}));
 const growing=[...rows,customer(402,'new-arrival@example.test')];
 const hashes=await Promise.all(rows.map(row=>fingerprint([conn.url,'customers',row.id])));
 for(const prepare of [prepareMissingCustomerCsv,prepareCustomerAuditCsv]){
  const pending=new Map(),completed=[],indexStarts=[],sourceProgress=[];
  let active=0,peak=0;
  const query=shopQuery([]);
  const result=await prepare(conn,{
   query:(document,variables)=>{
    if(document.startsWith('query WooBulkCustomerLatest'))indexStarts.push(completed.length);
    return query(document,variables);
   },
   fetcher:async url=>{
    if(initialPage(url))return wooResponse([{id:401}],401,1);
    const page=Number(new URL(url).searchParams.get('page'));
    peak=Math.max(peak,++active);
    return new Promise(resolve=>{
     const finish=()=>{
      active--;
      completed.push(page);
      resolve(wooResponse(growing.slice((page-1)*100,page*100),growing.length));
     };
     if(page===5){finish();return}
     pending.set(page,finish);
     if(pending.size===4)for(const index of [4,2,3,1])pending.get(index)();
    });
   },
   sourceProgress:(n,total)=>sourceProgress.push([n,total])
  });
  assert.equal(peak,4);
  assert.deepEqual(completed,[4,2,3,1,5]);
  assert.deepEqual(indexStarts,[0,5]);
  assert.equal(result.counts.source,401);
  const exported=result.files.flatMap(({csv})=>csv.trimEnd().split('\r\n').slice(1));
  if(prepare===prepareCustomerAuditCsv){
   assert.deepEqual(sourceProgress,[[100,401],[200,401],[300,401],[400,401],[401,401]]);
   assert.deepEqual(exported.map(line=>line.split(',')[0].slice(1,-1)),hashes);
  }else assert.deepEqual(exported.map(line=>line.split(',')[2].slice(1,-1)),rows.map(row=>row.email));
 }
});

test('a failed WooCommerce page drains pending reads and prevents destination refresh',async()=>{
 const started=[],completed=[];
 const query=shopQuery([]);
 let indexStarts=0;
 await assert.rejects(prepareMissingCustomerCsv(conn,{
  query:(document,variables)=>{
   if(document.startsWith('query WooBulkCustomerLatest'))indexStarts++;
   return query(document,variables);
  },
  fetcher:async url=>{
   if(initialPage(url))return wooResponse([{id:500}],500,1);
   const page=Number(new URL(url).searchParams.get('page'));
   started.push(page);
   if(page===2)throw Error('Fixture source error');
   await new Promise(resolve=>setImmediate(resolve));
   completed.push(page);
   return wooResponse(Array.from({length:100},(_,i)=>customer((page-1)*100+i+1,`cohort-${page}-${i}@example.test`)),500);
  }
 }));
 assert.deepEqual(started,[1,2,3,4,2,2,2]);
 assert.deepEqual(completed,[1,3,4]);
 assert.equal(indexStarts,1);
});

test('cohort field audit reports private customer differences, missing matches and source ownership separately',async()=>{
 const updatedAt='2020-01-01T12:00:00Z';
 const billing={address_1:'Private Billing',city:'Dhaka',country:'BD'},shipping={address_1:'Private Shipping',city:'Dhaka',country:'BD'};
 const addresses=[billing,shipping].map(a=>({address1:a.address_1,city:a.city,countryCodeV2:a.country}));
 const rows=Array.from({length:11},(_,i)=>({...customer(i+1,`buyer-${i+1}@example.test`),first_name:'Private First',last_name:'Private Last'}));
 for(const id of [1,2,3,8])Object.assign(rows[id-1],{billing,shipping});
 for(const id of [5,6])rows[id-1].billing={country:'BD',phone:'01744444444'};
 const indexed=await Promise.all([1,2,3,7,8,9,10,11].map(async id=>({...destination(id,rows[id-1].email,null,id===3?[]:[await tag(id)]),updatedAt})));
 indexed.push({...destination(12,'other@example.test',null,[await tag(9)]),updatedAt});
 const query=shopQuery(indexed),reads=[];
 const result=await prepareCustomerAuditCsv(conn,{
  query:(q,v)=>{
   assert.match(q,/^query /);
   if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'read_customers'}]}};
   if(!q.startsWith('query WooCustomerAuditProfiles'))return query(q,v);
   reads.push(v.ids);
   return {nodes:v.ids.map(id=>{
    const c=indexed.find(row=>row.id===id),n=Number(id.split('/').at(-1));
    if(n===10)return null;
    return {...c,updatedAt:n===7?'2020-01-02T12:00:00Z':updatedAt,firstName:n===2?'Changed':'Private First',lastName:'Private Last',
     addressesV2:{nodes:addresses,pageInfo:{hasNextPage:n===8||n===11}}};
   })};
  },
  fetcher:async url=>customerResponse(url,rows),maxBytes:1400
 });
 assert.deepEqual(reads,[[1,2,3,7,8,10,11].map(id=>`gid://shopify/Customer/${id}`)]);
 assert.deepEqual(result.counts,{source:11,destination:9,matched:1,missing:1,review:9});
 assert.ok(result.files.length>1&&result.files.every(file=>/^storeclone-customer-audit-\d+\.csv$/.test(file.name)&&file.bytes===Buffer.byteLength(file.csv)&&file.bytes<=1400));
 for(const {csv} of result.files){
  assert.deepEqual(csv.split('\r\n')[0].split(',').slice(10,15),districtCsvColumns);
 }
 const statusRows=result.files.flatMap(file=>file.csv.trim().split('\r\n').slice(1)).map(line=>line.replaceAll('"','').split(','));
 const status=Object.fromEntries(await Promise.all(statusRows.map(async row=>{
  for(const {id} of rows)if(row[0]===await fingerprint([conn.url,'customers',id]))return [id,row.slice(1)];
  assert.fail('unexpected customer hash');
 })));
 assert.deepEqual(status[1].slice(0,14),['matched','matched','matched','matched','matched','','matched','matched','matched',...Array(5).fill('')]);
 assert.deepEqual(status[2].slice(0,4),['review','matched','review','matched']);
 assert.deepEqual(status[3].slice(0,4),['review','missing','matched','matched']);
 assert.deepEqual(status[8].slice(6,14),['review','review','review',...Array(5).fill('')]);
 assert.equal(status[11][6],'review');
 for(const id of [5,6,7,9,10])assert.deepEqual(status[id].slice(0,3),['review','','']);
 assert.doesNotMatch(result.files.map(file=>file.csv).join(''),/example\.test|Private |gid:\/\/|fixture-secret/);
});

test('cohort address audit observes the saved default only for unique owned WooCommerce role bindings',async()=>{
 const billing={first_name:'Private Recipient',last_name:'Fixture',company:'Private Company',address_1:'Private Billing',city:'Toronto',country:'CA',state:'ON',postcode:'M5V 1M6',phone:'+14165550189'};
 const shipping={...billing,address_1:'Private Shipping',address_2:'Private Suite'};
 const scenarios=[
  {defaultAt:0,expected:['matched','different'],components:true},
  {defaultAt:1,expected:['different','matched'],components:true},
  {defaultAt:null,expected:['missing','missing'],components:true},
  {expected:['review','review'],components:true},
  {defaultAt:0,duplicate:true,expected:['review','different'],shippingOnly:true},
  {defaultAt:0,truncated:true,expected:['review','review']},
  {defaultAt:0,unlinked:true,expected:['','']}
 ];
 const rows=scenarios.map((_,i)=>{
  const phone=`+141655501${80+i}`;
  return {...customer(601+i,`address-${i}@example.test`),billing:{...billing,phone},shipping:{...shipping,phone}};
 });
 const profiles=await Promise.all(rows.map(async (row,i)=>{
  const scenario=scenarios[i],marker=await tag(row.id);
  const nodes=normalizeCustomer(row,marker).addresses.map(({countryCode,...address},j)=>({
   ...address,countryCodeV2:countryCode,id:`gid://shopify/MailingAddress/${6010+i*10+j}?model_name=CustomerAddress`
  }));
  const defaultAddress=scenario.defaultAt===null?null:scenario.defaultAt===undefined?undefined:{id:nodes[scenario.defaultAt].id};
  if(scenario.duplicate)nodes.push({...nodes[0],id:'gid://shopify/MailingAddress/7000'});
  return {...destination(row.id,row.email,null,scenario.unlinked?[]:[marker]),updatedAt:'2020-01-01T12:00:00Z',
   defaultAddress,wooDistricts:null,addressesV2:{nodes,pageInfo:{hasNextPage:!!scenario.truncated}}};
 }));
 const readShop=shopQuery(profiles);
 const report=await prepareCustomerAuditCsv(conn,{
  query:(document,variables)=>{
   assert.match(document,/^query /);
   if(!document.startsWith('query WooCustomerAuditProfiles'))return readShop(document,variables);
   assert.match(document,/defaultAddress\{id\} addressesV2\(first:5\)/);
   return {nodes:variables.ids.map(id=>profiles.find(profile=>profile.id===id))};
  },
  fetcher:async url=>customerResponse(url,rows)
 });
 const {csv}=report.files[0], [header,...lines]=csv.trimEnd().split('\r\n');
 const columns=header.split(',');
 for(const [i,line] of lines.entries()){
  const values=line.replaceAll('"','').split(','),scenario=scenarios[i];
  assert.equal(values.length,columns.length);
  const actual=Object.fromEntries(columns.map((key,j)=>[key,values[j]]));
  assert.deepEqual([actual.billing_default_address,actual.shipping_default_address],scenario.expected);
  for(const key of ['first_name','last_name','company','line_1','city','province','country','postcode','phone']){
   assert.equal(actual[`billing_address_${key}_match`],scenario.components?'matched':'');
   assert.equal(actual[`shipping_address_${key}_match`],scenario.components||scenario.shippingOnly?'matched':'');
  }
  assert.equal(actual.billing_address_line_2_match,'');
  assert.equal(actual.shipping_address_line_2_match,scenario.components||scenario.shippingOnly?'matched':'');
 }
 assert.doesNotMatch(csv,/example\.test|Private |gid:\/\/|Toronto|M5V 1M6|\+141655501/);
});

test('customer audits hold populated source fields omitted by normalization',async()=>{
 const rows=[
  customer(1,'invalid-phone@example.test','invalid phone'),
  {...customer(2,'incomplete-address@example.test'),shipping:{address_1:'Private street'}},
  customer(3,'invalid email','01731415926'),
  {...customer(4,'shipping-phone@example.test'),shipping:{address_1:'Private street',country:'BD',phone:'invalid shipping phone'}},
  customer(5,'missing-profile@example.test','another invalid phone'),
  customer(6,'valid@example.test'),
 ];
 const updatedAt='2020-01-01T12:00:00Z';
 const profiles=await Promise.all(rows.filter(row=>row.id!==5).map(async row=>({
  ...destination(row.id,row.id===3?'valid-replacement@example.test':row.email,row.id===3?'+8801731415926':null,[await tag(row.id)]),
  updatedAt,addressesV2:{nodes:row.id===4?[{address1:'Private street',countryCodeV2:'BD'}]:[],pageInfo:{hasNextPage:false}}
 })));
 const index=shopQuery(profiles);
 const query=(document,variables)=>{
  assert.match(document,/^query /);
  if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:profiles.filter(row=>variables.q.includes(row.tags[0])),pageInfo:{hasNextPage:false}}};
  if(document.startsWith('query MergeCustomer'))return {customer:profiles.find(row=>row.id===variables.id)};
  if(document.startsWith('query WooCustomerAuditProfiles'))return {nodes:variables.ids.map(id=>profiles.find(row=>row.id===id))};
  return index(document,variables);
 };
 const options={query,fetcher:async url=>customerResponse(url,rows)};
 const cohort=await prepareCustomerAuditCsv(conn,options);
 const targeted=await readCustomerAuditPage(conn,options);
 assert.deepEqual(cohort.counts,{source:6,destination:5,matched:1,missing:0,review:5});
 assert.deepEqual(targeted.records.map(row=>row.match),['review','review','review','review','review','matched']);
 const csv=cohort.files[0].csv;
 const [header,...lines]=csv.trim().split('\r\n');
 const keys=header.split(',');
 const csvRows=lines.map(line=>{
  const values=line.replaceAll('"','').split(',');
  return Object.fromEntries(keys.map((key,i)=>[key,values[i]]));
 });
 for(const audit of [csvRows,targeted.records]){
  for(const [i,field] of [[0,'phone_match'],[1,'shipping_address_match'],[2,'email_match'],[3,'shipping_address_match'],[4,'phone_match']]){
   assert.equal(audit[i][field],'review');
  }
  for(const i of [1,3])assert.equal(audit[i].addresses_match,'review');
 }
 assert.doesNotMatch(csv,/example\.test|Private street|invalid phone|invalid email/);
});

test('cohort field audit batches 25 exact profile IDs and rejects a malformed batch',async()=>{
 const updatedAt='2020-01-01T12:00:00Z';
 const rows=Array.from({length:26},(_,i)=>customer(i+1,`history-${i+1}@example.test`));
 const indexed=await Promise.all(rows.map(async ({id,email})=>({...destination(id,email,null,[await tag(id)]),updatedAt,addressesV2:{nodes:[],pageInfo:{hasNextPage:false}}})));
 const query=shopQuery(indexed),sizes=[],progress=[];
 const run=invalid=>prepareCustomerAuditCsv(conn,{
  query:(q,v)=>{
   if(!q.startsWith('query WooCustomerAuditProfiles'))return query(q,v);
   sizes.push(v.ids.length);
   const nodes=v.ids.map(id=>indexed.find(row=>row.id===id));
   return {nodes:invalid?[...nodes].reverse():nodes};
  },
  fetcher:async url=>customerResponse(url,rows),progress:(n,total)=>progress.push([n,total])
 });
 const result=await run(false);
 assert.deepEqual(sizes,[25,1]);
 assert.deepEqual(progress,[[25,26],[26,26]]);
 assert.equal(result.counts.matched,26);
 assert.equal(result.files[0].rows,26);
 await assert.rejects(run(true),/pagination exceeds scan limit/i);
});

test('targeted audit validates the full source page and checks only the five sampled records',async()=>{
 const rows=Array.from({length:6},(_,i)=>({...customer(i+101,`page-${i+101}@example.test`),first_name:'Private sample'}));
 const expectedTag=await tag(101),id='gid://shopify/Customer/554';
 const profile={...destination(554,rows[0].email,null,[expectedTag]),firstName:'Private sample'};
 const progress=[],matches=[];
 const query=async(q,variables)=>{
  assert.match(q,/^query /);
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'read_customers'}]}};
  if(q.startsWith('query HistoryCustomer')){
   matches.push(variables.q);
   return {customers:{nodes:variables.q.includes(expectedTag)?[profile]:[],pageInfo:{hasNextPage:false}}};
  }
  assert.match(q,/^query MergeCustomer/);
  assert.equal(variables.id,id);
  return {customer:profile};
 };
 const fetcher=async url=>{
  const {pathname,searchParams}=new URL(url);
  assert.match(pathname,/\/wp-json\/wc\/v3\/customers$/);
  assert.equal(searchParams.get('page'),'2');
  assert.equal(searchParams.get('per_page'),'100');
  return wooResponse(rows,106);
 };
 const result=await readCustomerAuditPage(conn,{page:2,demo:true,query,fetcher,progress:(n,total)=>progress.push([n,total])});
 assert.deepEqual([result.page,result.pages,result.total],[2,2,106]);
 assert.deepEqual(result.records.map(row=>row.match),['matched','missing','missing','missing','missing']);
 assert.equal(result.records[0].source_customer_hash,await fingerprint([conn.url,'customers',101]));
 assert.deepEqual(progress,[[1,5],[2,5],[3,5],[4,5],[5,5]]);
 assert.equal(matches.length,5);
 assert.doesNotMatch(JSON.stringify(result),/example\.test|Private sample|gid:\/\/|fixture-secret/);
 await assert.rejects(readCustomerAuditPage(conn,{page:0,query:()=>assert.fail('Invalid page read Shopify'),fetcher}));
 await assert.rejects(readCustomerAuditPage(conn,{page:2,demo:true,query,fetcher:async()=>wooResponse(rows.slice(0,5),106)}));
 let stop=false;
 await assert.rejects(readCustomerAuditPage(conn,{page:2,query,fetcher,stop:()=>stop,progress:()=>{stop=true}}));
 let permissionReads=0;
 await assert.rejects(readCustomerAuditPage(conn,{page:2,fetcher,query:async(document,variables)=>{
  const response=await query(document,variables);
  if(document.startsWith('query HistoryPermissions')&&++permissionReads===2){
   return {...response,shop:{...shop,myshopifyDomain:'other.myshopify.com'}};
  }
  return response;
 }}),/Destination changed/);
});

test('detailed page audit verifies unique projected address components and the native default without granting backfill eligibility',async()=>{
 const billing={first_name:'Private Recipient',last_name:'Fixture',address_1:'Private Billing',city:'Dhaka',state:'BD-13',country:'BD',postcode:'1207'};
 const rows=Array.from({length:8},(_,index)=>customer(101+index,`detailed-${index}@example.test`));
 for(const [i,row] of rows.slice(0,3).entries())row.billing={...billing,phone:`0175555500${i}`};
 rows[4].email=rows[3].email;
 rows[6].billing=rows[7].billing=billing;
 const profiles=await Promise.all([...rows.slice(0,4),...rows.slice(6)].map(async (row,i)=>{
  const marker=await tag(row.id),{input,addresses}=normalizeCustomer(row,marker);
  const nodes=addresses.map(({provinceCode,countryCode,...address})=>({
   ...address,countryCodeV2:countryCode,id:`gid://shopify/MailingAddress/${1000+i}`
  }));
  if(i===1)nodes.push({...nodes[0],address1:'Private Other',id:'gid://shopify/MailingAddress/2001'});
  if(i===2)nodes.push({...nodes[0],id:'gid://shopify/MailingAddress/2002'});
  const tags=row.id===107?[]:row.id===108?[marker,marker]:[marker];
  return {...destination(row.id,row.email,input.phone,tags),updatedAt:'2020-01-01T12:00:00Z',wooDistricts:null,
   defaultAddress:{id:nodes[i===1?1:0]?.id},addressesV2:{nodes,pageInfo:{hasNextPage:false}}};
 }));
 const queries=shopQuery(profiles),reads=[],nativeBatches=[],progress=[];
 const report=await prepareCustomerAuditCsv(conn,{
  page:2,includeBackfillData:true,
  query:(document,variables)=>{
   assert.match(document,/^query /);
   if(!document.startsWith('query WooCustomerAuditProfiles'))return queries(document,variables);
   nativeBatches.push(variables.ids);
   return {nodes:variables.ids.map(id=>profiles.find(profile=>profile.id===id))};
  },
  fetcher:async(url,options)=>{
   const {searchParams}=new URL(url);
   assert.deepEqual(Object.fromEntries(searchParams),{page:'2',per_page:'100',orderby:'id',order:'asc'});
   assert.equal(options.method,'GET');
   assert.equal(options.cache,'no-store');
   reads.push(url);
   return wooResponse(rows,108);
  },
  sourceProgress:(done,total)=>progress.push([done,total]),
 });
 assert.equal(reads.length,2);
 assert.deepEqual(nativeBatches,[[...profiles.slice(0,3),profiles[4]].map(row=>row.id)]);
 assert.deepEqual(progress,[[8,8]]);
 assert.deepEqual(report.scope,{page:2,pages:2,sourcePopulation:108,sourceDuplicateEvidence:'page_only'});
 assert.deepEqual(report.counts,{source:8,destination:6,matched:0,missing:1,review:7});
 assert.deepEqual(report.districtBackfill,{eligible:0,address_missing:0,address_review:1,metadata_present:0,metadata_unverified:0,binding_verified:2});
 assert.equal(report.files[0].name,'storeclone-customer-audit-page-2-1.csv');
 const [header,...lines]=report.files[0].csv.trimEnd().split('\r\n');
 const columns=header.split(',');
 assert.equal(columns.length,37);
 const fields=lines.map(line=>Object.fromEntries(line.replaceAll('"','').split(',').map((value,index)=>[columns[index],value])));
 for(const [i,record] of fields.entries())assert.equal(record.source_customer_hash,await fingerprint([conn.url,'customers',rows[i].id]));
 for(const record of fields.slice(0,2)){
  assert.equal(record.source_link_match,'matched');
  assert.equal(record.billing_district_address_match,'matched');
  assert.equal(record.billing_district_metadata_match,'missing');
  assert.equal(record.district_metadata_backfill,'binding_verified');
  assert.equal(record.billing_address_match,'review');
  assert.equal(record.billing_address_province_match,'review');
  for(const key of ['first_name','last_name','line_1','city','country','postcode','phone'])assert.equal(record[`billing_address_${key}_match`],'matched');
 }
 assert.deepEqual(fields.map(row=>row.billing_default_address),['matched','different','review','','','','','']);
 assert.equal(fields[2].billing_address_postcode_match,'');
 assert.equal(fields[2].billing_district_address_match,'review');
 assert.deepEqual(fields.slice(3).map(row=>[row.match,row.source_link_match]),[['review',''],['review',''],['missing',''],['review','missing'],['review','']]);
 assert.deepEqual(fields.slice(6).map(row=>[row.billing_district_address_match,row.district_metadata_backfill]),[['',''],['','']]);
 assert.doesNotMatch(JSON.stringify(report),/example\.test|Private |gid:\/\/|"1207"|BD-13|017555/);
});

test('detailed page audit rejects source body and population drift and stale destination profile evidence',async()=>{
 const rows=Array.from({length:100},(_,i)=>customer(i+1,`drift-${i}@example.test`));
 const profile={...destination(1,rows[0].email,null,[await tag(1)]),updatedAt:'2020-01-01T12:00:00Z',
  addressesV2:{nodes:[],pageInfo:{hasNextPage:false}},defaultAddress:null,wooDistricts:null};
 const queries=shopQuery([profile]);
 for(const drift of ['body','population','profile revision','profile tag','shop']){
  let sourceReads=0,permissionReads=0;
  await assert.rejects(prepareCustomerAuditCsv(conn,{
   page:1,
   query:(document,variables)=>{
    assert.match(document,/^query /);
    if(document.startsWith('query WooCustomerAuditProfiles')){
     assert.deepEqual(variables.ids,[profile.id]);
     return {nodes:[{...profile,...(drift==='profile revision'?{updatedAt:'2020-01-02T12:00:00Z'}:{}),...(drift==='profile tag'?{tags:[]}:{})}]};
    }
    if(document.startsWith('query HistoryPermissions')&&++permissionReads===2&&drift==='shop'){
     return {shop:{myshopifyDomain:'other.myshopify.com'},currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
    }
    return queries(document,variables);
   },
   fetcher:async()=>{
    const second=++sourceReads===2;
    return wooResponse(second&&drift==='body'?[{...rows[0],first_name:'Changed on reread'},...rows.slice(1)]:rows,
     second&&drift==='population'?106:105);
   },
  }),/changed|pagination exceeds scan limit/i,drift);
  assert.equal(sourceReads,drift.startsWith('profile ')?1:2,drift);
 }
 await assert.rejects(prepareCustomerAuditCsv(conn,{page:0,query:()=>assert.fail('invalid page read Shopify')}),/select a source page/i);
});

test('targeted audit verifies Bangladesh district metadata separately from native address fields',async()=>{
 const billing={address_1:'Private District Billing',city:'Dhaka',postcode:'1207',country:'BD',state:'BD-13'};
 const shipping={...billing,address_1:'Private District Shipping',state:'BD-04'};
 const row={...customer(601,'district-fixture@example.test'),first_name:'Private Fixture',last_name:'Customer',billing,shipping};
 const marker=await tag(row.id);
 const native=normalizeCustomer(row,marker).addresses.map(({countryCode,provinceCode,...fields},index)=>({
  ...fields,id:'gid://shopify/MailingAddress/'+(801+index),countryCodeV2:countryCode
 }));
 const districtValue={version:1,addresses:[
  ['billing','BD-13',await fingerprint(addressKey(native[0]))],
  ['shipping','BD-04',await fingerprint(addressKey(native[1]))]
 ]};
 const exact={...destination(901,row.email,null,[marker]),firstName:row.first_name,lastName:row.last_name,
  addressesV2:{nodes:native,pageInfo:{hasNextPage:false}},wooDistricts:{jsonValue:districtValue}
 };
 const cases=[
  ['tag and both roles match',()=>{},['matched','matched']],
  ['no private metadata',(_,profile)=>{profile.wooDistricts=null},['missing','missing']],
  ['existing metadata cannot verify an omitted source billing phone',subject=>{subject.billing.phone='invalid billing phone'},['review','matched']],
  ['shipping role absent',(_,profile)=>{profile.wooDistricts.jsonValue.addresses.pop()},['matched','missing']],
  ['changed native billing address',(_,profile)=>{profile.addressesV2.nodes[0].address1='Changed address'},['review','matched']],
  ['duplicate native shipping address',(_,profile)=>{
   profile.addressesV2.nodes.push({...profile.addressesV2.nodes[1],id:'gid://shopify/MailingAddress/803'});
  },['matched','review']],
  ['bad metadata digest',(_,profile)=>{profile.wooDistricts.jsonValue.addresses[0][2]='c'.repeat(64)},['review','matched']],
  ['duplicate metadata role',(_,profile)=>{profile.wooDistricts.jsonValue.addresses.push(profile.wooDistricts.jsonValue.addresses[1])},['matched','review']],
  ['email matches without a source tag',(_,profile)=>{profile.tags=[]},['review','review']],
  ['existing source tag conflicts',(_,profile)=>{profile.tags=['scwoo-'+'f'.repeat(48)]},['review','review'],false,'conflict'],
  ['missing destination',()=>{},['',''],false,'missing'],
  ['source roles conflict on the same native address',subject=>{subject.shipping={...subject.billing,state:'BD-04'}},['review','review']],
  ['native districts already exact',(_,profile)=>{
   profile.wooDistricts=null;
   profile.addressesV2.nodes[0].provinceCode='BD-13';
   profile.addressesV2.nodes[1].provinceCode='BD-04';
  },['',''],true]
 ];
 for(const [label,arrange,metadata,nativeMatches=false,identity='candidate'] of cases){
  const subject=structuredClone(row),profile=structuredClone(exact);
  arrange(subject,profile);
  let profileReads=0;
  const query=(document,variables)=>{
   if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'read_customers'}]}};
   if(document.startsWith('query HistoryCustomer'))return {customers:{nodes:identity==='missing'?[]:[profile],pageInfo:{hasNextPage:false}}};
   assert.match(document,/^query MergeCustomer/);
   assert.match(document,/wooDistricts:metafield\(namespace:"\$app",key:"woo_address_districts"\)\{jsonValue\}/);
   assert.equal(variables.id,profile.id);
   profileReads++;
   return {customer:profile};
  };
  const {records:[record]}=await readCustomerAuditPage(conn,{query,fetcher:async url=>customerResponse(url,[subject])});
  assert.equal(profileReads,identity==='candidate'?1:0,label);
  assert.equal(record.match,identity==='missing'?'missing':nativeMatches?'matched':'review',label);
  const nativeStatus=identity!=='candidate'?'':nativeMatches?'matched':'review';
  for(const role of ['billing','shipping'])assert.equal(record[`${role}_address_match`],nativeStatus,label);
  assert.deepEqual([record.billing_district_metadata_match,record.shipping_district_metadata_match],metadata,label);
  assert.doesNotMatch(JSON.stringify(record),/example\.test|Private District|Private Fixture|gid:\/\/|BD-13|BD-04/);
 }
 const conflicted={...exact,tags:['scwoo-'+'f'.repeat(48)]};
 const rows=[row,{...row,id:602,email:'missing-district-fixture@example.test'}];
 const query=shopQuery([conflicted]);
 const bulk=await prepareCustomerAuditCsv(conn,{
  query:(document,variables)=>{
   assert.doesNotMatch(document,/^query WooCustomerAuditProfiles/);
   return query(document,variables);
  },
  fetcher:async url=>customerResponse(url,rows)
 });
 assert.deepEqual(bulk.counts,{source:2,destination:1,matched:0,missing:1,review:1});
 const values=bulk.files[0].csv.trimEnd().split('\r\n').slice(1).map(line=>line.replaceAll('"','').split(','));
 assert.deepEqual(values.map(fields=>fields.slice(10,15)),[['review','review','','',''],Array(5).fill('')]);
});

test('cohort district backfill evidence only qualifies exact owned profiles with verified empty metadata',async()=>{
 const billing={address_1:'Private Backfill Billing',city:'Dhaka',postcode:'1207',country:'BD',state:'BD-13'};
 const shipping={...billing,address_1:'Private Backfill Shipping',state:'BD-04'};
 const scenarios=[
  {label:'unique projected addresses and explicit null',outcome:'eligible'},
  {label:'invalid source billing phone omitted',invalidPhoneRole:'billing',
   metadata:['review','missing'],projection:['review','matched'],outcome:'address_review'},
  {label:'invalid source shipping phone omitted',invalidPhoneRole:'shipping',
   metadata:['missing','review'],projection:['matched','review'],outcome:'address_review'},
  {label:'native shipping projection missing',arrange:p=>{p.addressesV2.nodes.pop()},
   projection:['matched','missing'],outcome:'address_missing'},
  {label:'duplicate billing projection, shipping missing',arrange:p=>{
   p.addressesV2.nodes[1]={...p.addressesV2.nodes[0],id:'gid://shopify/MailingAddress/997'};
  },projection:['review','missing'],outcome:'address_review'},
  {label:'untyped address ID',arrange:p=>{p.addressesV2.nodes[0].id='gid://shopify/Customer/356'},
   projection:['review','matched'],outcome:'address_review'},
  {label:'only shipping metadata absent',arrange:(p,value)=>{p.wooDistricts={jsonValue:{...value,addresses:value.addresses.slice(0,1)}}},
   metadata:['matched','missing'],projection:['','matched'],outcome:'metadata_present'},
  {label:'the metafield alias was not returned',arrange:p=>{delete p.wooDistricts},outcome:'metadata_unverified'},
  {label:'existing exact metadata',arrange:(p,value)=>{p.wooDistricts={jsonValue:value}},metadata:['matched','matched']},
  {label:'existing conflicting metadata',arrange:(p,value)=>{
   value.addresses[0][1]='BD-12';
   p.wooDistricts={jsonValue:value};
  },metadata:['review','matched']},
  {label:'already equivalent native districts',arrange:p=>{
   p.addressesV2.nodes[0].provinceCode='BD-13';
   p.addressesV2.nodes[1].provinceCode='BD-04';
  },metadata:['',''],match:'matched'},
  {label:'legacy email match lacks WooCommerce ownership',arrange:p=>{p.tags=[]},metadata:['review','review']},
  {label:'another WooCommerce identity owns profile',arrange:p=>{p.tags=['scwoo-'+'a'.repeat(48)]},metadata:['review','review'],hold:true},
  {label:'no Shopify customer',metadata:['',''],match:'missing',hold:true}
 ];
 const rows=scenarios.map((_,i)=>({...customer(701+i,`backfill-${i}@example.test`),first_name:'Private Backfill',last_name:'Fixture',billing,shipping}));
 const profiles=await Promise.all(rows.map(async (row,i)=>{
  const marker=await tag(row.id);
  const nodes=normalizeCustomer(row,marker).addresses.map(({countryCode,provinceCode,...address},j)=>({
   ...address,id:'gid://shopify/MailingAddress/'+(1000+i*10+j),countryCodeV2:countryCode
  }));
  const value={version:1,addresses:[
   ['billing','BD-13',await fingerprint(addressKey(nodes[0]))],
   ['shipping','BD-04',await fingerprint(addressKey(nodes[1]))]
  ]};
  const profile={
   ...destination(1201+i,row.email,null,[marker]),updatedAt:'2020-01-01T12:00:00Z',
   firstName:row.first_name,lastName:row.last_name,wooDistricts:null,
   addressesV2:{nodes,pageInfo:{hasNextPage:false}},defaultAddress:{id:nodes[0].id}
  };
  const role=scenarios[i].invalidPhoneRole;
  if(role){
   const index=role==='billing'?0:1;
   const priorKey=addressKey(normalizeCustomer(row,marker).roles[index]);
   row[role]={...row[role],phone:'invalid source phone'};
   assert.equal(addressKey(normalizeCustomer(row,marker).roles[index]),priorKey);
  }
  scenarios[i].arrange?.(profile,value);
  return profile;
 }));
 const indexed=profiles.filter((_,i)=>scenarios[i].match!=='missing');
 const readShop=shopQuery(indexed),profilesRead=[];
 const result=await prepareCustomerAuditCsv(conn,{
  query:(document,variables)=>{
   assert.match(document,/^query /);
   if(!document.startsWith('query WooCustomerAuditProfiles'))return readShop(document,variables);
   profilesRead.push(...variables.ids);
   assert.match(document,/wooDistricts:metafield\(namespace:"\$app",key:"woo_address_districts"\)\{jsonValue\}/);
   return {nodes:variables.ids.map(id=>indexed.find(profile=>profile.id===id))};
  },
  fetcher:async url=>customerResponse(url,rows)
 });
 assert.deepEqual(profilesRead,profiles.filter((_,i)=>!scenarios[i].hold).map(profile=>profile.id));
 assert.deepEqual(result.counts,{source:14,destination:13,matched:1,missing:1,review:12});
 assert.deepEqual(result.districtBackfill,{eligible:1,address_missing:1,address_review:4,metadata_present:1,metadata_unverified:1});
 const [header,...lines]=result.files[0].csv.trimEnd().split('\r\n');
 const columns=header.split(',');
 assert.deepEqual(columns.slice(10,15),districtCsvColumns);
 assert.equal(lines.length,scenarios.length);
 for(const [i,line] of lines.entries()){
  const scenario=scenarios[i];
  const values=line.replaceAll('"','').split(',');
  assert.equal(values.length,columns.length,scenario.label);
  const record=Object.fromEntries(columns.map((name,index)=>[name,values[index]]));
  const match=scenario.match??'review';
  assert.equal(record.match,match,scenario.label);
  const nativeStatus=scenario.hold?'':match==='matched'?'matched':'review';
  assert.equal(record.billing_address_match,nativeStatus,scenario.label);
  assert.equal(record.shipping_address_match,nativeStatus,scenario.label);
  assert.deepEqual([record.billing_district_metadata_match,record.shipping_district_metadata_match],scenario.metadata??['missing','missing'],scenario.label);
  assert.deepEqual([record.billing_district_address_match,record.shipping_district_address_match],scenario.projection??(scenario.outcome?['matched','matched']:['','']),scenario.label);
  assert.equal(record.district_metadata_backfill,scenario.outcome??'',scenario.label);
  if(scenario.label==='existing exact metadata'){
   assert.equal(record.billing_default_address,'matched');
   assert.equal(record.shipping_default_address,'different');
   assert.equal(record.billing_address_postcode_match,'matched');
   assert.equal(record.shipping_address_province_match,'review');
  }
  if(scenario.label==='unique projected addresses and explicit null'){
   assert.equal(record.billing_default_address,'review');
   assert.equal(record.billing_address_postcode_match,'');
  }
 }
 assert.doesNotMatch(result.files[0].csv,/example\.test|Private Backfill|invalid source phone|gid:\/\/|BD-13|BD-04|"1207"/);
});

const expectedPostcodeFields='id,billing.country,billing.state,billing.postcode,shipping.country,shipping.state,shipping.postcode';
const postcodeAddress=(state='',postcode='',country='BD')=>({country,state,postcode});
const blankPostcodeAddress=postcodeAddress('','','');
const readPostcodeShop=(destination=shop)=>document=>{
 assert.match(document,/^query HistoryPermissions/);
 return {shop:destination,currentAppInstallation:{accessScopes:[{handle:'read_customers'}]}};
};
const postcodeSource=(rows,calls=[])=>async(raw,options)=>{
 const {origin,pathname,searchParams}=new URL(raw);
 assert.equal(origin,conn.url);
 assert.match(pathname,/\/wp-json\/wc\/v3\/customers$/);
 assert.equal(options.method,'GET');
 assert.equal(searchParams.get('orderby'),'id');
 const page=Number(searchParams.get('page'));
 if(initialPage(raw)){
  assert.equal(page,1);
  assert.equal(searchParams.get('per_page'),'1');
  assert.equal(searchParams.get('_fields'),'id');
  calls.push('newest');
  return wooResponse(rows.slice(-1).map(({id})=>({id})),rows.length,1);
 }
 assert.equal(searchParams.get('order'),'asc');
 assert.equal(searchParams.get('per_page'),'100');
 assert.deepEqual(searchParams.get('_fields')?.split(',').sort(),expectedPostcodeFields.split(',').sort());
 calls.push(page);
 return wooResponse(rows.slice((page-1)*100,page*100),rows.length);
};

test('postcode coverage counts both Bangladesh address roles and reports only aggregates',async()=>{
 const specimens=[
  [postcodeAddress('BD-13','1207'),postcodeAddress('BD-01','1207')],
  [postcodeAddress('BD-13','1207'),postcodeAddress('BD-64','2122')],
  [postcodeAddress('BD-13','0123'),postcodeAddress('BD-02')],
  [postcodeAddress('BD-13'),postcodeAddress('BD-44','12 07')],
  [postcodeAddress('BD-65','9999'),postcodeAddress('Dhaka','1207')],
  [postcodeAddress('NY','10001','US'),postcodeAddress('BD-00')],
  [postcodeAddress('BD-01','1207'),postcodeAddress('BD-13','2122')],
  [postcodeAddress('','abc'),blankPostcodeAddress],
 ];
 const rows=Array.from({length:101},(_,i)=>{
  const [billing,shipping]=specimens[i]??[blankPostcodeAddress,blankPostcodeAddress];
  return {id:701+i,billing,shipping,email:'private-postcode-fixture@example.test'};
 });
 const calls=[],progress=[];
 let shopReads=0;
 const readShop=readPostcodeShop();
 const result=await prepareBangladeshPostcodeCoverage(conn,{
  query:document=>{shopReads++;return readShop(document)},
  fetcher:postcodeSource(rows,calls),progress:(n,total)=>progress.push([n,total])
 });
 assert.deepEqual(calls,['newest',1,2]);
 assert.equal(shopReads,2);
 assert.deepEqual(progress.at(-1),[101,101]);
 assert.deepEqual(result,{
  shop,sourceCustomers:101,
  groups:{
   dhaka:{addresses:5,fourDigit:3,missing:1,invalid:1},
   outside:{addresses:5,fourDigit:3,missing:1,invalid:1},
   unknown:{addresses:4,fourDigit:2,missing:1,invalid:1}
  },
  overlap:{postcodes:2,dhakaAddresses:3,outsideAddresses:3}
 });
 assert.doesNotMatch(JSON.stringify(result),/1207|2122|9999|10001|private-postcode-fixture|fixture-secret/);
});

test('postcode coverage fails closed for malformed addresses, a short page, cancellation or shop drift',async()=>{
 const row={id:701,billing:postcodeAddress('BD-13','1207'),shipping:blankPostcodeAddress};
 const query=readPostcodeShop();
 for(const malformed of [{...row,shipping:null},{...row,billing:[]},{id:row.id,billing:row.billing}]){
  await assert.rejects(prepareBangladeshPostcodeCoverage(conn,{query,fetcher:postcodeSource([malformed])}));
 }
 const checkedPage=postcodeSource([row]);
 await assert.rejects(prepareBangladeshPostcodeCoverage(conn,{
  query,fetcher:async(raw,options)=>initialPage(raw)?checkedPage(raw,options):wooResponse([],1)
 }));
 let stopped=false;
 await assert.rejects(prepareBangladeshPostcodeCoverage(conn,{
  query,fetcher:postcodeSource([row]),stop:()=>stopped,progress:()=>{stopped=true}
 }));
 let reads=0;
 await assert.rejects(prepareBangladeshPostcodeCoverage(conn,{
  query:document=>readPostcodeShop(++reads===1?shop:{...shop,myshopifyDomain:'other.myshopify.com'})(document),
  fetcher:postcodeSource([row])
 }),/destination changed/i);
});
