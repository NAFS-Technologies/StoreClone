import test from 'node:test';
import assert from 'node:assert/strict';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {normalizeCustomer} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {addressKey} from '../shopify-hosted/extensions/app-home/src/customer-districts.js';
import {customerSourceTag,fingerprint} from '../shopify-hosted/extensions/app-home/src/run-ledger.js';
import {previewDistrictBackfill,executeDistrictBackfill} from '../shopify-hosted/extensions/customer-district-backfill/src/district-backfill.js';

const conn=connection('https://district-fixture.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const shop={myshopifyDomain:'backfill-qa.myshopify.com',currencyCode:'BDT'};
const profileId=id=>'gid://shopify/Customer/'+(1000+id);
const privateFields=/qa-backfill-\d+@|Private Fixture|Private District|"1207"|ck_[a-f0-9]{40}|cs_[a-f0-9]{40}/;

async function fixture(){
 const billing={address_1:'Private District Billing',city:'Dhaka',postcode:'1207',country:'BD',state:'BD-13'};
 const shipping={...billing,address_1:'Private District Shipping',state:'BD-04'};
 const rows=[41,42].map(id=>({id,email:`qa-backfill-${id}@example.invalid`,first_name:'Private Fixture',last_name:'Customer',billing:{...billing},shipping:{...shipping}}));
 const values=new Map();
 const profiles=await Promise.all(rows.map(async row=>{
  const tag=await customerSourceTag(conn.url,row.id),p=normalizeCustomer(row,tag);
  const addresses=p.addresses.map(({countryCode,provinceCode,...rest},i)=>({
   ...rest,countryCodeV2:countryCode,id:'gid://shopify/MailingAddress/'+(row.id*10+i)
  }));
  values.set(row.id,{version:1,addresses:[
   ['billing','BD-13',await fingerprint(addressKey(addresses[0]))],
   ['shipping','BD-04',await fingerprint(addressKey(addresses[1]))]
  ]});
  return {
   id:profileId(row.id),tags:[tag,'storeclone-woocommerce'],updatedAt:'2026-12-01T10:00:00Z',
   firstName:row.first_name,lastName:row.last_name,defaultEmailAddress:{emailAddress:row.email},defaultPhoneNumber:null,
   defaultAddress:{id:addresses[0].id,countryCodeV2:'BD'},addressesV2:{nodes:addresses,pageInfo:{hasNextPage:false}},
   wooDistricts:null,
  };
 }));
 const state={shop:{...shop},scopes:['write_customers'],rows,profiles,writeMode:'saved'};
 const sourceRequests=[],writes=[],profileReads=[];
 const fetcher=async(raw,options)=>{
  const {origin,pathname,searchParams}=new URL(raw);
  assert.equal(origin,conn.url);
  assert.equal(pathname,'/wp-json/wc/v3/customers');
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.equal(options.credentials,'omit');
  assert.equal(options.headers.Authorization,'Basic '+btoa(conn.key+':'+conn.secret));
  assert.equal(searchParams.get('orderby'),'id');
  const page=Number(searchParams.get('page')),size=Number(searchParams.get('per_page'));
  const include=searchParams.get('include')?.split(',').map(Number);
  let selected=state.rows;
  if(include){
   assert.equal(page,1);
   assert.equal(size,include.length);
   assert.equal(searchParams.get('order'),'asc');
   sourceRequests.push(include);
   selected=state.wrongIds?state.rows:state.rows.filter(row=>include.includes(row.id));
  }else if(searchParams.get('order')==='desc'){
   assert.equal(searchParams.get('_fields'),'id');
   assert.equal(size,1);
   assert.equal(page,1);
   selected=state.rows.toReversed().map(({id})=>({id}));
  }else{
   assert.equal(searchParams.get('order'),'asc');
   assert.equal(size,100);
  }
  return new Response(JSON.stringify(selected.slice((page-1)*size,page*size)),{
   headers:{'X-WP-Total':String(selected.length),'X-WP-TotalPages':String(Math.ceil(selected.length/size))}
  });
 };
 const query=async(document,variables={})=>{
  if(document.startsWith('query HistoryPermissions'))return {shop:{...state.shop},currentAppInstallation:{
   id:'gid://shopify/AppInstallation/1',accessScopes:state.scopes.map(handle=>({handle}))
  }};
  if(document.startsWith('query WooBulkCustomerLatest'))return {customers:{nodes:state.profiles.slice(-1).map(({id})=>({id}))}};
  if(document.startsWith('query WooBulkCustomerCount'))return {customersCount:{count:state.profiles.length,precision:'EXACT'}};
  if(document.startsWith('query WooBulkCustomerIdentities')){
   assert.equal(variables.q,'id:<='+state.profiles.at(-1).id.split('/').at(-1));
   return {customers:{nodes:structuredClone(state.profiles),pageInfo:{hasNextPage:false}}};
  }
  if(document.startsWith('query WooCustomerAuditProfiles')){
   assert.match(document,/defaultAddress\{id\}/);
   assert.match(document,/wooDistricts:metafield\(namespace:"\$app",key:"woo_address_districts"\)/);
   profileReads.push(variables.ids);
   return {nodes:variables.ids.map(id=>structuredClone(state.profiles.find(profile=>profile.id===id)??null))};
  }
  assert.match(document,/^mutation StoreCloneDistrictBackfill/);
  const {fields}=variables;
  assert.equal(fields.length,1);
  const [field]=fields;
  const customer=state.profiles.find(profile=>profile.id===field.ownerId);
  assert(customer);
  assert.equal(customer.wooDistricts,null);
  writes.push(structuredClone(field));
  if(state.writeMode==='lost-before')throw Error('Synthetic lost response');
  const value=JSON.parse(field.value);
  if(state.writeMode==='mismatch')value.addresses[0][1]='BD-01';
  customer.wooDistricts={jsonValue:value};
  if(state.writeMode==='lost-after')throw Error('Synthetic lost response after commit');
  return {metafieldsSet:{metafields:[{owner:{id:customer.id},jsonValue:value,compareDigest:'fixture-digest'}],userErrors:[]}};
 };
 const preview=()=>previewDistrictBackfill(conn,{query,fetcher});
 const execute=(plan,options={},source=conn)=>executeDistrictBackfill(plan,source,{query,fetcher,confirmed:true,sourceIds:[41],...options});
 return {state,values,writes,profileReads,sourceRequests,preview,execute};
}

test('district backfill writes only the selected app metadata, verifies native readback and replays without writes',async()=>{
 const d=await fixture();
 const original=structuredClone(d.state.profiles);
 const plan=await d.preview();
 assert.equal(plan.origin,conn.url);
 assert.deepEqual(plan.shop,shop);
 assert.deepEqual(plan.counts,{eligible:2,held:0});
 assert.deepEqual(plan.eligible.map(({sourceId,customerId})=>[sourceId,customerId]),[[41,profileId(41)],[42,profileId(42)]]);
 assert.equal(plan.eligible[0].roles.length,2);
 assert.doesNotMatch(JSON.stringify(plan),privateFields);
 assert.deepEqual(d.writes,[]);
 const beforeReads=d.profileReads.length;
 const verified=await d.execute(plan);
 assert.deepEqual(verified.results,[{sourceId:41,status:'verified'}]);
 assert.deepEqual(d.sourceRequests,[[41]]);
 assert.deepEqual(d.writes,[{
  ownerId:profileId(41),namespace:'$app',key:'woo_address_districts',type:'json',
  compareDigest:null,value:JSON.stringify(d.values.get(41))
 }]);
 assert.ok(d.profileReads.slice(beforeReads).filter(ids=>ids.includes(profileId(41))).length>=2,'must independently read before and after mutation');
 assert.deepEqual(d.state.profiles,[{...original[0],wooDistricts:{jsonValue:d.values.get(41)}},original[1]]);
 assert.doesNotMatch(JSON.stringify({verified,writes:d.writes}),privateFields);
 assert.deepEqual((await d.execute(plan)).results,[{sourceId:41,status:'already_verified'}]);
 assert.equal(d.writes.length,1);
});

test('district backfill rejects missing confirmation, scope, selection, or destination proof before writes',async()=>{
 const d=await fixture(),plan=await d.preview();
 await assert.rejects(d.execute(plan,{confirmed:false}));
 await assert.rejects(d.execute(plan,{sourceIds:[99]}));
 await assert.rejects(d.execute(plan,{},connection('https://other-source.example.com',conn.key,conn.secret)));
 d.state.scopes=['read_customers'];
 await assert.rejects(d.execute(plan));
 d.state.scopes=['write_customers'];
 d.state.shop.myshopifyDomain='other-qa.myshopify.com';
 await assert.rejects(d.execute(plan));
 d.state.shop={...shop};
 d.state.wrongIds=true;
 await assert.rejects(d.execute(plan));
 assert.deepEqual(d.writes,[]);
});

test('district backfill holds selected rows after source, exact address, ownership or metadata drift',async()=>{
 const cases=[
  ['missing source',d=>{d.state.rows.shift()},['source_changed']],
  ['source district changed',d=>{d.state.rows[0].shipping.state='BD-06'},['source_changed','profile_changed']],
  ['owner changed',d=>{d.state.profiles[0].tags=['scwoo-'+'a'.repeat(48)]},['owner_changed']],
  ['address text changed',d=>{d.state.profiles[0].addressesV2.nodes[0].address1='Different street'},['profile_changed']],
  ['native address ID changed',d=>{d.state.profiles[0].addressesV2.nodes[1].id='gid://shopify/MailingAddress/99999'},['profile_changed']],
  ['same native address appears twice',d=>{
   const addresses=d.state.profiles[0].addressesV2.nodes;
   addresses.push({...addresses[0],id:'gid://shopify/MailingAddress/99999'});
  },['profile_changed']],
  ['default address changed',d=>{d.state.profiles[0].defaultAddress.id=d.state.profiles[0].addressesV2.nodes[1].id},['profile_changed']],
  ['missing metadata alias',d=>{delete d.state.profiles[0].wooDistricts},['metadata_conflict']],
  ['different private metadata',d=>{
   const value=structuredClone(d.values.get(41));
   value.addresses[0][1]='BD-06';
   d.state.profiles[0].wooDistricts={jsonValue:value};
  },['metadata_conflict']],
 ];
 for(const [label,arrange,reasons] of cases){
  const d=await fixture(),plan=await d.preview();
  arrange(d);
  const {results:[row]}=await d.execute(plan);
  assert.equal(row.sourceId,41,label);
  assert.equal(row.status,'review',label);
  assert.ok(reasons.includes(row.reason),label+': '+row.reason);
  assert.deepEqual(d.writes,[],label);
 }
});

test('district backfill holds a newly omitted source phone before save and on replay',async()=>{
 for(const saved of [false,true]){
  const d=await fixture(),plan=await d.preview(),customer=d.state.rows[0];
  assert.deepEqual(plan.eligible[0].roles,['billing','shipping']);
  if(saved)assert.deepEqual((await d.execute(plan)).results,[{sourceId:41,status:'verified'}]);
  const previousCount=d.writes.length;
  const tag=await customerSourceTag(conn.url,customer.id);
  const priorKey=addressKey(normalizeCustomer(customer,tag).roles[0]);
  customer.billing.phone='invalid source phone';
  assert.equal(addressKey(normalizeCustomer(customer,tag).roles[0]),priorKey);

  const refreshed=await d.preview();
  assert.deepEqual(refreshed.eligible.map(row=>row.sourceId),[42]);
  if(!saved)assert.deepEqual(refreshed.counts,{eligible:1,held:1});
  assert.deepEqual((await d.execute(plan)).results,[{sourceId:41,status:'review',reason:'profile_changed'}]);
  assert.equal(d.writes.length,previousCount);
 }
});

test('district backfill reconciles an ambiguous mutation by native readback without a second write',async()=>{
 for(const [writeMode,status] of [['lost-after','verified'],['lost-before','review'],['mismatch','review']]){
  const d=await fixture(),plan=await d.preview();
  d.state.writeMode=writeMode;
  const beforeReads=d.profileReads.length;
  const {results:[row]}=await d.execute(plan);
  assert.equal(row.sourceId,41,writeMode);
  assert.equal(row.status,status,writeMode);
  if(status==='review')assert.equal(row.reason,'write_unverified',writeMode);
  assert.ok(d.profileReads.slice(beforeReads).filter(ids=>ids.includes(profileId(41))).length>=2,writeMode);
  assert.equal(d.writes.length,1,writeMode);
  assert.equal(d.state.profiles[1].wooDistricts,null,writeMode);
 }
});
