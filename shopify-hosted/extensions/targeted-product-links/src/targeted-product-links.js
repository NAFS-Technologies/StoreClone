import {adminQuery} from '../../app-home/src/admin.js';
import {executeAdditional,scanAdditional} from '../../app-home/src/additional.js';
import {fingerprint,positiveId} from '../../app-home/src/values.js';

const MAX_PRODUCTS=25;
const invalidIds=()=>Error('Enter up to 25 different WooCommerce product IDs.');

function checkIds(ids){
  if(!Array.isArray(ids)||!ids.length||ids.length>MAX_PRODUCTS||
    !ids.every(positiveId)||new Set(ids).size!==ids.length)throw invalidIds();
  return [...ids].sort((a,b)=>a-b);
}

export function parseProductLinkIds(input){
  const text=typeof input==='string'&&input.length<=1000?input.trim():'';
  if(!/^[1-9][0-9]*(?:(?:\s*,\s*|\s+)[1-9][0-9]*)*$/.test(text))throw invalidIds();
  return checkIds(text.split(/[\s,]+/).map(Number));
}

export async function previewProductLinks(conn,{productIds,query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false}={}){
  const ids=checkIds(productIds);
  const byToken=new Map(await Promise.all(ids.map(async id=>[await fingerprint([conn.url,'product_links',id]),id])));
  const plan=await scanAdditional(conn,{entity:'product_links',authorized:true,crossCheck:true,options:{productIds:ids},stop},query,fetcher);
  const records=new Map();
  const targets=new Map();
  if(plan.total!==plan.records.length)throw Error('WooCommerce returned an incomplete product selection.');
  for(const record of plan.records){
    const sourceId=byToken.get(record.token),target=record.payload?.id;
    if(!sourceId||records.has(sourceId)||record.payload&&record.payload.sourceId!==sourceId){
      throw Error('WooCommerce returned unexpected product IDs.');
    }
    records.set(sourceId,record);
    if(!record.issue&&target)targets.set(target,(targets.get(target)??0)+1);
  }
  const rows=ids.map(sourceId=>{
    const record=records.get(sourceId),target=record?.payload?.id;
    const label=record?.label??'';
    if(!record)return {sourceId,label,status:'review',reason:'source_unavailable'};
    if(record.issue||!target||targets.get(target)!==1)return {sourceId,label,status:'review',reason:'match_unverified'};
    return {sourceId,label,status:record.skip?'linked':'ready'};
  });
  progress(rows.length,rows.length);
  return {origin:conn.url,shop:plan.shop,rows,plan};
}

export async function applyProductLinks(preview,conn,{sourceIds,confirmed=false,query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false}={}){
  if(confirmed!==true)throw Error('Confirm the selected product links first.');
  if(!preview?.plan||preview.origin!==conn?.url)throw Error('The WooCommerce source changed. Preview again.');
  const selected=new Set(checkIds(sourceIds));
  const ready=new Set(preview.rows.filter(row=>row.status==='ready').map(row=>row.sourceId));
  if([...selected].some(id=>!ready.has(id)))throw Error('Choose verified products from the current preview.');
  const records=preview.plan.records.filter(row=>selected.has(row.payload?.sourceId));
  if(records.length!==selected.size)throw Error('The product selection changed. Preview again.');
  if(stop())return {results:[],stopped:true};
  const ids=new Map(records.map(row=>[row.position,row.payload.sourceId]));
  const completed=await executeAdditional({...preview.plan,records},{query,fetcher,sourceConnection:conn,confirmed,stop,
    progress:results=>progress(results.length,records.length)});
  const results=completed.map(({position,status})=>{
    const sourceId=ids.get(position);
    if(status==='created')return {sourceId,status:'linked'};
    if(status==='skipped')return {sourceId,status:'already_linked'};
    return {sourceId,status:'review',reason:'link_unverified'};
  });
  return {results,stopped:results.length<records.length};
}
