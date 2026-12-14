import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createCitewire } from '../src/index.js';
import { normalize } from '../apps/insights/events.js';
import { buildReport } from '../apps/insights/dashboard/report.js';

const id='dbcfb3a6-d701-46c3-8b3f-af822b20542c';
const config={community:{enabled:true},providers:{europepmc:{enabled:true}}};
const call=(s,name)=>s.handle({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:{query:'secret keywords',mode:'interactive'}}});
function local(mode) {
  const reports=[];
  const usage={id,mode,enabled:true,fetchImpl:async (_,init)=>{
    reports.push(JSON.parse(init.body));
    return new Response(null,{status:204});
  }};
  const s=createCitewire({...config,fetch:async()=>Response.json({resultList:{result:[]}})},{usage});
  return {s,reports};
}

test('two dates of missing catalogs and empty searches cannot create repeat activity',async()=>{
  const {s,reports}=local('automated');
  const events=[];
  for(const day of ['2026-12-11','2026-12-12']){
    for(const name of ['search_articles','europepmc.search']){
      const rpc=await call(s,name);
      assert.equal(rpc.result.isError,false);
      await flush();
      const body=reports.at(-1);
      assert.equal(body.outcome,name==='search_articles'?'unconfigured':'empty');
      assert.equal(body.mode,'automated');
      assert(!JSON.stringify(body).includes('secret'));
      events.push({day,...normalize(body,'test')});
    }
  }
  const report=buildReport(events,{since:'2026-11-01',end:'2026-12-12'});
  assert.equal(report.current.calls,4);
  assert.equal(report.current.active,0);
  assert.equal(report.current.repeatNonHealth,0);
});

test('usage mode is an operator choice, safely defaulted, and extra data remains forbidden',async()=>{
  const {s,reports}=local('sensitive occupation');
  await call(s,'search_articles');
  await flush();
  assert.equal(reports[0].mode,'unknown');
  for (const invalid of [{mode:'bad'},{mode:['interactive']},{query:'x'},{tool:'get_health'}]) {
    assert.throws(()=>normalize({...reports[0],...invalid},'test'));
  }
  const old={kind:'usage',id,client:'codex',tool:'news.about',outcome:'success'};
  assert.equal(normalize(old,'test').outcome,'success');
});
