import {descriptionHtml,publicHttps} from './catalog.js';
import {cents,refundExport} from './history-normalize.js';
const list=x=>Array.isArray(x)?x:[];
const text=(x,n=255)=>typeof x==='string'?x.trim().slice(0,n):'';
const plain=(x,n)=>descriptionHtml(String(x??'')).replace(/<[^>]*>/g,' ').trim().slice(0,n);
const decimal=x=>typeof x==='string'&&/^\d+(?:\.\d{1,4})?$/.test(x)&&Number.isFinite(Number(x))&&Number(x)<=1e9;
export const metadata=x=>new Map(list(x?.meta_data).filter(m=>typeof m?.key==='string'&&['string','number'].includes(typeof m.value)).map(m=>[m.key,String(m.value)]));
export function sourceSeo(x){
 const m=metadata(x);
 const title=plain(m.get('_yoast_wpseo_title')||m.get('rank_math_title')||x.yoast_head_json?.title,70);
 const description=plain(m.get('_yoast_wpseo_metadesc')||m.get('rank_math_description')||x.yoast_head_json?.description,320);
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
 if(!/^[A-Z]{3}$/.test(o.currency))throw Error('Order currency unavailable');
 const refund=list(o.refunds).length?refundExport(o).refund_total:'0.00';
 const lines=list(o.line_items).map(l=>({product_id:l.product_id,variation_id:l.variation_id,sku:text(l.sku),quantity:l.quantity,total:l.total,tax:l.total_tax}));
 const details=JSON.stringify(lines);if(details.length>100000)throw Error('Order detail exceeds archive cell limit');
 return {source_order_id:o.id,order_number:String(o.number||o.id),source_status:text(o.status),currency:o.currency,created_utc:text(o.date_created_gmt),modified_utc:text(o.date_modified_gmt),paid_utc:text(o.date_paid_gmt),completed_utc:text(o.date_completed_gmt),order_total:(total/100).toFixed(2),tax_total:(tax/100).toFixed(2),shipping_total:(shipping/100).toFixed(2),discount_total:(discount/100).toFixed(2),refund_total:refund,payment_method:text(o.payment_method),line_items:details,reconciliation_reason:reason};
}
export function cutoverWindow(after,before){
 if(!after&&!before)return {};
 if(typeof after!=='string'||typeof before!=='string'||!after.endsWith('Z')||!before.endsWith('Z'))throw Error('Enter both UTC cutover timestamps (ISO 8601 ending Z).');
 const a=new Date(after),b=new Date(before);
 if(!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime())||a>=b||b.getTime()>Date.now()+60000)throw Error('Invalid cutover window.');
 return {modified_after:a.toISOString(),modified_before:b.toISOString(),dates_are_gmt:true};
}
export function assertWindow(rows,params){
 if(!params.modified_after)return;
 for(const r of rows){
  const s=r.date_modified_gmt,d=new Date(typeof s==='string'&& !s.endsWith('Z')?s+'Z':s);
  if(!Number.isFinite(d.getTime())||d<new Date(params.modified_after)||d>new Date(params.modified_before))throw Error('WooCommerce did not honor the UTC modified-date filter; no writes allowed.');
 }
}
export function categoryMenu(categories,collectionMappings,origin){
 if(categories.length>250)throw Error('Category menu exceeds 250 source terms; split it manually.');
 const ids=new Map(categories.map(c=>[c.id,c])),children=new Map(),issues=[];
 if(ids.size!==categories.length)throw Error('Duplicate category IDs.');
 for(const c of categories){
  if(!Number.isSafeInteger(c.id)||c.id<1||!Number.isSafeInteger(c.parent)||c.parent<0||!text(c.name))throw Error('Malformed category hierarchy');
  if(c.parent&&!ids.has(c.parent)){issues.push(c.id);continue}
  const group=children.get(c.parent)||[];group.push(c);children.set(c.parent,group);
 }
 const visited=new Set();
 function tree(parent,depth){
  const out=[];
  for(const c of children.get(parent)||[]){
   if(visited.has(c.id))throw Error('Category hierarchy contains a cycle');
   visited.add(c.id);
   const m=collectionMappings?.get(JSON.stringify([origin,'woo:category:'+c.id]));
   if(depth>3||!m?.id){issues.push(c.id);continue}
   out.push({title:text(c.name),type:'COLLECTION',resourceId:m.id,items:tree(c.id,depth+1)});
  }
  return out;
 }
 const items=tree(0,1);
 for(const c of categories)if(!visited.has(c.id)&&!issues.includes(c.id))issues.push(c.id);
 return {items,issues};
}
export function publicMedia(r,origin){
 if(r.media_type!=='image'||!['image/jpeg','image/png','image/webp','image/gif'].includes(r.mime_type))throw Error('Only supported public raster images are eligible.');
 const url=publicHttps(r.source_url);
 if(url.origin!==new URL(origin).origin||url.search||url.hash||!/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname))throw Error('Media must be a direct public image on the source store.');
 return {originalSource:url.href,alt:text(r.alt_text,255),contentType:'IMAGE'};
}
