import {translate} from './i18n.js';
import {cents,normalizedPhone} from './history-normalize.js';
import {fingerprint,positiveId} from './values.js';

const EXACT = `query OrderDuplicateIdentity($q:String!){orders(first:2,query:$q){nodes{id tags sourceIdentifier} pageInfo{hasNextPage}}}`;
const LEGACY = `query OrderDuplicateLegacy($q:String!){orders(first:100,sortKey:PROCESSED_AT,query:$q){nodes{id name sourceIdentifier tags customAttributes{key value} processedAt totalPriceSet{shopMoney{amount currencyCode}} email phone customer{id}} pageInfo{hasNextPage}}}`;
const DAY=24*60*60*1000;
export const orderSourceTagPattern=/^scwoo-[a-f0-9]{48}$/;
const orderId=/^gid:\/\/shopify\/Order\/\d+$/;
const customerGid=/^gid:\/\/shopify\/Customer\/\d+$/;
const quote=value=>'"'+value.replace(/[\\":()]/g,'\\$&')+'"';
const emailKey=value=>typeof value==='string'?value.trim().toLowerCase():'';
export const orderNumberKey=value=>typeof value==='string'?value.trim().replace(/^#/,'').toLowerCase():'';
const review=()=>({status:'review'});

export function orderSourceMatch({tags,sourceIdentifier},tag){
  if(!Array.isArray(tags)||!tags.includes(tag)&&sourceIdentifier!==tag)return null;
  return ![...tags,sourceIdentifier].some(value=>typeof value==='string'&&orderSourceTagPattern.test(value)&&value!==tag);
}

async function orderSearch(query,document,q){
  const {orders}=await query(document,{q});
  if(!Array.isArray(orders?.nodes)||typeof orders.pageInfo?.hasNextPage!=='boolean')throw Error();
  if(orders.nodes.some(row=>typeof row?.id!=='string'||!orderId.test(row.id))||new Set(orders.nodes.map(row=>row.id)).size!==orders.nodes.length)throw Error();
  return orders;
}

async function distinctDisplayOwner(row,origin,sourceNumbers){
  if(!origin||!Array.isArray(row.customAttributes)||!orderSourceTagPattern.test(row.sourceIdentifier))return;
  const numbers=row.customAttributes.filter(attribute=>attribute?.key==='WooCommerce order number');
  const number=numbers[0]?.value,id=Number(number);
  if(numbers.length!==1||!positiveId(id)||String(id)!==number||sourceNumbers.includes(number))return;
  const tag='scwoo-'+(await fingerprint([origin,'orders',id])).slice(0,48);
  if(row.sourceIdentifier===tag&&orderSourceMatch(row,tag)&&row.tags.includes(tag))return {id:row.id,tag};
}

// Exact StoreClone provenance can be reconciled by ID. Legacy hints only hold a write.
export async function reconcileHistoricalOrder(query,{tag,origin,orderNumber,sourceId,processedAt,expectedTotal,currency,email,phone,customerId}={},lookupOrderMarker){
  try{
    if(typeof tag!=='string'||!orderSourceTagPattern.test(tag))throw Error();
    const exact=await orderSearch(query,EXACT,'tag:'+quote(tag)+' OR source_identifier:'+quote(tag));
    const proofs=exact.nodes.map(row=>orderSourceMatch(row,tag));
    if(proofs.includes(null))throw Error();
    if(exact.pageInfo.hasNextPage||exact.nodes.length>1)return review();
    const evidence=await lookupOrderMarker?.(tag,String(orderNumber??sourceId??''),sourceId);
    const owner=evidence?.owner;
    if(owner!==undefined&&(owner===null||exact.nodes[0]?.id!==owner))return review();
    if(exact.nodes.length){
      return proofs[0]?{status:'matched',id:exact.nodes[0].id}:review();
    }

    const timestamp=Date.parse(processedAt),start=Math.floor(timestamp/DAY)*DAY,end=start+DAY;
    if(!Number.isFinite(timestamp)||!Number.isSafeInteger(expectedTotal)||expectedTotal<0||!/^[A-Z]{3}$/.test(currency||''))throw Error();
    const number=String(orderNumber??sourceId??'').trim().replace(/^#/,'');
    if(!number||number.length>255||/[\p{Cc}\p{Cs}]/u.test(number))throw Error();
    const sourceNumbers=[...new Set([number,...(/^\d+$/.test(String(sourceId??''))?[String(sourceId)]:[])])];
    const byNumber=[...sourceNumbers.map(value=>'source_identifier:'+quote(value)),'name:'+quote(number),'name:'+quote('#'+number)];
    const window='(processed_at:>="'+new Date(start).toISOString()+'" AND processed_at:<"'+new Date(end).toISOString()+'")';
    const legacy=await orderSearch(query,LEGACY,byNumber.join(' OR ')+' OR '+window);
    if(legacy.pageInfo.hasNextPage)return review();
    const expectedEmail=emailKey(email),expectedPhone=normalizedPhone(phone),expectedCustomer=customerGid.test(customerId||'')?customerId:null;
    let possible=false;
    let numberCandidate=evidence?.numberCandidate;
    for(const row of legacy.nodes){
      if(sourceNumbers.some(value=>orderNumberKey(row.sourceIdentifier)===orderNumberKey(value))){possible=true;continue;}
      const nameMatches=orderNumberKey(row.name)===orderNumberKey(number);
      if(nameMatches){
        const distinct=lookupOrderMarker&&await distinctDisplayOwner(row,origin,sourceNumbers);
        if(!distinct||(await lookupOrderMarker(tag,number,sourceId,distinct)).numberCandidate!==false){possible=true;continue;}
        numberCandidate=false;
      }
      const actualTime=Date.parse(row.processedAt),money=row.totalPriceSet?.shopMoney;
      if(nameMatches&&Number.isFinite(actualTime)&&(actualTime<start||actualTime>=end))continue;
      if(!Number.isFinite(actualTime)||actualTime<start||actualTime>=end||!/^[A-Z]{3}$/.test(money?.currencyCode||''))throw Error();
      if(money.currencyCode!==currency||cents(money.amount)!==expectedTotal)continue;
      const actualEmail=emailKey(row.email),actualPhone=normalizedPhone(row.phone),actualCustomer=row.customer?.id;
      if(expectedEmail&&expectedEmail===actualEmail||expectedPhone&&expectedPhone===actualPhone||expectedCustomer&&expectedCustomer===actualCustomer||actualTime===timestamp||(!expectedEmail&&!expectedPhone&&!expectedCustomer)||(!actualEmail&&!actualPhone&&!actualCustomer))possible=true;
    }
    return possible||numberCandidate?review():{status:'new'};
  }catch{
    throw Error(translate('zx'));
  }
}
