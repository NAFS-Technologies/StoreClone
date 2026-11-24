import test from 'node:test';
import assert from 'node:assert/strict';
import {rasterFormat,candidateImage,discoverContent,linkTarget,menuItems,prepareProductFiles,stagedImage} from '../src/media.mjs';
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(24)]);
test('safe image candidate URLs and raster-only uploads',()=>{
  assert.equal(candidateImage('//images.example.com/a.png','https://store.example.com'),'https://images.example.com/a.png');
  for(const url of ['http://example.com/a','https://127.0.0.1/a','data:image/svg+xml,test','javascript:alert(1)'])assert.equal(candidateImage(url,'https://store.example.com'),null);
  assert.equal(rasterFormat(png).mime,'image/png');
  assert.throws(()=>rasterFormat(Buffer.from('<svg onload="alert(1)">')),/Unsupported/);
});
test('responsive slider candidates and nested public menu',()=>{
  const html='<header><nav aria-label="Main"><ul><li><a href="/collections/dresses">Dresses</a><ul><li><a href="/products/dress">Dress</a></li></ul></li></ul></nav></header><main><div class="slideshow"><div class="slide" id="slide-1"><h2>Sale</h2><picture><source media="(max-width: 749px)" srcset="/mobile.png"><img src="/desktop.png" alt="Sale"></picture><a href="/collections/dresses">Shop</a></div></div></main>';
  const r=discoverContent(html,'https://store.example.com');
  assert.deepEqual(r.assets.map(x=>x.device),['mobile','desktop']);
  assert.equal(r.assets[0].group,'slide-1');assert.equal(r.assets[0].cta,'Shop');
  assert.equal(r.menus[0].items[0].items[0].title,'Dress');
});
test('only mapped internal product and collection links are imported',()=>{
  const h=new Map([['products:dress','p'],['collections:dresses','c']]),p=new Map([['p','dest-p']]),c=new Map([['c','dest-c']]);
  assert.deepEqual(linkTarget('/products/dress','https://store.example.com',h,p,c),{type:'PRODUCT',resourceId:'dest-p'});
  const result=menuItems([{title:'Dresses',url:'/collections/dresses',items:[{title:'Dress',url:'/products/dress'},{title:'External',url:'https://evil.example.com/'}]},{title:'Missing',url:'/pages/missing'}],'https://store.example.com',h,p,c);
  assert.equal(result.items[0].resourceId,'dest-c');assert.equal(result.items[0].items[0].resourceId,'dest-p');assert.deepEqual(result.skipped,['External','Missing']);
});
test('staged product files deduplicate and reuse mapped variant image',async()=>{
  let stages=0;const src='https://images.example.com/a.png';
  const result=await prepareProductFiles({files:[{originalSource:src},{originalSource:src},{id:'existing'}],variants:[{file:{originalSource:src}}]},async()=>{stages++;return {id:'new'}});
  assert.equal(stages,1);assert.deepEqual(result.input.files,[{id:'new'},{id:'existing'}]);assert.deepEqual(result.input.variants[0].file,{id:'new'});
});
test('staged uploads use content hash and cache only tenant file IDs',async()=>{
  let uploads=0,created=0,cache;
  const api={gql:async(shop,query,variables)=>{
    if(query.includes('stagedUploadsCreate'))return {stagedUploadsCreate:{userErrors:[],stagedTargets:[{url:'https://storage.googleapis.com/upload',resourceUrl:'https://storage.googleapis.com/file',parameters:[]}]}};
    if(query.includes('fileCreate')){created++;assert.match(variables.files[0].filename,/^storeclone-[a-f0-9]{64}\.png$/);assert.equal(variables.files[0].duplicateResolutionMode,'RAISE_ERROR');return {fileCreate:{userErrors:[],files:[{id:'gid://shopify/MediaImage/1'}]}}}
    if(query.includes('FileState'))return {node:{id:'gid://shopify/MediaImage/1',fileStatus:'READY',image:{url:'https://cdn.shopify.com/file.png'}}};
    throw Error('Unexpected query');
  }};
  const opts={get:async()=>png,upload:async()=>{uploads++;return {ok:true}},cacheGet:()=>cache,cacheSet:(_hash,id)=>{cache=id},wait:async()=>{}};
  const first=await stagedImage(api,'shop',{originalSource:'https://images.example.com/a.png'},opts);
  const second=await stagedImage(api,'shop',{originalSource:'https://images.example.com/b.png'},opts);
  assert.equal(first.hash,second.hash);assert.equal(second.reused,true);assert.equal(uploads,1);assert.equal(created,1);
});
