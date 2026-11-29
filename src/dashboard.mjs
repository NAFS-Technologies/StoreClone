const DAY=86400000;
export function dashboard(db,shop,now=Date.now()){
  const from=now-30*DAY;
  const records=db.prepare("SELECT json_extract(s.record,'$.status') AS status,json_extract(s.record,'$.kind') AS kind,json_extract(s.record,'$.action') AS action,COUNT(*) AS n FROM job_steps s JOIN jobs j ON j.id=s.job_id WHERE j.shop=? AND j.kind='import' AND j.updated>=? AND s.state='done' AND s.record IS NOT NULL GROUP BY json_extract(s.record,'$.status'),json_extract(s.record,'$.kind'),json_extract(s.record,'$.action')").all(shop,from);
  const totals={verifiedProducts:0,submitted:0,needsReview:0,skipped:0};
  for(const r of records){
    if(r.status==='verified'&&r.kind==='product'&&r.action!=='skip')totals.verifiedProducts+=r.n;
    if(r.status==='submitted')totals.submitted+=r.n;
    if(r.status==='review_required')totals.needsReview+=r.n;
    if(r.status==='skipped')totals.skipped+=r.n;
  }
  const rows=db.prepare("SELECT status,COUNT(*) AS n FROM jobs WHERE shop=? AND kind IN ('import','woo_history_import') AND updated>=? GROUP BY status").all(shop,from);
  const imports=Object.fromEntries(rows.map(r=>[r.status,r.n]));
  const active=db.prepare("SELECT id,kind,status,updated FROM jobs WHERE shop=? AND status IN ('queued','running','stopping') ORDER BY updated DESC LIMIT 10").all(shop);
  const attention=db.prepare("SELECT id,kind,status,updated FROM jobs WHERE shop=? AND status IN ('review_required','failed','interrupted') AND updated>=? ORDER BY updated DESC LIMIT 10").all(shop,from);
  const schedules=db.prepare("SELECT COUNT(*) AS n FROM schedules WHERE shop=? AND enabled=1").get(shop).n;
  const connections=db.prepare("SELECT COUNT(*) AS n FROM links WHERE destination=?").get(shop).n;
  const activity=db.prepare("SELECT strftime('%Y-%m-%d',j.updated/1000,'unixepoch') AS day,COUNT(*) AS n FROM job_steps s JOIN jobs j ON j.id=s.job_id WHERE j.shop=? AND j.kind='import' AND j.updated>=? AND s.state='done' AND json_extract(s.record,'$.status')='verified' AND json_extract(s.record,'$.kind')='product' AND COALESCE(json_extract(s.record,'$.action'),'')!='skip' GROUP BY day ORDER BY day").all(shop,from);
  return {from,to:now,totals,imports,active,attention,schedules,connections,activity};
}
