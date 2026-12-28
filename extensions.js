'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');
const LIMIT = 12;
const clean = s => typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,100) : '';
const {localFolder}=require('./addon-files');
async function displayName(name,folder,locale) {
  const marker=/^__MSG_([A-Za-z0-9_@]+)__$/.exec(name);
  if (!marker) return name;
  for(const lang of new Set(['pt_BR','pt',locale,'en','en_US'])) {
    if(typeof lang!=='string'||!/^[a-zA-Z0-9_-]{1,24}$/.test(lang))continue;
    try{
      const file=path.join(folder,'_locales',lang,'messages.json');
      const stat=await fs.lstat(file);
      if(!stat.isFile()||stat.size>2*1024*1024)continue;
      const dict=JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''));
      const id=Object.keys(dict).find(k=>k.toLowerCase()===marker[1].toLowerCase());
      const text=clean(dict[id]?.message);
      if(text)return text;
    }catch{}
  }
  return name;
}
function normalizeExtensions(raw) {
  if (!Array.isArray(raw)) return [];
  const result = [];
  for (const r of raw.slice(0,LIMIT)) {
    if (!localFolder(r?.folder) || !/^[a-p]{32}$/.test(r?.id) ||
        !/^[a-f0-9]{64}$/.test(r.manifestHash) || result.some(x => x.id===r.id || x.folder===r.folder)) continue;
    result.push({id:r.id, folder:r.folder, manifestHash:r.manifestHash,
      name:clean(r.name) || 'Extensão', version:clean(r.version), enabled:r.enabled === true,
      ...(/^[a-f0-9]{64}$/.test(r.importHash)?{importHash:r.importHash}:{}),
      ...(r.storeId===r.id?{storeId:r.storeId}:{})});
  }
  return result;
}
async function inspectFolder(folder) {
  if (!localFolder(folder)) throw new Error('Escolha uma pasta local de extensão.');
  let manifest, data;
  try {
    const file=path.join(folder,'manifest.json');
    const info=await fs.lstat(file);
    if (!info.isFile() || info.size>1024*1024) throw new Error();
    data=await fs.readFile(file);
    manifest=JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''));
  } catch {throw new Error('Selecione uma pasta com um manifest.json válido na raiz.');}
  const name=clean(manifest?.name), version=clean(manifest?.version);
  if (!name || !version || ![2,3].includes(manifest?.manifest_version)) throw new Error('O manifesto da extensão é inválido ou incompatível.');
  const list = value => Array.isArray(value) ? value.map(clean).filter(Boolean) : [];
  const matches=Array.isArray(manifest.content_scripts)?manifest.content_scripts.flatMap(s=>list(s?.matches)):[];
  const scopes = [...new Set([...list(manifest.permissions), ...list(manifest.host_permissions), ...matches,
    ...list(manifest.optional_permissions), ...list(manifest.optional_host_permissions)])];
  return {folder,name:await displayName(name,folder,manifest.default_locale),version,scopes,manifestHash:createHash('sha256').update(data).digest('hex')};
}
async function loadSaved(ses, record) {
  const details = await inspectFolder(record.folder);
  if (record.manifestHash !== details.manifestHash) {
    throw new Error('Manifesto alterado. Remova a extensão e carregue a pasta de novo para revisar as permissões.');
  }
  const entry = await ses.extensions.loadExtension(record.folder,{allowFileAccess:false});
  if (entry.id !== record.id) {
    ses.extensions.removeExtension(entry.id);
    throw new Error('A identificação da extensão mudou. Carregue a pasta novamente.');
  }
}
function unload(ses,id) {
  if (ses.extensions.getExtension(id)) ses.extensions.removeExtension(id);
}
function peersFor(p,profiles,group) {
  if(!group)return [p];
  const origin=new URL(p.url).origin;
  return [p,...profiles.filter(x=>x.id!==p.id&&x.open&&!x.suspended&&new URL(x.url).origin===origin)];
}
async function addExtension(ses,p,win,dialog,isCurrent,source=null,peers=[]) {
  if(!source){
    const selected=await dialog.showOpenDialog(win,{properties:['openDirectory'],title:'Escolha a pasta com manifest.json',buttonLabel:'Revisar extensão'});
    if (selected.canceled||!selected.filePaths.length||!isCurrent())return false;
    if (!localFolder(selected.filePaths[0]))throw new Error('Escolha uma pasta local de extensão.');
    const folder=await fs.realpath(selected.filePaths[0]);
    source={folder,source:folder};
  }
  const {folder,importHash,storeId}=source;
  const targets=[{ses,p,current:isCurrent},...peers].filter(t=>!t.p.extensions.some(e=>
      e.folder===folder||(storeId&&e.id===storeId)||(importHash&&e.importHash===importHash)));
  if(!targets.length)throw new Error('Esta extensão já está na lista das abas selecionadas.');
  if(targets.some(t=>t.p.extensions.length>=LIMIT))throw new Error('O limite é de 12 extensões por sessão.');
  const details=await inspectFolder(folder);
  const scopes=details.scopes.slice(0,12).join(', ') || 'Nenhuma declarada';
  const more=details.scopes.length>12?' e mais '+(details.scopes.length-12):'';
  const titles=targets.map(t=>clean(t.p.title));
  const label=titles.length===1?'“'+titles[0]+'”':titles.length+' abas de '+new URL(p.url).hostname;
  const titleList=titles.length===1?'':'\n'+titles.slice(0,8).join(' · ')+(titles.length>8?' e outras '+(titles.length-8):'');
  const choice=await dialog.showMessageBox(win,{
    type:'warning',title:'Conferir extensão',message:'Adicionar “'+details.name+'” a '+label+'?',
    detail:'Versão '+details.version+' • '+source.source+titleList+
      '\n\nPermissões e sites declarados\n'+scopes+more+
      '\n\nA extensão pode ler ou alterar páginas das contas selecionadas. Só prossiga se confiar no desenvolvedor.'+
      (importHash?'':' Alterações na pasta também serão carregadas ao reiniciar.')+
      ' Alguns recursos do Chrome podem não funcionar.',
    buttons:['Cancelar','Adicionar extensão'],defaultId:0,cancelId:0,noLink:true
  });
  const current=()=>isCurrent()&&targets.every(t=>t.current());
  if(choice.response!==1||!current())return false;
  if((await inspectFolder(folder)).manifestHash!==details.manifestHash)throw new Error('O manifesto mudou. Revise a extensão de novo.');
  const loaded=[];
  try{
    for(const t of targets){
      if(!current())throw new Error('Uma das abas mudou. Tente novamente.');
      const addon=await t.ses.extensions.loadExtension(folder,{allowFileAccess:false});
      const prior=t.p.extensions.find(e=>e.id===addon.id);
      loaded.push({...t,id:addon.id,prior});
      if(prior)throw new Error('Esta extensão já consta na sessão '+t.p.title+'. Remova a entrada anterior para trocar a versão.');
      if(storeId&&addon.id!==storeId)throw new Error('A identificação da extensão é diferente do link informado.');
    }
    if(!current())throw new Error('Uma das abas mudou. Tente novamente.');
    for(const t of loaded){
      t.p.extensions.push({id:t.id,folder,enabled:true,manifestHash:details.manifestHash,name:details.name,version:details.version,
        ...(importHash?{importHash}:{}),...(storeId?{storeId}:{})});
    }
    return true;
  }catch(err){
    for(const t of loaded.reverse()){
      try{
        unload(t.ses,t.id);
        if(t.prior?.enabled&&t.current())await loadSaved(t.ses,t.prior);
      }catch{}
    }
    throw err;
  }
}
module.exports={normalizeExtensions,inspectFolder,loadSaved,addExtension,unload,peersFor};
