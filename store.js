'use strict';
const {createHash,createPublicKey,createVerify} = require('node:crypto');

const MAX_BYTES = 64*1024*1024;
// Chromium components/crx_file/crx_verifier.cc, production store signing key.
const PUBLISHER = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf';
const ID = /^[a-p]{32}$/;
const unsigned = () => new Error('Não foi possível validar o pacote assinado da Chrome Web Store. A instalação foi cancelada.');

function listingId(link) {
  const invalid=()=>new Error('Cole o link da página da extensão em chromewebstore.google.com/detail/…');
  if(typeof link!=='string'||link.length>4096||/[\x00-\x20\\]/.test(link.trim())) throw invalid();
  let listing;
  try {listing=new URL(link.trim());} catch {throw invalid();}
  if(listing.protocol!=='https:'||listing.username||listing.password||listing.port) throw invalid();
  const parts=listing.pathname.replace(/\/$/,'').split('/').slice(1);
  if(listing.hostname==='chrome.google.com'){
    if(parts.shift()!=='webstore') throw invalid();
  } else if(listing.hostname!=='chromewebstore.google.com') throw invalid();
  if(parts.shift()!=='detail'||![1,2].includes(parts.length)||!parts[0]||!ID.test(parts.at(-1))) throw invalid();
  return parts.at(-1);
}
function requestURL(id) {
  if (!ID.test(id)) throw new Error('ID de extensão inválido.');
  const query=new URLSearchParams({
    response:'redirect',prodversion:process.versions.chrome||'156.0.0.0',
    acceptformat:'crx3',x:'id='+id+'&installsource=ondemand&uc'
  });
  return 'https://clients2.google.com/service/update2/crx?'+query.toString();
}
function validRedirect(url) {
  return url.protocol==='https:' && !url.port && !url.username && !url.password &&
    (['clients2.google.com','clients2.googleusercontent.com','dl.google.com'].includes(url.hostname)
      || /^([a-z0-9-]+\.)+gvt1\.com$/.test(url.hostname));
}
async function getPackage(id,request=globalThis.fetch,abort) {
  let url=new URL(requestURL(id));
  const timeout=AbortSignal.timeout(60000);
  const signal=abort?AbortSignal.any([timeout,abort]):timeout;
  try {
    for(let i=0;i<5;i++){
      const response=await request(url.href,{redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',signal});
      if([301,302,303,307,308].includes(response.status)){
        await response.body?.cancel();
        const location=response.headers.get('location');
        if (!location) break;
        url=new URL(location,url);
        if (!validRedirect(url)) break;
        continue;
      }
      if(response.status!==200||!response.body){
        await response.body?.cancel();
        throw new StoreError('O Google não disponibilizou essa extensão. Confira o link ou tente o ZIP oficial do desenvolvedor.');
      }
      const over=()=>new StoreError('O pacote da extensão excede o limite de 64 MB.');
      if(Number(response.headers.get('content-length'))>MAX_BYTES){await response.body.cancel();throw over();}
      const chunks=[];
      let total=0;
      for await(const chunk of response.body) {
        total+=chunk.byteLength;
        if(total>MAX_BYTES) throw over();
        chunks.push(chunk);
      }
      if (!total) throw new StoreError('A loja não enviou o pacote desta extensão.');
      return Buffer.concat(chunks,total);
    }
  } catch(err) {
    if (abort?.aborted) throw new Error('Instalação cancelada.');
    if (err instanceof StoreError) throw err;
    throw new Error('Não foi possível baixar a extensão do Google. Verifique a internet e tente de novo.');
  }
  throw new Error('A loja redirecionou para um endereço não permitido. Instalação cancelada.');
}
class StoreError extends Error {}

// Only the bounded, length-delimited fields of Chromium's crx3.proto
// are needed. Reject ambiguous encodings and unsupported record types.
function fields(buffer){
  let index=0;
  function uint(){
    let value=0;
    for(let i=0;i<5&&index<buffer.length;i++){
      const byte=buffer[index++];
      value+=(byte&127)*2**(7*i);
      if(byte<128&&value<=0xffffffff)return value;
    }
    throw unsigned();
  }
  const map=new Map();
  let count=0;
  while(index<buffer.length) {
    const tag=uint();
    if((tag&7)!==2 || tag<8 || ++count>32)throw unsigned();
    const key=tag>>>3, size=uint();
    if(size>buffer.length-index)throw unsigned();
    if(!map.has(key))map.set(key,[]);
    map.get(key).push(buffer.subarray(index,index+size));
    index+=size;
  }
  return map;
}
function one(data,n) {
  const values=data.get(n);
  if(values?.length!==1 || !values[0].length)throw unsigned();
  return values[0];
}
function encodeId(bytes){
  return bytes.toString('hex').replace(/[0-9a-f]/g,ch=>String.fromCharCode(97+parseInt(ch,16)));
}
function verifyStorePackage(crx,id) {
  try {
    if (!ID.test(id)||crx.length>MAX_BYTES||crx.length<16||
        crx.toString('latin1',0,4)!=='Cr24'||crx.readUInt32LE(4)!==3)throw unsigned();
    const size=crx.readUInt32LE(8);
    if(!size||size>2*1024*1024||size+16>crx.length)throw unsigned();
    const header=fields(crx.subarray(12,12+size));
    const zip=crx.subarray(12+size);
    if(zip.readUInt32LE(0)!==0x04034b50)throw unsigned();
    const signed=one(header,10000);
    const declared=one(fields(signed),1);
    if(declared.length!==16||encodeId(declared)!==id)throw unsigned();
    const length=Buffer.alloc(4);
    length.writeUInt32LE(signed.length);
    let developer=null,approved=false,proofs=0;
    for (const [tag,algorithm] of [[2,'rsa'],[3,'ec']]) {
      for (const proof of header.get(tag)||[]) {
        if(++proofs>8)throw unsigned();
        const pair=fields(proof), pub=one(pair,1), signature=one(pair,2);
        if (pub.length>4096||signature.length>4096)throw unsigned();
        const key=createPublicKey({key:pub,type:'spki',format:'der'});
        if(key.asymmetricKeyType!==algorithm)throw unsigned();
        const verifier=createVerify('sha256');
        for (const bytes of [Buffer.from('CRX3 SignedData\0'),length,signed,zip]) verifier.update(bytes);
        if (!verifier.verify(key,signature)) throw unsigned();
        const fingerprint=createHash('sha256').update(pub).digest();
        if(fingerprint.toString('hex')===PUBLISHER) approved=true;
        if(fingerprint.subarray(0,16).equals(declared)) developer=pub;
      }
    }
    if(!approved||!developer)throw unsigned();
    return {zip,key:developer.toString('base64')};
  } catch {throw unsigned();}
}
module.exports={listingId,requestURL,validRedirect,getPackage,verifyStorePackage,MAX_BYTES};
