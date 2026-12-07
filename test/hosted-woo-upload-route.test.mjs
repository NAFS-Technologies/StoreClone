import assert from 'node:assert/strict';
import test from 'node:test';
import {toProduct} from '../shopify-hosted/extensions/app-home/src/catalog.js';
import {mediaInput} from '../shopify-hosted/extensions/app-home/src/fidelity.js';
import {readImageProof} from '../shopify-hosted/extensions/app-home/src/image-proof.js';
import {stageMedia} from '../shopify-hosted/extensions/app-home/src/media.js';

const base='https://source.example.com', alias='https://legacy.source.example.com';
const conn={url:base+'/store',apiUrl:alias+'/store'};
const uploads='/store/wp-content/uploads/2026/12/';

test('routes WordPress media bytes without forking attachment filenames',async()=>{
 const row={id:8,media_type:'image',mime_type:'image/png',source_url:base+uploads+'photo.png',alt_text:'Photo'};
 const canonical=await mediaInput(row,conn.url);
 const routed=await mediaInput(row,conn.url,undefined,conn);
 const source=alias+uploads+'photo.png';
 assert.deepEqual(routed,{...canonical,originalSource:source});
 await assert.rejects(mediaInput(row,conn.url,undefined,{...conn,apiUrl:'https://other.example.com/store'}));
 const asset=new Uint8Array([3,4,5]);
 const stagingUrl='https://upload.example.com/target',resourceUrl='https://upload.example.com/photo.png';
 const reads=[];
 const fetcher=async(url,options)=>{
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  if(url===stagingUrl){
   assert.equal(options.method,'POST');
   assert.deepEqual(new Uint8Array(await options.body.get('file').arrayBuffer()),asset);
   return new Response();
  }
  assert.equal(url,source);
  assert.equal(options.method,'GET');
  reads.push(url);
  return new Response(asset);
 };
 const proof=await readImageProof(routed.originalSource,fetcher);
 const staged=await stageMedia({...routed,mimeType:row.mime_type,imageHash:proof.hash},async(document,variables)=>{
  assert.match(document,/stagedUploadsCreate/);
  assert.equal(variables.input[0].filename,canonical.filename);
  return {stagedUploadsCreate:{stagedTargets:[{url:stagingUrl,resourceUrl,parameters:[]}],userErrors:[]}};
 },fetcher);
 assert.equal(staged,resourceUrl);
 assert.deepEqual(reads,[source,source]);
});

test('routes product and variant uploads, preserving other URLs',()=>{
 const source=base+uploads+'photo.jpg';
 const external='https://images.example.com'+uploads+'photo.jpg';
 const outside=base+'/wp-content/uploads/photo.jpg';
 const nonMedia=base+uploads+'wp-config.php';
 const encoded=base+uploads+'nested%2fsecret.jpg';
 const signed=base+uploads+'private.jpg?token=example';
 const images=[source,external,outside,nonMedia,encoded,signed].map((src,id)=>({id,src}));
 const product={handle:'photo',title:'Photo',images,variants:[{price:'1.00',featured_image:{id:0}}]};
 const expected=[alias+uploads+'photo.jpg',external,outside,nonMedia,encoded,signed];
 const input=toProduct(product,conn.url,undefined,conn);
 assert.deepEqual(input.files.map(file=>file.originalSource),expected);
 assert.equal(input.variants[0].file.originalSource,expected[0]);
 assert.deepEqual(toProduct(product,conn.url).files.map(file=>file.originalSource),images.map(image=>image.src));
});
