import assert from 'node:assert/strict';
import test from 'node:test';
import {extensionLocale} from '../shopify-hosted/scripts/extension-locale.mjs';

test('native locale retains compiled literals, dynamic table keys and use in extension config',()=>{
 const shared={heading:'Exact heading',choice:'Exact choice',other:'Exact other',title:'Extension title',unused:'Unused copy'};
 const code='const labels={choice:true,"other":false};for(const key of Object.keys(labels))translate(key);translate("heading");';
 assert.deepEqual(extensionLocale(shared,code,'name = "t:title"'),{
  heading:shared.heading,choice:shared.choice,other:shared.other,title:shared.title
 });
});
