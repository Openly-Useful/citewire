import {toolJson,toolError} from '../src/core/rpc.js';
import {citewireUserAgent} from '../src/providers/util.js';
import {retrySeconds} from '../src/provider-error.js';
import {cleanDOI,text} from '../src/research/records.js';

function folded(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
}

function check(claim,work,doi) {
  const actual=cleanDOI(work?.DOI);
  if (!actual) return toolError('Crossref returned incomplete DOI metadata.');
  const dates=work.published?.['date-parts'];
  const year=Array.isArray(dates) && Array.isArray(dates[0]) ? dates[0][0] : null;
  const metadata={
    doi:actual, title:(Array.isArray(work.title) && text(work.title[0],1000)) || null,
    firstAuthor:(Array.isArray(work.author) && text(work.author[0]?.family,200)) || null,
    year:Number.isInteger(year) && year>=1000 && year<=2999 ? year : null
  };
  const mismatches=[],missing=[];
  if (doi!==actual) mismatches.push('doi');
  const fields=['title','firstAuthor','year'].filter(k=>Object.hasOwn(claim,k));
  for (const key of fields) {
    if (metadata[key]===null) missing.push(key);
    else if (folded(String(metadata[key]))!==folded(String(claim[key]))) mismatches.push(key);
  }
  const status=mismatches.length ? 'mismatch' : missing.length ? 'incomplete'
    : fields.length ? 'metadata_match' : 'doi_found';
  return toolJson({status,requestedDOI:doi,metadata,mismatches,missing,
    checked:['doi',...fields],provider:'Crossref',url:'https://doi.org/'+actual,
    scope:'Bibliographic comparison only. Does not assess claims, article quality or retraction status.'});
}

export function verifyTool(config) {
  const entry=config.providers?.crossref;
  const contact=entry?.mailto;
  if (entry?.enabled!==true || typeof contact!=='string' || contact.length>254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) return null;
  const send=config.fetch || globalThis.fetch;
  let until=0, busy=false;
  const retry=()=>toolError('Crossref is busy. Please retry after '+Math.max(1,Math.ceil((until-Date.now())/1000))+' seconds.');
  return {
    name:'citewire.verify',title:'Compare a DOI with Crossref',
    description:'Send the DOI and configured operator contact to Crossref. Compare a title, publication year or first author family name locally. A missing record is inconclusive.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true},
    inputSchema:{type:'object',additionalProperties:false,required:['doi'],properties:{
      doi:{type:'string'},title:{type:'string',maxLength:1000},firstAuthor:{type:'string',maxLength:200},
      year:{type:'integer',minimum:1000,maximum:2999}
    }},
    async handler(args) {
      const doi=cleanDOI(args.doi);
      if (!doi || Object.keys(args).some(k=>!['doi','title','year','firstAuthor'].includes(k)) ||
          ('title' in args && !text(args.title,1000)) || ('firstAuthor' in args && !text(args.firstAuthor,200)) ||
          ('year' in args && (!Number.isInteger(args.year) || args.year<1000 || args.year>2999))) {
        return toolError('Supply a DOI, with optional title, year and firstAuthor.');
      }
      if (busy || Date.now()<until) return retry();
      busy=true;
      try {
        const endpoint=new URL('https://api.crossref.org/works/'+encodeURIComponent(doi));
        endpoint.searchParams.set('mailto',contact);
        const res=await send(endpoint.href,{signal:AbortSignal.timeout(7000),redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
          headers:{'User-Agent':citewireUserAgent(contact),Accept:'application/json'}});
        if (!res.ok) {
          await res.body?.cancel().catch(()=>{});
          if (res.status===404) return toolJson({status:'not_found',provider:'Crossref',requestedDOI:doi,
            scope:'Crossref has no matching record. This does not establish that the reference is fabricated.'});
          const hold=retrySeconds(res.headers?.get('retry-after'));
          if (hold!==null || res.status===429) {
            until=Date.now()+1000*Math.max(1,hold??60);
            return retry();
          }
          return toolError('Crossref lookup unavailable.');
        }
        // A pending job or a partial response may contain convincing but
        // provisional metadata. Require the final JSON work response.
        const media=res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (res.status!==200 || !['application/json','application/vnd.crossref-api-message+json'].includes(media)) {
          await res.body?.cancel().catch(()=>{});
          return toolError('Crossref lookup unavailable.');
        }
        const chunks=[];
        let size=0;
        for await(const chunk of res.body) {
          size+=chunk.byteLength;
          if (size>1048576) return toolError('Crossref record exceeds the response limit.');
          chunks.push(chunk);
        }
        const json=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!json || typeof json!=='object' || Array.isArray(json) ||
            (Object.hasOwn(json,'status') && json.status!=='ok') ||
            (Object.hasOwn(json,'message-type') && json['message-type']!=='work')) {
          return toolError('Crossref lookup unavailable.');
        }
        return check(args,json.message,doi);
      } catch {
        return toolError('Crossref lookup unavailable.');
      } finally { busy=false; }
    }
  };
}
