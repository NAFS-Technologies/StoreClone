import {sourceSeo,shippingMetadata} from './fidelity.js';
import {publicHttps,toProduct,selectProducts,descriptionHtml} from './catalog.js';

const PAGE=100,MAX=50000;
const arr=x=>Array.isArray(x)?x:[];
const str=x=>typeof x==='string'?x:'';
const uniq=x=>[...new Set(x.filter(Boolean))];
const safeSlug=(x,id)=>str(x).toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,230)||'woo-'+id;
const isId=x=>Number.isSafeInteger(x)&&x>0;
const cash=x=>typeof x==='string'&&/^\d+(?:\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x));
const money=(x,fx)=>{if(!cash(x)||!Number.isFinite(fx)||fx<=0)throw Error('Invalid source price or conversion rate');const n=Number(x)*fx;if(!Number.isFinite(n)||n>999999999)throw Error('Price exceeds safe bounds');return n.toFixed(2)};
export function connection(source,key,secret){
  const u=publicHttps(source);
  if(u.search||u.hash||!/^(?:\/[A-Za-z0-9_.~-]+)*\/?$/.test(u.pathname))throw Error('Enter the canonical WooCommerce HTTPS installation URL');
  if(!/^ck_[a-f0-9]{40}$/i.test(key)||!/^cs_[a-f0-9]{40}$/i.test(secret))throw Error('Use a dedicated read-only WooCommerce REST key and secret');
  return {url:u.origin+u.pathname.replace(/\/+$/,''),key,secret};
}
// Runs in Shopify's hosted extension worker. Never use query-string credentials,
// persistent storage, a proxy, cookies or automatic authenticated redirects.
export function wooRead(conn,fetcher=fetch){
  const basic='Basic '+btoa(conn.key+':'+conn.secret);
  return async(path,params={})=>{
    if(!/^(?:products(?:\/(?:categories|brands|reviews|\d+\/variations))?|settings\/(?:general\/woocommerce_(?:currency|calc_taxes)|products\/woocommerce_(?:weight|dimension)_unit|tax\/woocommerce_prices_include_tax)|orders(?:\/\d+\/refunds)?|customers|coupons|taxes(?:\/classes)?|shipping\/zones(?:\/\d+\/(?:locations|methods))?)$/.test(path))throw Error('Unsupported WooCommerce resource');
    const url=new URL(conn.url+'/wp-json/wc/v3/'+path);
    for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
    let response;
    for(let attempt=0;attempt<4;attempt++){
      try{response=await fetcher(url.href,{method:'GET',headers:{Authorization:basic,Accept:'application/json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)})}
      catch{throw Error('WooCommerce could not be reached. Check the canonical HTTPS URL, REST permissions and CORS for https://extensions.shopifycdn.com. No proxy is used.')}
      if(![429,502,503,504].includes(response.status))break;
      if(attempt<3)await new Promise(r=>setTimeout(r,300*2**attempt));
    }
    if(!response.ok)throw Error('WooCommerce returned HTTP '+response.status+'. Verify read permission and REST API access.');
    // Keep upstream bodies and errors out of UI diagnostics.
    let body;try{body=await response.json()}catch{throw Error('WooCommerce returned an invalid REST response')}
    if(!body||typeof body!=='object'||body.code)throw Error('WooCommerce returned an unexpected REST response');
    return {body,total:response.headers?.get('x-wp-total'),pages:response.headers?.get('x-wp-totalpages')};
  }
}
export async function wooPages(read,path,{cap=MAX,params={},onPage=()=>{},stop=()=>false,limit=cap}={}){
  const out=[];let total=null,last=0;
  for(let page=1;page<=Math.ceil(cap/PAGE)+1;page++){
    if(stop())throw Error('Scan stopped. Reconnect and start a new preview.');
    const r=await read(path,{per_page:PAGE,page,orderby:'id',order:'asc',...params});
    if(!Array.isArray(r.body)||r.body.length>PAGE)throw Error('WooCommerce list response invalid');
    if(r.total!=null||r.pages!=null){
      const n=Number(r.total),p=Number(r.pages);
      if(r.total==null||r.pages==null||!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(p)||p!==Math.ceil(n/PAGE)||n>cap&&limit===cap)throw Error('Source pagination exceeds configured limits');
      if(total!==null&&total!==n)throw Error('Source changed while scanning. Generate a fresh preview.');
      total=n;
    }
    for(const row of r.body){
      if(!isId(row?.id)||row.id<=last)throw Error('WooCommerce pagination changed or repeated');
      last=row.id;out.push(row);if(out.length>=limit)break;
    }
    onPage(out.length,total);
    if(out.length>=limit&&limit<cap)return out;
    if(total!==null&&out.length>=total||r.body.length<PAGE){
      if(total!==null&&out.length!==total)throw Error('WooCommerce count did not reconcile');
      return out;
    }
    if(out.length>=cap)throw Error('Source exceeds the scan limit or omitted pagination totals at the limit');
  }
  throw Error('Source pagination exceeded the scan limit');
}
function normalized(p,vars,fx,location){
  if(!p.name||!['simple','variable'].includes(p.type)||p.downloadable===true)throw Error('Unsupported WooCommerce product type');
  const isVariable=p.type==='variable';
  const attrs=isVariable?arr(p.attributes).filter(a=>a.variation===true):[{name:'Title'}];
  if(!attrs.length||attrs.length>3||attrs.some(a=>!str(a.name).trim())||new Set(attrs.map(a=>a.name)).size!==attrs.length)throw Error('Unsupported or ambiguous variant attributes');
  const variants=isVariable?vars:[p];
  if(!variants.length||variants.length>250||isVariable&&Array.isArray(p.variations)&&(p.variations.length!==variants.length||p.variations.some(id=>!variants.some(v=>v.id===id))))throw Error('Missing or excessive variations');
  const images=arr(p.images).map(i=>({id:i.id,src:i.src,alt:i.alt}));
  const combos=new Set(),stock=[];
  const mapped=variants.map(v=>{
    if(v.downloadable===true||isVariable&&v.status&&v.status!=='publish')throw Error('Disabled or downloadable variant');
    const options=attrs.map(a=>{
      if(!isVariable)return 'Default Title';
      const match=arr(v.attributes).filter(b=>a.id?b.id===a.id:b.name===a.name);
      if(match.length!==1||!str(match[0].option).trim())throw Error('Wildcard or missing variation option');
      return str(match[0].option).trim();
    });
    const tuple=JSON.stringify(options);if(combos.has(tuple))throw Error('Duplicate variation combination');combos.add(tuple);
    if(v.image?.src&&!images.some(i=>i.id===v.image.id))images.push({id:v.image.id,src:v.image.src,alt:v.image.alt});
    const price=money(v.price,fx),compareAtPrice=cash(v.regular_price)&&Number(v.regular_price)>Number(v.price)?money(v.regular_price,fx):undefined;
    let quantity=null;
    if(location){
      if(isVariable&&(v.manage_stock==='parent'||p.manage_stock===true&&v.manage_stock!==true))throw Error('Shared parent stock requires manual allocation');
      if(v.manage_stock===true){if(!Number.isSafeInteger(v.stock_quantity))throw Error('Tracked stock is unknown');quantity=v.stock_quantity}
    }
    stock.push({quantity,policy:['yes','notify'].includes(v.backorders??p.backorders)?'CONTINUE':'DENY'});
    const out={price,compare_at_price:compareAtPrice,sku:v.sku,barcode:v.global_unique_id,featured_image:v.image?.id?{id:v.image.id}:undefined};
    options.forEach((name,i)=>out['option'+(i+1)]=name);return out;
  });
  return {product:{handle:safeSlug(p.slug,p.id),title:p.name,body_html:p.description||p.short_description,product_type:arr(p.categories)[0]?.name||'',vendor:arr(p.brands)[0]?.name||'',tags:uniq(arr(p.tags).map(t=>t.name)),options:attrs.map(a=>({name:a.name})),variants:mapped,images},stock};
}

function productMetadata(p,variants,input,fx,units){
 const meta=x=>new Map(arr(x.meta_data).filter(m=>typeof m?.key==='string'&&['string','number'].includes(typeof m.value)).map(m=>[m.key,String(m.value)]));
 const fields=meta(p),plain=(x,n)=>descriptionHtml(String(x||'')).replace(/<[^>]*>/g,' ').trim().slice(0,n);
 const title=plain(fields.get('_yoast_wpseo_title')||fields.get('rank_math_title')||p.yoast_head_json?.title,70);
 const description=plain(fields.get('_yoast_wpseo_metadesc')||fields.get('rank_math_description')||p.yoast_head_json?.description,320);
 const seo={...(title&&!title.includes('%%')?{title}:{}),...(description&&!description.includes('%%')?{description}:{})};
 if(Object.keys(seo).length)input.seo=seo;
 const metafields=[],short=plain(p.short_description,20000);
 if(short)metafields.push({namespace:'woocommerce',key:'short_description',type:'multi_line_text_field',value:short});
 const attrs=arr(p.attributes).filter(a=>!a.variation&&str(a.name).trim()).slice(0,100).map(a=>({name:str(a.name).slice(0,255),values:arr(a.options).slice(0,100).map(v=>str(v).slice(0,255)).filter(Boolean)}));
 if(attrs.length&&JSON.stringify(attrs).length<=32000)metafields.push({namespace:'woocommerce',key:'attributes',type:'json',value:JSON.stringify(attrs)});
 if(metafields.length)input.metafields=metafields;
 for(let i=0;i<input.variants.length;i++){
  const v=variants[i],dest=input.variants[i];if(!v)continue;
  const fields=meta(v),cost=fields.get('_wc_cog_cost')||fields.get('_alg_wc_cog_cost');
  if(cash(cost))dest.inventoryItem.cost=money(cost,fx);
  if(typeof v.virtual==='boolean')dest.inventoryItem.requiresShipping=!v.virtual;
  if(['taxable','none'].includes(v.tax_status))dest.taxable=v.tax_status==='taxable';
  const shipping=shippingMetadata(p,v,units);Object.assign(dest.inventoryItem,shipping.inventoryItem);if(shipping.metafields.length)dest.metafields=[...(dest.metafields||[]),...shipping.metafields];
 }
}

export async function prepareWooImport(conn,{percentage=100,fx=1,location='',demo=false,fields={},auditExisting=false,onPage=()=>{},stop=()=>false}={},destination,fetcher=fetch){
  if(!Number.isInteger(percentage)||percentage<1||percentage>100)throw Error('Enter a whole percentage from 1 to 100');
  if(!Number.isFinite(fx)||fx<=0||fx>1000000)throw Error('Enter a valid currency multiplier');
  const read=wooRead(conn,fetcher),target=await destination();
  const sourceCurrency=(await read('settings/general/woocommerce_currency')).body.value;
  if(!/^[A-Z]{3}$/.test(sourceCurrency||''))throw Error('Source currency could not be verified');
  if(location&&!target.locations?.some(l=>l.id===location))throw Error('Choose an existing destination location');
  const raw=await wooPages(read,'products',{onPage:(n,t)=>onPage('Products',n,t),stop});
  const categories=await wooPages(read,'products/categories',{onPage:(n,t)=>onPage('Categories',n,t),stop});
  const sampled=selectProducts(raw.map(p=>({...p,product_type:arr(p.categories)[0]?.name||''})),percentage);
  const selected=demo?sampled.slice(0,20):sampled;
  const handleCounts=new Map();for(const p of selected){const h=safeSlug(p.slug,p.id);handleCounts.set(h,(handleCounts.get(h)||0)+1)}
  const products=[],warnings=[],byCategory=new Map(),brands=new Map(),seen=new Set();
  const units={};
  if(fields.metadata!==false&&selected.some(p=>p.type==='variable'||p.weight||Object.values(p.dimensions||{}).some(Boolean))){
   for(const k of ['weight','dimension'])try{const r=await read('settings/products/woocommerce_'+k+'_unit');units[k]=r.body.value}catch{warnings.push('WooCommerce '+k+' unit could not be verified; affected measurements are omitted.')}
  }
  for(const p of selected){
    if(stop())throw Error('Scan stopped. Reconnect and start a new preview.');
    const handle=safeSlug(p.slug,p.id),row={handle,title:str(p.name)||'Product '+p.id,sourceId:'woo:'+p.id};
    try{
      if(handleCounts.get(handle)>1||seen.has(handle))throw Error('Duplicate normalized source handle; both records excluded');
      seen.add(handle);
      const identity=JSON.stringify([conn.url,row.sourceId]),mapped=target.productMappings?.get(identity);
      if(target.productMappings?.has(identity)&&!mapped)throw Error('Multiple destination products share this migration identity');
      const existingId=mapped?.id||target.products.get(handle);
      if(existingId&&(!auditExisting||!mapped)){products.push({...row,existingId,...(mapped?{destinationHandle:mapped.handle}:{})});}
      else{
        const vars=p.type==='variable'?await wooPages(read,'products/'+p.id+'/variations',{cap:250,stop}):[];
        const {product,stock}=normalized(p,vars,fx,location);
        const input=toProduct(product,conn.url);
        if(fields.metadata!==false)productMetadata(p,p.type==='variable'?vars:[p],input,fx,units);
        if(fields.images===false){delete input.files;for(const v of input.variants||[])delete v.file;}
        if(fields.description===false)delete input.descriptionHtml;
        if(fields.vendor===false)delete input.vendor;
        if(fields.tags===false)delete input.tags;
        if(location)for(let i=0;i<input.variants.length;i++){const v=input.variants[i],s=stock[i];if(s.quantity!==null){v.inventoryItem.tracked=true;v.inventoryQuantities=[{locationId:location,name:'available',quantity:s.quantity}];v.inventoryPolicy=s.policy}}
        if(existingId){const {status,...expectedInput}=input;products.push({...row,existingId,destinationHandle:mapped.handle,expectedInput});}else products.push({...row,input});
      }
      for(const c of arr(p.categories)){const a=byCategory.get(c.id)||[];a.push(handle);byCategory.set(c.id,a);}
      for(const b of arr(p.brands)){if(!isId(b.id)||!str(b.name))continue;const a=brands.get(b.id)||{...b,name:b.name,slug:b.slug,handles:[]};a.handles.push(handle);brands.set(b.id,a)}
    }catch(e){products.push({...row,issue:e.message});}
    onPage('Preparing products',products.length,selected.length);
  }
  const collections=[],occupied=new Set();
  if(brands.size&&fields.metadata!==false&&!demo&&fields.collections!==false){try{const terms=await wooPages(read,'products/brands',{cap:5000,stop});for(const b of terms){const prev=brands.get(b.id);if(prev&&str(b.name))brands.set(b.id,{...prev,...b,handles:prev.handles})}}catch{warnings.push('Full brand term metadata is unavailable; product brand associations are retained.')}}
  if(!demo&&fields.collections!==false){
    for(const [kind,c,handles] of [...categories.map(c=>['category',c,byCategory.get(c.id)||[]]),...[...brands].map(([id,b])=>['brand',{...b,id},b.handles])]){
      if(!handles.length&&(kind!=='category'||percentage!==100))continue;
      let handle=safeSlug(kind==='brand'?'brand-'+(c.slug||c.name):c.slug,c.id);
      if(occupied.has(handle))handle=safeSlug(handle+'-'+kind+'-'+c.id,c.id);
      occupied.add(handle);
      const row={handle,title:c.name,sourceId:'woo:'+kind+':'+c.id,...(!handles.length?{emptySource:true}:{})};
      const identity=JSON.stringify([conn.url,row.sourceId]),mapped=target.collectionMappings?.get(identity);if(target.collectionMappings?.has(identity)&&!mapped){collections.push({...row,issue:'Multiple destination collections share this migration identity'});continue}
      const existingId=mapped?.id||target.collections.get(handle);if(existingId&&(!auditExisting||!mapped)){collections.push({...row,existingId,...(mapped?{destinationHandle:mapped.handle}:{})});continue}
      if(handles.length>2500){collections.push({...row,issue:'More than 2,500 selected members; use a smaller migration sample'});continue}
      let image;try{if(c.image?.src&&fields.images!==false)image={src:publicHttps(c.image.src,conn.url).href,altText:str(c.image.alt)}}catch{}
      const input={handle,title:c.name,descriptionHtml:descriptionHtml(c.description),...(fields.metadata!==false&&sourceSeo(c)?{seo:sourceSeo(c)}:{}),...(image?{image}:{})};
      if(existingId)collections.push({...row,existingId,destinationHandle:mapped.handle,handles,expectedInput:input});else collections.push({...row,handles,input});
    }
  }
  warnings.push('New products are drafts. Existing handles are preserved. Source stock may change before import; re-scan after cutover.');
  warnings.push('WooCommerce requires source REST CORS access. Credentials are never retained by StoreClone.');
  if(!location)warnings.push('Inventory tracking is disabled on newly imported variants unless a destination stock location is explicitly selected.');
  if(sourceCurrency!==target.currency)warnings.push('Source '+sourceCurrency+' and destination '+target.currency+' differ; verify the conversion multiplier.');
  return {platform:'woocommerce',origin:conn.url,target,products,collections,warnings,sourceCurrency,fx,demo,sourceProductCount:raw.length};
}
