// Same public URL AND alt text only. Never match by filename, replace merchant
// files, or claim byte-identical content when a browser cannot read the bytes.
export function sharedImages(plan,query){
 const key=f=>f?.originalSource?JSON.stringify([f.originalSource,f.alt||'']):null;
 const counts=new Map(),cache=new Map();
 for(const row of plan.products)for(const f of row.input?.files||[]){const k=key(f);if(k)counts.set(k,(counts.get(k)||0)+1)}
 async function file(f){
   const k=key(f);if(!k||counts.get(k)<2)return f;
   if(!cache.has(k))cache.set(k,(async()=>{
     const {fileCreate:r}=await query('mutation StoreCloneSharedImage($files:[FileCreateInput!]!){fileCreate(files:$files){files{... on MediaImage{id fileStatus}} userErrors{field message}}}',{files:[{originalSource:f.originalSource,alt:f.alt||'',contentType:'IMAGE'}]});
     if(r?.userErrors?.length||!r?.files?.[0]?.id)throw Error('Shared image submission not confirmed; check Shopify Files.');
     let image=r.files[0];
     for(let i=0;i<8&&['UPLOADED','PROCESSING'].includes(image.fileStatus);i++){
       await new Promise(r=>setTimeout(r,Math.min(500*2**i,4000)));
       const result=await query('query StoreCloneSharedImageStatus($id:ID!){node(id:$id){... on MediaImage{id fileStatus}}}',{id:image.id});image=result.node;
       if(!image?.id)throw Error('Shared image is unavailable.');
     }
     if(image.fileStatus!=='READY'||!/^gid:\/\/shopify\/MediaImage\/\d+$/.test(image.id))throw Error('Shared image not ready; inspect Shopify Files before retrying.');
     return {id:image.id};
   })());
   return cache.get(k);
 }
 return async input=>{
   const files=[];for(const f of input.files||[])files.push(await file(f));
   const variants=[];for(const v of input.variants||[])variants.push(v.file?{...v,file:await file(v.file)}:v);
   return {...input,...(input.files?{files}:{}),...(input.variants?{variants}:{})};
 };
}
