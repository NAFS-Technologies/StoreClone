import {readFileSync} from 'node:fs';

// Shopify's native host supplies locale strings independently of the JS bundle.
// Unit tests supply that same boundary; runtime code never bundles the catalog.
const messages=JSON.parse(readFileSync(new URL('../../shopify-hosted/extensions/app-home/locales/en.default.json',import.meta.url),'utf8'));
globalThis.shopify??={};
globalThis.shopify.i18n={translate(key){
  if(typeof messages[key]!=='string')throw Error('Missing hosted translation: '+key);
  return messages[key];
}};
