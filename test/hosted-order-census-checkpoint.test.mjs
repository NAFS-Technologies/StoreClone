import assert from 'node:assert/strict';
import test from 'node:test';
import {wooBrowserContext} from '../shopify-hosted/extensions/app-home/src/saved-woo.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {createOrderCensusCheckpoint} from '../shopify-hosted/extensions/order-audit/src/order-census-checkpoint.js';

const owner = 'gid://shopify/AppInstallation/17';
const source = 'https://orders.example.com/catalog';
const after = '2026-12-04T06:00:00Z';
const before = '2026-12-04T07:00:00Z';
const time = Date.parse('2026-12-03T17:35:22Z');

function fixture() {
  const records = new Map();
  const storage = {
    get: async key => structuredClone(records.get(key)),
    set: async (key,value) => { records.set(key,structuredClone(value)); },
    delete: async key => records.delete(key),
  };
  const browser = (sub = 'test-staff', installation = owner) => wooBrowserContext(installation,{
    storage,auth:{idToken:async()=>`header.${btoa(JSON.stringify({sub}))}.signature`},
  });
  return {records,storage,browser};
}

function verifiedState(count = 410, page = 3) {
  const cohort = Array.from({length:count},(_,i)=>[100_000 + (i+1)*3,time + i]);
  const start = (page-2)*100;
  const boundary = page===1 ? [] : cohort.slice(start,start+100);
  return {
    sourceTotal:count,sourceUpperId:cohort.at(-1)[0],upperTime:cohort.at(-1)[1],
    phase:'verify',page,cohort,boundary,outsideChanges:[],splitPages:[],lookahead:[],
  };
}

test('packs 135,420 exact rows and restores the verification cursor with retry evidence',async()=>{
  const {records,browser} = fixture();
  const context = await browser();
  const checkpoint = createOrderCensusCheckpoint(context,source,after,before);
  const state = verifiedState(135_420,1201);
  const [id,revision] = state.boundary[0];
  state.boundary[0] = [id,revision+1];
  state.outsideChanges = [id];
  state.splitPages = [1201];
  state.lookahead = [[1201,state.cohort.slice(120_000,120_050)],[1203,state.cohort.slice(120_200,120_300)]];
  await checkpoint.save({...state,key:'ck_should_not_be_stored',secret:'cs_should_not_be_stored',order:{email:'private@example.test'}});
  assert.deepEqual(await checkpoint.load(),state);
  assert.equal(records.size,1);
  const raw = JSON.stringify([...records.values()][0]);
  assert.ok(Buffer.byteLength(raw)<1_600_000,Buffer.byteLength(raw));
  assert.doesNotMatch(raw,/should_not_be_stored|private@example\.test|test-staff|signature/);
  assert.ok(!raw.includes(JSON.stringify(state.boundary)));
  const {lookahead,...committed} = state;
  await checkpoint.save({...committed,lookahead:[]});
  assert.ok(raw.length-JSON.stringify([...records.values()][0]).length<400,'Repeat verification pairs should be referenced by their ordinals');
});

test('scopes one unfinished checkpoint to the installation, staff account, source and canonical window',async()=>{
  const {records,browser} = fixture();
  const context = await browser();
  const checkpoint = createOrderCensusCheckpoint(context,source,after,before);
  const state = verifiedState();
  await checkpoint.save(state);
  const canonical = createOrderCensusCheckpoint(context,source,'2026-12-04T06:00:00.000Z',before);
  assert.deepEqual(await canonical.load(),state);
  const otherStaff = createOrderCensusCheckpoint(await browser('other-staff'),source,after,before);
  assert.equal(await otherStaff.load(),null);
  assert.equal(await createOrderCensusCheckpoint(await browser('test-staff','gid://shopify/AppInstallation/18'),source,after,before).load(),null);
  assert.equal(await createOrderCensusCheckpoint(context,'https://other.example.com/catalog',after,before).load(),null);
  const original = [...records.values()][0];
  await otherStaff.save(state);
  const copiedKey = [...records.keys()].at(-1);
  records.set(copiedKey,original);
  await assert.rejects(otherStaff.load(),/checkpoint.*invalid/i);
  await otherStaff.clear();
  const later = createOrderCensusCheckpoint(context,source,after,'2026-12-04T07:01:00Z');
  assert.equal(await later.load(),null);
  await later.save(state);
  assert.equal(await checkpoint.load(),null);
  await checkpoint.clear();
  assert.deepEqual(await later.load(),state);
  assert.equal(records.size,1);
  await later.clear();
  assert.equal(await later.load(),null);
  assert.equal(records.size,0);
});

test('rejects an incomplete proof, invalid limits, and packed corruption without replacing valid progress',async()=>{
  const {records,browser} = fixture();
  const context = await browser();
  const checkpoint = createOrderCensusCheckpoint(context,source,after,before);
  const state = verifiedState();
  await checkpoint.save(state);
  for (const invalid of [
    {...state,page:0},
    {...state,cohort:state.cohort.slice(0,-1)},
    {...state,sourceUpperId:state.sourceUpperId+1},
    {...state,boundary:state.boundary.slice(0,-1)},
    {...state,boundary:state.cohort.slice(0,100)},
    {...state,cohort:[...state.cohort.slice(0,1),state.cohort[0],...state.cohort.slice(2)]},
    {...state,upperTime:NaN},
    {...state,phase:'source'},
    {...state,lookahead:[[4,state.cohort.slice(300,349)]]},
  ]) await assert.rejects(checkpoint.save(invalid),/checkpoint/i);
  assert.deepEqual(await checkpoint.load(),state);
  const [key,saved] = [...records.entries()][0];
  const corrupt = structuredClone(saved);
  const packed = corrupt.payload.cohort;
  corrupt.payload.cohort = (packed[0]==='a'?'b':'a') + packed.slice(1);
  records.set(key,corrupt);
  await assert.rejects(checkpoint.load(),/checkpoint/i);
  records.set(key,{corrupt:true});
  await assert.rejects(checkpoint.load(),/checkpoint/i);
  await assert.rejects(checkpoint.save(verifiedState(200_000)),/checkpoint.*(capacity|too large)/i);
  assert.equal(createOrderCensusCheckpoint(null,source,after,before),null);
  assert.equal(createOrderCensusCheckpoint({storage:context.storage,slot:'arbitrary'},source,after,before),null);
  assert.equal(createOrderCensusCheckpoint(context,'https://orders.example.com/?secret=sample',after,before),null);
  assert.equal(createOrderCensusCheckpoint(context,source,'2026-02-30T01:00:00Z',before),null);
});

test('round-trips the source prefix and pending partially read page without suffix records',async()=>{
  const {records,browser} = fixture();
  const checkpoint = createOrderCensusCheckpoint(await browser(),source,after,before);
  const state = verifiedState();
  const unfinished = {
    ...state,phase:'source',page:3,cohort:state.cohort.slice(0,200),splitPages:[3],
    lookahead:[[3,state.cohort.slice(200,250)]],
  };
  await checkpoint.save(unfinished);
  assert.deepEqual(await checkpoint.load(),unfinished);
  assert.ok(JSON.stringify([...records.values()][0]).length<4000);
});

test('rejects a completed verification snapshot and converts official quota failures to a safe error',async()=>{
  const {records,storage,browser} = fixture();
  const checkpoint = createOrderCensusCheckpoint(await browser(),source,after,before);
  const completed = verifiedState(410,6);
  await assert.rejects(checkpoint.save(completed),/checkpoint.*invalid/i);
  assert.equal(await checkpoint.load(),null);
  const completedSource = {...completed,phase:'source'};
  await checkpoint.save(completedSource);
  assert.deepEqual(await checkpoint.load(),completedSource);
  const [key,record] = [...records.entries()][0];
  record.payload.phase = 'verify';
  record.digest = await fingerprint([key,record.scope,record.payload]);
  await assert.rejects(checkpoint.load(),/checkpoint.*invalid/i);
  const state = verifiedState(410,5);
  await checkpoint.save(state);
  assert.deepEqual(await checkpoint.load(),state);
  storage.set = async () => { throw Object.assign(Error('fixture-private@example.test'),{name:'StorageExceededError'}); };
  await assert.rejects(checkpoint.save(state),{message:'The order census checkpoint exceeds browser storage capacity.'});
  assert.equal(records.size,1);
  assert.deepEqual(await checkpoint.load(),state);
});
