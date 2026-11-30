import {translate} from './i18n.js';
import {wooRead,wooPages} from './woo.js';
const text=(x,n=255)=>typeof x==='string'?x.trim().slice(0,n):'';
const rows=x=>Array.isArray(x)?x:[];
const numeric=x=>typeof x==='string'&&/^\d+(\.\d{1,4})?$/.test(x)?x:'';
export async function sourceConfiguration(conn,fetcher=fetch){
 const read=wooRead(conn,fetcher),records=[];
 const add=(section,key,value,status='review')=>records.push({section,key,value:JSON.stringify(value),status});
 for(const path of ['settings/general/woocommerce_currency','settings/general/woocommerce_calc_taxes','settings/products/woocommerce_weight_unit','settings/products/woocommerce_dimension_unit','settings/tax/woocommerce_prices_include_tax']){
  try{const {body}=await read(path);if(typeof body.value!=='string')throw Error('Unknown setting');add('setting',path.split('/').at(-1),text(body.value,30))}catch{add('setting',path.split('/').at(-1),'Not exposed','unavailable')}
 }
 try{
  const {body}=await read('shipping/zones');if(!Array.isArray(body)||body.length>250)throw Error('Zone limit');
  for(const zone of body){
   if(!Number.isSafeInteger(zone.id)||zone.id<0)throw Error('Invalid zone');
   const [loc,methods]=await Promise.all([read('shipping/zones/'+zone.id+'/locations'),read('shipping/zones/'+zone.id+'/methods')]);
   if(!Array.isArray(loc.body)||!Array.isArray(methods.body)||loc.body.length>1000||methods.body.length>250)throw Error('Zone response exceeds supported size');
   add('shipping_zone',String(zone.id),{name:text(zone.name),locations:loc.body.map(x=>({type:text(x.type,30),code:text(x.code,100)})),methods:methods.body.map(m=>({title:text(m.title||m.method_title),type:text(m.method_id,50),enabled:m.enabled===true,cost:numeric(m.settings?.cost?.value),minimum:numeric(m.settings?.min_amount?.value),requires:text(m.settings?.requires?.value,40),tax_status:text(m.settings?.tax_status?.value,40),complex_rate:!!m.settings?.cost?.value&&!numeric(m.settings.cost.value)}))});
  }
 }catch{add('shipping','zones',translate('incomplete_shipping_configuration'),'unavailable')}
 try{
  const taxes=await wooPages(read,'taxes',{cap:10000});
  for(const t of taxes)add('tax_rate',String(t.id),{country:text(t.country,10),state:text(t.state,20),postcode:text(t.postcode,50),postcodes:rows(t.postcodes).slice(0,1000).map(v=>text(v,30)),city:text(t.city,80),cities:rows(t.cities).slice(0,1000).map(v=>text(v,80)),rate:numeric(t.rate),name:text(t.name),priority:t.priority,compound:t.compound===true,shipping:t.shipping===true,class:text(t.class,80)});
 }catch{add('tax','rates',translate('tax_rates_unavailable'),'unavailable')}
 return records;
}
