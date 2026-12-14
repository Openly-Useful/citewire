// Optional, single-process origin for the public site and private weekly report.
// Run on loopback behind TLS. Never serve the working directory or trust proxy
// identity headers. The static site and Community package do not depend on it.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { openLedger, dayOf, shift } from './ledger.js';
import { choices } from './choices.js';
import { invalid } from './events.js';
import { search } from './search.js';
import { readReach } from './dashboard/reach.js';
import { buildReport } from './dashboard/report.js';
import { renderDashboard } from './dashboard/render.js';

export function loadSite() {
  const assets = new Map();
  const read = path => readFileSync(new URL(path,import.meta.url));
  const site = '../../site/';
  for (const [name,type] of [
    ['styles.css','text/css'], ['styles/tokens.css','text/css'], ['favicon.svg','image/svg+xml'],
    ['og.png','image/png'], ['robots.txt','text/plain'], ['sitemap.xml','application/xml'],
    ['fonts/AtkinsonHyperlegibleNext-variable.woff2','font/woff2'],
    ['fonts/IBMPlexMono-variable-latin1.woff2','font/woff2']
  ]) assets.set('/'+name,[type, read(site+name)]);
  for (const name of ['formats','records']) {
    const path='/src/research/'+name+'.js';
    assets.set(path,['text/javascript',read('../..'+path)]);
  }
  assets.set('/choices.js',['text/javascript',read('choices.js')]);
  assets.set('/panel.js',['text/javascript',read('public/panel.js')]);
  assets.set('/panel.css',['text/css',read('public/panel.css')]);
  // Keep the static, script-free distribution usable on its own. The optional
  // interactive origin adds one self-hosted module and the playground.
  const base=read(site+'index.html').toString();
  const panel=read('public/panel.html').toString();
  const page=base
    .replace('</head>', '<link rel="stylesheet" href="/panel.css"><script type="module" src="/panel.js"></script></head>')
    .replace('<div class="hero-actions">', '<div class="hero-actions"><a class="button button-secondary" href="#playground">Try a search ↓</a>')
    .replace('<section class="quickstart shell"', ()=>panel+'<section class="quickstart shell"');
  if (!page.includes(panel) || !page.includes('href="#playground"')) throw Error('Missing site integration point');
  assets.set('/',['text/html; charset=utf-8',page]);
  return assets;
}

async function readJSON(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')) invalid(415);
  if (req.headers['content-encoding']) invalid(415);
  if (Number(req.headers['content-length'])>2048) invalid(413);
  const chunks=[];
  let size=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    if (size>2048) invalid(413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { invalid(); }
}

export function serve({assets,reportKey,providers,upstream,clock,ledger,origin,reachFile,loadReach}) {
  const auth=Buffer.from('Basic '+Buffer.from('owner:'+reportKey).toString('base64'));
  const {host}=new URL(origin);
  const budgets=new Map();
  const holds=new Map();
  let busy=0;
  let reporting=false;

  // Global limits intentionally apply across all addresses and identities.
  async function take(name,limit) {
    const minute=Math.floor(clock().getTime()/60000);
    if (budgets.get(name)?.minute!==minute) budgets.set(name,{minute,count:0});
    if (++budgets.get(name).count>limit) {
      if (budgets.get(name).count===limit+1) await ledger.observe(clock(),true);
      invalid(429);
    }
  }

  return async (req,res)=>{
    const send=(status,type='text/plain',data='')=>{
      res.writeHead(status,{'Content-Type':type});
      res.end(data);
    };
    const json = data => send(200,'application/json; charset=utf-8',JSON.stringify(data));
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'");
    try {
      if (req.headers.host!==host) invalid(403);
      const path=req.url.split('?')[0];
      const today=dayOf(clock());
      if (path==='/weekly' || path==='/weekly.json') {
        res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; style-src 'unsafe-inline'");
        res.setHeader('X-Robots-Tag','noindex, nofollow');
        if (req.method!=='GET') invalid(405);
        const provided=Buffer.from(req.headers.authorization || '');
        if (provided.length!==auth.length || !timingSafeEqual(auth,provided)) {
          res.setHeader('WWW-Authenticate','Basic realm="CiteWire weekly"');
          invalid(401);
        }
        const end=new URL(req.url,origin).searchParams.get('end')??shift(today,-1);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !Number.isFinite(Date.parse(end)) ||
            shift(end,0)!==end || end>=today || end<shift(today,-89)) invalid();
        if (reporting) invalid(429);
        reporting=true;
        let report;
        try {
          const input=await ledger.reportInput(today,end);
          report=buildReport(input.events,input);
          if (loadReach) {
            try { report.reach=await loadReach(report); }
            catch { report.reach={unavailable:true}; }
          } else if (reachFile) report.reach=readReach(reachFile,report);
        } finally { reporting=false; }
        return path.endsWith('.json') ? json(report) : send(200,'text/html; charset=utf-8',renderDashboard(report));
      }
      if (req.method==='GET' || req.method==='HEAD') {
        if (path==='/api/providers') return json({providers});
        if (!assets.has(path)) invalid(404);
        return send(200,...assets.get(path));
      }
      if (req.method!=='POST') invalid(405);
      if (!['/api/usage','/api/event','/api/search'].includes(req.url)) invalid(404);
      if (path==='/api/usage') {
        if (req.headers.origin!==undefined || req.headers['sec-fetch-site']) invalid(403);
        await take('usage',180);
        const body=await readJSON(req);
        if (body?.kind!=='usage') invalid();
        await ledger.record(body,dayOf(clock()));
        return send(204);
      }
      if (req.headers.origin!==origin) invalid(403);
      const privateMode=req.headers['sec-gpc']==='1'||req.headers.dnt==='1';
      if (path==='/api/event') {
        await take('event',90);
        const body=await readJSON(req);
        if (!['visit','install','feedback'].includes(body?.kind)) invalid();
        if (!privateMode || body.kind==='feedback') await ledger.record(body,dayOf(clock()));
        return send(204);
      }
      await take('search',20);
      const body=await readJSON(req);
      if(!body || !choices.provider.includes(body.provider)) invalid();
      if(!providers.includes(body.provider)) invalid(503);
      const {measure=false,...input}=body;
      if (typeof measure!=='boolean') invalid();
      if (busy>=2) { await ledger.observe(clock(),true); invalid(429); }
      busy++;
      let result, outcome;
      try {
        result=await search(input,upstream,holds,()=>clock().getTime());
        outcome=result.items.length ? 'success' : 'empty';
      } catch (error) {
        if (error.status===502 || error.status===429) outcome='error';
        throw error;
      } finally {
        busy--;
        if (outcome && measure && !privateMode) {
          // Search still works if optional measurement is unavailable.
          try { await ledger.record({kind:'search',provider:input.provider,outcome},dayOf(clock())); } catch {}
        }
      }
      // A serverless host may suspend work as soon as the response ends.
      return json(result);
    } catch (error) {
      req.resume();
      const status=Number.isInteger(error.status) && error.status>=400 && error.status<=599 ? error.status : 500;
      if (status===429) {
        const wait=error.resetAt ? Math.max(1,Math.ceil((error.resetAt-clock().getTime())/1000)) : error.retry??60;
        res.setHeader('Retry-After',String(wait));
      }
      if (!res.headersSent) send(status,'application/json',JSON.stringify({error:status===429?'busy':'unavailable'}));
    }
  };
}

export async function start({port=8787,file,secret,reportKey,clock=()=>new Date(),providers=[],upstream,publicOrigin,reachFile}={}) {
  if (![secret,reportKey].every(k=>typeof k==='string'&&/^[a-f0-9]{64}$/.test(k)) ||
      secret===reportKey || !file) throw Error('Set a private database path and two separate 32-byte hex keys.');
  if (!Array.isArray(providers)||providers.some(p=>!choices.provider.includes(p))) throw Error('Unknown playground provider');
  if (publicOrigin && publicOrigin!=='https://citewire.org') throw Error('Unexpected public origin');
  const assets=loadSite();
  const ledger=openLedger(file,secret,dayOf(clock()));
  const server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192});
  try {
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    const origin=publicOrigin||'http://127.0.0.1:'+server.address().port;
    server.on('request',serve({assets,reportKey,providers,upstream,clock,ledger,origin,reachFile}));
    ledger.observe(clock());
    const timer=setInterval(()=>ledger.observe(clock()),900000);
    timer.unref();
    return {origin,ledger,close:async()=>{
      clearInterval(timer);
      const closing=once(server,'close');
      server.close();
      server.closeIdleConnections();
      await closing;
      ledger.close();
    }};
  } catch (err) { server.close(); ledger.close(); throw err; }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const env=process.env;
  const app=await start({file:env.CITEWIRE_DB,secret:env.CITEWIRE_ID_KEY,reportKey:env.CITEWIRE_REPORT_KEY,
    reachFile:env.CITEWIRE_REACH_FILE,publicOrigin:env.CITEWIRE_ORIGIN,providers:env.CITEWIRE_PLAYGROUND?.split(',').filter(Boolean),
    port:Number(env.PORT||8787)});
  console.log('CiteWire site ready at '+app.origin);
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>app.close());
}
