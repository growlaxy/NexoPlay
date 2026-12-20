'use strict';

const { app, BrowserWindow, BaseWindow, WebContentsView, Menu, session, ipcMain, shell, dialog, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { MAX_PROFILES, validateAddress, isAllowedURL, hostLabel, clampZoom, createProfile, normalizeConfig, visibleProfiles, trim, reorderOpenProfiles } = require('./core');
const { MAX_VISIBLE, normalizeMosaic, normalizeSplit, validLayout, validLimit, parseKey, layoutApplies } = require('./ui/mosaic');
const { normalizeTheme, paletteFor } = require('./ui/themes');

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
  return config.profiles.filter(p=>p.open&&!isFloating(runtime.get(p.id)));
}
function mosaicAnchor(peers=embeddedOpenProfiles()){
  const activeIndex=config.profiles.findIndex(p=>p.id===config.activeId);
  return peers.find(p=>p.id===config.activeId)||
    peers.find(p=>config.profiles.indexOf(p)>=activeIndex)||peers.at(-1);
}
function workspaceProfiles() {
  if(config.mode!=='grid') return visibleProfiles(config);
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
    return { ...p, host: hostLabel(p.url), status: !p.open ? 'closed' : t?.status || 'loading',
      currentUrl, pageTitle: t?.pageTitle || '', detail: t?.detail || '',
      audible: t?.audible || false, floating: isFloating(t), back, forward };
  });
  const opened = profiles.filter(p => p.open);
  const selected = workspaceProfiles().map(p => p.id);
  return {
    profiles, activeId: active?.id || null, mode: config.mode, sidebar: config.sidebar,
    visibleIds: selected, startupWarning, version: app.getVersion(),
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
function ensureView(profile) {
  if (runtime.has(profile.id)) return runtime.get(profile.id);
  const ses = safeSession(profile.id);
  const view = new WebContentsView({ webPreferences: {
    session: ses, nodeIntegration: false, nodeIntegrationInSubFrames: false,
    contextIsolation: true, sandbox: true, webSecurity: true,
    allowRunningInsecureContent: false, backgroundThrottling: false, webviewTag: false,
    devTools: false
  } });
  const tab = { id: profile.id, view, status: 'loading', currentUrl: profile.url, pageTitle: '', detail: '', audible: false, popups: new Set(), floatingWindow:null, started: Date.now() };
  runtime.set(profile.id, tab);
  const wc = view.webContents;
  view.setBackgroundColor('#10151f');
  view.setBounds({ x: 0, y: 0, width: 1040, height: 700 });
  view.setVisible(false);
  win.contentView.addChildView(view);
  installNavigationGuards(wc, tab);
  wc.setAudioMuted(profile.muted);
  wc.setBackgroundThrottling(false);
  // Electron can emit focus when a native view is shown/restored, even
  // without an interaction. Keep the saved selection through relayouts;
  // activate a game when the user actually interacts with its view.
  const activateInteractedView = () => {
    if (getProfile(profile.id)?.open && config.activeId !== profile.id &&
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
  // No script injection, no game control and no interception of credentials.
  startLoad(tab, profile.url);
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
  const tab=ensureView(p);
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
  p.open = true;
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
  p.open = false;
  destroyView(id);
  const remaining = config.profiles.filter(item => item.open);
  if (config.activeId === id) config.activeId = remaining[Math.min(idx, remaining.length - 1)]?.id || null;
  if (!remaining.length) config.mode = 'home';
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
  const tab = runtime.get(id);
  if (!tab || tab.view.webContents.isDestroyed()) { destroyView(id); ensureView(p); }
  else startLoad(tab, isAllowedURL(tab.currentUrl) ? tab.currentUrl : p.url);
  reconcileViews(); pushState();
}
function navigate(id, raw) {
  const p = getProfile(id);
  if (!p?.open) throw new Error('Abra uma sessão primeiro.');
  const url = validateAddress(raw);
  const tab = ensureView(p);
  startLoad(tab, url);
  reconcileViews();
}
function reconcileViews() {
  if (!win || win.isDestroyed()) return;
  const visible = new Set(workspaceProfiles().map(p => p.id));
  const [cw, ch] = win.getContentSize();
  const layouts = new Map(lastBounds.map(b => [b.id, b]));
  for (const tab of runtime.values()) {
    if(isFloating(tab)){fitFloating(tab);continue;}
    if (!visible.has(tab.id) || tab.status === 'error') { tab.view.setVisible(false); continue; }
    const b = layouts.get(tab.id);
    if (!b) { tab.view.setVisible(false); continue; }
    const x = Math.max(0, Math.min(cw, b.x)), y = Math.max(0, Math.min(ch, b.y));
    const width = Math.max(0, Math.min(cw - x, b.width)), height = Math.max(0, Math.min(ch - y, b.height));
    if (width < 10 || height < 10) { tab.view.setVisible(false); continue; }
    tab.view.setBounds({ x, y, width, height });
    tab.view.setVisible(true);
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
        case 'mute':
          if (p) { p.muted = !p.muted; if (wc && !wc.isDestroyed()) wc.setAudioMuted(p.muted); changed(); }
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
      for (const p of config.profiles) if (p.open) ensureView(p);
    }
    pushState();
  });
  win.on('resize', () => reconcileViews());
  win.on('enter-full-screen', () => pushState());
  win.on('leave-full-screen', () => pushState());
  win.on('ready-to-show', () => win.show());
  win.on('close', () => {
    shuttingDown = true;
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
