import {render} from 'preact';
import {useEffect,useState} from 'preact/hooks';
import {adminQuery,destinationLocations} from '../../app-home/src/admin.js';
import {FullMigration} from '../../app-home/src/FullMigration.jsx';
import {translate} from '../../app-home/src/i18n.js';
import {readState,unfinished} from '../../app-home/src/state.js';
import {NativeAdditionalContext} from '../../app-home/src/native-additional-context.js';
import {CustomerMigration} from './CustomerMigration.jsx';
import {HistoricalOrderPilot} from './HistoricalOrderPilot.jsx';
import {readCustomerMigration} from './customer-migration.js';
import {CatalogRecovery} from './CatalogRecovery.jsx';
import {MigrationHistory} from './MigrationHistory.jsx';

export default async()=>render(<AdditionalDataAction/>,document.body);

function AdditionalDataAction(){
 const [context,setContext]=useState(null),[error,setError]=useState(''),[attempt,retry]=useState(0);
 const [wooSession,setWooSession]=useState(null);
 const [view,setView]=useState('single-page');

 useEffect(()=>{
  let active=true;
  Promise.all([
   adminQuery('query HostedIdentity{shop{name myshopifyDomain currencyCode}}'),
   readState(adminQuery),
   destinationLocations().catch(()=>[]),
  ]).then(([{shop},{value},locations])=>{
   if(!shop?.myshopifyDomain)throw Error(translate('y1n'));
   if(active)setContext({identity:shop,locations,disabled:unfinished(value.active)});
  }).catch(cause=>{if(active)setError(cause.message||translate('z21'))});
  return()=>{active=false};
 },[attempt]);

 if(context){
  if(view==='customers')return <CustomerMigration {...context} wooSession={wooSession} setWooSession={setWooSession} onBack={()=>setView('single-page')}/>;
  if(view==='order-pilot')return <HistoricalOrderPilot {...context} wooSession={wooSession} setWooSession={setWooSession} onBack={()=>setView('single-page')}/>;
  if(view==='catalog-recovery')return <CatalogRecovery onBack={()=>setView('single-page')}/>;
  if(view==='history')return <MigrationHistory onBack={()=>setView('single-page')}/>;
  const nativeControls={open:()=>setView('customers'),openOrderPilot:()=>setView('order-pilot'),checkWrite:async()=>{
    if(await readCustomerMigration())throw Error('Resume the saved customer migration before importing another source page.');
  },openCatalogRecovery:()=>setView('catalog-recovery'),openHistory:()=>setView('history')};
  return <NativeAdditionalContext.Provider value={nativeControls}>
   <FullMigration {...context} targeted action wooSession={wooSession} setWooSession={setWooSession}/>
  </NativeAdditionalContext.Provider>;
 }
 return <s-admin-action heading={translate('z28')}>
  {error?<s-banner tone="critical">{error}</s-banner>:<s-spinner accessibilityLabel={translate('yy23')}/>}
  {error&&<s-button slot="primary-action" variant="primary" onClick={()=>{setError('');retry(n=>n+1)}}>Retry</s-button>}
  <s-button slot="secondary-actions" onClick={()=>globalThis.shopify.close()}>Close</s-button>
 </s-admin-action>;
}
