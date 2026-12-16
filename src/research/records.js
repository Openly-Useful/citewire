// Keep transport and citation records free of response bodies and markup.
export function text(value, max=500) {
  return typeof value === 'string' && value.length <= max &&
    !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value) ? value.trim() : '';
}

export function httpLink(value) {
  if (!text(value,2048) || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return '';
  try {
    const url=new URL(value);
    return url.href.length<=2048 && url.hostname && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function cleanDOI(input) {
  // Validate before case folding. Dot segments change the DOI resolver path.
  if (typeof input!=='string' || /[^ -~]/.test(input)) return '';
  const value=text(input,300).toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/,'');
  if (value.split('/').some(part=>part==='.' || part==='..')) return '';
  return /^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/.test(value) ? value : '';
}

export function canonicalKey(link) {
  const url=new URL(link);
  // Never discard article IDs, language or edition parameters.
  url.hash='';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid|mc_eid|mc_cid)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function yearOf(value) {
  const found=/^([12]\d{3})(?:$|[-/])/.exec(String(value ?? ''));
  return found ? Number(found[1]) : null;
}

export function record(item, provider) {
  if (!item || typeof item!=='object') return null;
  const title=text(item.title,1000).replace(/<\/?(?:em|i|strong|b)>/gi,'').trim();
  const upstream=[item.url,item.URL,item.canonical_url,item.original_url,item.id,item.open_access]
    .map(httpLink).find(Boolean);
  const doi=cleanDOI(item.DOI || item.doi || upstream);
  const url=doi ? 'https://doi.org/'+doi : upstream;
  if (!title || !url) return null;
  const names=Array.isArray(item.authors) ? item.authors : text(item.authorString,2000) ?
    item.authorString.split(/,\s+/) : [item.author || item.user];
  const authors=names.slice(0,100).map(n=>text(n,200)).filter(Boolean);
  const date=item.publication_date ?? item.published_at ?? item.published ?? item.pubYear ?? item.year;
  const year=yearOf(date);
  const venue=text(item.journalTitle || item.container || item.venue || item.domain || item.publisher,300);
  // GDELT's observation time is not a publication date.
  const observed=text(item.seendate,32);
  return {title,url,doi:doi||null,year,authors,venue:venue||null,
    ...(observed ? {observed}:{}),
    sources:[{provider,url:upstream||url}]};
}

// Round-robin in caller order. Only a DOI or an equivalent canonical URL
// establishes identity. Similar titles by themselves are not evidence.
export function mergeRecords(groups, limit) {
  // Resolve all URL aliases first, including links discovered by a later
  // provider. A shared URL with conflicting DOIs cannot identify a DOI-less row.
  const alias=new Map();
  const ordered=[];
  const depth=Math.max(0,...groups.map(g=>g.length));
  for (let i=0;i<depth;i++) {
    for (const group of groups) {
      const row=group[i];
      if (!row) continue;
      const link=canonicalKey(row.sources[0].url);
      ordered.push({row,link});
      if (row.doi) {
        const conflict=alias.has(link) && alias.get(link)!==row.doi;
        alias.set(link,conflict ? null : row.doi);
      }
    }
  }
  const entries=new Map();
  for (const {row,link} of ordered) {
    const key=row.doi || alias.get(link) || link;
    const match=entries.get(key);
    if (!match) {
      entries.set(key,row);
      continue;
    }
    const source=row.sources[0];
    if (row.doi) {
      match.doi=row.doi;
      match.url=row.url;
    }
    if (!match.sources.some(s=>s.provider===source.provider)) match.sources.push(source);
    match.venue ??= row.venue;
    match.year ??= row.year;
    if (!match.authors.length) match.authors=row.authors;
  }
  return [...entries.values()].slice(0,limit);
}
