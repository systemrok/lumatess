'use strict';
const {app,BrowserWindow,Menu,session,shell,dialog,ipcMain}=require('electron');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const host='127.0.0.1', port=45177, origin=`http://${host}:${port}`;
const github='https://github.com/systemrok/lumatess';
let window,server;
app.setName('Lumatess');
if(process.platform==='win32') app.setAppUserModelId('Lumatess.Desktop');
if(!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.show();window.focus();}});
  app.whenReady().then(start).catch(err=>{
    dialog.showErrorBox('Lumatess could not start',err.code==='EADDRINUSE'?'The local Lumatess port (45177) is in use. Close the conflicting program and try again.':'Could not start the local application: '+err.message);
    app.quit();
  });
}
// The native window owns the live operation. Never accept a renderer-supplied target or
// finish flag. A navigation, crash or window close revokes the entire visit.
let smartVisit,operation,expiry;
function revokeOperation(){
  clearTimeout(expiry);
  if(operation)operation.revoke();
  operation=undefined;
}
function revokeSmartVisit(){
  revokeOperation();
  const old=smartVisit;smartVisit=undefined;old?.abort();
}
function foreground(visit){
  return smartVisit===visit && !visit.signal.aborted && window && !window.isDestroyed() &&
    !window.webContents.isDestroyed() && window.isVisible() && window.isFocused();
}
// The renderer may request a fixed settings pane, never a URL or a network change.
async function openSettings(permissions){
  const target=process.platform==='win32'
    ? (permissions?'ms-settings:privacy-location':'ms-settings:network-wifi')
    : (permissions?'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices'
      :'x-apple.systempreferences:com.apple.wifi-settings-extension');
  try {await shell.openExternal(target);return true;}catch{return false;}
}
let pendingWindowsAccess;
function windowsWifiAccess(){
  if(pendingWindowsAccess)return pendingWindowsAccess;
  // Keep the UI thread free while the OS owns the prompt. A timeout is not a denial.
  pendingWindowsAccess=(async()=>{
    try {
      const request=require('./win-wifi.node');
      let state=request(true);
      for(let n=0;state==='pending' && n<360;n++){
        await new Promise(resolve=>setTimeout(resolve,250));
        state=request(false);
      }
      return ['allowed','denied','restricted','pending'].includes(state)?state:'unavailable';
    } catch {return 'unavailable';}
  })().finally(()=>{pendingWindowsAccess=undefined;});
  return pendingWindowsAccess;
}
function desktopSetupOptions(){
  const smart={smartOperation:()=>operation};
  if(process.platform==='win32')return smart;
  if(process.platform!=='darwin')return undefined;
  if(!app.isPackaged)return {...smart,host:'mac'};
  const {createMacWifiAutofill}=require('../../app/src/setup-mac.js');
  return {...smart,host:'mac',macWifiAutofill:createMacWifiAutofill()};
}
// Main-process snapshot after app readiness. No renderer input, permission
// requests, profile enumeration, or connection tests. Never return raw errors.
async function desktopStartup(){
  const {screen,powerMonitor,net}=require('electron');
  const os=require('node:os');
  const run=require('node:util').promisify(require('node:child_process').execFile);
  function read(get){try{return get();}catch{return undefined;}}
  async function metadata(exe,args,env){
    try {
      const {stdout,stderr}=await run(exe,args,{env,windowsHide:true,timeout:1000,maxBuffer:4096});
      if(!stderr)return stdout.trim();
    } catch { /* Missing or blocked metadata is nonfatal. */ }
  }
  const display=read(()=>screen.getPrimaryDisplay());
  const facts={arch:process.arch,machine:read(()=>os.machine()),release:read(()=>os.release()),
    translated:read(()=>app.runningUnderARM64Translation),packaged:app.isPackaged,
    electron:process.versions.electron,chrome:process.versions.chrome,
    width:display?.size?.width,height:display?.size?.height,scale:display?.scaleFactor,
    online:read(()=>net.isOnline()),battery:read(()=>powerMonitor.isOnBatteryPower())};
  if(process.platform==='win32'){
    const root=process.env.SystemRoot;
    if(typeof root==='string' && /^[a-z]:\\Windows$/i.test(root)){
      const reg=path.join(root,'System32','reg.exe');
      const key='HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion';
      const value=async name=>{
        const output=await metadata(reg,['query',key,'/v',name,'/reg:64'],{SystemRoot:root});
        const parts=output?.split(/\r?\n/).at(-1).trim().split(/\s+/);
        if(parts?.length===3 && parts[0]===name && parts[1]===(name==='UBR'?'REG_DWORD':'REG_SZ'))return parts[2];
      };
      [facts.edition,facts.displayVersion,facts.ubr]=await Promise.all(['EditionID','DisplayVersion','UBR'].map(value));
    }
  } else if(process.platform==='darwin'){
    facts.systemVersion=read(()=>process.getSystemVersion());
    [facts.model,facts.macBuild]=await Promise.all(['hw.model','kern.osversion'].map(
      name=>metadata('/usr/sbin/sysctl',['-n',name],{})));
  }
  return facts;
}
async function start(){
  // Native metadata is optional. Start it alongside imports; only Logs waits.
  const startupFacts=desktopStartup().catch(()=>({}));
  const {createStudioServer}=await import('../../app/src/server.js');
  const {smartOperation}=await import('../../app/src/setup-session.js');
  const key=randomBytes(32).toString('hex');
  server=createStudioServer({desktopModes:true,desktopPlatform:process.platform,desktopStartup:startupFacts,dataDir:path.join(app.getPath('userData'),'data'),setupOptions:desktopSetupOptions(),authorizeClient:req=>req.headers['x-lumatess-session']===key});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  const ses=session.fromPartition('persist:lumatess');
  ses.setPermissionRequestHandler((_w,_p,cb)=>cb(false));ses.setPermissionCheckHandler(()=>false);
  Menu.setApplicationMenu(null);
  window=new BrowserWindow({title:'Lumatess',width:1220,height:1000,minWidth:630,minHeight:480,backgroundColor:'#10171c',show:false,icon:path.join(__dirname,'lumatess.ico'),webPreferences:{preload:path.join(__dirname,'smart-visit.cjs'),session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,webviewTag:false,webSecurity:true,devTools:false}});
  const wc=window.webContents;
  ipcMain.handle('smart-visit',(event,action,id)=>{
    if(!smartVisit || wc.isDestroyed() || event.sender!==wc || event.senderFrame!==wc.mainFrame ||
       new URL(event.senderFrame.url).origin!==origin)return false;
    const visit=smartVisit;
    if(action==='wifi' || action==='permissions')return foreground(visit) && openSettings(action==='permissions');
    if(action==='request-access'){
      if(process.platform!=='win32' || !app.isPackaged || operation || id!==undefined ||
         !foreground(visit) || wc.getURL()!==origin+'/#settings')return 'unavailable';
      return windowsWifiAccess();
    }
    if(action==='begin'){
      if(operation || !foreground(visit) || !['smart','ap'].includes(id))return false;
      const owner=event.senderFrame;
      const ticket=operation=smartOperation(performance.now()+(id==='smart'?60000:300000),id,
        ()=>operation===ticket && foreground(visit) && wc.mainFrame===owner &&
          new URL(owner.url).origin===origin && wc.getURL()===origin+'/#settings');
      expiry=setTimeout(()=>{if(operation===ticket)revokeOperation();},Math.ceil(ticket.stopAt-performance.now()));
      return ticket.id;
    }
    if(action==='revoke'){
      if(operation && operation.id!==id)return false;
      revokeOperation();return true;
    }
    return action==='delivered' && operation?.id===id && Boolean(operation?.deliver(performance.now()));
  });
  wc.on('did-start-navigation',(event,_url,inPlace,mainFrame)=>{
    if((event.isMainFrame ?? mainFrame) && !(event.isSameDocument ?? inPlace))revokeSmartVisit();
  });
  wc.on('dom-ready',()=>{revokeSmartVisit();smartVisit=new AbortController();});
  wc.on('render-process-gone',revokeSmartVisit);
  // AP may leave to rejoin the home WLAN. Losing the owner after handoff
  // is terminal, even if focus returns before a read settles.
  const interrupt=()=>{if(operation?.completing())revokeOperation();};
  window.on('blur',interrupt);
  window.on('hide',interrupt);
  wc.on('did-navigate-in-page',interrupt);
  wc.on('destroyed',revokeSmartVisit);
  window.on('close',revokeSmartVisit);
  ses.webRequest.onBeforeRequest((d,cb)=>{const u=new URL(d.url);cb({cancel:!(u.origin===origin || u.protocol==='data:')});});
  ses.webRequest.onBeforeSendHeaders({urls:[origin+'/*']},(d,cb)=>{
    if(d.webContentsId!==wc.id) return cb({cancel:true});
    const headers={...d.requestHeaders,'X-Lumatess-Session':key};
    for(const k of Object.keys(headers))if(k.toLowerCase()==='x-lumatess-visit')delete headers[k];
    const path=new URL(d.url).pathname;
    if(operation && d.frame===wc.mainFrame && operation.ready(performance.now()) &&
       (path==='/api/setup/claim-device' || path==='/api/setup/ap-return' || path==='/api/setup/ap-rejoin' ||
         operation.completing() && ['/api/saved-tittles','/api/probe','/api/light'].includes(path)))
      headers['X-Lumatess-Visit']=operation.id;
    cb({requestHeaders:headers});
  });
  ses.webRequest.onHeadersReceived({urls:[origin+'/*']},(d,cb)=>cb({responseHeaders:{...d.responseHeaders,'Content-Security-Policy':["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"]}}));
  wc.on('will-navigate',(e,url)=>{if(new URL(url).origin!==origin){e.preventDefault();if(url===github)void shell.openExternal(github);}});
  wc.setWindowOpenHandler(({url})=>{if(url===github)void shell.openExternal(github);return {action:'deny'};});
  wc.on('will-attach-webview',e=>e.preventDefault());
  window.once('ready-to-show',()=>window?.show());
  window.on('closed',()=>{window=null;});
  await window.loadURL(origin+'/');
}
app.on('window-all-closed',()=>app.quit());
app.on('will-quit',()=>{if(server?.listening){server.close();server.closeAllConnections();}});