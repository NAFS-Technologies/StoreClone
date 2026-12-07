import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parse} from 'graphql';
import {readWordPressMediaAudit} from '../shopify-hosted/extensions/catalog-audit/src/wordpress-media-audit.js';
import {catalogAuditFiles,parseMediaAuditIds} from '../shopify-hosted/extensions/catalog-audit/src/catalog-audit-export.js';

const source = 'https://wordpress.example.com/site';
const domain = 'audit.myshopify.com';
const shop = {id:'gid://shopify/Shop/1', name:'Audit', myshopifyDomain:domain};

function attachment(id, fields = {}) {
  return {
    id, media_type:'image', mime_type:'image/jpeg',
    source_url:`https://wordpress.example.com/wp-content/uploads/photo-${id}.JPG`,
    alt_text:' Alt text ', ...fields
  };
}

function filename(id, extension = 'jpg') {
  return 'storeclone-' + createHash('sha256').update(JSON.stringify([source,'media',id])).digest('hex').slice(0,32) + '.' + extension;
}

function nativeFile(id, name, type = 'MediaImage', fields = {}) {
  const url = `https://cdn.shopify.com/s/files/1/files/${name}?v=1`;
  const typeFields = type === 'MediaImage' ? {image:{url}} : type === 'Video' ? {filename:name} : {url};
  return {id:`gid://shopify/${type}/${id}`, __typename:type, updatedAt:'2026-12-01T00:00:00Z', fileStatus:'READY', alt:'Alt text', ...typeFields, ...fields};
}

function fixture(attachments, files, {pageOverride, shopOverride, lookupOverride, imageOverride, site = source} = {}) {
  const pageCalls = [];
  const includes = [];
  const lookupCalls = [];
  const imageCalls = [];
  const filesById = new Map([...files.values()].flat().map(file=>[file.id,file]));
  const fetcher = async (target, options) => {
    const url = new URL(target);
    assert.equal(url.origin + url.pathname, site + '/wp-json/wp/v2/media');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    assert.equal(url.searchParams.get('context'), 'view');
    assert.equal(url.searchParams.get('orderby'), 'id');
    assert.equal(url.searchParams.get('order'), 'asc');
    assert.equal(url.searchParams.get('per_page'), '100');
    const page = Number(url.searchParams.get('page'));
    pageCalls.push(page);
    const selected = url.searchParams.get('include')?.split(',').map(Number);
    if (selected) includes.push(selected);
    const available = selected ? attachments.filter(row => selected.includes(row.id)) : attachments;
    const rows = available.slice((page - 1) * 100, page * 100);
    const headers = {'X-WP-Total':available.length,'X-WP-TotalPages':Math.ceil(available.length / 100)};
    return pageOverride?.(page, rows, headers) ?? Response.json(rows, {headers});
  };
  const query = async (operation, variables) => {
    assert.doesNotMatch(operation, /\bmutation\b/);
    if (operation.startsWith('query StoreCloneWordPressMediaShop')) return {shop};
    if (operation.startsWith('query StoreCloneWordPressImageOriginal')) {
      assert.match(operation,/originalSource\{url fileSize\}/);
      imageCalls.push(variables.id);
      const file = filesById.get(variables.id);
      return {shop:shopOverride ?? shop, node:imageOverride ? imageOverride(file) : file ?? null};
    }
    assert.match(operation, /^query StoreCloneWordPressFiles\(/);
    assert.doesNotMatch(operation, /imageOriginalSource/);
    const names = Object.entries(variables).filter(([key])=>/^q\d+$/.test(key)).map(([key, filter], index) => {
      assert.equal(key, 'q' + index);
      assert.equal(variables['on' + index], true);
      assert.ok(operation.includes(`f${index}:files(first:2,query:$q${index})`));
      return filter.split(' OR ').map(name => JSON.parse(name.slice('filename:'.length)));
    });
    assert.ok(names.length > 0 && names.length <= 20);
    const [document] = parse(operation).definitions;
    assert.equal(document.selectionSet.selections.filter(field=>field.name.value==='files').length,names.length<=5?5:20);
    lookupCalls.push(names.map(keys => keys.join(' OR ')));
    lookupOverride?.(lookupCalls.length);
    return {shop:shopOverride ?? shop, ...Object.fromEntries(names.map((keys, index) =>
      ['f' + index,{nodes:keys.flatMap(key => files.get(key) ?? []),pageInfo:{hasNextPage:false}}]))};
  };
  return {fetcher, query, pageCalls, includes, lookupCalls, imageCalls, loadFileIndex:async()=>null};
}

test('audits WordPress REST and original bytes on the API host while retaining canonical media evidence',async()=>{
  const apiUrl='https://legacy.wordpress.example.com/site';
  const row=attachment(1,{source_url:source+'/wp-content/uploads/photo-1.JPG'});
  const nativeUrl='https://cdn.shopify.com/signed/photo-1.JPG?signature=sample';
  const name=filename(1),files=new Map([[name,[nativeFile(1,name)]]]);
  const run=fixture([row],files,{site:apiUrl,imageOverride:file=>({...file,imageOriginalSource:{url:nativeUrl,fileSize:3}})});
  const byteReads=[];
  const fetcher=(url,options)=>{
    if(options.mode!=='cors') return run.fetcher(url,options);
    byteReads.push(url);
    assert.equal(new Headers(options.headers).has('authorization'),false);
    return Promise.resolve(new Response('new'));
  };
  const report=await readWordPressMediaAudit(source,domain,{...run,fetcher,apiUrl,attachmentIds:[1]});
  assert.equal(report.media[0].source_url,row.source_url);
  assert.equal(report.media[0].expected_filename,name);
  assert.equal(report.media[0].byte_identity_match,'matched');
  assert.ok(byteReads.includes(apiUrl+'/wp-content/uploads/photo-1.JPG'));
  assert.ok(!byteReads.includes(row.source_url));
});

test('selected attachment IDs are bounded, unique, and validated before the audit starts', async () => {
  assert.equal(parseMediaAuditIds(), undefined);
  assert.equal(parseMediaAuditIds(' \n '), undefined);
  assert.deepEqual(parseMediaAuditIds('9, 1\n3'), [1,3,9]);
  for (const invalid of ['0','1e3','2,2','1,','9007199254740992',Array.from({length:26},(_,i)=>i+1).join(',')]) {
    assert.throws(()=>parseMediaAuditIds(invalid), /different WordPress attachment IDs/);
  }
  const noRead=()=>assert.fail('Invalid selected IDs started a network read');
  await assert.rejects(readWordPressMediaAudit(source,domain,{attachmentIds:[1,1],query:noRead,fetcher:noRead}), /different WordPress attachment IDs/);
});

test('selected IDs check both filenames and report which originals could be read', async () => {
  const rows = [1,2,3,4,5,7,8].map(id => attachment(id));
  const files = new Map(rows.slice(0,5).map(row => {
    const name = 'photo-' + row.id + '.JPG';
    return [name, [nativeFile(row.id,name,'MediaImage',{imageMimeType:'image/jpeg'})]];
  }));
  files.set(filename(5),[nativeFile(55,filename(5))]);
  let signature = 0;
  const run = fixture(rows,files,{imageOverride:file=>({...file,imageOriginalSource:file.id.endsWith('/3') ? null : {
    url:'https://storage.example.com/original/' + file.id.split('/').at(-1) + '?signature=private-' + ++signature, fileSize:3,
  }})});
  const fetcher = async (url, options) => {
    if (options.mode !== 'cors') return run.fetcher(url, options);
    if (url === rows[1].source_url || url.includes('/original/4?')) throw TypeError('private original data');
    return new Response(url.includes('/original/2?') ? 'raw' : 'new');
  };
  const report = await readWordPressMediaAudit(source,domain,{...run,fetcher,attachmentIds:[1,2,3,4,5,6,7],
    loadFileIndex:()=>assert.fail('A scoped comparison must not scan all Shopify Files')});
  assert.deepEqual(report.mediaSelection,{requested:7,unavailable:1});
  assert.deepEqual(run.includes,[[1,2,3,4,5,6,7]]);
  assert.deepEqual(run.pageCalls,[1]);
  assert.deepEqual(report.media.map(row=>[row.source_id,row.association_match,row.byte_identity_reason]),[
    [1,'original_bytes_matched',''],
    [2,'original_name_candidate','source_original_unreadable'],
    [3,'original_name_candidate','native_original_metadata_unavailable'],
    [4,'original_name_candidate','native_original_unreadable'],
    [5,'ambiguous','no_verified_native_image'],
    [6,'source_unavailable','source_attachment_unavailable'],
    [7,'missing','no_verified_native_image'],
  ]);
  const matchedHash = createHash('sha256').update('new').digest('hex');
  const nativeOnlyHash = createHash('sha256').update('raw').digest('hex');
  assert.deepEqual(report.media.map(row => [row.destination_original_sha256,row.destination_original_bytes]),[
    [matchedHash,3],[nativeOnlyHash,3],['',''],['',''],['',''],['',''],['',''],
  ]);
  assert.deepEqual(report.media.slice(0,2).map(row => row.byte_identity_match),['matched','unverified']);
  const [{csv}] = catalogAuditFiles(report.media);
  assert.match(csv,/destination_original_sha256/);
  assert.match(csv,/destination_original_bytes/);
  assert.ok(csv.includes(nativeOnlyHash));
  assert.doesNotMatch(JSON.stringify(report) + csv,/storage\.example\.com|signature=private|private original data/);

  const wrong = fixture(rows,files,{pageOverride:()=>Response.json([attachment(8)],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}})});
  await assert.rejects(readWordPressMediaAudit(source,domain,{...wrong,attachmentIds:[1]}), /outside the selected IDs/);
  assert.deepEqual(wrong.lookupCalls,[]);
});

test('uses a complete file index and clears Shopify verdicts if the index changes', async () => {
  for (const stable of [true,false]) {
    const files = new Map([[filename(1),[nativeFile(1,filename(1))]]]);
    const run = fixture([attachment(1),attachment(2)],files);
    const report = await readWordPressMediaAudit(source,domain,{...run,loadFileIndex:async()=>({
      byName:files,complete:true,opaque:0,originalNames:true,recheck:async()=>stable
    })});
    assert.equal(report.indexed,stable);
    assert.equal(report.censusComplete,stable);
    assert.equal(run.lookupCalls.length,0);
    assert.deepEqual(report.media.map(row=>row.match),stable?['metadata_matched','missing']:['review','review']);
    assert.equal(report.counts.destinationUnverified,stable?0:2);
    if (!stable) {
      assert.deepEqual(report.media.map(row=>row.destination_file_id),['gid://shopify/MediaImage/1','']);
      assert.ok(report.media.every(row=>row.association_match==='unverified'));
    }
  }
});

test('compares originals under the source filename and keeps unproven candidates out of exact matches', async () => {
  const sourceRows = [attachment(1),attachment(2),attachment(3),attachment(4)];
  const files = new Map(sourceRows.slice(0,3).map(row => {
    const name = 'photo-' + row.id + '.JPG';
    return [name, [nativeFile(row.id,name,'MediaImage',{
      imageMimeType:'image/jpeg'
    })]];
  }));
  const run = fixture(sourceRows,files,{imageOverride:file=>({...file,imageOriginalSource:{
    url:'https://storage.example.com/original/' + file.id.split('/').at(-1) + '/opaque?signature=test', fileSize:3,
  }})});
  const fetcher = async (url, options) => {
    if (options.mode !== 'cors') return run.fetcher(url, options);
    if (url === sourceRows[2].source_url) throw TypeError('CORS');
    return new Response(url.includes('/original/2/')?'old':'new');
  };
  const report = await readWordPressMediaAudit(source,domain,{
    ...run,fetcher,loadFileIndex:async (_query, {originalNames}) => {
      assert.equal(originalNames,true);
      return {byName:files,complete:true,opaque:0,originalNames,recheck:async()=>true};
    }
  });
  assert.deepEqual(report.media.map(row=>[row.association_match,row.byte_identity_match,row.match]),[
    ['original_bytes_matched','matched','metadata_matched'],
    ['original_name_candidate','different','review'],
    ['original_name_candidate','unverified','review'],
    ['missing','unverified','missing'],
  ]);
  assert.deepEqual(report.media.map(row=>row.mime_match),['matched','matched','matched','unverified']);
  assert.ok(report.media.every(row=>!Object.hasOwn(row,'destination_original_sha256')&&!Object.hasOwn(row,'destination_original_bytes')));
  assert.equal(report.counts.metadataMatched,1);
  assert.deepEqual(run.imageCalls,sourceRows.slice(0,3).map(row=>'gid://shopify/MediaImage/'+row.id));
  assert.doesNotMatch(JSON.stringify(report),/signature=test|\/original\//);
});

test('selected attachment evidence is withheld if the native revision, hash or byte size changes', async () => {
  const rows = [1,2,3].map(id => attachment(id));
  const files = new Map(rows.map(({id})=>[filename(id),[nativeFile(id,filename(id))]]));
  const reads = new Map(), downloads = new Map();
  const run = fixture(rows, files, {imageOverride:file=>{
    const id = Number(file.id.split('/').at(-1));
    const count = (reads.get(id) ?? 0) + 1;
    reads.set(id,count);
    return {...file,
      updatedAt:id===1 && count===2 ? '2026-12-02T00:00:00Z' : file.updatedAt,
      imageOriginalSource:{url:`https://storage.example.com/original/${id}?signature=private-${count}`,fileSize:3},
    };
  }});
  const fetcher = async (target, options) => {
    if (options.mode !== 'cors') return run.fetcher(target,options);
    const url = new URL(target);
    if (url.host !== 'storage.example.com') return new Response('new');
    const id = Number(url.pathname.split('/').at(-1));
    const count = (downloads.get(id) ?? 0) + 1;
    downloads.set(id,count);
    return new Response(id===3 ? 'longer' : id===2 && count===2 ? 'old' : 'new');
  };
  const report = await readWordPressMediaAudit(source,domain,{...run,fetcher,attachmentIds:[1,2,3]});
  assert.equal(reads.get(1),2,'the original is checked again after downloading bytes');
  assert.equal(downloads.get(2),2,'the original hash is checked against a second download');
  assert.ok(downloads.get(3)>0,'native bytes are checked against the reported size');
  assert.deepEqual(report.media.map(row=>[row.destination_original_sha256,row.destination_original_bytes,row.byte_identity_match]),[
    ['','','unverified'],['','','unverified'],['','','unverified'],
  ]);
  assert.deepEqual(report.media.map(row=>row.byte_identity_reason),[
    'native_image_changed','native_original_changed','native_original_unreadable',
  ]);
  assert.doesNotMatch(JSON.stringify(report),/storage\.example\.com|signature=private/);
});

test('keeps observed metadata when a current image changes before the signed original is fetched', async () => {
  const rows = [attachment(1),attachment(2)];
  const files = new Map([[filename(1),[nativeFile(1,filename(1))]],[filename(2),[nativeFile(2,filename(2))]]]);
  const run = fixture(rows,files,{imageOverride:file=>({...file,alt:'Edited after the index read',
    imageOriginalSource:{url:'https://storage.example.com/opaque?signature=private',fileSize:3}})});
  let byteReads = 0;
  const fetcher = async (url, options) => {
    if (options.mode !== 'cors') return run.fetcher(url, options);
    byteReads++;
    return new Response('new');
  };
  const report = await readWordPressMediaAudit(source,domain,{...run,fetcher});
  assert.equal(byteReads,0);
  assert.deepEqual(report.media.map(row=>[row.association_match,row.byte_identity_match,row.destination_file_id]),[
    ['destination_changed','unverified','gid://shopify/MediaImage/1'],
    ['destination_changed','unverified','gid://shopify/MediaImage/2'],
  ]);
  assert.doesNotMatch(JSON.stringify(report),/signature=private/);
});

test('checks mapped images and videos and keeps duplicate, wrong-type and unrelated files distinct', async () => {
  const video = (id, extension = 'mp4', mime = 'video/mp4') =>
    attachment(id,{media_type:'file',mime_type:mime,source_url:`https://wordpress.example.com/wp-content/uploads/clip-${id}.${extension}`});
  const attachments = [
    attachment(1), attachment(2), video(3), video(4,'mov','video/quicktime'),
    attachment(5), attachment(6), attachment(7), attachment(8),
    attachment(9,{media_type:'file',mime_type:'audio/mpeg'}),
    attachment(10,{source_url:'https://offsite.example.com/photo.jpg'}),
    attachment(11), attachment(12,{media_type:'file',mime_type:'image/jpeg'})
  ];
  const files = new Map([
    [filename(1),[nativeFile(1,filename(1))]],
    [filename(3,'mp4'),[nativeFile(3,filename(3,'mp4'),'Video',{
      status:'READY', originalSource:{mimeType:'video/mp4'},
      sources:[{mimeType:'video/mp4',url:'https://cdn.shopify.com/videos/c/vp/valid.mp4'}]
    })]],
    [filename(4,'mov'),[nativeFile(4,filename(4,'mov'),'Video',{
      status:'READY', alt:'Changed', originalSource:{mimeType:'video/mp4'},
      sources:[{mimeType:'video/mp4',url:'http://cdn.shopify.com/videos/c/vp/insecure.mp4'}]
    })]],
    [filename(5),[nativeFile(5,filename(5)),nativeFile(50,filename(5))]],
    [filename(6),[nativeFile(6,filename(6),'GenericFile')]],
    [filename(7),[nativeFile(7,'photo-7.JPG')]],
    [filename(8),[nativeFile(8,filename(8),'MediaImage',{image:null,fileStatus:'PROCESSING'})]],
    [filename(11),[nativeFile(11,filename(11)),nativeFile(110,'unrelated.jpg')]]
  ]);
  const run = fixture(attachments, files);
  const {pageCalls,lookupCalls} = run;
  const result = await readWordPressMediaAudit(source + '/', domain, run);
  assert.deepEqual(pageCalls,[1]);
  assert.equal(lookupCalls[0].length,9);
  assert.deepEqual(result.counts,{publicAttachments:12,media:11,supported:9,unsupported:2,metadataMatched:2,missing:0,review:9,
    destinationChecked:9,destinationUnverified:0});
  assert.deepEqual(result.media.map(row=>row.source_id),[1,2,3,4,5,6,7,8,10,11,12]);
  const row = id => result.media.find(record=>record.source_id===id);
  assert.equal(row(1).expected_filename,filename(1));
  assert.equal(row(1).association_match,'matched');
  assert.equal(row(1).type_match,'matched');
  assert.equal(row(1).alt_match,'matched');
  assert.equal(row(1).playable_match,'not_applicable');
  assert.equal(row(2).association_match,'expected_filename_missing');
  assert.match(row(2).reason,/legacy files were not checked/);
  assert.equal(row(3).mime_match,'matched');
  assert.equal(row(3).playable_match,'rendition_available');
  assert.equal(row(4).type_match,'matched');
  assert.equal(row(4).mime_match,'review');
  assert.equal(row(4).alt_match,'review');
  assert.equal(row(4).status_match,'matched');
  assert.equal(row(4).playable_match,'review');
  assert.equal(row(5).association_match,'duplicate');
  assert.equal(row(5).destination_candidates,2);
  assert.equal(row(6).association_match,'matched');
  assert.equal(row(6).destination_file_type,'GenericFile');
  assert.equal(row(6).type_match,'review');
  assert.equal(row(7).association_match,'unexpected_file');
  assert.equal(row(7).destination_file_id,'');
  assert.equal(row(8).association_match,'unverified');
  assert.equal(row(8).status_match,'review');
  assert.equal(row(10).association_match,'unsupported_source');
  assert.equal(row(10).source_url,'');
  assert.equal(row(11).association_match,'ambiguous');
  assert.equal(row(12).association_match,'unsupported_source');
  assert.ok(result.media.every(row=>row.byte_identity_match==='unverified'));
});

test('sees every source page, batches Shopify lookups, and reports a complete census', async () => {
  const rows = Array.from({length:101},(_,i)=>attachment(i + 1));
  const run = fixture(rows,new Map());
  const {pageCalls,lookupCalls} = run;
  const progress = [];
  const result = await readWordPressMediaAudit(source,domain,{...run,onProgress:p=>progress.push(p)});
  assert.deepEqual(pageCalls,[1,2]);
  assert.deepEqual(lookupCalls.map(batch=>batch.length),[20,20,20,20,20,1]);
  assert.deepEqual(progress.map(p=>[p.done,p.total]),[[100,101],[101,101]]);
  assert.equal(result.counts.review,101);
  assert.equal(result.counts.missing,0);
  assert.equal(result.censusComplete,true);
  assert.deepEqual(result.census,{initialCount:101,observedCount:101,stoppedPage:null,reason:''});
});

test('retries one page, returning only the classified prefix when the failure persists', async () => {
  const rows = Array.from({length:201},(_,i)=>attachment(i + 1));
  await Promise.all([
    [(_rows,headers)=>Response.json({rows:[]},{headers}),/complete public media page/,201],
    [rows=>Response.json(rows),/pagination headers/,201],
    [(_rows,headers)=>Response.json([attachment(100),...rows.slice(101,200)],{headers}),/repeated, unordered or incomplete/,201],
    [()=>{throw Error('private upstream exception');},/could not be reached/,201],
    [(_rows,headers)=>Response.json([],{headers:{...headers,'X-WP-Total':100,'X-WP-TotalPages':1}}),/count decreased/,100],
  ].map(async ([invalidResponse,reason,observedCount])=>{
    const invalid=fixture(rows,new Map([[filename(1),[nativeFile(1,filename(1))]]]),{
      pageOverride:(page,records,headers)=>page===2?invalidResponse(records,headers):null,
    });
    const report=await readWordPressMediaAudit(source,domain,invalid);
    assert.deepEqual(invalid.pageCalls,[1,2,2]);
    assert.equal(report.censusComplete,false);
    assert.equal(report.census.initialCount,201);
    assert.equal(report.census.observedCount,observedCount);
    assert.equal(report.census.stoppedPage,2);
    assert.match(report.census.reason,reason);
    assert.doesNotMatch(report.census.reason,/private upstream exception|wordpress\.example\.com/);
    assert.deepEqual(report.media.map(row=>row.source_id),rows.slice(0,100).map(row=>row.id));
    assert.deepEqual([report.counts.publicAttachments,report.counts.metadataMatched,report.counts.review],[100,1,99]);
    assert.equal(invalid.lookupCalls.length,5);
  }));
});

const indexedFiles = async () => ({byName:new Map(), complete:true, opaque:0, originalNames:true, recheck:async()=>true});

test('continues past a stable short middle page and reports its unverified positions', async () => {
  const rows = Array.from({length:235},(_,i)=>attachment(i + 1));
  const run = fixture(rows,new Map(),{
    pageOverride:(page,records,headers)=>page===2?Response.json(records.slice(0,78),{headers}):null,
  });
  const progress = [];
  const report = await readWordPressMediaAudit(source,domain,{...run,loadFileIndex:indexedFiles,onProgress:p=>progress.push(p)});
  assert.deepEqual(run.pageCalls,[1,2,2,3]);
  assert.deepEqual(progress.map(p=>[p.done,p.total]),[[100,235],[178,235],[213,235]]);
  assert.deepEqual(report.media.map(row=>row.source_id),[...rows.slice(0,178),...rows.slice(200)].map(row=>row.id));
  assert.deepEqual([report.counts.publicAttachments,report.counts.destinationChecked,report.counts.missing],[213,213,213]);
  assert.equal(report.censusComplete,false);
  assert.deepEqual({count:report.census.omittedPositions,pages:report.census.omittedPages,stopped:report.census.stoppedPage},
    {count:22,pages:[{page:2,omittedPositions:22}],stopped:null});
  assert.match(report.census.reason,/22 starting attachment positions unverified/);
});

test('keeps raw offsets after gaps and excludes uncertain rows across the starting bound', async () => {
  const rows = Array.from({length:301},(_,i)=>attachment(i + 1));
  const run = fixture(rows,new Map(),{
    pageOverride:(page,records,headers)=>page===1?Response.json(records,{headers:{'X-WP-Total':230,'X-WP-TotalPages':3}})
      :page===2?Response.json(records.slice(0,78),{headers}):page===3?Response.json(records.slice(5),{headers}):null,
  });
  const report = await readWordPressMediaAudit(source,domain,{...run,loadFileIndex:indexedFiles});
  assert.deepEqual(run.pageCalls,[1,2,2,3,3]);
  assert.deepEqual(report.media.slice(178).map(row=>row.source_id),rows.slice(205,230).map(row=>row.id));
  assert.deepEqual([report.census.initialCount,report.census.observedCount,report.census.omittedPositions],[230,301,27]);
  assert.deepEqual(report.census.omittedPages,[{page:2,omittedPositions:22},{page:3,omittedPositions:5}]);
  assert.match(report.census.reason,/limited to its starting range/);
  assert.equal(report.censusComplete,false);
});

test('preserves the previous prefix for unstable, duplicate or rate-limited short-page rechecks', async () => {
  const rows = Array.from({length:235},(_,i)=>attachment(i + 1));
  await Promise.all([
    [(attempt,records,headers)=>Response.json(records.slice(attempt-1,77+attempt),{headers}),/short media page changed/,[1,2,2]],
    [(attempt,records,headers)=>Response.json(attempt===1?records.slice(0,78):[records[0],...records.slice(0,77)],{headers}),/repeated, unordered or incomplete/,[1,2,2]],
    [(attempt,records,headers)=>Response.json(records.slice(0,78),{headers:{...headers,'X-WP-Total':234+attempt}}),/short media page changed/,[1,2,2]],
    [(_attempt,records,headers)=>Response.json(records.slice(0,78),{status:206,headers}),/complete public media page/,[1,2,2]],
    [()=>Response.json({}, {status:429}),/HTTP 429/,[1,2]],
    [(attempt,records,headers)=>attempt===1?Response.json(records.slice(0,78),{headers}):Response.json({}, {status:429}),/HTTP 429/,[1,2,2]],
  ].map(async ([override,reason,calls])=>{
    let attempts = 0;
    const run = fixture(rows,new Map(),{
      pageOverride:(page,records,headers)=>page===2?override(++attempts,records,headers):null,
    });
    const report = await readWordPressMediaAudit(source,domain,{...run,loadFileIndex:indexedFiles});
    assert.deepEqual(run.pageCalls,calls);
    assert.equal(report.censusComplete,false);
    assert.equal(report.census.stoppedPage,2);
    assert.match(report.census.reason,reason);
    assert.deepEqual(report.media.map(row=>row.source_id),rows.slice(0,100).map(row=>row.id));
    assert.equal(report.counts.destinationChecked,100);
  }));
});

test('honors cancellation during a short-page recheck before later offsets', async () => {
  const rows = Array.from({length:235},(_,i)=>attachment(i + 1));
  let cancellation = false, attempts = 0;
  const run = fixture(rows,new Map(),{
    pageOverride:(page,records,headers)=>{
      if(page!==2)return null;
      if(++attempts===2)cancellation=true;
      return Response.json(records.slice(0,78),{headers});
    },
  });
  await assert.rejects(readWordPressMediaAudit(source,domain,{...run,loadFileIndex:indexedFiles,stop:()=>cancellation}),/audit stopped/);
  assert.deepEqual(run.pageCalls,[1,2,2]);
});

test('recovers a temporary bad page and keeps a growing source within the initial range', async () => {
  const rows=Array.from({length:201},(_,i)=>attachment(i+1));
  let secondPageReads=0;
  const audit=fixture(rows,new Map(),{
    pageOverride:(page,records,headers)=>{
      if(page===1)return Response.json(records,{headers:{'X-WP-Total':101,'X-WP-TotalPages':2}});
      if(++secondPageReads===1)return new Response('private malformed response',{headers});
      return null;
    },
  });
  const progress=[];
  const report=await readWordPressMediaAudit(source,domain,{...audit,onProgress:entry=>progress.push(entry)});
  assert.deepEqual(audit.pageCalls,[1,2,2]);
  assert.deepEqual(progress.map(entry=>[entry.done,entry.total]),[[100,101],[101,101]]);
  assert.equal(report.censusComplete,false);
  assert.deepEqual([report.census.initialCount,report.census.observedCount,report.census.stoppedPage],[101,201,null]);
  assert.match(report.census.reason,/limited to its starting range/);
  assert.equal(report.media.at(-1).source_id,101);
  assert.equal(report.counts.review,101);
  assert.equal(report.counts.missing,0);
  assert.deepEqual(audit.lookupCalls.map(batch=>batch.length),[20,20,20,20,20,1]);
});

test('throws when the first page still fails on retry', async () => {
  const invalid=fixture([attachment(1)],new Map(),{pageOverride:()=>new Response('secret upstream message',{status:503})});
  await assert.rejects(readWordPressMediaAudit(source,domain,invalid),{message:'WordPress public media returned HTTP 503.'});
  assert.deepEqual(invalid.pageCalls,[1,1]);
  assert.deepEqual(invalid.lookupCalls,[]);
});

const throttled = () => Object.assign(Error('private Shopify throttle detail'),{code:'THROTTLED'});

test('shrinks the actual GraphQL document after a throttle and completes the scan', async () => {
  const audit=fixture(Array.from({length:5},(_,i)=>attachment(i+1)),new Map(),{
    lookupOverride:attempt=>{if(attempt===1)throw throttled();},
  });
  const report=await readWordPressMediaAudit(source,domain,audit);
  assert.deepEqual(audit.lookupCalls.map(batch=>batch.length),[5,2,2,1]);
  assert.equal(report.censusComplete,true);
  assert.deepEqual([report.counts.destinationChecked,report.counts.destinationUnverified,report.counts.review],[5,0,5]);
});

test('preserves successful full and smaller batches when a second throttle stops the scan', async () => {
  const rows=Array.from({length:101},(_,i)=>attachment(i+1));
  const ready=new Map([1,21].map(id=>[filename(id),[nativeFile(id,filename(id))]]));
  const audit=fixture(rows,ready,{
    lookupOverride:attempt=>{if(attempt===2||attempt===4)throw throttled();},
  });
  const progress=[];
  const report=await readWordPressMediaAudit(source,domain,{...audit,onProgress:entry=>progress.push(entry)});
  assert.deepEqual(audit.lookupCalls.map(batch=>batch.length),[20,20,5,5]);
  assert.deepEqual(audit.pageCalls,[1]);
  assert.equal(report.censusComplete,false);
  assert.deepEqual([report.census.initialCount,report.census.observedCount,report.census.stoppedPage],[101,101,1]);
  assert.match(report.census.reason,/Shopify rate limits stopped the file lookups/);
  assert.doesNotMatch(report.census.reason,/private Shopify throttle detail/);
  assert.deepEqual(report.counts,{publicAttachments:100,media:100,supported:100,unsupported:0,metadataMatched:2,missing:0,review:98,
    destinationChecked:25,destinationUnverified:75});
  assert.deepEqual(progress,[{phase:'wordpress_media',done:100,total:101,destinationChecked:25,destinationUnverified:75}]);
  assert.deepEqual(report.media.filter(row=>row.match==='metadata_matched').map(row=>row.source_id),[1,21]);
  assert.deepEqual(report.media.slice(25).map(row=>row.source_id),rows.slice(25,100).map(row=>row.id));
  assert.ok(report.media.slice(25).every(row=>row.match==='review'&&row.association_match==='unverified'&&row.destination_candidates===''));
});

test('checks the same Shopify destination for every query and honours stop', async () => {
  const changed = fixture([attachment(1)],new Map(),{shopOverride:{...shop,id:'gid://shopify/Shop/2'}});
  await assert.rejects(readWordPressMediaAudit(source,domain,changed),/destination changed/);
  const stopped = fixture([attachment(1)],new Map());
  let stop = false;
  await assert.rejects(readWordPressMediaAudit(source,domain,{
    ...stopped, stop:()=>stop, onProgress:()=>{stop=true;}
  }),/audit stopped/);
  stop=false;
  const cancelled=fixture([attachment(1),attachment(2)],new Map(),{lookupOverride:()=>{stop=true;throw throttled();}});
  await assert.rejects(readWordPressMediaAudit(source,domain,{...cancelled,stop:()=>stop}),/audit stopped/);
  assert.equal(cancelled.lookupCalls.length,1);
  let identityChecks=0;
  const partial=fixture(Array.from({length:101},(_,i)=>attachment(i+1)),new Map(),{
    pageOverride:(page,rows)=>page===2?Response.json(rows):null,
  });
  await assert.rejects(readWordPressMediaAudit(source,domain,{
    ...partial,
    query:(operation,variables)=>operation.startsWith('query StoreCloneWordPressMediaShop')&&++identityChecks===2
      ? {shop:{...shop,id:'gid://shopify/Shop/2'}} : partial.query(operation,variables),
  }),/destination changed/);
  const empty = await readWordPressMediaAudit(source,domain,fixture([],new Map()));
  assert.equal(empty.censusComplete,true);
  assert.equal(empty.counts.publicAttachments,0);
  assert.deepEqual(empty.media,[]);
});
