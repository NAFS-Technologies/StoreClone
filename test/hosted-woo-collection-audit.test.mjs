import assert from 'node:assert/strict';
import test from 'node:test';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {readWooCollectionAudit} from '../shopify-hosted/extensions/catalog-audit/src/woo-collection-audit.js';

const conn=connection('https://example.com/wp','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const term=(id,extra={})=>({id,name:`Term ${id}`,slug:`term-${id}`,description:'',image:null,...extra});
const product=(id,extra={})=>({id,sourceId:`woo:${id}`,raw:{id,status:'publish',catalog_visibility:'visible',categories:[],brands:[],...extra}});
const census=products=>({origin:conn.url,products,counts:{products:products.length}});

function fixture(categories=[],brands=[],override=()=>{}){
 const calls=[];
 const fetcher=(request,options)=>{
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.ok(options.headers.Authorization.startsWith('Basic '));
  assert.ok(!request.includes(conn.secret));
  const url=new URL(request),path=url.pathname.split('/wc/v3/')[1];
  const page=Number(url.searchParams.get('page'));
  assert.deepEqual(Object.fromEntries(url.searchParams),{per_page:'100',page:String(page),orderby:'id',order:'asc',hide_empty:'false'});
  assert.ok(path==='products/categories'||path==='products/brands',`unexpected path ${path}`);
  calls.push([path,page]);
  const terms=path==='products/categories'?categories:brands;
  const body=terms.slice((page-1)*100,page*100);
  const headers={'x-wp-total':String(terms.length),'x-wp-totalpages':String(Math.ceil(terms.length/100))};
  return override({path,page,body,headers})??Response.json(body,{headers});
 };
 return {calls,fetcher};
}

test('enumerates exact category and brand pages, retains empty terms, and separates direct membership from publication',async()=>{
 const categories=Array.from({length:101},(_,index)=>term(index+1));
 categories[0]=term(1,{slug:'brand-kit',parent:0});
 categories[100]=term(101,{parent:1});
 const kit=term(1,{name:'Kit',slug:'kit',description:'<p class="field">Kit</p><script>bad</script>',image:{src:'/media/kit.jpg',alt:'Kit photo'},meta_data:[{key:'_yoast_wpseo_title',value:'Kit SEO'}]});
 const {fetcher,calls}=fixture(categories,[kit,term(2)]);
 const source=census([
  product(10,{categories:[{id:1},{id:101}],brands:[{id:1,name:'Kit'}]}),
  product(11,{status:'private',catalog_visibility:'hidden',categories:[{id:101}]}),
  product(12,{status:'draft',categories:[{id:101}]}),
 ]);
 const progress=[];
 const result=await readWooCollectionAudit(conn,source,{fetcher,onProgress:event=>progress.push(event)});
 assert.deepEqual(calls,[['products/categories',1],['products/categories',2],['products/brands',1]]);
 assert.deepEqual(progress.map(event=>[event.phase,event.done,event.total]),[['categories',100,101],['categories',101,101],['brands',2,2]]);
 assert.deepEqual(result.coverage,{category:{terms:'verified',membership:'verified'},brand:{terms:'verified',membership:'verified'}});
 assert.deepEqual(result.warnings,[]);
 assert.equal(result.collections.length,103);
 const [parent,child,empty,brand,emptyBrand]=['woo:category:1','woo:category:101','woo:category:2','woo:brand:1','woo:brand:2'].map(id=>result.collections.find(row=>row.sourceId===id));
 assert.deepEqual(parent.members.map(member=>member.sourceId),['woo:10']);
 assert.deepEqual(child.members,[{sourceId:'woo:10',status:'publish',catalogVisibility:'visible'},
  {sourceId:'woo:11',status:'private',catalogVisibility:'hidden'},{sourceId:'woo:12',status:'draft',catalogVisibility:'visible'}]);
 assert.equal(child.raw.parent,1);
 assert.equal(child.publication,'unverified');
 assert.equal(child.membershipEvidence,'verified');
 assert.equal(empty.inMigrationScope,true);
 assert.deepEqual(empty.members,[]);
 assert.equal(empty.imageEvidence,'absent');
 assert.equal(emptyBrand.inMigrationScope,false);
 assert.deepEqual(brand.expected,{handle:'brand-kit-brand-1',title:'Kit',descriptionHtml:'<p>Kit</p>',seo:{title:'Kit SEO'},image:{src:'https://example.com/media/kit.jpg',altText:'Kit photo'}});
 assert.equal(brand.imageEvidence,'present');
});

test('exposes incomplete or unavailable brand coverage and keeps product-derived references',async()=>{
 const source=census([product(10,{brands:[{id:5,name:'Fallback',slug:'fallback'}]})]);
 for(const invalidBrand of [Response.json([],{status:404}),Response.json([term(5)])]){
  const {fetcher}=fixture([],[],({path})=>path==='products/brands'?invalidBrand:null);
  const result=await readWooCollectionAudit(conn,source,{fetcher});
  assert.deepEqual(result.coverage.brand,{terms:'unverified',membership:'unverified'});
  assert.match(result.warnings[0],/brand term census is unverified/);
  const [row]=result.collections;
  assert.equal(row.sourceId,'woo:brand:5');
  assert.equal(row.termEvidence,'product-reference');
  assert.equal(row.membershipEvidence,'unverified');
  assert.deepEqual(row.expected,{handle:'brand-fallback',title:'Fallback'});
  assert.equal(row.imageEvidence,'unverified');
 }
});

test('keeps known positive relationships but flags unavailable and inconsistent assignments',async()=>{
 const {fetcher}=fixture([term(1,{image:{src:'http://example.com/invalid.jpg'}})],[term(5)]);
 const result=await readWooCollectionAudit(conn,census([
  product(10,{categories:[{id:1},{id:1},{id:2,name:'Unknown'}],brands:[{id:5}]}),
  product(11,{brands:undefined,status:undefined,catalog_visibility:undefined}),
 ]),{fetcher});
 assert.deepEqual(result.coverage,{category:{terms:'verified',membership:'unverified'},brand:{terms:'verified',membership:'unverified'}});
 assert.equal(result.warnings.length,2);
 const [known,dangling]=result.collections;
 assert.equal(known.members.length,1);
 assert.equal(known.imageEvidence,'unverified');
 assert.equal(known.expected.image,undefined);
 assert.equal(dangling.termEvidence,'product-reference');
 assert.equal(dangling.sourceId,'woo:category:2');
});

test('fails closed on incomplete category pages, repeated IDs, or missing source product proof',async()=>{
 const categories=Array.from({length:101},(_,index)=>term(index+1));
 for(const override of [
  ({page,body})=>page===2?Response.json(body):null,
  ({page,headers})=>page===2?Response.json([],{headers}):null,
  ({page,headers})=>page===2?Response.json([term(100)],{headers}):null,
 ]){
  const {fetcher,calls}=fixture(categories,[],override);
  await assert.rejects(readWooCollectionAudit(conn,census([]),{fetcher}),/collection census|WooCommerce pagination/);
  assert.equal(calls.length,2);
 }
 const {fetcher,calls}=fixture();
 const missing=census([product(10)]);
 missing.counts.products=2;
 await assert.rejects(readWooCollectionAudit(conn,missing,{fetcher}),/product census is incomplete/);
 assert.deepEqual(calls,[]);
});

test('stops between taxonomy scans',async()=>{
 const {fetcher,calls}=fixture();
 let stopped=false;
 await assert.rejects(readWooCollectionAudit(conn,census([]),{fetcher,stop:()=>stopped,onProgress:()=>{stopped=true;}}),/Scan stopped/);
 assert.deepEqual(calls,[['products/categories',1]]);
});
