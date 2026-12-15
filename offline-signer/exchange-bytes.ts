import {constants,type Stats} from 'node:fs';
import {lstat,open,rename,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {safeDirectory} from '../core/files';
function same(a:Stats,b:Stats){return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;}
const flags=constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0);
async function openExchangeDirectory(directory:string){
 if(process.platform!=='linux')throw Error('Pinned exchange operations require Linux. No fallback is permitted.');
 const dir=resolve(directory);let handle=await open('/',flags|constants.O_DIRECTORY);
 try{
  // Pin every component; O_NOFOLLOW on only the final directory is insufficient.
  for(const component of dir.split('/').filter(Boolean)){
   const next=await open(`/proc/self/fd/${handle.fd}/${component}`,flags|constants.O_DIRECTORY);
   await handle.close();handle=next;
  }
  const identity=await handle.stat();
  const assertCurrent=async()=>{await safeDirectory(dir);const current=await lstat(dir);if(!current.isDirectory()||current.dev!==identity.dev||current.ino!==identity.ino)throw Error('Exchange directory changed.');};
  await assertCurrent();return {handle,assertCurrent,path:(name:string)=>`/proc/self/fd/${handle.fd}/${name}`};
 }catch(error){await handle.close();throw error;}
}
/** Presence only: never open or follow the target, including dangling symlinks.
 * This is a preflight check, not a reservation; creation must remain exclusive. */
export async function exchangeEntryExists(directory:string,filename:string){
 if(!/^[a-z0-9-]+\.json$/.test(filename))throw Error('Invalid exchange filename.');
 const anchor=await openExchangeDirectory(directory);
 try{
  let exists=true;
  try{await lstat(anchor.path(filename));}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;exists=false;}
  await anchor.assertCurrent();
  return exists;
 }finally{await anchor.handle.close();}
}

/** UTC second in lowercase, so a set-aside name remains a valid exchange filename. */
export const exchangeSetAsideStamp=(nowMs=Date.now())=>new Date(nowMs).toISOString().replace(/[-:]|\.\d+/g,'').toLowerCase();
/** Keeps an earlier output as 'done-<stamp>-<filename>' in the same pinned directory.
 * Never deletes and never replaces: only a regular single-link file moves, only to a
 * name found absent (rechecked immediately before the rename), and the moved file is
 * verified afterwards. FAT has no hard links, so the free name cannot be reserved. */
export async function setAsideExchangeEntry(directory:string,filename:string,stamp:string){
 if(!/^[a-z0-9-]+\.json$/.test(filename)||!/^\d{8}t\d{6}z$/.test(stamp))throw Error('Invalid exchange set-aside.');
 const anchor=await openExchangeDirectory(directory);
 try{
  const absent=async(name:string)=>{try{await lstat(anchor.path(name));return false;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;return true;}};
  const source=anchor.path(filename),before=await lstat(source);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw Error('Refusing linked or special set-aside source.');
  const stem='done-'+stamp+'-'+filename.slice(0,-5);let to='';
  for(const suffix of ['','-2','-3','-4','-5','-6','-7','-8','-9']){if(await absent(stem+suffix+'.json')){to=stem+suffix+'.json';break;}}
  if(!to)throw Error('No free set-aside name. Nothing was moved.');
  await anchor.assertCurrent();
  const current=await lstat(source);
  if(!current.isFile()||current.isSymbolicLink()||current.nlink!==1||!same(before,current)||!await absent(to))throw Error('Set-aside source or target changed. Nothing was moved.');
  await rename(source,anchor.path(to));await anchor.handle.sync();
  // A completed rename does not prove which file the new name holds or that the old name is free.
  const moved=await lstat(anchor.path(to));
  if(!moved.isFile()||moved.isSymbolicLink()||moved.nlink!==1||moved.dev!==before.dev||moved.ino!==before.ino||moved.size!==before.size||moved.mtimeMs!==before.mtimeMs||!await absent(filename))throw Error('Set-aside verification failed.');
  await anchor.assertCurrent();
  return {from:filename,to};
 }finally{await anchor.handle.close();}
}

/** Raw bytes only: decoding/parsing is delegated before any key worker starts. */
export async function readBoundedExchangeBytes(directory:string,filename:string){
 return readExchangeBytes(directory,filename,32768);
}
/** Only the existing encrypted proof-recovery format has a 64 KiB import. */
export async function readHinkalProofRecoveryBytes(directory:string){
 return readExchangeBytes(directory,'hinkal-local-proof-recovery.json',65536);
}
async function readExchangeBytes(directory:string,filename:string,limit:number){
 if(!/^[a-z0-9-]+\.json$/.test(filename))throw Error('Invalid exchange filename.');
 const anchor=await openExchangeDirectory(directory);
 try{
  // The Linux proc-fd anchor keeps the parent directory fixed during path lookup.
  const path=anchor.path(filename);
  const before=await lstat(path);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>limit)throw Error('Invalid bounded exchange file.');
  const handle=await open(path,flags);
  try{
   const start=await handle.stat();if(!start.isFile()||!same(before,start)||start.nlink!==1)throw Error('Exchange file changed while opening.');
   const bytes=Buffer.alloc(limit+1);let total=0;
   while(total<bytes.length){const result=await handle.read(bytes,total,bytes.length-total,total);if(!result.bytesRead)break;total+=result.bytesRead;if(total>limit)throw Error('Exchange file exceeds limit.');}
   const end=await handle.stat();
   if(total!==start.size||!same(start,end)||end.nlink!==1)throw Error('Exchange input changed while reading.');
   await anchor.assertCurrent();
   return bytes.subarray(0,total);
  }finally{await handle.close();}
 }finally{await anchor.handle.close();}
}

/** Public proof output only. The signer has exited before this operation starts. */
export async function writeBoundedExchangeBytes(directory:string,filename:string,bytes:Buffer){
 if(!/^[a-z0-9-]+\.json$/.test(filename)||bytes.length<1||bytes.length>32768)throw Error('Invalid bounded exchange output.');
 const anchor=await openExchangeDirectory(directory),temp=anchor.path(`.drivekey-${randomUUID()}.tmp`),target=anchor.path(filename);
 let published=false;
 try{
  const existing=await lstat(target).catch(e=>{if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;});
  if(existing&&(!existing.isFile()||existing.isSymbolicLink()||existing.nlink!==1))throw Error('Refusing linked or special output.');
  const file=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
  await anchor.assertCurrent();await rename(temp,target);published=true;await anchor.handle.sync();
  const fileCheck=await open(target,flags);
  try{
   const before=await fileCheck.stat();if(!before.isFile()||before.nlink!==1||before.size!==bytes.length)throw Error('Output verification failed.');
   const actual=Buffer.alloc(bytes.length+1);let total=0;
   while(total<actual.length){const r=await fileCheck.read(actual,total,actual.length-total,total);if(!r.bytesRead)break;total+=r.bytesRead;}
   if(!same(before,await fileCheck.stat())||!actual.subarray(0,total).equals(bytes))throw Error('Output verification failed.');
   await anchor.assertCurrent();
   // A valid held FD does not prove the requested filename still names that file.
   const named=await lstat(target);
   if(!named.isFile()||named.isSymbolicLink()||named.nlink!==1||!same(before,named))throw Error('Output changed during verification.');
  }finally{await fileCheck.close();}
 }finally{if(!published)await unlink(temp).catch(()=>{});await anchor.handle.close();}
}

/** Exclusive public-proof creation. A failed write can leave a new partial file;
 * retain it for inspection and never automatically replace or remove that path. */
export async function writeBoundedExchangeBytesNoReplace(directory:string,filename:string,bytes:Buffer){
 if(!Buffer.isBuffer(bytes)||!/^[a-z0-9-]+\.json$/.test(filename)||bytes.length<1||bytes.length>32768)throw Error('Invalid bounded exchange output.');
 const anchor=await openExchangeDirectory(directory);
 try{
  const target=anchor.path(filename);
  const file=await open(target,constants.O_RDWR|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{
   await file.writeFile(bytes);await file.sync();await anchor.handle.sync();
   const before=await file.stat();
   if(!before.isFile()||before.nlink!==1||before.size!==bytes.length)throw Error('Exclusive output verification failed.');
   const actual=Buffer.alloc(bytes.length+1);
   try{
    let total=0;
    while(total<actual.length){const r=await file.read(actual,total,actual.length-total,total);if(!r.bytesRead)break;total+=r.bytesRead;}
    if(!same(before,await file.stat())||!actual.subarray(0,total).equals(bytes))throw Error('Exclusive output verification failed.');
    await anchor.assertCurrent();
    const named=await lstat(target);
    if(!named.isFile()||named.isSymbolicLink()||named.nlink!==1||!same(before,named))throw Error('Exclusive output changed during verification.');
   }finally{actual.fill(0);}
  }finally{await file.close();}
 }finally{await anchor.handle.close();}
}
