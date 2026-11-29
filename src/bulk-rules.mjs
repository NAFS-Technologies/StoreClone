const text=(v,max=255)=>String(v??'').trim().slice(0,max);
function tags(value){if(!Array.isArray(value)||value.length>100)throw Error('Invalid bulk tags');return [...new Set(value.map(x=>text(x)).filter(Boolean))]}
export function normalizeBulkRules(raw){
  if(raw==null)return [];
  if(!Array.isArray(raw)||raw.length>20)throw Error('Maximum 20 bulk rules');
  return raw.map(rule=>{
    if(!rule||typeof rule!=='object'||Array.isArray(rule))throw Error('Invalid bulk rule');
    const scope=rule.scope||'all';if(!['all','vendor','type','category'].includes(scope))throw Error('Invalid bulk scope');
    const match=text(rule.match);if(scope!=='all'&&!match)throw Error('Choose a source group');
    const out={scope,match,exclude:rule.exclude===true};
    for(const k of ['vendor','productType'])if(rule[k]!==undefined&&text(rule[k]))out[k]=text(rule[k]);
    if(rule.addTags!==undefined)out.addTags=tags(rule.addTags);
    if(rule.removeTags!==undefined)out.removeTags=tags(rule.removeTags);
    if(rule.pricePct!==undefined&&rule.pricePct!==null&&rule.pricePct!==''){
      const n=Number(rule.pricePct);if(!Number.isFinite(n)||n< -100||n>10000)throw Error('Invalid bulk price adjustment');out.pricePct=n;
    }
    return out;
  });
}
function matches(p,r){return r.scope==='all'||(r.scope==='vendor'?p.vendor:r.scope==='type'?p.productType:p.category||p.productType)===r.match}
export function bulkProduct(original,rules){
  let p={...original,tags:[...(original.tags||[])]},pricePct=rules.pricePct,excluded=false;
  for(const r of rules.bulkRules||[]){
    if(!matches(original,r))continue;
    if(r.exclude){excluded=true;continue}
    if(r.vendor!==undefined)p.vendor=r.vendor;
    if(r.productType!==undefined)p.productType=r.productType;
    const remove=new Set(r.removeTags||[]);
    p.tags=[...new Set([...p.tags.filter(t=>!remove.has(t)),...(r.addTags||[])])];
    if(r.pricePct!==undefined)pricePct=r.pricePct;
  }
  return {product:p,pricePct,excluded};
}
