import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {publicUrl} from './security.mjs';
const MAX_FILE=800000,MAX_BACKUP=1400000,MAX_PRODUCTS=10000;
const str=(v,n=255)=>String(v??'').slice(0,n);
const slug=v=>String(v??'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,200);
const hash=v=>createHash('sha256').update(v).digest('hex');
export function parseCSV(input){
  if(typeof input!=='string'||Buffer.byteLength(input)>MAX_FILE)throw Error('CSV must be under 800 KB');
  const text=input.replace(/^\uFEFF/,'');let row=[],cell='',quoted=false,closed=false,rows=[];
  const push=()=>{row.push(cell);cell='';closed=false;if(row.length>100)throw Error('CSV exceeds 100 columns')};
  const finish=()=>{push();if(row.some(v=>v.trim()))rows.push(row);row=[];if(rows.length>30001)throw Error('CSV exceeds 30,000 rows')};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){if(c==='"'){if(text[i+1]==='"'){cell+='"';i++}else{quoted=false;closed=true}}else cell+=c;continue}
    if(c===','){push();continue}
    if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;finish();continue}
    if(closed)throw Error('Invalid CSV quoting');
    if(c==='"'){if(cell)throw Error('Invalid CSV quoting');quoted=true;continue}
    cell+=c;
  }
  if(quoted)throw Error('Unclosed CSV quoted field');
  if(cell||row.length||closed)finish();
  if(rows.length<2)throw Error('CSV requires a header and at least one product row');
  const headers=rows.shift().map(h=>h.trim().toLowerCase());
  if(new Set(headers).size!==headers.length)throw Error('CSV contains duplicate headers');
  if(!headers.includes('handle')&&!headers.includes('title'))throw Error('CSV must have a Handle or Title column');
  return rows.map((r,i)=>{if(r.length>headers.length)throw Error('Too many columns in CSV row '+(i+2));return Object.fromEntries(headers.map((h,j)=>[h,r[j]??'']))});
}
function value(r,...names){for(const n of names)if(r[n]!==undefined&&r[n]!=='')return r[n];return ''}
function money(v){if(v==='')return undefined;const x=Number(v);if(!/^\d+(?:\.\d+)?$/.test(v)||!Number.isFinite(x)||x>999999999)throw Error('Invalid price');return x.toFixed(2)}
function image(v){if(!v)return null;try{return publicUrl(v).href}catch{return null}}
function addImage(p,url,alt){if(!url)return;const safe=image(url);if(!safe){p.imageWarnings++;return}if(!p.images.some(i=>i.url===safe)){if(p.images.length>=250){p.incomplete=true;p.incompleteReason='More than 250 images';return}p.images.push({id:hash(safe),url:safe,alt:str(alt)})}}
export function csvCatalog(input,label){
  const name=str(label,80).trim();if(!name)throw Error('Enter a stable catalog name');
  const source='csv:'+hash(name.toLowerCase()),products=new Map(),collectionMap=new Map();
  const rows=parseCSV(input),warnings=['CSV is a catalog-only source. Stock, costs, private metafields, orders and customers are not imported. Confirm the file currency before pricing import.'];
  for(const [i,r] of rows.entries()){
    const title=value(r,'title','product title').trim(),handle=slug(value(r,'handle')||title);
    if(!handle)throw Error('Missing product handle/title in row '+(i+2));
    let p=products.get(handle);
    if(!p){
      if(!title)throw Error('The first row for '+handle+' must have a title');
      if(products.size>=MAX_PRODUCTS)throw Error('CSV exceeds 10,000 products');
      p={id:'csv:'+handle,title:str(title),handle,descriptionHtml:str(value(r,'body (html)','description'),60000),vendor:str(value(r,'vendor','brand')),productType:str(value(r,'type','product type')),tags:value(r,'tags').split(',').map(s=>str(s.trim())).filter(Boolean),options:[],variants:[],images:[],imageWarnings:0,seo:{title:str(value(r,'seo title'),70),description:str(value(r,'seo description'),320)},incomplete:false};
      const category=value(r,'product category');if(/^gid:\/\/shopify\/TaxonomyCategory\/[a-z0-9-]+$/i.test(category))p.category=category;
      products.set(handle,p);
    }else if(title&&title!==p.title){p.incomplete=true;p.incompleteReason='Conflicting titles share the same handle'}
    addImage(p,value(r,'image src','image url'),value(r,'image alt text'));
    const vImage=value(r,'variant image');addImage(p,vImage,'');
    const collection=value(r,'collection').trim();if(collection){const h=slug(collection);if(h){if(!collectionMap.has(h))collectionMap.set(h,{id:'csv:collection:'+h,handle:h,title:str(collection),descriptionHtml:'',members:[]});const c=collectionMap.get(h);if(!c.members.includes(p.id))c.members.push(p.id)}}
    // Shopify CSV may contain additional image-only rows. Do not invent variants from them.
    const variantData=['variant sku','sku','variant price','price','variant barcode','barcode','option1 value','option2 value','option3 value','variant compare at price','compare at price'].some(k=>value(r,k)!=='');
    if(!variantData&&p.variants.length)continue;
    if(!variantData&&!title)continue;
    const pairs=[];
    for(let j=1;j<=3;j++){
      const n=value(r,'option'+j+' name'),v=value(r,'option'+j+' value');
      if(!n&&!v)continue;
      const optionName=n||p.options[j-1]?.name;if(!optionName||!v){p.incomplete=true;p.incompleteReason='Missing variant option name or value';continue}
      pairs.push({optionName:str(optionName,100),name:str(v,255)});
    }
    if(!pairs.length)pairs.push({optionName:'Title',name:'Default Title'});
    if(p.options.length&&JSON.stringify(p.options.map(o=>o.name))!==JSON.stringify(pairs.map(o=>o.optionName))){p.incomplete=true;p.incompleteReason='Inconsistent option names'}
    if(!p.options.length)p.options=pairs.map((o,j)=>({name:o.optionName,position:j+1,values:[]}));
    pairs.forEach((o,j)=>{const opt=p.options[j];if(opt&&!opt.values.includes(o.name))opt.values.push(o.name)});
    const key=JSON.stringify(pairs);
    if(p.variants.some(v=>JSON.stringify(v.optionValues)===key)){p.incomplete=true;p.incompleteReason='Duplicate option combination';continue}
    if(p.variants.length>=250){p.incomplete=true;p.incompleteReason='More than 250 variants';continue}
    try{
      const price=money(value(r,'variant price','price')),compareAtPrice=money(value(r,'variant compare at price','compare at price'));
      p.variants.push({id:p.id+':'+hash(key).slice(0,16),optionValues:pairs,sku:str(value(r,'variant sku','sku'))||undefined,barcode:str(value(r,'variant barcode','barcode'))||undefined,price,compareAtPrice,imageId:vImage?hash(image(vImage)||''):undefined});
    }catch{p.incomplete=true;p.incompleteReason='Invalid variant price'}
  }
  const result=[...products.values()].map(({imageWarnings,...p})=>{if(!p.variants.length){p.incomplete=true;p.incompleteReason=p.incompleteReason||'No supported variant rows'}if(imageWarnings)warnings.push(p.handle+': '+imageWarnings+' invalid image URLs excluded');return p});
  return {platform:'csv',source,sourceLabel:'CSV · '+name,products:result,collections:[...collectionMap.values()],assets:[],menus:[],currency:null,warnings};
}
function portable(scan){
  const {products,collections,assets,menus}=scan;
  return {
    platform:'backup',source:scan.source,sourceLabel:scan.sourceLabel||scan.source,publicOrigin:scan.publicOrigin,currency:scan.currency||null,
    products:products.map(p=>{
      const {metafields,...rest}=p;
      return {...rest,variants:(p.variants||[]).map(v=>{const {inventory,cost,tracked,metafields,...safe}=v;return safe})};
    }),
    collections:collections.map(c=>{const {metafields,...rest}=c;return rest}),
    assets,menus:menus||[],
    warnings:[...(scan.warnings||[]).slice(0,100),'Restored snapshot is catalog-only and may be stale. Exact inventory, costs and private metafields are excluded.']
  };
}
const sign=(value,key)=>createHmac('sha256',key).update('storeclone-catalog-v1:').update(value).digest('hex');
export function exportSnapshot(scanJob,shop,key){
  const data={version:1,shop,sourceShop:scanJob.data.sourceShop||null,catalog:portable(scanJob.result)};
  const payload=Buffer.from(JSON.stringify(data)).toString('base64url');
  if(payload.length>MAX_BACKUP)throw Error('Snapshot exceeds 1.4 MB portable export limit; use a smaller source catalog');
  return {format:'storeclone-catalog',version:1,payload,signature:sign(payload,key)};
}
export function restoreSnapshot(input,shop,key,linked){
  if(typeof input!=='string'||Buffer.byteLength(input)>MAX_BACKUP+1024)throw Error('Snapshot file exceeds 1.4 MB limit');
  let b;try{b=JSON.parse(input)}catch{throw Error('Invalid snapshot file')}
  if(b.format!=='storeclone-catalog'||b.version!==1||typeof b.payload!=='string'||typeof b.signature!=='string'||!/^[a-f0-9]{64}$/.test(b.signature))throw Error('Invalid StoreClone backup');
  const actual=Buffer.from(b.signature,'hex'),expected=Buffer.from(sign(b.payload,key),'hex');
  if(!timingSafeEqual(actual,expected))throw Error('Backup signature is invalid');
  const data=JSON.parse(Buffer.from(b.payload,'base64url').toString());
  if(data.shop!==shop)throw Error('Backup belongs to another destination store');
  if(data.sourceShop&&!linked(shop,data.sourceShop))throw Error('Original source authorization was revoked');
  return {catalog:data.catalog,sourceShop:data.sourceShop};
}
const stable=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(stable).join(',')+']':'{'+Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';
export function snapshotDiff(before,after,limit=100){
  if(before.source!==after.source)throw Error('Compare snapshots of the same source catalog');
  const fields=['title','handle','descriptionHtml','vendor','productType','category','tags','options','variants','images','seo','metafields','status'];
  const old=new Map(before.products.map(p=>[p.id,p])),next=new Map(after.products.map(p=>[p.id,p]));
  const changes=[],counts={added:0,changed:0,removed:0,unchanged:0};
  const add=(id,title,action,fields=[])=>{counts[action]++;if(action!=='unchanged'&&changes.length<limit)changes.push({id,title,action,fields})};
  for(const p of after.products){
    const prior=old.get(p.id);if(!prior){add(p.id,p.title,'added');continue}
    const changed=fields.filter(k=>stable(prior[k])!==stable(p[k]));add(p.id,p.title,changed.length?'changed':'unchanged',changed);
  }
  for(const p of before.products)if(!next.has(p.id))add(p.id,p.title,'removed');
  return {counts,changes,truncated:counts.added+counts.changed+counts.removed>changes.length};
}
