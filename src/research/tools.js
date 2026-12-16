import {toolJson,toolError} from '../core/rpc.js';
import {providerTools} from '../providers/index.js';
import {platformTools} from '../platform/tools.js';
import {ProviderError} from '../provider-error.js';
import {incompleteResponse} from '../providers/util.js';
import {originalFetch} from '../providers/request-gate.js';
import {record,mergeRecords,text} from './records.js';
import {verifyTool} from './verify.js';
import {formats,exportCitations} from './formats.js';

const keys = new Map([
  ['gdelt.search','gdelt-doc'],['gdelt.context','gdelt-context'],['openalex.search','openalex'],
  ['arxiv.search','arxiv'],['crossref.search','crossref'],['semanticscholar.search','semanticscholar'],
  ['europepmc.search','europepmc'],['dblp.search','dblp'],['news.list','platform']
]);
const readOnly={readOnlyHint:true,destructiveHint:false,idempotentHint:true};

// Reuse the configured transports, request gates and deadlines. The aggregate
// path caps each decoded upstream separately and never follows redirects.
function bounded(upstream=globalThis.fetch) {
  return async (url,options)=>{
    const response=await upstream(url,{...options,redirect:'error'});
    if (!response.ok || incompleteResponse(response)) {
      response.body?.cancel().catch(()=>{});
      throw new ProviderError(response, response.ok ? 'unavailable' : 'http');
    }
    if (!response.body) throw Error('No response body');
    const chunks=[];
    let size=0;
    for await (const chunk of response.body) {
      size+=chunk.byteLength;
      if (size>2*1024*1024) throw Error('Upstream response too large');
      chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks), {status:response.status,headers:response.headers});
  };
}

function sourceMap(config) {
  const guarded={...config,fetch:bounded(config.fetch),[originalFetch]:config.fetch ?? globalThis.fetch};
  return new Map([...providerTools(guarded),...platformTools(guarded)]
    .filter(t=>keys.has(t.name)).map(t=>[keys.get(t.name),t]));
}

async function readSource(tool,provider,query,limit) {
  const info={provider,status:'error',count:0};
  try {
    const args=provider==='platform' ? {q:query,page_size:limit} : {query,limit};
    const result=await tool.handler(args);
    const data=result.structuredContent;
    if (result.isError || !Array.isArray(data?.items)) return {info,rows:[]};
    const rows=data.items.slice(0,limit).map(item=>record(item,provider)).filter(Boolean);
    info.count=rows.length;
    info.status=rows.length ? 'success' : data.items.length ? 'unusable' : 'empty';
    // Metadata here must come from a bundled adapter. A configured platform
    // can supply arbitrary JSON outside its item list.
    if (provider!=='platform') {
      if (data.termsNote) info.termsNote=data.termsNote;
      if (data.attribution) info.attribution=data.attribution;
    }
    return {info,rows};
  } catch (e) {
    if (e instanceof ProviderError && Number.isSafeInteger(e.retry)) info.retrySeconds=e.retry;
    return {info,rows:[]};
  }
}

function searchTool(available) {
  return {
    name:'citewire.search',title:'Search selected sources',
    description:'Search up to four explicitly named enabled sources. Group duplicate records by DOI or URL. Each selected source receives the query. Check sources for failures and attribution. Ask the user to confirm any alternative before submitting a new search.',
    annotations:{...readOnly,openWorldHint:true},
    inputSchema:{type:'object',additionalProperties:false,required:['query','sources'],properties:{
      query:{type:'string',minLength:1,maxLength:240},
      sources:{type:'array',items:{type:'string',enum:[...available.keys()]},minItems:1,maxItems:4,uniqueItems:true},
      limit:{type:'integer',minimum:1,maximum:25,default:10}
    }},
    async handler(args) {
      const {query,sources,limit=10}=args;
      if (Object.keys(args).some(k=>!['query','sources','limit'].includes(k)) ||
          !text(query,240) || !Number.isInteger(limit) || limit<1 || limit>25 ||
          !Array.isArray(sources) || !sources.length || sources.length>4 ||
          new Set(sources).size!==sources.length || sources.some(s=>!available.has(s)))
        return toolError('Choose a query of 1–240 characters, 1–4 distinct enabled sources and a limit of 1–25.');
      const groups=await Promise.all(sources.map(s=>readSource(available.get(s),s,query.trim(),limit)));
      const stats=groups.map(g=>g.info);
      const failed=stats.filter(s=>['error','unusable'].includes(s.status));
      const details={sources:stats};
      if (failed.length) {
        // Use registered source IDs only. Never forward a query during recovery.
        const alternatives=[...available.keys()].filter(id=>!sources.includes(id));
        if (alternatives.length) details.recovery={
          alternatives,requiresUserConfirmation:true,
          instructions:'Ask the user to confirm a source before sending the query in a new search.'
        };
      }
      if (failed.length===stats.length) {
        const wait=Math.max(...failed.map(s=>s.retrySeconds ?? 0));
        let message='No source returned a usable response.';
        if (wait) message+=' Retry after '+wait+' seconds.';
        if (details.recovery) {
          message+=' Other enabled sources include '+details.recovery.alternatives.join(', ')+'. '+details.recovery.instructions;
        }
        return {...toolError(message),structuredContent:details};
      }
      const items=mergeRecords(groups.map(g=>g.rows),limit);
      return toolJson({count:items.length,items,...details,partial:failed.length>0,
        rights:'Metadata and links only. Check publisher terms before reuse.'});
    }
  };
}

const exportTool={
  name:'citewire.export',title:'Export citations',
  description:'Format linked research records locally as Markdown, BibTeX, RIS or an APA-style draft. Pass items from citewire.search. Formatting does not verify references.',
  annotations:{...readOnly,openWorldHint:false},
  inputSchema:{type:'object',additionalProperties:false,required:['format','items'],properties:{
    format:{type:'string',enum:formats},items:{type:'array',minItems:1,maxItems:25,
      items:{type:'object',required:['title','url'],properties:{
        title:{type:'string'},url:{type:'string'},year:{type:['integer','null']},doi:{type:['string','null']},
        authors:{type:'array',items:{type:'string'}},venue:{type:['string','null']}
      }}}
  }},
  async handler(args) {
    try {
      if(Object.keys(args).some(k=>!['format','items'].includes(k))) throw Error();
      return toolJson(exportCitations(args.items,args.format));
    } catch { return toolError('Provide a supported format and 1–25 records with a title and HTTP(S) source link.'); }
  }
};

export function researchTools(config) {
  const available=sourceMap(config);
  const tools=available.size ? [searchTool(available),exportTool] : [];
  const verify=verifyTool(config);
  if (verify) tools.push(verify);
  return tools;
}
