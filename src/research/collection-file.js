// Private local files only. The CLI owns item validation and user confirmation.
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';

const limit = 8 * 1024 * 1024;
const stats = {bigint:true};
const fail = code => { throw Object.assign(new Error('Collection file operation failed.'), {code}); };

async function target(file) {
  if (typeof file !== 'string' || !file.trim() || file.endsWith(sep) ||
      ['.','..'].includes(basename(file)) || /[\0\r\n]/.test(file)) fail('EINVAL');
  // Resolve directory aliases once so they share a lock. Never resolve the leaf.
  return join(await realpath(dirname(file)), basename(file));
}

function checkDocument(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.hasOwn(value,'schema') || value.schema !== 'citewire.collection.v1' ||
      !Object.hasOwn(value,'items') || !Array.isArray(value.items)) fail('EINVAL');
  return value;
}

function checkFile(info) {
  if (!info.isFile() || info.nlink !== 1n) fail('EUNSAFE');
  if (process.getuid && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o7777n) !== 0o600n))
    fail('EUNSAFE');
  if (info.size > BigInt(limit)) fail('EFBIG');
}

function sameVersion(a,b) {
  return a.dev===b.dev && a.ino===b.ino && a.ctimeNs===b.ctimeNs && a.size===b.size;
}

async function snapshot(path) {
  const before = await lstat(path,stats);
  checkFile(before);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat(stats);
    checkFile(info);
    if (!sameVersion(info,before)) fail('ESTALE');
    // Bound the actual read even if another program grows the file mid-read.
    const bytes = Buffer.alloc(Number(info.size)+1);
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset);
      if (!bytesRead) break;
      offset+=bytesRead;
    }
    if (offset!==Number(info.size) || !sameVersion(info,await handle.stat(stats))) fail('ESTALE');
    return {info,bytes:bytes.subarray(0,offset)};
  } finally {
    await handle.close();
  }
}

function parse(bytes) {
  try {
    return checkDocument(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
  } catch { fail('EINVAL'); }
}

export async function readCollection(file) {
  return parse((await snapshot(await target(file))).bytes);
}

// All writers use the same atomic directory claim. Do not guess at stale lock
// age or remove an existing lock. A crash leaves the committed file intact.
async function locked(file,operation) {
  const path = await target(file);
  const lock = path+'.lock';
  try {
    await mkdir(lock,{mode:0o700});
  } catch (err) {
    if (err.code==='EEXIST') fail('EBUSY');
    throw err;
  }
  const owner = await lstat(lock,stats);
  async function assertOwner() {
    const current = await lstat(lock,stats);
    if (!current.isDirectory() || current.ino!==owner.ino || current.dev!==owner.dev ||
        current.birthtimeNs!==owner.birthtimeNs) fail('ESTALE');
  }
  try {
    return await operation({path,pending:join(lock,'pending'),assertOwner});
  } finally {
    await assertOwner();
    await rmdir(lock);
  }
}

async function unchanged(path,previous) {
  const current = await snapshot(path);
  if (!sameVersion(previous.info,current.info) || !previous.bytes.equals(current.bytes)) fail('ESTALE');
}

async function publish({path,pending,assertOwner},document,previous) {
  const bytes = Buffer.from(JSON.stringify(checkDocument(document))+'\n');
  if (bytes.length>limit) fail('EFBIG');
  await assertOwner();
  const handle = await open(pending,'wx',0o600);
  let moved=false;
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    if (previous) {
      await unchanged(path,previous);
      await assertOwner();
      await rename(pending,path);
      moved=true;
    } else {
      // Exclusive publication. A check followed by rename could clobber a
      // file created by someone else while the collection was being saved.
      await assertOwner();
      await link(pending,path);
    }
    return document;
  } finally {
    if (!moved) {
      await assertOwner();
      await unlink(pending);
    }
  }
}

export async function createCollection(file,document) {
  return locked(file,lock=>publish(lock,document));
}

export async function updateCollection(file,mutator) {
  return locked(file,async lock=>{
    const previous = await snapshot(lock.path);
    const next = await mutator(parse(previous.bytes));
    return publish(lock,next,previous);
  });
}

export async function deleteCollection(file,validate) {
  return locked(file,async ({path,assertOwner})=>{
    const previous = await snapshot(path);
    await validate(parse(previous.bytes));
    await unchanged(path,previous);
    await assertOwner();
    await unlink(path);
  });
}

export async function backupCollection(file,dest,validate) {
  return locked(file,async ({path,assertOwner})=>{
    const document = await readCollection(path);
    await validate(document);
    await assertOwner();
    return createCollection(dest,document);
  });
}
