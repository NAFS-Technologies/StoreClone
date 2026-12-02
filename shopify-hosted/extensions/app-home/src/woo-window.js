import {translate} from './i18n.js';
import {fingerprint,positiveId} from './values.js';

const PAGE=100;
export const WOO_WINDOW_VERSION='3';
const changed=()=>Error(translate('z4k'));

function utcTime(value){
 if(typeof value!=='string')throw changed();
 const time=Date.parse(value.endsWith('Z')?value:value+'Z');
 if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,19)!==value.slice(0,19))throw changed();
 return time;
}

export async function readWooWindow(read,path,bounds,pageCheck,stop=()=>false){
 const after=utcTime(bounds.modified_after),before=utcTime(bounds.modified_before);
 if(after>=before)throw changed();
 const rows=[];
 let total,pages=1,last=0;
 // Filter the complete GMT census locally so adjacent windows share no gaps.
 for(let page=1;page<=pages;page++){
  if(stop())throw Error(translate('y1t'));
  const response=await read(path,{page,per_page:PAGE,orderby:'id',order:'asc',_fields:'id,date_modified_gmt'});
  const counts=pageCheck(response,page,PAGE);
  if(total!==undefined&&total!==counts.total)throw changed();
  ({total,pages}=counts);
  for(const {id,date_modified_gmt} of response.body){
   if(id<=last)throw changed();
   last=id;
   const time=utcTime(date_modified_gmt);
   if(time>=after&&time<before)rows.push([id,time]);
  }
 }
 return {rows,fingerprint:await fingerprint([WOO_WINDOW_VERSION,rows])};
}

export async function readWooWindowPage(read,path,proof,page,pageCheck){
 const total=proof.rows.length,pages=Math.ceil(total/PAGE);
 if(!positiveId(page)||page>Math.max(1,pages))throw changed();
 const rows=proof.rows.slice((page-1)*PAGE,page*PAGE);
 if(!rows.length)return {body:[],total,pages};
 const response=await read(path,{page:1,per_page:rows.length,orderby:'id',order:'asc',include:rows.map(([id])=>id).join(',')});
 if(pageCheck(response,1,rows.length).total!==rows.length||
    response.body.some((row,i)=>row.id!==rows[i][0]||utcTime(row.date_modified_gmt)!==rows[i][1]))throw changed();
 return {body:response.body,total,pages};
}
