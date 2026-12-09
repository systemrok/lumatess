'use strict';
const {app,BrowserWindow,Menu,session,shell,dialog}=require('electron');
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
function desktopSetupOptions(){
  if(process.platform==='win32')return {};
  if(process.platform!=='darwin')return undefined;
  if(!app.isPackaged)return {host:'mac'};
  const {createMacWifiAutofill}=require('../../app/src/setup-mac.js');
  return {host:'mac',macWifiAutofill:createMacWifiAutofill()};
}
async function start(){
  const {createStudioServer}=await import('../../app/src/server.js');
  const key=randomBytes(32).toString('hex');
  server=createStudioServer({desktopModes:true,desktopPlatform:process.platform,dataDir:path.join(app.getPath('userData'),'data'),setupOptions:desktopSetupOptions(),authorizeClient:req=>req.headers['x-lumatess-session']===key});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  const ses=session.fromPartition('persist:lumatess');
  ses.setPermissionRequestHandler((_w,_p,cb)=>cb(false));ses.setPermissionCheckHandler(()=>false);
  Menu.setApplicationMenu(null);
  window=new BrowserWindow({title:'Lumatess',width:1220,height:850,minWidth:630,minHeight:480,backgroundColor:'#10171c',show:false,icon:path.join(__dirname,'lumatess.ico'),webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,webviewTag:false,webSecurity:true,devTools:false}});
  const wc=window.webContents;
  ses.webRequest.onBeforeRequest((d,cb)=>{const u=new URL(d.url);cb({cancel:!(u.origin===origin || u.protocol==='data:')});});
  ses.webRequest.onBeforeSendHeaders({urls:[origin+'/*']},(d,cb)=>{
    if(d.webContentsId!==wc.id) return cb({cancel:true});
    cb({requestHeaders:{...d.requestHeaders,'X-Lumatess-Session':key}});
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
