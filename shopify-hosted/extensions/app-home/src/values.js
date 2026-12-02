export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const reviewError=reason=>Object.assign(Error(reason),{reviewReason:reason});
export const sourceIdentity=(origin,id)=>JSON.stringify([origin,id]);
export const sourceMetafield=value=>({namespace:'$app',key:'storeclone_source_identity',type:'json',value});
export const list=value=>Array.isArray(value)?value:[];
export const text=value=>typeof value==='string'?value.trim():'';
export const boundedText=(value,limit=255)=>text(value).slice(0,limit);
export const sameJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const positiveId=value=>Number.isSafeInteger(value)&&value>0;
const encoder=new TextEncoder();
export const utf8=value=>encoder.encode(value);
export async function fingerprint(value){
 const digest=await crypto.subtle.digest('SHA-256',utf8(JSON.stringify(value)));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
