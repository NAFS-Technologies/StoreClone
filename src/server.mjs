import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes,createHash,createHmac} from 'node:crypto';
import {openDb,jobs,purgeShop} from './db.mjs';
import {workerLease,ledger,createSchedule,scheduleNext,assertQuota,retention} from './jobs-durable.mjs';
import {incrementalPlan} from './sync.mjs';
import {automaticScheduleRules,autoSyncDecision,operationTotals} from './auto-sync.mjs';
import {pricingConfig,subscriptionStatus,accountUsage} from './account.mjs';
import {verifySession,shopDomain,equal,publicUrl,seal,unseal} from './security.mjs';
import {shopify} from './shopify.mjs';
import {discoverPublic,discoverAdmin} from './discovery.mjs';
import {createPlan,normalizeRules} from './planner.mjs';
import {csvCatalog,exportSnapshot,restoreSnapshot,snapshotDiff} from './catalog-io.mjs';
import {readiness,mappingSuggestions} from './health.mjs';
import {dashboard} from './dashboard.mjs';
import {assertScan,getDraft,saveDraft,listCatalogs,catalogGroups,groupMembers,catalogDetail,jobProgress} from './workspace.mjs';
import {wooConnection,discoverWoo,wooDemoRules} from './woocommerce.mjs';
import {historyOptions,scanWooHistory,importWooHistory,historySummary,historyRetention,purgeWooHistory,assertWooScopes} from './woo-history.mjs';
import {exportEntities,historyExport} from './woo-export.mjs';
import {stagedImage} from './media.mjs';
import {destinationCatalog,executePlan,executeRollback} from './execute.mjs';

const env=process.env,key=env.SHOPIFY_API_KEY,secret=env.SHOPIFY_API_SECRET;
const encryptionKey=Buffer.from(env.ENCRYPTION_KEY||'','hex');
if(!key||!secret||encryptionKey.length!==32||!env.APP_URL)throw Error('Set SHOPIFY_API_KEY, SHOPIFY_API_SECRET, ENCRYPTION_KEY and APP_URL');
const db=openDb(env.DATABASE_PATH||'./data/storeclone.sqlite'),store=jobs(db),api=shopify(db,{key,secret,encryptionKey});
const lease=workerLease(db),steps=ledger(db),billing=pricingConfig(env);
if(!lease.acquire())throw Error('Another StoreClone worker holds the database lease');
store.recover();
const heartbeat=setInterval(()=>{if(!lease.heartbeat()){console.error('Worker lease lost; stopping');process.exit(1)}},10000);heartbeat.unref();
let lastMaintenance=0;
const hash=s=>createHash('sha256').update(s).digest('hex');
const linked=(destination,source)=>!!db.prepare('SELECT 1 FROM links WHERE destination=? AND source=?').get(destination,source);
function authorize(job){
  if(!lease.valid())throw Error('Worker lease lost');
  const state=store.state(job.shop,job.id);
  if(!state)throw Error('Job authorization removed');
  if(state==='stopping')throw Error('Import stopped between records');
  if(state!=='running')throw Error('Job is not running');
  if(job.data.scheduleId&&!db.prepare('SELECT 1 FROM schedules WHERE id=? AND shop=? AND enabled=1').get(job.data.scheduleId,job.shop))throw Error('Schedule paused');
  if(job.data.automatic===true&&env.ENABLE_AUTOMATIC_SYNC!=='true')throw Error('Automatic synchronization is disabled');
  if(!db.prepare('SELECT 1 FROM shops WHERE shop=?').get(job.shop))throw Error('Destination authorization revoked');
  if(job.data.sourceShop&&!linked(job.shop,job.data.sourceShop))throw Error('Source authorization revoked');
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function worker(){
  while(true){
    if(Date.now()-lastMaintenance>30000){scheduleNext(db,store);retention(db);historyRetention(db);lastMaintenance=Date.now()}
    const job=store.next();
    if(!job||!store.claim(job)){await sleep(1000);continue}
    try{
      authorize(job);
      if(job.kind==='woo_history_preview'){
        if(job.data.entities.some(k=>['customers','orders','reviews','refund_archive'].includes(k))&&env.ENABLE_WOO_HISTORY!=='true')throw Error('Protected data migration is disabled');
        const saved=db.prepare('SELECT sealed,expires FROM woo_scan_credentials WHERE job_id=?').get(job.id);
        db.prepare('DELETE FROM woo_scan_credentials WHERE job_id=?').run(job.id);
        if(!saved||saved.expires<=Date.now())throw Error('WooCommerce credentials expired; reconnect');
        const result=await scanWooHistory({db,job,connection:unseal(saved.sealed,encryptionKey),key:encryptionKey,api,authorize:()=>authorize(job)});
        authorize(job);store.set(job,'complete',result);
      }else if(job.kind==='woo_history_import'){
        const preview=store.get(job.shop,job.data.previewId);
        if(preview?.kind!=='woo_history_preview'||preview.status!=='complete')throw Error('Additional data preview is unavailable');
        if(preview.data.entities.some(k=>['customers','orders','reviews','refund_archive'].includes(k))&&env.ENABLE_WOO_HISTORY!=='true')throw Error('Protected data migration is disabled');
        const result=await importWooHistory({db,job,preview,key:encryptionKey,api,authorize:()=>authorize(job)});
        authorize(job);store.set(job,Object.keys(result.counts).some(k=>k.endsWith(':review_required')||k.endsWith(':expired'))?'review_required':'complete',result);
      }else if(job.kind==='scan'){
        let scan;
        if(job.data.platform==='woocommerce'){
          const saved=db.prepare('SELECT sealed,expires FROM woo_scan_credentials WHERE job_id=?').get(job.id);
          db.prepare('DELETE FROM woo_scan_credentials WHERE job_id=?').run(job.id);
          if(!saved||saved.expires<=Date.now())throw Error('WooCommerce credentials expired; reconnect and scan again');
          const connection=unseal(saved.sealed,encryptionKey);
          scan=await discoverWoo(connection,{media:job.data.media,authorize:()=>authorize(job)});
        }else scan=job.data.sourceShop?await discoverAdmin(api,job.data.sourceShop,{metafields:job.data.metafields,media:job.data.media}):await discoverPublic(job.data.url,{media:job.data.media});
        authorize(job);store.set(job,'complete',scan);
      }else if(job.kind==='preview'||job.kind==='scheduled_preview'){
        const scheduled=job.kind==='scheduled_preview';
        const scan=scheduled?{result:await discoverAdmin(api,job.data.sourceShop,{metafields:job.data.rules?.fields?.includes('metafields'),media:false})}:store.get(job.shop,job.data.scanId);
        if(!scheduled&&(scan?.status!=='complete'||scan.kind!=='scan'))throw Error('Scan is not available');
        const dest=await destinationCatalog(api,job.shop,{metafields:job.data.rules?.fields?.includes('metafields'),menus:job.data.rules?.menus==='all'||!!job.data.rules?.menus?.length});
        const mappings=Object.fromEntries(db.prepare('SELECT source_id,dest_id FROM mappings WHERE shop=? AND source=?').all(job.shop,scan.result.source).map(x=>[x.source_id,x.dest_id]));
        const rules=normalizeRules(job.data.rules),health=readiness(scan.result,rules,dest),suggestions=mappingSuggestions(scan.result,dest,rules);
        const plan=health.blocking?{source:scan.result.source,rules,operations:[],conflicts:[],warnings:['Resolve blocking migration checks before creating an import.'],destinationCurrency:dest.currency}:incrementalPlan(createPlan(scan.result,rules,dest,mappings));
        plan.health=health;plan.suggestions=suggestions;
        if(scheduled&&job.data.rules?.automatic){
          const decision=env.ENABLE_AUTOMATIC_SYNC==='true'?autoSyncDecision(plan,job.data.rules):{state:'blocked',reason:'Automatic synchronization disabled by operator'};
          plan.automaticSync=decision;
          if(decision.state==='ready'){
            try{assertQuota(db,job.shop)}catch{plan.automaticSync={state:'blocked',reason:'Job allowance exhausted'}}
          }
          if(plan.automaticSync.state==='ready'){
            authorize(job);db.exec('BEGIN IMMEDIATE');
            try{
              const schedule=db.prepare('SELECT enabled FROM schedules WHERE id=? AND shop=?').get(job.data.scheduleId,job.shop);
              if(!schedule?.enabled)throw Error('Schedule paused');
              const id=store.create(job.shop,'import',{previewId:job.id,sourceShop:job.data.sourceShop,scheduleId:job.data.scheduleId,automatic:true,operationTotals:operationTotals(plan)});
              plan.automaticSync={state:'queued',importId:id};store.set(job,'complete',plan);db.prepare('UPDATE schedules SET last_job=? WHERE id=? AND shop=?').run(id,job.data.scheduleId,job.shop);db.exec('COMMIT');
            }catch(e){db.exec('ROLLBACK');throw e}
          }else{
            authorize(job);store.set(job,'complete',plan);
            if(plan.automaticSync.state==='blocked')db.prepare('UPDATE schedules SET enabled=0 WHERE id=? AND shop=?').run(job.data.scheduleId,job.shop);
          }
        }else{authorize(job);store.set(job,'complete',plan);}
      }else if(job.kind==='import'){
        const preview=store.get(job.shop,job.data.previewId);
        if(preview?.status!=='complete'||!['preview','scheduled_preview'].includes(preview.kind))throw Error('Preview is not available');
        if(job.data.automatic){
          if(Date.now()-preview.updated>3600000||preview.result.automaticSync?.importId!==job.id||autoSyncDecision(preview.result,preview.data.rules).state!=='ready')throw Error('Automatic preview expired or no longer meets its safety policy');
        }
        const results=await executePlan(api,job.shop,preview.result,{
          authorize:()=>authorize(job),
          checkpoint:()=>{},priorSteps:steps.load(job),beginStep:position=>steps.begin(job,position),saveStep:(position,record)=>steps.finish(job,position,record),reconcile:true,operationKey:job.id,
          stage:asset=>stagedImage(api,job.shop,asset,{cacheGet:hash=>db.prepare('SELECT dest_id FROM media_cache WHERE shop=? AND hash=?').get(job.shop,hash)?.dest_id,cacheSet:(hash,id)=>db.prepare('INSERT INTO media_cache VALUES(?,?,?) ON CONFLICT(shop,hash) DO UPDATE SET dest_id=excluded.dest_id').run(job.shop,hash,id)}),
          mapping:(source,id,dest)=>db.prepare('INSERT INTO mappings VALUES(?,?,?,?) ON CONFLICT(shop,source,source_id) DO UPDATE SET dest_id=excluded.dest_id').run(job.shop,source,id,dest)
        });
        const needsReview=results.some(r=>r.status==='review_required'||r.missingMembers);store.set(job,needsReview?'review_required':'complete',{records:results});
        if(needsReview&&job.data.automatic)db.prepare('UPDATE schedules SET enabled=0 WHERE id=? AND shop=?').run(job.data.scheduleId,job.shop);
      }else if(job.kind==='rollback'){
        const original=store.get(job.shop,job.data.importId);
        if(original?.kind!=='import'||!['complete','review_required'].includes(original.status))throw Error('Original import unavailable');
        const records=(original.result?.records||[]).filter(r=>r.rollback&&job.data.recordIds.includes(r.id));
        const results=await executeRollback(api,job.shop,records,{authorize:()=>authorize(job),checkpoint:r=>store.set(job,'running',{records:r}),operationKey:job.id});
        store.set(job,results.some(r=>r.status==='review_required')?'review_required':'complete',{records:results});
      }
    }catch(e){
      const previous=store.get(job.shop,job.id)?.result;
      const partial=job.kind==='import'?steps.load(job).filter(s=>s.record).map(s=>s.record):previous?.records;
      const stopped=store.state(job.shop,job.id)==='stopping';
      if(job.data.automatic||job.kind==='scheduled_preview'&&job.data.rules?.automatic)db.prepare('UPDATE schedules SET enabled=0 WHERE id=? AND shop=?').run(job.data.scheduleId,job.shop);
      if(job.kind==='woo_history_preview')db.prepare('DELETE FROM woo_history_rows WHERE job_id=?').run(job.id);
      store.set(job,stopped?'cancelled':'failed',{...previous,...(partial?{records:partial}:{}),error:job.kind.startsWith('woo_history_')?'Additional migration stopped or failed. Check permissions and source connectivity, then generate a new preview.':String(e.message).slice(0,500)});
    }
  }
}
worker().catch(()=>{console.error('Worker stopped');process.exit(1)});
const index=readFileSync(new URL('../public/index.html',import.meta.url),'utf8').replaceAll('__SHOPIFY_API_KEY__',key.replace(/[^a-zA-Z0-9_-]/g,''));
const staticFiles={'/app.js':['text/javascript; charset=utf-8',readFileSync(new URL('../public/app.js',import.meta.url))],'/style.css':['text/css; charset=utf-8',readFileSync(new URL('../public/style.css',import.meta.url))]};
function send(res,code,payload){
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(JSON.stringify(payload));
}
async function body(req,limit=2_000_000){
  const chunks=[];let count=0;
  for await(const chunk of req){count+=chunk.length;if(count>limit)throw Error('Request exceeds size limit');chunks.push(chunk)}
  return Buffer.concat(chunks);
}
function summarize(job,url){
  const common={id:job.id,kind:job.kind,status:job.status,updated:job.updated};
  if(job.kind==='scan'&&job.status==='complete'){
    const r=job.result,query=(url.searchParams.get('q')||'').toLowerCase(),page=Math.max(1,Number(url.searchParams.get('page'))||1);
    const vendor=url.searchParams.get('vendor')||'',productType=url.searchParams.get('type')||'';
    const products=r.products.filter(p=>(!vendor||p.vendor===vendor)&&(!productType||p.productType===productType)&&[p.title,p.handle,p.vendor,p.productType].some(v=>String(v||'').toLowerCase().includes(query)));
    
    // Expose only safe CDN thumbnails, not arbitrary third-party tracking URLs.
    const thumbnail=p=>{try{const u=new URL(p.images[0]?.url);return u.protocol==='https:'&&(u.hostname==='cdn.shopify.com'||u.hostname==='cdn.shopifycdn.net'||u.hostname.endsWith('.myshopify.com')&&u.pathname.startsWith('/cdn/shop/'))?u.href:null}catch{return null}};
    const pageProducts=products.slice((page-1)*50,page*50).map(p=>({id:p.id,title:p.title,handle:p.handle,vendor:p.vendor,productType:p.productType,variants:p.variants.length,images:p.images.length,thumbnail:thumbnail(p),incomplete:p.incomplete,incompleteReason:p.incompleteReason,inventoryUnsupported:p.inventoryUnsupported}));
    if(url.searchParams.get('compact')==='1')return {...common,products:pageProducts,totalFiltered:products.length,page};
    const unique=values=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b));
    const categories=[...new Map(r.products.map(p=>[p.category||p.productType,{id:p.category||p.productType,name:p.categoryName||p.productType}]).filter(([id])=>id)).values()].sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    return {...common,source:r.source,sourceLabel:r.sourceLabel||r.source,publicOrigin:r.publicOrigin||r.source,platform:r.platform||'shopify',currency:r.currency,groups:catalogGroups(r),sourceShop:job.data.sourceShop||null,metadataScanned:job.data.metafields===true||r.platform==='woocommerce',eligibleProducts:r.products.filter(p=>!p.incomplete).length,brands:unique(r.products.map(p=>p.vendor)),productTypes:unique(r.products.map(p=>p.productType)),categories,warnings:r.warnings,counts:{products:r.products.length,variants:r.products.reduce((a,p)=>a+p.variants.length,0),images:r.products.reduce((a,p)=>a+p.images.length,0),collections:r.collections.length,brands:new Set(r.products.map(p=>p.vendor).filter(Boolean)).size,types:new Set(r.products.map(p=>p.productType).filter(Boolean)).size,assets:r.assets.length,menus:(r.menus||[]).length},products:pageProducts,totalFiltered:products.length,page,collections:r.collections.map(c=>({id:c.id,title:c.title,handle:c.handle,members:c.members.length})),assets:r.assets,menus:(r.menus||[]).map(m=>({id:m.id,title:m.title,handle:m.handle,items:m.items})),locations:[...new Map(r.products.flatMap(p=>p.variants.flatMap(v=>(v.inventory||[]).map(l=>[l.location,{id:l.location,name:l.name}])))).values()]};
  }
  if(['preview','scheduled_preview'].includes(job.kind)&&job.status==='complete'){
    const r=job.result,page=Math.max(1,Number(url.searchParams.get('page'))||1);
    return {...common,source:r.source,demo:job.data.demo===true,destinationCurrency:r.destinationCurrency,sourceShop:job.data.sourceShop,scanId:job.data.scanId||null,rules:r.rules,health:r.health||null,suggestions:r.suggestions||[],automaticSync:r.automaticSync||null,page,totalOperations:r.operations.length,counts:r.operations.reduce((a,o)=>(a[o.kind+':'+o.action]=(a[o.kind+':'+o.action]||0)+1,a),{}),operations:r.operations.slice((page-1)*100,page*100).map(o=>({kind:o.kind,action:o.action,sourceId:o.sourceId,title:o.title,handle:o.handle,targetId:o.targetId,fields:Object.keys(o.input||{}),changes:o.before?{before:o.before.product,after:Object.fromEntries(Object.entries(o.input||{}).filter(([k])=>Object.hasOwn(o.before.product,k))),variants:o.variantUpdates,beforeVariants:o.before.variants,stock:o.quantityUpdates}:null,metafields:o.metafields?.length||0,variantUpdates:o.variantUpdates?.length||0,appendImages:o.appendImages?.length||0,members:o.memberIds?.length||0})),conflicts:r.conflicts,warnings:r.warnings};
  }
  if(job.kind==='import'&&['running','stopping','interrupted','cancelled'].includes(job.status)){const totals=job.data.operationTotals||operationTotals(store.get(job.shop,job.data.previewId)?.result||{}),progress=steps.summary(job,totals);return {...common,completed:progress.processed,progress,result:job.status==='running'||job.status==='stopping'?null:job.result,resumable:!job.data.automatic&&['interrupted','cancelled'].includes(job.status),automatic:job.data.automatic===true};}
  return {...common,result:job.result};
}
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const method=req.method;
  try{
    if(url.pathname==='/health'&&method==='GET')return send(res,200,{status:'ok'});
    if(url.pathname==='/webhooks'&&method==='POST'){
      const raw=await body(req),sig=String(req.headers['x-shopify-hmac-sha256']||'');
      if(!equal(createHmac('sha256',secret).update(raw).digest('base64'),sig))return send(res,401,{error:'Invalid signature'});
      const data=JSON.parse(raw.toString('utf8')),shop=shopDomain(String(req.headers['x-shopify-shop-domain']||''));
      if(data.shop_domain&&shopDomain(data.shop_domain)!==shop)return send(res,400,{error:'Shop mismatch'});
      const topic=req.headers['x-shopify-topic'];
      if(topic==='app/uninstalled'||topic==='shop/redact')purgeShop(db,shop);
      if(topic==='customers/redact')purgeWooHistory(db,shop);
      // Customer/order payloads are encrypted temporary snapshots, not exposed in job responses.
      // Data-request fulfillment requires a separate merchant privacy workflow before protected-data release.
      return send(res,200,{ok:true});
    }
    if(['/', '/imports', '/history', '/schedules', '/settings', '/catalogs', '/media', '/connections', '/operations'].includes(url.pathname)&&method==='GET'){
      let shop;try{shop=shopDomain(url.searchParams.get('shop')||'')}catch{return send(res,400,{error:'Open StoreClone from Shopify Admin'})}
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'self' https://cdn.shopify.com; style-src 'self' 'unsafe-inline' https://cdn.shopify.com; font-src 'self' https://cdn.shopify.com data:; img-src 'self' https://cdn.shopify.com https://cdn.shopifycdn.net https://*.myshopify.com data:; connect-src 'self' https://*.shopify.com; frame-ancestors https://"+shop+" https://admin.shopify.com; base-uri 'none'; object-src 'none'",'Cache-Control':'no-store','Link':'<https://cdn.shopify.com/shopifycloud/app-bridge.js>; rel="preload"; as="script", <https://cdn.shopify.com/shopifycloud/polaris-2.js>; rel="preload"; as="script"'});
      return res.end(index);
    }
    if(staticFiles[url.pathname]&&method==='GET'){const [type,data]=staticFiles[url.pathname];res.writeHead(200,{'Content-Type':type,'X-Content-Type-Options':'nosniff'});return res.end(data)}
    if(!url.pathname.startsWith('/api/'))return send(res,404,{error:'Not found'});
    const session=String(req.headers.authorization||'').replace(/^Bearer /,'');
    let shop;try{shop=verifySession(session,key,secret).shop}catch{return send(res,401,{error:'Open the app from Shopify Admin to authenticate'})}
    await api.token(shop,session);
    if(url.pathname==='/api/me'&&method==='GET'){
      const sources=db.prepare('SELECT source FROM links WHERE destination=? ORDER BY source').all(shop).map(r=>r.source);
      const locations=await api.gql(shop,'query Locations{locations(first:100){nodes{id name}} shop{currencyCode}}');
      const destinations=db.prepare('SELECT destination FROM links WHERE source=? ORDER BY destination').all(shop).map(r=>r.destination);
      return send(res,200,{shop,sources,destinations,appKey:key,currency:locations.shop.currencyCode,locations:locations.locations.nodes,wooHistoryEnabled:env.ENABLE_WOO_HISTORY==='true',autoSyncEnabled:env.ENABLE_AUTOMATIC_SYNC==='true'});
    }
    if(url.pathname==='/api/account'&&method==='GET'){
      let subscription={status:'not_configured'};
      if(billing){try{const {shop:identity}=await api.gql(shop,'query BillingIdentity{shop{id}}');subscription=await subscriptionStatus(billing,shop,identity.id)}catch{subscription={status:'unavailable'}}}
      return send(res,200,{usage:accountUsage(db,shop),subscription});
    }
    if(url.pathname==='/api/schedules'&&method==='GET')return send(res,200,{schedules:db.prepare("SELECT id,name,source,interval_minutes,enabled,next_at,last_job,COALESCE(json_extract(rules,'$.automatic'),0) AS automatic FROM schedules WHERE shop=? ORDER BY name").all(shop)});
    if(url.pathname==='/api/jobs'&&method==='GET')return send(res,200,{jobs:store.list(shop)});
    if(url.pathname==='/api/presets'&&method==='GET')return send(res,200,{presets:db.prepare('SELECT name,data FROM presets WHERE shop=? ORDER BY name').all(shop).map(r=>({name:r.name,rules:JSON.parse(r.data)}))});
    if(url.pathname==='/api/dashboard'&&method==='GET')return send(res,200,dashboard(db,shop));
    if(url.pathname==='/api/catalog/export'&&method==='GET'){const scan=assertScan(store,shop,url.searchParams.get('scanId'),linked);return send(res,200,exportSnapshot(scan,shop,encryptionKey))}
    if(url.pathname==='/api/catalog/compare'&&method==='GET'){const before=assertScan(store,shop,url.searchParams.get('before'),linked),after=assertScan(store,shop,url.searchParams.get('after'),linked);return send(res,200,snapshotDiff(before.result,after.result))}
    if(url.pathname==='/api/catalogs'&&method==='GET')return send(res,200,{catalogs:listCatalogs(db,shop,linked)});
    if(url.pathname==='/api/catalog/detail'&&method==='GET'){const scan=assertScan(store,shop,url.searchParams.get('scanId'),linked);return send(res,200,catalogDetail(scan.result,url.searchParams.get('kind'),url.searchParams.get('id'),url.searchParams.get('page')))}
    if(url.pathname==='/api/catalog/group'&&method==='GET'){const scan=assertScan(store,shop,url.searchParams.get('scanId'),linked);return send(res,200,{ids:groupMembers(scan.result,url.searchParams.get('kind'),url.searchParams.get('id'))})}
    if(url.pathname==='/api/drafts'&&method==='GET'){const scan=assertScan(store,shop,url.searchParams.get('scanId'),linked);return send(res,200,{draft:getDraft(db,shop,scan.id)})}
    const jobMatch=url.pathname.match(/^\/api\/jobs\/([a-f0-9-]{36})$/);
    if(jobMatch&&method==='GET'){
      const job=store.get(shop,jobMatch[1]);if(!job)return send(res,404,{error:'Job not found'});
      if(job.data.sourceShop&&!linked(shop,job.data.sourceShop))return send(res,403,{error:'Source authorization revoked'});
      if(job.kind.startsWith('woo_history_')){const id=job.kind==='woo_history_import'?job.data.previewId:job.id;return send(res,200,{id:job.id,kind:job.kind,status:job.status,updated:job.updated,entities:(job.kind==='woo_history_preview'?job:store.get(shop,id))?.data.entities||[],result:{...historySummary(db,id),...(job.result?.error?{error:job.result.error}:{})},resumable:job.kind==='woo_history_import'&&['cancelled','interrupted'].includes(job.status)})}
      return send(res,200,summarize(job,url));
    }
    if(method!=='POST')return send(res,404,{error:'Not found'});
    if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,{error:'JSON required'});
    const data=JSON.parse((await body(req)).toString('utf8')||'{}');
    if(url.pathname==='/api/link/create'){
      const destination=shopDomain(data.destination);
      if(destination===shop)throw Error('Source and destination must differ');
      const code=randomBytes(24).toString('base64url');
      db.prepare('DELETE FROM codes WHERE expires<? OR source=? AND destination=?').run(Date.now(),shop,destination);
      db.prepare('INSERT INTO codes VALUES(?,?,?,?)').run(hash(code),shop,destination,Date.now()+600000);
      return send(res,200,{code,expiresIn:600});
    }
    if(url.pathname==='/api/link/claim'){
      const id=hash(String(data.code||''));
      db.exec('BEGIN IMMEDIATE');
      try{
        const row=db.prepare('SELECT * FROM codes WHERE hash=? AND destination=? AND expires>?').get(id,shop,Date.now());
        if(!row)throw Error('Code expired, invalid or intended for another destination');
        if(!db.prepare('SELECT 1 FROM shops WHERE shop=?').get(row.source))throw Error('Source authorization expired');
        db.prepare('INSERT OR IGNORE INTO links VALUES(?,?)').run(shop,row.source);
        db.prepare('DELETE FROM codes WHERE hash=?').run(id);db.exec('COMMIT');
        return send(res,200,{source:row.source});
      }catch(e){db.exec('ROLLBACK');throw e}
    }
    if(url.pathname==='/api/link/revoke'){
      const other=shopDomain(data.shop);
      db.prepare('DELETE FROM links WHERE (destination=? AND source=?) OR (destination=? AND source=?)').run(shop,other,other,shop);
      db.prepare('UPDATE schedules SET enabled=0 WHERE (shop=? AND source=?) OR (shop=? AND source=?)').run(shop,other,other,shop);
      return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/drafts/save'){const scan=assertScan(store,shop,data.scanId,linked);return send(res,200,{draft:saveDraft(db,shop,scan,data.rules,data.revision)})}
    if(url.pathname==='/api/drafts/delete'){const scan=assertScan(store,shop,data.scanId,linked);const draft=getDraft(db,shop,scan.id);if(!draft||draft.revision!==data.revision)throw Error('Draft changed; reopen it before deleting');db.prepare('DELETE FROM import_drafts WHERE shop=? AND scan_id=?').run(shop,scan.id);return send(res,200,{ok:true})}
    if(url.pathname==='/api/presets'){
      const name=String(data.name||'').trim().slice(0,100);
      if(!name)throw Error('Preset name required');
      const {rights,currencyConfirmed,recordRules,assetRules,...rules}=data.rules||{};
      db.prepare('INSERT INTO presets VALUES(?,?,?) ON CONFLICT(shop,name) DO UPDATE SET data=excluded.data').run(shop,name,JSON.stringify(rules));
      return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/woo-history/preview'){
      const options=historyOptions(data,{protectedEnabled:env.ENABLE_WOO_HISTORY==='true'});
      const connection=wooConnection(data);
      await assertWooScopes(api,shop,options.entities);
      assertQuota(db,shop);
      db.exec('BEGIN IMMEDIATE');
      let id;
      try{id=store.create(shop,'woo_history_preview',{...options,url:connection.url});db.prepare('INSERT INTO woo_scan_credentials VALUES(?,?,?)').run(id,seal(connection,encryptionKey),Date.now()+3600000);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
      return send(res,202,{id});
    }
    if(url.pathname==='/api/woo-history/export'){
      if(env.ENABLE_WOO_HISTORY!=='true'||data.confirm!==true)throw Error('Explicit export authorization required');
      const preview=store.get(shop,data.previewId),after=Number(data.after??-1);
      if(preview?.kind!=='woo_history_preview'||Date.now()-preview.updated>3600000||!Number.isSafeInteger(after)||after< -1)throw Error('Generate a fresh export preview');
      return send(res,200,historyExport(db,preview,data.entity,after,encryptionKey));
    }
    if(url.pathname==='/api/woo-history/import'){
      if(data.confirm!==true||data.notificationsDisabled!==true)throw Error('Confirm historical import and disable fulfillment/marketing automations before proceeding');
      const preview=store.get(shop,data.previewId);
      if(preview?.kind!=='woo_history_preview'||preview.status!=='complete'||Date.now()-preview.updated>3600000)throw Error('Generate a fresh additional data preview');
      if(preview.data.entities.some(k=>exportEntities.includes(k)))throw Error('Selected records are export-only');
      if(preview.data.entities.some(k=>['customers','orders','reviews','refund_archive'].includes(k))&&env.ENABLE_WOO_HISTORY!=='true')throw Error('Protected data migration is disabled');
      await assertWooScopes(api,shop,preview.data.entities);
      assertQuota(db,shop);
      const previous=db.prepare("SELECT id FROM jobs WHERE shop=? AND kind='woo_history_import' AND json_extract(data,'$.previewId')=?").get(shop,preview.id);
      if(previous)return send(res,202,{id:previous.id});
      return send(res,202,{id:store.create(shop,'woo_history_import',{previewId:preview.id})});
    }
    if(url.pathname==='/api/scan'){
      let input;
      if(['csv','backup'].includes(data.platform)){
        if(data.rights!==true)throw Error('Confirm permission to use the uploaded catalog');assertQuota(db,shop);
        const restored=data.platform==='backup'?restoreSnapshot(data.file,shop,encryptionKey,linked):{catalog:csvCatalog(data.file,data.label),sourceShop:null};
        const scan=restored.catalog;
        const id=store.create(shop,'scan',{platform:data.platform,url:scan.source,sourceLabel:scan.sourceLabel||scan.source,sourceShop:restored.sourceShop||undefined});
        store.set(store.get(shop,id),'complete',scan);return send(res,202,{id});
      }
      if(data.platform==='woocommerce'){
        const connection=wooConnection(data);
        assertQuota(db,shop);
        db.exec('BEGIN IMMEDIATE');
        let id;
        try{id=store.create(shop,'scan',{platform:'woocommerce',url:connection.url,media:data.media===true});db.prepare('INSERT INTO woo_scan_credentials VALUES(?,?,?)').run(id,seal(connection,encryptionKey),Date.now()+3600000);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
        return send(res,202,{id});
      }
      if(data.sourceShop){const sourceShop=shopDomain(data.sourceShop);if(!linked(shop,sourceShop))throw Error('Source shop has not authorized this destination');input={sourceShop,metafields:data.metafields===true,media:data.media===true}}
      else input={url:publicUrl(String(data.url||'')).href,media:data.media===true};
      assertQuota(db,shop);
      return send(res,202,{id:store.create(shop,'scan',input)});
    }
    if(url.pathname==='/api/catalog/check'){
      const scan=assertScan(store,shop,data.scanId,linked);
      const dest=await api.gql(shop,'query CheckLocations{locations(first:100){nodes{id name}} shop{currencyCode}}');
      return send(res,200,readiness(scan.result,data.rules,{locations:dest.locations.nodes,currency:dest.shop.currencyCode}));
    }
    if(url.pathname==='/api/preview'){
      assertQuota(db,shop);
      const scan=store.get(shop,data.scanId);
      if(scan?.kind!=='scan'||scan.status!=='complete')throw Error('Complete a scan first');
      if(data.rules?.fields?.includes('metafields')&&!scan.data.metafields&&scan.result.platform!=='woocommerce')throw Error('Rescan an authorized source with portable metafields enabled');
      if(scan.data.sourceShop&&!linked(shop,scan.data.sourceShop))throw Error('Source authorization revoked');
      if(['csv','backup'].includes(scan.result.platform)&&data.rules?.fields?.some(f=>['inventory','cost','metafields'].includes(f)))throw Error('Uploaded catalogs cannot import inventory, costs or private metafields');
      if(data.rules?.rights!==true)throw Error('Confirm permission to reuse source records');
      const woo=scan.result.platform==='woocommerce';
      // WooCommerce metadata is limited to allowlisted fields in the source adapter.
      const demo=woo&&data.demo===true;
      const rules=demo?wooDemoRules(scan.result,data.rules||{}):data.rules;
      return send(res,202,{id:store.create(shop,'preview',{scanId:scan.id,sourceShop:scan.data.sourceShop,rules,demo})});
    }
    if(url.pathname==='/api/import'){
      assertQuota(db,shop);
      if(data.confirm!==true)throw Error('Explicit import confirmation required');
      const preview=store.get(shop,data.previewId);
      if(!['preview','scheduled_preview'].includes(preview?.kind)||preview.status!=='complete'||Date.now()-preview.updated>3600000)throw Error('Generate a fresh preview first');
      if(preview.data.sourceShop&&!linked(shop,preview.data.sourceShop))throw Error('Source authorization revoked');
      if(preview.result.health?.blocking||!preview.result.operations.length)throw Error('Resolve blocking checks or conflicts and generate a new preview first');
      if(preview.data.rules?.automatic&&preview.result.automaticSync?.state!=='queued')throw Error('Automatic schedule preview requires a new reviewed import before manual application');
      const previous=db.prepare("SELECT id FROM jobs WHERE shop=? AND kind='import' AND json_extract(data,'$.previewId')=?").get(shop,preview.id);
      if(previous)return send(res,200,{id:previous.id});
      return send(res,202,{id:store.create(shop,'import',{previewId:preview.id,sourceShop:preview.data.sourceShop,operationTotals:operationTotals(preview.result)})});
    }
    if(url.pathname==='/api/rollback'){
      if(data.confirm!==true)throw Error('Explicit rollback confirmation required');
      const original=store.get(shop,data.importId);
      if(original?.kind!=='import'||!['complete','review_required'].includes(original.status))throw Error('Select a completed import');
      const allowed=new Set((original.result?.records||[]).filter(r=>r.rollback).map(r=>r.id));
      const ids=Array.isArray(data.recordIds)?[...new Set(data.recordIds)]:[];
      if(!ids.length||ids.some(id=>!allowed.has(id)))throw Error('Select records with supported rollback snapshots');
      assertQuota(db,shop);
      return send(res,202,{id:store.create(shop,'rollback',{importId:original.id,recordIds:ids})});
    }
    if(url.pathname==='/api/resume'){
      if(data.confirm!==true)throw Error('Confirm continuation without retrying uncertain records');
      assertQuota(db,shop);const job=store.get(shop,data.id);
      if(job?.data.automatic)throw Error('Interrupted automatic sync requires a fresh scheduled preview');
      if(job?.data.sourceShop&&!linked(shop,job.data.sourceShop))throw Error('Source authorization revoked');
      if(job?.kind==='woo_history_import'){const preview=store.get(shop,job.data.previewId);if(preview?.data.entities.some(k=>['customers','orders','reviews','refund_archive'].includes(k))&&env.ENABLE_WOO_HISTORY!=='true')throw Error('Protected data migration is disabled')}
      if(!job||!store.resume(shop,job.id))throw Error('Only stopped or interrupted imports can be continued');
      return send(res,202,{id:job.id});
    }
    if(url.pathname==='/api/schedules/create'){
      const preview=store.get(shop,data.previewId);
      if(!['preview','scheduled_preview'].includes(preview?.kind)||preview.status!=='complete'||preview.result.health?.blocking||!preview.result.operations.length||!preview.data.sourceShop||!linked(shop,preview.data.sourceShop)||['csv','backup'].includes(store.get(shop,preview.data.scanId)?.result?.platform))throw Error('An authorized source preview is required');
      if(data.automatic===true&&env.ENABLE_AUTOMATIC_SYNC!=='true')throw Error('Automatic sync is not enabled by the app operator');
      const rules=data.automatic===true?automaticScheduleRules(preview.result,data):{...preview.result.rules,mode:'merge',assets:[],menus:[],imageMode:'preserve',automatedCollections:false};
      return send(res,201,{id:createSchedule(db,shop,preview.data.sourceShop,rules,data)});
    }
    if(url.pathname==='/api/schedules/state'){
      const enabled=data.enabled===true;
      const row=db.prepare('SELECT source,rules FROM schedules WHERE id=? AND shop=?').get(data.id,shop);
      if(!row||enabled&&!linked(shop,row.source))throw Error('Schedule unavailable or source authorization revoked');
      if(enabled&&JSON.parse(row.rules).automatic&&(data.confirmAutomatic!==true||env.ENABLE_AUTOMATIC_SYNC!=='true'))throw Error('Confirm automatic synchronization before enabling this schedule');
      db.prepare('UPDATE schedules SET enabled=?,next_at=? WHERE id=? AND shop=?').run(enabled?1:0,Date.now()+60000,data.id,shop);return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/schedules/run'){
      assertQuota(db,shop);const row=db.prepare('SELECT source,rules FROM schedules WHERE id=? AND shop=? AND enabled=1').get(data.id,shop);
      if(!row||!linked(shop,row.source))throw Error('Enable an authorized schedule first');
      if(JSON.parse(row.rules).automatic&&(data.confirmAutomatic!==true||env.ENABLE_AUTOMATIC_SYNC!=='true'))throw Error('Confirm automatic synchronization before running');
      db.prepare('UPDATE schedules SET next_at=? WHERE id=? AND shop=?').run(Date.now(),data.id,shop);scheduleNext(db,store);return send(res,200,{ok:true});
    }
    if(url.pathname==='/api/cancel'){const cancelled=store.cancel(shop,data.id);if(cancelled)db.prepare('DELETE FROM woo_scan_credentials WHERE job_id=? AND job_id IN (SELECT id FROM jobs WHERE shop=?)').run(data.id,shop);return send(res,200,{cancelled});}
    return send(res,404,{error:'Not found'});
  }catch(e){return send(res,400,{error:String(e.message).slice(0,500)})}
});
server.requestTimeout=30000;
server.listen(Number(env.PORT||3000),'0.0.0.0',()=>console.log('StoreClone listening'));
