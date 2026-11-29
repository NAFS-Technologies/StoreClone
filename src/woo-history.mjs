import {createHmac} from 'node:crypto';
import {seal,unseal} from './security.mjs';
import {checked,pages} from './shopify.mjs';
import {wooClient} from './woocommerce.mjs';
import {wpRequest,normalizeWordPress,destinationBlog,writeWordPress,normalizeRedirect,writeRedirect} from './woo-content.mjs';
import {exportEntities,reviewRow,refundArchiveRow} from './woo-export.mjs';

const rows=x=>Array.isArray(x)?x:[];
const text=(x,n=255)=>typeof x==='string'?x.trim().slice(0,n):'';
const omitEmpty=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined&&v!==''));
const digest=(key,x)=>createHmac('sha256',key).update(x).digest('hex');
const email=x=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(x))?text(x).toLowerCase():'';
const date=x=>{if(typeof x!=='string'||!x)return undefined;const d=new Date(/Z$|[+-]\d\d:\d\d$/.test(x)?x:x+'Z');return Number.isFinite(d.getTime())?d.toISOString():undefined};
const quote=x=>'"'+String(x).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
const integer=x=>Number.isSafeInteger(x)&&x>0;
const cents=x=>{if(typeof x!=='string'||! /^\d+(\.\d{1,2})?$/.test(x))throw Error('Unsupported money precision or negative amount');const [w,f='']=x.split('.');const n=Number(w)*100+Number(f.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n>99999999999)throw Error('Money out of range');return n};
const amount=n=>(n/100).toFixed(2);
const bag=(n,currency)=>({shopMoney:{amount:amount(n),currencyCode:currency}});
const scopes={customers:['read_customers','write_customers'],orders:['read_orders','write_orders','read_all_orders','read_customers','write_customers'],coupons:['read_discounts','write_discounts'],pages:['read_content','write_content'],posts:['read_content','write_content'],redirects:['read_products','read_online_store_navigation','write_online_store_navigation'],reviews:['read_products'],refund_archive:[]};
export function requiredWooScopes(entities){return [...new Set(entities.flatMap(k=>scopes[k]||[]))]}
export async function assertWooScopes(api,shop,entities){
  const data=await api.gql(shop,'query WooPermissions{currentAppInstallation{accessScopes{handle}} shop{currencyCode}}');
  const present=new Set(data.currentAppInstallation.accessScopes.map(s=>s.handle));
  const missing=requiredWooScopes(entities).filter(s=>!present.has(s)&&!(s.startsWith('read_')&&present.has('write_'+s.slice(5))));
  if(missing.length)throw Error('Missing Shopify permissions: '+missing.join(', '));
  return data.shop.currencyCode;
}
export function historyOptions(input,{protectedEnabled=false}={}){
  const entities=[...new Set(rows(input.entities))];
  if(!entities.length||entities.some(k=>!Object.hasOwn(scopes,k)))throw Error('Select supported additional data');
  if(entities.some(k=>['customers','orders','reviews','refund_archive'].includes(k))&&(!protectedEnabled||input.personalDataConsent!==true))throw Error('Protected customer-data migration requires approved app configuration and explicit authorization');
  if(input.rights!==true)throw Error('Confirm authorization to migrate source data');
  if(entities.some(k=>exportEntities.includes(k))&&entities.some(k=>!exportEntities.includes(k)))throw Error('Run review and refund exports separately from Shopify imports');
  const modifiedAfter=input.modifiedAfter?date(input.modifiedAfter):undefined;
  if(input.modifiedAfter&&(!modifiedAfter||new Date(modifiedAfter)>new Date()))throw Error('Invalid change-window start');
  if(modifiedAfter&&entities.some(k=>k!=='orders'))throw Error('Change-window filtering currently supports orders only');
  const blogHandle=text(input.blogHandle);if(entities.includes('posts')&&!/^[a-z0-9][a-z0-9-]{0,254}$/.test(blogHandle))throw Error('Enter the destination Shopify blog handle');
  return {entities: ['customers','orders','coupons','pages','posts','redirects','reviews','refund_archive'].filter(k=>entities.includes(k)),demo:input.demo===true,modifiedAfter,blogHandle};
}
function address(a){
  if(!a||!text(a.address_1)||!text(a.country))return undefined;
  if(!/^[A-Z]{2}$/.test(a.country))throw Error('Unsupported address country');
  return omitEmpty({firstName:text(a.first_name),lastName:text(a.last_name),company:text(a.company),address1:text(a.address_1),address2:text(a.address_2),city:text(a.city),countryCode:a.country,provinceCode:text(a.state,30),zip:text(a.postcode,30),phone:/^\+[1-9]\d{6,14}$/.test(text(a.phone))?a.phone:undefined});
}
export function normalizeCustomer(c,tag){
  const mail=email(c.email);
  if(!mail)throw Error('Customer has no usable email address');
  const billing=address(c.billing),shipping=address(c.shipping);
  const addresses=[billing,shipping].filter(Boolean).filter((v,i,a)=>a.findIndex(x=>JSON.stringify(x)===JSON.stringify(v))===i);
  return {input:omitEmpty({email:mail,firstName:text(c.first_name),lastName:text(c.last_name),phone:/^\+[1-9]\d{6,14}$/.test(text(c.billing?.phone))?c.billing.phone:undefined,tags:[tag,'storeclone-woocommerce']}),addresses};
}
export function normalizeOrder(o,tag,currency){
  if(o.currency!==currency)throw Error('Order currency differs from destination');
  if(!['completed','processing','on-hold','pending'].includes(o.status)||rows(o.refunds).length)throw Error('Cancelled, failed, refunded or custom-status order requires separate reconciliation');
  if(rows(o.fee_lines).length)throw Error('Order has fees requiring manual reconciliation');
  const processedAt=date(o.date_created_gmt);
  if(!processedAt)throw Error('Missing historical order date');
  const paidAt=date(o.date_paid_gmt),paid=!!paidAt;
  if(o.status==='completed'&&!paid&&cents(o.total)>0)throw Error('Completed order has no verified paid date');
  const sourceTotal=cents(o.total),sourceTax=cents(o.total_tax),sourceDiscount=cents(o.discount_total),sourceShipping=cents(o.shipping_total);
  let lineTotal=0,shippingTotal=0,discountTotal=0,taxTotal=0;
  const tax=(value,net,title)=>{const n=cents(value);taxTotal+=n;if(!n)return [];if(!net)throw Error('Tax on a zero net line requires manual reconciliation');return [{title,rate:(n/net).toFixed(8),priceSet:bag(n,currency)}]};
  const lineItems=rows(o.line_items).map(l=>{
    if(!integer(l.quantity)||!text(l.name))throw Error('Invalid order line item');
    const net=cents(l.total),subtotal=cents(l.subtotal);
    if(subtotal<net||net%l.quantity!==0)throw Error('Order line price cannot be represented exactly');
    discountTotal+=subtotal-net;lineTotal+=net;
    const taxLines=tax(l.total_tax,net,'WooCommerce item tax');
    // Net prices preserve exact historical totals without reapplying live discounts.
    return {title:text(l.name),sku:text(l.sku)||undefined,quantity:l.quantity,priceSet:bag(net/l.quantity,currency),taxable:taxLines.length>0,taxLines,sourceProductId:l.product_id,sourceVariationId:l.variation_id,originalSubtotal:amount(subtotal)};
  });
  if(!lineItems.length||lineItems.length>250)throw Error('Unsupported order line count');
  const shippingLines=rows(o.shipping_lines).map(l=>{const net=cents(l.total);shippingTotal+=net;return {title:text(l.method_title)||'Shipping',priceSet:bag(net,currency),taxLines:tax(l.total_tax,net,'WooCommerce shipping tax')}});
  if(shippingTotal!==sourceShipping||discountTotal!==sourceDiscount||taxTotal!==sourceTax||lineTotal+shippingTotal+taxTotal!==sourceTotal)throw Error('Order totals do not reconcile exactly');
  const mail=email(o.billing?.email);
  const financialStatus=paid?'PAID':'PENDING';
  const attributes=[{key:'WooCommerce order number',value:text(String(o.number||o.id))},{key:'WooCommerce status',value:o.status},{key:'WooCommerce payment method',value:text(o.payment_method_title||o.payment_method)},{key:'WooCommerce original discount',value:amount(sourceDiscount)}];
  if(rows(o.coupon_lines).length)attributes.push({key:'WooCommerce coupon codes',value:rows(o.coupon_lines).map(c=>text(c.code,50)).join(', ').slice(0,255)});
  const input=omitEmpty({currency,presentmentCurrency:currency,processedAt,sourceIdentifier:tag,tags:[tag,'storeclone-woocommerce'],email:mail||undefined,billingAddress:address(o.billing),shippingAddress:address(o.shipping),buyerAcceptsMarketing:false,financialStatus,fulfillmentStatus:o.status==='completed'?'FULFILLED':undefined,closedAt:o.status==='completed'?date(o.date_completed_gmt):undefined,taxesIncluded:false,customAttributes:attributes,shippingLines,transactions:paid&&sourceTotal>0?[{kind:'SALE',status:'SUCCESS',gateway:text(o.payment_method_title||o.payment_method)||'WooCommerce',processedAt:paidAt,amountSet:bag(sourceTotal,currency)}]:undefined});
  return {input,lineItems,expectedTotal:sourceTotal,expectedTax:sourceTax,financialStatus,sourceCustomerId:integer(o.customer_id)?o.customer_id:null,mail};
}
export function normalizeCoupon(c,currency,sourceCurrency){
  // Do not broaden coupon eligibility or reset historical usage limits silently.
  if(!['percent','fixed_cart','fixed_product'].includes(c.discount_type)||c.free_shipping||c.exclude_sale_items||c.individual_use===false||['product_ids','excluded_product_ids','product_categories','excluded_product_categories','email_restrictions'].some(k=>rows(c[k]).length)||Number(c.minimum_amount)>0||Number(c.maximum_amount)>0||Number(c.limit_usage_to_x_items)>0||Number(c.usage_count)>0||Number(c.usage_limit_per_user)>1)throw Error('Coupon restrictions or usage history need manual mapping');
  const code=text(c.code,100),value=cents(c.amount);
  if(!code||value<=0||c.discount_type==='percent'&&value>10000||c.discount_type!=='percent'&&sourceCurrency!==currency)throw Error('Unsupported coupon amount or currency');
  const endsAt=date(c.date_expires_gmt);
  if(endsAt&&new Date(endsAt)<=new Date())throw Error('Expired coupon; not activated');
  // Import disabled/scheduled far in the future; merchant activates deliberately after cutover.
  const startsAt='2099-01-01T00:00:00.000Z';
  const input={title:code,code,startsAt,customerSelection:{all:true},customerGets:{items:{all:true},value:c.discount_type==='percent'?{percentage:value/10000}:{discountAmount:{amount:amount(value),appliesOnEachItem:c.discount_type==='fixed_product'}}},appliesOncePerCustomer:Number(c.usage_limit_per_user)===1};
  if(Number.isSafeInteger(c.usage_limit)&&c.usage_limit>0)input.usageLimit=c.usage_limit;
  return {input,originalEndsAt:endsAt};
}
export function initWooHistory(db){
  db.exec("CREATE TABLE IF NOT EXISTS woo_history_rows(job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,position INTEGER NOT NULL,entity TEXT NOT NULL,source_ref TEXT NOT NULL,status TEXT NOT NULL,sealed TEXT,reason TEXT,PRIMARY KEY(job_id,position)); CREATE INDEX IF NOT EXISTS woo_history_rows_status ON woo_history_rows(job_id,status,position); CREATE TABLE IF NOT EXISTS woo_history_claims(shop TEXT NOT NULL,entity TEXT NOT NULL,source_ref TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(shop,entity,source_ref));");
}
export function purgeWooHistory(db,shop){
  // Broad purge on a customer-redaction event: no affected snapshot or identity claim is retained.
  db.exec('BEGIN IMMEDIATE');
  try{db.prepare("DELETE FROM jobs WHERE shop=? AND kind IN ('woo_history_preview','woo_history_import')").run(shop);db.prepare('DELETE FROM woo_history_claims WHERE shop=?').run(shop);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
}
export function historyRetention(db,now=Date.now()){
  db.prepare("UPDATE woo_history_rows SET sealed=NULL,status=CASE WHEN status='ready' THEN 'expired' ELSE status END WHERE sealed IS NOT NULL AND job_id IN (SELECT id FROM jobs WHERE updated<? AND status NOT IN ('queued','running','stopping')) AND job_id NOT IN (SELECT COALESCE(json_extract(data,'$.previewId'),'') FROM jobs WHERE kind='woo_history_import' AND status IN ('queued','running','stopping'))").run(now-3600000);
  db.prepare("DELETE FROM jobs WHERE kind IN ('woo_history_preview','woo_history_import') AND status NOT IN ('queued','running','stopping') AND updated<?").run(now-30*86400000);
}
export function historySummary(db,id){
  const counts={};
  for(const r of db.prepare('SELECT entity,status,count(*) AS n FROM woo_history_rows WHERE job_id=? GROUP BY entity,status').all(id))counts[r.entity+':'+r.status]=r.n;
  const reasons=db.prepare('SELECT entity,reason,count(*) AS n FROM woo_history_rows WHERE job_id=? AND reason IS NOT NULL GROUP BY entity,reason ORDER BY n DESC LIMIT 100').all(id);
  return {counts,reasons};
}
export async function scanWooHistory({db,job,connection,key,api,authorize}){
  const currency=await assertWooScopes(api,job.shop,job.data.entities);
  const request=wooClient(connection,{authorize});
  if(job.data.entities.includes('posts'))await destinationBlog(api,job.shop,job.data.blogHandle);
  const sourceCurrency=job.data.entities.includes('coupons')?(await request('settings/general/woocommerce_currency')).value:currency;
  let position=0;
  const insert=db.prepare('INSERT INTO woo_history_rows VALUES(?,?,?,?,?,?,?)');
  for(const entity of job.data.entities){
    const cap=['orders','customers','refund_archive'].includes(entity)?200000:50000,limit=job.data.demo?20:cap;
    let expected,seen=0,lastId=0;
    for(let page=1;;page++){
      authorize();
      const params={per_page:100,page,orderby:'id',order:'asc'};
      if(entity==='customers')params.role='customer';
      if(entity==='orders'&&job.data.modifiedAfter){params.modified_after=job.data.modifiedAfter;params.dates_are_gmt=true}
      const {result,totalPages,total}=await (['pages','posts'].includes(entity)?wpRequest(connection,entity,params,{authorize}):request(entity==='redirects'?'products':entity==='reviews'?'products/reviews':entity==='refund_archive'?'orders':entity,params,true));
      if(!Array.isArray(result)||result.length>100||total===undefined||totalPages===undefined)throw Error('WooCommerce did not provide a verifiable paginated response');
      const n=Number(total),p=Number(totalPages);
      if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(p)||p!==Math.ceil(n/100)||(!job.data.demo&&n>cap))throw Error('Unsupported migration size or invalid source pagination');
      if(expected!==undefined&&expected!==n)throw Error('Source changed during scan; run a fresh preview');
      expected=n;
      for(const item of result){
        if(!integer(item.id)||item.id<=lastId)throw Error('Source pagination changed or repeated');
        lastId=item.id;seen++;
        if(seen>limit)break;
        const ref=digest(key,job.shop+'|'+connection.url+'|'+entity+'|'+item.id);
        const tag='storeclone-woo-'+ref.slice(0,40);
        let payload,reason;
        try{
          payload=entity==='customers'?normalizeCustomer(item,tag):entity==='orders'?normalizeOrder(item,tag,currency):entity==='coupons'?normalizeCoupon(item,currency,sourceCurrency):entity==='redirects'?await normalizeRedirect(api,db,job.shop,connection.url,item):entity==='reviews'?await reviewRow(api,db,job.shop,connection.url,item):entity==='refund_archive'?refundArchiveRow(item):normalizeWordPress(item,entity,connection.url,job.data.blogHandle);
        }catch(e){reason=e.message}
        const prior=exportEntities.includes(entity)?null:db.prepare('SELECT state FROM woo_history_claims WHERE shop=? AND entity=? AND source_ref=?').get(job.shop,entity,ref);
        if(prior){reason='Already imported or previous write needs reconciliation';payload=undefined}
        insert.run(job.id,position++,entity,ref,payload?'ready':'excluded',payload?seal(payload,key):null,reason||null);
      }
      if(seen>=limit||page>=p){if(!job.data.demo&&seen!==expected)throw Error('Source count changed during scan');break}
      if(result.length!==100)throw Error('Unexpected short source page');
    }
  }
  return historySummary(db,job.id);
}
async function exactCustomer(api,shop,mail){
  if(!mail)return null;
  const data=await api.gql(shop,'query WooCustomer($q:String!){customers(first:10,query:$q){nodes{id defaultEmailAddress{emailAddress}} pageInfo{hasNextPage}}}',{q:'email:'+quote(mail)});
  const matches=data.customers.nodes.filter(c=>c.defaultEmailAddress?.emailAddress?.toLowerCase()===mail);
  if(matches.length>1||data.customers.pageInfo.hasNextPage)throw Error('Ambiguous customer match');
  return matches[0]?.id||null;
}
async function historicalLines(api,db,shop,source,lines){
  const out=[];
  for(const line of lines){
    const {sourceProductId,sourceVariationId,originalSubtotal,...input}=line;
    const mapped=integer(sourceProductId)?db.prepare('SELECT dest_id FROM mappings WHERE shop=? AND source=? AND source_id=?').get(shop,source,'woo:product:'+sourceProductId)?.dest_id:null;
    if(mapped){
      const variants=await pages(async after=>(await api.gql(shop,'query HistoricalVariant($id:ID!,$after:String){product(id:$id){variants(first:100,after:$after){nodes{id sku} pageInfo{hasNextPage endCursor}}}}',{id:mapped,after})).product?.variants,2048);
      const candidates=input.sku?variants.filter(v=>v.sku===input.sku):(!sourceVariationId&&variants.length===1?variants:[]);
      if(candidates.length===1)input.variantId=candidates[0].id;
    }
    // Deleted or unmapped products remain custom historical lines; never guess a variant.
    input.properties=[{name:'WooCommerce product ID',value:String(sourceProductId||'')},{name:'WooCommerce variation ID',value:String(sourceVariationId||'')},{name:'Original subtotal',value:originalSubtotal}];
    out.push(input);
  }
  return out;
}
async function writeRecord({api,db,job,source,entity,payload,authorize}){
  const shop=job.shop;
  if(entity==='customers'){
    if(await exactCustomer(api,shop,payload.input.email))return 'skipped_existing';
    authorize();
    const r=checked(await api.gql(shop,'mutation WooCustomerCreate($input:CustomerInput!){customerCreate(input:$input){customer{id} userErrors{field message}}}',{input:payload.input}),'customerCreate');
    if(!r.customer?.id)throw Error('Customer create not confirmed');
    for(let i=0;i<payload.addresses.length;i++){
      authorize();
      const a=checked(await api.gql(shop,'mutation WooAddress($id:ID!,$address:MailingAddressInput!,$default:Boolean){customerAddressCreate(customerId:$id,address:$address,setAsDefault:$default){address{id} userErrors{field message}}}',{id:r.customer.id,address:payload.addresses[i],default:i===0}),'customerAddressCreate');
      if(!a.address?.id)throw Error('Customer address not confirmed');
    }
    return 'verified';
  }
  if(entity==='orders'){
    const tag=payload.input.tags[0];
    const existing=await api.gql(shop,'query WooExistingOrder($q:String!){orders(first:2,query:$q){nodes{id tags} pageInfo{hasNextPage}}}',{q:'tag:'+quote(tag)});
    if(existing.orders.nodes.some(o=>o.tags.includes(tag)))return 'skipped_existing';
    if(existing.orders.nodes.length||existing.orders.pageInfo.hasNextPage)throw Error('Ambiguous order duplicate search');
    const customer=await exactCustomer(api,shop,payload.mail);
    const order={...payload.input,lineItems:await historicalLines(api,db,shop,source,payload.lineItems)};
    if(customer)order.customer={toAssociate:{id:customer}};
    authorize();
    const r=checked(await api.gql(shop,'mutation WooOrder($order:OrderCreateOrderInput!,$options:OrderCreateOptionsInput){orderCreate(order:$order,options:$options){order{id totalPriceSet{shopMoney{amount currencyCode}} totalTaxSet{shopMoney{amount currencyCode}} displayFinancialStatus displayFulfillmentStatus} userErrors{field message}}}',{order,options:{inventoryBehaviour:'BYPASS',sendReceipt:false,sendFulfillmentReceipt:false}}),'orderCreate');
    const created=r.order;
    if(!created?.id||cents(created.totalPriceSet.shopMoney.amount)!==payload.expectedTotal||cents(created.totalTaxSet.shopMoney.amount)!==payload.expectedTax||created.totalPriceSet.shopMoney.currencyCode!==order.currency||created.displayFinancialStatus!==payload.financialStatus||order.fulfillmentStatus==='FULFILLED'&&created.displayFulfillmentStatus!=='FULFILLED')throw Error('Created order requires financial reconciliation');
    return 'verified';
  }
  if(entity==='coupons'){
    const r=await api.gql(shop,'query WooCode($code:String!){codeDiscountNodeByCode(code:$code){id}}',{code:payload.input.code});
    if(r.codeDiscountNodeByCode)return 'skipped_existing';
    authorize();
    const created=checked(await api.gql(shop,'mutation WooCoupon($input:DiscountCodeBasicInput!){discountCodeBasicCreate(basicCodeDiscount:$input){codeDiscountNode{id} userErrors{field message}}}',{input:payload.input}),'discountCodeBasicCreate');
    if(!created.codeDiscountNode?.id)throw Error('Coupon create not confirmed');
    return 'verified';
  }
  if(entity==='pages'||entity==='posts')return writeWordPress(api,shop,entity,payload,authorize);
  if(entity==='redirects')return writeRedirect(api,shop,payload,authorize);
  throw Error('Unsupported entity');
}
export async function importWooHistory({db,job,preview,key,api,authorize}){
  if(preview.data.entities.some(k=>exportEntities.includes(k)))throw Error('Export-only entities cannot be written to Shopify');
  await assertWooScopes(api,job.shop,preview.data.entities);
  const get=db.prepare("SELECT * FROM woo_history_rows WHERE job_id=? AND position>? ORDER BY position LIMIT 100");
  let last=-1;
  for(;;){
    const batch=get.all(preview.id,last);if(!batch.length)break;
    for(const row of batch){
      last=row.position;authorize();
      if(row.status!=='ready'&&row.status!=='started')continue;
      const update=(status,reason=null)=>db.prepare('UPDATE woo_history_rows SET status=?,sealed=NULL,reason=? WHERE job_id=? AND position=?').run(status,reason,preview.id,row.position);
      const claim=db.prepare('INSERT OR IGNORE INTO woo_history_claims VALUES(?,?,?,?)');
      if(row.status==='started'){update('review_required','Previous write outcome uncertain; do not retry automatically');continue}
      if(!row.sealed){update('expired','Preview payload expired; reconnect');continue}
      if(!claim.run(job.shop,row.entity,row.source_ref,'started').changes){update('review_required','Previous migration claim exists; reconcile before retry');continue}
      db.prepare("UPDATE woo_history_rows SET status='started' WHERE job_id=? AND position=?").run(preview.id,row.position);
      try{
        const status=await writeRecord({api,db,job,source:preview.data.url,entity:row.entity,payload:unseal(row.sealed,key),authorize});
        authorize();
        db.prepare('UPDATE woo_history_claims SET state=? WHERE shop=? AND entity=? AND source_ref=?').run(status,job.shop,row.entity,row.source_ref);
        update(status);
      }catch(e){
        // Shopify error bodies can contain customer data. Do not persist or return them.
        update('review_required','Shopify write not verified; reconcile in Shopify Admin before retrying');
      }
    }
  }
  return historySummary(db,preview.id);
}
