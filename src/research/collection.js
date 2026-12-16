// Local collections contain bibliographic fields only. Never copy a search
// envelope, configuration, query, abstract or imported verification assertion.
import {isDeepStrictEqual} from 'node:util';
import {canonicalKey, cleanDOI, httpLink, text} from './records.js';

const schema='citewire.collection.v1';
const limit=1000;
const object=v=>v!==null && typeof v==='object' && !Array.isArray(v);
function requireValid(condition) {
  if (!condition) throw Object.assign(new Error('Invalid collection data'),{code:'EINVAL'});
}
function field(value,max) {
  const result=text(value,max);
  requireValid(result);
  return result;
}
function source(input) {
  requireValid(object(input));
  const provider=field(input.provider,64), url=httpLink(input.url);
  requireValid(/^[a-z0-9][a-z0-9_.-]*$/i.test(provider) && url);
  return {provider,url};
}
function distinctSources(sources) {
  const unique=new Map(sources.map(s=>[s.provider+' '+s.url,s]));
  requireValid(unique.size>0 && unique.size<=64);
  return [...unique.values()];
}

function resolverDOI(link) {
  const url=new URL(link);
  if(!['doi.org','dx.doi.org'].includes(url.hostname.replace(/\.$/,'')))return null;
  let path;
  try{path=decodeURIComponent(url.pathname.slice(1));}catch{requireValid(false);}
  const doi=cleanDOI(path);
  requireValid(doi && doi===path.toLowerCase());
  return doi;
}

function citation(input) {
  requireValid(object(input));
  const title=field(input.title,1000);
  const doiField=input.doi==null ? null : cleanDOI(input.doi);
  requireValid(input.doi==null || doiField);
  const url=input.url==null && doiField ? 'https://doi.org/'+doiField : httpLink(input.url);
  requireValid(url);
  const year=input.year??null;
  requireValid(year===null || (Number.isInteger(year)&&year>=1000&&year<=2999));
  const authors=input.authors??[];
  requireValid(Array.isArray(authors)&&authors.length<=100);
  const venue=input.venue==null?null:field(input.venue,300);
  const sources=input.sources??[{provider:input.provider??'manual',url}];
  requireValid(Array.isArray(sources)&&sources.length>0&&sources.length<=64);
  const links=distinctSources(sources.map(source));
  const alternate=input.alternateUrls??[];
  requireValid(Array.isArray(alternate)&&alternate.length<=64);
  const alternateUrls=[...new Set(alternate.map(httpLink))];
  requireValid(alternateUrls.every(Boolean));
  const urls=[url,...links.map(s=>s.url),...alternateUrls];
  const ids=new Set([doiField,...urls.map(resolverDOI)].filter(Boolean));
  requireValid(ids.size<=1);
  const doi=ids.values().next().value??null;
  return {title,url,doi,year,authors:authors.map(a=>field(a,200)),venue,
    ...(alternateUrls.length?{alternateUrls}:{}),
    ...(input.observed==null?{}:{observed:field(input.observed,32)}),sources:links};
}

export function emptyCollection() {
  return {schema,nextId:1,items:[]};
}

function timestamp(value) {
  requireValid(typeof value==='string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString()===value);
  return value;
}

function verification(data,doi) {
  requireValid(object(data) && doi && data.requestedDOI===doi && data.provider==='Crossref');
  const {status,checked=[],missing=[],mismatches=[]}=data;
  requireValid(['metadata_match','mismatch','incomplete','not_found'].includes(status));
  for(const fields of [checked,missing,mismatches]){
    requireValid(Array.isArray(fields) && fields.length<=4 &&
      fields.every(f=>['doi','title','year','firstAuthor'].includes(f)) &&
      new Set(fields).size===fields.length);
  }
  requireValid(status==='not_found' || (checked.includes('doi') && checked.includes('title')));
  requireValid((status==='mismatch')===!!mismatches.length);
  requireValid(status!=='metadata_match' || !missing.length);
  return {provider:'Crossref',requestedDOI:doi,status,checked,missing,mismatches,
    ...(checked.includes('firstAuthor')?{suppliedFirstAuthor:field(data.suppliedFirstAuthor,200)}:{}),
    checkedAt:timestamp(data.checkedAt)};
}

export function validateCollection(doc) {
  requireValid(object(doc) && doc.schema===schema && Object.keys(doc).length===3 &&
    Number.isSafeInteger(doc.nextId) && doc.nextId>0 && Array.isArray(doc.items) && doc.items.length<=limit);
  let last=0;
  for(const item of doc.items){
    const record=citation(item);
    requireValid(Number.isSafeInteger(item.id) && item.id>last && item.id<doc.nextId);
    last=item.id;
    const expected={...record,id:item.id,addedAt:timestamp(item.addedAt)};
    if(Object.hasOwn(item,'verification'))expected.verification=verification(item.verification,record.doi);
    requireValid(isDeepStrictEqual(item,expected));
  }
  return doc;
}

// An ambiguous shared URL never joins two distinct DOIs. Build the alias
// map from the whole batch before considering DOI-less rows.
function links(row) {
  return [...new Set([row.url,...row.sources.map(s=>s.url),...(row.alternateUrls??[])].map(canonicalKey))];
}
function merge(existing,next) {
  existing.sources=distinctSources([...existing.sources,...next.sources]);
  const primary=new Set([existing.url,...existing.sources.map(s=>s.url)]);
  const aliases=new Set([...(existing.alternateUrls??[]),next.url,...(next.alternateUrls??[])]);
  const alternateUrls=[...aliases].filter(url=>!primary.has(url));
  if(alternateUrls.length)existing.alternateUrls=alternateUrls;
  else delete existing.alternateUrls;
  if(!existing.doi && next.doi)existing.doi=next.doi;
  if(existing.year===null && next.year!==null){
    existing.year=next.year;
    delete existing.verification;
  }
  if(!existing.authors.length)existing.authors=next.authors;
  existing.venue??=next.venue;
  if(next.observed && !existing.observed)existing.observed=next.observed;
}

export function addRecords(doc,input,selection) {
  validateCollection(doc);
  const data=input?.result?.structuredContent??input?.structuredContent??input;
  let rows=Array.isArray(data)?data:data?.items??[data];
  requireValid(Array.isArray(rows) && rows.length>0 && rows.length<=limit);
  if(selection!==undefined){
    requireValid(/^[1-9]\d*(,[1-9]\d*)*$/.test(selection));
    const numbers=selection.split(',').map(Number);
    requireValid(numbers.length<=rows.length && new Set(numbers).size===numbers.length);
    rows=numbers.map(n=>rows[n-1]);
  }
  const incoming=rows.map(citation);
  const aliases=new Map();
  for(const r of [...doc.items,...incoming]){
    if(!r.doi)continue;
    for(const key of links(r))aliases.set(key,aliases.has(key)&&aliases.get(key)!==r.doi?null:r.doi);
  }
  const byDoi=new Map(),byUrl=new Map();
  function index(row){
    if(row.doi)byDoi.set(row.doi,row);
    for(const key of links(row)){
      if(row.doi && aliases.get(key)!==row.doi)continue;
      byUrl.set(key,row);
    }
  }
  doc.items.forEach(index);
  for(const row of incoming){
    const keys=links(row);
    const ids=new Set(keys.map(k=>aliases.get(k)).filter(Boolean));
    const doi=row.doi || (ids.size===1?[...ids][0]:null);
    const match=byDoi.get(doi) || keys
      .filter(k=>!doi || aliases.get(k)!==null)
      .map(k=>byUrl.get(k)).find(old=>old && (!old.doi || old.doi===doi));
    if(match){
      merge(match,row);
      index(match);
    }else{
      requireValid(doc.items.length<limit);
      const added={...row,id:doc.nextId++,addedAt:new Date().toISOString()};
      doc.items.push(added);
      index(added);
    }
  }
  return validateCollection(doc);
}

export function findRecord(doc,id) {
  const item=validateCollection(doc).items.find(i=>String(i.id)===id);
  if(!item)throw Object.assign(new Error('No matching record'),{code:'ENORECORD'});
  return item;
}

export function applyVerification(doc,original,result) {
  const item=findRecord(doc,String(original.id));
  if(!isDeepStrictEqual(item,original))throw Object.assign(new Error('Changed record'),{code:'ESTALE'});
  item.verification=verification({...result,checkedAt:new Date().toISOString()},item.doi);
  return validateCollection(doc);
}
