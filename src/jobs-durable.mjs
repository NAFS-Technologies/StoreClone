import {randomUUID} from 'node:crypto';
const ACTIVE="('queued','running','stopping')";
export function installDurability(db){
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS worker_lease(name TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS job_steps(job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,position INTEGER NOT NULL,state TEXT NOT NULL,record TEXT,PRIMARY KEY(job_id,position)); CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY,shop TEXT NOT NULL,name TEXT NOT NULL,source TEXT NOT NULL,rules TEXT NOT NULL,interval_minutes INTEGER NOT NULL,enabled INTEGER NOT NULL,next_at INTEGER NOT NULL,last_job TEXT); CREATE INDEX IF NOT EXISTS schedule_due ON schedules(enabled,next_at); CREATE INDEX IF NOT EXISTS jobs_state ON jobs(status,updated);");
}
export function workerLease(db,{now=Date.now,ttl=90000,owner=randomUUID()}={}){
  const name='storeclone-worker';
  return {
    owner,
    acquire(){const t=now();return db.prepare('INSERT INTO worker_lease VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE worker_lease.expires<=? OR worker_lease.owner=?').run(name,owner,t+ttl,t,owner).changes===1},
    heartbeat(){const t=now();return db.prepare('UPDATE worker_lease SET expires=? WHERE name=? AND owner=? AND expires>?').run(t+ttl,name,owner,t).changes===1},
    valid(){return !!db.prepare('SELECT 1 FROM worker_lease WHERE name=? AND owner=? AND expires>?').get(name,owner,now())},
    release(){db.prepare('DELETE FROM worker_lease WHERE name=? AND owner=?').run(name,owner)}
  };
}
export function ledger(db){
  return {
    load(job){return db.prepare('SELECT s.position,s.state,s.record FROM job_steps s JOIN jobs j ON j.id=s.job_id WHERE s.job_id=? AND j.shop=? ORDER BY s.position').all(job.id,job.shop).map(r=>({...r,record:r.record?JSON.parse(r.record):null}))},
    begin(job,position){return db.prepare("INSERT OR IGNORE INTO job_steps SELECT id,?,'started',NULL FROM jobs WHERE id=? AND shop=?").run(position,job.id,job.shop).changes===1},
    finish(job,position,record){db.prepare("INSERT INTO job_steps SELECT id,?,'done',? FROM jobs WHERE id=? AND shop=? ON CONFLICT(job_id,position) DO UPDATE SET state='done',record=excluded.record").run(position,JSON.stringify(record),job.id,job.shop)},
    summary(job,totals){
      const groups=db.prepare("SELECT json_extract(s.record,'$.kind') AS kind,json_extract(s.record,'$.status') AS status,COUNT(*) AS n FROM job_steps s JOIN jobs j ON j.id=s.job_id WHERE s.job_id=? AND j.shop=? AND s.state='done' AND s.record IS NOT NULL GROUP BY json_extract(s.record,'$.kind'),json_extract(s.record,'$.status')").all(job.id,job.shop);
      const processedByKind={},statuses={};let processed=0;
      for(const r of groups){processed+=r.n;processedByKind[r.kind]=(processedByKind[r.kind]||0)+r.n;statuses[r.status]=(statuses[r.status]||0)+r.n;}
      const recent=db.prepare("SELECT s.record FROM job_steps s JOIN jobs j ON j.id=s.job_id WHERE s.job_id=? AND j.shop=? AND s.state='done' AND s.record IS NOT NULL ORDER BY position DESC LIMIT 10").all(job.id,job.shop).reverse().map(x=>{const r=JSON.parse(x.record);return {kind:r.kind,title:r.title,status:r.status,error:r.error}});
      return {total:Object.values(totals||{}).reduce((a,b)=>a+b,0),processed,totals,processedByKind,statuses,recent};
    },
    count(job){return db.prepare("SELECT COUNT(*) AS n FROM job_steps s JOIN jobs j ON j.id=s.job_id WHERE s.job_id=? AND j.shop=? AND s.state='done'").get(job.id,job.shop).n}
  }
}
export function normalizeSchedule(input){
  const name=String(input.name||'').trim().slice(0,80),interval=Number(input.intervalMinutes);
  if(!name||!Number.isInteger(interval)||interval<60||interval>10080)throw Error('Name and interval of 60–10080 minutes required');
  if(input.confirm!==true)throw Error('Explicit scheduling confirmation required');
  return {name,interval};
}
export function createSchedule(db,shop,source,rules,input,now=Date.now()){
  const {name,interval}=normalizeSchedule(input);
  if(!db.prepare('SELECT 1 FROM links WHERE destination=? AND source=?').get(shop,source))throw Error('Source not authorized');
  if(db.prepare('SELECT count(*) AS n FROM schedules WHERE shop=?').get(shop).n>=10)throw Error('Maximum 10 schedules per store');
  const id=randomUUID();
  db.prepare('INSERT INTO schedules VALUES(?,?,?,?,?,?,1,?,NULL)').run(id,shop,name,source,JSON.stringify(rules),interval,now+interval*60000);
  return id;
}
export function scheduleNext(db,store,now=Date.now()){
  const due=db.prepare('SELECT * FROM schedules WHERE enabled=1 AND next_at<=? ORDER BY next_at LIMIT 20').all(now);
  for(const s of due){
    if(!db.prepare('SELECT 1 FROM links WHERE destination=? AND source=?').get(s.shop,s.source)){db.prepare('UPDATE schedules SET enabled=0 WHERE id=?').run(s.id);continue;}
    if(s.last_job&&db.prepare("SELECT 1 FROM jobs WHERE id=? AND shop=? AND status IN "+ACTIVE).get(s.last_job,s.shop))continue;
    try{assertQuota(db,s.shop,now)}catch{continue}
    db.exec('BEGIN IMMEDIATE');
    try{
      const claimed=db.prepare('UPDATE schedules SET next_at=? WHERE id=? AND enabled=1 AND next_at<=?').run(now+s.interval_minutes*60000,s.id,now).changes;
      if(claimed){
        const id=store.create(s.shop,'scheduled_preview',{sourceShop:s.source,scheduleId:s.id,rules:JSON.parse(s.rules)});
        db.prepare('UPDATE schedules SET last_job=? WHERE id=?').run(id,s.id);
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
  }
}
export function assertQuota(db,shop,now=Date.now(),daily=50){
  if(db.prepare("SELECT count(*) AS n FROM jobs WHERE shop=? AND status IN "+ACTIVE).get(shop).n>=3)throw Error('Too many active jobs');
  if(db.prepare("SELECT count(*) AS n FROM jobs WHERE shop=? AND updated>=?").get(shop,now-86400000).n>=daily)throw Error('Daily job quota reached');
}
export function retention(db,now=Date.now()){
  db.prepare("DELETE FROM codes WHERE expires<?").run(now);
  // The WooCommerce adapter adds this table during openDb; old standalone ledgers remain supported.
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='woo_scan_credentials'").get())db.prepare("DELETE FROM woo_scan_credentials WHERE expires<? OR job_id IN (SELECT id FROM jobs WHERE status NOT IN ('queued','running'))").run(now);
  db.prepare("DELETE FROM jobs WHERE kind IN ('scan','preview','scheduled_preview') AND status NOT IN "+ACTIVE+" AND updated<? AND id NOT IN (SELECT scan_id FROM import_drafts) AND id NOT IN (SELECT COALESCE(json_extract(data,'$.scanId'),'') FROM jobs UNION SELECT COALESCE(json_extract(data,'$.previewId'),'') FROM jobs)").run(now-30*86400000);
}
