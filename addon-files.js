'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {crc32}=require('node:zlib');
const yauzl=require('./vendor/yauzl');
const store=require('./store');

const UNPACKED=128*1024*1024;
const LIMIT=4096;
function localFolder(value){
  return typeof value==='string' && value.length<4096 && path.isAbsolute(value)
    && !/^[\\/]{2}/.test(value) && !value.includes('\0') && !/\.asar($|[\\/])/i.test(value);
}
function safePath(value) {
  const parts=value.split('/');
  return value.length>0 && value.length<=220 && parts.length<=24 && parts.every(name=>
    name && !/[\x00-\x1f\x7f\\:*?"<>|]|[. ]$|\.asar$/i.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i.test(name));
}
class PackageError extends Error {}
async function unpack(bytes,to,key) {
  const invalid=()=>new PackageError('O ZIP está danificado ou usa um formato incompatível.');
  const unsafe=()=>new PackageError('O pacote contém nomes, links ou arquivos não permitidos.');
  const large=()=>new PackageError('O pacote ultrapassa os limites de 4.096 itens ou 128 MB extraídos.');
  if (!bytes.length || bytes.length>store.MAX_BYTES) throw invalid();
  let zip;
  try {
    zip=await yauzl.fromBufferPromise(bytes,{strictFileNames:true,validateEntrySizes:true});
    if(zip.entryCount>LIMIT)throw large();
    const files=new Map(), seen=new Set();
    let total=0;
    for await(const entry of zip.eachEntry()) {
      const name=entry.fileName;
      const kind=entry.externalFileAttributes>>>16&0xf000;
      const dir=name.endsWith('/');
      const rel=dir?name.slice(0,-1):name;
      const lower=rel.normalize('NFC').toLowerCase();
      if (!safePath(rel)||seen.has(lower)||entry.isEncrypted()||
          (kind && kind!==(dir?0x4000:0x8000))||![0,8].includes(entry.compressionMethod)) throw unsafe();
      seen.add(lower);
      total+=entry.uncompressedSize;
      if(!Number.isSafeInteger(total)||total>UNPACKED)throw large();
      if(dir||name.startsWith('__MACOSX/')||name.endsWith('.DS_Store'))continue;
      files.set(name,entry);
    }
    let prefix='';
    if(!files.has('manifest.json')){
      const nested=[...files.keys()].filter(name=>name.endsWith('/manifest.json'));
      if(key||nested.length!==1)throw new PackageError(nested.length>1?
        'Há mais de uma extensão no ZIP. Escolha uma pasta com um único manifest.json.':
        'Não encontrei o manifest.json. Selecione o pacote pronto da extensão.');
      prefix=nested[0].slice(0,-'manifest.json'.length);
    }
    if(files.get(prefix+'manifest.json').uncompressedSize>1024*1024)throw invalid();
    for(const [name,entry] of files) {
      if(!name.startsWith(prefix))continue;
      const relative=name.slice(prefix.length);
      if(relative.startsWith('_metadata/')) continue;
      const dest=path.resolve(to,relative);
      if(!dest.startsWith(to+path.sep))throw unsafe();
      await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});
      const input=await zip.openReadStreamPromise(entry);
      const file=await fs.open(dest,'wx',0o600);
      let n=0,crc=0;
      try{
        for await(const part of input) {
          n+=part.length;
          if(n>entry.uncompressedSize)throw invalid();
          crc=crc32(part,crc);
          await file.writeFile(part);
        }
      }finally{await file.close();}
      if(n!==entry.uncompressedSize||crc!==entry.crc32)throw invalid();
    }
    // Keep the verified developer identity when Electron loads a local copy.
    if(key){
      const file=path.join(to,'manifest.json');
      const m=JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''));
      if(m.key && m.key.replace(/\s/g,'')!==key)throw invalid();
      m.key=key;
      await fs.writeFile(file,JSON.stringify(m));
    }
  } catch(err) {
    if(err instanceof PackageError) throw err;
    if(['ENOSPC','EACCES','EPERM'].includes(err.code))throw new Error('Não consegui gravar a extensão. Confira as permissões e o espaço em disco.');
    throw invalid();
  } finally {zip?.close();}
}
async function readZip(filename) {
  if(!localFolder(filename)||!filename.toLowerCase().endsWith('.zip')) throw new Error('Selecione um arquivo ZIP local.');
  const info=await fs.lstat(filename);
  if(!info.isFile()||info.size>store.MAX_BYTES)throw new Error('Use um arquivo ZIP de até 64 MB.');
  const file=await fs.open(filename,'r');
  try {
    const data=Buffer.alloc(info.size);
    let offset=0;
    while(offset<data.length) {
      const {bytesRead}=await file.read(data,offset,data.length-offset,offset);
      if(!bytesRead)throw new Error('O arquivo mudou durante a leitura.');
      offset+=bytesRead;
    }
    return data;
  } finally {await file.close();}
}
async function prepare(root,payload,source,storeId) {
  const {zip,key}=storeId?store.verifyStorePackage(payload,storeId):{zip:payload};
  const importHash=createHash('sha256').update(payload).digest('hex');
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const folder=path.join(root,'bundle-'+randomUUID());
  await fs.mkdir(folder,{mode:0o700});
  try{
    await unpack(zip,folder,key);
    return {folder,source,importHash,storeId};
  }catch(error){
    await fs.rm(folder,{recursive:true,force:true});
    throw error;
  }
}
async function cleanup(root,entry,profiles){
  if(!entry?.importHash||path.dirname(entry.folder)!==root||!/^bundle-[a-f0-9-]{36}$/.test(path.basename(entry.folder)))return;
  if(profiles.some(p=>p.extensions.some(t=>t.folder===entry.folder)))return;
  await fs.rm(entry.folder,{recursive:true,force:true}).catch(()=>{});
}
module.exports={prepare,cleanup,localFolder,readZip,safePath};
