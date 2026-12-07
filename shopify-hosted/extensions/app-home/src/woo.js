import {translate} from './i18n.js';
import {wooDuplicateMatch,wooSourceConflicts} from './admin.js';
import {sourceSeo,shippingMetadata,metadata,plainDescription} from './fidelity.js';
import {applyCatalogFields,publicHttps,toProduct,selectProducts,descriptionHtml,catalogMapping,existingCatalogRow,wooUploadSource} from './catalog.js';
import {decodeTitleEntities,list as arr,positiveId as isId,sleep,sourceIdentity} from './values.js';
import {wooApiOrigin} from './woo-origin.js';

export {wooApiOrigin} from './woo-origin.js';

const PAGE=100,MAX=50000;
const str=x=>typeof x==='string'?x:'';
const uniq=x=>[...new Set(x.filter(Boolean))];
export const wooProductKey=(origin,id)=>sourceIdentity(origin,'woo:'+id);
export function wooInventoryPolicy(backorders){
 if(backorders==='no')return 'DENY';
 if(backorders==='yes'||backorders==='notify')return 'CONTINUE';
}
const safeSlug=(x,id)=>str(x).toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,230)||'woo-'+id;
const cash=x=>typeof x==='string'&&/^\d+(?:\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x));
const money=(x,fx)=>{if(!cash(x)||!Number.isFinite(fx)||fx<=0)throw Error(translate('z74'));const n=Number(x)*fx;if(!Number.isFinite(n)||n>999999999)throw Error(translate('z75'));return n.toFixed(2)};
export function connection(source,key,secret){
  const u=publicHttps(source);
  if(u.search||u.hash||!/^(?:\/[A-Za-z0-9_.~-]+)*\/?$/.test(u.pathname))throw Error(translate('z76'));
  if(!/^ck_[a-f0-9]{40}$/i.test(key)||!/^cs_[a-f0-9]{40}$/i.test(secret))throw Error(translate('z77'));
  return {url:u.origin+u.pathname.replace(/\/+$/,''),key,secret};
}
export function wooApiConnection(conn){
 const source=connection(conn?.url,conn?.key,conn?.secret);
 return conn.apiUrl===undefined?source:{...source,apiUrl:wooApiOrigin({...source,apiUrl:conn.apiUrl})};
}
// Send credentials only in HTTPS authorization headers to the selected source.
export function wooRead(conn,fetcher=fetch){
  const origin=wooApiOrigin(conn),basic='Basic '+btoa(conn.key+':'+conn.secret);
  return async(path,params={})=>{
    if(!/^(?:products(?:\/(?:categories|brands|reviews|\d+\/variations))?|settings\/(?:general\/woocommerce_(?:currency|calc_taxes)|products\/woocommerce_(?:weight|dimension)_unit|tax\/woocommerce_prices_include_tax)|orders(?:\/\d+\/refunds)?|customers|coupons|taxes(?:\/classes)?|shipping\/zones(?:\/\d+\/(?:locations|methods))?)$/.test(path)&&
       !((typeof STORECLONE_ORDER_AUDIT==='undefined'||STORECLONE_ORDER_AUDIT)&&path==='system_status'))throw Error(translate('z78'));
    const url=new URL(origin+'/wp-json/wc/v3/'+path);
    for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
    for(let attempt=0;attempt<4;attempt++){
      if(attempt)await sleep(300*2**(attempt-1));
      let response;
      try{response=await fetcher(url.href,{method:'GET',cache:'no-store',headers:{Authorization:basic,Accept:'application/json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)})}
      catch{if(attempt===3)throw Error(translate('z79'));continue}
      if(!response.ok){
        if(attempt<3&&[429,502,503,504].includes(response.status))continue;
        throw Error(translate('t10')+response.status+translate('z7a'));
      }
      // Repeat only the read that failed. Keep upstream bodies and errors out of diagnostics.
      let body;
      try{body=await response.json()}catch{if(attempt===3)throw Error(translate('z7c'));continue}
      if(!body||typeof body!=='object'||body.code)throw Error(translate('z7c'));
      return {body,total:response.headers?.get('x-wp-total'),pages:response.headers?.get('x-wp-totalpages')};
    }
  }
}
export async function wooPages(read,path,{cap=MAX,params={},onPage=()=>{},stop=()=>false,limit=cap}={}){
  const out=[];let total=null,last=0;
  for(let page=1;page<=Math.ceil(cap/PAGE)+1;page++){
    if(stop())throw Error(translate('y1t'));
    const r=await read(path,{per_page:PAGE,page,orderby:'id',order:'asc',...params});
    if(!Array.isArray(r.body)||r.body.length>PAGE)throw Error(translate('z7e'));
    if(r.total!=null||r.pages!=null){
      const n=Number(r.total),p=Number(r.pages);
      if(r.total==null||r.pages==null||!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(p)||p!==Math.ceil(n/PAGE)||n>cap&&limit===cap)throw Error(translate('z7k'));
      if(total!==null&&total!==n)throw Error(translate('z7g'));
      total=n;
    }
    for(const row of r.body){
      if(!isId(row?.id)||row.id<=last)throw Error(translate('z7h'));
      last=row.id;out.push(row);if(out.length>=limit)break;
    }
    onPage(out.length,total);
    if(out.length>=limit&&limit<cap)return out;
    if(total!==null&&out.length>=total||r.body.length<PAGE){
      if(total!==null&&out.length!==total)throw Error(translate('z7i'));
      return out;
    }
    if(out.length>=cap)throw Error(translate('z7j'));
  }
  throw Error(translate('z7k'));
}
export const singletonVariationTarget=typeof STORECLONE_APP_HOME==='undefined'||!STORECLONE_APP_HOME;
const matchesAxis=(axis,selection)=>axis.id?selection.id===axis.id:selection.name===axis.name;
function variationOption(axis,variant,infer){
 const matches=arr(variant.attributes).filter(selection=>matchesAxis(axis,selection));
 if(matches.length>1)return '';
 const raw=matches[0]?.option,explicit=str(raw).trim();
 if(!infer)return explicit;
 const allowed=arr(axis.options).map(option=>str(option).trim());
 if(explicit)return !allowed.length||allowed.includes(explicit)?explicit:'';
 return (!matches.length||typeof raw==='string')&&allowed.length===1?allowed[0]:'';
}

// A wildcard is exact only when the complete source contains one child and one possible value.
export function wooSingletonOptions(parent,variants,axes){
 const [child]=variants;
 const allowFallback=variants.length===1&&isId(child.id)&&Array.isArray(parent.variations)&&parent.variations.length===1&&
  parent.variations[0]===child.id&&(child.parent_id==null||child.parent_id===parent.id)&&
  Array.isArray(parent.attributes)&&Array.isArray(child.attributes)&&
  new Set(axes.map(axis=>axis.id||axis.name)).size===axes.length&&
  child.attributes.every(selection=>axes.some(axis=>matchesAxis(axis,selection)));
 if(!allowFallback)return;
 if(!axes.length)return [{name:'Title',value:'Default Title'}];
 if(axes.some(axis=>!variationOption(axis,child,false)))return axes.map(axis=>({...axis,value:variationOption(axis,child,true)}));
}
function normalized(p,vars,fx,location,inferSingleton=true){
  if(!p.name||!['simple','variable'].includes(p.type)||p.downloadable===true)throw Error(translate('z7l'));
  const isVariable=p.type==='variable';
  const hasAxes=isVariable?arr(p.attributes).filter(a=>a.variation===true):[{name:'Title'}];
  const singleton=singletonVariationTarget&&inferSingleton&&isVariable?wooSingletonOptions(p,vars,hasAxes):undefined;
  const attrs=singletonVariationTarget&&singleton||hasAxes;
  if(!attrs.length||attrs.length>3||attrs.some(a=>!str(a.name).trim())||new Set(attrs.map(a=>a.name)).size!==attrs.length)throw Error(translate('z7m'));
  const variants=isVariable?vars:[p];
  if(!variants.length||variants.length>250||isVariable&&Array.isArray(p.variations)&&(p.variations.length!==variants.length||p.variations.some(id=>!variants.some(v=>v.id===id))))throw Error(translate('z7n'));
  const images=arr(p.images).map(i=>({id:i.id,src:i.src,alt:i.alt}));
  const combos=new Set(),stock=[];
  const mapped=variants.map(v=>{
    if(v.downloadable===true||isVariable&&v.status&&v.status!=='publish')throw Error(translate('z7o'));
    const options=attrs.map(a=>{
      if(!isVariable)return 'Default Title';
      if(singletonVariationTarget&&singleton){
        if(!a.value)throw Error(translate('z7p'));
        return a.value;
      }
      const match=arr(v.attributes).filter(b=>a.id?b.id===a.id:b.name===a.name);
      if(match.length!==1||!str(match[0].option).trim())throw Error(translate('z7p'));
      return str(match[0].option).trim();
    });
    const tuple=JSON.stringify(options);if(combos.has(tuple))throw Error(translate('z7q'));combos.add(tuple);
    if(v.image?.src&&!images.some(i=>i.id===v.image.id))images.push({id:v.image.id,src:v.image.src,alt:v.image.alt});
    const price=money(v.price,fx),compareAtPrice=cash(v.regular_price)&&Number(v.regular_price)>Number(v.price)?money(v.regular_price,fx):undefined;
    let quantity=null;
    if(location){
      if(isVariable&&(v.manage_stock==='parent'||p.manage_stock===true&&v.manage_stock!==true))throw Error(translate('z68'));
      if(v.manage_stock===true){if(!Number.isSafeInteger(v.stock_quantity)||v.stock_quantity<0)throw Error(translate('z7s'));quantity=v.stock_quantity}
    }
    stock.push({quantity,policy:wooInventoryPolicy(v.backorders??p.backorders)??'DENY'});
    const out={price,compare_at_price:compareAtPrice,sku:v.sku,barcode:v.global_unique_id,featured_image:v.image?.id?{id:v.image.id}:undefined};
    options.forEach((name,i)=>out['option'+(i+1)]=name);return out;
  });
  return {product:{handle:safeSlug(p.slug,p.id),title:p.name,body_html:p.description||p.short_description,product_type:arr(p.categories)[0]?.name||'',vendor:decodeTitleEntities(str(arr(p.brands)[0]?.name)),tags:uniq(arr(p.tags).map(t=>t.name)),options:attrs.map(a=>({name:a.name})),variants:mapped,images},stock};
}

// Google for WooCommerce's documented attribute IDs, not arbitrary plugin state.
export function googleAttributes(fields){
 const values={};
 for(const k of ['brand','mpn','gtin','color','material','pattern','size']){
  const v=fields.get('_wc_gla_'+k)?.trim();if(v&&v.length<=255&&!/[<>\r\n]/.test(v))values[k]=v;
 }
 return Object.keys(values).length?[{namespace:'woocommerce',key:'google_product_attributes',type:'json',value:JSON.stringify(values)}]:[];
}
export const productAttributeValues=p=>arr(p.attributes).filter(a=>!a.variation&&str(a.name).trim()).slice(0,100)
 .map(a=>({name:str(a.name).slice(0,255),values:arr(a.options).slice(0,100).map(v=>str(v).slice(0,255)).filter(Boolean)}));
function productMetadata(p,variants,input,fx,units){
 const seo=sourceSeo(p);if(seo)input.seo=seo;
 const metafields=googleAttributes(metadata(p)),short=plainDescription(p.short_description||'',20000);
 if(short)metafields.push({namespace:'woocommerce',key:'short_description',type:'multi_line_text_field',value:short});
 const attrs=productAttributeValues(p);
 if(attrs.length&&JSON.stringify(attrs).length<=32000)metafields.push({namespace:'woocommerce',key:'attributes',type:'json',value:JSON.stringify(attrs)});
 if(metafields.length)input.metafields=metafields;
 for(let i=0;i<input.variants.length;i++){
  const v=variants[i],dest=input.variants[i];if(!v)continue;
  const fields=metadata(v),cost=fields.get('_wc_cog_cost')||fields.get('_alg_wc_cog_cost');
  if(cash(cost))dest.inventoryItem.cost=money(cost,fx);
  if(typeof v.virtual==='boolean')dest.inventoryItem.requiresShipping=!v.virtual;
  const tax=v.tax_status==='parent'?p.tax_status:v.tax_status??p.tax_status;
  if(['taxable','shipping','none'].includes(tax))dest.taxable=tax==='taxable';
  const shipping=shippingMetadata(p,v,units);Object.assign(dest.inventoryItem,shipping.inventoryItem);const extra=[...shipping.metafields,...(v===p?[]:googleAttributes(fields))];if(extra.length)dest.metafields=[...(dest.metafields||[]),...extra];
 }
}

export function wooAuditProjection(parent,variations,origin,fx,units,inferSingleton=true){
 const {product}=normalized(parent,variations,fx,undefined,inferSingleton);
 const {status, ...expected}=toProduct(product,origin);
 productMetadata(parent,parent.type==='variable'?variations:[parent],expected,fx,units);
 return expected;
}

function flagWooDuplicates(rows,kind,index){
 const conflicts=wooSourceConflicts(rows,kind);
 return rows.map(row=>{
   const issue=conflicts.has(row)?translate('z7y'):row.input&&!row.existingId&&!row.issue&&wooDuplicateMatch(index,kind,row)?translate('woo_duplicate'):null;
   return issue?{...row,input:undefined,issue,needsReview:true}:row;
 });
}

export async function prepareWooImport(conn,{percentage=100,fx=1,location='',demo=false,fields={},auditExisting=false,onPage=()=>{},stop=()=>false}={},destination,fetcher=fetch){
  if(!Number.isInteger(percentage)||percentage<1||percentage>100)throw Error(translate('y1r'));
  if(!Number.isFinite(fx)||fx<=0||fx>1000000)throw Error(translate('z7u'));
  const read=wooRead(conn,fetcher),target=await destination();
  const sourceCurrency=(await read('settings/general/woocommerce_currency')).body.value;
  if(!/^[A-Z]{3}$/.test(sourceCurrency||''))throw Error(translate('z42'));
  if(location&&!target.locations?.some(l=>l.id===location))throw Error(translate('y1s'));
  const raw=await wooPages(read,'products',{onPage:(n,t)=>onPage('Products',n,t),stop});
  const categories=await wooPages(read,'products/categories',{onPage:(n,t)=>onPage('Categories',n,t),stop});
  const sampled=selectProducts(raw.map(p=>({...p,product_type:arr(p.categories)[0]?.name||''})),percentage);
  const selected=demo?sampled.slice(0,20):sampled;
  const handleCounts=new Map();for(const p of selected){const h=safeSlug(p.slug,p.id);handleCounts.set(h,(handleCounts.get(h)||0)+1)}
  const products=[],warnings=[],byCategory=new Map(),brands=new Map(),unverifiedMembers=new Set();
  const units={};
  if(fields.metadata!==false&&selected.some(p=>p.type==='variable'||p.weight||Object.values(p.dimensions||{}).some(Boolean))){
   for(const k of ['weight','dimension'])try{const r=await read('settings/products/woocommerce_'+k+'_unit');units[k]=r.body.value}catch{warnings.push('WooCommerce '+k+translate('z7x'))}
  }
  for(const p of selected){
    if(stop())throw Error(translate('y1t'));
    const handle=safeSlug(p.slug,p.id),row={handle,title:str(p.name)||'Product '+p.id,sourceId:'woo:'+p.id};
    try{
      if(handleCounts.get(handle)>1)throw Error(translate('z7y'));
      const mapped=catalogMapping(target.productMappings,conn.url,row.sourceId);
      if(mapped===null)throw Error(translate('y2v'));
      const existingId=mapped?.id||target.products.get(handle);
      if(existingId&&(!auditExisting||!mapped)){products.push(existingCatalogRow(row,existingId,mapped));}
      else{
        const vars=p.type==='variable'?await wooPages(read,'products/'+p.id+'/variations',{cap:250,stop}):[];
        const {product,stock}=normalized(p,vars,fx,location);
        const input=toProduct(product,conn.url,undefined,conn);
        if(fields.metadata!==false)productMetadata(p,p.type==='variable'?vars:[p],input,fx,units);
        applyCatalogFields(input,fields);
        if(location)for(let i=0;i<input.variants.length;i++){const v=input.variants[i],s=stock[i];if(s.quantity!==null){v.inventoryItem.tracked=true;v.inventoryQuantities=[{locationId:location,name:'available',quantity:s.quantity}];v.inventoryPolicy=s.policy}}
        if(existingId){const {status,...expectedInput}=input;products.push({...row,existingId,destinationHandle:mapped.handle,expectedInput});}
        else products.push({...row,input});
      }
    }catch(e){products.push({...row,issue:e.message});}
    // Full Store compares published source members independently of product field projection.
    const unknown=auditExisting&&!['publish','draft','pending','private'].includes(p.status);
    if(unknown)unverifiedMembers.add(handle);
    const includeMember=auditExisting?p.status==='publish'||unknown:!products.at(-1).issue;
    if(includeMember){
      for(const c of arr(p.categories)){if(!isId(c?.id))continue;const a=byCategory.get(c.id)||[];a.push(handle);byCategory.set(c.id,a);}
      for(const b of arr(p.brands)){if(!isId(b?.id)||!str(b.name))continue;const a=brands.get(b.id)||{...b,name:b.name,slug:b.slug,handles:[]};a.handles.push(handle);brands.set(b.id,a)}
    }
    onPage(translate('t11'),products.length,selected.length);
  }
  const collections=[],occupied=new Set();
  if(brands.size&&fields.metadata!==false&&!demo&&fields.collections!==false){try{const terms=await wooPages(read,'products/brands',{cap:5000,stop});for(const b of terms){const prev=brands.get(b.id);if(prev&&str(b.name))brands.set(b.id,{...prev,...b,handles:prev.handles})}}catch{warnings.push(translate('z80'))}}
  if(!demo&&fields.collections!==false){
    for(const [kind,c,memberHandles] of [...categories.map(c=>['category',c,byCategory.get(c.id)||[]]),...[...brands].map(([id,b])=>['brand',{...b,id},b.handles])]){
      const handles=uniq(memberHandles);
      if(!handles.length&&(kind!=='category'||percentage!==100))continue;
      let handle=safeSlug(kind==='brand'?'brand-'+(c.slug||c.name):c.slug,c.id);
      if(occupied.has(handle))handle=safeSlug(handle+'-'+kind+'-'+c.id,c.id);
      occupied.add(handle);
      const row={handle,title:c.name,sourceId:'woo:'+kind+':'+c.id,...(!handles.length?{emptySource:true}:{})};
      if(handles.some(h=>handleCounts.get(h)>1||unverifiedMembers.has(h))){collections.push({...row,issue:translate('memberDeps'),needsReview:true});continue}
      const mapped=catalogMapping(target.collectionMappings,conn.url,row.sourceId);if(mapped===null){collections.push({...row,issue:translate('y2w')});continue}
      const existingId=mapped?.id||target.collections.get(handle);if(existingId&&(!auditExisting||!mapped)){collections.push(existingCatalogRow(row,existingId,mapped));continue}
      if(handles.length>2500){collections.push({...row,issue:translate('y2x')});continue}
      let image;try{if(c.image?.src&&fields.images!==false)image={src:wooUploadSource(publicHttps(c.image.src,conn.url),conn),altText:str(c.image.alt)}}catch{}
      const input={handle,title:c.name,descriptionHtml:descriptionHtml(c.description),...(fields.metadata!==false&&sourceSeo(c)?{seo:sourceSeo(c)}:{}),...(image?{image}:{})};
      if(existingId)collections.push({...row,existingId,destinationHandle:mapped.handle,handles,expectedInput:input});
      else collections.push({...row,handles,input});
    }
  }
  warnings.push(translate('z83'));
  warnings.push(translate('z84'));
  if(!location)warnings.push(translate('z85'));
  if(sourceCurrency!==target.currency)warnings.push('Source '+sourceCurrency+translate('t12')+target.currency+translate('z86'));
  return {platform:'woocommerce',origin:conn.url,...conn.apiUrl&&{apiUrl:conn.apiUrl},target,products:flagWooDuplicates(products,'product',target.wooDuplicates),collections:flagWooDuplicates(collections,'collection',target.wooDuplicates),warnings,sourceCurrency,fx,demo,sourceProductCount:raw.length};
}
