import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {executeAdditional,scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {wordPressMediaFiles} from '../shopify-hosted/extensions/app-home/src/media.js';

const origin='https://source.example.com';
const conn={url:origin};
const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
const sourceUrl=origin+'/wp-content/uploads/photo.gif';
const staged='https://storage.example.com/image-stage';
const resource=staged+'/temporary-object';
const original='https://storage.example.net/original?signature=temporary';
const id='gid://shopify/MediaImage/44';
const approved=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const different=Buffer.from(approved);
different[14]=64;
const page=nodes=>({nodes,pageInfo:{hasNextPage:false}});
const attachment={id:71,media_type:'image',mime_type:'image/gif',source_url:sourceUrl,alt_text:'Approved photo'};

test('shared WordPress filename fallback batches lookups and rejects duplicate native IDs',async()=>{
 const inputs=Array.from({length:51},(_,i)=>({filename:`storeclone-${i}.gif`,originalSource:`${origin}/images/photo-${i}.gif`,contentType:'IMAGE'}));
 const sizes=[];
 const lookup=async(_document,variables)=>{
  const names=variables.q.split(' OR ').map(value=>JSON.parse(value.slice('filename:'.length)));
  sizes.push(names.length);
  return {files:page(names.filter(name=>name.startsWith('photo-')).map(name=>({
   id:`gid://shopify/MediaImage/${Number(name.slice(6,-4))+1}`,image:{url:`https://cdn.shopify.com/files/${name}`},
  })))};
 };
 const matches=await wordPressMediaFiles(lookup,inputs);
 assert.deepEqual(sizes,[50,1,50,1]);
 assert.ok(matches.every(({filename,nodes},i)=>filename===`photo-${i}.gif`&&nodes.length===1));
 const duplicate={id,image:{url:'https://cdn.shopify.com/files/storeclone-0.gif'}};
 await assert.rejects(wordPressMediaFiles(async()=>({files:page([duplicate,duplicate])}),inputs.slice(0,1)),/ambiguous/);
});

function fixture({legacy=false,blocked=false,destinationBlocked=false,mutateAfterStage=false}={}){
 const events=[];
 let sourceBytes=approved,nativeBytes=legacy?approved:null,nativeName=legacy?'photo.gif':'',lock=null,digest=0;
 const native=()=>({id,fileStatus:'READY',alt:attachment.alt_text,image:{url:'https://cdn.shopify.com/files/'+nativeName},
  imageOriginalSource:{url:original,fileSize:nativeBytes.length}});
 const fetcher=async(url,options)=>{
  if(new URL(url).pathname.endsWith('/wp-json/wp/v2/media')){
   return Response.json([attachment],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  }
  if(url===sourceUrl||url===original){
   events.push(url===sourceUrl?'read source':'read original');
   assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
   assert.equal(options.cache,'no-store');assert.equal(options.mode,'cors');
   if(url===sourceUrl?blocked:destinationBlocked)throw TypeError('Cross-origin read blocked: '+url);
   return new Response(url===sourceUrl?sourceBytes:nativeBytes,{headers:{'Content-Type':'image/gif'}});
  }
  assert.equal(url,staged);
  assert.equal(options.method,'POST');assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
  assert.equal(options.body.get('key'),'signed-key');
  const file=options.body.get('file');
  assert.match(file.name,/^storeclone-[a-f0-9]{32}\.gif$/);
  assert.equal(file.type,'image/gif');
  nativeBytes=Buffer.from(await file.arrayBuffer());
  assert.deepEqual(nativeBytes,approved);
  events.push('upload');
  return new Response(null,{status:204});
 };
 const query=async(document,variables)=>{
  if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'read_files'},{handle:'write_files'}]}};
  if(document.startsWith('query WooMediaLookup')){
   const name=JSON.parse(variables.q.slice('filename:'.length));
   events.push('lookup '+name);
   return {files:page(name===nativeName?[native()]:[])};
  }
  if(document.startsWith('query ReadAppField'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:lock}};
  if(document.startsWith('mutation WriteAppField')){
   assert.equal(variables.fields[0].compareDigest,lock?.compareDigest??null);
   lock={value:variables.fields[0].value,compareDigest:String(++digest)};
   return {metafieldsSet:{metafields:[lock],userErrors:[]}};
  }
  if(document.startsWith('mutation StoreCloneStageVideo')){
   const [input]=variables.input;
   assert.equal(JSON.parse(lock.value).pending.entity,'media');
   assert.deepEqual(input,{filename:input.filename,mimeType:'image/gif',fileSize:String(approved.length),resource:'IMAGE',httpMethod:'POST'});
   events.push('stage');
   if(mutateAfterStage)sourceBytes=different;
   return {stagedUploadsCreate:{stagedTargets:[{url:staged,resourceUrl:resource,parameters:[{name:'key',value:'signed-key'}]}],userErrors:[]}};
  }
  if(document.startsWith('mutation StoreCloneSharedImage')){
   assert.ok(nativeBytes);
   const [input]=variables.files;
   assert.deepEqual(input,{filename:input.filename,originalSource:resource,contentType:'IMAGE',alt:attachment.alt_text,duplicateResolutionMode:'RAISE_ERROR'});
   nativeName=input.filename;
   events.push('create file');
   const {imageOriginalSource:_,...ready}=native();
   return {fileCreate:{files:[ready],userErrors:[]}};
  }
  if(document.startsWith('query StoreCloneSharedImageStatus')){
   assert.equal(variables.id,id);
   return {node:native()};
  }
  assert.fail(document.split(/[({]/)[0]);
 };
 return {events,scan:()=>scanAdditional(conn,{entity:'media',authorized:true,crossCheck:true},query,fetcher),
  run:plan=>executeAdditional(plan,{confirmed:true,query,fetcher,sourceConnection:conn}),
  changeSource:(bytes=different)=>{sourceBytes=bytes;},changeNative:()=>{nativeBytes=different;},get lock(){return lock&&JSON.parse(lock.value);}};
}

test('fresh WordPress images stage only the bytes approved in preview and verify the native original',async()=>{
 const m=fixture({mutateAfterStage:true}),plan=await m.scan();
 assert.equal(plan.records[0].issue,undefined);
 assert.equal(plan.records[0].payload.imageHash,createHash('sha256').update(approved).digest('hex'));
 assert.deepEqual(m.events.filter(event=>!event.startsWith('lookup')),['read source']);
 assert.deepEqual(await m.run(plan),[{position:1,status:'created',id}]);
 assert.deepEqual(m.events.filter(event=>!event.startsWith('lookup')),['read source','read source','stage','upload','create file','read original']);
 assert.equal(m.lock.pending,null);
 m.changeSource(approved);
 const replay=await m.scan();
 assert.equal(replay.records[0].skip,true);
 assert.deepEqual(await m.run(replay),[{position:1,status:'skipped'}]);
 assert.equal(m.events.filter(event=>event==='create file').length,1);
});

test('same-URL WordPress replacement or unreadable bytes prevent a fresh image upload',async()=>{
 const m=fixture(),plan=await m.scan();
 m.changeSource();
 assert.equal((await m.run(plan))[0].status,'review');
 assert.equal(m.lock.pending,null);
 assert.deepEqual(m.events.filter(event=>!event.startsWith('lookup')),['read source','read source']);
 const blocked=fixture({blocked:true}),preview=await blocked.scan();
 assert.match(preview.records[0].issue,/review media/i);
 assert.equal((await blocked.run(preview))[0].status,'review');
 assert.deepEqual(blocked.events,['read source']);
});

test('a legacy original filename only reuses proven bytes and never triggers a new upload',async t=>{
 for(const matches of [true,false])await t.test(matches?'same bytes':'different bytes',async()=>{
  const m=fixture({legacy:true});
  if(!matches)m.changeSource();
  const plan=await m.scan();
  assert.ok(m.events.includes('read original'));
  assert.equal(plan.records[0].skip===true,matches);
  assert.equal((await m.run(plan))[0].status,matches?'skipped':'review');
  assert.doesNotMatch(m.events.join('|'),/stage|upload|create file/);
 });
});

test('holds a legacy file if both originals change after preview, even when their new bytes match',async()=>{
 const m=fixture({legacy:true}),plan=await m.scan();
 assert.equal(plan.records[0].skip,true);
 m.changeSource();m.changeNative();
 assert.equal((await m.run(plan))[0].status,'review');
 assert.equal((await m.scan()).records[0].skip,true);
 assert.doesNotMatch(m.events.join('|'),/stage|upload|create file/);
});

test('retains the unique native file for review when Shopify cannot verify its original',async()=>{
 const m=fixture({destinationBlocked:true}),plan=await m.scan();
 const [result]=await m.run(plan);
 assert.equal(result.status,'review');assert.equal(result.id,id);
 assert.match(result.reason,/review media/i);assert.doesNotMatch(JSON.stringify(result),/signature=temporary/);
 assert.equal(m.lock.pending,null);
 assert.equal((await m.run(await m.scan()))[0].status,'review');
 assert.equal(m.events.filter(event=>event==='create file').length,1);
});
