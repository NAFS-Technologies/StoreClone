import test from 'node:test';
import assert from 'node:assert/strict';
import {readWordPressFileIndex} from '../shopify-hosted/extensions/catalog-audit/src/wordpress-files-index.js';

const date = '2026-12-01T00:00:00Z';
const name = id => `storeclone-${id.toString(16).padStart(32,'0')}.jpg`;

function file(id, filename = name(id), type = 'MediaImage', overrides = {}) {
  const url = `https://cdn.shopify.com/s/files/1/files/${filename}?v=1`;
  const location = type === 'MediaImage' ? {image:{url}} : type === 'GenericFile' ? {url} : {filename};
  return {id:`gid://shopify/${type}/${id}`, __typename:type, updatedAt:date, fileStatus:'READY', alt:null, ...location, ...overrides};
}

function page(nodes, hasNextPage = false) {
  return {files:{nodes,pageInfo:{hasNextPage}}};
}

function fixture(files, override) {
  const calls = [];
  const request = async (document, variables) => {
    assert.match(document,/^query StoreCloneWordPressFile(?:Upper|Index)\(/);
    assert.doesNotMatch(document,/imageOriginalSource/);
    assert.match(variables.filter,/^filename:storeclone-\*/);
    const bound = document.startsWith('query StoreCloneWordPressFileUpper');
    const id = node => BigInt(node.id.split('/').at(-1));
    calls.push(variables.filter);
    const replaced = override?.({bound, variables, calls});
    if (replaced) return replaced;
    if (bound) {
      assert.equal(variables.filter,'filename:storeclone-*');
      assert.match(document,/first:1,sortKey:ID,reverse:true/);
      return page(files.slice(-1).map(({id,updatedAt})=>({id,updatedAt})),files.length > 1);
    }
    assert.equal(variables.first,50);
    const upper = BigInt(/id:<=(\d+)/.exec(variables.filter)[1]);
    const lower = BigInt(/id:>=(\d+)/.exec(variables.filter)?.[1] ?? 0);
    const matches = files.filter(node=>id(node) >= lower && id(node) <= upper);
    return page(matches.slice(0,variables.first),matches.length > variables.first);
  };
  return {request,calls};
}

test('indexes exact deterministic filenames, including duplicates across a mixed-type keyset boundary', async () => {
  const initial = Array.from({length:50},(_,i)=>file(i + 1));
  const alternate = file(50,name(50),'GenericFile');
  const unreadable = file(51,name(51),'MediaImage',{image:null,fileStatus:'PROCESSING'});
  const unrelated = file(52,'storeclone-manual.jpg','GenericFile');
  const chosen = file(53,name(53),'Model3d');
  const originalOnly = file(54,name(54),'MediaImage',{
    image:null,
    imageOriginalSource:{url:`https://cdn.shopify.com/s/files/1/files/${name(54)}?v=2`}
  });
  const mismatchedURLs = file(55,name(55),'MediaImage',{
    imageOriginalSource:{url:`https://cdn.shopify.com/s/files/1/files/${name(56)}?v=2`}
  });
  const {request,calls} = fixture([...initial,alternate,unreadable,unrelated,chosen,originalOnly,mismatchedURLs]);
  const progress = [];
  const result = await readWordPressFileIndex(request,{onProgress:p=>progress.push(p)});
  assert.equal(result.complete,true);
  assert.equal(result.opaque,2);
  assert.equal(result.byName.size,52);
  assert.deepEqual(result.byName.get(name(50)),[initial[49],alternate]);
  assert.deepEqual(result.byName.get(name(53)),[chosen]);
  assert.equal(result.byName.has(name(54)),false);
  assert.equal(result.byName.has(name(51)),false);
  assert.equal(result.byName.get(name(55))[0].id,mismatchedURLs.id);
  assert.equal(result.byName.get(name(55))[0].imageOriginalSource,undefined);
  assert.equal(result.byName.has(name(56)),false);
  assert.equal(result.byName.has('storeclone-manual.jpg'),false);
  assert.deepEqual(progress.map(p=>p.done),[50,56]);
  assert.deepEqual(calls,[
    'filename:storeclone-*',
    'filename:storeclone-* AND id:<=55',
    'filename:storeclone-* AND id:<=55 AND id:>=50',
    'filename:storeclone-* AND id:<=55',
    'filename:storeclone-*'
  ]);
});

test('detects edits to an interior page in the final snapshot recheck', async () => {
  const files = Array.from({length:120},(_,i)=>file(i+1));
  const {request} = fixture(files);
  const result = await readWordPressFileIndex(request);
  assert.equal(result.complete,true);
  files[74] = {...files[74],alt:'Edited in the middle of the collection'};
  assert.equal(await result.recheck(),false);
  assert.equal(result.complete,false);
});

test('withholds completeness when the top bound or first page changes, including an initially empty census', async () => {
  const originals = [file(1),file(2)];
  const changedTop = fixture(originals,({bound,calls})=>bound&&calls.length>1?page([file(3)],true):null);
  const changedSample = fixture(originals,({bound,calls})=>!bound&&calls.length>2?
    page([{...originals[0],alt:'Changed after first scan'},originals[1]]):null);
  const changedEmpty = fixture([],({bound,calls})=>bound&&calls.length>1?page([file(1)]):null);
  for (const {request} of [changedTop,changedSample,changedEmpty]) {
    assert.equal((await readWordPressFileIndex(request)).complete,false);
  }
  const empty = await readWordPressFileIndex(fixture([]).request);
  assert.equal(empty.complete,true);
  assert.equal(empty.byName.size,0);
  const stillMutable = fixture(originals,({bound,calls})=>bound&&calls.length>4?page([file(3)],true):null);
  const beforeSourceScan = await readWordPressFileIndex(stillMutable.request);
  assert.equal(beforeSourceScan.complete,true);
  assert.equal(await beforeSourceScan.recheck(),false);
  assert.equal(beforeSourceScan.complete,false);
});

test('can complete exactly at the Files cap when there is no continuation', async () => {
  const total = 25000;
  let indexed = 0;
  const result = await readWordPressFileIndex((document,{filter,first})=>{
    if (document.startsWith('query StoreCloneWordPressFileUpper')) return page([file(total)],true);
    const lower = Number(/id:>=(\d+)/.exec(filter)?.[1] ?? 1);
    const count = Math.min(first,total - lower + 1);
    return page(Array.from({length:count},(_,i)=>file(lower+i,'storeclone-manual.jpg')),lower+count<=total);
  },{onProgress:({done})=>{indexed=done;}});
  assert.equal(indexed,total);
  assert.equal(result.complete,true);
});

test('stops claiming completeness after rate limits, malformed pages, explicit stop, or the Files cap', async () => {
  const rows = Array.from({length:51},(_,i)=>file(i + 1));
  const throttled = fixture(rows,({bound,calls})=>{
    if (!bound && calls.length === 3) throw Object.assign(Error('throttled'),{code:'THROTTLED'});
  });
  const hardStop = await readWordPressFileIndex(throttled.request);
  assert.equal(hardStop.complete,false);
  assert.equal(hardStop.byName.size,50);

  const malformed = fixture(rows,({bound,calls})=>!bound&&calls.length===3?page([rows[0]]):null);
  assert.equal((await readWordPressFileIndex(malformed.request)).complete,false);

  let stop = false;
  const interrupted = fixture(rows);
  const stopped = await readWordPressFileIndex(interrupted.request,{stop:()=>stop,onProgress:()=>{stop=true;}});
  assert.equal(stopped.complete,false);
  assert.equal(interrupted.calls.length,2);
  assert.equal(stopped.byName.size,50);

  let indexed = 0;
  const capped = await readWordPressFileIndex((document, {filter,first})=>{
    if (document.startsWith('query StoreCloneWordPressFileUpper')) return page([file(40000)],true);
    const lower = Number(/id:>=(\d+)/.exec(filter)?.[1] ?? 1);
    return page(Array.from({length:first},(_,i)=>file(lower + i,'storeclone-manual.jpg')),true);
  },{onProgress:({done})=>{indexed=done;}});
  assert.equal(capped.complete,false);
  assert.ok(indexed >= 24950 && indexed <= 25000);
});
