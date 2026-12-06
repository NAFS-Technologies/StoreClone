import test from 'node:test';
import assert from 'node:assert/strict';
import {contentMatch,readContentIndex} from '../shopify-hosted/extensions/app-home/src/content-reconcile.js';
import {executeAdditional,scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';

const blogId='gid://shopify/Blog/1';
const connection=(nodes,endCursor)=>({nodes,pageInfo:{hasNextPage:!!endCursor,endCursor}});

test('WordPress preview retains safe links and stops before losing inline media',async()=>{
  const origin='https://source.example.com/wordpress', shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
  const link=origin+'/guides/details/',title={rendered:'Our <em>guide</em> &amp; &#8220;tips&#x201D; &#x110000; &constructor;'};
  const expectedTitle='Our guide & “tips” &#x110000; &constructor;';
  const html='<p><a href="../help/?a=1&#038;b=2" onclick="wrong()">Help</a> '+
    '<a href="# sizing">Sizing</a> <a href="javascript:wrong()">Unsafe</a> '+
    '<a title=" href=\'https://external.example.com/\' ">Text only</a></p>';
  const row={id:1,slug:'guide',title,status:'publish',link,content:{rendered:html,protected:false}};
  const query=async document=>{
    assert.match(document,/^query HistoryPermissions/);
    return {shop,currentAppInstallation:{accessScopes:[{handle:'write_content'}]}};
  };
  const scan=async content=>{
    const fetcher=async()=>new Response(JSON.stringify([{...row,content}]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
    return (await scanAdditional({url:origin},{entity:'pages',authorized:true},query,fetcher)).records[0];
  };
  const text=await scan(row.content);
  assert.equal(text.payload.input.title,expectedTitle);
  assert.equal(text.payload.input.body,'<p><a href="https://source.example.com/wordpress/guides/help/?a=1&amp;b=2">Help</a> <a href="#%20sizing">Sizing</a> <a>Unsafe</a> <a>Text only</a></p>');
  assert.equal(text.payload.input.isPublished,false);
  const rich=await scan({rendered:html+'<img src="/wp-content/uploads/item.avif"><iframe src="/sample"></iframe>'});
  assert.equal(rich.label,expectedTitle);
  assert.match(rich.issue,/2 unresolved inline media references/);
  assert.equal(rich.payload,undefined);
  const literal=await scan({rendered:'<p>Please read [this note].</p>'});
  assert.equal(literal.payload.input.body,'<p>Please read [this note].</p>');
  for(const shortcode of ['automatewoo_communication_preferences','WOOCOMMERCE_CHECKOUT','product_page id="42"']){
    const blocked=await scan({rendered:'<p>['+shortcode+']</p>'});
    assert.equal(blocked.issue,'Unsupported content');
    assert.equal(blocked.payload,undefined);
  }
});

test('WordPress drafts reuse proven Shopify Files images and hold changed dependencies',async()=>{
  const origin='https://source.example.com',conn={url:origin,key:'ck_'+'a'.repeat(40),secret:'cs_'+'b'.repeat(40)};
  const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
  const sourceUrl=origin+'/wp-content/uploads/photo.webp',filename='storeclone-'+(await fingerprint([origin,'media',71])).slice(0,32)+'.webp';
  const cdn='https://cdn.shopify.com/s/files/1/001/files/'+filename+'?v=10';
  const signedUrl='https://cdn.shopify.com/original/'+filename+'?signed=source';
  const asset={id:71,media_type:'image',mime_type:'image/webp',source_url:sourceUrl,alt_text:'Catalog image'};
  const ready={id:'gid://shopify/MediaImage/71',fileStatus:'READY',alt:asset.alt_text,updatedAt:'2026-12-01T00:00:00Z',image:{url:cdn},imageOriginalSource:{url:signedUrl,fileSize:3}};
  const src='<img class="wp-image-71" src="/wp-content/uploads/photo.webp" alt="Lavishta &amp; texture" onerror="bad()">';
  const original='<p>Before '+src+'</p><p>After '+src+'</p>';
  const input='<p>Before <img src="'+cdn+'" alt="Lavishta &amp; texture"></p><p>After <img src="'+cdn+'" alt="Lavishta &amp; texture"></p>';
  const source={id:1,slug:'guide',title:{rendered:'Guide &amp; care'},status:'publish',content:{rendered:original}};
  let file=ready,wpImage=asset,wpPage=source,native=null,lock=null,digest=0,writes=0,fileReads=0,sourceBytes='old',originalBytes='old';
  const fileLookups=[];
  const fetcher=async (url,options)=>{
    if(url===signedUrl || url===wpImage.source_url){
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      return new Response(url===signedUrl?originalBytes:sourceBytes);
    }
    const path=new URL(url);
    const media=path.pathname.endsWith('/media');
    if(media){assert.equal(path.searchParams.get('include'),'71');fileReads++}
    else assert.match(path.pathname,/\/pages$/);
    return new Response(JSON.stringify(media?[wpImage]:[wpPage]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
  };
  const query=async(document,variables)=>{
    if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:['read_files','write_content'].map(handle=>({handle}))}};
    if(document.startsWith('query WooMediaLookup')){
      fileLookups.push(variables.q);
      const name=file&&new URL(file.image.url).pathname.split('/').at(-1);
      return {files:connection(variables.q==='filename:'+JSON.stringify(name)?[file]:[])};
    }
    if(document.startsWith('query WooReconcilePages'))return {pages:connection(native?[native]:[])};
    if(document.startsWith('query WooReconcileContent'))return {node:native};
    if((document.startsWith('query ReadAppField')&&variables.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:lock?{value:JSON.stringify(lock),compareDigest:String(digest)}:null}};
    if((document.startsWith('mutation WriteAppField')&&variables.fields[0].key==='history_pending_v1')){
      assert.equal(variables.fields[0].compareDigest,lock?String(digest):null);
      lock=JSON.parse(variables.fields[0].value);
      return {metafieldsSet:{metafields:[{compareDigest:String(++digest)}],userErrors:[]}};
    }
    if(document.startsWith('mutation HistoryContentCreate')){
      writes++;
      native={...variables.input,metafield:variables.input.metafields[0],id:'gid://shopify/Page/1',__typename:'Page'};
      return {pageCreate:{page:native,userErrors:[]}};
    }
    assert.fail(document);
  };
  const scan=()=>scanAdditional(conn,{entity:'pages',authorized:true,crossCheck:true},query,fetcher);
  const run=(plan,resumeKey)=>executeAdditional(plan,{query,fetcher,sourceConnection:conn,confirmed:true,resumeKey});
  const preview=await scan();
  assert.equal(fileReads,1);
  assert.equal(writes,0);
  assert.equal(preview.records[0].payload.input.body,input);
  wpImage={...asset,source_url:origin+'/wp-content/uploads/replacement.webp'};
  await assert.rejects(run(preview),/changed|drift/i);
  assert.equal(fileReads,2);
  assert.equal(digest,0);
  assert.equal(lock,null);
  assert.equal(writes,0);
  wpImage=asset;
  sourceBytes='new';
  assert.match((await scan()).records[0].issue,/2 unresolved inline media references/);
  assert.equal((await run(preview))[0].status,'review');
  assert.equal(lock.pending,null);
  assert.equal(writes,0);
  sourceBytes='old';
  file={...ready,updatedAt:'2026-12-01T01:00:00Z'};
  assert.equal((await run(preview))[0].status,'review');
  assert.equal(writes,0);
  file=ready;
  wpPage={...source,content:{rendered:original+'<p>Source edited</p>'}};
  await assert.rejects(run(preview),/changed|drift/i);
  wpPage=source;
  const readsBeforeImport=fileReads;
  const resumeKey='a'.repeat(64);
  assert.equal((await run(preview,resumeKey))[0].status,'created');
  assert.equal(fileReads,readsBeforeImport+1);
  assert.equal(native.title,'Guide & care');
  assert.equal(native.isPublished,false);
  assert.equal(native.body,input);
  sourceBytes='new';
  const savedDigest=digest;
  await assert.rejects(run(preview,resumeKey),/media/i);
  assert.equal(writes,1);
  assert.equal(digest,savedDigest);
  sourceBytes='old';
  assert.equal((await run(preview,resumeKey))[0].status,'created');
  assert.equal(digest,savedDigest);
  const replay=await scan();
  assert.equal(replay.records[0].skip,true);
  const readsBeforeReplay=fileReads;
  assert.equal((await run(replay))[0].status,'skipped');
  assert.equal(fileReads,readsBeforeReplay+1);
  assert.equal(writes,1);
  native={...native,title:'Guide &amp; care'};
  const encodedTitle=await scan();
  assert.equal(encodedTitle.records[0].issue,'Content match uncertain.');
  assert.equal((await run(encodedTitle))[0].status,'review');
  assert.equal(writes,1);
  native={...native,title:'Guide & care'};
  wpPage={...source,content:{rendered:original+'<img class="wp-image-72" src="https://external.example.com/photo.webp">'}};
  const mixedReads=fileReads;
  const mixed=(await scan()).records[0];
  assert.match(mixed.issue,/1 unresolved inline media reference/);
  assert.equal(mixed.payload,undefined);
  assert.equal(fileReads,mixedReads+1);
  wpPage=source;
  wpImage={...asset,source_url:origin+'/wp-content/uploads/other.webp'};
  const unresolved=(await scan()).records[0];
  assert.match(unresolved.issue,/2 unresolved inline media references/);
  assert.equal(unresolved.payload,undefined);
  wpImage=asset;
  wpPage={...source,id:2,slug:'legacy-guide'};
  native=null;
  const legacyUrl='https://cdn.shopify.com/s/files/1/001/files/photo.webp?v=10';
  file={...ready,image:{url:legacyUrl}};
  const start=fileLookups.length;
  const legacy=await scan();
  assert.deepEqual(fileLookups.slice(start),['filename:"'+filename+'"','filename:"photo.webp"']);
  assert.equal(legacy.records[0].payload.input.body,input.replaceAll(cdn,legacyUrl));
  sourceBytes=originalBytes='new';
  assert.equal((await run(legacy))[0].status,'review');
  assert.equal(writes,1);
  sourceBytes=originalBytes='old';
  assert.equal((await run(legacy))[0].status,'created');
  assert.equal(writes,2);
});

test('WordPress page previews preserve native-compatible handles and hold storefront routes and aliases',async()=>{
  const origin='https://source.example.com';
  const rows=[
    ['refund_returns','Return and refund policy'],['cart','Cart'],['checkout','Checkout'],
    ['my-account','My account'],['shop','Shop'],['homepage','Home'],['contact-us','Contact Us'],['about-us','About us'],
  ].map(([slug,title],i)=>({id:i+1,slug,title:{rendered:title},status:'publish',link:origin+(slug==='homepage'?'/':'/'+slug+'/'),content:{rendered:'<p>Source page fixture.</p>'}}));
  const query=async document=>{
    if(document.startsWith('query HistoryPermissions'))return {shop:{myshopifyDomain:'target.myshopify.com'},currentAppInstallation:{accessScopes:[{handle:'write_content'}]}};
    assert.match(document,/^query WooReconcilePages/);
    return {pages:connection([{id:'contact',handle:'contact',title:'Contact'},{id:'about',handle:'about',title:'About the shop'}])};
  };
  const fetcher=async()=>new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
  const {records}=await scanAdditional({url:origin},{entity:'pages',authorized:true,crossCheck:true},query,fetcher);
  assert.equal(records[0].payload.input.handle,'refund_returns');
  assert.equal(records[0].payload.input.isPublished,false);
  for(const r of records.slice(1,6)){
    assert.equal(r.issue,'Unsupported content');
    assert.equal(r.payload,undefined);
  }
  assert.equal(records[6].issue,'Content match uncertain.');
  assert.equal(records[7].issue,'Content match uncertain.');
});

test('content reconciliation reads every page and holds normalized legacy aliases',async()=>{
  const requests=[];
  const index=await readContentIndex(async(query,variables)=>{
    assert.match(query,/^query WooReconcilePages/);
    assert.doesNotMatch(query,/\bbody\b/);
    requests.push(variables.after);
    const pages=variables.after?connection([{id:'page-2',handle:'old-contact',title:'  Contact & Support '}]):
      connection([{id:'page-1',handle:'about-us',title:'Our story'}],'next');
    return {pages};
  },'pages');
  assert.deepEqual(requests,[null,'next']);
  const noLookup=()=>assert.fail('Only an exact handle needs a body lookup.');
  assert.equal(await contentMatch(index,{handle:'new-contact',title:'Ｃｏｎｔａｃｔ &amp; Support'},noLookup),'review');
  assert.equal(await contentMatch(index,{handle:'legacy-story',title:'About us'},noLookup),'review');
  assert.equal(await contentMatch(index,{handle:'a-new-page',title:'Different content'},noLookup),'missing');
});

test('matching a page handle preserves changed native content for review',async()=>{
  const input={handle:'about-us',title:'Our story',body:'<p>Source body</p>'};
  const index=await readContentIndex(async()=>({pages:connection([{id:'page-1',handle:input.handle,title:input.title}])}),'pages');
  for(const [native,status] of [[input,'existing'],[{...input,body:'<p>Merchant edit</p>'},'review'],
    [{...input,title:'New title'},'review'],[{...input,handle:'renamed'},'review']]){
    const query=async(document,variables)=>{
      assert.match(document,/^query WooReconcileContent/);
      assert.deepEqual(variables,{id:'page-1'});
      return {node:{id:'page-1',__typename:'Page',...native}};
    };
    assert.equal(await contentMatch(index,input,query),status);
  }
  assert.equal(await contentMatch(index,input,async()=>({node:null})),'review');
});

test('article reconciliation checks the exact destination blog and fails closed on incomplete reads',async()=>{
  const index=await readContentIndex(async(query,variables)=>{
    assert.match(query,/\barticles\(first:/);
    assert.deepEqual(variables,{after:null});
    return {articles:connection([{id:'article-1',handle:'renamed',title:'Skin care guide',blog:{id:blogId}}])};
  },'posts',blogId);
  assert.equal(await contentMatch(index,{handle:'skin-care-guide',title:'Skin Care Guide'}),'review');
  const input={blogId,handle:'renamed',title:'Skin care guide',body:'<p>Guide</p>',summary:'<p>Summary</p>'};
  const article={...input,id:'article-1',__typename:'Article',blog:{id:blogId}};
  assert.equal(await contentMatch(index,input,async()=>({node:article})),'existing');
  assert.equal(await contentMatch(index,input,async()=>({node:{...article,blog:{id:'gid://shopify/Blog/2'}}})),'review');
  assert.equal(await contentMatch(index,input,async()=>({node:{...article,summary:'<p>Edited summary</p>'}})),'review');
  await assert.rejects(readContentIndex(async()=>({pages:connection([{id:'page-1',handle:'a',title:'A'},{id:'page-2',handle:'a',title:'A'}])}),'pages'));
  await assert.rejects(readContentIndex(async()=>({articles:connection([{id:'article-1',handle:'renamed',title:'Missing blog'}])}),'posts',blogId));
  await assert.rejects(readContentIndex(async()=>({pages:connection([{id:'page-1',handle:'a',title:'A'}],'stalled')}),'pages'));
});

test('content execution rechecks both saved receipts and records already matched by preview',async()=>{
  const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
  const input={handle:'about-us',title:'Our story',body:'<p>Source body</p>'},token='a'.repeat(64);
  for(const [skip,native,expected] of [[false,input,'skipped'],[false,{...input,body:'<p>Merchant edit</p>'},'review'],[true,null,'review']]){
    let lock={pending:null,recent:[token],cursor:null},digest=0,writes=0;
    const query=async(document,variables)=>{
      if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_content'}]}};
      if((document.startsWith('query ReadAppField')&&variables.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:{value:JSON.stringify(lock),compareDigest:String(digest)}}};
      if((document.startsWith('mutation WriteAppField')&&variables.fields[0].key==='history_pending_v1')){
        assert.equal(variables.fields[0].compareDigest,String(digest));
        lock=JSON.parse(variables.fields[0].value);
        return {metafieldsSet:{metafields:[{compareDigest:String(++digest)}],userErrors:[]}};
      }
      if(document.startsWith('query WooReconcilePages'))return {pages:connection(native?[{id:'page-1',handle:native.handle,title:native.title}]:[])};
      if(document.startsWith('query WooReconcileContent'))return {node:{...native,id:'page-1',__typename:'Page'}};
      if(document.startsWith('mutation'))writes++;
      throw Error('Unexpected query');
    };
    const plan={entity:'pages',shop,records:[{token,skip,position:1,payload:{input}}]};
    const [result]=await executeAdditional(plan,{confirmed:true,query});
    assert.equal(result.status,expected);
    assert.equal(writes,0);
    assert.equal(lock.pending,null);
  }
});

test('new content is verified against the approved body and draft status before acknowledging its write',async()=>{
  const shop={myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'};
  const input={handle:'about-us',title:'Our story',body:'<p>Source body</p>',isPublished:false},id='gid://shopify/Page/1';
  for(const patch of [{},{body:'<p>Changed during save</p>'},{isPublished:true},{metafield:null}]){
    let lock=null,digest=0,writes=0,metafield;
    const query=async(document,variables)=>{
      if(document.startsWith('query HistoryPermissions'))return {shop,currentAppInstallation:{accessScopes:[{handle:'write_content'}]}};
      if((document.startsWith('query ReadAppField')&&variables.key==='history_pending_v1'))return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:lock?{value:JSON.stringify(lock),compareDigest:String(digest)}:null}};
      if((document.startsWith('mutation WriteAppField')&&variables.fields[0].key==='history_pending_v1')){
        lock=JSON.parse(variables.fields[0].value);
        return {metafieldsSet:{metafields:[{compareDigest:String(++digest)}],userErrors:[]}};
      }
      if(document.startsWith('query WooReconcilePages'))return {pages:connection([])};
      if(document.startsWith('mutation HistoryContentCreate')){metafield=variables.input.metafields[0];writes++;return {pageCreate:{page:{id,isPublished:false},userErrors:[]}};}
      if(document.startsWith('query WooReconcileContent'))return {node:{...input,id,__typename:'Page',metafield,...patch}};
      assert.fail(document);
    };
    const [result]=await executeAdditional({entity:'pages',shop,records:[{token:'a'.repeat(64),position:1,payload:{input}}]},{confirmed:true,query});
    const changed=Object.keys(patch).length>0;
    assert.equal(result.status,changed?'review':'created');
    assert.equal(Boolean(lock.pending),changed);
    assert.equal(writes,1);
  }
});
