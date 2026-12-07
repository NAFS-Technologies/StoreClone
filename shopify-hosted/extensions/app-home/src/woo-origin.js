import {publicHttps} from './catalog.js';
import {translate} from './i18n.js';

function routeBase(value){
 if(typeof value!=='string'||!/^https:\/\/[a-z0-9.-]+(?:\/[A-Za-z0-9_.~-]+)*\/?$/i.test(value))throw Error(translate('z76'));
 return publicHttps(value);
}

export function normalizeWooRoute(route){
 if(route==null)return;
 const canonical=routeBase(route.canonicalUrl),api=routeBase(route.apiUrl);
 const path=url=>url.pathname.replace(/\/$/,'');
 const installPath=path(canonical);
 if(!api.hostname.endsWith('.'+canonical.hostname)||path(api)!==installPath)throw Error(translate('z76'));
 return {canonicalUrl:canonical.origin+installPath,apiUrl:api.origin+installPath};
}

export function routeWooConnection(conn,route){
 const normalized=normalizeWooRoute(route);
 if(conn.url===normalized?.apiUrl)throw Error(translate('z76'));
 return normalized?.canonicalUrl===conn.url?{...conn,apiUrl:normalized.apiUrl}:conn;
}

export function wooApiOrigin(conn){
 if(conn.apiUrl===undefined)return conn.url;
 return normalizeWooRoute({canonicalUrl:conn.url,apiUrl:conn.apiUrl}).apiUrl;
}
