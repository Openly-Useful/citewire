import {toolJson,toolError} from '../core/rpc.js';
import {citewireUserAgent} from '../providers/util.js';
import {retrySeconds} from '../provider-error.js';
import {cleanDOI,text} from './records.js';

function folded(value) {
  return value.normalize('NFC').toLowerCase().replace(/\s+/gu,' ').trim();
}

// Use only a single unambiguous publication date with a valid year.
function publicationYear(dates) {
  if (!Array.isArray(dates) || dates.length!==1 || !Array.isArray(dates[0])) return null;
  const parts=dates[0];
  if (parts.length<1 || parts.length>3 || !parts.every(Number.isInteger)) return null;
  const [year,month=1,day=1]=parts;
  if (year<1000 || year>2999 || month<1 || month>12 || day<1 ||
      day>new Date(Date.UTC(year,month,0)).getUTCDate()) return null;
  return year;
}

function firstFamily(authors) {
  if (!Array.isArray(authors) || !authors[0]) return null;
  if (Object.hasOwn(authors[0],'sequence') && authors[0].sequence!=='first') return null;
  if (authors.some((a,i)=>i>0 && a?.sequence==='first')) return null;
  return text(authors[0].family,200) || null;
}

function check(claim,work,doi) {
  const actual=cleanDOI(work?.DOI);
  if (!actual) return toolError('Crossref returned incomplete DOI metadata.');
  const metadata={
    doi:actual,
    title:(Array.isArray(work.title) && work.title.length===1 && text(work.title[0],1000)) || null,
    firstAuthor:firstFamily(work.author),
    year:publicationYear(work.published?.['date-parts'])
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

export function verifyTool(config={}) {
  if (!Object.hasOwn(config,'providers') || !Object.hasOwn(config.providers??{},'crossref')) return null;
  const entry=config.providers.crossref;
  if (!entry || !Object.hasOwn(entry,'enabled') || !Object.hasOwn(entry,'mailto')) return null;
  const contact=entry.mailto;
  if (entry.enabled!==true || typeof contact!=='string' || contact.length>254 ||
      !/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(contact)) return null;
  const send=config.fetch || globalThis.fetch;
  let until=0, busy=false;
  const retry=()=>toolError('Crossref is busy. Please retry after '+Math.max(1,Math.ceil((until-Date.now())/1000))+' seconds.');
  return {
    name:'citewire.verify',title:'Compare a DOI with Crossref',
    description:'Send the DOI and configured operator contact to Crossref. Compare a title, publication year or first author family name locally. A missing record is inconclusive.',
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true},
    inputSchema:{type:'object',additionalProperties:false,required:['doi'],properties:{
      doi:{type:'string',maxLength:300},title:{type:'string',maxLength:1000},firstAuthor:{type:'string',maxLength:200},
      year:{type:'integer',minimum:1000,maximum:2999}
    }},
    async handler(args) {
      const doi=args && typeof args==='object' && !Array.isArray(args) && Object.hasOwn(args,'doi') && cleanDOI(args.doi);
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
        if (res.status!==200) {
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
        if (res.headers.has('content-range') || !['application/json','application/vnd.crossref-api-message+json'].includes(media)) {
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
        const json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
        if (!json || typeof json!=='object' || Array.isArray(json) ||
            json.status!=='ok' || json['message-type']!=='work' ||
            !json.message || typeof json.message!=='object' || Array.isArray(json.message) ||
            Object.hasOwn(json.message,'items')) {
          return toolError('Crossref lookup unavailable.');
        }
        return check(args,json.message,doi);
      } catch {
        return toolError('Crossref lookup unavailable.');
      } finally { busy=false; }
    }
  };
}
