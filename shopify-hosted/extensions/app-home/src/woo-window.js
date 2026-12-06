import {translate} from './i18n.js';
import {fingerprint,positiveId,sameJson} from './values.js';

const PAGE=100;
export const WOO_WINDOW_VERSION='3';
export const sourceWindowChanged=()=>Error(translate('z4k'));

function utcTime(value){
 if(typeof value!=='string')throw sourceWindowChanged();
 const time=Date.parse(value.endsWith('Z')?value:value+'Z');
 if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,19)!==value.slice(0,19))throw sourceWindowChanged();
 return time;
}

export async function readWooWindow(read,path,bounds,pageCheck,stop=()=>false,onPage){
 const after=utcTime(bounds.modified_after),before=utcTime(bounds.modified_before);
 if(after>=before||(path==='orders'&&before>Date.now()))throw sourceWindowChanged();
 const checkStop=()=>{if(stop())throw Error(translate('y1t'))};
 const readPage=(page,per_page=PAGE,order='asc')=>{
  checkStop();
  return read(path,{page,per_page,orderby:'id',order,_fields:'id,date_modified_gmt'});
 };
 async function head(){
  const page=await readPage(1,1,'desc');
  checkStop();
  const total=pageCheck(page,1,1).total,row=page.body[0];
  return [total,row?.id??0,row?utcTime(row.date_modified_gmt):0];
 }
 const [start,upper,upperTime]=await head();
 const rows=[];
 let total=start,pages=1,seen=0,last=0,lastTime=0;
 // Filter the complete GMT census locally so adjacent windows share no gaps.
 // The starting ID and rank detect missing observations through concurrent appends.
 // Verify the appended tail instead of assuming that later IDs have later revisions.
 for(let page=1;page<=pages;){
  const observed=total;
  const pending=Array.from({length:Math.min(4,pages-page+1)},async(_,offset)=>readPage(page+offset));
  for(const result of await Promise.allSettled(pending)){
   checkStop();
   if(result.status==='rejected')throw result.reason;
   const response=result.value,counts=pageCheck(response,page++,PAGE);
   if(counts.total<observed)throw sourceWindowChanged();
   total=Math.max(total,counts.total);
   pages=Math.max(pages,counts.pages);
   for(const {id,date_modified_gmt} of response.body){
    const time=utcTime(date_modified_gmt);
    if(id<=last||++seen===start&&(id!==upper||time!==upperTime)||seen>start&&time<before)throw sourceWindowChanged();
    last=id;lastTime=time;
    if(time>=after&&time<before)rows.push([id,time]);
   }
   onPage?.(page-1,pages);
  }
 }
 if(seen!==total||!sameJson(await head(),[total,last,lastTime]))throw sourceWindowChanged();
 return {rows,fingerprint:await fingerprint([WOO_WINDOW_VERSION,rows])};
}

export async function readWooWindowPage(read,path,proof,page,pageCheck){
 const total=proof.rows.length,pages=Math.ceil(total/PAGE);
 if(!positiveId(page)||page>Math.max(1,pages))throw sourceWindowChanged();
 const rows=proof.rows.slice((page-1)*PAGE,page*PAGE);
 if(!rows.length)return {body:[],total,pages};
 const response=await read(path,{page:1,per_page:rows.length,orderby:'id',order:'asc',include:rows.map(([id])=>id).join(',')});
 if(pageCheck(response,1,rows.length).total!==rows.length||
    response.body.some((row,i)=>row.id!==rows[i][0]||utcTime(row.date_modified_gmt)!==rows[i][1]))throw sourceWindowChanged();
 return {body:response.body,total,pages};
}
