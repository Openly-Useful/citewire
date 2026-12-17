// Reuse the existing maintenance ticks. No public request chooses a workflow,
// revision, date, callback URL or GitHub input. The key never leaves this host.
import {createHmac} from 'node:crypto';
import {installationToken} from './github-app.mjs';

const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const base='https://api.github.com/repos/Openly-Useful/citewire/actions/workflows/';
const hmac=(key,value)=>createHmac('sha256',key).update(value).digest('hex');
const workflows={'operations':454248379,'verify-schedule':455878285};
const options={access:'private',addRandomSuffix:false,contentType:'application/json',ttlDays:3};

async function claim(store,path,now){
  const old=await store.get(path,{access:'private',useCache:false,headers:{'accept-encoding':'identity'}});
  if(old!==null){
    if(old.statusCode!==200 || !old.blob?.etag || old.blob.size>256)throw Error();
    const record=await new Response(old.stream).json();
    if(!Number.isSafeInteger(record.at) || !['accepted','pending'].includes(record.state))throw Error();
    if(record.state==='accepted')return {accepted:record.at};
    if(+now-record.at<14*60000)return null;
  }
  // Atomic create or compare-and-swap. Never dispatch following an uncertain write.
  const result=await store.put(path,JSON.stringify({state:'pending',at:+now}),
    {...options,...(old ? {ifMatch:old.blob.etag} : {allowOverwrite:false})});
  if(!result?.etag)throw Error();
  return {etag:result.etag};
}

export async function runClock({now,env,store,upstream,mode='daily'}){
  const app=env.CITEWIRE_DISPATCH_APP;
  if(env.VERCEL_ENV!=='production' ||
     (app===undefined && (mode==='app-check' || !env.CITEWIRE_DISPATCH_TOKEN)))return 'disabled';
  try{
    const [day,local]=eastern.format(now).split(' ');
    const [hour,min]=local.split(':').map(Number);
    const minute=hour*60+min;
    if(!['daily','rehearsal','app-check'].includes(mode) || !/^\d{4}-\d\d-\d\d$/.test(day) ||
       !Number.isInteger(minute) || !/^[0-9a-f]{64}$/.test(env.CRON_SECRET))throw Error();
    // First eligible tick at 09:30 ET. Hourly catch-up after 11:45.
    if(mode==='daily' && (minute<570 || minute>=1380 || (hour>=11 && min<45)))return 'idle';
    const token=app===undefined ? env.CITEWIRE_DISPATCH_TOKEN : await installationToken(app,now,upstream);
    const headers={authorization:'Bearer '+token,
      accept:'application/vnd.github+json','user-agent':'citewire-operations'};
    const read=async name=>{
      const query=new URLSearchParams({branch:'main',per_page:'100',created:'>='+day});
      const r=await upstream(base+name+'.yml/runs?'+query,{headers,redirect:'error',
        cache:'no-store',signal:AbortSignal.timeout(4500)});
      if(r.status!==200)throw Error();
      const {workflow_runs:rows,total_count:count}=await r.json();
      if(!Array.isArray(rows)||rows.length!==count||count>100)throw Error();
      const title='CiteWire '+(name==='operations'?'':'verify ')+mode+' '+day;
      const matches=rows.filter(row=>{
        if(row.workflow_id!==workflows[name] || row.head_branch!=='main' ||
            !Number.isSafeInteger(row.id) || !Number.isFinite(Date.parse(row.created_at)))throw Error();
        return eastern.format(new Date(row.created_at)).startsWith(day+' ') &&
          ((mode==='daily' && row.event==='schedule') ||
          (row.event==='workflow_dispatch' && row.display_title===title));
      });
      if(matches.length>1)throw Error();
      return matches[0];
    };
    const send=async name=>{
      const path='clock/v1/'+day+'/'+mode+'-'+name+'.json';
      const {etag,accepted}=await claim(store,path,now)??{};
      if(!etag){
        if(name==='operations' && mode==='daily' && minute>=705 && +now-accepted>=90*60000)
          return 'missing-after-acceptance';
        return 'reserved';
      }
      const inputs={mode,day};
      if(name==='operations')inputs.proof=hmac(hmac(env.CRON_SECRET,'citewire-clock-v1'),mode+'|'+day);
      const res=await upstream(base+name+'.yml/dispatches',{method:'POST',
        headers:{...headers,'content-type':'application/json'},redirect:'error',
        signal:AbortSignal.timeout(5500),body:JSON.stringify({ref:'main',inputs})});
      await res.body?.cancel().catch(()=>{});
      if(![200,204].includes(res.status))throw Error();
      await store.put(path,JSON.stringify({state:'accepted',at:+now}),{...options,ifMatch:etag});
      return 'sent-'+name;
    };
    const prior=await read('operations');
    if(mode==='app-check'){
      await read('verify-schedule');
      return 'app-ready';
    }
    if(!prior){
      const result=await send('operations');
      if(result!=='missing-after-acceptance')return result;
    }else{
      if(mode==='daily' && minute<705)return 'observed';
      if(prior.status!=='completed' && +now-Date.parse(prior.created_at)<90*60000)return 'running';
    }
    // Missing or stalled receipts must surface in the independent audit.
    // A missing receipt alone never authorizes a second model request.
    if(await read('verify-schedule'))return 'verified-dispatch-seen';
    return await send('verify-schedule');
  }catch{return 'uncertain';}
}
