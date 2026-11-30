import {translate} from './i18n.js';
import {fingerprint} from './run-ledger.js';
const HEADER='source_review_id,source_review_revision,source_review_target',hash=/^[a-f0-9]{64}$/;
export const reviewRevision=(payload,target)=>fingerprint([target,payload]);
export function reviewManifest(records){
 const rows=records.filter(r=>r.payload&&!r.issue&&!r.skip).map(({payload:p})=>[p.source_review_id,p.source_review_revision,p.source_review_target].join(','));
 return rows.length?[HEADER,...rows].join('\r\n')+'\r\n':'';
}
export async function readReviewManifests(files,domain){
 const target=await fingerprint(domain),out=Object.create(null);let n=0,bytes=0;
 const bad=()=>Error(translate('y3b'));
 for(const file of files){
  if(!Number.isSafeInteger(file.size)||file.size>10*1024*1024||(bytes+=file.size)>32*1024*1024)throw bad();
  const [header,...rows]=(await file.text()).replace(/^\uFEFF/,'').split(/\r?\n/);
  if(header!==HEADER)throw bad();
  for(const row of rows){
   if(!row)continue;
   const [id,revision,scope,...rest]=row.split(',');
   if(rest.length||!hash.test(id)||!hash.test(revision)||scope!==target||out[id]&&out[id]!==revision||++n>100000)throw bad();
   out[id]=revision;
  }
 }
 return out;
}
