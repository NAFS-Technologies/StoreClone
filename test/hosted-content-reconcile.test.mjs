import test from 'node:test';
import assert from 'node:assert/strict';
import {contentMatch,readContentIndex} from '../shopify-hosted/extensions/app-home/src/content-reconcile.js';

const blogId='gid://shopify/Blog/1';
const connection=(nodes,endCursor)=>({nodes,pageInfo:{hasNextPage:!!endCursor,endCursor}});

test('content reconciliation reads every page and holds normalized legacy aliases',async()=>{
  const requests=[];
  const index=await readContentIndex(async(query,variables)=>{
    assert.match(query,/^query WooReconcilePages/);
    requests.push(variables.after);
    const pages=variables.after?connection([{id:'page-2',handle:'old-contact',title:'  Contact & Support '}]):
      connection([{id:'page-1',handle:'about-us',title:'Our story'}],'next');
    return {pages};
  },'pages');
  assert.deepEqual(requests,[null,'next']);
  assert.equal(contentMatch(index,{handle:'about-us',title:'New title'}),'existing');
  assert.equal(contentMatch(index,{handle:'new-contact',title:'Ｃｏｎｔａｃｔ &amp; Support'}),'review');
  assert.equal(contentMatch(index,{handle:'legacy-story',title:'About us'}),'review');
  assert.equal(contentMatch(index,{handle:'a-new-page',title:'Different content'}),'missing');
});

test('article reconciliation checks the exact destination blog and fails closed on incomplete reads',async()=>{
  const index=await readContentIndex(async(query,variables)=>{
    assert.match(query,/blog\(id:\$blog\)/);
    assert.deepEqual(variables,{blog:blogId,after:null});
    return {blog:{id:blogId,articles:connection([{id:'article-1',handle:'renamed',title:'Skin care guide'}])}};
  },'posts',blogId);
  assert.equal(contentMatch(index,{handle:'skin-care-guide',title:'Skin Care Guide'}),'review');
  await assert.rejects(readContentIndex(async()=>({blog:{id:'gid://shopify/Blog/2',articles:connection([])}}),'posts',blogId));
  await assert.rejects(readContentIndex(async()=>({pages:connection([{id:'page-1',handle:'a',title:'A'}],'stalled')}),'pages'));
});
