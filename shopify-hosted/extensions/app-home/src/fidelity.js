import {translate} from './i18n.js';
import {list,boundedText as text,fingerprint,sourceIdentity} from './values.js';
import {descriptionHtml,publicHttps,wooUploadSource} from './catalog.js';
import {cents,refundExport,shipmentHistory} from './history-normalize.js';
export const plainDescription=(value,limit)=>descriptionHtml(String(value??'')).replace(/<[^>]*>/g,' ').trim().slice(0,limit);
const decimal=x=>typeof x==='string'&&/^\d+(?:\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x))&&Number(x)<=1e9;
export const metadata=x=>new Map(list(x?.meta_data).filter(m=>typeof m?.key==='string'&&['string','number'].includes(typeof m.value)).map(m=>[m.key,String(m.value)]));
export function sourceSeo(x){
 const m=metadata(x);
 const title=plainDescription(m.get('_yoast_wpseo_title')||m.get('rank_math_title')||x.yoast_head_json?.title,70);
 const description=plainDescription(m.get('_yoast_wpseo_metadesc')||m.get('rank_math_description')||x.yoast_head_json?.description,320);
 const seo={...(title&&!title.includes('%%')&&!title.includes('%title%')?{title}:{}),...(description&&!description.includes('%%')&&!description.includes('%description%')?{description}:{})};
 return Object.keys(seo).length?seo:undefined;
}
const weights={kg:'KILOGRAMS',g:'GRAMS',lbs:'POUNDS',oz:'OUNCES'};
export function shippingMetadata(p,v,units={}){
 const weight=v.weight||p.weight,unit=weights[units.weight];
 const inventoryItem=decimal(weight)&&unit?{measurement:{weight:{value:Number(weight),unit}}}:{};
 const d=v.dimensions||{},parent=p.dimensions||{};
 const values=Object.fromEntries(['length','width','height'].map(k=>[k,d[k]||parent[k]]));
 const metafields=[];
 if(['m','cm','mm','in','yd'].includes(units.dimension)&&Object.values(values).every(x=>decimal(x)&&Number(x)>0))metafields.push({namespace:'woocommerce',key:'dimensions',type:'json',value:JSON.stringify({...Object.fromEntries(Object.entries(values).map(([k,v])=>[k,Number(v)])),unit:units.dimension})});
 if(text(v.shipping_class||p.shipping_class))metafields.push({namespace:'woocommerce',key:'shipping_class',type:'single_line_text_field',value:text(v.shipping_class||p.shipping_class)});
 if(text(v.tax_class||p.tax_class))metafields.push({namespace:'woocommerce',key:'tax_class',type:'single_line_text_field',value:text(v.tax_class||p.tax_class)});
 return {inventoryItem,metafields};
}
export function reviewExtras(r,origin,{reviewerIdentity=false}={}){
 // WooCommerce core does not expose images. Only explicitly exposed direct
 // review image URLs are accepted; never infer photos from review body.
 const raw=[...list(r.images),...list(r.picture_urls),...list(r.review_images)];
 const urls=[];
 for(const item of raw){
  const src=typeof item==='string'?item:item?.src||item?.url;
  try{
   const u=publicHttps(src);
   // Avoid signed/private URLs and third-party tracking endpoints.
   if(u.origin!==new URL(origin).origin||u.search||u.hash||!/\.(?:jpg|jpeg|png)$/i.test(u.pathname))continue;
   if(!urls.includes(u.href))urls.push(u.href);
  }catch{}
 }
 const mail=text(r.reviewer_email);
 return {picture_urls:urls.slice(0,5).join(','),...(reviewerIdentity?{reviewer_name:text(r.reviewer,100),reviewer_email:/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)?mail:''}:{})};
}
export function orderArchive(o,reason){
 // Financial reconciliation, not a native order or payment. No personal
 // addresses, email, payment tokens, raw plugin metadata or credentials.
 const total=cents(o.total),tax=cents(o.total_tax),shipping=cents(o.shipping_total),discount=cents(o.discount_total);
 if(!/^[A-Z]{3}$/.test(o.currency))throw Error(translate('yy31'));
 const refund=list(o.refunds).length?refundExport(o).refund_total:'0.00';
 const lines=list(o.line_items).map(l=>({product_id:l.product_id,variation_id:l.variation_id,sku:text(l.sku),quantity:l.quantity,subtotal:l.subtotal,total:l.total,tax:l.total_tax}));
 const details=JSON.stringify(lines);if(details.length>100000)throw Error(translate('y2y'));
 return {source_order_id:o.id,order_number:String(o.number||o.id),source_status:text(o.status),currency:o.currency,created_utc:text(o.date_created_gmt),modified_utc:text(o.date_modified_gmt),paid_utc:text(o.date_paid_gmt),completed_utc:text(o.date_completed_gmt),order_total:(total/100).toFixed(2),tax_total:(tax/100).toFixed(2),shipping_total:(shipping/100).toFixed(2),discount_total:(discount/100).toFixed(2),refund_total:refund,payment_method:text(o.payment_method),line_items:details,shipment_history:JSON.stringify(shipmentHistory(o)),reconciliation_reason:reason};
}
export const fullOrderAudit=(entity,config)=>entity==='orders_audit'&&config?.cutover===true;
export function cutoverWindow(after,before){
 if(!after&&!before)return {};
 if(typeof after!=='string'||typeof before!=='string'||!after.endsWith('Z')||!before.endsWith('Z'))throw Error(translate('y2z'));
 const a=new Date(after),b=new Date(before);
 const invalidDay=value=>{
  const date=/^(?:\d{4}|[+-]\d{6})-\d\d-(\d\d)/.exec(value);
  return date&&new Date(date[0]).getUTCDate()!==Number(date[1]);
 };
 if(!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime())||a>=b||b.getTime()>Date.now()+60000||invalidDay(after)||invalidDay(before))throw Error(translate('yy32'));
 return {modified_after:a.toISOString(),modified_before:b.toISOString(),dates_are_gmt:true};
}
export function assertWindow(rows,params){
 if(!params.modified_after)return;
 for(const r of rows){
  const s=r.date_modified_gmt,d=new Date(typeof s==='string'&& !s.endsWith('Z')?s+'Z':s);
  if(!Number.isFinite(d.getTime())||d<new Date(params.modified_after)||d>new Date(params.modified_before))throw Error(translate('y30'));
 }
}
export function categoryMenu(categories,collectionMappings,origin){
 if(categories.length>250)throw Error(translate('y31'));
 const ids=new Map(categories.map(c=>[c.id,c])),children=new Map(),issues=[],scopeKeys=[];
 if(ids.size!==categories.length)throw Error(translate('yy33'));
 for(const c of categories){
  if(!Number.isSafeInteger(c.id)||c.id<1||!Number.isSafeInteger(c.parent)||c.parent<0||!text(c.name))throw Error(translate('yy34'));
  if(c.parent&&!ids.has(c.parent)){issues.push(c.id);continue}
  const group=children.get(c.parent)||[];group.push(c);children.set(c.parent,group);
 }
 const visited=new Set();
 function tree(parent,depth){
  const out=[];
  for(const c of children.get(parent)||[]){
   if(visited.has(c.id))throw Error(translate('yy35'));
   visited.add(c.id);
   const key=sourceIdentity(origin,'woo:category:'+c.id),m=collectionMappings?.get(key);
   if(depth>3||!m?.id){issues.push(c.id);continue}
   scopeKeys.push([m.id,key]);
   out.push({title:text(c.name),type:'COLLECTION',resourceId:m.id,items:tree(c.id,depth+1)});
  }
  return out;
 }
 const items=tree(0,1);
 for(const c of categories)if(!visited.has(c.id)&&!issues.includes(c.id))issues.push(c.id);
 return {items,issues,scopeKeys};
}
const mediaExtensions={
 'image/jpeg':['jpeg','jpg'],'image/png':['png'],'image/webp':['webp'],'image/gif':['gif'],
 'video/mp4':['mp4'],'video/quicktime':['mov'],'video/webm':['webm']
};
export function publicMedia(r,origin,conn){
 const video=r.media_type==='file'&&String(r.mime_type).startsWith('video/');
 const extensions=Object.hasOwn(mediaExtensions,r.mime_type)&&mediaExtensions[r.mime_type];
 if(!extensions||!video&&!(r.media_type==='image'&&r.mime_type.startsWith('image/')))throw Error(translate('y32'));
 const url=publicHttps(r.source_url);
 const extension=url.pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
 if(url.origin!==new URL(origin).origin||url.search||url.hash||!extensions.includes(extension))throw Error(translate('y33'));
 return {originalSource:wooUploadSource(url,conn?.url===origin?conn:undefined),alt:text(r.alt_text,255),contentType:video?'VIDEO':'IMAGE',...(video?{mimeType:r.mime_type}:{})};
}

export async function mediaInput(row,origin,token,conn){
 const hash=token??await fingerprint([origin,'media',row.id]);
 return {...publicMedia(row,origin,conn),filename:'storeclone-'+hash.slice(0,32)+'.'+new URL(row.source_url).pathname.split('.').at(-1).toLowerCase(),duplicateResolutionMode:'RAISE_ERROR'};
}
