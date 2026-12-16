// The CLI alone has file mutation commands. No MCP request can supply a path.
import {createCitewire,loadConfig} from './index.js';
import {readCollection,createCollection,updateCollection,deleteCollection,backupCollection} from './research/collection-file.js';
import {emptyCollection,validateCollection,addRecords,findRecord,applyVerification} from './research/collection.js';
import {exportCollection,formats} from './research/formats.js';

export const collectionHelp=`Local research collections

  citewire collection create FILE
  citewire collection search --config CONFIG --sources openalex,arxiv  < query.txt
  citewire collection add FILE [--select 1,3]  < results.json
  citewire collection list FILE
  citewire collection verify FILE ID --config CONFIG [--first-author SURNAME]
  citewire collection export FILE markdown|bibtex|ris|apa
  citewire collection backup FILE NEWFILE
  citewire collection remove FILE ID
  citewire collection delete FILE --confirm

Search reads keywords from stdin and contacts only the named enabled sources.
Add accepts a search response, an array or a single citation. Select by position
starting at 1. List shows stable IDs. Verify sends the DOI and your configured
public contact to Crossref. A surname supplied for comparison stays in your
latest saved check. The other commands run offline. Reporting is off.
Choose a private folder outside shared or synced locations. Backup creates a
new file. To restore, back up the saved copy to a new path.`;

const messages=new Map([
  ['ENOENT','Check the file and parent directory.'],
  ['EEXIST','The destination exists. Choose a new filename.'],
  ['EUNSAFE','Use a private regular file you own with mode 0600 and no links.'],
  ['ESTALE','The file changed. Review the current collection before retrying.'],
  ['EBUSY','Collection locked. Check for an active writer before recovering a stale lock.'],
  ['EFBIG','Collection or input exceeds the size limit.'],
  ['EINVAL','Invalid collection, citation or selection. Check the file and requested positions.'],
  ['ENORECORD','No record with that ID. Use collection list to see available IDs.'],
  ['ENODOI','This citation has no DOI.'],
  ['ECONFIG','Check the config and explicitly enable the selected provider. Crossref requires a public contact email.'],
  ['EVERIFY','Crossref could not confirm a response. The saved citation is unchanged.'],
  ['ESEARCH','Search failed. Check the sources and query.'],
  ['ESTDIN','Pipe a query or citation data to this command on standard input.'],
]);
function fail(code) { throw Object.assign(new Error('Collection command failed'),{code}); }
function usage(){ console.error(collectionHelp);return 2; }
function print(value){ console.log(JSON.stringify(value,null,2));return 0; }
function value(s){ return s?.trim() && !s.startsWith('-'); }
async function input(max){
  if(process.stdin.isTTY)fail('ESTDIN');
  let bytes=0;
  const chunks=[];
  for await(const c of process.stdin){
    bytes+=c.length;
    if(bytes>max)fail('EFBIG');
    chunks.push(c);
  }
  if(!bytes)fail('ESTDIN');
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)).trim();
}

function server(path){
  try{return createCitewire(loadConfig(path));}
  catch{fail('ECONFIG');}
}

async function call(config,name,args){
  const api=server(config);
  if(!api.tools.some(t=>t.name===name))fail('ECONFIG');
  const {result}=await api.handle({jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}});
  if(!result || result.isError || !result.structuredContent) {
    if(name==='citewire.search' && result?.structuredContent)print(result.structuredContent);
    fail(name==='citewire.verify'?'EVERIFY':'ESEARCH');
  }
  return result.structuredContent;
}

async function verify(file,id,config,firstAuthor){
  const item=findRecord(await readCollection(file),id);
  if(!item.doi)fail('ENODOI');
  const args={doi:item.doi,title:item.title};
  if(item.year!=null)args.year=item.year;
  if(firstAuthor)args.firstAuthor=firstAuthor;
  // A network wait must never hold the writer lock. Recheck the item at commit.
  const result=await call(config,'citewire.verify',args);
  await updateCollection(file,doc=>applyVerification(doc,item,{...result,suppliedFirstAuthor:firstAuthor}));
  return print({id:item.id,...result});
}

export async function runCollection(args){
  const [action,file,arg,...rest]=args;
  if(args.length===1 && ['--help','-h'].includes(action))return printHelp();
  try{
    if(action==='search'){
      if(args.length!==5 || file!=='--config' || !value(arg) || rest[0]!=='--sources' || !value(rest[1]))return usage();
      const sources=rest[1].split(',');
      return print(await call(arg,'citewire.search',{query:await input(2048),sources}));
    }
    if(!value(file))return usage();
    switch(action){
      case 'create':
        if(args.length!==2)return usage();
        await createCollection(file,emptyCollection());
        return print({created:true});
      case 'add': {
        if(args.length!==2 && !(args.length===4 && arg==='--select' && value(rest[0])))return usage();
        const raw=await input(8*1024*1024);
        let data;
        try{data=JSON.parse(raw);}catch{fail('EINVAL');}
        const doc=await updateCollection(file,existing=>addRecords(existing,data,rest[0]));
        return print({count:doc.items.length});
      }
      case 'list':
        if(args.length!==2)return usage();
        return print(validateCollection(await readCollection(file)));
      case 'verify':
        if(!/^[1-9]\d*$/.test(arg) || rest[0]!=='--config' || !value(rest[1]) ||
          !(rest.length===2 || (rest.length===4 && rest[2]==='--first-author' && value(rest[3]))))return usage();
        return await verify(file,arg,rest[1],rest[3]);
      case 'export': {
        if(args.length!==3 || !formats.includes(arg))return usage();
        const doc=validateCollection(await readCollection(file));
        if(doc.items.length)console.log(exportCollection(doc.items,arg).text);
        return 0;
      }
      case 'backup':
        if(args.length!==3 || !value(arg))return usage();
        await backupCollection(file,arg,validateCollection);
        return print({copied:true});
      case 'remove':
        if(args.length!==3 || !/^[1-9]\d*$/.test(arg))return usage();
        await updateCollection(file,doc=>{
          const row=findRecord(doc,arg);
          doc.items.splice(doc.items.indexOf(row),1);
          return doc;
        });
        return print({removed:Number(arg)});
      case 'delete':
        if(args.length!==3 || arg!=='--confirm')return usage();
        await deleteCollection(file,validateCollection);
        return print({deleted:true});
      default:return usage();
    }
  }catch(error){
    console.error('citewire: '+(messages.get(error?.code)??'Collection command failed. Check permissions and input.'));
    return 1;
  }
}
function printHelp(){console.log(collectionHelp);return 0;}
