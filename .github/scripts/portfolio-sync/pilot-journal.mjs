import {open,stat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';

export async function openPilotJournal(directory) {
  if (!isAbsolute(directory)) throw Error('An absolute private journal path is required.');
  const info=await stat(directory);
  if (!info.isDirectory() || (info.mode&0o077)!==0 ||
      (process.getuid && process.getuid()!==info.uid)) throw Error('The journal directory must be owner-only.');

  function pathFor(key,suffix) {
    if (typeof key!=='string' || !/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid execution key.');
    return join(directory,key+suffix);
  }

  async function record(path,state) {
    let file;
    try {
      file=await open(path,'wx',0o600);
    } catch (error) {
      if (error.code==='EEXIST') return false;
      throw error;
    }
    try {
      await file.writeFile(JSON.stringify(state)+'\n','utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    const parent=await open(directory,'r');
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
    return true;
  }

  return {
    async claim(key,{approvalDigest,reference}) {
      return record(pathFor(key,'.pending.json'),{approvalDigest,reference});
    },
    async complete(key,transactionId) {
      const pending=await stat(pathFor(key,'.pending.json'));
      if (!pending.isFile() || !transactionId) throw Error('The execution must be claimed before completion.');
      if (!await record(pathFor(key,'.verified.json'),{transactionId})) {
        throw Error('The execution is already verified.');
      }
    }
  };
}
