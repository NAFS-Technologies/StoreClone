import {translate} from './i18n.js';
import {cents} from './history-normalize.js';
const conflict=()=>Object.assign(Error(translate('y3a')),{reviewReason:translate('y3a')});
const valueEqual=(v,w,c)=>w.percentage!==undefined?v?.__typename==='DiscountPercentage'&&v.percentage===w.percentage:v?.__typename==='DiscountAmount'&&v.amount.currencyCode===c&&cents(v.amount.amount)===cents(w.discountAmount.amount)&&v.appliesOnEachItem===w.discountAmount.appliesOnEachItem;
const matches=(v,p)=>valueEqual(v.customerGets.value,p.input.customerGets.value,p.currency)&&v.appliesOncePerCustomer===p.input.appliesOncePerCustomer&&v.usageLimit===(p.input.usageLimit??null);
export async function couponAction(p,query,allowUpdate=false){
 const read=async()=>{
  const {codeDiscountNodeByCode:code}=await query('query HistoryCoupon($code:String!){codeDiscountNodeByCode(code:$code){id}}',{code:p.input.code});
  const {codeDiscountNodes:found}=await query('query MappedCoupon($q:String!){codeDiscountNodes(first:3,query:$q){nodes{id codeDiscount{__typename ... on DiscountCodeBasic{tags status startsAt endsAt updatedAt asyncUsageCount usageLimit appliesOncePerCustomer codes(first:2){nodes{code} pageInfo{hasNextPage}} minimumRequirement{__typename} context{__typename} combinesWith{orderDiscounts productDiscounts shippingDiscounts} customerGets{items{__typename} value{__typename ... on DiscountPercentage{percentage} ... on DiscountAmount{amount{amount currencyCode} appliesOnEachItem}}}}}} pageInfo{hasNextPage}}}',{q:'tag:'+p.sourceTag});
  if(found.pageInfo.hasNextPage||found.nodes.length>1)throw conflict();
  const mapped=found.nodes[0];
  if(mapped&&(!mapped.codeDiscount?.tags?.includes(p.sourceTag)||code?.id!==mapped.id)||code&&!mapped)throw conflict();
  return mapped;
 };
 if(!/^scwoo-[a-f0-9]{48}$/.test(p.sourceTag||''))throw conflict();
 const before=await read(),valid=n=>{
  const v=n?.codeDiscount;return v?.__typename==='DiscountCodeBasic'&&v.status==='SCHEDULED'&&Date.parse(v.startsAt)===Date.parse(p.input.startsAt)&&v.asyncUsageCount===0&&v.endsAt==null&&!v.minimumRequirement&&!p.input.minimumRequirement&&v.context.__typename==='DiscountBuyerSelectionAll'&&Object.values(v.combinesWith).every(x=>x===false)&&v.codes.nodes.length===1&&!v.codes.pageInfo.hasNextPage&&v.codes.nodes[0].code.toLowerCase()===p.input.code.toLowerCase()&&v.customerGets.items.__typename==='AllDiscountItems'&&p.input.customerGets.items.all===true&&JSON.stringify(v.tags.filter(t=>t.startsWith('storeclone-original-expiry-')).sort())===JSON.stringify(p.input.tags.filter(t=>t.startsWith('storeclone-original-expiry-')).sort());
 };
 if(!before)return async()=>{
  if(await read())throw conflict();
  const {discountCodeBasicCreate:r}=await query('mutation HistoryCouponCreate($input:DiscountCodeBasicInput!){discountCodeBasicCreate(basicCodeDiscount:$input){codeDiscountNode{id} userErrors{field}}}',{input:p.input});
  if(!r?.codeDiscountNode?.id||r.userErrors?.length)throw conflict();
  const after=await read();if(after?.id!==r.codeDiscountNode.id)throw conflict();return after;
 };
 if(!valid(before))throw conflict();
 if(matches(before.codeDiscount,p))return null;
 if(!allowUpdate)throw conflict();
 return async()=>{
  const fresh=await read();if(!valid(fresh)||JSON.stringify(fresh)!==JSON.stringify(before))throw conflict();
  const {discountCodeBasicUpdate:r}=await query('mutation UpdateMappedCoupon($id:ID!,$input:DiscountCodeBasicInput!){discountCodeBasicUpdate(id:$id,basicCodeDiscount:$input){codeDiscountNode{id} userErrors{field}}}',{id:before.id,input:{customerGets:{value:p.input.customerGets.value},appliesOncePerCustomer:p.input.appliesOncePerCustomer,usageLimit:p.input.usageLimit??null}});
  const after=await read();if(r?.userErrors?.length||r?.codeDiscountNode?.id!==before.id||!valid(after)||!matches(after.codeDiscount,p))throw conflict();return after;
 };
}
