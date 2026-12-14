import { readFileSync } from 'node:fs';
import { waitUntil } from '@vercel/functions';
import * as store from '@vercel/blob';
import { classify } from '../../apps/insights/dashboard/agent.js';
import { openHostedLedger } from '../ledger.mjs';

const page=readFileSync(new URL('../generated/home.html',import.meta.url));
let ledger, minute, writes;
function count(bucket) {
  const now=new Date();
  const next=Math.floor(+now / 60000);
  if(minute!==next){ minute=next; writes=0; }
  ledger??=openHostedLedger({store,secret:process.env.CITEWIRE_ID_KEY,clock:()=>new Date(),prefix:'homepage'});
  if(++writes>120)return writes===121?ledger.observe(now,true):Promise.resolve();
  return ledger.countRequest(bucket).catch(()=>ledger.observe(now,true));
}

export const config={api:{bodyParser:false}};
export default function home(req,res){
  if(!['GET','HEAD'].includes(req.method)){
    res.setHeader('Allow','GET, HEAD');
    res.statusCode=405;
    return res.end();
  }
  res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'");
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.statusCode=200;
  if(req.method==='HEAD')return res.end();
  // No client instrumentation, user ID, address, referrer or header is
  // sent to storage. Only one of three aggregate counters can change.
  if(process.env.VERCEL_ENV==='production' && req.headers.host==='citewire.org' &&
     (req.url.split('?')[0]==='/' || new URLSearchParams(req.url.split('?')[1]).get('cwRoot')==='1')){
    const category=classify(req.headers['user-agent']??'');
    waitUntil(Promise.resolve().then(()=>count(category)).catch(()=>{
      console.warn('Homepage count unavailable');
    }));
  }
  return res.end(page);
}
