import {translate} from './i18n.js';

export async function readAppField(query,key,ownerIssue,digestIssue=ownerIssue){
 const {currentAppInstallation:app}=await query('query ReadAppField($key:String!){currentAppInstallation{id metafield(namespace:"storeclone",key:$key){value compareDigest}}}',{key});
 if(!/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(app?.id||''))throw Error(translate(ownerIssue));
 if(app.metafield&&typeof app.metafield.compareDigest!=='string')throw Error(translate(digestIssue));
 return app;
}

export async function writeAppField(query,key,ownerId,compareDigest,value,issue){
 const fields=[{ownerId,namespace:'storeclone',key,type:'json',value,compareDigest}];
 const {metafieldsSet:result}=await query('mutation WriteAppField($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code field message}}}',{fields});
 const digest=result?.metafields?.[0]?.compareDigest;
 if(result?.userErrors?.length||typeof digest!=='string')throw Error(translate(issue));
 return digest;
}

export const appSnapshot=(ownerId,digest,value)=>({ownerId,digest,value});
