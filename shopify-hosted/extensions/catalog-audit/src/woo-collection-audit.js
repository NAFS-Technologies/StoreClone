import {descriptionHtml,publicHttps} from '../../app-home/src/catalog.js';
import {sourceSeo} from '../../app-home/src/fidelity.js';
import {translate} from '../../app-home/src/i18n.js';
import {positiveId} from '../../app-home/src/values.js';
import {wooPages,wooRead} from '../../app-home/src/woo.js';

const wholeNumber=/^(0|[1-9]\d*)$/;
const str=value=>typeof value==='string'?value:'';
const safeSlug=(value,id)=>str(value).toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,230)||`woo-${id}`;
function verifyRunning(stop){if(stop())throw Error(translate('y1t'));}

async function readTerms(read,path,cap,stop,onPage){
 return wooPages(async (route,params)=>{
  const result=await read(route,params);
  verifyRunning(stop);
  const total=Number(result.total),pages=Number(result.pages);
  const remaining=total-(params.page-1)*params.per_page;
  if(!wholeNumber.test(result.total)||!Number.isSafeInteger(total)||!wholeNumber.test(result.pages)||pages!==Math.ceil(total/params.per_page)||
   !Array.isArray(result.body)||result.body.length!==Math.min(remaining,params.per_page)){
   throw Error(`WooCommerce returned an incomplete collection census for ${path}.`);
  }
  return result;
 },path,{cap,params:{hide_empty:false},stop,onPage});
}

function indexMembership(source,stop){
 const indexes={category:{terms:new Map(),complete:true},brand:{terms:new Map(),complete:true}};
 let previous=0;
 for(const {id,raw,sourceId} of source.products){
  verifyRunning(stop);
  if(!positiveId(id)||id<=previous||raw?.id!==id||sourceId!==`woo:${id}`)throw Error('The WooCommerce product census is incomplete.');
  previous=id;
  const member={sourceId,status:str(raw.status)||null,catalogVisibility:str(raw.catalog_visibility)||null};
  for(const [kind,field] of [['category','categories'],['brand','brands']]){
   const index=indexes[kind],assigned=raw[field];
   if(!Array.isArray(assigned)){index.complete=false;continue;}
   const seen=new Set();
   for(const term of assigned){
    if(!positiveId(term?.id)||seen.has(term.id)){index.complete=false;continue;}
    seen.add(term.id);
    const entry=index.terms.get(term.id)||{raw:term,members:[]};
    entry.members.push(member);
    index.terms.set(term.id,entry);
   }
  }
 }
 return indexes;
}

function collectionRows(kind,terms,index,origin,occupied,stop){
 const verifiedTerms=new Map((terms||[]).map(term=>[term.id,term]));
 const membership=terms&&index.complete&&[...index.terms.keys()].every(id=>verifiedTerms.has(id))?'verified':'unverified';
 // StoreClone allocates category handles first and brand handles in first-product order.
 const ids=kind==='category'?new Set([...verifiedTerms.keys(),...index.terms.keys()]):new Set([...index.terms.keys(),...verifiedTerms.keys()]);
 const collections=[];
 for(const id of ids){
  verifyRunning(stop);
  const entry=index.terms.get(id),verified=verifiedTerms.get(id);
  const raw=verified||entry.raw,members=entry?.members||[];
  const inMigrationScope=kind==='category'||members.length>0;
  let handle=safeSlug(kind==='brand'?'brand-'+(raw.slug||raw.name):raw.slug,id);
  if(inMigrationScope&&occupied.has(handle))handle=safeSlug(`${handle}-${kind}-${id}`,id);
  let unsupported=null;
  if(inMigrationScope&&occupied.has(handle))unsupported='Source collection handles collide after WooCommerce normalization.';
  if(inMigrationScope)occupied.add(handle);
  const expected={handle};
  if(str(raw.name).trim())expected.title=raw.name;
  else unsupported='The WooCommerce collection title is unavailable.';
  if(typeof raw.description==='string')expected.descriptionHtml=descriptionHtml(raw.description);
  const seo=sourceSeo(raw);
  if(seo)expected.seo=seo;
  let imageEvidence=verified&&raw.image===null?'absent':'unverified';
  if(str(raw.image?.src)){
   try{
    expected.image={src:publicHttps(raw.image.src,origin).href,altText:str(raw.image.alt)};
    if(verified)imageEvidence='present';
   }catch{/* An unsupported source image URL cannot establish image parity. */}
  }
  collections.push({id,kind,sourceId:`woo:${kind}:${id}`,raw,expected,members,
   termEvidence:verified?'verified':'product-reference',membershipEvidence:membership,imageEvidence,
   publication:'unverified',inMigrationScope,unsupported});
 }
 return {collections,coverage:{terms:terms?'verified':'unverified',membership}};
}

/** Census Woo taxonomy terms and direct assignments, using the completed product scan. */
export async function readWooCollectionAudit(conn,source,{fetcher=fetch,stop=()=>false,onProgress=()=>{}}={}){
 if(source?.origin!==conn.url||!Array.isArray(source.products)||source.products.length!==source.counts?.products){
  throw Error('The WooCommerce product census is incomplete.');
 }
 verifyRunning(stop);
 const indexes=indexMembership(source,stop),woo=wooRead(conn,(url,options)=>{
  verifyRunning(stop);
  return fetcher(url,options);
 });
 const warnings=[];
 const categoryTerms=await readTerms(woo,'products/categories',50000,stop,(done,total)=>onProgress({phase:'categories',done,total}));
 let brandTerms;
 try{brandTerms=await readTerms(woo,'products/brands',5000,stop,(done,total)=>onProgress({phase:'brands',done,total}));}
 catch{
  verifyRunning(stop);
  warnings.push('The WooCommerce brand term census is unverified. Product references are included where available.');
 }
 verifyRunning(stop);
 const occupied=new Set();
 const category=collectionRows('category',categoryTerms,indexes.category,conn.url,occupied,stop);
 const brand=collectionRows('brand',brandTerms,indexes.brand,conn.url,occupied,stop);
 for(const [kind,{coverage}] of [['category',category],['brand',brand]]){
  if(coverage.terms==='verified'&&coverage.membership==='unverified')warnings.push(`WooCommerce ${kind} membership is unverified because some product assignments were unavailable or inconsistent.`);
 }
 return {origin:conn.url,collections:[...category.collections,...brand.collections],coverage:{category:category.coverage,brand:brand.coverage},warnings};
}
