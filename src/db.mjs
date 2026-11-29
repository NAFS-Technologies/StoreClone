import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import {installDurability} from './jobs-durable.mjs';
import {initWooHistory} from './woo-history.mjs';
import {installWorkspace} from './workspace.mjs';

export function openDb(path) {
  if(path!==':memory:')mkdirSync(dirname(path),{recursive:true,mode:0o700});
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS shops(shop TEXT PRIMARY KEY, token TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS links(destination TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(destination,source));
    CREATE TABLE IF NOT EXISTS codes(hash TEXT PRIMARY KEY, source TEXT NOT NULL, destination TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, shop TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, result TEXT, updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS jobs_shop ON jobs(shop,updated);
    CREATE TABLE IF NOT EXISTS mappings(shop TEXT NOT NULL, source TEXT NOT NULL, source_id TEXT NOT NULL, dest_id TEXT NOT NULL, PRIMARY KEY(shop,source,source_id));
    CREATE TABLE IF NOT EXISTS presets(shop TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(shop,name));
    CREATE TABLE IF NOT EXISTS media_cache(shop TEXT NOT NULL, hash TEXT NOT NULL, dest_id TEXT NOT NULL, PRIMARY KEY(shop,hash));`);
  installDurability(db);installWorkspace(db);
  db.exec('CREATE TABLE IF NOT EXISTS woo_scan_credentials(job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, sealed TEXT NOT NULL, expires INTEGER NOT NULL)');
  initWooHistory(db);
  return db;
}
export function jobs(db){
  const parse=r=>r?{...r,data:JSON.parse(r.data),result:r.result?JSON.parse(r.result):null}:null;
  return {
    create(shop,kind,data){const id=randomUUID();db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)').run(id,shop,kind,'queued',JSON.stringify(data),null,Date.now());return id},
    get(shop,id){return parse(db.prepare('SELECT * FROM jobs WHERE shop=? AND id=?').get(shop,id))},
    list(shop){return db.prepare('SELECT id,kind,status,updated FROM jobs WHERE shop=? ORDER BY updated DESC LIMIT 100').all(shop)},
    next(){return parse(db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY updated LIMIT 1").get())},
    set(job,status,result){db.prepare('UPDATE jobs SET status=?,result=?,updated=? WHERE id=? AND shop=?').run(status,JSON.stringify(result),Date.now(),job.id,job.shop)},
    recover(){db.prepare("UPDATE jobs SET status='interrupted',updated=? WHERE status IN ('running','stopping')").run(Date.now())},
    claim(job){return db.prepare("UPDATE jobs SET status='running',updated=? WHERE id=? AND status='queued'").run(Date.now(),job.id).changes===1},
    cancel(shop,id){return db.prepare("UPDATE jobs SET status=CASE WHEN status='queued' THEN 'cancelled' ELSE 'stopping' END,updated=? WHERE shop=? AND id=? AND status IN ('queued','running')").run(Date.now(),shop,id).changes===1},
    resume(shop,id){return db.prepare("UPDATE jobs SET status='queued',updated=? WHERE shop=? AND id=? AND kind IN ('import','woo_history_import') AND status IN ('interrupted','cancelled')").run(Date.now(),shop,id).changes===1},
    state(shop,id){return db.prepare('SELECT status FROM jobs WHERE shop=? AND id=?').get(shop,id)?.status},
  }
}
export function purgeShop(db,shop){
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const [table,where,args] of [
      ['schedules','shop=? OR source=?',[shop,shop]],['shops','shop=?',[shop]],['links','destination=? OR source=?',[shop,shop]],['codes','destination=? OR source=?',[shop,shop]],
      ['jobs','shop=? OR json_extract(data,\'$.sourceShop\')=?',[shop,shop]],['mappings','shop=? OR source=?',[shop,shop]],['presets','shop=?',[shop]],['media_cache','shop=?',[shop]],['woo_history_claims','shop=?',[shop]]
    ])db.prepare('DELETE FROM '+table+' WHERE '+where).run(...args);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
}
