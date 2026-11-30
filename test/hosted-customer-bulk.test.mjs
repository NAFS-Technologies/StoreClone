import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMissingCustomerCsv} from '../shopify-hosted/extensions/app-home/src/customer-bulk.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';

const conn={url:'https://merchant.example',key:'fixture-key',secret:'fixture-secret'};
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const tag=async id=>'scwoo-'+(await fingerprint([conn.url,'customers',id])).slice(0,48);
const destination=(id,email,phone,tags=[])=>({id:`gid://shopify/Customer/${id}`,tags,defaultEmailAddress:email?{emailAddress:email}:null,defaultPhoneNumber:phone?{phoneNumber:phone}:null});
const shopQuery=(rows,{reported=rows.length,precision='EXACT'}={})=>async(q,{q:filter}={})=>{
  if(q.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_customers'}]}};
  if(q.startsWith('query WooBulkCustomerCount'))return {customersCount:{count:reported,precision}};
  assert.match(q,/^query WooBulkCustomerIdentities/);
  const after=filter?Number(filter.slice('id:>'.length)):0;
  const next=rows.filter(row=>Number(row.id.split('/').at(-1))>after);
  return {customers:{nodes:next.slice(0,250),pageInfo:{hasNextPage:next.length>250}}};
};
const wooResponse=(rows,total=rows.length)=>new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(total),'X-WP-TotalPages':String(Math.ceil(total/100))}});
const customer=(id,email,number)=>({id,email,billing:{country:'BD',phone:number}});

test('customer CSV holds shared identity groups and preserves matching Shopify profiles',async()=>{
  const rows=[
    customer(1,'existing@example.test'),customer(2,'duplicate-a@example.test','01711111111'),
    customer(3,'duplicate-b@example.test','+8801711111111'),customer(4,'other@example.test','01722222222'),
    {...customer(5,'addresses@example.test'),billing:{country:'BD',address_1:'First street'},shipping:{country:'BD',address_1:'Second street'}},
    {...customer(6,'invalid@example.test'),first_name:'=1+1',last_name:'Test'},
    {...customer(7,'ready@example.test','01733333333'),first_name:'মিনা',last_name:'দাস',billing:{country:'BD',phone:'01733333333',city:'Dhaka',address_1:'Street 3'}},
    {...customer(8,'another@example.test'),first_name:'Another',last_name:'Customer'},customer(9,'changed@example.test'),
    {...customer(10,'first-only@example.test'),first_name:'First'},customer(11,'nameless@example.test'),
    {...customer(12,'link@example.test'),first_name:'https://example.test',last_name:'Link'},
  ];
  const seen=[];
  const result=await prepareMissingCustomerCsv(conn,{
    query:shopQuery([destination(1,'existing@example.test','+8801722222222'),destination(2,'old@example.test',null,[await tag(9)])]),
    fetcher:async(url,options)=>{assert.match(url,/\/wp-json\/wc\/v3\/customers\?/);assert.equal(options.credentials,'omit');return wooResponse(rows)},
    progress:(read,total)=>seen.push([read,total]),maxBytes:520,
  });
  assert.deepEqual(seen,[[12,12]]);
  assert.deepEqual(result.counts,{source:12,destination:2,existing:2,conflicts:3,multipleAddresses:1,invalid:4,eligible:2});
  assert.equal(result.files.length,2);
  assert.ok(result.files.every(file=>file.rows===1&&file.bytes===Buffer.byteLength(file.csv)&&file.bytes<=520));
  const text=result.files.map(file=>file.csv).join('');
  assert.match(text,/First Name,Last Name,Email,Phone,Accepts Email Marketing,Accepts SMS Marketing/);
  assert.match(text,/"মিনা","দাস","ready@example.test","\+8801733333333","no","no"/);
  assert.match(text,new RegExp(await tag(7)));
  assert.doesNotMatch(text,/"(?:existing@|duplicate-|other@|addresses@|invalid@|changed@|first-only@|nameless@|link@)|fixture-secret/);
});

test('customer CSV rejects incomplete inventory and a repeated source ID',async()=>{
  await assert.rejects(prepareMissingCustomerCsv(conn,{query:shopQuery([],{reported:1}),fetcher:()=>assert.fail('must validate Shopify first')}));
  await assert.rejects(prepareMissingCustomerCsv(conn,{query:shopQuery([],{precision:'AT_LEAST'}),fetcher:()=>assert.fail('must validate exact count first')}));
  await assert.rejects(prepareMissingCustomerCsv(conn,{query:shopQuery([]),fetcher:async url=>{
    const page=new URL(url).searchParams.get('page');
    return page==='1'?wooResponse(Array.from({length:100},(_,i)=>customer(i+1,`c${i}@example.test`)),101):wooResponse([customer(100,'repeated@example.test')],101);
  }}));
});

test('customer CSV refreshes the destination before exporting',async()=>{
  let query=shopQuery([]);
  const result=await prepareMissingCustomerCsv(conn,{
    query:(q,v)=>query(q,v),
    fetcher:async()=>{
      query=shopQuery([destination(1,'newly-matched@example.test')]);
      return wooResponse([customer(1,'newly-matched@example.test')]);
    },
  });
  assert.equal(result.counts.existing,1);
  assert.equal(result.counts.eligible,0);
  assert.deepEqual(result.files,[]);
});
