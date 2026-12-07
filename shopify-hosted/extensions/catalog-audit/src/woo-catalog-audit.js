import {translate} from '../../app-home/src/i18n.js';
import {positiveId} from '../../app-home/src/values.js';
import {wooAuditProjection,wooInventoryPolicy,wooRead} from '../../app-home/src/woo.js';

const liveVariationStatuses=new Set(['publish','private']);
const listedVariation=child=>!child.status||liveVariationStatuses.has(child.status);
const wholeNumber=/^(0|[1-9]\d*)$/;
const VARIATION_WORKERS=4;
const PAGE_SIZE=100,SCAN_LIMIT=50000;
const TARGET_LIMIT=25;
class CensusError extends Error{}
const incomplete=(path,reason,details)=>new CensusError(`WooCommerce returned an incomplete catalog census for ${path}. ${reason} (${details}).`);
function verifyRunning(stop){if(stop())throw Error(translate('y1t'));}
const headerCount=value=>wholeNumber.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null;
const headerLabel=(value,count)=>count??(value==null?'missing':'invalid');

async function readPages(read,path,stop,onPage,{observe=()=>{},declared,include}={}){
 const rows=[],seen=new Set(),eligible=new Set();
 let total,last=0;
 for(let page=1;;page++){
  verifyRunning(stop);
  const result=await read(path,{per_page:PAGE_SIZE,page,orderby:'id',order:'asc',status:'any',...(include?{include:include.join(',')}:{})});
  const body=Array.isArray(result.body)?result.body:null;
  for(const row of body||[]){
   if(!positiveId(row?.id))continue;
   observe(row.id);
   seen.add(row.id);
   if(listedVariation(row))eligible.add(row.id);
  }
  const count=headerCount(result.total),pages=headerCount(result.pages);
  const expected=count===null?'unknown':Math.min(PAGE_SIZE,Math.max(0,count-(page-1)*PAGE_SIZE));
  const details=`page ${page}, header total ${headerLabel(result.total,count)}, header pages ${headerLabel(result.pages,pages)}, expected page rows ${expected}, received ${body?.length??'non-list'}, distinct observed IDs ${seen.size}, eligible IDs ${eligible.size}${declared===undefined?'':`, declared IDs ${declared}`}`;
  if(count===null||pages===null||pages!==Math.ceil(count/PAGE_SIZE)||page>Math.max(1,pages))throw incomplete(path,'Pagination headers are missing or inconsistent',details);
  if(count>SCAN_LIMIT)throw incomplete(path,'Source exceeds the scan limit',details);
  if(total!==undefined&&count!==total)throw incomplete(path,`Pagination total changed from ${total}`,details);
  if(!body||body.length!==expected)throw incomplete(path,'Page size differs from the headers',details);
  if(include&&(count!==include.length||body.some((row,index)=>row?.id!==include[index]||row.type==='variation'||(row.parent_id!=null&&row.parent_id!==0)))){
   throw incomplete(path,'The response differs from the requested parent product IDs',details);
  }
  for(const row of body){
   if(!positiveId(row?.id)||row.id<=last)throw incomplete(path,'IDs are invalid, repeated, or out of order',details);
   last=row.id;
   rows.push(row);
  }
  total=count;
  onPage(rows.length,total);
  if(page>=pages)return {rows,total,pages};
 }
}

function verifyChildren(parent,{rows:children,total,pages},path){
 const declared=parent.variations??[];
 // The parent lists published and private variations. The child endpoint can also return drafts.
 const eligible=new Set(children.filter(listedVariation).map(child=>child.id));
 const validDeclared=Array.isArray(declared)?declared.filter(positiveId):[];
 const ids=new Set(validDeclared);
 const missing=[...ids].filter(id=>!eligible.has(id)).length;
 const extra=[...eligible].filter(id=>!ids.has(id)).length;
 const wrongParent=children.filter(child=>child.parent_id!=null&&child.parent_id!==parent.id).length;
 const invalid=Array.isArray(declared)?declared.length-validDeclared.length:'non-list';
 const repeated=validDeclared.length-ids.size;
 if(invalid||repeated||missing||extra||wrongParent){
  throw incomplete(path,'Declared and returned variation ownership differ',
   `header total ${total}, header pages ${pages}, declared IDs ${ids.size}, received ${children.length}, eligible IDs ${eligible.size}, invalid declarations ${invalid}, repeated declarations ${repeated}, missing eligible IDs ${missing}, unexpected eligible IDs ${extra}, conflicting parent IDs ${wrongParent}`);
 }
}

function stockEvidence(parent,variant){
 const policy=wooInventoryPolicy(variant.backorders??parent.backorders);
 const status=variant.stock_status;
 if(variant!==parent&&(variant.manage_stock==='parent'||parent.manage_stock===true&&variant.manage_stock!==true)){
  return {tracked:null,quantity:null,policy,status,unsupported:translate('z68')};
 }
 const tracked=typeof variant.manage_stock==='boolean'?variant.manage_stock:null;
 const quantity=tracked&&Number.isSafeInteger(variant.stock_quantity)?variant.stock_quantity:null;
 return {tracked,quantity,policy,status,unsupported:tracked===null||tracked&&quantity===null?translate('z69'):null};
}

function project(parent,children,origin,fx,units){
 const variants=children.map(raw=>({id:raw.id,parentId:parent.id,raw,stock:stockEvidence(parent,raw),expected:null,unsupported:null}));
 const projected=parent.type==='variable'?variants.filter(row=>{
  if(listedVariation(row.raw))return true;
  row.unsupported=translate('z7o');
  return false;
 }):variants;
 let expected=null,unsupported=null;
 function setVariant(row,value){
  row.expected=value;
  if(row.stock.tracked===null)delete value.inventoryItem.tracked;
  else value.inventoryItem.tracked=row.stock.tracked;
  if(row.stock.policy)value.inventoryPolicy=row.stock.policy;
 }
 try{
  expected=wooAuditProjection(parent,projected.map(row=>row.raw),origin,fx,units,children.length===projected.length);
  projected.forEach((row,index)=>setVariant(row,expected.variants[index]));
 }catch(error){
  unsupported=error.message;
  for(const row of projected){
   if(parent.type!=='variable'){row.unsupported=unsupported;continue;}
   try{setVariant(row,wooAuditProjection({...parent,variations:[row.id]},[row.raw],origin,fx,units,false).variants[0]);}
   catch(childError){row.unsupported=childError.message;}
  }
 }
 return {id:parent.id,sourceId:`woo:${parent.id}`,raw:parent,variants,expected,unsupported};
}

/** A GET-only census of each Woo endpoint as it was read, with stable raw IDs and Shopify-shaped expectations. */
export async function readWooCatalogAudit(conn,{fetcher=fetch,fx=1,stop=()=>false,onProgress=()=>{},productIds}={}){
 if(!Number.isFinite(fx)||fx<=0||fx>1_000_000)throw Error(translate('z7u'));
 let include;
 if(productIds!==undefined){
  if(!Array.isArray(productIds)||!productIds.length||productIds.length>TARGET_LIMIT||
     ![...productIds].every(positiveId)||new Set(productIds).size!==productIds.length){
   throw Error(`Enter 1 to ${TARGET_LIMIT} different WooCommerce parent product IDs.`);
  }
  include=[...productIds].sort((a,b)=>a-b);
 }
 let halted=false;
 const stopped=()=>halted||stop();
 const woo=wooRead(conn,(url,options)=>{
  verifyRunning(stopped);
  return fetcher(url,options);
 });
 const read=async (path,params)=>{
  verifyRunning(stopped);
  const response=await woo(path,params).catch(error=>{
   verifyRunning(stopped);
   throw error;
  });
  verifyRunning(stopped);
  return response;
 };
 const currency=(await read('settings/general/woocommerce_currency')).body.value;
 if(!/^[A-Z]{3}$/.test(currency||''))throw Error(translate('z42'));
 const {rows:parents}=await readPages(read,'products',stop,(done,total)=>onProgress({phase:'products',done,total}),{include});
 const owners=new Map(parents.map(parent=>[parent.id,null]));
 const groups=parents.map(parent=>[parent,parent.type==='simple'?[parent]:[]]);
 const variableGroups=groups.filter(([parent])=>parent.type==='variable'||parent.variations?.length);
 const parentsTotal=variableGroups.length;
 let next=0,parentsDone=0,variations=0,unverifiedVariationParents=0;
 function variationProgress(done,total,parentId){
  onProgress({phase:'variations',parentId,done,total,parentsDone,parentsTotal,parentsUnverified:unverifiedVariationParents});
 }
 async function scanVariations(){
  try{
   while(!stopped()&&next<parentsTotal){
    const group=variableGroups[next++],parent=group[0];
    const path=`products/${parent.id}/variations`;
    const declared=parent.variations??[];
    let count=null;
    try{
     const census=await readPages(read,path,stopped,(done,total)=>{
      if(done<total)variationProgress(done,total,parent.id);
     },{declared:Array.isArray(declared)?new Set(declared.filter(positiveId)).size:'non-list',observe:id=>{
      if(owners.has(id)&&owners.get(id)!==parent.id)throw Error(`WooCommerce returned an incomplete catalog census for ${path}. A variation ID is shared by multiple catalog records.`);
      owners.set(id,parent.id);
     }});
     verifyRunning(stopped);
     verifyChildren(parent,census,path);
     group[1]=census.rows;
     count=census.rows.length;
     variations+=count;
    }catch(error){
     verifyRunning(stopped);
     if(!(error instanceof CensusError))throw error;
     group[2]=error.message;
     unverifiedVariationParents++;
    }
    parentsDone++;
    variationProgress(count,count,parent.id);
   }
  }catch(error){
   halted=true;
   throw error;
  }
 }
 if(parentsTotal)variationProgress(0,0);
 const workers=Array.from({length:Math.min(VARIATION_WORKERS,parentsTotal)},scanVariations);
 try{await Promise.all(workers);}
 catch(error){await Promise.allSettled(workers);throw error;}
 verifyRunning(stop);
 const units={},warnings=[];
 if(unverifiedVariationParents)warnings.push(`WooCommerce variation membership is unverified for ${unverifiedVariationParents} ${unverifiedVariationParents===1?'product':'products'}. See the catalog audit CSV for details.`);
 for(const [key,required,allowed] of [
  ['weight',row=>row.weight,['kg','g','lbs','oz']],
  ['dimension',row=>Object.values(row.dimensions||{}).some(Boolean),['m','cm','mm','in','yd']],
 ]){
  if(!groups.some(([parent,children])=>required(parent)||children.some(required)))continue;
  try{
   const {body}=await read(`settings/products/woocommerce_${key}_unit`);
   if(allowed.includes(body.value)){units[key]=body.value;continue;}
  }catch{verifyRunning(stop);}
  warnings.push(`WooCommerce ${key} unit is unverified.`);
 }
 const products=groups.map(([parent,children,variationIssue=null])=>{
  verifyRunning(stop);
  if(variationIssue)return {id:parent.id,sourceId:`woo:${parent.id}`,raw:parent,variants:[],expected:null,unsupported:null,variationEvidence:'unverified',variationIssue};
  return {...project(parent,children,conn.url,fx,units),variationEvidence:'verified',variationIssue:null};
 });
 verifyRunning(stop);
 return {origin:conn.url,currency,fx,products,counts:{products:products.length,variations,unverifiedVariationParents},warnings};
}
