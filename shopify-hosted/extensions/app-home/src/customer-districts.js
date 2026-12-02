import {unsupportedCustomerAddress} from './history-normalize.js';
import {translate} from './i18n.js';
import {fingerprint,sameJson,text} from './values.js';

export const validBangladeshDistrict=code=>/^BD-(0[1-9]|[1-5]\d|6[0-4])$/.test(code);
export const addressKey=a=>JSON.stringify(['firstName','lastName','company','address1','address2','city','provinceCode','countryCode','zip','phone'].map(k=>text(k==='countryCode'?a.countryCode||a.countryCodeV2:k==='provinceCode'?a.provinceCode||a.province:a[k]).replace(/\s+/g,' ').toLowerCase()));
export function customerAddressIndex(profile){
 if(profile.addressesV2?.pageInfo?.hasNextPage!==false)return null;
 const addresses=new Map();
 for(const address of profile.addressesV2.nodes){
  const key=addressKey(address);
  addresses.set(key,addresses.has(key)?null:address.id);
 }
 return addresses;
}

export async function customerDistrictProjection(payload){
 if(!payload.addresses.some(unsupportedCustomerAddress))return payload;
 const [billing,shipping]=payload.roles;
 const addresses=[], bindings=[], keys=new Map();
 for(const [role,source] of [['billing',billing],['shipping',shipping]]){
  if(!source)continue;
  const native={...source};
  const code=unsupportedCustomerAddress(source)?source.provinceCode.toUpperCase():'';
  if(code){
   if(!validBangladeshDistrict(code))throw Error(translate('z73'));
   delete native.provinceCode;
  }
  const key=addressKey(native);
  const previous=keys.get(key);
  if(previous===undefined){
   addresses.push(native);
   keys.set(key,code);
  }else if(previous!==code)throw Error(translate('z73'));
  if(code)bindings.push([role,code,await fingerprint(key)]);
 }
 return {...payload,addresses,districts:{version:1,addresses:bindings}};
}

const districtField='woo_address_districts';
export const districtInput=value=>({namespace:'$app',key:districtField,type:'json',value:JSON.stringify(value)});

export function customerDistrictsMatch(expected,profile,known,created){
 const actual=profile.wooDistricts?.jsonValue;
 if(actual?.version!==1||!sameJson(expected.districts.addresses,actual.addresses)||!known)return false;
 return expected.addresses.every((address,index)=>{
  const id=known.get(addressKey(address));
  return id?.startsWith('gid://shopify/MailingAddress/')&&(!created||index!==0||id===profile.defaultAddress?.id);
 });
}

export const emptyDistrictChecks={billing_district_metadata_match:'',shipping_district_metadata_match:''};
export function reviewDistrictChecks(billing,shipping){
 return {
  billing_district_metadata_match:billing&&unsupportedCustomerAddress(billing)?'review':'',
  shipping_district_metadata_match:shipping&&unsupportedCustomerAddress(shipping)?'review':'',
 };
}

export async function customerDistrictAudit(payload,profile,native,sourceMatched,unmapped){
 const checks={...emptyDistrictChecks};
 const expected=await customerDistrictProjection(payload).catch(()=>null);
 const [billing,shipping]=payload.roles;
 const actual=profile.wooDistricts?.jsonValue;
 const known=customerAddressIndex(profile);
 for(const [role,source] of [['billing',billing],['shipping',shipping]]){
  if(!source||!unsupportedCustomerAddress(source)||native[`${role}_address_match`]==='matched')continue;
  const key=`${role}_district_metadata_match`;
  checks[key]='review';
  if(!expected||!sourceMatched||!known||unmapped?.[`${role}_address_match`])continue;
  if(actual==null){checks[key]='missing';continue}
  if(actual.version!==1||!Array.isArray(actual.addresses))continue;
  const saved=actual.addresses.filter(binding=>Array.isArray(binding)&&binding[0]===role);
  if(!saved.length){checks[key]='missing';continue}
  const {provinceCode,...address}=source;
  const id=known.get(addressKey(address));
  if(saved.length===1&&sameJson(saved[0],expected.districts.addresses.find(binding=>binding[0]===role))&&
   id?.startsWith('gid://shopify/MailingAddress/'))checks[key]='matched';
 }
 return checks;
}
