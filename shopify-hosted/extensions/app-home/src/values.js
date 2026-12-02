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
export async function sha256(bytes){
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export const fingerprint=async value=>sha256(utf8(JSON.stringify(value)));

export function countOutcomes(rows,key){
 const outcomes={created:0,verified:0,skipped:0,review:0,retryable:0,archived:0};
 for(const row of rows)if(Object.hasOwn(outcomes,row[key]))outcomes[row[key]]++;
 return outcomes;
}
export function prependRecord(rows,record,limit){return [record,...rows.filter(row=>row.id!==record.id)].slice(0,limit)}

export function* batches(rows,size){for(let index=0;index<rows.length;index+=size)yield rows.slice(index,index+size)}
