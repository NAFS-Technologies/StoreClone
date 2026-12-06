import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {mediaInput} from '../shopify-hosted/extensions/app-home/src/fidelity.js';
import {applyWordPressImageWitness,parseWordPressImageWitnessCsv,previewWordPressImageWitness} from '../shopify-hosted/extensions/wordpress-image-witness/src/wordpress-image-witness.js';

const origin='https://images.example.com';
const shop={myshopifyDomain:'image-witness.myshopify.com',currencyCode:'BDT'};
const appId='gid://shopify/AppInstallation/91';
const shopifyId='gid://shopify/MediaImage/151';
const original='https://storage.example.net/original?signature=private-token';
const stage='https://storage.example.net/upload',resource='https://storage.example.net/staged-resource';
const bytes=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const other=Buffer.from(bytes.map((value,i)=>i===14?64:value));
const hash=value=>createHash('sha256').update(value).digest('hex');
const entry=(id=71)=>({id,status:'inherit',media_type:'image',mime_type:'image/gif',
 source_url:origin+'/wp-content/uploads/photo-'+id+'.gif',alt_text:'Approved image',
 modified_gmt:'2025-03-01T12:00:00',media_details:{filesize:bytes.length}});
const witness=(row=entry(),content=bytes)=>[row.id,row.source_url,content.length,hash(content)].join(',');
const csv=(...rows)=>'id,url,bytes,sha256\n'+rows.join('\n');
const createResult={fileCreate:{files:[{id:shopifyId,fileStatus:'READY',alt:'Approved image'}],userErrors:[]}};

function fixture(){
 const source=entry(), sources=[source],events=[],calls=[],files=new Map(),fields=new Map(),writes=[];
 let sourceStatus=200,target=shop,owner=appId,native=bytes,lookupFault=false,originalBlocked=false,staged=null;
 const model={source,sources,events,calls,files,fields,writes};
 function file(name,id=shopifyId){
  return {id,fileStatus:'READY',updatedAt:'2025-12-04T00:00:00Z',alt:'Approved image',
   image:{url:'https://cdn.shopify.example/files/'+name},imageOriginalSource:{url:original,fileSize:native.length}};
 }
 const fetcher=async(url,init)=>{
  if(url===stage){
   assert.equal(init.method,'POST');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');
   assert.equal(init.body.get('key'),'approved-key');
   const upload=init.body.get('file');
   assert.match(upload.name,/^storeclone-[a-f0-9]{32}\.gif$/);
   assert.equal(upload.type,'image/gif');
   staged=Buffer.from(await upload.arrayBuffer());
   events.push('stage local bytes');
   await model.afterStage?.();
   return new Response(null,{status:model.stageStatus??204});
  }
  if(sources.some(row=>row.source_url===url)){
   events.push('raw source');
   return new Response(other,{status:model.rawStatus??206});
  }
  assert.equal(init.method,'GET');assert.equal(init.cache,'no-store');assert.equal(init.credentials,'omit');
  assert.equal(init.redirect,'error');assert.equal(init.mode,'cors');
  const parsed=new URL(url);
  const row=sources.find(row=>parsed.pathname==='/wp-json/wp/v2/media/'+row.id);
  if(row){
   assert.equal(parsed.origin,origin);assert.equal(parsed.searchParams.get('context'),'view');
   assert.ok(parsed.searchParams.get('_fields').includes('modified_gmt'));
   assert.equal(new Headers(init.headers).has('authorization'),false);
   events.push('wordpress metadata');
   return Response.json(row,{status:sourceStatus});
  }
  if(parsed.origin+parsed.pathname==='https://storage.example.net/original'){
   events.push('signed shopify original');
   if(originalBlocked)throw TypeError('CORS '+original);
   await model.afterOriginalRead?.();
   return new Response(model.originalBytesFor?.(parsed)??native,{headers:{'Content-Type':'image/gif'}});
  }
  assert.fail('Unexpected source bytes read or upload '+parsed.pathname);
 };
 const query=async(document,vars,options)=>{
  const op=/^(?:query|mutation) (\w+)/.exec(document)?.[1];
  calls.push(op);
  if(op==='HistoryPermissions')return {shop:target,currentAppInstallation:{id:owner,accessScopes:['read_files','write_files'].map(handle=>({handle}))}};
  if(op==='ReadAppField')return {currentAppInstallation:{id:owner,metafield:fields.get(vars.key)??null}};
  if(op==='WriteAppField'){
   const [field]=vars.fields;
   assert.equal(field.key,'history_pending_v1');
   assert.equal(field.ownerId,owner);
   assert.equal(field.compareDigest,fields.get(field.key)?.compareDigest??null);
   assert.doesNotMatch(field.value,/https|Approved image|private-token/);
   const compareDigest=String(calls.length);
   fields.set(field.key,{value:field.value,compareDigest});
   if(JSON.parse(field.value).pending)await model.afterClaim?.();
   return {metafieldsSet:{metafields:[{compareDigest}],userErrors:[]}};
  }
  if(op==='WooMediaLookup'){
   events.push('files search');
   const names=vars.q.split(' OR ').map(filter=>JSON.parse(filter.slice('filename:'.length)));
   return {files:{nodes:names.flatMap(name=>files.get(name)||[]),pageInfo:{hasNextPage:lookupFault}}};
  }
  if(op==='WordPressImageWitnessOriginal'||op==='StoreCloneSharedImageStatus'){
   const node=structuredClone([...files.values()].flat().find(candidate=>candidate.id===vars.id));
   if(op==='WordPressImageWitnessOriginal'&&node)model.onOriginalNode?.(node);
   return {node};
  }
  if(op==='StoreCloneStageVideo'){
   assert.equal(JSON.parse(fields.get('history_pending_v1').value).pending.entity,'media');
   assert.deepEqual(vars.input,[{filename:vars.input[0].filename,mimeType:'image/gif',fileSize:String(bytes.length),resource:'IMAGE',httpMethod:'POST'}]);
   return {stagedUploadsCreate:{stagedTargets:[{url:model.stageUrl??stage,resourceUrl:model.resourceUrl??resource,parameters:[{name:'key',value:'approved-key'}]}],userErrors:[]}};
  }
  if(op==='StoreCloneSharedImage'){
   events.push('file create');
   const [input]=vars.files;
   writes.push(input);
   assert.equal(JSON.parse(fields.get('history_pending_v1').value).pending.entity,'media');
   assert.deepEqual(options,{retryThrottles:false});
   assert.deepEqual(staged,bytes);
   assert.deepEqual(input,{filename:input.filename,originalSource:resource,contentType:'IMAGE',alt:'Approved image',duplicateResolutionMode:'RAISE_ERROR'});
   const created=file(input.filename);
   files.set(input.filename,[created]);
   if(model.afterCreate)await model.afterCreate(created);
   return {...createResult,fileCreate:{...createResult.fileCreate,files:[created]}};
  }
  assert.fail('Unexpected Shopify operation '+op);
 };
 return Object.assign(model,{
  file,query,fetcher,preview:(manifest=csv(witness(source)),files=[new Blob([bytes])])=>previewWordPressImageWitness(origin,manifest,{files,query,fetcher}),
  apply:(plan,options={})=>applyWordPressImageWitness(plan,{ids:[source.id],confirmed:true,query,fetcher,...options}),
  lock:()=>JSON.parse(fields.get('history_pending_v1')?.value??'null'),
  setStatus:value=>{sourceStatus=value;},setTarget:value=>{target=value;},setOwner:value=>{owner=value;},
  changeBytes:()=>{native=other;},blockOriginal:()=>{originalBlocked=true;},paginate:()=>{lookupFault=true;},
 });
}

test('parses only bounded positive exact CSV tuples and rejects duplicate identity, path or digest',()=>{
 const a=entry(),b=entry(72);
 assert.deepEqual(parseWordPressImageWitnessCsv(csv(witness(a))),[{id:a.id,url:a.source_url,bytes:bytes.length,sha256:hash(bytes)}]);
 assert.deepEqual(parseWordPressImageWitnessCsv(csv(witness({...a,source_url:'"'+origin+'/image,safe.gif"'}))).map(row=>row.url),[origin+'/image,safe.gif']);
 for(const text of [
  'wrong,url,bytes,sha256\n'+witness(a),csv(witness(a),witness({...b,id:a.id},other)),
  csv(witness(a),witness({...b,source_url:a.source_url},other)),csv(witness(a),witness(b)),
  csv(witness({...a,id:0})),csv(witness({...a,source_url:a.source_url+'?token=1'})),
  csv(witness(a).replace(hash(bytes),'invalid')),csv(witness(a).replace(','+bytes.length+',',',20000001,')),
  csv(...Array.from({length:26},(_,i)=>witness(entry(i+1),Buffer.from('bytes'+i)))),
 ])assert.throws(()=>parseWordPressImageWitnessCsv(text),/CSV|distinct|duplicate|URL/i);
});

test('uses a unique signed exact native original with public metadata and no source original browser request',async()=>{
 const m=fixture(),file=m.file('photo-71.gif');
 m.files.set('photo-71.gif',[file]);
 const preview=await m.preview(undefined,[]);
 assert.deepEqual(preview.counts,{ready:0,alreadyPresent:1,held:0});
 assert.equal(preview.rows[0].shopifyId,shopifyId);
 assert.match(preview.aliasCoverage,/filename/i);
 assert.deepEqual(m.events,['wordpress metadata','files search','signed shopify original','files search']);
 assert.doesNotMatch(JSON.stringify(preview),/signature=private|storage\.example/);
 assert.ok(!m.calls.includes('WriteAppField'));
 await assert.rejects(m.apply(preview),/ready/i);
});

test('holds ambiguous, renamed alias, unrelated bytes, incomplete lookup or unavailable original',async t=>{
 for(const [name,edit] of [
  ['ambiguous generated and original names',async m=>{
   const {filename}=await mediaInput(m.source,origin);
   m.files.set(filename,[m.file(filename)]);
   m.files.set('photo-71.gif',[m.file('photo-71.gif','gid://shopify/MediaImage/152')]);
  }],
  ['known original alias',m=>{
   m.source.media_details.original_image='alternate.gif';
   m.files.set('alternate.gif',[m.file('alternate.gif')]);
  }],
  ['different bytes of equal size',m=>{m.files.set('photo-71.gif',[m.file('photo-71.gif')]);m.changeBytes();}],
  ['different original size',m=>{const file=m.file('photo-71.gif');file.imageOriginalSource.fileSize--;m.files.set('photo-71.gif',[file]);}],
  ['signed original CORS unavailable',m=>{m.files.set('photo-71.gif',[m.file('photo-71.gif')]);m.blockOriginal();}],
  ['metadata lookup paginates',m=>m.paginate()],
 ])await t.test(name,async()=>{
  const m=fixture();await edit(m);
  assert.equal((await m.preview()).rows[0].status,'held');
  assert.equal(m.writes.length,0);
  assert.ok(!m.calls.includes('WriteAppField'));
 });
});

test('public metadata mismatches and private items hold before any Shopify Files lookup',async t=>{
 for(const [name,edit] of [
  ['HTTP 403',m=>m.setStatus(403)],
  ['private',m=>{m.source.status='private';}],
  ['different URL',m=>{m.source.source_url=origin+'/changed.gif';}],
  ['invalid modification',m=>{m.source.modified_gmt='bad';}],
  ['invalid calendar modification',m=>{m.source.modified_gmt='2025-02-31T12:00:00';}],
  ['mismatched WordPress file size',m=>{m.source.media_details.filesize--; }],
  ['unsupported video',m=>{m.source.media_type='file';m.source.mime_type='video/mp4';}],
 ])await t.test(name,async()=>{
  const m=fixture(),manifest=csv(witness(m.source));edit(m);
  assert.equal((await m.preview(manifest)).rows[0].status,'held');
  assert.ok(!m.calls.includes('WooMediaLookup'));
 });
});

test('staged local image create verifies the returned GID and exact signed original before claim release',async()=>{
 const m=fixture(),plan=await m.preview(),progress=[];
 m.rawStatus=308;
 assert.equal(plan.rows[0].status,'ready');
 assert.ok(!m.calls.includes('WriteAppField'));
 await assert.rejects(m.apply(structuredClone(plan)),/preview/i);
 const result=await m.apply(plan,{progress:(done,total)=>progress.push([done,total])});
 assert.deepEqual(result.results,[{id:m.source.id,status:'created',shopifyId}]);
 assert.deepEqual(progress,[[1,1]]);
 assert.equal(m.writes.length,1);
 assert.ok(m.events.indexOf('stage local bytes')<m.events.indexOf('file create'));
 assert.ok(m.events.indexOf('file create')<m.events.indexOf('signed shopify original'));
 assert.ok(!m.events.includes('raw source'));
 assert.equal(m.lock().pending,null);
 assert.equal(m.lock().recent.length,1);
 const replay=await m.preview();
 assert.deepEqual(replay.counts,{ready:0,alreadyPresent:1,held:0});
 await assert.rejects(m.apply(replay),/ready/i);
 assert.equal(m.writes.length,1);
});

test('drift under claim clears the unattempted claim and a late exact byte match skips',async t=>{
 for(const state of ['source drift','late conflict','late verified match'])await t.test(state,async()=>{
  const m=fixture(),plan=await m.preview();
  m.afterClaim=()=>{
   if(state==='source drift')m.source.modified_gmt='2025-03-02T12:00:00';
   else{
    m.files.set('photo-71.gif',[m.file('photo-71.gif')]);
    if(state==='late conflict')m.changeBytes();
   }
  };
  const result=await m.apply(plan);
  assert.equal(result.results[0].status,state==='late verified match'?'already_present':'held');
  assert.equal(m.writes.length,0);
  assert.equal(m.lock().pending,null);
 });
});

test('keeps the pending claim after uncertain submission, wrong original bytes or unreadable signed original',async t=>{
 for(const state of ['lost response','wrong original bytes','original unreadable'])await t.test(state,async()=>{
  const m=fixture(),plan=await m.preview();
  m.afterCreate=()=>{
   if(state==='lost response')throw Error('response lost');
   if(state==='wrong original bytes')m.changeBytes();
   if(state==='original unreadable')m.blockOriginal();
  };
  assert.equal((await m.apply(plan)).results[0].status,'held');
  assert.ok(m.lock().pending);
  assert.equal(m.writes.length,1);
  assert.doesNotMatch(JSON.stringify(m.lock()),/storage\.example|private-token/);
  await assert.rejects(m.apply(plan),/preview/i);
  assert.equal(m.writes.length,1);
 });
});

test('guards pre-existing writes and exact bound Shopify destination before any claim',async t=>{
 for(const state of ['catalog run','other shop','other app installation','pending history'])await t.test(state,async()=>{
  const m=fixture(),plan=await m.preview();
  if(state==='catalog run')m.fields.set('workspace_v1',{compareDigest:'run',value:JSON.stringify({version:1,presets:[],history:[],blocked:[],
   active:{rows:[{kind:'product',state:'pending',handle:'example'}]}})});
  if(state==='other shop')m.setTarget({...shop,myshopifyDomain:'changed.myshopify.com'});
  if(state==='other app installation')m.setOwner('gid://shopify/AppInstallation/92');
  if(state==='pending history')m.fields.set('history_pending_v1',{compareDigest:'pending',value:JSON.stringify({
   pending:{entity:'media',token:'a'.repeat(64)}})});
  await assert.rejects(m.apply(plan),/preview|active migration|previous pending/i);
  assert.ok(!m.calls.includes('WriteAppField'));
  assert.equal(m.writes.length,0);
 });
});

test('uncertain selected image stops intact remaining approved images',async()=>{
 const m=fixture(),second=entry(72);
 m.sources.push(second);
 const preview=await m.preview(csv(witness(m.source),witness(second,other)),[new Blob([bytes]),new Blob([other])]);
 assert.deepEqual(preview.counts,{ready:2,alreadyPresent:0,held:0});
 m.afterCreate=()=>{throw Error('lost commit response');};
 const report=await m.apply(preview,{ids:[71,72]});
 assert.deepEqual(report.results.map(({id,status})=>[id,status]),[[71,'held'],[72,'not_attempted']]);
 assert.equal(m.writes.length,1);
 assert.ok(m.lock().pending);
});

test('missing Shopify images require a matching local Blob even when the public witness is valid',async t=>{
 for(const [label,files] of [
  ['no local image',[]],['equal-size different bytes',[new Blob([other])]],['wrong size',[new Blob([bytes.subarray(1)])]],
 ])await t.test(label,async()=>{
  const m=fixture(),plan=await m.preview(undefined,files);
  assert.equal(plan.rows[0].status,'held');
  assert.match(plan.rows[0].reason,/local|approved/i);
  await assert.rejects(m.apply(plan),/ready/i);
  assert.ok(!m.calls.includes('WriteAppField'));
  assert.equal(m.writes.length,0);
 });
});

test('holds if the by-ID original disappears, changes bytes, or loses final filename visibility',async t=>{
 for(const state of ['original missing at exact ID','changed original path','changed same-path object','rotated signatures','final closed lookup'])await t.test(state,async()=>{
  const m=fixture(),plan=await m.preview();
  let reads=0;
  m.onOriginalNode=node=>{
   reads++;
   if(state==='original missing at exact ID')delete node.imageOriginalSource;
   if(state==='changed original path'&&reads===2)node.imageOriginalSource.url='https://storage.example.net/other?signature=private-token';
   if(state==='changed same-path object'&&reads===2)node.imageOriginalSource.url=original+'&generation=changed';
   if(state==='rotated signatures')node.imageOriginalSource.url=original.replace('private-token','private-token'+reads);
  };
  m.originalBytesFor=url=>url.searchParams.has('generation')?other:undefined;
  if(state==='final closed lookup')m.afterOriginalRead=()=>m.paginate();
  const result=await m.apply(plan);
  assert.equal(result.results[0].status,state==='rotated signatures'?'created':'held');
  assert.equal(m.writes.length,1);
  assert.equal(Boolean(m.lock().pending),state!=='rotated signatures');
 });
});

test('a claim replaced during staging stops the batch before file creation and leaves the replacement intact',async()=>{
 const m=fixture(),plan=await m.preview();
 const replacement={compareDigest:'other-claim',value:JSON.stringify({pending:{entity:'media',token:'b'.repeat(64),started:Date.now()}})};
 m.afterStage=()=>m.fields.set('history_pending_v1',replacement);
 const result=await m.apply(plan);
 assert.equal(result.results[0].status,'held');
 assert.equal(m.writes.length,0);
 assert.equal(m.calls.filter(operation=>operation==='WriteAppField').length,1);
 assert.deepEqual(m.fields.get('history_pending_v1'),replacement);
});

test('failed staging or a new destination conflict after stage releases an unattempted Files claim',async t=>{
 for(const failure of ['stage denied','late existing conflict','late WordPress change'])await t.test(failure,async()=>{
  const m=fixture(),plan=await m.preview();
  if(failure==='stage denied')m.stageStatus=403;
  if(failure==='late existing conflict')m.afterStage=()=>{m.files.set('photo-71.gif',[m.file('photo-71.gif')]);m.changeBytes();};
  if(failure==='late WordPress change')m.afterStage=()=>{m.source.modified_gmt='2025-03-02T12:00:00';};
  assert.equal((await m.apply(plan)).results[0].status,'held');
  assert.ok(m.events.includes('stage local bytes'));
  assert.equal(m.writes.length,0);
  assert.equal(m.lock().pending,null);
 });
});

test('rejects any stage request or staged resource that points back to the public WordPress origin',async()=>{
 for(const key of ['stageUrl','resourceUrl']){
  const m=fixture(),plan=await m.preview();
  m[key]=m.source.source_url;
  assert.equal((await m.apply(plan)).results[0].status,'held');
  assert.equal(m.writes.length,0);
  assert.ok(!m.events.includes('raw source'));
  assert.equal(m.lock().pending,null);
 }
});
