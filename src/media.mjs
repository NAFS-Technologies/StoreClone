import {createHash} from 'node:crypto';
import {load} from 'cheerio';
import {safeGet,publicUrl} from './security.mjs';
import {checked,pages} from './shopify.mjs';

export function candidateImage(value,origin){
  if(typeof value!=='string'||!value.trim())return null;
  try{const u=publicUrl(new URL(value,origin).href);u.hash='';return u.href}catch{return null}
}
export function rasterFormat(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<12)throw Error('Not a supported raster image');
  if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return {mime:'image/png',ext:'png'};
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return {mime:'image/jpeg',ext:'jpg'};
  if(['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString()))return {mime:'image/gif',ext:'gif'};
  if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')return {mime:'image/webp',ext:'webp'};
  throw Error('Unsupported image format; SVG, HTML, and executable content are not uploaded');
}
const digest=s=>createHash('sha256').update(s).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const safeText=(v,n=255)=>String(v??'').trim().slice(0,n);
function srcset(value){return String(value||'').split(',').map(x=>x.trim().split(/\s+/)[0]).filter(Boolean).at(-1)}
export function discoverContent(html,origin){
  const $=load(html),assets=[],seen=new Set();
  const add=(value,info)=>{
    const url=candidateImage(value,origin);if(!url||assets.length>=500)return;
    const key=info.group+'|'+info.device+'|'+url;if(seen.has(key))return;seen.add(key);
    assets.push({id:digest(key),url,...info});
  };
  $('main img, [id*="slideshow"] img, [id*="banner"] img, [class*="slideshow"] img, [class*="banner"] img').each((index,el)=>{
    const img=$(el),section=img.closest('[id*="slideshow"],[id*="banner"],[class*="slideshow"],[class*="banner"]');
    const slide=img.closest('[class*="slide"],[id*="slide"]');
    const parent=slide.length?slide:section.length?section:img.parent();
    const group=safeText(parent.attr('id')||parent.attr('data-slide-id')||'image-'+index,100);
    const base={group,alt:safeText(img.attr('alt')),kind:section.length?'banner-candidate':'homepage-image',heading:safeText(parent.find('h1,h2,h3').first().text(),200),link:safeText(parent.find('a[href]').first().attr('href')||img.closest('a[href]').attr('href'),1000),cta:safeText(parent.find('a[href]').first().text(),100)};
    const picture=img.closest('picture');
    picture.find('source').each((_,el)=>{const source=$(el);add(srcset(source.attr('srcset')||source.attr('data-srcset')),{...base,device:/max-width|mobile/i.test(source.attr('media')||'')?'mobile':'desktop'})});
    add(srcset(img.attr('srcset')||img.attr('data-srcset'))||img.attr('data-src')||img.attr('src'),{...base,device:'desktop'});
  });
  const menus=[];
  function walk(ul,depth=1){
    if(depth>3)return [];
    const out=[];
    ul.children('li').each((_,el)=>{
      if(out.length>=100)return;const li=$(el),link=li.children('a[href]').first().length?li.children('a[href]').first():li.children('details').children('summary').children('a[href]').first();
      const children=walk(li.children('ul').first().length?li.children('ul').first():li.find('ul').first(),depth+1);
      if(link.length&&safeText(link.text()))out.push({title:safeText(link.text()),url:safeText(link.attr('href'),1000),items:children});
      else if(children.length)out.push(...children.slice(0,100-out.length));
    });
    return out;
  }
  $('header nav, footer nav, main nav').each((i,el)=>{
    if(menus.length>=8)return;const nav=$(el),list=nav.find('ul').first();
    let items=list.length?walk(list):[];
    if(!items.length)items=nav.find('a[href]').toArray().slice(0,100).map(el=>({title:safeText($(el).text()),url:safeText($(el).attr('href'),1000),items:[]})).filter(x=>x.title&&x.url);
    if(items.length)menus.push({id:'public-menu-'+i,handle:'storeclone-menu-'+(i+1),title:safeText(nav.attr('aria-label')||'Imported navigation '+(i+1)),items});
  });
  return {assets,menus};
}
export async function discoverAdminMenus(api,shop){
  const fields='title type url resourceId tags items{title type url resourceId tags items{title type url resourceId tags}}';
  return pages(async after=>(await api.gql(shop,'query Menus($after:String){menus(first:25,after:$after){nodes{id handle title items{'+fields+'}} pageInfo{hasNextPage endCursor}}}',{after})).menus,1000);
}
export function safeMenuHandle(handle){
  const slug=String(handle).toLowerCase().replace(/[^a-z0-9-]/g,'-').replace(/^-+|-+$/g,'').slice(0,100);
  return 'storeclone-'+(slug||'navigation');
}
export function linkTarget(value,origin,handles,ids,collectionIds,resourceId,kind){
  if(resourceId&&kind==='PRODUCT'&&ids.has(resourceId))return {type:'PRODUCT',resourceId:ids.get(resourceId)};
  if(resourceId&&kind==='COLLECTION'&&collectionIds.has(resourceId))return {type:'COLLECTION',resourceId:collectionIds.get(resourceId)};
  if(!value)return null;
  let u;
  try{u=publicUrl(new URL(value,origin).href)}catch{return null}
  if(u.origin!==new URL(origin).origin)return null;
  if(u.pathname==='/'&&!u.search)return {type:'FRONTPAGE'};
  if(u.pathname==='/collections/all'&&!u.search)return {type:'CATALOG'};
  const m=u.pathname.match(/^\/(products|collections)\/([a-z0-9-]+)\/?$/i);
  if(!m)return null;
  const sourceId=handles.get(m[1]+':'+m[2]);
  const id=(m[1]==='products'?ids:collectionIds).get(sourceId);
  return id?{type:m[1]==='products'?'PRODUCT':'COLLECTION',resourceId:id}:null;
}
export function menuItems(items,origin,handles,ids,collectionIds,depth=1){
  const out=[],skipped=[];
  for(const item of items||[]){
    if(depth>3){skipped.push(item.title);continue}
    const child=menuItems(item.items,origin,handles,ids,collectionIds,depth+1);
    skipped.push(...child.skipped);
    const mapped=linkTarget(item.url,origin,handles,ids,collectionIds,item.resourceId,item.type);
    if(!mapped){
      skipped.push(item.title);
      // Preserve reachable descendants without retaining invalid links.
      out.push(...child.items);continue;
    }
    out.push({title:safeText(item.title)||'Link',...mapped,items:child.items,...(mapped.type==='COLLECTION'&&item.tags?.length?{tags:item.tags}: {})});
  }
  if(out.length>100)throw Error('Navigation level exceeds 100 items');
  return {items:out,skipped};
}
export async function fileState(api,shop,id){
  const {node}=await api.gql(shop,'query FileState($id:ID!){node(id:$id){... on MediaImage{id fileStatus image{url}}}}',{id});
  return node?.id?node:null;
}
export async function waitFile(api,shop,id,{attempts=12,delay=1000,wait=sleep}={}){
  for(let i=0;i<attempts;i++){
    const file=await fileState(api,shop,id);
    if(!file||file.fileStatus==='FAILED')throw Error('Shopify file missing or failed processing');
    if(file.fileStatus==='READY'&&file.image?.url)return {id,url:file.image.url,status:'READY'};
    if(i+1<attempts)await wait(delay);
  }
  throw Error('Shopify image processing is still pending; inspect Files before retrying');
}
export async function stagedImage(api,shop,asset,{get=safeGet,upload=fetch,cacheGet=()=>null,cacheSet=()=>{},wait=sleep}={}){
  const bytes=await get(asset.originalSource,{binary:true,maxBytes:20_000_000});
  const format=rasterFormat(bytes),hash=digest(bytes),filename='storeclone-'+hash+'.'+format.ext;
  const cached=await cacheGet(hash);
  if(cached){
    const state=await fileState(api,shop,cached);
    if(state)return {...await waitFile(api,shop,cached,{wait}),hash,reused:true};
  }
  const staged=checked(await api.gql(shop,'mutation Stage($input:[StagedUploadInput!]!){stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}} userErrors{field message}}}',{input:[{filename,mimeType:format.mime,httpMethod:'POST',resource:'IMAGE',fileSize:String(bytes.length)}]}),'stagedUploadsCreate').stagedTargets?.[0];
  if(!staged?.url||!staged.resourceUrl)throw Error('No staged upload target returned');
  // Upload URL is from the authenticated Shopify response, not a source document.
  const target=publicUrl(staged.url),resource=publicUrl(staged.resourceUrl);
  if(!['storage.googleapis.com','shopify-staged-uploads.storage.googleapis.com'].includes(target.hostname)&&!target.hostname.endsWith('.myshopify.com')&&!target.hostname.endsWith('.shopify.com')&&!target.hostname.endsWith('.storage.googleapis.com'))throw Error('Unexpected staged upload host');
  const form=new FormData();for(const p of staged.parameters||[])form.append(p.name,p.value);form.append('file',new Blob([bytes],{type:format.mime}),filename);
  const response=await upload(target,{method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(60000)});
  if(!response.ok)throw Error('Staged upload failed ('+response.status+')');
  const created=checked(await api.gql(shop,'mutation File($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{field message}}}',{files:[{originalSource:resource.href,filename,alt:safeText(asset.alt),contentType:'IMAGE',duplicateResolutionMode:'RAISE_ERROR'}]}),'fileCreate').files?.[0];
  if(!created?.id)throw Error('Shopify file ID was not returned');
  await cacheSet(hash,created.id);
  return {...await waitFile(api,shop,created.id,{wait}),hash,reused:false};
}
export async function prepareProductFiles(input,stage){
  const output=structuredClone(input),byUrl=new Map(),fileIds=new Set();
  for(const file of output.files||[]){
    if(!file.originalSource)continue;
    if(!byUrl.has(file.originalSource))byUrl.set(file.originalSource,await stage(file));
  }
  if(output.files)output.files=output.files.flatMap(f=>{
    const id=f.id||byUrl.get(f.originalSource)?.id;
    if(!id||fileIds.has(id))return [];fileIds.add(id);return [{id}];
  });
  for(const v of output.variants||[])if(v.file?.originalSource){
    const file=byUrl.get(v.file.originalSource);
    if(!file)throw Error('Variant image was not selected for the product');
    v.file={id:file.id};
  }
  return {input:output,fileIds:[...fileIds]};
}
export async function productMediaIds(api,shop,id){
  return (await pages(async after=>(await api.gql(shop,'query MediaIds($id:ID!,$after:String){product(id:$id){media(first:100,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id,after})).product.media,2000)).map(m=>m.id);
}
