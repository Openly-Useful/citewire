import {createPrivateKey,sign} from 'node:crypto';

const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const id=value=>typeof value==='string' && /^[1-9][0-9]{0,18}$/.test(value);

// Mint once per eligible tick. No shared token cache, retries or redirects.
export async function installationToken(config,now,upstream){
  const {appId,installationId,privateKey}=JSON.parse(config);
  if(!id(appId) || !id(installationId) || typeof privateKey!=='string')throw Error();
  const key=createPrivateKey(privateKey);
  if(key.asymmetricKeyType!=='rsa' || key.asymmetricKeyDetails.modulusLength<2048)throw Error();
  const time=Math.floor(+now/1000);
  const message=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:time-60,exp:time+300,iss:appId});
  const jwt=message+'.'+sign('RSA-SHA256',Buffer.from(message),key).toString('base64url');
  const url='https://api.github.com/app/installations/'+installationId+'/access_tokens';
  const response=await upstream(url,{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(4500),
    headers:{authorization:'Bearer '+jwt,accept:'application/vnd.github+json',
      'content-type':'application/json','user-agent':'citewire-operations'},
    body:JSON.stringify({repository_ids:[1335526820],permissions:{actions:'write'}})
  });
  if(response.status!==201)throw Error();
  const {token,expires_at,permissions,repositories}=await response.json();
  const ttl=Date.parse(expires_at)-now;
  if(typeof token!=='string' || !token || /\s/.test(token) || !(ttl>60000 && ttl<=3660000) ||
     permissions?.actions!=='write' || Object.keys(permissions).some(name=>
       name!=='actions' && !(name==='metadata' && permissions.metadata==='read')) ||
     !Array.isArray(repositories) || repositories.length!==1 ||
     repositories[0].id!==1335526820 || repositories[0].full_name!=='Openly-Useful/citewire')throw Error();
  return token;
}
