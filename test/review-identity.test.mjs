import {test} from 'node:test';
import assert from 'node:assert/strict';
import {draft} from '../.github/scripts/product-review.mjs';
import {reviewToken} from '../.github/scripts/review-identity.mjs';

const sha='a'.repeat(40),now=Date.parse('2026-12-26T14:30Z');
const env={
  GITHUB_REPOSITORY:'Openly-Useful/citewire',GITHUB_REPOSITORY_ID:'1335526820',
  GITHUB_REPOSITORY_OWNER_ID:'316745629',GITHUB_REF:'refs/heads/main',
  GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',GITHUB_REF_PROTECTED:'true',
  GITHUB_WORKFLOW_REF:'Openly-Useful/citewire/.github/workflows/operations.yml@refs/heads/main',
  GITHUB_SHA:sha,CITEWIRE_REVIEW_HEAD:sha,GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',
  ACTIONS_ID_TOKEN_REQUEST_URL:'https://pipelines.actions.githubusercontent.com/x/_apis/distributedtask/hubs/Actions/plans/plan/jobs/job/idtoken?api-version=2.0',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN:'runner-fixture',OPENAI_IDENTITY_PROVIDER_ID:'idp_example',
  OPENAI_SERVICE_ACCOUNT_ID:'svcacct_example'
};
const token={access_token:'ephemeral',expires_at:now/1000+250,expires_in:250,
  issued_token_type:'urn:ietf:params:oauth:token-type:access_token',token_type:'Bearer',
  scope:'api.responses.write api.responses.read'};
function exchange({overrides={},invalid={},fail=-1}={}){
  const calls=[];
  const issueToken=()=>reviewToken({...env,...overrides},{clock:()=>now,request:async(url,init)=>{
    const i=calls.length;
    calls.push({url:String(url),...init});
    return {ok:i!==fail,json:async()=>i===0?{value:'fixture.oidc.subject'}:{...token,...invalid}};
  }});
  return {issueToken,calls};
}
test('exchange uses the dedicated audience and never forwards the runner credential',async()=>{
  const {calls,issueToken}=exchange();
  assert.equal(await issueToken(),'ephemeral');
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,env.ACTIONS_ID_TOKEN_REQUEST_URL+'&audience=citewire-review-1335526820');
  assert.equal(new Headers(calls[0].headers).get('authorization'),'Bearer runner-fixture');
  assert.equal(calls[1].url,'https://auth.openai.com/oauth/token');
  assert.equal(calls[1].method,'POST');
  assert.equal(new Headers(calls[1].headers).has('authorization'),false);
  assert.deepEqual(JSON.parse(calls[1].body),{grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token_type:'urn:ietf:params:oauth:token-type:jwt',subject_token:'fixture.oidc.subject',
    identity_provider_id:'idp_example',service_account_id:'svcacct_example'});
  for(const call of calls)assert.equal(call.redirect,'error');
});
test('deny unexpected identities or endpoints before disclosing a credential',async()=>{
  for(const overrides of [{GITHUB_REPOSITORY:'other/citewire'},{GITHUB_REPOSITORY_OWNER_ID:'123'},
    {GITHUB_REPOSITORY_ID:'123'},{GITHUB_REF_PROTECTED:'false'},{GITHUB_EVENT_NAME:'pull_request'},
    {GITHUB_REF:'refs/heads/dev'},{RUNNER_ENVIRONMENT:'self-hosted'},{GITHUB_RUN_ATTEMPT:'2'},
    {GITHUB_WORKFLOW_REF:'different'},{CITEWIRE_REVIEW_HEAD:'b'.repeat(40)},
    {OPENAI_IDENTITY_PROVIDER_ID:''},{OPENAI_SERVICE_ACCOUNT_ID:''},
    ...['https://host.invalid/idtoken','http://pipelines.actions.githubusercontent.com/idtoken',
      'https://actions.githubusercontent.com.other.invalid/idtoken',env.ACTIONS_ID_TOKEN_REQUEST_URL+'&audience=other']
     .map(ACTIONS_ID_TOKEN_REQUEST_URL=>({ACTIONS_ID_TOKEN_REQUEST_URL}))]){
    const {calls,issueToken}=exchange({overrides});
    await assert.rejects(issueToken);
    assert.equal(calls.length,0);
  }
});
test('unscoped, overprivileged, short and refused exchanges cannot use a fallback',async()=>{
  for(const scenario of [{fail:0},{fail:1},...[
    {expires_at:now/1000+20},{expires_in:3601},{access_token:''},{refresh_token:'unexpected'},
    {scope:'api.responses.write'},{scope:token.scope+' api.files.read'},{scope:''},{token_type:'Basic'}
  ].map(invalid=>({invalid}))]){
    const {calls,issueToken}=exchange(scenario);
    await assert.rejects(issueToken,e=>!/fixture|ephemeral|unexpected/.test(e.message));
    assert.equal(calls.length,scenario.fail===0?1:2);
  }
});
test('only the funded daily write exchanges a token and it checks time again before transmission',async()=>{
  const run={sha,number:3,attempt:1,event:'schedule',id:111};
  const grant={sha,firstDay:'2026-12-26',slots:2,from:now-3600000,until:now+86400000};
  const reply={id:'resp_fixture',status:'completed',usage:{input_tokens:1,output_tokens:2},
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'fixture'}]}]};
  for(const name of ['hold','duplicate','partial','late','success']){
    const {calls,issueToken}=exchange();
    const requests=[];
    const result=await draft({issueToken,run,now,grant:name==='hold'?null:grant,
      clock:()=>name==='late'&&calls.length?grant.until:now,
      facts:{version:'0.4.0',issues:0,pulls:0,truncated:name==='partial'},rows:[],
      completed:name==='duplicate'?['daily/2026-12-26']:[],
      request:async(url,init)=>{
        assert.equal(init.headers.authorization,'Bearer ephemeral');
        requests.push(init.method??'GET');
        return {ok:true,json:async()=>reply};
      }});
    assert.equal(calls.length,['late','success'].includes(name)?2:0,name);
    assert.deepEqual(requests,name==='success'?['POST','GET']:[]);
    assert.equal(result,name==='success'?'verified':'blocked');
  }
});

test('malformed runner inputs and ambiguous OIDC URLs stop before the first request',async()=>{
  const url=env.ACTIONS_ID_TOKEN_REQUEST_URL;
  for(const overrides of [{GITHUB_ACTIONS:'false'},{GITHUB_SHA:'x',CITEWIRE_REVIEW_HEAD:'x'},
    {ACTIONS_ID_TOKEN_REQUEST_TOKEN:''},{OPENAI_IDENTITY_PROVIDER_ID:' '},{OPENAI_SERVICE_ACCOUNT_ID:['id']},
    ...[url.replace('pipelines','user@pipelines'),url.replace('.com/','.com:444/'),
      url.replace('/idtoken','/elsewhere'),url+'#fragment',url+'&Aud%69ence=other','bad-url']
      .map(ACTIONS_ID_TOKEN_REQUEST_URL=>({ACTIONS_ID_TOKEN_REQUEST_URL}))]){
    const {calls,issueToken}=exchange({overrides});
    await assert.rejects(issueToken);
    assert.equal(calls.length,0);
  }
});

test('only a distinct, compact GitHub JWT can reach OpenAI',async()=>{
  const runner={...env,ACTIONS_ID_TOKEN_REQUEST_TOKEN:'fixture.runner.token'};
  for(const value of ['',null,['fixture.oidc.subject'],'invalid','bad.oidc.value\n',runner.ACTIONS_ID_TOKEN_REQUEST_TOKEN]){
    let requests=0;
    await assert.rejects(reviewToken(runner,{clock:()=>now,request:async()=>{
      requests++;
      return Response.json({value});
    }}));
    assert.equal(requests,1);
  }
});

test('transport and JSON failures cannot expose credentials through an exception',async()=>{
  for(const step of [0,1]){
    let requests=0;
    const request=async()=>{
      if(requests++!==step)return Response.json({value:'fixture.oidc.subject'});
      if(step===0)throw Error('runner-fixture');
      return new Response('ephemeral-and-fixture.oidc.subject');
    };
    await assert.rejects(reviewToken(env,{request,clock:()=>now}),
      e=>!e.cause && !/fixture|ephemeral/.test(e.stack));
    assert.equal(requests,step+1);
  }
});

test('reject malformed, inconsistent or expired access grants',async()=>{
  for(const invalid of [{scope:token.scope+' api.responses.read'},{scope:[token.scope]},
    {issued_token_type:'urn:ietf:params:oauth:token-type:jwt'},{access_token:['ephemeral']},
    {access_token:env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},{access_token:'fixture.oidc.subject'},
    {access_token:'token\n'},{refresh_token:null},{expires_at:null},{expires_in:'250'},
    {expires_in:250.5},{expires_at:now/1000+251},{expires_at:now/1000+120}]){
    await assert.rejects(exchange({invalid}).issueToken);
  }
});

test('measure remaining time after receiving the token',async()=>{
  let time=now;
  const request=async(url,init)=>{
    if(!init.body)return Response.json({value:'fixture.oidc.subject'});
    time+=5000;
    return Response.json({...token,expires_at:now/1000+125,expires_in:125});
  };
  await assert.rejects(reviewToken(env,{request,clock:()=>time}));
});

test('allow reversed scope order and account for delivery time on a hosted runner',async()=>{
  const {issueToken,calls}=exchange({overrides:{
    ACTIONS_ID_TOKEN_REQUEST_URL:'https://run-actions-2-azure-eastus.actions.githubusercontent.com/152//idtoken/a/b?api-version=2.0'
  },invalid:{scope:'api.responses.read api.responses.write',expires_at:now/1000+245}});
  assert.equal(await issueToken(),'ephemeral');
  assert.equal(new Headers(calls[1].headers).get('content-type'),'application/json');
  for(const call of calls)assert.ok(call.signal instanceof AbortSignal);
});
