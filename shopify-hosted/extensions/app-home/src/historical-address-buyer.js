import {addressKey} from './customer-districts.js';
import {customerSourceTags,normalizedPhone} from './history-normalize.js';
import {sha256,utf8} from './values.js';

const CONTACTS=`query ExactHistoricalRegisteredContacts($sourceId:String!,$tag:String!,$email:String!,$billing:String!,$shipping:String!,$hasShipping:Boolean!){
 sourceOwner:customerByIdentifier(identifier:{customId:{namespace:"woocommerce",key:"source_customer_id",value:$sourceId}}){
  id tags firstName lastName defaultAddress{id} defaultEmailAddress{emailAddress marketingState} defaultPhoneNumber{phoneNumber}
  sourceId:metafield(namespace:"woocommerce",key:"source_customer_id"){type value}
  savedPhoneRoles:metafield(namespace:"$app",key:"woo_address_only_phone"){type jsonValue}
  addressesV2(first:100){nodes{id firstName lastName company address1 address2 city provinceCode province countryCodeV2 zip phone} pageInfo{hasNextPage}}
 }
 tagOwners:customers(first:2,query:$tag){nodes{id} pageInfo{hasNextPage}}
 emailOwner:customerByIdentifier(identifier:{emailAddress:$email}){id}
 billingOwner:customerByIdentifier(identifier:{phoneNumber:$billing}){id}
 shippingOwner:customerByIdentifier(identifier:{phoneNumber:$shipping}) @include(if:$hasShipping){id}
}`;

export async function verifiedHistoricalAddressBuyer(order,tag,query){
 const billing=order.input.billingAddress?.phone;
 const shipping=order.input.shippingAddress?.phone||'';
 const email=order.mail,sourceId=String(order.sourceCustomerId);
 if(!email||!billing||billing!==order.input.phone)return null;
 const {sourceOwner:profile,tagOwners,emailOwner,billingOwner,shippingOwner}=await query(CONTACTS,{
  sourceId,tag:'tag:'+tag,email,billing,shipping,hasShipping:!!shipping
 });
 const id=profile?.id,source=profile?.sourceId;
 if(!/^gid:\/\/shopify\/Customer\/[1-9]\d*$/.test(id??'')||source?.type!=='id'||source.value!==sourceId||
    tagOwners?.pageInfo?.hasNextPage!==false||tagOwners.nodes?.length!==1||tagOwners.nodes[0]?.id!==id||
    emailOwner?.id!==id||profile.defaultEmailAddress?.emailAddress?.trim().toLowerCase()!==email||
    profile.defaultPhoneNumber!==null||billingOwner!==null||shipping&&shippingOwner!==null||
    !Array.isArray(profile.tags)||customerSourceTags(profile.tags).join()!==tag)return null;

 const addressBook=profile.addressesV2,metadata=profile.savedPhoneRoles;
 const roles=metadata?.jsonValue?.addresses,addresses=addressBook?.nodes;
 if(addressBook?.pageInfo?.hasNextPage!==false||!Array.isArray(addresses)||metadata?.type!=='json'||
    metadata.jsonValue.version!==1||!Array.isArray(roles)||!roles.length)return null;
 const ids=addresses.map(address=>/^gid:\/\/shopify\/MailingAddress\/([1-9]\d*)(?:\?model_name=CustomerAddress)?$/.exec(address?.id??'')?.[1]);
 if(ids.includes(undefined)||new Set(ids).size!==addresses.length)return null;
 const saved=new Map(await Promise.all(addresses.map(async address=>[
  // Legacy phone witnesses hash the exact stored province code, without the display-name fallback.
  await sha256(utf8(addressKey({...address,province:undefined}))),address
 ])));
 if(saved.size!==addresses.length)return null;
 const byRole=new Map();
 for(const binding of roles){
  if(!Array.isArray(binding)||binding.length!==2)return null;
  const [role,digest]=binding;
  if(!['billing','shipping','default'].includes(role)||!saved.has(digest)||byRole.has(role))return null;
  byRole.set(role,saved.get(digest));
 }
 const rolePhone=role=>normalizedPhone(byRole.get(role)?.phone);
 if(rolePhone('billing')!==billing||shipping&&rolePhone('shipping')!==shipping||
    addresses.filter(address=>normalizedPhone(address.phone)===billing).length!==1)return null;
 return {profile,roles};
}
