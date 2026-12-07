import {tokenizer} from 'acorn';

export function extensionLocale(messages,code,config){
 const keys=new Set([...config.matchAll(/"t:([\w.]+)"/g)].map(([,key])=>key));
 // Indirect translations use literal key tables, so keep property identifiers too.
 for(const token of tokenizer(code,{ecmaVersion:'latest'})){
  if(typeof token.value==='string'&&Object.hasOwn(messages,token.value))keys.add(token.value);
 }
 return Object.fromEntries(Object.entries(messages).filter(([key])=>keys.has(key)));
}
