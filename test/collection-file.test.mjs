import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, truncate, unlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createCollection, readCollection, updateCollection, backupCollection, deleteCollection } from '../src/research/collection-file.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'citewire collections '));
  t.after(() => rm(dir, {recursive:true,force:true}));
  return {dir, file:join(dir, 'saved.json'), backup:join(dir, 'backup.json')};
}
const doc = (...items) => ({schema:'citewire.collection.v1',items});
const validate = value => assert.equal(value.schema, 'citewire.collection.v1');

test('exclusive private creation and recovery from a snapshot never overwrite a destination', async t => {
  const {file,backup} = await fixture(t);
  await createCollection(file, doc('first'));
  await assert.rejects(createCollection(file, doc('replacement')), {code:'EEXIST'});
  await backupCollection(file, backup, validate);
  const saved = await updateCollection(file, value => doc(...value.items,'second'));
  assert.deepEqual(saved, doc('first','second'));
  assert.deepEqual(await readCollection(file), saved);
  await assert.rejects(backupCollection(file, backup, validate), {code:'EEXIST'});
  for (const path of [file,backup]) {
    const s = await stat(path);
    assert.equal(s.nlink,1);
    if (process.platform!=='win32') assert.equal(s.mode & 0o777,0o600);
  }
  await deleteCollection(file, validate);
  await assert.rejects(readCollection(file), {code:'ENOENT'});
  await backupCollection(backup,file,validate);
  assert.deepEqual(await readCollection(file),doc('first'));
});

test('rejected edits, validation failures and broken input leave originals intact', async t => {
  const {dir,file,backup} = await fixture(t);
  await createCollection(file, doc('one'));
  const was = await readFile(file);
  const reject = async () => { throw Error('validation failed'); };
  await assert.rejects(updateCollection(file,reject), /validation failed/);
  await assert.rejects(deleteCollection(file,reject), /validation failed/);
  await assert.rejects(backupCollection(file,backup,reject), /validation failed/);
  await assert.rejects(updateCollection(file,()=>({schema:'unknown',items:[]})),{code:'EINVAL'});
  await assert.rejects(updateCollection(file,()=>Object.assign([],doc())),{code:'EINVAL'});
  await assert.rejects(updateCollection(file,()=>Object.create(doc())),{code:'EINVAL'});
  assert.deepEqual(await readFile(file), was);
  for (const input of ['{','null','{}','{"schema":"citewire.collection.v1","items":{}}',
    Buffer.concat([Buffer.from('{"schema":"citewire.collection.v1","items":["'),Buffer.from([0xff]),Buffer.from('"]}')])]) {
    await writeFile(file,input);
    await assert.rejects(deleteCollection(file,validate),{code:'EINVAL'});
    assert.deepEqual(await readFile(file), Buffer.from(input));
  }
  assert.deepEqual(await readdir(dir),['saved.json']);
});

test('the eight MiB ceiling bounds both reads and UTF-8 writes', async t => {
  const {file} = await fixture(t);
  await createCollection(file, doc('original'));
  await assert.rejects(updateCollection(file,()=>doc('é'.repeat(4*1024*1024))), {code:'EFBIG'});
  assert.deepEqual(await readCollection(file), doc('original'));
  await truncate(file, 8*1024*1024+1);
  await assert.rejects(readCollection(file), {code:'EFBIG'});
});

test('reject links, nonregular paths, weak permissions and attempts to redirect the lock', async t => {
  const {dir,file,backup} = await fixture(t);
  await createCollection(file, doc('untouched'));
  await assert.rejects(readCollection(dir), {code:'EUNSAFE'});
  if (process.platform!=='win32') {
    await chmod(file,0o644);
    await assert.rejects(updateCollection(file,()=>doc()),{code:'EUNSAFE'});
    await chmod(file,0o600);
  }
  for (const alias of [link,symlink]) {
    await alias(file,backup);
    await assert.rejects(readCollection(backup),{code:'EUNSAFE'});
    await assert.rejects(updateCollection(backup,()=>doc()),{code:'EUNSAFE'});
    await assert.rejects(deleteCollection(backup,validate),{code:'EUNSAFE'});
    await unlink(backup);
  }
  await symlink(dir,file+'.lock');
  await assert.rejects(updateCollection(file,()=>doc()),{code:'EBUSY'});
  assert.deepEqual(await readCollection(file),doc('untouched'));
});

test('competing changes cannot remove or replace the file under a pending edit', async t => {
  const {file} = await fixture(t);
  await createCollection(file,doc());
  await updateCollection(file,async current=>{
    await assert.rejects(updateCollection(file,()=>doc('lost')),{code:'EBUSY'});
    await assert.rejects(deleteCollection(file,validate),{code:'EBUSY'});
    assert.deepEqual(await readCollection(file),doc());
    return doc(...current.items,'winner');
  });
  assert.deepEqual(await readCollection(file),doc('winner'));
});

test('external replacements and same-length edits during validation cannot be overwritten', async t => {
  const {file,backup} = await fixture(t);
  await createCollection(file,doc('first'));
  await createCollection(backup,doc('other'));
  await assert.rejects(updateCollection(file,async()=>{
    await rename(backup,file);
    return doc('stale');
  }),{code:'ESTALE'});
  assert.deepEqual(await readCollection(file),doc('other'));
  await assert.rejects(deleteCollection(file,async()=>{
    await writeFile(file,(await readFile(file,'utf8')).replace('other','later'));
  }),{code:'ESTALE'});
  assert.deepEqual(await readCollection(file),doc('later'));
});

test('crashed writer leaves readable original and blocks new writes until explicit recovery', async t => {
  const {file} = await fixture(t);
  await createCollection(file,doc('safe'));
  const moduleURL=new URL('../src/research/collection-file.js',import.meta.url);
  const child=spawnSync(process.execPath,['--input-type=module','-e',
    'import {updateCollection} from '+JSON.stringify(moduleURL.href)+';'+
    'await updateCollection(process.argv[1],()=>process.exit(23));',file],{timeout:5000});
  assert.equal(child.status,23);
  await assert.rejects(updateCollection(file,()=>doc('unsafe')),{code:'EBUSY'});
  assert.deepEqual(await readCollection(file),doc('safe'));
});

test('a displaced writer cannot commit under a replacement lock or release it', async t => {
  const {file} = await fixture(t);
  await createCollection(file,doc('safe'));
  const lock=file+'.lock';
  await assert.rejects(updateCollection(file,async()=>{
    await rename(lock,lock+'.replaced');
    await mkdir(lock,{mode:0o700});
    return doc('stale');
  }),{code:'ESTALE'});
  assert.ok((await stat(lock)).isDirectory());
  assert.deepEqual(await readCollection(file),doc('safe'));
});
