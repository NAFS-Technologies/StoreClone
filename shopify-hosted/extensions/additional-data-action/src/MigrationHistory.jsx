import {useEffect,useState} from 'preact/hooks';
import {adminQuery} from '../../app-home/src/admin.js';
import {CsvExport} from '../../app-home/src/CsvExport.jsx';
import {labels,ModuleTable} from '../../app-home/src/FullMigration.jsx';
import {exportCsv} from '../../app-home/src/history-normalize.js';
import {translate} from '../../app-home/src/i18n.js';
import {readRunLedger,reportRows} from '../../app-home/src/run-ledger.js';

export function MigrationHistory({onBack}){
 const [runs,setRuns]=useState(null),[selected,setSelected]=useState(0);
 const [error,setError]=useState(''),[attempt,retry]=useState(0);
 useEffect(()=>{
  let active=true;
  readRunLedger(adminQuery).then(({value})=>{
   if(active)setRuns([value?.report,...(value?.history||[])].filter(Boolean));
  }).catch(cause=>{
   if(active)setError(cause.message||translate('z21'));
  });
  return()=>{active=false};
 },[attempt]);
 const run=runs?.[selected];
 return <s-admin-action heading={translate('z25')}>
  <s-stack gap="base">
   <s-banner>{translate('z26')}</s-banner>
   {error?<s-banner tone="critical">{error}</s-banner>:!runs?<s-spinner accessibilityLabel={translate('yy23')}/>:run?<>
    <s-select label={translate('q1r')} value={String(selected)} onChange={event=>setSelected(Number(event.currentTarget.value))}>
     {runs.map((row,i)=><s-option key={i} value={String(i)}>{row.startedAt} · {labels[row.state]} · {row.origin}</s-option>)}
    </s-select>
    <ModuleTable rows={run.modules}/>
    <CsvExport label={translate('q18')} csv={exportCsv(reportRows(run))}/>
   </>:<s-text>{translate('z27')}</s-text>}
  </s-stack>
  {error&&<s-button slot="primary-action" variant="primary" onClick={()=>{setError('');retry(n=>n+1)}}>Retry</s-button>}
  <s-button slot="secondary-actions" onClick={onBack}>Back</s-button>
  <s-button slot="secondary-actions" onClick={()=>globalThis.shopify.close()}>Close</s-button>
 </s-admin-action>;
}
