// App-installation-owned data. Never persist REST credentials, customer records,
// source bodies, descriptions, price payloads or authorization/consent flags.
const NS='storeclone',KEY='workspace_v1',MAX_BYTES=110000;
export const MAX_BATCH=500;
const states=new Set(['pending','started','created','verified','skipped','review','retryable','archived','archive_started']);
const keyOf=(kind,handle)=>kind+':'+handle;
const fieldsList=['images','description','vendor','tags','collections','metadata'];
const clip=(v,n=120)=>String(v??'').trim().slice(0,n);
const gid=(v,kind)=>typeof v==='string'&&new RegExp('^gid://shopify/'+kind+'/\\d+$').test(v);
const size=v=>new TextEncoder().encode(JSON.stringify(v)).byteLength;
const secretPattern=/(?:ck_|cs_)[a-f0-9]{40}/i;
export function safeSettings(value={}){
 const url=new URL(value.source);
 if(url.protocol!=='https:'||url.username||url.password||url.port||url.search||url.hash||secretPattern.test(url.href)||url.href.length>1000)throw Error('Use a canonical HTTPS source URL without credentials, query or fragment.');
 const platform=value.platform==='woocommerce'?'woocommerce':'shopify';
 const pct=Number(value.percentage),fx=Number(value.fx??1),markup=Number(value.markup??0);
 if(!Number.isInteger(pct)||pct<1||pct>100||!Number.isFinite(fx)||fx<=0||fx>1e6||!Number.isFinite(markup)||markup< -99||markup>1000)throw Error('Invalid percentage, currency multiplier or price adjustment.');
 const settings={platform,source:url.href,percentage:pct,fx,markup,demo:value.demo===true,stock:gid(value.stock,'Location')?value.stock:'',fields:Object.fromEntries(fieldsList.map(k=>[k,value.fields?.[k]!==false])),vendor:clip(value.vendor),type:clip(value.type),suggestions:value.suggestions===true,collectionOnly:value.collectionOnly===true};
 if(secretPattern.test(JSON.stringify(settings)))throw Error('Do not include API credentials in migration settings.');
 return settings;
}
const empty=()=>({version:1,presets:[],history:[],blocked:[],active:null});
function checkedState(value){
 if(!value||value.version!==1||!Array.isArray(value.presets)||!Array.isArray(value.history)||!Array.isArray(value.blocked??[])||(value.blocked?.length??0)>500||value.presets.length>12||value.history.length>20||size(value)>MAX_BYTES)throw Error('Stored migration state is invalid or exceeds its limit. Do not overwrite it automatically.');
 if(value.active&&(!Array.isArray(value.active.rows)||value.active.rows.length>MAX_BATCH||value.active.rows.some(r=>!states.has(r.state)||!['product','collection'].includes(r.kind)||typeof r.handle!=='string')))throw Error('Stored migration journal is invalid.');
 return value;
}
export async function readState(query){
 const {currentAppInstallation:app}=await query('query StoreCloneState{currentAppInstallation{id metafield(namespace:"storeclone",key:"workspace_v1"){value compareDigest}}}');
 if(!gid(app?.id,'AppInstallation'))throw Error('Shopify installation identity is unavailable.');
 const meta=app.metafield;
 if(meta&&typeof meta.compareDigest!=='string')throw Error('Shopify compare-and-set is unavailable; migration writes are disabled.');
 let value=empty();if(meta){try{value=JSON.parse(meta.value)}catch{throw Error('Saved migration state could not be decoded. Do not overwrite it.')}}
 return {ownerId:app.id,digest:meta?.compareDigest??null,value:checkedState(value)};
}
export async function writeState(query,snapshot,value){
 checkedState(value);
 const encoded=JSON.stringify(value);
 if(secretPattern.test(encoded))throw Error('Migration state may contain credentials; persistence refused.');
 const {metafieldsSet:result}=await query('mutation StoreCloneSave($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code field message}}}',{fields:[{ownerId:snapshot.ownerId,namespace:NS,key:KEY,type:'json',value:encoded,compareDigest:snapshot.digest}]});
 if(result?.userErrors?.length||typeof result?.metafields?.[0]?.compareDigest!=='string')throw Error('Shopify could not checkpoint the migration. Another session may have changed it. Reopen StoreClone before continuing.');
 return {ownerId:snapshot.ownerId,digest:result.metafields[0].compareDigest,value};
}
export async function savePreset(query,name,settings){
 const label=clip(name,60);if(!label||secretPattern.test(label))throw Error('Enter a preset name without credentials.');
 const s=await readState(query),presets=[...s.value.presets.filter(p=>p.name!==label),{name:label,settings:safeSettings(settings)}];
 if(presets.length>12)throw Error('Remove a saved preset before creating another (limit 12).');
 return writeState(query,s,{...s.value,presets});
}
export async function removePreset(query,name){
 const s=await readState(query);return writeState(query,s,{...s.value,presets:s.value.presets.filter(p=>p.name!==name)});
}
async function memberFingerprint(row){
 if(row.kind!=='collection'||!row.input)return undefined;
 const ids=JSON.stringify([...new Set(row.handles||[])].sort());
 // Standard worker Web Crypto avoids persisting large membership payloads.
 if(!globalThis.crypto?.subtle){if(ids.length>16000)throw Error('This runtime cannot fingerprint large memberships. Use a smaller collection selection.');return 'exact:'+ids;}
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ids));return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function journalRows(plan){
 const rows=[...plan.products.map(r=>({...r,kind:'product'})),...plan.collections.map(r=>({...r,kind:'collection'}))];
 if(rows.length>MAX_BATCH)throw Error('Select at most '+MAX_BATCH+' records per checkpointed batch. Split larger catalogs into product-only batches, then migrate collections.');
 const keys=new Set();
 return Promise.all(rows.map(async r=>{
   const k=keyOf(r.kind,r.handle);
   if(keys.has(k)||typeof r.handle!=='string'||r.handle.length>255||secretPattern.test(k))throw Error('Ambiguous or unsafe record handle. Exclude it before importing.');
   keys.add(k);
   const members=await memberFingerprint(r);
   return {kind:r.kind,handle:r.handle,sourceId:clip(r.sourceId??r.handle,255),state:'pending',...(members?{members}:{})};
 }));
}
export const unfinished=a=>!!a&&a.rows.some(r=>['pending','started','retryable','archive_started'].includes(r.state));
export async function recoveryPlan(plan,journal){
 if(plan.target.domain!==journal.destination||plan.target.currency!==journal.currency||plan.origin!==journal.origin||(plan.platform||'shopify')!==journal.settings.platform)throw Error('Saved migration source, destination or currency differs. Reconnect to the original stores.');
 function select(kind,rows){
   const byHandle=new Map(rows.map(r=>[r.handle,r]));
   return journal.rows.filter(r=>r.kind===kind).map(r=>{
     const fresh=byHandle.get(r.handle);
     if(!fresh||clip(fresh.sourceId??fresh.handle,255)!==r.sourceId)return {handle:r.handle,title:r.handle,sourceId:r.sourceId,issue:'Source record is missing or changed identity; no write performed',needsReview:true};
     return fresh;
   });
 }
 const products=select('product',plan.products),included=new Set([...products.filter(r=>!r.issue).map(r=>r.handle),...(plan.dependencies||[]).map(r=>r.handle)]);
 const prior=new Map(journal.rows.filter(r=>r.kind==='collection').map(r=>[r.handle,r]));
 const collections=await Promise.all(select('collection',plan.collections).map(async c=>{
   if(!c.input)return c;const next={...c,handles:c.handles.filter(h=>included.has(h))};
   const expected=prior.get(c.handle)?.members;
   if(expected&&await memberFingerprint({...next,kind:'collection'})!==expected)return {...next,input:undefined,issue:'Collection membership changed since the saved preview; close this record and review a fresh migration.',needsReview:true};
   return next;
 }));
 return {...plan,products,collections};
}
function resultRow(r){
 const out={kind:r.kind,handle:r.handle,title:r.handle,status:r.state};
 if(gid(r.id,r.kind==='product'?'Product':'Collection'))out.id=r.id;
 if(r.updatedAt&&typeof r.updatedAt==='string')out.updatedAt=r.updatedAt;
 if(r.state==='review')out.detail='Prior outcome uncertain or destination changed; inspect Shopify before taking further action.';
 if(r.state==='archived')out.detail='Archived without deleting the product.';
 return out;
}
function report(a){
 const outcomes={created:0,verified:0,skipped:0,review:0,retryable:0,archived:0};
 for(const r of a.rows)if(Object.hasOwn(outcomes,r.state))outcomes[r.state]++;
 return {id:a.id,platform:a.settings.platform,source:a.origin,destination:a.destination,currency:a.currency,counts:{products:a.rows.filter(r=>r.kind==='product').length,collections:a.rows.filter(r=>r.kind==='collection').length},outcomes,processed:Object.values(outcomes).reduce((a,b)=>a+b,0),total:a.rows.length,completed:!unfinished(a),updated:a.updated,demo:a.settings.demo};
}
function changed(s,active){
 const blocked=new Map((s.blocked||[]).map(r=>[JSON.stringify(r),r]));
 for(const r of active.rows)if(r.state==='review'){const item=[active.origin,r.kind,r.sourceId];blocked.set(JSON.stringify(item),item)}
 if(blocked.size>500)throw Error('Unresolved migration records reached the safety limit. Resolve them before further writes.');
 return {...s,active,blocked:[...blocked.values()],history:[report(active),...s.history.filter(h=>h.id!==active.id)].slice(0,20)};
}
export async function beginSession(query,plan,settings,{resume=false,now=Date.now(),id}={}){
 let snapshot=await readState(query);
 let active=snapshot.value.active;
 if(resume){
   if(!active)throw Error('Saved migration no longer exists.');
   await recoveryPlan(plan,active);
   const fresh=await journalRows(plan);
   if(fresh.length!==active.rows.length||fresh.some((r,i)=>keyOf(r.kind,r.handle)!==keyOf(active.rows[i].kind,active.rows[i].handle)||r.sourceId!==active.rows[i].sourceId||r.members&&r.members!==active.rows[i].members))throw Error('Resume requires the exact saved selection.');
   // A recently claimed batch may still be executing in another Admin tab.
   if(active.rows.some(r=>r.state==='started'||r.state==='archive_started')){
     if(now-active.updated<15*60*1000)throw Error('Another session may still be processing a batch. Reopen later; do not replay uncertain writes.');
     active={...active,rows:active.rows.map(r=>r.state==='started'||r.state==='archive_started'?{...r,state:'review'}:r)};
   }
   active={...active,updated:now};
 }else{
   if(unfinished(active))throw Error('An unfinished migration already exists. Resume or resolve it before starting a new one.');
   const rows=await journalRows(plan),blocked=new Set((snapshot.value.blocked||[]).map(r=>JSON.stringify(r))),inputs=new Set([...plan.products.map(x=>['product',x]),...plan.collections.map(x=>['collection',x])].filter(([,x])=>x.input).map(([k,x])=>keyOf(k,x.handle)));
   if(rows.some(r=>blocked.has(JSON.stringify([plan.origin,r.kind,r.sourceId]))&&inputs.has(keyOf(r.kind,r.handle))))throw Error('Selection contains a previous uncertain write. Exclude that record and inspect it in Shopify Admin; it will not be replayed.');
   active={id:typeof id==='string'&&/^[a-z0-9-]{1,80}$/.test(id)?id:String(now)+'-'+Math.random().toString(36).slice(2),origin:plan.origin,destination:plan.target.domain,currency:plan.target.currency,settings:safeSettings(settings),rows,updated:now};
 }
 // Reserve capacity before writes, including worst-case result IDs, timestamps and new blocked identities.
 const projected={...active,rows:active.rows.map(r=>({...r,state:'review',id:'gid://shopify/'+(r.kind==='product'?'Product':'Collection')+'/99999999999999999999',updatedAt:'9999-12-31T23:59:59.999Z'}))};
 if(size(changed(snapshot.value,projected))>MAX_BYTES)throw Error('The journal is too large to checkpoint safely. Select a smaller batch or clear reviewed records.');
 snapshot=await writeState(query,snapshot,changed(snapshot.value,active));
 // No automatic compare-and-set retry. A losing session stops before any further mutation.
 const save=async rows=>{
   const a={...snapshot.value.active,rows,updated:Date.now()};
   snapshot=await writeState(query,snapshot,changed(snapshot.value,a));
 };
 return {
   get state(){return snapshot.value},
   prior:active.rows.filter(r=>!['pending','retryable'].includes(r.state)).map(resultRow),
   async claim(batch){
     const wanted=new Set(batch.map(r=>keyOf(r.kind,r.handle)));
     const rows=snapshot.value.active.rows;
     if([...wanted].some(k=>!rows.some(r=>keyOf(r.kind,r.handle)===k&&['pending','retryable'].includes(r.state))))throw Error('Checkpoint already claimed; refresh before continuing.');
     await save(rows.map(r=>wanted.has(keyOf(r.kind,r.handle))?{...r,state:'started'}:r));
   },
   async finish(results){
     const m=new Map(results.map(r=>[keyOf(r.kind,r.handle),r]));
     await save(snapshot.value.active.rows.map(row=>{
       const r=m.get(keyOf(row.kind,row.handle));if(row.state!=='started'||!r)return row;
       const state=states.has(r.status)&&!['started','pending','archive_started'].includes(r.status)?r.status:'review';
       return {...row,state,...(gid(r.id,row.kind==='product'?'Product':'Collection')?{id:r.id}:{}),...(r.updatedAt&&typeof r.updatedAt==='string'?{updatedAt:r.updatedAt}:{} )};
     }));
   }
 };
}
export async function abandonPending(query,now=Date.now()){
 const s=await readState(query),a=s.value.active;if(!a)throw Error('No saved migration.');
 if(a.rows.some(r=>['started','archive_started'].includes(r.state))&&now-a.updated<15*60*1000)throw Error('A batch may still be active; wait until its outcome can be reviewed.');
 const rows=a.rows.map(r=>['started','archive_started'].includes(r.state)?{...r,state:'review'}:['pending','retryable'].includes(r.state)?{...r,state:'skipped'}:r);
 return writeState(query,s,changed(s.value,{...a,rows,updated:now}));
}
export function journalResults(active){return active?.rows.filter(r=>!['pending','started','archive_started'].includes(r.state)).map(resultRow)||[]}
export async function archiveDraft(query,handle){
 let s=await readState(query),a=s.value.active;
 if(unfinished(a))throw Error('Finish or close the migration before archiving drafts.');
 const row=a?.rows.find(r=>r.kind==='product'&&r.handle===handle);
 if(!row||row.state!=='created'||!gid(row.id,'Product')||!row.updatedAt)throw Error('Only an unchanged draft created by this migration can be archived.');
 const {product}=await query('query StoreCloneArchiveCheck($id:ID!){product(id:$id){id handle status updatedAt metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}',{id:row.id});
 const owner=JSON.stringify([a.origin,row.sourceId]);
 const matchesOwner=p=>{try{return JSON.stringify(JSON.parse(p.metafield.value))===owner}catch{return false}};
 if(product?.id!==row.id||product.handle!==row.handle||product.status!=='DRAFT'||product.updatedAt!==row.updatedAt||!matchesOwner(product))throw Error('The draft changed or is unavailable. Review it in Shopify; no rollback applied.');
 const update=async state=>{
   a={...a,updated:Date.now(),rows:a.rows.map(r=>r===row||r.kind==='product'&&r.handle===handle?{...r,state}:r)};
   s=await writeState(query,s,changed(s.value,a));
 };
 await update('archive_started');
 try{
   // Recheck immediately before writing; Shopify productUpdate has no atomic timestamp guard.
   const {product:p}=await query('query StoreCloneArchiveCheck($id:ID!){product(id:$id){id handle status updatedAt metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}',{id:row.id});
   if(p?.id!==row.id||p.handle!==row.handle||p.status!=='DRAFT'||p.updatedAt!==row.updatedAt||!matchesOwner(p))throw Error('The draft changed before archive.');
   const {productUpdate:r}=await query('mutation StoreCloneArchive($product:ProductUpdateInput!){productUpdate(product:$product){product{id status} userErrors{field message}}}',{product:{id:row.id,status:'ARCHIVED'}});
   if(r?.userErrors?.length||r?.product?.id!==row.id||r.product.status!=='ARCHIVED')throw Error('Archive not verified.');
 }catch{await update('review');throw Error('Archive not confirmed; inspect the product in Shopify Admin. No automatic retry.')}
 await update('archived');return s;
}

export async function resolveBlocked(query,origin,kind,sourceId){const s=await readState(query);if(unfinished(s.value.active))throw Error('Close the active batch before resolving previous uncertain records.');return writeState(query,s,{...s.value,blocked:(s.value.blocked||[]).filter(r=>JSON.stringify(r)!==JSON.stringify([origin,kind,sourceId]))});}
