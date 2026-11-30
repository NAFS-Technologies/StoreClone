import test from 'node:test';
import assert from 'node:assert/strict';
import {scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
const conn=connection('https://source.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const total=300001;
const query=async()=>({shop:{myshopifyDomain:'target.myshopify.com',currencyCode:'BDT'},currentAppInstallation:{accessScopes:[]}});
test('large history scans bounded pages beyond the former 200,000-record limit',async()=>{
 const fetcher=async(url)=>{const u=new URL(url),page=Number(u.searchParams.get('page')),per=Number(u.searchParams.get('per_page'));assert.equal(per,100);const start=(page-1)*per;return {ok:true,status:200,headers:{get:k=>k==='x-wp-total'?String(total):String(Math.ceil(total/per))},json:async()=>Array.from({length:Math.min(per,total-start)},(_,i)=>({id:start+i+1,currency:'BDT',refunds:[]}))}};
 const first=await scanAdditional(conn,{entity:'refund_archive',page:2001,authorized:true},query,fetcher);
 const last=await scanAdditional(conn,{entity:'refund_archive',page:3001,authorized:true},query,fetcher);
 assert.equal(first.total,total);assert.equal(first.records.length,100);assert.equal(last.records.length,1);assert.equal(last.lastSourceId,total);
});
