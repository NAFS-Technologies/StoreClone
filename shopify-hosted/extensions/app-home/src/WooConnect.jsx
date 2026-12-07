import {useEffect,useRef,useState} from 'preact/hooks';
import {translate} from './i18n.js';
import {connection,wooRead} from './woo.js';
import {routeWooConnection} from './woo-origin.js';
import {adminQuery} from './admin.js';
import {forgetWooBrowser,openWooConnection,readWooConnection,rememberWooBrowser,restoreWooBrowser,sealWooConnection,wooBrowserContext,writeWooConnection} from './saved-woo.js';

const sameSavedConnection = (a,b) => !!a && !!b && a.ownerId===b.ownerId && a.digest===b.digest;
const auditOnly=typeof STORECLONE_AUDIT_ONLY!=='undefined'&&STORECLONE_AUDIT_ONLY;

export function WooConnect({disabled,source,setSource,resume,session,setSession,onConnect}) {
  const [snapshot,setSnapshot] = useState(undefined), [browser,setBrowser] = useState(null), [manual,setManual] = useState(false);
  const [key,setKey] = useState(''), [secret,setSecret] = useState('');
  const [passphrase,setPassphrase] = useState(''), [confirm,setConfirm] = useState('');
  const [remember,setRemember] = useState(false), [authorized,setAuthorized] = useState(false);
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const active = useRef(false), running = useRef(false);
  const unlocked = sameSavedConnection(session,snapshot) && session.browser?.slot===browser?.slot ? session.conn : null;
  const locked = disabled || busy, reuse = !manual && !!(unlocked || snapshot?.value);

  useEffect(()=>{
    active.current = true;
    readWooConnection(adminQuery).then(async value=>{
      const browser = await wooBrowserContext(value.ownerId);
      const matches = sameSavedConnection(session,value) && session.browser?.slot===browser?.slot;
      const conn = value.value && !matches ? await restoreWooBrowser(browser,value) : null;
      if(!active.current)return;
      if(conn)setSession({ownerId:value.ownerId,digest:value.digest,browser,conn});
      setBrowser(browser);
      setSnapshot(value);
    },()=>{
      if(active.current){setSnapshot(null);setError(translate('zA6'));}
    });
    return ()=>{active.current = false};
  },[]);

  async function work(fn) {
    if (locked || running.current) return;
    running.current = true;
    setBusy(true);setError('');
    try { await fn(); }
    catch(e) { if(active.current)setError(e.message||translate('zA6')); }
    finally {
      running.current = false;
      if(active.current){setBusy(false);setPassphrase('');setConfirm('');}
    }
  }

  async function persist(encrypted) {
    try { return await writeWooConnection(adminQuery,snapshot,encrypted); }
    catch {
      const latest = await readWooConnection(adminQuery).catch(()=>null);
      if(active.current)setSnapshot(latest);
      throw Error(translate('zA6'));
    }
  }

  async function keepConnection(saved,conn) {
    const remembered = await rememberWooBrowser(browser,saved,conn);
    if(!active.current)return;
    setSession({ownerId:saved.ownerId,digest:saved.digest,browser,conn});
    if(!remembered)globalThis.shopify?.toast?.show(translate('zAb'),{isError:true});
  }

  function connect() {
    if (!authorized) return;
    return work(async()=>{
      const input = source.trim();
      const base = reuse ? unlocked : connection(/^https:\/\//i.test(input)?input:'https://'+input,key.trim(),secret.trim());
      if (!base || resume && base.url!==source.replace(/\/+$/,'')) throw Error(translate('zA9'));
      const latest = await readWooConnection(adminQuery);
      const currentBrowser = await wooBrowserContext(latest.ownerId);
      if (!sameSavedConnection(snapshot,latest) || browser?.slot!==currentBrowser?.slot) {
        if(active.current){setSnapshot(latest);setBrowser(currentBrowser);setSession(null);}
        throw Error(translate('zAc'));
      }
      const conn = routeWooConnection(base,latest.route);
      if (!auditOnly && !reuse && remember && snapshot && !snapshot.value) {
        if (passphrase!==confirm) throw Error(translate('zAa'));
        const encrypted = await sealWooConnection(snapshot.ownerId,base,passphrase);
        const {body} = await wooRead(conn)('settings/general/woocommerce_currency');
        if (!/^[A-Z]{3}$/.test(body.value)) throw Error(translate('z42'));
        const saved = await persist(encrypted);
        await keepConnection(saved,base);
      }
      if (active.current) onConnect(conn);
    });
  }

  const password = (label,value,update) => <s-password-field label={translate(label)} value={value} disabled={locked} onInput={e=>update(e.currentTarget.value)}/>;
  const button = (label,onClick,off=false) => <s-button disabled={locked||off} onClick={onClick}>{translate(label)}</s-button>;
  if(snapshot===undefined)return <s-spinner accessibilityLabel={translate('yy23')}/>;
  return <>
    <s-paragraph>{translate('z2j')}</s-paragraph>
    {error&&<s-banner tone="critical">{error}</s-banner>}
    {reuse ? <>
      {unlocked ? <s-text>{unlocked.url}</s-text> : <>{password('zA1',passphrase,setPassphrase)}{button('zA3',()=>work(async()=>{
        const conn = await openWooConnection(snapshot.ownerId,snapshot.value,passphrase);
        await keepConnection(snapshot,conn);
      }),!passphrase)}</>}
      {!auditOnly&&snapshot?.value&&button('zA4',()=>work(async()=>{
        const clean = await persist(null);
        await forgetWooBrowser(browser);
        if(active.current){setSnapshot(clean);setSession(null);}
      }))}
      {button('zA7',()=>{setManual(true);setPassphrase('');setError('')})}
    </> : <>
      {manual&&button('zA8',()=>{setManual(false);setKey('');setSecret('');setError('')})}
      <s-text-field label={translate('y6')} value={source} disabled={locked||resume} onInput={e=>{setSource(e.currentTarget.value);setKey('');setSecret('')}}/>
      {password('r11',key,setKey)}{password('q4',secret,setSecret)}
      {!auditOnly&&snapshot&&!snapshot.value&&<>
        <s-checkbox label={translate('zA0')} disabled={locked} checked={remember} onChange={e=>{setRemember(e.currentTarget.checked);setPassphrase('');setConfirm('')}}/>
        {remember&&<>{password('zA1',passphrase,setPassphrase)}{password('zA2',confirm,setConfirm)}</>}
      </>}
    </>}
    <s-checkbox label={translate('z2l')} disabled={locked} checked={authorized} onChange={e=>setAuthorized(e.currentTarget.checked)}/>
    <s-button variant="primary" loading={busy} disabled={locked||!authorized||(reuse?!unlocked:!source||!key||!secret||!auditOnly&&snapshot&&!snapshot.value&&remember&&(!passphrase||!confirm))} onClick={connect}>{translate('z2m')}</s-button>
  </>;
}
