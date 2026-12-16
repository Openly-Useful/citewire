import { cleanDOI, httpLink, text } from './records.js';

export const formats=Object.freeze(['markdown','bibtex','ris','apa']);

function validate(item) {
  const title=text(item?.title,1000);
  const doi=cleanDOI(item?.doi);
  const url=httpLink(item?.url);
  if(!title || !url || item.doi && !doi) throw new Error('Invalid reference');
  const year=item.year ?? null;
  const authors=item.authors ?? [];
  const venue=item.venue ?? '';
  if (year!==null && (!Number.isInteger(year) || year<1000 || year>2999) ||
      !Array.isArray(authors) || authors.length>100 || authors.some(a=>!text(a,200)) ||
      typeof venue!=='string' || (venue && !text(venue,300))) throw new Error('Invalid metadata');
  return {title,doi,url,year,authors,venue};
}

function markdown(value) {
  return value.replace(/[\\[\]<>*_~|!&#\x60]/g,'\\$&');
}

function latex(value) {
  return String(value).replace(/[\\{}$%&#_^~]/g, c=>({
    '\\':'\\textbackslash{}', '^':'\\textasciicircum{}', '~':'\\textasciitilde{}'
  })[c] ?? ('\\'+c));
}

function formatOne({title,doi,url,year,authors,venue},i,format) {
  const byline=authors.join(', ');
  switch (format) {
    case 'markdown':
      return ['['+markdown(title)+']('+url.replace(/[()]/g,c=>c==='('?'%28':'%29')+')',
        markdown(byline),markdown(venue),year].filter(Boolean).join(' · ');
    case 'bibtex': {
      const fields={title,author:authors.join(' and '),year,howpublished:venue,doi,url};
      const body=Object.entries(fields).filter(([,v])=>v).map(([k,v])=>'  '+k+' = {'+latex(v)+'}');
      return '@misc{cw'+(i+1)+',\n'+body.join(',\n')+'\n}';
    }
    case 'ris':
      return ['TY  - GEN','TI  - '+title,...authors.map(a=>'AU  - '+a),year && 'PY  - '+year,
        venue && 'T2  - '+venue,doi && 'DO  - '+doi,'UR  - '+url,'ER  -'].filter(Boolean).join('\r\n');
    case 'apa': {
      // A plain-text draft: never guess missing author surnames, volumes or pages.
      const names=authors.length<2 ? byline : authors.slice(0,-1).join(', ')+' & '+authors.at(-1);
      const fullStop=s=>/[.?!]$/.test(s) ? s : s+'.';
      const date='('+(year || 'n.d.')+').';
      return [names ? fullStop(names) : fullStop(title),date,names && fullStop(title),
        venue && fullStop(venue),doi ? 'https://doi.org/'+doi : url].filter(Boolean).join(' ');
    }
  }
}

export function exportCitations(items,format) {
  if (!formats.includes(format) || !Array.isArray(items) || !items.length || items.length>25)
    throw new Error('Invalid format or number of references');
  return exportCollection(items,format);
}

// Only the local CLI can export a whole collection. Preserve the 25-item MCP limit.
export function exportCollection(items,format) {
  if (!formats.includes(format) || !Array.isArray(items) || !items.length || items.length>1000)
    throw new Error('Invalid collection export');
  const body=items.map((item,i)=>formatOne(validate(item),i,format));
  return {format,count:items.length,text:body.join(format==='ris' ? '\r\n\r\n' : '\n\n'),
    ...(format==='apa' ? {note:'APA-style draft. Check names, dates and publication details against each source.'} : {})};
}
