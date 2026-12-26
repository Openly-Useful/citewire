// OpenAI verifies the signed claims and mapping. Check the runner before
// requesting an identity and keep both credentials local to this exchange.
const context={
  GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',
  GITHUB_REPOSITORY:'Openly-Useful/citewire',GITHUB_REPOSITORY_ID:'1335526820',
  GITHUB_REPOSITORY_OWNER_ID:'316745629',GITHUB_REF:'refs/heads/main',
  GITHUB_REF_PROTECTED:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_WORKFLOW_REF:'Openly-Useful/citewire/.github/workflows/operations.yml@refs/heads/main'
};
const bearer=s=>typeof s==='string' && /^[A-Za-z0-9._~+/-]+=*$/.test(s);
const identifier=s=>typeof s==='string' && /^[A-Za-z0-9_-]+$/.test(s);

function runnerURL(env) {
  if (Object.entries(context).some(([k,v])=>env[k]!==v) ||
      typeof env.GITHUB_SHA!=='string' || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA) ||
      env.GITHUB_SHA!==env.CITEWIRE_REVIEW_HEAD || !bearer(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) ||
      !identifier(env.OPENAI_IDENTITY_PROVIDER_ID) || !identifier(env.OPENAI_SERVICE_ACCOUNT_ID) ||
      typeof env.ACTIONS_ID_TOKEN_REQUEST_URL!=='string') throw Error();
  const url=new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  if (url.protocol!=='https:' || !url.hostname.endsWith('.actions.githubusercontent.com') ||
      url.port || url.username || url.password || url.hash || !/\/idtoken(\/|$)/i.test(url.pathname) ||
      [...url.searchParams.keys()].some(k=>k.toLowerCase()==='audience')) throw Error();
  url.searchParams.set('audience','citewire-review-1335526820');
  return url.href;
}

async function read(request,url,options) {
  const response=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error();
  return response.json();
}

function checkedToken(grant,now) {
  // expires_in starts at issuance. Leave at least two minutes for the
  // Responses write and readback after transit and parsing.
  const {access_token,expires_at,expires_in,scope}=grant;
  const remaining=expires_at-now/1000;
  if (grant.token_type!=='Bearer' || grant.issued_token_type!=='urn:ietf:params:oauth:token-type:access_token' ||
      !bearer(access_token) || Object.hasOwn(grant,'refresh_token') ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(expires_at) || !Number.isSafeInteger(expires_in) ||
      remaining<=120 || remaining>expires_in || expires_in>3600 ||
      typeof scope!=='string' || scope.split(' ').sort().join(' ')!=='api.responses.read api.responses.write') throw Error();
  return access_token;
}

export async function reviewToken(env,{request=fetch,clock=Date.now}={}) {
  try {
    const runner=env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    const {value}=await read(request,runnerURL(env),{headers:{authorization:'Bearer '+runner}});
    if (typeof value!=='string' || value===runner || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) throw Error();
    const grant=await read(request,'https://auth.openai.com/oauth/token',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token_type:'urn:ietf:params:oauth:token-type:jwt',subject_token:value,
        identity_provider_id:env.OPENAI_IDENTITY_PROVIDER_ID,service_account_id:env.OPENAI_SERVICE_ACCOUNT_ID})
    });
    if (grant.access_token===runner || grant.access_token===value) throw Error();
    return checkedToken(grant,clock());
  } catch {
    // Native URL, network and JSON exceptions can include sensitive inputs.
    throw Error('CiteWire review identity could not be verified.');
  }
}
