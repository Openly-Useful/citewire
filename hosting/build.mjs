import {mkdirSync,writeFileSync,copyFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadSite} from '../apps/insights/server.js';

const root=fileURLToPath(new URL('./public/',import.meta.url));
for (const [name,[,body]] of loadSite()) {
  if(name==='/'){
    mkdirSync(new URL('generated/',import.meta.url),{recursive:true});
    writeFileSync(new URL('generated/home.html',import.meta.url),body);
    continue;
  }
  const file=resolve(root,name.slice(1));
  if(!file.startsWith(root)) throw Error('Invalid asset name');
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,body);
}
for(const name of ['AtkinsonHyperlegibleNext-OFL.txt','IBMPlexMono-OFL.txt']) {
  copyFileSync(new URL('../site/fonts/'+name,import.meta.url),resolve(root,'fonts',name));
}
