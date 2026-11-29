import sanitize from 'sanitize-html';
import {unseal} from './security.mjs';
const text=(v,n=255)=>typeof v==='string'?v.trim().slice(0,n):'';
const plain=(v,n=5000)=>sanitize(typeof v==='string'?v:'',{allowedTags:[],allowedAttributes:{}}).trim().slice(0,n);
export const exportEntities=['reviews','refund_archive'];
export async function reviewRow(api,db,shop,source,item){
  if(item.status!=='approved'||!Number.isInteger(item.rating)||item.rating<1||item.rating>5)throw Error('Only approved reviews with valid ratings are exported');
  const body=plain(item.review);
  if(!body)throw Error('A review body is required');
  const m=db.prepare('SELECT dest_id FROM mappings WHERE shop=? AND source=? AND source_id=?').get(shop,source,'woo:product:'+item.product_id);
  if(!m)throw Error('Import and map the reviewed product first');
  const {product}=await api.gql(shop,'query WooReviewProduct($id:ID!){product(id:$id){id handle}}',{id:m.dest_id});
  if(!product?.handle)throw Error('Mapped review product is missing');
  const d=text(item.date_created_gmt,10),match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if(!match)throw Error('Review date unavailable');
  // The export deliberately omits reviewer email and identity; the review app will display Anonymous.
  // Reviews are exported pending moderation and never represented as independently verified.
  return {product_handle:product.handle,title:'',body,rating:item.rating,review_date:match[3]+'/'+match[2]+'/'+match[1],reviewer_name:'',reviewer_email:'',curated:'not-yet'};
}
export function refundArchiveRow(o){
  if(!Array.isArray(o.refunds)||!o.refunds.length)throw Error('No recorded refunds');
  if(typeof o.total!=='string'||!/^\d+(\.\d+)?$/.test(o.total)||! /^[A-Z]{3}$/.test(o.currency))throw Error('Missing order financial values');
  let refunded=0;
  for(const r of o.refunds){if(typeof r.total!=='string'||! /^-\d+(\.\d{1,2})?$/.test(r.total))throw Error('Unsupported refund amount');refunded+=Math.round(Math.abs(Number(r.total))*100)}
  if(!Number.isSafeInteger(refunded)||refunded>Math.round(Number(o.total)*100))throw Error('Refund total exceeds order total');
  return {order_number:String(o.number||o.id),source_order_id:o.id,currency:o.currency,order_total:o.total,refund_total:(refunded/100).toFixed(2),source_status:text(o.status),refund_ids:o.refunds.map(r=>r.id).join('|')};
}
const headers={
  reviews:['product_handle','title','body','rating','review_date','reviewer_name','reviewer_email','curated'],
  refund_archive:['order_number','source_order_id','currency','order_total','refund_total','source_status','refund_ids']
};
function csvValue(v){
  let s=String(v??'');
  // Prevent spreadsheet formula injection without inventing an author or a review.
  if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;
  return '"'+s.replace(/"/g,'""')+'"';
}
export function exportCsv(entity,records){
  if(!Object.hasOwn(headers,entity))throw Error('Unsupported export');
  const h=headers[entity];
  return [h.join(','),...records.map(r=>h.map(k=>csvValue(r[k])).join(','))].join('\r\n')+'\r\n';
}
export function historyExport(db,job,entity,after,key){
  if(!exportEntities.includes(entity)||!job.data.entities.includes(entity)||job.status!=='complete')throw Error('Export is unavailable');
  const rows=db.prepare("SELECT position,sealed FROM woo_history_rows WHERE job_id=? AND entity=? AND status='ready' AND sealed IS NOT NULL AND position>? ORDER BY position LIMIT 501").all(job.id,entity,after);
  const page=rows.slice(0,500);
  const csv=exportCsv(entity,page.map(r=>unseal(r.sealed,key)));
  return {csv,next:rows.length>500?page.at(-1).position:null,records:page.length};
}
