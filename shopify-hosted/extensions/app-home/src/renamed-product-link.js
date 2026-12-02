import {translate} from './i18n.js';
import {text} from './values.js';
import {wooPages} from './woo.js';
import {PRODUCT_BY_HANDLE} from './admin.js';

// The products endpoint can return either products or variations when filtering
// by SKU. Require an exact, complete response for every requested owner.
async function verifyWooSkuOwners(read, owners, stop){
 for(let i=0;i<owners.length;i+=20){
  if(stop())throw Error(translate('y1t'));
  const batch=owners.slice(i,i+20),expected=new Map(batch.map(row=>[row.id,row]));
  const {body,total,pages}=await read('products',{sku:batch.map(row=>row.sku).join(','),
   _fields:'id,parent_id,sku',per_page:100,page:1,orderby:'id',order:'asc'});
  if(!Array.isArray(body)||Number(total)!==batch.length||Number(pages)!==1||body.length!==batch.length)throw Error(translate('z62'));
  for(const row of body){
   const owner=expected.get(row?.id);
   if(!owner||row.parent_id!==owner.parent_id||row.sku!==owner.sku)throw Error(translate('z62'));
   expected.delete(row.id);
  }
 }
}

export async function findRenamedProduct(source,read,query,stop){
 if(source.status!=='publish'||!text(source.slug))throw Error(translate('z62'));
 const variable=source.type==='variable';
 const sourceVariants=variable?await wooPages(read,'products/'+source.id+'/variations',{cap:250,stop}):[source];
 if(!sourceVariants.length||variable&&(!Array.isArray(source.variations)||
    source.variations.length!==sourceVariants.length||new Set(source.variations).size!==sourceVariants.length||
    !sourceVariants.every(row=>source.variations.includes(row.id))))throw Error(translate('z65'));
 const owners=sourceVariants.map(row=>({id:row.id,parent_id:variable?source.id:0,sku:text(row.sku)}));
 if(owners.some(row=>!row.sku||row.sku.length>100||row.sku.includes(','))||
    new Set(owners.map(row=>row.sku.toLowerCase())).size!==owners.length)throw Error(translate('z62'));
 const [{sku}]=owners;
 const {productVariants}=await query('query StoreCloneRenamedProduct($q:String!){productVariants(first:20,query:$q){nodes{sku product{id}} pageInfo{hasNextPage}}}',{q:'sku:'+JSON.stringify(sku)});
 if(productVariants?.pageInfo?.hasNextPage!==false||!Array.isArray(productVariants.nodes))throw Error(translate('z62'));
 const matches=productVariants.nodes.filter(row=>text(row.sku).toLowerCase()===sku.toLowerCase());
 if(!matches.length)throw Error(translate('z63'));
 if(matches.length!==1||matches[0].sku!==sku||!/^gid:\/\/shopify\/Product\/\d+$/.test(matches[0].product?.id))throw Error(translate('z62'));
 await verifyWooSkuOwners(read,owners,stop);
 return {id:matches[0].product.id,sourceVariants,owners};
}

export async function confirmRenamedProduct(payload,read,query,stop){
 await verifyWooSkuOwners(read,payload.sourceSkuOwners,stop);
 const {productByIdentifier}=await query(PRODUCT_BY_HANDLE,{handle:payload.sourceHandle});
 if(productByIdentifier!==null&&productByIdentifier?.id!==payload.id)throw Error(translate('z62'));
}
