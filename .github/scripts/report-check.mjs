// Read only aggregate data. No metrics, request bodies or exception details
// leave this process. Even an unexpected upstream response must stay private.
import {pathToFileURL} from 'node:url';

const day = 86400000;
const date = t => new Date(t).toISOString().slice(0,10);
function requireValid(condition) {
  if (!condition) throw Error('Unverified report');
}
const count = n => Number.isSafeInteger(n) && n>=0;

function repeatRate(row,end) {
  requireValid(row.end===end && row.days===7 &&
    [row.covered,row.missing,row.partial].every(count) &&
    row.covered+row.missing+row.partial===7);
  if (row.covered!==7) return null;
  const {repeatResearch, researchInstallations, researchCalls, calls, searches, searchSuccess} = row;
  requireValid([repeatResearch,researchInstallations,researchCalls,calls,searches,searchSuccess].every(count)
    && repeatResearch<=researchInstallations && researchInstallations<=researchCalls
    && researchCalls<=calls && searchSuccess<=searches);
  return researchInstallations ? repeatResearch/researchInstallations : null;
}

export function compareWindows(report,end) {
  requireValid(report.end===end && report.reach.unavailable!==true &&
    Array.isArray(report.reach.failed) && report.reach.failed.length===0);
  for (const row of [report.reach.current,report.reach.previous,report.reach.month]) {
    requireValid([row.homepage,row.downloads,row.categorized].every(n=>n===null || count(n)));
    if (row.categorized!==null) requireValid(count(row.homepage) && row.categorized<=row.homepage);
    if (row.bots) {
      const {ai,other,unclassified}=row.bots;
      requireValid([ai,other,unclassified].every(count) && ai+other+unclassified===row.homepage);
    }
  }
  const current = repeatRate(report.current,end);
  const previous = repeatRate(report.previous,date(Date.parse(end)-7*day));
  return {current,previous,delta:current===null || previous===null ? null : current-previous};
}

export async function verifyReport({key,now=Date.now(),request=fetch}) {
  requireValid(typeof key==='string' && key.trim());
  const read = async (path,authenticated=false)=>{
    const headers = authenticated ? {authorization:'Basic '+Buffer.from('owner:'+key.trim()).toString('base64')} : {};
    const r = await request('https://citewire.org'+path,{headers,redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(12000)});
    requireValid(!r.redirected && r.status===(authenticated?200:401)
      && r.headers.get('cache-control')?.split(',').some(v=>v.trim().toLowerCase()==='no-store'));
    if (!authenticated) return r.body?.cancel();
    const parts = [];
    let size=0;
    for await (const part of r.body) {
      size+=part.byteLength;
      requireValid(size<=2*1024*1024);
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  };
  for (const path of ['/weekly','/weekly.json','/api/status']) await read(path);
  const report = await read('/weekly.json',true);
  const end = date(now-day);
  compareWindows(report,end);
  const {traffic,npm}=report.reach.through;
  // The first partial day cannot have a completed 24-hour website sample.
  const launch = report.since===end && report.current.partial===1 && traffic===date(now-2*day);
  requireValid((traffic===end || launch) && npm===end);
  const status = await read('/api/status',true);
  requireValid(status.mode==='production' && status.day===date(now) &&
    status.homepage?.limited===false && ['full','partial'].includes(status.sample));
  const monday = date(now-day-((new Date(now-day).getUTCDay()+6)%7)*day);
  if (monday!==end) compareWindows(await read('/weekly.json?end='+monday,true),monday);
  return true;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    await verifyReport({key:process.env.REPORT_PASSWORD});
    console.log('Protected report checks passed.');
  } catch {
    console.error('Protected report check requires attention.');
    process.exitCode=1;
  }
}
