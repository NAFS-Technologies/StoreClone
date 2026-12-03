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
 if(after>=before||(path==='orders'&&before>Date.now()))throw changed();
 const rows=[];
 let total,pages=1,last=0;
 const checkStop=()=>{if(stop())throw Error(translate('y1t'))};
 // Filter the complete GMT census locally so adjacent windows share no gaps.
 // The first page sets the range. Drain each batch before consuming it in order.
 for(let page=1;page<=pages;){
  const pending=Array.from({length:Math.min(4,pages-page+1)},async(_,offset)=>{
   checkStop();
   return read(path,{page:page+offset,per_page:PAGE,orderby:'id',order:'asc',_fields:'id,date_modified_gmt'});
  });
  for(const result of await Promise.allSettled(pending)){
   checkStop();
   if(result.status==='rejected')throw result.reason;
   const response=result.value,counts=pageCheck(response,page++,PAGE);
   if(total!==undefined&&total!==counts.total)throw changed();
   ({total,pages}=counts);
   for(const {id,date_modified_gmt} of response.body){
    if(id<=last)throw changed();
    last=id;
    const time=utcTime(date_modified_gmt);
    if(time>=after&&time<before)rows.push([id,time]);
   }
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
