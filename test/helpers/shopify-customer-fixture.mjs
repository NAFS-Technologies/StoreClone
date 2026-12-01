export function shopifyCustomerFixture(id,input){
 return {
  id,firstName:input.firstName,lastName:input.lastName,tags:input.tags||[],
  defaultEmailAddress:{emailAddress:input.email},defaultPhoneNumber:{phoneNumber:input.phone},
  addressesV2:{nodes:(input.addresses||[]).map(({countryCode,...address})=>({...address,countryCodeV2:countryCode})),pageInfo:{hasNextPage:false}},
 };
}
