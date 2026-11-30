// Shopify supplies extension locale files separately from the JavaScript bundle.
export const translate=(key,options)=>globalThis.shopify.i18n.translate(key,options);
