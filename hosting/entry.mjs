// Private application runtime, excluded from the Community distribution.
import {timingSafeEqual,randomBytes,createHmac} from 'node:crypto';
import {openHostedLedger} from './ledger.mjs';
import {serve} from '../apps/insights/server.js';
import {distribution} from '../apps/insights/dashboard/reach.js';
import {runClock} from './clock.mjs';
import {refreshDownloads} from './feeds.mjs';
import {dayOf,shift} from '../apps/insights/ledger.js';
import {buildReport} from '../apps/insights/dashboard/report.js';

function same(incoming,expected) {
  const a=Buffer.from(incoming??''),b=Buffer.from(expected);
  return a.length===b.length && timingSafeEqual(a,b);
}

export function createHosted({env,store,clock=()=>new Date(),upstream=globalThis.fetch}) {
  const keys=[env.CITEWIRE_ID_KEY,env.CITEWIRE_REPORT_KEY,env.CRON_SECRET];
  if (new Set(keys).size!==3 || !keys.every(k=>typeof k==='string' && /^[0-9a-f]{64}$/.test(k))) {
    throw Error('Configuration is incomplete');
  }
  const [secret,reportKey,cron]=keys;
  const origin='https://citewire.org';
  const providers=env.CITEWIRE_PLAYGROUND==='europepmc' ? ['europepmc'] : [];
  const ledger=openHostedLedger({store,secret,clock});
  const pages=openHostedLedger({store,secret,clock,prefix:'homepage'});
  const test=openHostedLedger({store,secret,clock,prefix:'smoke'});
  const common={assets:new Map(),origin,reportKey,providers,upstream,clock};
  const live=serve({...common,ledger, loadReach:async report=>{
    const sources=['traffic','npm'];
    const results=await Promise.allSettled(sources.map(source=>ledger.feed(source)));
    const [traffic,npm]=results.map(r=>r.status==='fulfilled'?r.value:[]);
    const failed=sources.filter((_,i)=>results[i].status==='rejected');
    return {...distribution(traffic,npm,report),failed};
  }});
  const checkProvider=async (url,options)=>{
    // A signed synthetic probe can emit only a numeric status and media type.
    // Never log request data, provider response text or authorization.
    try{
      const r=await upstream(url,options);
      if (env.VERCEL==='1') console.info('citewire-synthetic',r.status,r.headers.get('content-type')?.includes('json')?'json':'other');
      return r;
    } catch(e) {
      const reason=['ECONNRESET','ETIMEDOUT','ENOTFOUND','UND_ERR_CONNECT_TIMEOUT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED'].includes(e?.cause?.code)?e.cause.code:e?.name==='AbortError'?'timeout':'unavailable';
      if(env.VERCEL==='1') console.info('citewire-synthetic',reason);
      throw e;
    }
  };
  const verify=serve({...common,upstream:checkProvider,ledger:test});
  const perMinute=new Map([['/api/search',10],['/api/event',40],['/api/usage',90],['/weekly',30],['/weekly.json',30]]);
  let minute=-1, salt, counts;
  function throttled(path,headers) {
    // Short-lived keyed buckets within a single worker only. No network
    // address or bucket key is logged, persisted, or used for analytics.
    if(env.VERCEL!=='1'||!perMinute.has(path)) return false;
    const t=Math.floor(clock().getTime()/60000);
    if(t!==minute){minute=t; salt=randomBytes(32);counts=new Map();}
    const key=createHmac('sha256',salt).update(path+' '+(headers['x-vercel-forwarded-for']??'shared')).digest('hex');
    if(!counts.has(key)&&counts.size>=4096)return true;
    const n=(counts.get(key)??0)+1;
    counts.set(key,n);
    return n>perMinute.get(path);
  }
  return async function run(path,req,res){
    const finish=(code,value)=>{
      res.statusCode=code;
      if(value)res.setHeader('Content-Type','application/json');
      res.end(value?JSON.stringify(value):'');
    };
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('X-Content-Type-Options','nosniff');
    try {
      // Only the authenticated scheduler may use the deployment hostname.
      const maintenance=path==='/api/maintain'||path==='/api/downloads';
      const scheduler=maintenance && env.VERCEL_ENV==='production' &&
        Boolean(env.VERCEL_URL) && req.headers.host===env.VERCEL_URL;
      if(req.headers.host!=='citewire.org'&&!scheduler)return finish(403);
      if(throttled(path,req.headers)){
        res.setHeader('Retry-After','60');
        return finish(429);
      }
      if(maintenance){
        if (req.method!=='GET'||!same(req.headers.authorization,'Bearer '+cron))return finish(401);
        if(path==='/api/downloads'){
          const today=dayOf(clock());
          await refreshDownloads(ledger,today,upstream);
          return finish(204);
        }
        if(req.headers['x-citewire-clock']==='app-check'){
          const result=await runClock({now:clock(),env,store,upstream,mode:'app-check'});
          return finish(result==='app-ready'?200:503,{result});
        }
        const rehearsal=req.headers['x-citewire-clock']==='rehearsal';
        if(rehearsal || (scheduler && req.headers['user-agent']==='vercel-cron/1.0')){
          const result=await runClock({now:clock(),env,store,upstream,mode:rehearsal?'rehearsal':'daily'});
          // Only fixed state names enter logs. A dispatch problem must not
          // prevent the existing aggregate maintenance work.
          if(env.VERCEL==='1' && result!=='idle')console.info('citewire-clock',result);
          if(rehearsal)return finish(['disabled','uncertain'].includes(result)?503:200,{result});
        }
        await ledger.observe(clock());
        await ledger.purge();
        await test.purge();
        await pages.observe(clock());
        await pages.purge();
        // Supply a completed day only after all 24 hourly samples exist.
        const today=dayOf(clock()), yesterday=shift(today,-1);
        const days=await ledger.feed('traffic');
        if(days.at(-1)?.day!==yesterday){
          const row=await pages.completed(yesterday);
          if(row)await ledger.saveFeed('traffic',[row]);
        }
        return finish(204);
      }
      // Only a signed deployment check can access the separate smoke ledger.
      const probe=req.headers['x-citewire-smoke'];
      if(probe!==undefined && !same(probe,cron))return finish(403);
      if(path==='/api/status'){
        if(req.method!=='GET'||!same(req.headers.authorization,'Basic '+Buffer.from('owner:'+reportKey).toString('base64')))return finish(401);
        const today=dayOf(clock());
        const input=await (probe?test:ledger).reportInput(today,today);
        const report=buildReport(input.events,input);
        return finish(200,{day:today,sample:input.coverage[today]??'missing',mode:probe?'smoke':'production',
          today:report.daily.at(-1).calls,reportedResearch:report.daily.at(-1).researchCalls,
          ...(!probe?{homepage:await pages.progress(today)}:{}),
          ...(probe?{events:input.events.reduce((counts,{kind,day})=>{
            if(day===today)counts[kind]=(counts[kind]||0)+1;
            return counts;
          },{})}:{})});
      }
      const q=req.url.indexOf('?');
      req.url=path+(q<0?'':req.url.slice(q));
      await (probe?verify:live)(req,res);
    }catch {
      if(!res.headersSent)finish(503);
      else if(!res.writableEnded)res.end();
    }
  };
}
