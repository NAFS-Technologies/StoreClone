import {normalizedCatalogTitle} from './catalog.js';
import {translate} from './i18n.js';

const PAGES = 'query WooReconcilePages($after:String){pages(first:250,after:$after){nodes{id handle title} pageInfo{hasNextPage endCursor}}}';
const POSTS = 'query WooReconcileArticles($blog:ID!,$after:String){blog(id:$blog){id articles(first:250,after:$after){nodes{id handle title} pageInfo{hasNextPage endCursor}}}}';
const CONTENT = 'query WooReconcileContent($id:ID!){node(id:$id){id __typename ... on Page{handle title body isPublished} ... on Article{handle title body summary isPublished blog{id}}}}';
const titleEntities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',hellip:'…',mdash:'—',ndash:'–',lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”'};

function decodeTitleEntities(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi,(entity,code)=>{
    code=code.toLowerCase();
    if(code[0]!=='#')return Object.hasOwn(titleEntities,code)?titleEntities[code]:entity;
    const point=Number(code.startsWith('#x')?'0'+code.slice(1):code.slice(1));
    return point>=32&&point<=0x10ffff&&(point<0xd800||point>0xdfff)?String.fromCodePoint(point):entity;
  });
}

export function wordpressTitle(value) {
  return decodeTitleEntities(String(value||'').replace(/<[^>]*>/g,'')).trim().slice(0,255);
}

function contentLabel(value) {
  return normalizedCatalogTitle(decodeTitleEntities(typeof value==='string'?value:'')).replace(/&/g,' and ')
    .replace(/[’']/g,'').replace(/[^\p{L}\p{M}\p{N}]+/gu,' ').trim().replace(/^(about|contact) us$/,'$1');
}

export async function readContentIndex(query,entity,blogId) {
  const post=entity==='posts',invalid=()=>Error(translate('z1i'));
  if(post?!/^gid:\/\/shopify\/Blog\/\d+$/.test(blogId||''):entity!=='pages')throw invalid();
  const handles=new Map(),labels=new Set(),ids=new Set(),cursors=new Set();
  let after=null;
  do {
    const data=await query(post?POSTS:PAGES,post?{blog:blogId,after}:{after});
    const connection=post?(data.blog?.id===blogId?data.blog.articles:null):data.pages;
    if(!Array.isArray(connection?.nodes)||typeof connection.pageInfo?.hasNextPage!=='boolean')throw invalid();
    for(const row of connection.nodes){
      if(!row.id||ids.has(row.id)||handles.has(row.handle)||typeof row.handle!=='string'||!row.handle||typeof row.title!=='string')throw invalid();
      ids.add(row.id);handles.set(row.handle,row.id);
      for(const value of [row.handle,row.title]){const label=contentLabel(value);if(label)labels.add(label)}
    }
    after=connection.pageInfo.hasNextPage?connection.pageInfo.endCursor:null;
    if(connection.pageInfo.hasNextPage&&(!after||!connection.nodes.length||cursors.has(after)||ids.size>=10000))throw invalid();
    if(after)cursors.add(after);
  }while(after);
  return {handles,labels};
}

export async function contentFieldsMatch(id,input,query,draft=false) {
  const {node}=await query(CONTENT,{id}),post=!!input.blogId;
  return node?.id===id&&node.__typename===(post?'Article':'Page')&&
    (!post||node.blog?.id===input.blogId&&(node.summary??'')===(input.summary??''))&&
    (!draft||node.isPublished===false)&&node.handle===input.handle&&node.title===input.title&&node.body===input.body;
}

export async function contentMatch(index,input,query) {
  const id=index.handles.get(input.handle);
  if(id)return await contentFieldsMatch(id,input,query)?'existing':'review';
  if(index.labels.has(contentLabel(input.handle))||index.labels.has(contentLabel(input.title)))return 'review';
  return 'missing';
}
