'use strict';

const { app, BrowserWindow, BaseWindow, WebContentsView, Menu, session, ipcMain, shell, dialog, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { MAX_PROFILES, validateAddress, isAllowedURL, hostLabel, clampZoom, createProfile, normalizeConfig, visibleProfiles, trim, reorderOpenProfiles } = require('./core');
const { MAX_VISIBLE, normalizeMosaic, normalizeSplit, validLayout, validLimit, parseKey, layoutApplies } = require('./ui/mosaic');
const { normalizeTheme, paletteFor } = require('./ui/themes');

const {createMeter,chooseTabs,clampVolume}=require('./resources');
const extensions=require('./extensions');

app.enableSandbox();
app.setName('NexoPlay');
app.setAppUserModelId('com.nexoplay.desktop');
app.setPath('userData', process.env.NEXOPLAY_USER_DATA || path.join(app.getPath('appData'), 'NexoPlay'));
const configFile = path.join(app.getPath('userData'), 'workspace.json');
const runtime = new Map();
const configuredSessions = new Set();
let config = normalizeConfig(null);
let win = null;
let shuttingDown = false;
let stateTimer = null;
let saveTimer = null;
let startupWarning = '';
let lastBounds = [];
let restoredInitial = false;
const shellPath = path.join(__dirname, 'ui', 'index.html');

let collect = createMeter();
let meterTimer;
let limitFrames=false, tinyFPS=15, maxPower=false;
function startMeter(){
  clearInterval(meterTimer);
  if(!win||win.isDestroyed()||win.isMinimized()||shuttingDown)return;
  collect=createMeter();
  sendMetrics();
  meterTimer=setInterval(sendMetrics,2500);
}
function sendMetrics() {
  if (!win || win.isDestroyed() || shuttingDown) return;
  try {
    const ids = [];
    for (const [id,tab] of runtime) {
      const wc=tab.view.webContents;
      if (!wc.isDestroyed()) ids.push([id,wc.getOSProcessId()]);
    }
    const sample = collect(app.getAppMetrics(),ids,performance.now());
    win.webContents.send('nexo:metrics',sample);
  } catch {
    if (!win.isDestroyed()) win.webContents.send('nexo:metrics',{cpu:null,ram:null,tabs:{}});
  }
}

function updateAudio(p, tab=runtime.get(p.id)) {
  const wc=tab?.view.webContents;
  if (!wc || wc.isDestroyed()) return;
  wc.setAudioMuted(p.muted || p.volume===0);
  wc.send('nexo:volume',p.volume);
}
function updateReduced(tab) {
  const wc=tab.view.webContents;
  if (!wc.isDestroyed()) wc.send('nexo:reduced',tab.tiny,maxPower ? 1 : limitFrames ? tinyFPS : 0);
}
function setTiny(tab,small) {
  if (!tab || isFloating(tab) || tab.tiny===small) return;
  if (small) {
    tab.normalBounds=tab.view.getBounds();
  } else if (tab.normalBounds) {
    // An off-page or unfocused tab also needs its regular viewport back.
    tab.view.setVisible(false);
    setGameBounds(tab,tab.normalBounds);
    tab.normalBounds=null;
  }
  tab.tiny=small;
  updateReduced(tab);
}
function selectAvailable() {
  const current=getActive(), next=embeddedOpenProfiles();
  if (next.length && (current?.suspended || runtime.get(current?.id)?.tiny)) {
    config.activeId=mosaicAnchor(next).id;
  }
}
function keepOneLarge(id) {
  if(!maxPower)return;
  for(const other of runtime.values()){
    if(other.id!==id && other.status==='ready' && !isFloating(other))setTiny(other,true);
  }
}
function setMaximum(enabled){
  if(maxPower===enabled)return;
  maxPower=enabled;
  for(const t of runtime.values())if(t.tiny)updateReduced(t);
}
function updateTabSize(mode,id) {
  if (mode==='normal') {
    const p=getProfile(id);
    if (!p?.open) throw new Error('A aba já foi fechada.');
    if(maxPower)return setActive(id);
    setTiny(runtime.get(id),false);
  } else {
    if (!['single','restore','others','all','max'].includes(mode)) throw new Error('Opção de tamanho inválida.');
    const list=snapshot().profiles;
    const selected=chooseTabs(list,config.activeId,mode==='max'?'all':mode,id);
    const anySmall=list.some(p=>p.tiny);
    if(!selected.length && mode!=='restore' && !(mode==='max' && anySmall)) throw new Error('Não há jogos prontos para reduzir nessa seleção.');
    if(mode==='max')setMaximum(true);
    for(const p of selected) setTiny(runtime.get(p.id),mode!=='restore');
    if(mode!=='max'&&mode!=='single')setMaximum(false);
  }
  selectAvailable();
  lastBounds=[]; reconcileViews(); changed();
}
async function suspendProfile(p) {
  const tab=runtime.get(p?.id);
  if (!p?.open || !tab || isFloating(tab)) throw new Error('Retorne a aba à janela principal antes de suspender.');
  const choice=await dialog.showMessageBox(win,{
    type:'warning',title:'Liberar memória',message:'Suspender “'+p.title+'”?',
    detail:'O jogo vai parar e a página será descarregada. Salve seu progresso antes de continuar. Ao retomar, o site será carregado de novo. Seus dados locais serão preservados.',
    buttons:['Cancelar','Suspender aba'],defaultId:0,cancelId:0,noLink:true
  });
  if (choice.response!==1 || runtime.get(p.id)!==tab || isFloating(tab) || shuttingDown) return;
  p.suspended=true;
  destroyView(p.id);
  selectAvailable();
  lastBounds=[];reconcileViews();changed();
}

async function restoreExtensions(tab,profile,ses) {
  for(const entry of profile.extensions) {
    if (!entry.enabled || runtime.get(tab.id)!==tab) continue;
    try {
      await extensions.loadSaved(ses,entry);
      if (runtime.get(tab.id)!==tab && !runtime.has(tab.id)) extensions.unload(ses,entry.id);
    } catch(err) {
      tab.extErrors[entry.id]=trim(err.message,155);
    }
  }
}
const store=require('./store');
const addonFiles=require('./addon-files');
const addonRoot=path.join(app.getPath('userData'),'ImportedExtensions');
let addonTask=null;
async function installExtension(profile,opts={}) {
  if(!profile?.open || profile.suspended)throw new Error('Escolha uma aba aberta.');
  if(addonTask)throw new Error('Já há uma instalação em andamento.');
  const targets=extensions.peersFor(profile,config.profiles,opts.group===true).map(p=>{
    const tab=runtime.get(p.id);
    if(!tab||tab.loadingExtensions||tab.extensionsBusy||tab.view.webContents.isDestroyed()) throw new Error('Aguarde o carregamento das abas e tente de novo.');
    return {tab,p,ses:tab.view.webContents.session,before:p.extensions.length,
      current:()=>!shuttingDown && p.open && runtime.get(p.id)===tab && !tab.view.webContents.isDestroyed()};
  });
  const task=new AbortController();
  addonTask=task;
  let source;
  for(const t of targets) t.tab.extensionsBusy=true;
  try{
    if(opts.mode==='store'){
      const storeId=store.listingId(opts.link);
      if(targets.every(t=>t.p.extensions.some(e=>e.id===storeId)))throw new Error('A extensão já está na lista dessas abas.');
      const data=await store.getPackage(storeId,globalThis.fetch,task.signal);
      source=await addonFiles.prepare(addonRoot,data,'Chrome Web Store\n'+storeId,storeId);
    }else if(opts.mode==='zip'||opts.mode==='drop'){
      let file=opts.filename;
      if(opts.mode==='zip'){
        const selection=await dialog.showOpenDialog(win,{title:'Abrir extensão em ZIP',buttonLabel:'Revisar extensão',
          filters:[{name:'Extensão em ZIP',extensions:['zip']}],properties:['openFile']});
        if(selection.canceled||!selection.filePaths.length)return [];
        file=selection.filePaths[0];
      }
      const data=await addonFiles.readZip(file);
      source=await addonFiles.prepare(addonRoot,data,'ZIP local • '+path.basename(file));
    }else if(opts.mode && opts.mode!=='folder')throw new Error('Origem de extensão inválida.');
    if(task.signal.aborted||!targets.every(t=>t.current()))return [];
    const [first,...rest]=targets;
    const success=await extensions.addExtension(first.ses,profile,win,dialog,()=>first.current()&&!task.signal.aborted,source,rest);
    if(!success)return [];
    changed();
    return targets.filter(t=>t.p.extensions.length>t.before).map(t=>t.p.id);
  }finally{
    for(const t of targets)t.tab.extensionsBusy=false;
    await addonFiles.cleanup(addonRoot,source,config.profiles);
    addonTask=null;pushState();
  }
}
async function manageExtension(p,action,extId) {
  const tab=runtime.get(p?.id);
  if (!tab || tab.extensionsBusy || tab.loadingExtensions) throw new Error('Aguarde a sessão ou retome a aba.');
  const ses=tab.view.webContents.session;
  const current=()=>!shuttingDown && runtime.get(p.id)===tab && p.open;
  tab.extensionsBusy=true;
  try {
    const record=p.extensions.find(entry=>entry.id===extId);
    if(!record) throw new Error('Extensão não encontrada.');
    if (action==='extension-enable') {
      await extensions.loadSaved(ses,record);
      if(!current()){extensions.unload(ses,record.id);return false;}
      record.enabled=true;
    } else {
      extensions.unload(ses,record.id);
      record.enabled=false;
      if(action==='extension-remove') {
        p.extensions=p.extensions.filter(e=>e!==record);
        await addonFiles.cleanup(addonRoot,record,config.profiles);
      }
    }
    delete tab.extErrors[record.id];
    changed();
    return true;
  } finally {tab.extensionsBusy=false;pushState();}
}
async function reloadInstalled(ids) {
  if(!Array.isArray(ids)||!ids.length||ids.length>MAX_PROFILES)throw new Error('Escolha as abas a recarregar.');
  const open=[...new Set(ids)].map(id=>getProfile(id)).filter(p=>p?.open&&!p.suspended);
  if(!open.length)throw new Error('As abas foram fechadas ou suspensas.');
  const choice=await dialog.showMessageBox(win,{type:'question',title:'Aplicar extensão',
    message:open.length===1?'Recarregar “'+open[0].title+'”?':'Recarregar '+open.length+' abas?',
    detail:'Salve o progresso do jogo antes de recarregar. Você também pode deixar para a próxima vez que abrir o site.',
    buttons:['Agora não','Recarregar'],defaultId:0,cancelId:0,noLink:true});
  if(choice.response!==1)return false;
  for(const p of open)if(p.open&&!p.suspended)retryProfile(p.id);
  return true;
}
function readConfig() {
  try { config = normalizeConfig(JSON.parse(fs.readFileSync(configFile, 'utf8'))); }
  catch (err) {
    if (err.code !== 'ENOENT') {
      // Preserve a corrupted configuration, rather than silently destroying it.
      try { fs.copyFileSync(configFile, configFile + '.recovery-' + Date.now()); } catch {}
      startupWarning = 'Não foi possível restaurar sua lista. Uma cópia de recuperação foi mantida quando possível.';
    }
  }
}
function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    const tempFile = configFile + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(tempFile, configFile);
  } catch (err) {
    console.error('Falha ao gravar configurações:', err.message);
    startupWarning = 'Não foi possível salvar a lista local. Verifique o espaço e as permissões.';
    pushState();
  }
}
function changed() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveConfig, 120);
  pushState();
}
function getProfile(id) {
  return config.profiles.find(p => p.id === id);
}
function getActive() { return getProfile(config.activeId); }
function setActive(id) {
  const p = getProfile(id);
  if (!p?.open) throw new Error('Essa aba não está aberta.');
  if(p.suspended){p.suspended=false;ensureView(p);}
  keepOneLarge(id);
  setTiny(runtime.get(p.id),false);
  config.activeId = p.id;
  if (config.mode === 'home') config.mode = 'focus';
  reconcileViews();
  changed();
}
function partitionFor(id) { return 'persist:nexo-' + id; }
function sessionFor(id) { return session.fromPartition(partitionFor(id)); }
function safeSession(id) {
  const ses = sessionFor(id);
  if (configuredSessions.has(id)) return ses;
  configuredSessions.add(id);
  // Websites do not need powerful device or OS permissions for normal browser games.
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  // The app is a gaming browser, not a downloader. Avoid silent downloads.
  ses.on('will-download', (event) => event.preventDefault());
  return ses;
}
function isFloating(tab) {
  return !!(tab?.floatingWindow && !tab.floatingWindow.isDestroyed());
}
function embeddedOpenProfiles() {
  return config.profiles.filter(p=>p.open&&!p.suspended&&!runtime.get(p.id)?.tiny&&!isFloating(runtime.get(p.id)));
}
function mosaicAnchor(peers=embeddedOpenProfiles()){
  const activeIndex=config.profiles.findIndex(p=>p.id===config.activeId);
  return peers.find(p=>p.id===config.activeId)||
    peers.find(p=>config.profiles.indexOf(p)>=activeIndex)||peers.at(-1);
}
function workspaceProfiles() {
  if(config.mode!=='grid') {
    const active=getActive();
    return active?.suspended || runtime.get(active?.id)?.tiny ? [] : visibleProfiles(config);
  }
  const embedded=embeddedOpenProfiles();
  if(!embedded.length)return [];
  // A floated selection does not consume a mosaic slot.
  return visibleProfiles({...config,profiles:embedded,activeId:mosaicAnchor(embedded)?.id});
}
function snapshot() {
  const active = getActive();
  const profiles = config.profiles.map(p => {
    const t = runtime.get(p.id);
    const wc = t?.view?.webContents;
    let currentUrl = t?.currentUrl || p.url, back = false, forward = false;
    if (wc && !wc.isDestroyed()) {
      try {
        const u = wc.getURL();
        if (isAllowedURL(u) && t.status !== 'error') currentUrl = u;
        back = wc.navigationHistory.canGoBack();
        forward = wc.navigationHistory.canGoForward();
      } catch {}
    }
    return { ...p, tiny:!!t?.tiny, extensions:p.extensions.map(({id,name,version,enabled,storeId,importHash})=>({
          source:storeId?"Chrome Web Store":importHash?"ZIP":"Pasta",
          id,name,version,enabled,error:t?.extErrors[id]||''})), loadingExtensions:!!t?.loadingExtensions,
      host: hostLabel(p.url), status: !p.open ? 'closed' : p.suspended ? 'suspended' : t?.status || 'loading',
      currentUrl, pageTitle: t?.pageTitle || '', detail: t?.detail || '',
      audible: t?.audible || false, floating: isFloating(t), back, forward };
  });
  const opened = profiles.filter(p => p.open);
  const selected = workspaceProfiles().map(p => p.id);
  return {
    profiles, activeId: active?.id || null, mode: config.mode, sidebar: config.sidebar,
    visibleIds: selected, startupWarning, version: app.getVersion(), limitFrames, tinyFPS, maxPower,
    mosaic: config.mosaic, focusCompact: config.focusCompact, theme: config.theme, floatingCount: opened.filter(p=>p.floating).length, mosaicAnchorId:mosaicAnchor()?.id||null, fullscreen: !!(win && !win.isDestroyed() && win.isFullScreen()),
    openedCount: opened.length, onlineCount: opened.filter(p => p.status === 'ready' || p.status === 'loading').length
  };
}
function pushState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('nexo:state', snapshot());
    }
  }, 30);
}
function errorText(description, code) {
  if (code === -105) return 'O domínio não foi encontrado. Confira o endereço e sua conexão.';
  if ([-106, -109, -118, -101, -102, -104, -137, -21, -7].includes(code)) return 'Não foi possível conectar ao site. Verifique a internet e tente novamente.';
  if (code <= -200 && code >= -299) return 'O site apresentou um problema de certificado. Não ignoramos avisos de segurança.';
  return 'Não foi possível carregar o site' + (description ? ' (' + trim(description, 90) + ').' : '.');
}
function installNavigationGuards(wc, tab) {
  // Navigation events in modern Electron use a details event. Accept the
  // older url argument as a harmless compatibility fallback.
  const guard = (event, legacyURL) => {
    const url = typeof event.url === 'string' ? event.url : legacyURL;
    const mainFrame = event.isMainFrame !== false;
    if (mainFrame && !isAllowedURL(url) && url !== 'about:blank') {
      event.preventDefault();
      if (tab) {
        tab.detail = 'Navegação insegura bloqueada. Use HTTPS.';
        pushState();
      }
    }
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-frame-navigate', (event, legacyURL) => {
    if (event.isMainFrame === true) guard(event, legacyURL);
  });
  wc.on('will-attach-webview', event => event.preventDefault());
  // Never allow a popup to create an unguarded, privileged renderer.
  wc.setWindowOpenHandler(({ url }) => {
    if (tab && isAllowedURL(url) && tab.popups.size < 3) {
      // Open allowed links in limited, sandboxed windows in the SAME isolated session.
      // This preserves real window.opener behavior for standard sign-in flows.
      return { action: 'allow', overrideBrowserWindowOptions: {
        width: 1000, height: 760, autoHideMenuBar: true,
        webPreferences: {
          session: wc.session, sandbox: true, contextIsolation: true,
          nodeIntegration: false, nodeIntegrationInSubFrames: false,
          webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
          backgroundThrottling: false, devTools: false
        }
      } };
    }
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => {
    if (!tab || shuttingDown) { child.destroy(); return; }
    tab.popups.add(child);
    child.setMenuBarVisibility(false);
    installNavigationGuards(child.webContents, null);
    child.on('closed', () => tab.popups.delete(child));
    // If the child tries to open other windows, decline rather than proliferate popups.
  });
}
function startLoad(tab, url) {
  const wc = tab.view.webContents;
  tab.currentUrl = url;
  tab.status = 'loading';
  tab.detail = '';
  pushState();
  wc.loadURL(url).catch(err => {
    // The regular did-fail-load event reports most failures. Aborts commonly
    // happen during redirects or when the user presses stop.
    if (shuttingDown || runtime.get(tab.id) !== tab || wc.isDestroyed() || err.code === 'ERR_ABORTED' || err.errno === -3) return;
    if (tab.status === 'loading') {
      tab.status = 'error';
      tab.detail = errorText(err.code, err.errno);
      reconcileViews();
      pushState();
    }
  });
}
function ensureView(profile,initialUrl=profile.url) {
  if (runtime.has(profile.id)) return runtime.get(profile.id);
  const ses = safeSession(profile.id);
  const view = new WebContentsView({ webPreferences: {
    session: ses, nodeIntegration: false, nodeIntegrationInSubFrames: false,
    preload: path.join(__dirname,'game-preload.js'),spellcheck:false,
    additionalArguments:['--nexo-volume='+profile.volume],
    contextIsolation: true, sandbox: true, webSecurity: true,
    allowRunningInsecureContent: false, backgroundThrottling: false, webviewTag: false,
    devTools: false
  } });
  const tab = { id: profile.id, view, tiny:false, extErrors:Object.create(null),
    loadingExtensions:profile.extensions.some(e=>e.enabled),status: 'loading', currentUrl: initialUrl, pageTitle: '', detail: '', audible: false, popups: new Set(), floatingWindow:null, started: Date.now() };
  runtime.set(profile.id, tab);
  const wc = view.webContents;
  view.setBackgroundColor('#10151f');
  view.setBounds({ x: 0, y: 0, width: 1040, height: 700 });
  view.setVisible(false);
  win.contentView.addChildView(view);
  installNavigationGuards(wc, tab);
  wc.setAudioMuted(profile.muted || profile.volume===0);
  wc.on('dom-ready',()=>{
    if (runtime.get(profile.id)!==tab) return;
    updateAudio(profile,tab);
    if (tab.tiny) updateReduced(tab);
  });
  wc.setBackgroundThrottling(false);
  // Electron can emit focus when a native view is shown/restored, even
  // without an interaction. Keep the saved selection through relayouts;
  // activate a game when the user actually interacts with its view.
  const activateInteractedView = () => {
    if (!tab.tiny && getProfile(profile.id)?.open && config.activeId !== profile.id &&
        (isFloating(tab) || (config.mode === 'grid' && view.getVisible()))) {
      config.activeId = profile.id;
      changed();
    }
  };
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown') activateInteractedView();
    handleShortcut(event, input, wc);
  });
  wc.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') activateInteractedView();
  });
  wc.on('did-start-loading', () => { tab.status = 'loading'; tab.detail = ''; pushState(); });
  wc.on('did-stop-loading', () => {
    if (tab.status === 'loading') {
      tab.status = 'ready';
      tab.detail = '';
      if (isAllowedURL(wc.getURL())) tab.currentUrl = wc.getURL();
    }
    if(maxPower && config.activeId!==tab.id && tab.status==='ready' && !isFloating(tab))setTiny(tab,true);
    try { wc.setZoomFactor(getProfile(tab.id)?.zoom || 1); } catch {}
    reconcileViews(); pushState();
  });
  const noteNavigation = (_event, url) => {
    // As of Electron 45, navigation completed events may provide an event
    // with url as a property; work with either signature.
    const actual = typeof url === 'string' ? url : _event?.url;
    if (isAllowedURL(actual)) { tab.currentUrl = actual; pushState(); }
  };
  wc.on('did-navigate', noteNavigation);
  wc.on('did-navigate-in-page', noteNavigation);
  wc.on('page-title-updated', (_event, title) => { tab.pageTitle = trim(title, 120); pushState(); });
  wc.on('media-started-playing', () => { tab.audible = true; pushState(); });
  wc.on('media-paused', () => { tab.audible = false; pushState(); });
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    const code = typeof errorCode === 'number' ? errorCode : event?.errorCode;
    const main = typeof isMainFrame === 'boolean' ? isMainFrame : event?.isMainFrame !== false;
    const failedURL = typeof validatedURL === 'string' ? validatedURL : event?.validatedURL;
    if (!main || code === -3 || shuttingDown || runtime.get(tab.id) !== tab) return;
    if (isAllowedURL(failedURL)) tab.currentUrl = failedURL;
    tab.status = 'error';
    tab.detail = errorText(errorDescription || event?.errorDescription, code);
    reconcileViews(); pushState();
  });
  wc.on('render-process-gone', () => {
    if (runtime.get(tab.id) !== tab || shuttingDown) return;
    tab.status = 'error'; tab.detail = 'O processo do jogo foi encerrado. Clique em Tentar novamente.';
    reconcileViews(); pushState();
  });
  // Content scripts must be registered before the first navigation.
  if (!tab.loadingExtensions) startLoad(tab,initialUrl);
  else restoreExtensions(tab,profile,ses).finally(()=>{
    tab.loadingExtensions=false;
    if (runtime.get(profile.id)===tab && !shuttingDown) startLoad(tab,tab.currentUrl);
  });
  return tab;
}
function fitFloating(tab) {
  const child=tab?.floatingWindow;
  if(!child||child.isDestroyed()||tab.view.webContents.isDestroyed())return;
  const [width,height]=child.getContentSize();
  tab.view.setBounds({x:0,y:0,width:Math.max(1,width),height:Math.max(1,height)});
  tab.view.setVisible(true);
}
function releaseFloating(tab,reattach=true) {
  const child=tab?.floatingWindow;
  if(!child)return;
  tab.floatingWindow=null;
  try {if(!child.isDestroyed())child.contentView.removeChildView(tab.view);}catch{}
  if(reattach&&win&&!win.isDestroyed()&&!shuttingDown&&runtime.get(tab.id)===tab&&!tab.view.webContents.isDestroyed()){
    // Reattach the existing WebContentsView, not a newly loaded webpage.
    win.contentView.addChildView(tab.view);
    tab.view.setVisible(false);
  }
  try{if(!child.isDestroyed())child.destroy();}catch{}
  if(reattach){
    lastBounds=[];reconcileViews();pushState();
  }
}
function floatingBounds(){
  const display=screen.getDisplayMatching(win.getBounds()).workArea;
  const width=Math.min(display.width,Math.max(340,Math.min(550,Math.round(display.width*.35))));
  const height=Math.min(display.height,Math.max(230,Math.min(390,Math.round(width*.73))));
  const offset=(Array.from(runtime.values()).filter(isFloating).length%5)*22;
  return {x:Math.max(display.x,display.x+display.width-width-18-offset),
    y:Math.max(display.y,display.y+display.height-height-18-offset),width,height};
}
function floatProfile(id){
  const p=getProfile(id);
  if(!p?.open)throw new Error('Abra a aba antes de destacá-la.');
  if(p.suspended) throw new Error('Retome a aba antes de destacar o jogo.');
  const tab=ensureView(p);
  setTiny(tab,false);
  if(isFloating(tab)){releaseFloating(tab,true);return;}
  if(tab.view.webContents.isDestroyed()||tab.status==='error')throw new Error('Recarregue a sessão antes de abrir a janela flutuante.');
  let child;
  try {
    child=new BaseWindow({
      ...floatingBounds(),title:'NexoPlay · '+p.title+' · Flutuante',show:false,
      minWidth:230,minHeight:170,resizable:true,alwaysOnTop:true,
      minimizable:true,maximizable:true,skipTaskbar:false,backgroundColor:paletteFor(config.theme).base,
      icon:path.join(__dirname,'ui','icon.png')
    });
    child.setMenuBarVisibility?.(false);
    child.setAlwaysOnTop(true);
    tab.view.setVisible(false);
    win.contentView.removeChildView(tab.view);
    child.contentView.addChildView(tab.view);
    tab.floatingWindow=child;
    child.on('resize',()=>fitFloating(tab));
    child.on('close',(event)=>{
      if(tab.floatingWindow!==child)return;
      if(shuttingDown||runtime.get(id)!==tab)return;
      event.preventDefault();
      releaseFloating(tab,true);
    });
    child.on('closed',()=>{
      if(tab.floatingWindow!==child)return;
      tab.floatingWindow=null;
      if(win&&!win.isDestroyed()&&!shuttingDown&&runtime.get(id)===tab&&!tab.view.webContents.isDestroyed()){
        win.contentView.addChildView(tab.view);
        tab.view.setVisible(false);
        lastBounds=[];reconcileViews();
      }
      pushState();
    });
    fitFloating(tab);
    child.show();
    config.activeId=id;
    lastBounds=[];reconcileViews();changed();
  }catch(err){
    tab.floatingWindow=null;
    try{if(child&&!child.isDestroyed())child.contentView.removeChildView(tab.view);}catch{}
    try{if(win&&!win.isDestroyed())win.contentView.addChildView(tab.view);}catch{}
    try{if(child&&!child.isDestroyed())child.destroy();}catch{}
    reconcileViews();
    throw new Error('Não foi possível abrir a janela flutuante: '+trim(err.message,120));
  }
}
function focusFloating(id){
  const child=runtime.get(id)?.floatingWindow;
  if(!child||child.isDestroyed())throw new Error('Essa janela flutuante não está aberta.');
  if(child.isMinimized())child.restore();
  child.show();child.focus();
}
function destroyView(id) {
  const tab = runtime.get(id);
  if (!tab) return;
  runtime.delete(id);
  if(!tab.view.webContents.isDestroyed()){
    const ses=tab.view.webContents.session;
    for (const entry of getProfile(id)?.extensions||[]){
      try{extensions.unload(ses,entry.id);}catch{}
    }
  }
  releaseFloating(tab,false);
  for (const child of tab.popups) if (!child.isDestroyed()) child.destroy();
  try {
    if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close({ waitForBeforeUnload: false });
  } catch {}
}
function openProfile(id) {
  const p = getProfile(id);
  if (!p) throw new Error('Sessão não encontrada.');
  p.open = true; p.suspended=false;
  keepOneLarge(id);
  config.activeId = id;
  if (config.mode === 'home') config.mode = 'focus';
  ensureView(p);
  reconcileViews(); changed();
}
function closeProfile(id) {
  const p = getProfile(id);
  if (!p || !p.open) return;
  const before = config.profiles.filter(item => item.open);
  const idx = before.findIndex(item => item.id === id);
  p.open = false; p.suspended=false;
  destroyView(id);
  const remaining = config.profiles.filter(item => item.open);
  if (config.activeId === id) config.activeId = remaining[Math.min(idx, remaining.length - 1)]?.id || null;
  if (!remaining.length) {config.mode = 'home';setMaximum(false);}
  else selectAvailable();
  reconcileViews(); changed();
}
function addProfile(input) {
  if (config.profiles.length >= MAX_PROFILES) throw new Error('Você atingiu o limite de 80 sessões salvas. Remova uma sessão antiga antes de adicionar outra.');
  const p = createProfile(input);
  config.profiles.push(p);
  openProfile(p.id);
  return p.id;
}
function retryProfile(id) {
  const p = getProfile(id);
  if (!p?.open) return;
  if(p.suspended) {setActive(id);return;}
  if(runtime.get(id)?.loadingExtensions)return;
  const tab = runtime.get(id);
  if (!tab || tab.view.webContents.isDestroyed()) { destroyView(id); ensureView(p); }
  else startLoad(tab, isAllowedURL(tab.currentUrl) ? tab.currentUrl : p.url);
  reconcileViews(); pushState();
}
function navigate(id, raw) {
  const p = getProfile(id);
  if (!p?.open) throw new Error('Abra uma sessão primeiro.');
  const url = validateAddress(raw);
  if(p.suspended) {p.suspended=false; changed();}
  const tab = runtime.get(p.id);
  if (!tab) ensureView(p,url);
  else {
    setTiny(tab,false);
    if(tab.loadingExtensions) tab.currentUrl=url;
    else startLoad(tab, url);
  }
  reconcileViews();
}
function setGameBounds(tab,rect) {
  const prev=tab.view.getBounds();
  if (prev.x!==rect.x||prev.y!==rect.y||prev.width!==rect.width||prev.height!==rect.height) tab.view.setBounds(rect);
}
function reconcileViews() {
  if (!win || win.isDestroyed()) return;
  const visible = new Set(workspaceProfiles().map(p => p.id));
  const [cw, ch] = win.getContentSize();
  const layouts = new Map(lastBounds.map(b => [b.id, b]));
  let pixel=0;
  for (const tab of runtime.values()) {
    if(isFloating(tab)){fitFloating(tab);continue;}
    if(tab.tiny && tab.status!=='error'){
      // Use distinct pixels along the lower border, without changing
      // timers, zoom, throttling, or the game's connection.
      setGameBounds(tab, {x:pixel++,y:Math.max(ch-1,0),width:1,height:1});
      if(!tab.view.getVisible())tab.view.setVisible(true);
      continue;
    }
    const b = layouts.get(tab.id);
    if (!b || !visible.has(tab.id) || tab.status==='error') {
      if(tab.view.getVisible())tab.view.setVisible(false);
      continue;
    }
    const x = Math.max(0, Math.min(cw, b.x)), y = Math.max(0, Math.min(ch, b.y));
    const width = Math.max(0, Math.min(cw - x, b.width)), height = Math.max(0, Math.min(ch - y, b.height));
    if (width < 10 || height < 10) { tab.view.setVisible(false); continue; }
    setGameBounds(tab,{ x, y, width, height });
    if (!tab.view.getVisible()) tab.view.setVisible(true);
  }
}
function setLayoutBounds(bounds) {
  if (!Array.isArray(bounds)) return;
  lastBounds = bounds.slice(0, MAX_VISIBLE).filter(b => b && getProfile(b.id)?.open &&
    ['x', 'y', 'width', 'height'].every(k => Number.isFinite(b[k]))).map(b => ({
      id: b.id, x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height)
    }));
  reconcileViews();
}
function moveActive(delta) {
  const opens = config.profiles.filter(p => p.open);
  if (!opens.length) return;
  const i = opens.findIndex(p => p.id === config.activeId);
  setActive(opens[(Math.max(0, i) + delta + opens.length) % opens.length].id);
}
function refreshMosaic(next = config.mosaic) {
  config.mosaic = normalizeMosaic(next);
  lastBounds = [];
  reconcileViews();
  changed();
}
function toggleArea() {
  if(config.mode==='grid')refreshMosaic({...config.mosaic,compact:!config.mosaic.compact});
  else if(config.mode==='focus'){
    config.focusCompact=!config.focusCompact;
    lastBounds=[];reconcileViews();changed();
  }
}
function toggleFullscreen(target=win) {
  if (!target || target.isDestroyed()) return;
  target.setFullScreen(!target.isFullScreen());
  pushState();
}
function applyTheme() {
  const base=paletteFor(config.theme).base;
  if(win&&!win.isDestroyed())win.setBackgroundColor(base);
  for(const tab of runtime.values()){
    if(isFloating(tab))tab.floatingWindow.setBackgroundColor?.(base);
  }
}
function handleShortcut(event, input, source) {
  if (input.type !== 'keyDown' || input.isAutoRepeat) return;
  const ctrl = input.control || input.meta;
  const key = input.key.toLowerCase();
  const sourceTab=Array.from(runtime.values()).find(t=>t.view.webContents===source);
  if (key === 'f11' && !ctrl && !input.alt) {
    event.preventDefault();
    toggleFullscreen(isFloating(sourceTab)?sourceTab.floatingWindow:win);
    return;
  }
  if (!ctrl || input.alt) return;
  if (key === 'm' && input.shift && ['grid','focus'].includes(config.mode) && !isFloating(sourceTab)) {
    event.preventDefault();
    toggleArea();
    return;
  }
  if(isFloating(sourceTab)&&key==='w'){event.preventDefault();releaseFloating(sourceTab,true);return;}
  const send = name => {
    win.webContents.focus();
    win.webContents.send('nexo:shortcut', name);
  };
  if (key === 't') { event.preventDefault(); send('new'); }
  else if (key === 'l') { event.preventDefault(); send('address'); }
  else if (key === 'w') { event.preventDefault(); if (config.activeId) closeProfile(config.activeId); win.webContents.focus(); }
  else if (key === 'tab') { event.preventDefault(); moveActive(input.shift ? -1 : 1); }
  else if (key === 'r') {
    if (source === win.webContents && config.mode === 'home') return;
    event.preventDefault(); if (sourceTab?.id||config.activeId) retryProfile(sourceTab?.id||config.activeId);
  } else if (/^[1-9]$/.test(key)) {
    const p = config.profiles.filter(p => p.open)[Number(key) - 1];
    if (p) { event.preventDefault(); setActive(p.id); }
  }
}
function installIPC() {
  function validateSender(event) {
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Origem da solicitação não autorizada.');
    }
  }
  ipcMain.handle('nexo:state', event => { validateSender(event); return snapshot(); });
  ipcMain.handle('nexo:action', async (event, input) => {
    validateSender(event);
    try {
      const { type, id, title, url, mode, value } = input || {};
      const p = getProfile(id);
      const active = getActive();
      const tab = runtime.get(id);
      const wc = tab?.view.webContents;
      switch (type) {
        case 'add': addProfile({ title, url }); break;
        case 'select': setActive(id); break;
        case 'home': config.mode = 'home'; reconcileViews(); changed(); break;
        case 'mode':
          if (!['home','focus','grid'].includes(mode)) throw new Error('Modo inválido.');
          config.mode = config.profiles.some(x => x.open) ? mode : 'home';
          reconcileViews(); changed(); break;
        case 'open': openProfile(id); break;
        case 'close': closeProfile(id); break;
        case 'duplicate': if (p) addProfile({ title: (p.title + ' · 2').slice(0, 64), url: p.url }); break;
        case 'edit':
          if (!p) throw new Error('Sessão não encontrada.');
          const address = validateAddress(url);
          p.title = trim(title, 64) || hostLabel(address);
          if(isFloating(tab))tab.floatingWindow.setTitle('NexoPlay · '+p.title+' · Flutuante');
          const addressChanged = p.url !== address;
          p.url = address;
          if (p.open && addressChanged) navigate(p.id, address);
          changed();
          break;
        case 'delete':
          if (!p) throw new Error('Sessão não encontrada.');
          // The renderer asks for explicit confirmation; keep others' data intact.
          closeProfile(id);
          config.profiles = config.profiles.filter(item => item.id !== id);
          for(const entry of p.extensions)await addonFiles.cleanup(addonRoot,entry,config.profiles);
          changed();
          try { const ses = sessionFor(id); await ses.clearStorageData(); await ses.clearCache(); }
          catch { return { ok: true, warning: 'Sessão removida da lista; alguns dados locais podem permanecer no disco.', state: snapshot() }; }
          break;
        case 'navigate': navigate(id || active?.id, url); break;
        case 'retry': retryProfile(id || active?.id); break;
        case 'back': if (wc && !wc.isDestroyed() && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
        case 'forward': if (wc && !wc.isDestroyed() && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
        case 'stop':
          if (wc && !wc.isDestroyed()) { wc.stop(); if (tab.status === 'loading') tab.status = 'ready'; pushState(); }
          break;
        case 'start': if (p?.open) navigate(p.id, p.url); break;
        case 'size-mode': updateTabSize(value,id); break;
        case 'limit-frames':
          if(typeof value==='number'){
            if(![1,5,10,15,30].includes(value))throw new Error('Taxa de quadros inválida.');
            tinyFPS=value;limitFrames=true;
          } else {
            if(maxPower)tinyFPS=1;
            limitFrames=value===true;
          }
          maxPower=false;
          for (const game of runtime.values()) if (game.tiny) updateReduced(game);
          pushState();
          break;
        case 'suspend': await suspendProfile(p); break;
        case 'resume': if (p?.open) setActive(p.id); break;
        case 'extension-add': {
          const installed=await installExtension(p,value||{});
          return {ok:true,modified:!!installed.length,installed,state:snapshot()};
        }
        case 'extension-cancel': addonTask?.abort();return {ok:true};
        case 'extension-reload': return {ok:true,modified:await reloadInstalled(value),state:snapshot()};
        case 'extension-enable':
        case 'extension-disable':
        case 'extension-remove':
          return {ok:true,modified:await manageExtension(p,type,value),state:snapshot()};
        case 'volume':
          if(!p || !Number.isFinite(value)) throw new Error('Volume inválido.');
          p.volume=clampVolume(value);
          if(p.volume>0) p.muted=false;
          updateAudio(p);changed();
          break;
        case 'mute':
          if(p){
            if(p.volume===0) {p.volume=100;p.muted=false;}
            else p.muted=!p.muted;
            updateAudio(p);changed();
          }
          break;
        case 'zoom':
          if (p) {
            p.zoom = clampZoom(value);
            if (wc && !wc.isDestroyed()) wc.setZoomFactor(p.zoom);
            changed();
          }
          break;
        case 'sidebar': config.sidebar = !config.sidebar; lastBounds = []; reconcileViews(); changed(); break;
        case 'mosaic-compact': // retain the previous action for update compatibility
        case 'area-compact': toggleArea(); break;
        case 'theme':
          config.theme=normalizeTheme(value);
          applyTheme();changed();break;
        case 'reorder-tabs':
          config.profiles=reorderOpenProfiles(config.profiles,value);
          lastBounds=[];reconcileViews();changed();break;
        case 'pip': floatProfile(id||active?.id); break;
        case 'pip-focus': focusFloating(id||active?.id); break;
        case 'mosaic-preferences':
          {
            // Only accept the explicit display preferences. The saved profile IDs,
            // cookies and session partitions remain untouched by layout changes.
            const prefs = value || {};
            const next = { ...config.mosaic };
            if (validLimit(prefs.limit)) next.limit = Number(prefs.limit);
            const peers=embeddedOpenProfiles();
            const anchor=Math.max(0,peers.findIndex(p=>p.id===mosaicAnchor(peers)?.id));
            const proposedCount=Math.min(next.limit,Math.max(0,peers.length-Math.floor(anchor/next.limit)*next.limit));
            if (layoutApplies(prefs.layout,proposedCount)) {
              next.layout=prefs.layout;
              if(proposedCount>0)next.layoutsByCount={...next.layoutsByCount,[String(proposedCount)]:prefs.layout};
            }
            if (typeof prefs.compact === 'boolean') next.compact = prefs.compact;
            if (typeof prefs.headers === 'boolean') next.headers = prefs.headers;
            if (parseKey(prefs.resetKey)) {
              next.splits = { ...next.splits };
              delete next.splits[prefs.resetKey];
            }
            refreshMosaic(next);
            // Optional, user-selected zoom affects only sessions on this page.
            if (prefs.zoom !== '' && prefs.zoom != null && Number.isFinite(Number(prefs.zoom))) {
              const zoom = clampZoom(prefs.zoom);
              for (const profile of workspaceProfiles()) {
                profile.zoom = zoom;
                const contents = runtime.get(profile.id)?.view.webContents;
                if (contents && !contents.isDestroyed()) contents.setZoomFactor(zoom);
              }
              changed();
            }
          }
          break;
        case 'mosaic-ratios':
          {
            const key = value?.key;
            const split = normalizeSplit(key, value?.split);
            if (!split) throw new Error('Proporções inválidas.');
            config.mosaic.splits = { ...config.mosaic.splits, [key]: split };
            config.mosaic = normalizeMosaic(config.mosaic);
            changed();
          }
          break;
        case 'mosaic-reset':
          {
            const key = value?.key;
            if (!parseKey(key)) throw new Error('Layout inválido.');
            const splits = { ...config.mosaic.splits };
            delete splits[key];
            refreshMosaic({ ...config.mosaic, splits });
          }
          break;
        case 'fullscreen': toggleFullscreen(); break;
        case 'page':
          {
            const current = config.mode==='grid'?embeddedOpenProfiles():config.profiles.filter(item => item.open);
            const selected=current.findIndex(item=>item.id===config.activeId);
            const index=selected>=0?selected:Math.max(0,current.findIndex(item=>item.id===mosaicAnchor(current)?.id));
            const size = config.mosaic.limit;
            const start = Math.floor(index / size) * size + (value === 'previous' ? -size : size);
            if (current[start]) setActive(current[start].id);
          }
          break;
        case 'external':
          {
            const target = tab?.currentUrl || p?.url;
            if (!isAllowedURL(target)) throw new Error('Esse endereço não pode ser aberto externamente.');
            await shell.openExternal(target);
          }
          break;
        default: throw new Error('Ação desconhecida.');
      }
      return { ok: true, state: snapshot() };
    } catch (err) { return { ok: false, error: trim(err.message, 200) || 'Não foi possível concluir essa ação.' }; }
  });
  ipcMain.on('nexo:layout', (event, bounds) => {
    try { validateSender(event); setLayoutBounds(bounds); } catch {}
  });
}
function createWindow() {
  readConfig();
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    title: 'NexoPlay · Seu espaço de jogos', width: 1360, height: 870,
    minWidth: 850, minHeight: 560, show: false, autoHideMenuBar: true,
    backgroundColor: paletteFor(config.theme).base, icon: path.join(__dirname, 'ui', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, webSecurity: true,
      webviewTag: false, backgroundThrottling: false, devTools: false
    }
  });
  win.setMenuBarVisibility(false);
  // Only load our packaged UI in the trusted shell.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('before-input-event', (event,input) => handleShortcut(event,input,win.webContents));
  win.webContents.on('did-finish-load', () => {
    if (!restoredInitial) {
      restoredInitial = true;
      for (const p of config.profiles) if (p.open && !p.suspended) ensureView(p);
      startMeter();
    }
    pushState();
  });
  win.on('minimize',()=>clearInterval(meterTimer));
  win.on('restore',startMeter);
  win.on('resize', () => reconcileViews());
  win.on('enter-full-screen', () => pushState());
  win.on('leave-full-screen', () => pushState());
  win.on('ready-to-show', () => win.show());
  win.on('close', () => {
    shuttingDown = true;
    addonTask?.abort();
    clearInterval(meterTimer);
    clearTimeout(saveTimer);
    saveConfig();
    for (const id of [...runtime.keys()]) destroyView(id);
  });
  win.on('closed', () => { win = null; });
  win.loadFile(shellPath);
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, cb) => cb(false));
    installIPC();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    clearTimeout(saveTimer);
    if (win && !win.isDestroyed()) saveConfig();
  });
}
