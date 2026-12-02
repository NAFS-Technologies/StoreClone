import {translate} from './i18n.js';
import {text} from './values.js';
import {wooPages} from './woo.js';
import {PRODUCT_BY_HANDLE} from './admin.js';
import {productLinkError,skuOwnerConflict} from './mapped-updates.js';

// The products endpoint can return either products or variations when filtering
// by SKU. Require an exact, complete response for every requested owner.
export async function verifyWooSkuOwners(read, owners, stop, {allStatuses = false} = {}){
 for(let i=0;i<owners.length;i+=20){
  if(stop())throw Error(translate('y1t'));
  const batch=owners.slice(i,i+20),expected=new Map(batch.map(row=>[row.id,row]));
  const {body,total,pages}=await read('products',{sku:batch.map(row=>row.sku).join(','),
   ...(allStatuses ? {status:'any',context:'edit'} : {}),
   _fields:'id,parent_id,sku',per_page:100,page:1,orderby:'id',order:'asc'});
  if(allStatuses&&(total!==String(batch.length)||pages!=='1'))throw productLinkError('woo_sku_ownership_unverified');
  if(!Array.isArray(body)||Number(total)!==batch.length||Number(pages)!==1||body.length!==batch.length)throw productLinkError('woo_sku_ownership_unverified');
  for(const row of body){
   const owner=expected.get(row?.id);
   if(!owner||row.parent_id!==owner.parent_id||row.sku!==owner.sku)throw productLinkError('woo_sku_ownership_unverified');
   expected.delete(row.id);
  }
 }
}

export async function findRenamedProduct(source,read,query,stop){
 if(source.status!=='publish')throw productLinkError('source_not_published');
 if(!text(source.slug))throw productLinkError('source_handle_unverified');
 const variable=source.type==='variable';
 const sourceVariants=variable?await wooPages(read,'products/'+source.id+'/variations',{cap:250,stop}):[source];
 if(!sourceVariants.length||variable&&(!Array.isArray(source.variations)||
    source.variations.length!==sourceVariants.length||new Set(source.variations).size!==sourceVariants.length||
    !sourceVariants.every(row=>source.variations.includes(row.id))))throw Error(translate('z65'));
 const owners=sourceVariants.map(row=>({id:row.id,parent_id:variable?source.id:0,sku:text(row.sku)}));
 if(owners.some(row=>!row.sku))throw productLinkError('source_sku_missing');
 if(owners.some(row=>row.sku.length>100||row.sku.includes(',')))throw productLinkError('woo_sku_ownership_unverified');
 if(new Set(owners.map(row=>row.sku.toLowerCase())).size!==owners.length)throw productLinkError('source_sku_duplicate');
 const [{sku}]=owners;
 const {productVariants}=await query('query StoreCloneRenamedProduct($q:String!){productVariants(first:20,query:$q){nodes{id sku product{id handle status}} pageInfo{hasNextPage}}}',{q:'sku:'+JSON.stringify(sku)});
 if(productVariants?.pageInfo?.hasNextPage!==false||!Array.isArray(productVariants.nodes))throw productLinkError('shopify_sku_ownership_unverified');
 const matches=productVariants.nodes.filter(row=>text(row.sku).toLowerCase()===sku.toLowerCase());
 if(!matches.length)throw Error(translate('z63'));
 if(matches.length!==1)throw skuOwnerConflict(sku,matches);
 if(matches[0].sku!==sku)throw productLinkError('shopify_sku_case_mismatch');
 if(!/^gid:\/\/shopify\/Product\/\d+$/.test(matches[0].product?.id))throw productLinkError('shopify_sku_ownership_unverified');
 await verifyWooSkuOwners(read,owners,stop);
 return {id:matches[0].product.id,sourceVariants,owners};
}

export async function confirmRenamedProduct(payload,read,query,stop){
 await verifyWooSkuOwners(read,payload.sourceSkuOwners,stop);
 const {productByIdentifier}=await query(PRODUCT_BY_HANDLE,{handle:payload.sourceHandle});
 if(productByIdentifier!==null&&productByIdentifier?.id!==payload.id)throw Error(translate('z62'));
}
