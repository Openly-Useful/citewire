import { classify } from '../apps/insights/dashboard/agent.js';
import { validateFeed } from '../apps/insights/dashboard/reach.js';
import { shift } from '../apps/insights/ledger.js';

function ensure(value) {
  if (!value) throw Error('Incomplete distribution response');
}

// Aggregate in memory. The only values saved are dates and integer counts.
export function summarize(verified, agents, start, today) {
  const rows=new Map();
  function each(points, group, add) {
    const seen=new Set();
    for(const p of points) {
      const day=p.timestamp?.slice(0,10);
      const count=p.vercel_request_count_count;
      const label=p[group];
      ensure(typeof label==='string' && label.length<=16384 && day>=start && day<today &&
        p.timestamp===day+'T00:00:00.000Z' && Number.isSafeInteger(count) && count>=0);
      const key=day+'/'+label;
      ensure(!seen.has(key));
      seen.add(key);
      add(day,label,count);
    }
  }
  each(verified,'botVerified',(day,label,count)=>{
    const r=rows.get(day)??{day,homepage:0,categorized:0};
    r.homepage+=count;
    if(label==='pass')r.categorized+=count;
    rows.set(day,r);
  });
  ensure(rows.size>0);
  each(agents,'clientUserAgent',(day,agent,count)=>{
    const row=rows.get(day);
    if(!row)return;
    row.bots??={ai:0,other:0,unclassified:0};
    row.bots[classify(agent)]+=count;
  });
  for(const row of rows.values()) {
    if(row.bots && Object.values(row.bots).reduce((a,b)=>a+b,0)!==row.homepage)delete row.bots;
  }
  return validateFeed('traffic',[...rows.values()].sort((a,b)=>a.day.localeCompare(b.day)));
}

export async function refreshDownloads(ledger,today,request=fetch) {
  const start=shift(today,-89), end=shift(today,-1);
  const current=await ledger.feed('npm');
  if(current.at(-1)?.day===end)return current;
  const url='https://api.npmjs.org/downloads/range/'+start+':'+end+'/citewire';
  const response=await request(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('npm downloads unavailable');
  }
  const result=await response.json();
  ensure(result.package==='citewire' && result.start===start && result.end===end);
  const rows=validateFeed('npm',result.downloads);
  ensure(rows.length>0 && rows.every(row=>row.day>=start && row.day<=end));
  await ledger.saveFeed('npm',rows);
  return rows;
}
