import { incompleteResponse } from '../../src/providers/util.js';
import { retrySeconds } from '../../src/provider-error.js';
import { createCitewire } from '../../src/index.js';
import { record } from '../../src/research/records.js';
import { exact,invalid } from './events.js';
import { choices } from './choices.js';

const limit = 512*1024;
const endpoints = {
  europepmc:'https://www.ebi.ac.uk/europepmc/webservices/rest/search',
  dblp:'https://dblp.org/search/publ/api'
};

// Reuse the actual Community adapters with a smaller network budget.
// Bound the decoded stream as well as the request time, including body reads.
function boundedFetch(upstream,provider,holds,now) {
  return async (url,options)=>{
    const target=new URL(url);
    if (target.origin+target.pathname !== endpoints[provider] || target.username || target.password) invalid();
    // Check here, after the Community adapter's request queue, so a prior
    // response can place even an already queued request on hold.
    if (holds.get(provider)>now()) invalid(429);
    const ac=new AbortController();
    const timer=setTimeout(()=>ac.abort(),24000);
    try {
      const signal=AbortSignal.any([options.signal,ac.signal]);
      const r=await upstream(url,{...options,redirect:'error',signal});
      if (!r.ok || !r.body || incompleteResponse(r)) {
        const delay=retrySeconds(r.headers?.get?.('retry-after'),now());
        if (r.status===429 || (r.ok && incompleteResponse(r)) || delay!==null) {
          const until=now()+1000*Math.max(1,delay??60);
          holds.set(provider,Math.max(holds.get(provider)??0,until));
        }
        r.body?.cancel().catch(()=>{});
        invalid(502);
      }
      let bytes=0;
      const chunks=[];
      for await(const chunk of r.body) {
        bytes+=chunk.byteLength;
        if(bytes>limit) invalid(502);
        chunks.push(chunk);
      }
      return {ok:true,text:async()=>Buffer.concat(chunks).toString('utf8')};
    } finally { clearTimeout(timer); }
  };
}

function project(item,provider) {
  if (typeof item.title!=='string' || !item.title.trim()) return [];
  let url;
  if (provider==='dblp') {
    if (typeof item.url!=='string' || !/^https:\/\/dblp\.org\/rec\/[\w./-]+$/.test(item.url)) return [];
    url=item.url;
  } else {
    if (typeof item.doi!=='string' || !/^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i.test(item.doi)) return [];
    url='https://doi.org/'+item.doi;
  }
  // Keep the original link restrictions. Project only bounded citation fields
  // from the adapters, never abstracts, IDs or arbitrary upstream properties.
  const row = record({ ...item, url }, provider);
  if (!row) return [];
  return [{
    title: row.title, url, year: row.year ? String(row.year) : '',
    ...(row.authors.length ? { authors: row.authors } : {}),
    ...(row.venue ? { venue: row.venue } : {}),
  }];
}

export async function search(body, upstream=globalThis.fetch, holds=new Map(), now=Date.now) {
  exact(body,['provider','query']);
  const {provider,query}=body;
  if (!choices.provider.includes(provider) || typeof query!=='string' || !query.trim() ||
      query.length>120 || /[\u0000-\u001f\u007f]/.test(query)) invalid();
  const server=createCitewire({providers:{[provider]:{enabled:true}},fetch:boundedFetch(upstream,provider,holds,now)});
  const {result}=await server.handle({jsonrpc:'2.0',method:'tools/call',id:1,
    params:{name:provider+'.search',arguments:{query:query.trim(),limit:5}}});
  if (!result || result.isError) {
    const remaining=(holds.get(provider)??0)-now();
    if (remaining>0) throw Object.assign(new Error('Source busy'),{status:429,retry:Math.ceil(remaining/1000)});
    invalid(502);
  }
  const rows=result.structuredContent.items;
  const items=rows.flatMap(item=>project(item,provider));
  if (rows.length && !items.length) invalid(502);
  return {provider,items};
}
