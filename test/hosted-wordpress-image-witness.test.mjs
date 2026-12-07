import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {mediaInput} from '../shopify-hosted/extensions/app-home/src/fidelity.js';
import {applyWordPressImageWitness,parseWordPressImageWitnessCsv,previewWordPressImageWitness} from '../shopify-hosted/extensions/wordpress-image-witness/src/wordpress-image-witness.js';
import {searchWordPressImageSizes} from '../shopify-hosted/extensions/wordpress-image-witness/src/wordpress-image-size-search.js';

const origin='https://images.example.com';
const shop={myshopifyDomain:'image-witness.myshopify.com',currencyCode:'BDT'};
const appId='gid://shopify/AppInstallation/91';
const shopifyId='gid://shopify/MediaImage/151',videoId='gid://shopify/Video/151';
const original='https://storage.example.net/original?signature=private-token';
const stage='https://storage.example.net/upload',resource='https://storage.example.net/staged-resource';
const bytes=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const other=Buffer.from(bytes.map((value,i)=>i===14?64:value));
const videoBytes=Buffer.from(bytes.map((value,i)=>i===14?82:value));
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
 const model={source,sources,events,calls,files,fields,writes,sizeCalls:[],approvedBytes:bytes};
 function file(name,id=name.endsWith('.mp4')?videoId:shopifyId){
  const common={id,fileStatus:'READY',updatedAt:'2025-12-04T00:00:00Z',alt:source.alt_text};
  if(id.includes('/Video/'))return {...common,filename:name,status:'READY',
   originalSource:{url:original,fileSize:native.length,mimeType:'video/mp4'},
   sources:[{url:'https://cdn.shopify.example/rendition.mp4',mimeType:'video/mp4'}]};
  return {...common,image:{url:'https://cdn.shopify.example/files/'+name},imageOriginalSource:{url:original,fileSize:native.length}};
 }
 const fetcher=async(url,init)=>{
  if(url===stage){
   assert.equal(init.method,'POST');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');
   assert.equal(init.body.get('key'),'approved-key');
   const upload=init.body.get('file');
   assert.match(upload.name,/^storeclone-[a-f0-9]{32}\.(gif|mp4)$/);
   assert.equal(upload.type,source.mime_type);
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
   assert.equal(parsed.origin,model.apiOrigin??origin);assert.equal(parsed.searchParams.get('context'),'view');
   assert.ok(parsed.searchParams.get('_fields').includes('modified_gmt'));
   assert.equal(new Headers(init.headers).has('authorization'),false);
   events.push('wordpress metadata');
   return Response.json(row,{status:sourceStatus});
  }
  if(parsed.origin+parsed.pathname==='https://storage.example.net/original'){
   events.push('signed shopify original');
   if(originalBlocked)throw TypeError('CORS '+original);
   await model.afterOriginalRead?.();
   return new Response(model.originalBytesFor?.(parsed)??native,{headers:{'Content-Type':source.mime_type}});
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
   if(op==='WordPressImageWitnessOriginal'){
    assert.match(document,/\.\.\. on File\{updatedAt fileStatus alt\}/);
    assert.match(document,/\.\.\. on Video\{filename status originalSource\{url fileSize mimeType\}/);
   }
   const node=structuredClone([...files.values()].flat().find(candidate=>candidate.id===vars.id));
   if(op==='WordPressImageWitnessOriginal'&&node)model.onOriginalNode?.(node);
   return {node};
  }
  if(op==='StoreCloneStageVideo'){
   assert.equal(JSON.parse(fields.get('history_pending_v1').value).pending.entity,'media');
   assert.deepEqual(vars.input,[{filename:vars.input[0].filename,mimeType:source.mime_type,fileSize:String(model.approvedBytes.length),
    resource:source.media_type==='file'?'VIDEO':'IMAGE',httpMethod:'POST'}]);
   return {stagedUploadsCreate:{stagedTargets:[{url:model.stageUrl??stage,resourceUrl:model.resourceUrl??resource,parameters:[{name:'key',value:'approved-key'}]}],userErrors:[]}};
  }
  if(op==='StoreCloneSharedImage'){
   events.push('file create');
   const [input]=vars.files;
   writes.push(input);
   assert.equal(JSON.parse(fields.get('history_pending_v1').value).pending.entity,'media');
   assert.deepEqual(options,{retryThrottles:false});
   assert.deepEqual(staged,model.approvedBytes);
   assert.deepEqual(input,{filename:input.filename,originalSource:resource,
    contentType:source.media_type==='file'?'VIDEO':'IMAGE',alt:source.alt_text,duplicateResolutionMode:'RAISE_ERROR'});
   const created=file(input.filename);
   files.set(input.filename,[created]);
   if(model.afterCreate)await model.afterCreate(created);
   return {...createResult,fileCreate:{...createResult.fileCreate,files:[created]}};
  }
  assert.fail('Unexpected Shopify operation '+op);
 };
 const search=async(document,{filter,after,first,reverse})=>{
  assert.match(document,/^query WordPressImageWitnessSizeFiles/);
  const parsed=filter===null?null:/^original_upload_size:(\d+)(?: AND id:(\d+))?$/.exec(filter);
  assert.equal(reverse,filter===null);
  assert.ok(filter===null||parsed);
  const size=parsed&&Number(parsed[1]),id=parsed?.[2];
  const offset=after?Number(after):0;
  const all=[...files.values()].flat().filter(row=>(!id||row.id.endsWith('/'+id))&&
    (size===null||model.ignoreSize||(row.imageOriginalSource??row.originalSource)?.fileSize===size))
   .sort((a,b)=>Number(a.id.split('/').at(-1))-Number(b.id.split('/').at(-1)));
  if(reverse)all.reverse();
  const nodes=all.slice(offset,offset+first).map(row=>({...row,__typename:row.id.split('/').at(-2)}));
  const end=offset+nodes.length;
  const response={data:{shop:target,files:{nodes,pageInfo:{hasNextPage:end<all.length,endCursor:nodes.length?String(end):null}}}};
  if(parsed&&!model.omitDiagnostics){
   const sizeTerm={field:'original_upload_size',match_all:String(size)};
   response.extensions={search:[{path:['files'],query:filter,parsed:id?{and:[sizeTerm,{field:'id',match_all:id}]}:sizeTerm}]};
  }
  model.sizeCalls.push(filter);
  return model.sizeReply?.(response,{filter,after,first,size,id})??response;
 };
 return Object.assign(model,{
  file,query,fetcher,search,preview:(manifest=csv(witness(source,model.approvedBytes)),files=[new Blob([model.approvedBytes])])=>previewWordPressImageWitness(origin,manifest,{files,query,fetcher,search}),
  apply:(plan,options={})=>applyWordPressImageWitness(plan,{ids:[source.id],confirmed:true,query,fetcher,search,...options}),
  lock:()=>JSON.parse(fields.get('history_pending_v1')?.value??'null'),
  setStatus:value=>{sourceStatus=value;},setTarget:value=>{target=value;},setOwner:value=>{owner=value;},
  changeBytes:()=>{native=other;},setOriginal:value=>{native=value;},blockOriginal:()=>{originalBlocked=true;},paginate:()=>{lookupFault=true;},
 });
}

test('uses the saved API host for attachment metadata without changing the witness or approving a stale route',async()=>{
 const m=fixture(),apiUrl='https://legacy.images.example.com';
 m.apiOrigin=apiUrl;
 m.fields.set('woo_api_route_v1',{value:JSON.stringify({route:{canonicalUrl:origin,apiUrl}}),compareDigest:'routed'});
 const plan=await m.preview();
 assert.equal(plan.origin,origin);
 assert.equal(plan.rows[0].url,m.source.source_url);
 assert.equal(plan.counts.ready,1);
 m.fields.delete('woo_api_route_v1');
 await assert.rejects(m.apply(plan),/current WordPress media preview/);
 assert.ok(!m.calls.includes('WriteAppField'));
 m.fields.set('woo_api_route_v1',{value:JSON.stringify({route:{canonicalUrl:origin,apiUrl}}),compareDigest:'routed-again'});
 assert.equal((await m.apply(await m.preview())).counts.created,1);
 assert.ok(!m.events.includes('raw source'));
});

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
  ['video MIME with a GIF path',m=>{m.source.media_type='file';m.source.mime_type='video/mp4';}],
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

test('an original-byte match under a renamed Shopify filename holds the missing image',async()=>{
 const m=fixture();
 m.files.set('renamed.gif',[m.file('renamed.gif','gid://shopify/MediaImage/152')]);
 const preview=await m.preview();
 assert.equal(preview.rows[0].status,'held');
 assert.match(preview.rows[0].reason,/same bytes|duplicates?|different name/i);
 assert.equal(m.writes.length,0);
 assert.ok(!m.calls.includes('WriteAppField'));
});

test('a same-size decoy under an unrelated name does not block the sole exact new owner',async()=>{
 const m=fixture(),decoy=m.file('unrelated.gif','gid://shopify/MediaImage/152');
 decoy.imageOriginalSource.url=original+'&decoy=1';
 m.originalBytesFor=url=>url.searchParams.has('decoy')?other:bytes;
 m.files.set('unrelated.gif',[decoy]);
 const plan=await m.preview();
 assert.equal(plan.rows[0].status,'ready');
 assert.deepEqual((await m.apply(plan)).results,[{id:71,status:'created',shopifyId}]);
 assert.equal(m.writes.length,1);
 assert.equal(m.lock().pending,null);
});

test('a present exact-size diagnostic must be valid and warning-free',async t=>{
 for(const [name,edit] of [
  ['ignored filter',response=>{response.extensions.search[0].parsed={field:'default',match_all:String(bytes.length)};}],
  ['warning',response=>{response.extensions.search[0].warnings=[{field:'original_upload_size',message:'Invalid search field'}];}],
  ['opaque same-size file',response=>{response.data.files.nodes=[{id:'gid://shopify/GenericFile/7',__typename:'GenericFile'}];}],
  ['mismatched exact size',response=>{response.data.files.nodes=[{...fixture().file('wrong.gif'),__typename:'MediaImage',imageOriginalSource:{url:original,fileSize:bytes.length-1}}];}],
  ['unproven page',response=>{response.data.files.pageInfo.hasNextPage=true;}],
  ['different shop',response=>{response.data.shop={myshopifyDomain:'not-this-shop.myshopify.com'};}],
 ])await t.test(name,async()=>{
  const m=fixture();
  m.sizeReply=response=>{edit(response);return response;};
  const plan=await m.preview();
  assert.equal(plan.rows[0].status,'held');
  assert.ok(!m.calls.includes('WriteAppField'));
 });
});

test('a named verified original can still be previewed read-only without size diagnostics',async()=>{
 const m=fixture();
 m.files.set('photo-71.gif',[m.file('photo-71.gif')]);
 m.sizeReply=response=>{delete response.extensions;return response;};
 const preview=await m.preview(undefined,[]);
 assert.equal(preview.rows[0].status,'already_present');
 assert.equal(preview.rows[0].shopifyId,shopifyId);
 assert.ok(!m.calls.includes('WriteAppField'));
});

test('a renamed matching original appearing before or after fileCreate holds the appropriate claim',async t=>{
 for(const phase of ['after staging','after creation'])await t.test(phase,async()=>{
  const m=fixture(),plan=await m.preview();
  const addAlias=()=>m.files.set('renamed.gif',[m.file('renamed.gif','gid://shopify/MediaImage/152')]);
  if(phase==='after staging')m.afterStage=addAlias;
  else m.afterCreate=addAlias;
  const [result]=(await m.apply(plan)).results;
  assert.equal(result.status,'held');
  assert.equal(m.writes.length,phase==='after creation'?1:0);
  assert.equal(Boolean(m.lock().pending),phase==='after creation');
 });
});

test('checks complete pages of same-size decoys and holds repeated cursors',async t=>{
 for(const repeated of [false,true])await t.test(repeated?'repeated page cursor':'two complete pages',async()=>{
  const m=fixture(),seen=[];
  for(let i=0;i<(repeated?51:26);i++){
   const name='decoy-'+i+'.gif';
   m.files.set(name,[m.file(name,'gid://shopify/MediaImage/'+(200+i))]);
  }
  m.originalBytesFor=()=>other;
  m.sizeReply=(response,{after})=>{
   seen.push(after);
   if(repeated&&after==='25')response.data.files.pageInfo.endCursor=after;
   return response;
  };
  const plan=await m.preview();
  assert.equal(plan.rows[0].status,repeated?'held':'ready');
  assert.deepEqual(seen,repeated?[null,'25']:[null,'25',null,'25']);
 });
});

test('can wait for new Files visibility by reading the exact index without retrying creation',async()=>{
 const m=fixture(),plan=await m.preview();
 let delayed=0;
 m.sizeReply=response=>{
  if(m.writes.length&&delayed++===0)response.data.files={nodes:[],pageInfo:{hasNextPage:false,endCursor:null}};
  return response;
 };
 const result=await m.apply(plan);
 assert.deepEqual(result.results,[{id:71,status:'created',shopifyId}]);
 assert.ok(delayed>=3);
 assert.equal(m.writes.length,1);
 assert.equal(m.lock().pending,null);
});

test('a missing row without a local file reports unavailable calibration first',async()=>{
 const m=fixture();
 m.omitDiagnostics=true;
 const opaque=m.file('opaque.bin','gid://shopify/GenericFile/401');
 opaque.imageOriginalSource.fileSize=bytes.length+20;
 m.files.set('opaque.bin',[opaque]);
 const plan=await m.preview(undefined,[]);
 assert.equal(plan.rows[0].status,'held');
 assert.match(plan.rows[0].reason,/calibrat/i);
});

test('late missing size diagnostics cannot hide a previously observed renamed copy',async()=>{
 const m=fixture();
 m.files.set('photo-71.gif',[m.file('photo-71.gif')]);
 m.files.set('renamed.gif',[m.file('renamed.gif','gid://shopify/MediaImage/152')]);
 let reads=0;
 m.sizeReply=response=>{if(++reads===2)delete response.extensions;return response;};
 const preview=await m.preview(undefined,[]);
 assert.equal(preview.rows[0].status,'held');
 assert.ok(!m.calls.includes('WriteAppField'));
});

test('the dedicated standard Direct transport retains optional raw search diagnostics',async t=>{
 const response={data:{files:{nodes:[]}},extensions:{search:[{path:['files'],parsed:{field:'original_upload_size',match_all:'479'}}]}};
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,'shopify:admin/api/2026-10/graphql.json');
  assert.equal(options.method,'POST');
  assert.equal(new Headers(options.headers).get('Shopify-Search-Query-Debug'),null);
  assert.deepEqual(JSON.parse(options.body),{query:'query Fixture{shop{id}}',variables:{filter:'original_upload_size:479'}});
  return Response.json(response);
 });
 assert.deepEqual(await searchWordPressImageSizes('query Fixture{shop{id}}',{filter:'original_upload_size:479'}),response);
});

test('an apply with omitted diagnostics must recalibrate and stop when the size filter is ignored',async()=>{
 const m=fixture();
 addAnchor(m);
 m.omitDiagnostics=true;
 const plan=await m.preview();
 assert.equal(plan.rows[0].status,'ready');
 m.ignoreSize=true;
 const result=await m.apply(plan);
 assert.equal(result.results[0].status,'held');
 assert.match(result.results[0].reason,/exact-size Files search/);
 assert.ok(!m.events.includes('stage local bytes'));
 assert.equal(m.writes.length,0);
 assert.equal(m.lock().pending,null);
});

test('a named verified original with a second exact byte owner remains held',async()=>{
 const m=fixture();
 m.files.set('photo-71.gif',[m.file('photo-71.gif')]);
 m.files.set('also-present.gif',[m.file('also-present.gif','gid://shopify/MediaImage/152')]);
 const plan=await m.preview(undefined,[]);
 assert.equal(plan.rows[0].status,'held');
 assert.match(plan.rows[0].reason,/multiple files/);
 assert.ok(!m.calls.includes('WriteAppField'));
});

function addAnchor(model){
 const anchor=model.file('calibration.gif','gid://shopify/MediaImage/501');
 anchor.imageOriginalSource.fileSize=bytes.length+20;
 model.files.set('calibration.gif',[anchor]);
 return anchor;
}

test('calibrates omitted diagnostics once per phase and can verify a new image afterward',async()=>{
 const m=fixture(),anchor=addAnchor(m);
 const size=anchor.imageOriginalSource.fileSize,id=' AND id:501';
 m.omitDiagnostics=true;
 const preview=await m.preview();
 assert.equal(preview.rows[0].status,'ready');
 assert.equal(m.sizeCalls.filter(filter=>filter===null).length,1);
 for(const value of [size-1,size,size+1]){
  assert.ok(m.sizeCalls.includes('original_upload_size:'+value+id));
 }
 const result=await m.apply(preview);
 assert.deepEqual(result.results,[{id:71,status:'created',shopifyId}]);
 assert.equal(m.sizeCalls.filter(filter=>filter===null).length,3);
 assert.equal(m.writes.length,1);
 assert.equal(m.lock().pending,null);
});

test('omitted diagnostics can prove an empty Files inventory with a fresh unfiltered read',async()=>{
 const m=fixture();
 m.omitDiagnostics=true;
 const preview=await m.preview();
 assert.equal(preview.rows[0].status,'ready');
 assert.ok(m.sizeCalls.filter(filter=>filter===null).length>=2);
 const result=await m.apply(preview);
 assert.deepEqual(result.results,[{id:71,status:'created',shopifyId}]);
 assert.equal(m.writes.length,1);
});

test('holds when live exact-size calibration is wrong or has a search warning',async t=>{
 for(const behavior of ['ignored size','false positive','missing positive','missing bare-size positive','stale anchor','warning','incomplete negative'])await t.test(behavior,async()=>{
  const m=fixture(),anchor=addAnchor(m);
  const size=anchor.imageOriginalSource.fileSize;
  m.omitDiagnostics=true;
  m.sizeReply=(response,{id,filter,size:queried})=>{
   if(filter===null)return response;
   if(behavior==='missing bare-size positive'&&!id&&queried===size)response.data.files={nodes:[],pageInfo:{hasNextPage:false,endCursor:null}};
   if(behavior==='ignored size'&&id||behavior==='false positive'&&id&&queried===size-1){
    response.data.files={nodes:[{...anchor,__typename:'MediaImage'}],pageInfo:{hasNextPage:false,endCursor:'1'}};
   }
   if(id&&queried===size){
    if(behavior==='missing positive')response.data.files={nodes:[],pageInfo:{hasNextPage:false,endCursor:null}};
    if(behavior==='stale anchor')response.data.files.nodes[0]={...anchor,__typename:'MediaImage',updatedAt:'2026-01-01T00:00:00Z'};
    if(behavior==='warning')response.extensions={search:[{path:['files'],query:filter,warnings:[{field:'id',message:'Invalid search field'}],
     parsed:{and:[{field:'original_upload_size',match_all:String(size)},{field:'id',match_all:id}]}}]};
   }
   if(behavior==='incomplete negative'&&id&&queried===size+1)response.data.files.pageInfo.hasNextPage=true;
   return response;
  };
  const preview=await m.preview();
  assert.equal(preview.rows[0].status,'held');
  assert.equal(m.writes.length,0);
  assert.ok(!m.calls.includes('WriteAppField'));
 });
});

test('a stale post-create calibration leaves the write claimed after one upload',async()=>{
 const m=fixture();
 addAnchor(m);
 m.omitDiagnostics=true;
 const plan=await m.preview();
 assert.equal(plan.rows[0].status,'ready');
 m.afterCreate=()=>{m.ignoreSize=true;};
 const result=await m.apply(plan);
 assert.equal(result.results[0].status,'held');
 assert.equal(m.writes.length,1);
 assert.ok(m.lock().pending);
});

function videoFixture(){
 const m=fixture();
 Object.assign(m.source,{media_type:'file',mime_type:'video/mp4',source_url:origin+'/wp-content/uploads/clip.mp4',
  alt_text:'Approved clip',media_details:{filesize:videoBytes.length}});
 m.approvedBytes=videoBytes;
 m.setOriginal(videoBytes);
 return m;
}

test('MP4 witness stages verified local bytes once, confirms exact Shopify original, and replays read-only',async()=>{
 const m=videoFixture(),plan=await m.preview();
 assert.equal(plan.rows[0].status,'ready');
 assert.ok(!m.calls.includes('WriteAppField'));
 const result=await m.apply(plan);
 assert.deepEqual(result.results,[{id:71,status:'created',shopifyId:videoId}]);
 assert.equal(m.writes.length,1);
 assert.match(m.writes[0].filename,/\.mp4$/);
 assert.equal(m.writes[0].contentType,'VIDEO');
 assert.ok(!m.events.includes('raw source'));
 assert.equal(m.lock().pending,null);
 const replay=await m.preview(undefined,[]);
 assert.equal(replay.rows[0].status,'already_present');
 assert.equal(replay.rows[0].shopifyId,videoId);
 assert.equal(m.writes.length,1);
});

test('video witness detects renamed exact copies, even with independent same-size image and video decoys',async t=>{
 for(const duplicate of [false,true])await t.test(duplicate?'renamed duplicate':'only unrelated decoys',async()=>{
  const m=videoFixture();
  const image=m.file('image-decoy.gif','gid://shopify/MediaImage/152'),video=m.file('video-decoy.mp4','gid://shopify/Video/153');
  image.imageOriginalSource.url=original+'&decoy=1';
  video.originalSource.url=original+'&decoy=1';
  m.originalBytesFor=url=>url.searchParams.has('decoy')?bytes:videoBytes;
  m.files.set('image-decoy.gif',[image]);
  m.files.set('video-decoy.mp4',[video]);
  if(duplicate)m.files.set('renamed.mp4',[m.file('renamed.mp4','gid://shopify/Video/154')]);
  const preview=await m.preview();
  assert.equal(preview.rows[0].status,duplicate?'held':'ready');
  if(duplicate)assert.match(preview.rows[0].reason,/same bytes|multiple files/i);
  assert.equal(m.writes.length,0);
 });
});

test('video witness calibrates with a READY Video original when search diagnostics are omitted',async()=>{
 const m=videoFixture(),anchor=m.file('video-anchor.mp4','gid://shopify/Video/170');
 anchor.originalSource.fileSize+=1;
 m.files.set(anchor.filename,[anchor]);
 m.omitDiagnostics=true;
 assert.equal((await m.preview()).rows[0].status,'ready');
 assert.ok(m.sizeCalls.includes('original_upload_size:'+anchor.originalSource.fileSize+' AND id:170'));
});

test('video requires actual approved local bytes and native original verification',async t=>{
 for(const mode of ['wrong local bytes','blocked original','ambiguous named files','different native original MIME','missing original with available rendition','wrong signed bytes after create'])await t.test(mode,async()=>{
  const m=videoFixture();
  if(mode==='wrong local bytes'){
   const preview=await m.preview(undefined,[new Blob([bytes])]);
   assert.equal(preview.rows[0].status,'held');
   assert.match(preview.rows[0].reason,/local/i);
  }else if(mode==='wrong signed bytes after create'){
   const preview=await m.preview();
   assert.equal(preview.rows[0].status,'ready');
   m.afterCreate=()=>m.setOriginal(bytes);
   assert.equal((await m.apply(preview)).results[0].status,'held');
   assert.ok(m.lock().pending);
   assert.equal(m.writes.length,1);
   return;
  }else{
   const existing=m.file('clip.mp4');
   m.files.set('clip.mp4',[existing]);
   if(mode==='blocked original')m.blockOriginal();
   if(mode==='different native original MIME')existing.originalSource.mimeType='video/quicktime';
   if(mode==='ambiguous named files'){
    const {filename}=await mediaInput(m.source,origin);
    m.files.set(filename,[m.file(filename,'gid://shopify/Video/152')]);
   }
   if(mode==='missing original with available rendition')m.onOriginalNode=node=>{delete node.originalSource;};
   const preview=await m.preview(undefined,[]);
   assert.equal(preview.rows[0].status,'held');
  }
  assert.equal(m.writes.length,0);
 });
});

test('an image witness also excludes a verified different-digest READY video in its size bucket',async()=>{
 const m=fixture(),video=m.file('video-decoy.mp4','gid://shopify/Video/152');
 video.originalSource.url=original+'&video=1';
 m.originalBytesFor=url=>url.searchParams.has('video')?videoBytes:bytes;
 m.files.set(video.filename,[video]);
 assert.equal((await m.preview()).rows[0].status,'ready');
});

test('the witness does not broaden newly authorized video sources beyond MP4',async()=>{
 const m=videoFixture();
 m.source.mime_type='video/webm';
 m.source.source_url=m.source.source_url.replace(/\.mp4$/,'.webm');
 const plan=await m.preview();
 assert.equal(plan.rows[0].status,'held');
 assert.ok(!m.calls.includes('WooMediaLookup'));
 assert.equal(m.writes.length,0);
});
