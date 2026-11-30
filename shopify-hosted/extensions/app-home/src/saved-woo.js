import {translate} from './i18n.js';
import {connection} from './woo.js';

const encode = value => new TextEncoder().encode(value);
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const passphraseOk = value => value.trim().length >= 16 && value.length <= 256;
const encryptedParts = value => Array.isArray(value) && value.length === 3 && value.every(part=>typeof part==='string'&&part.length<=4096);

function decodeConnection(plain) {
  const {url,key,secret} = JSON.parse(new TextDecoder().decode(plain));
  return connection(url,key,secret);
}

async function deriveKey(passphrase, salt, usage) {
  const {subtle} = crypto;
  const material = await subtle.importKey('raw', encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({name:'PBKDF2', salt, iterations:600000, hash:'SHA-256'}, material, {name:'AES-GCM', length:256}, false, [usage]);
}

export async function sealWooConnection(ownerId, conn, passphrase) {
  if (!passphraseOk(passphrase)) throw Error(translate('zA1'));
  if (conn.url.length > 1000) throw Error(translate('z76'));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, 'encrypt');
  // Bind ciphertext to this Shopify app installation.
  const encrypted = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:encode(ownerId)}, key, encode(JSON.stringify(conn)));
  return [base64(salt), base64(iv), base64(new Uint8Array(encrypted))];
}

export async function openWooConnection(ownerId, saved, passphrase) {
  try {
    if (!passphraseOk(passphrase) || !encryptedParts(saved)) throw Error();
    const [salt,iv,encrypted] = saved.map(fromBase64);
    if (salt.length!==16 || iv.length!==12) throw Error();
    const key = await deriveKey(passphrase, salt, 'decrypt');
    const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv, additionalData:encode(ownerId)}, key, encrypted);
    return decodeConnection(plain);
  } catch { throw Error(translate('zA5')); }
}

export async function wooBrowserContext(ownerId, runtime=globalThis.shopify) {
  try {
    const token = await runtime?.auth?.idToken();
    if (!token || !runtime.storage) return null;
    // The host supplies the signed-in account. Only its subject scopes storage.
    const {sub} = JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    if (typeof sub!=='string' || !sub || sub.length>200) return null;
    const scope = JSON.stringify([ownerId,sub]);
    const hash = await crypto.subtle.digest('SHA-256',encode(scope));
    return {ownerId,scope,storage:runtime.storage,slot:'storeclone:woo-browser:v1:'+base64(new Uint8Array(hash))};
  } catch { return null; }
}

async function browserKey(snapshot, scope, share, usage) {
  if (!encryptedParts(snapshot.value) || !snapshot.digest || share.length!==32) throw Error();
  const material = await crypto.subtle.importKey('raw',share,'HKDF',false,['deriveKey']);
  // The local random share needs the private Shopify vault from the same revision.
  const params = {name:'HKDF',hash:'SHA-256',salt:encode(JSON.stringify(snapshot.value)),info:encode(JSON.stringify([scope,snapshot.digest]))};
  return crypto.subtle.deriveKey(params,material,{name:'AES-GCM',length:256},false,[usage]);
}

export async function rememberWooBrowser(browser, snapshot, conn) {
  if (browser?.ownerId!==snapshot.ownerId) return false;
  try {
    const {scope,storage,slot} = browser;
    const share = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await browserKey(snapshot,scope,share,'encrypt');
    const encrypted = await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encode(JSON.stringify(conn)));
    await storage.set(slot,[base64(share),base64(iv),base64(new Uint8Array(encrypted))]);
    return true;
  } catch { return false; }
}

export async function restoreWooBrowser(browser, snapshot) {
  if (browser?.ownerId!==snapshot.ownerId) return null;
  try {
    const {scope,storage,slot} = browser;
    const record = await storage.get(slot);
    if (!encryptedParts(record)) return null;
    const [share,iv,encrypted] = record.map(fromBase64);
    const key = await browserKey(snapshot,scope,share,'decrypt');
    return decodeConnection(await crypto.subtle.decrypt({name:'AES-GCM',iv},key,encrypted));
  } catch { return null; }
}

export async function forgetWooBrowser(browser) {
  try { await browser?.storage.delete(browser.slot); }
  catch { /* Clearing the Shopify vault also invalidates the browser copy. */ }
}

export async function readWooConnection(query) {
  const {currentAppInstallation:app} = await query('query WooSavedConnection{currentAppInstallation{id metafield(namespace:"storeclone",key:"woo_connection_v1"){value compareDigest}}}');
  if (!/^gid:\/\/shopify\/AppInstallation\/\d+$/.test(app?.id) || app.metafield&&typeof app.metafield.compareDigest!=='string') throw Error(translate('zA6'));
  const met = app.metafield;
  return {ownerId:app.id, digest:met?.compareDigest??null, value:met?JSON.parse(met.value)?.encrypted??null:null};
}

export async function writeWooConnection(query, snapshot, encrypted) {
  const fields = [{ownerId:snapshot.ownerId,namespace:'storeclone',key:'woo_connection_v1',type:'json',compareDigest:snapshot.digest,value:JSON.stringify({encrypted})}];
  const {metafieldsSet:result} = await query('mutation WooSaveConnection($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{compareDigest} userErrors{code}}}', {fields});
  const digest = result?.metafields?.[0]?.compareDigest;
  if (result?.userErrors?.length || typeof digest!=='string') throw Error(translate('zA6'));
  return {...snapshot,digest,value:encrypted};
}
