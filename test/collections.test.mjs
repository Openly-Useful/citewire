import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCitewire} from '../src/index.js';

import {emptyCollection,addRecords,applyVerification} from '../src/research/collection.js';

const cli=fileURLToPath(new URL('../bin/citewire.js',import.meta.url));
const row={title:'Solar data',year:2025,authors:['G. Smith'],url:'https://journal.test/1',doi:'10.1000/ABC',
  sources:[{provider:'openalex',url:'https://journal.test/1'}]};
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'cw-collections-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const run=(args,input='',status=0)=>{
    const r=spawnSync(process.execPath,[cli,...args],{cwd:root,env:{HOME:root},input,encoding:'utf8',timeout:6000});
    assert.equal(r.status,status,r.stderr);
    assert.doesNotMatch(r.stderr,/private-marker|Error:|node_modules/);
    return r.stdout;
  };
  const exec=(args,input,status)=>run(['collection',...args],input,status);
  const file=join(root,'library.json');
  return {root,run,exec,file};
}

test('collection commands are discoverable and stay outside MCP and reporting',t=>{
  const {root,run,exec}=fixture(t);
  assert.match(exec(['--help']),/collection add/);
  assert.match(run(['menu'],'4\n'),/collection create/);
  for (const args of [['create','paper.json','--report-usage'],['delete','paper.json'],['add','paper.json','--http']])
    exec(args,'',2);
  assert.deepEqual(readdirSync(root),[]);
  const server=createCitewire({providers:{openalex:{enabled:true}}});
  assert(!server.tools.some(x=>x.name.includes('collection')));
});

test('selection, persistence, exports, backup, removal and explicit deletion in separate CLI processes',t=>{
  const {exec,file}=fixture(t);
  exec(['create',file]);
  const clean={...row,abstract:'private-marker',verification:{status:'metadata_match'}};
  const input=JSON.stringify({result:{structuredContent:{items:[{title:'skip'},clean]}}});
  exec(['add',file,'--select','2'],input);
  const list=()=>JSON.parse(exec(['list',file])).items;
  const [saved]=list();
  assert.equal(saved.doi,'10.1000/abc');assert.equal(saved.year,2025);
  assert.deepEqual(saved.sources,row.sources);assert.equal(saved.verification,undefined);
  assert.doesNotMatch(readFileSync(file,'utf8'),/private-marker|metadata_match/);
  for (const [format,pattern] of [['markdown',/\[Solar data\]/],['bibtex',/@misc\{cw1/],['ris',/TI  - Solar data/],['apa',/Smith/]])
    assert.match(exec(['export',file,format]),pattern);
  exec(['backup',file,'spare.json']);
  exec(['remove',file,String(saved.id)]);
  assert.equal(list().length,0);
  exec(['delete',file],'',2);
  exec(['delete',file,'--confirm']);
  exec(['backup','spare.json',file]);
  assert.deepEqual(list(),[saved]);
});

test('deduplicates DOI and canonical URL only, preserves conflicting IDs and unions attribution',t=>{
  const {exec,file}=fixture(t);
  exec(['create',file]);
  const clean={title:'Other study',url:'https://x.test/p?id=2'};
  const input=[row,{...row,doi:'doi:10.1000/abc',sources:[{provider:'arxiv',url:'https://arxiv.org/abs/1'}]},
    {...row,doi:'10.1000/conflict'},clean,{...clean,url:clean.url+'&utm_source=test#part'},
    {...clean,url:'https://x.test/p?id=3'}];
  exec(['add',file],JSON.stringify(input));
  exec(['add',file],JSON.stringify(input));
  const items=JSON.parse(exec(['list',file])).items;
  assert.equal(items.length,4);assert.equal(items[0].sources.length,2);
  assert.deepEqual(items.map(r=>r.id),[1,2,3,4]);
});

test('bad batches, unexpected keys on disk, and nonexistent selections fail without a partial update',t=>{
  const {file,exec}=fixture(t);
  exec(['create',file]);const before=readFileSync(file,'utf8');
  for(const bad of [{...row,url:'javascript:private-marker'},{...row,doi:'invalid'},
    {...row,authors:['bad\nname']},{...row,url:'https://doi.org/10.1000/different'},
    {...row,sources:[{provider:'openalex',url:'https://name:pw@x.test'}]}]){
    exec(['add',file],JSON.stringify([row,bad]),1);
    assert.equal(readFileSync(file,'utf8'),before);
  }
  exec(['add',file,'--select','2'],JSON.stringify([row]),1);
  assert.equal(readFileSync(file,'utf8'),before);
  writeFileSync(file,JSON.stringify({...JSON.parse(before),body:'private-marker'}));
  exec(['list',file],'',1);
  exec(['delete',file,'--confirm'],'',1);
  assert.match(readFileSync(file,'utf8'),/private-marker/);
});

test('collection export preserves unique citation keys beyond the MCP batch size',t=>{
  const {exec,file}=fixture(t);
  exec(['create',file]);
  exec(['add',file],JSON.stringify(Array.from({length:27},(_,i)=>({title:'Paper',url:'https://x.test/'+i}))));
  const out=exec(['export',file,'bibtex']);
  assert.equal(new Set(out.match(/@misc\{cw\d+/g)).size,27);
});

test('a shared URL cannot assign either conflicting DOI to an earlier citation',()=>{
  const doc=emptyCollection();
  const plain={title:'Index',url:row.url};
  addRecords(doc,plain);
  addRecords(doc,[row,{...row,doi:'10.1000/other'},plain]);
  assert.deepEqual(doc.items.map(i=>i.doi),[null,'10.1000/abc','10.1000/other']);
});

test('do not save a verification if another writer edited the record during lookup',()=>{
  const doc=addRecords(emptyCollection(),row);
  const previous=structuredClone(doc.items[0]);
  doc.items[0].title='Different title';
  assert.throws(()=>applyVerification(doc,previous,{}),{code:'ESTALE'});
  assert.equal(doc.items[0].verification,undefined);
});

test('imports and verification agree about unsafe DOI normalization',()=>{
  for(const doi of ['10.1000/K','10.1000/../other','10.1000/foo/.'])
    assert.throws(()=>addRecords(emptyCollection(),{...row,doi}),{code:'EINVAL'});
});

test('search to saved verification in separate processes, provider errors leave the last check intact',t=>{
  const {file,exec,root}=fixture(t);
  writeFileSync(join(root,'config.json'),JSON.stringify({providers:{
    openalex:{enabled:true},crossref:{enabled:true,mailto:'operator@example.test'}}}));
  writeFileSync(join(root,'provider.cjs'),`
    global.fetch=async path=>{
      const url=new URL(path);
      if(url.host==='api.openalex.org' && url.searchParams.get('search')==='photovoltaics')
        return Response.json({results:[{id:'https://openalex.org/W1',title:'Solar data',doi:'10.1000/abc',publication_date:'2025-01-01'}]});
      if(process.env.OFFLINE)return new Response(null,{status:503});
      if(url.href!=='https://api.crossref.org/works/10.1000%2Fabc?mailto=operator%40example.test')
        throw Error('Unexpected destination');
      return Response.json({status:'ok','message-type':'work',message:{DOI:'10.1000/abc',title:['Solar data'],
        published:{'date-parts':[[2025]]},author:[{family:'Smith'}],abstract:'private-marker'}});
    };`);
  function invoke(args,input='',status=0,offline=false){
    const {stdout,stderr,status:code}=spawnSync(process.execPath,['--require','./provider.cjs',cli,'collection',...args],
      {cwd:root,env:{HOME:root,OFFLINE:offline?'1':''},input,encoding:'utf8',timeout:6000});
    assert.equal(code,status,stderr);
    return status ? stderr : JSON.parse(stdout);
  }
  const config=['--config','config.json'];
  const found=invoke(['search',...config,'--sources','openalex'],'photovoltaics');
  assert.equal(found.items.length,1);
  exec(['create',file]);
  exec(['add',file,'--select','1'],JSON.stringify(found));
  const check=['verify',file,'1',...config,'--first-author','Smith'];
  assert.equal(invoke(check).status,'metadata_match');
  const saved=readFileSync(file,'utf8');
  const last=JSON.parse(saved).items[0].verification;
  assert.equal(last.status,'metadata_match');
  assert.deepEqual(last.checked,['doi','title','firstAuthor','year']);
  assert.ok(Date.parse(last.checkedAt));
  assert.equal(last.suppliedFirstAuthor,'Smith');
  assert.doesNotMatch(saved,/operator@|photovoltaics|private-marker/);
  assert.match(invoke(check,'',1,true),/unchanged/);
  assert.equal(readFileSync(file,'utf8'),saved);
});

test('save alternate primary links even if a merged citation has different source URLs',()=>{
  const doc=addRecords(emptyCollection(),row);
  const url='https://test.example/alternate';
  addRecords(doc,{...row,url,sources:[{provider:'openalex',url:'https://openalex.org/W2'}]});
  assert.deepEqual(doc.items[0].alternateUrls,[url]);
  const reopened=JSON.parse(JSON.stringify(doc));
  addRecords(reopened,{title:'Repeat',url});
  assert.equal(reopened.items.length,1);
});

test('reject conflicting DOI resolver links across citation and provenance, including encoded paths',()=>{
  const a='https://doi.org/10.1000/abc';
  for(const url of ['https://doi.org/10.1000/b?utm_source=test','https://dx.doi.org/10.1000/b#page',
    'https://doi.org/10.1000%2Fb','https://doi.org/%zzz','https://doi.org/not-a-doi']){
    assert.throws(()=>addRecords(emptyCollection(),{...row,url}),{code:'EINVAL'});
    assert.throws(()=>addRecords(emptyCollection(),{...row,doi:null,url:a,sources:[{provider:'ref',url}]}),{code:'EINVAL'});
  }
  const doc=addRecords(emptyCollection(),{...row,doi:null,sources:[{provider:'ref',url:a+'?utm_source=test'}]});
  assert.equal(doc.items[0].doi,row.doi.toLowerCase());
});
