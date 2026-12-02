import {translate} from './i18n.js';
import {reviewError,sameJson} from './values.js';
import {cents} from './history-normalize.js';
const conflict=()=>reviewError(translate('y3a'));
export const couponOwnerTags=tags=>Array.isArray(tags)?tags.filter(tag=>typeof tag==='string'&&/^scwoo-/i.test(tag)):[];
const hasCouponOwner=(v,expected)=>{
 const owners=couponOwnerTags(v?.tags);
 return owners.length===1&&owners[0]===expected;
};
export const valueEqual=(v,w,c)=>w.percentage!==undefined?v?.__typename==='DiscountPercentage'&&v.percentage===w.percentage:v?.__typename==='DiscountAmount'&&v.amount.currencyCode===c&&cents(v.amount.amount)===cents(w.discountAmount.amount)&&v.appliesOnEachItem===w.discountAmount.appliesOnEachItem;
const matches=(v,p)=>valueEqual(v.customerGets.value,p.input.customerGets.value,p.currency)&&v.appliesOncePerCustomer===p.input.appliesOncePerCustomer&&v.usageLimit===(p.input.usageLimit??null);
const sameCode=(v,p)=>hasCouponOwner(v,p.sourceTag)&&v.codes.nodes.length===1&&!v.codes.pageInfo.hasNextPage&&v.codes.nodes[0].code.toLowerCase()===p.input.code.toLowerCase();
export async function sameScopedItems(id,items,query){
 const products=items.products?.productsToAdd,expected=products||items.collections?.add;
 if(!expected?.length||expected.length>250)return false;
 const {codeDiscountNode:node}=await query('query CouponScope($id:ID!,$first:Int!){codeDiscountNode(id:$id){id codeDiscount{... on DiscountCodeBasic{customerGets{items{__typename ... on DiscountProducts{products(first:$first){nodes{id} pageInfo{hasNextPage}} productVariants(first:1){nodes{id} pageInfo{hasNextPage}}} ... on DiscountCollections{collections(first:$first){nodes{id} pageInfo{hasNextPage}}}}}}}}}',{id,first:expected.length});
 const actual=node?.codeDiscount?.customerGets?.items;
 if(node?.id!==id||actual?.__typename!==(products?'DiscountProducts':'DiscountCollections'))return false;
 if(products&&(actual.productVariants?.pageInfo.hasNextPage!==false||actual.productVariants.nodes.length))return false;
 const scope=products?actual.products:actual.collections;
 if(scope?.pageInfo.hasNextPage!==false||scope.nodes.length!==expected.length)return false;
 const ids=new Set(scope.nodes.map(n=>n.id));
 return ids.size===expected.length&&expected.every(id=>ids.has(id));
}
export async function couponAction(p,query,allowUpdate=false){
 const read=async()=>{
  const {codeDiscountNodeByCode:code}=await query('query HistoryCoupon($code:String!){codeDiscountNodeByCode(code:$code){id}}',{code:p.input.code});
  const {codeDiscountNodes:found}=await query('query MappedCoupon($q:String!){codeDiscountNodes(first:3,query:$q){nodes{id codeDiscount{__typename ... on DiscountCodeBasic{tags status startsAt endsAt updatedAt asyncUsageCount usageLimit appliesOncePerCustomer codes(first:2){nodes{code} pageInfo{hasNextPage}} minimumRequirement{__typename} context{__typename} combinesWith{orderDiscounts productDiscounts shippingDiscounts} customerGets{items{__typename} value{__typename ... on DiscountPercentage{percentage} ... on DiscountAmount{amount{amount currencyCode} appliesOnEachItem}}}}}} pageInfo{hasNextPage}}}',{q:'tag:'+p.sourceTag});
  if(found.pageInfo.hasNextPage||found.nodes.length>1)throw conflict();
  const mapped=found.nodes[0];
  if(mapped&&(!hasCouponOwner(mapped.codeDiscount,p.sourceTag)||code?.id!==mapped.id)||code&&!mapped)throw conflict();
  return mapped;
 };
 if(!/^scwoo-[a-f0-9]{48}$/.test(p.sourceTag||''))throw conflict();
 const items=p.input.customerGets.items,all=items.all===true;
 const before=await read(),valid=n=>{
  const expiryTags=tags=>tags.filter(tag=>tag.startsWith('storeclone-original-expiry-')).sort();
  const v=n?.codeDiscount;return v?.__typename==='DiscountCodeBasic'&&v.status==='SCHEDULED'&&Date.parse(v.startsAt)===Date.parse(p.input.startsAt)&&v.asyncUsageCount===0&&v.endsAt==null&&!v.minimumRequirement&&!p.input.minimumRequirement&&v.context.__typename==='DiscountBuyerSelectionAll'&&Object.values(v.combinesWith).every(x=>x===false)&&sameCode(v,p)&&(!all||v.customerGets.items.__typename==='AllDiscountItems')&&sameJson(expiryTags(v.tags),expiryTags(p.input.tags));
 };
 if(!before)return async()=>{
  if(await read())throw conflict();
  // Shopify's code and tag search indexes can lag the successful mutation.
  const {discountCodeBasicCreate:r}=await query('mutation HistoryCouponCreate($input:DiscountCodeBasicInput!){discountCodeBasicCreate(basicCodeDiscount:$input){codeDiscountNode{id codeDiscount{... on DiscountCodeBasic{tags status startsAt usageLimit appliesOncePerCustomer codes(first:2){nodes{code} pageInfo{hasNextPage}} customerGets{value{__typename ... on DiscountPercentage{percentage} ... on DiscountAmount{amount{amount currencyCode} appliesOnEachItem}}}}}} userErrors{field}}}',{input:p.input});
  const created=r?.codeDiscountNode, discount=created?.codeDiscount;
  if(!created?.id||r.userErrors?.length||!sameCode(discount,p)||discount.status!=='SCHEDULED'||Date.parse(discount.startsAt)!==Date.parse(p.input.startsAt)||!matches(discount,p)||!all&&!await sameScopedItems(created.id,items,query))throw conflict();
  return created;
 };
 if(!valid(before)||!all&&!await sameScopedItems(before.id,items,query))throw conflict();
 if(matches(before.codeDiscount,p))return null;
 if(!allowUpdate||!all)throw conflict();
 return async()=>{
  const fresh=await read();if(!valid(fresh)||!sameJson(fresh,before))throw conflict();
  const {discountCodeBasicUpdate:r}=await query('mutation UpdateMappedCoupon($id:ID!,$input:DiscountCodeBasicInput!){discountCodeBasicUpdate(id:$id,basicCodeDiscount:$input){codeDiscountNode{id} userErrors{field}}}',{id:before.id,input:{customerGets:{value:p.input.customerGets.value},appliesOncePerCustomer:p.input.appliesOncePerCustomer,usageLimit:p.input.usageLimit??null}});
  const after=await read();if(r?.userErrors?.length||r?.codeDiscountNode?.id!==before.id||!valid(after)||!matches(after.codeDiscount,p))throw conflict();return after;
 };
}
