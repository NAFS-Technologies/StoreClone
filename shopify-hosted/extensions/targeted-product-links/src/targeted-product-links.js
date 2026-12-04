import {adminQuery} from '../../app-home/src/admin.js';
import {executeAdditional,scanAdditional} from '../../app-home/src/additional.js';
import {translate} from '../../app-home/src/i18n.js';
import {positiveId} from '../../app-home/src/values.js';

const MAX_PRODUCTS=25,PAGE_SIZE=100,MAX_PAGE=10000;
const issueReasons=new Map([
  [translate('z7l'),'source_unsupported'],
  [translate('z60'),'source_identity_conflict'],
  [translate('z63'),'shopify_product_missing'],
  [translate('z64'),'shopify_variant_limit'],
  [translate('z65'),'variant_structure_mismatch'],
  [translate('z6g'),'variant_structure_mismatch'],
  [translate('z6a'),'source_sku_duplicate'],
  [translate('z6b'),'variant_options_mismatch'],
  [translate('z6e'),'variant_sku_unverified'],
  [translate('z7o'),'source_variant_unsupported'],
  [translate('ty'),'source_option_unverified'],
]);
const reviewReasons=new Map([
  ['source_unavailable','This ID was unavailable in WooCommerce.'],
  ['source_unsupported','This WooCommerce product has unsupported or incomplete details.'],
  ['source_not_published','The WooCommerce product is unpublished.'],
  ['source_handle_unverified','The WooCommerce product has no verified handle.'],
  ['source_identity_conflict','This Shopify product has a conflicting source identity.'],
  ['source_identity_duplicate','Multiple Shopify products already claim this WooCommerce identity.'],
  ['shopify_product_missing','StoreClone could not find a Shopify product for this WooCommerce product.'],
  ['shopify_product_changed','The Shopify product or its variants changed during verification.'],
  ['shopify_handle_changed','The Shopify handle changed during verification.'],
  ['product_title_mismatch','The WooCommerce and Shopify product titles differ.'],
  ['shopify_variant_limit','This Shopify product has more than 250 variants.'],
  ['variant_structure_mismatch','The complete WooCommerce and Shopify variant sets could not be matched.'],
  ['source_sku_missing','A WooCommerce variant is missing a SKU.'],
  ['source_sku_duplicate','More than one WooCommerce variant uses the same SKU.'],
  ['woo_sku_ownership_unverified','WooCommerce did not verify a unique owner for every source SKU.'],
  ['shopify_sku_ownership_unverified','Shopify did not verify a unique owner for every source SKU.'],
  ['shopify_sku_owner_conflict','Shopify returned more than one variant or a different variant for a source SKU.'],
  ['shopify_sku_case_mismatch','The Shopify SKU uses different letter casing.'],
  ['source_barcode_duplicate','More than one WooCommerce variant uses the same barcode.'],
  ['shopify_barcode_owner_conflict','A different Shopify variant uses a WooCommerce barcode.'],
  ['shopify_barcode_ownership_unverified','Shopify barcode ownership could not be verified.'],
  ['variant_barcode_conflict','The WooCommerce and Shopify variants have different barcodes.'],
  ['renamed_variant_barcode_mismatch','A variant barcode differs on the renamed Shopify product.'],
  ['variant_options_mismatch','The WooCommerce and Shopify variant options differ.'],
  ['variant_sku_unverified','Each WooCommerce variant needs one exact SKU match on this Shopify product.'],
  ['source_variant_unsupported','A WooCommerce variant is disabled or downloadable.'],
  ['source_option_unverified','A WooCommerce variant has a missing or wildcard option.'],
  ['target_conflict','More than one selected WooCommerce product matches the same Shopify product.'],
  ['match_unverified','The Shopify product match could not be verified.'],
  ['link_unverified','The saved source identity could not be verified.'],
]);
export const productLinkReviewText=reason=>reviewReasons.get(reason)??reviewReasons.get('match_unverified');

function checkIds(ids,limit=MAX_PRODUCTS){
  if(!Array.isArray(ids)||!ids.length||ids.length>limit||
    !ids.every(positiveId)||new Set(ids).size!==ids.length)throw Error(`Enter up to ${limit} different WooCommerce product IDs.`);
  return [...ids].sort((a,b)=>a-b);
}

export function parseProductLinkIds(input){
  const text=typeof input==='string'&&input.length<=1000?input.trim():'';
  return checkIds(/^[1-9][0-9]*(?:(?:\s*,\s*|\s+)[1-9][0-9]*)*$/.test(text)?text.split(/[\s,]+/).map(Number):[]);
}

export function parseProductLinkPage(input){
  const page=typeof input==='string'&&/^[1-9][0-9]{0,4}$/.test(input.trim())?Number(input):input;
  if(!positiveId(page)||page>MAX_PAGE)throw Error('Enter a WooCommerce source page from 1 to 10000.');
  return page;
}

export async function previewProductLinks(conn,{productIds,page,sample=false,checkRenamedHandles=false,query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false}={}){
  const ids=productIds===undefined?null:checkIds(productIds);
  if(ids&&(page!==undefined||sample))throw Error('Choose WooCommerce product IDs or a source page.');
  if(checkRenamedHandles&&!ids)throw Error('Enter exact product IDs to check renamed handles.');
  const sourcePage=ids?1:parseProductLinkPage(page);
  const demo=!ids&&sample===true;
  const plan=await scanAdditional(conn,{entity:'product_links',page:sourcePage,demo,authorized:true,crossCheck:true,
    options:ids?{productIds:ids,checkRenamedHandles}:{},stop},query,fetcher);
  const records=new Map();
  const targets=new Map();
  const expected=ids?plan.total:Math.min(demo?5:PAGE_SIZE,Math.max(0,plan.total-(sourcePage-1)*PAGE_SIZE));
  if(expected!==plan.records.length)throw Error('WooCommerce returned an incomplete product selection.');
  for(const record of plan.records){
    const {sourceId}=record,target=record.payload?.id;
    if(!positiveId(sourceId)||ids&&!ids.includes(sourceId)||records.has(sourceId)||record.payload&&record.payload.sourceId!==sourceId){
      throw Error('WooCommerce returned unexpected product IDs.');
    }
    records.set(sourceId,record);
    if(!record.issue&&target)targets.set(target,(targets.get(target)??0)+1);
  }
  const rows=(ids??[...records.keys()]).map(sourceId=>{
    const record=records.get(sourceId),target=record?.payload?.id;
    const label=record?.label??'';
    if(!record)return {sourceId,label,status:'review',reason:'source_unavailable'};
    if(record.issue||!target){
      const reason=reviewReasons.has(record.issue)?record.issue:issueReasons.get(record.issue)??'match_unverified';
      if(record.issue)record.issue=reason;
      const skuOwners=reason==='shopify_sku_owner_conflict'?record.skuOwners:null;
      return {sourceId,label,status:'review',reason,...(skuOwners?{skuOwners}:{})};
    }
    if(targets.get(target)!==1)return {sourceId,label,status:'review',reason:'target_conflict'};
    const {sourceHandle,handle}=record.payload;
    return {sourceId,label,status:record.skip?'linked':'ready',...(sourceHandle?{sourceHandle,targetHandle:handle}:{})};
  });
  progress(rows.length,rows.length);
  return {origin:conn.url,shop:plan.shop,rows,plan,...(!ids?{sourcePage,pages:plan.pages}:{})};
}

export async function applyProductLinks(preview,conn,{sourceIds,confirmed=false,query=adminQuery,fetcher=fetch,progress=()=>{},stop=()=>false}={}){
  if(confirmed!==true)throw Error('Confirm the selected product links first.');
  if(preview?.plan?.entity!=='product_links'||preview.origin!==conn?.url)throw Error('The WooCommerce source changed. Preview again.');
  const selected=new Set(checkIds(sourceIds,preview.plan.options.productIds?MAX_PRODUCTS:PAGE_SIZE));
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
