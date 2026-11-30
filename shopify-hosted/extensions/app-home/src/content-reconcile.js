import {normalizedCatalogTitle} from './catalog.js';
import {translate} from './i18n.js';

const PAGES = 'query WooReconcilePages($after:String){pages(first:250,after:$after){nodes{id handle title} pageInfo{hasNextPage endCursor}}}';
const POSTS = 'query WooReconcileArticles($blog:ID!,$after:String){blog(id:$blog){id articles(first:250,after:$after){nodes{id handle title} pageInfo{hasNextPage endCursor}}}}';

function contentLabel(value) {
  return normalizedCatalogTitle(value).replace(/&nbsp;/g,' ').replace(/(?:&amp;|&)/g,' and ')
    .replace(/[’']/g,'').replace(/[^\p{L}\p{M}\p{N}]+/gu,' ').trim();
}

export async function readContentIndex(query,entity,blogId) {
  const post=entity==='posts',invalid=()=>Error(translate('z1i'));
  if(post?!/^gid:\/\/shopify\/Blog\/\d+$/.test(blogId||''):entity!=='pages')throw invalid();
  const handles=new Set(),labels=new Set(),ids=new Set(),cursors=new Set();
  let after=null;
  do {
    const data=await query(post?POSTS:PAGES,post?{blog:blogId,after}:{after});
    const connection=post?(data.blog?.id===blogId?data.blog.articles:null):data.pages;
    if(!Array.isArray(connection?.nodes)||typeof connection.pageInfo?.hasNextPage!=='boolean')throw invalid();
    for(const row of connection.nodes){
      if(!row.id||ids.has(row.id)||typeof row.handle!=='string'||!row.handle||typeof row.title!=='string')throw invalid();
      ids.add(row.id);handles.add(row.handle);
      for(const value of [row.handle,row.title]){const label=contentLabel(value);if(label)labels.add(label)}
    }
    after=connection.pageInfo.hasNextPage?connection.pageInfo.endCursor:null;
    if(connection.pageInfo.hasNextPage&&(!after||!connection.nodes.length||cursors.has(after)||ids.size>=10000))throw invalid();
    if(after)cursors.add(after);
  }while(after);
  return {handles,labels};
}

export function contentMatch(index,input) {
  if(index.handles.has(input.handle))return 'existing';
  if(index.labels.has(contentLabel(input.handle))||index.labels.has(contentLabel(input.title)))return 'review';
  return 'missing';
}
