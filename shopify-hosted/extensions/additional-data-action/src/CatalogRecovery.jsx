import {useEffect,useRef,useState} from 'preact/hooks';
import {adminQuery} from '../../app-home/src/admin.js';
import {translate} from '../../app-home/src/i18n.js';
import {Table} from '../../app-home/src/pages.jsx';
import {archiveDraft,readState,resolveBlocked,unfinished} from '../../app-home/src/state.js';

export function CatalogRecovery({onBack}){
 const [workspace,setWorkspace]=useState(null),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 const [busy,setBusy]=useState(false),[confirmation,setConfirmation]=useState('');
 const running=useRef(false),mounted=useRef(false);

 async function refresh(){
  try{
   const {value}=await readState(adminQuery);
   if(mounted.current)setWorkspace(value);
  }catch(cause){
   if(mounted.current){setWorkspace(null);setError(cause.message||translate('z21'))}
  }
 }
 useEffect(()=>{
  mounted.current=true;
  void refresh();
  return()=>{mounted.current=false};
 },[]);

 async function run(kind,action){
  if(running.current||confirmation!==kind)return;
  running.current=true;
  setBusy(true);
  setConfirmation('');
  setError('');
  setSaved(false);
  try{
   const {value}=await action();
   if(mounted.current){setWorkspace(value);setSaved(true)}
  }catch(cause){
   if(mounted.current){setError(cause.message||translate('z22'));await refresh()}
  }finally{
   running.current=false;
   if(mounted.current)setBusy(false);
  }
 }

 const pending=unfinished(workspace?.active);
 const drafts=workspace?.active?.rows.filter(row=>row.kind==='product'&&row.state==='created'&&row.updatedAt)??[];
 const blocked=workspace?.blocked??[];
 function confirm(kind,label){
  return <s-checkbox label={label} disabled={busy} checked={confirmation===kind}
   onChange={event=>setConfirmation(event.currentTarget.checked?kind:'')}/>;
 }

 return <s-admin-action heading="Catalog recovery">
  <s-stack gap="base">
   {error&&<s-banner tone="critical">{error}</s-banner>}
   {saved&&<s-banner tone="success">{translate('qy')}</s-banner>}
   {!workspace&&(!error?<s-spinner accessibilityLabel={translate('yy23')}/>:
    <s-button onClick={()=>{setError('');void refresh()}}>Retry</s-button>)}
   {pending&&<s-banner tone="warning">{translate('z92')}</s-banner>}
   {workspace&&!pending&&!drafts.length&&!blocked.length&&<s-text>No drafts or blocked identities to review.</s-text>}
   {!pending&&drafts.length>0&&<s-section heading={translate('y1f')}>
    <s-paragraph>{translate('y1g')}</s-paragraph>
    {confirm('archive',translate('y1h'))}
    <Table rows={drafts} columns={[[translate('r1o')],['Action']]} renderRow={row=>[
     row.handle,<s-button disabled={busy||confirmation!=='archive'} onClick={()=>run('archive',()=>archiveDraft(adminQuery,row.handle,
      {runId:workspace.active.id,id:row.id,updatedAt:row.updatedAt}))}>{translate('qw')}</s-button>,
    ]}/>
   </s-section>}
   {!pending&&blocked.length>0&&<s-section heading={translate('yy20')}>
    <s-paragraph>{translate('y1i')}</s-paragraph>
    {confirm('resolve',translate('y1j'))}
    <Table rows={blocked} columns={[[translate('r1s')],['Action']]} renderRow={row=>[
     row.join(' · '),<s-button disabled={busy||confirmation!=='resolve'}
      onClick={()=>run('resolve',()=>resolveBlocked(adminQuery,...row))}>{translate('r24')}</s-button>,
    ]}/>
   </s-section>}
  </s-stack>
  <s-button slot="secondary-actions" disabled={busy} onClick={onBack}>Back</s-button>
  <s-button slot="secondary-actions" disabled={busy} onClick={()=>globalThis.shopify.close()}>Close</s-button>
 </s-admin-action>;
}
