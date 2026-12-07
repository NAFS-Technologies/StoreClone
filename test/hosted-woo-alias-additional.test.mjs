import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional, executeAdditionalSeries, sourcePage} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {executeFullStore} from '../shopify-hosted/extensions/app-home/src/full-store.js';

const canonical='https://shop.example.com/store';
const apiUrl='https://legacy.shop.example.com/store';
const conn={url:canonical,apiUrl,key:'ck_'+'a'.repeat(40),secret:'cs_'+'b'.repeat(40)};

test('WordPress REST reads use the configured Woo host without sending Woo credentials',async()=>{
 const response=await sourcePage(conn,'media',1,async (url,options)=>{
  const endpoint=new URL(url);
  assert.equal(endpoint.origin,'https://legacy.shop.example.com');
  assert.equal(endpoint.pathname,'/store/wp-json/wp/v2/media');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  assert.equal(new Headers(options.headers).has('Authorization'),false);
  return Response.json([], {headers:{'x-wp-total':'0','x-wp-totalpages':'0'}});
 });
 assert.deepEqual(response,{body:[],total:'0',pages:'0'});
});

test('changing Woo transport invalidates a prepared additional-data write and series',async()=>{
 const approve={entity:'orders',origin:canonical,records:[]};
 const query=()=>assert.fail('Route mismatch must hold before Shopify access');
 await assert.rejects(executeAdditional(approve,{sourceConnection:conn,confirmed:true,query}),/source|changed|preview/i);
 await assert.rejects(executeAdditionalSeries(approve,conn,{confirmed:true,query}),/source|preview|confirm/i);
 await assert.rejects(executeFullStore({...approve,counts:[]},conn,{confirmed:true,query}),/source|preview|confirm/i);
});
