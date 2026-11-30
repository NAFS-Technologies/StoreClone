import {translate} from './i18n.js';
import {connection} from './woo.js';

const encode = value => new TextEncoder().encode(value);
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const passphraseOk = value => value.trim().length >= 16 && value.length <= 256;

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
    if (!passphraseOk(passphrase) || !Array.isArray(saved) || saved.length !== 3 || saved.some(value=>typeof value!=='string'||value.length>4096)) throw Error();
    const [salt,iv,encrypted] = saved.map(fromBase64);
    if (salt.length!==16 || iv.length!==12) throw Error();
    const key = await deriveKey(passphrase, salt, 'decrypt');
    const plain = await crypto.subtle.decrypt({name:'AES-GCM', iv, additionalData:encode(ownerId)}, key, encrypted);
    const {url,key:consumerKey,secret} = JSON.parse(new TextDecoder().decode(plain));
    return connection(url,consumerKey,secret);
  } catch { throw Error(translate('zA5')); }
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
