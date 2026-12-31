'use strict';
// Only Wi-Fi consent, fixed settings panes and operation lifetime cross the isolated world. No arbitrary channels,
// destination, credential access or way to approve a native decision.
const {contextBridge,ipcRenderer}=require('electron');
if(process.isMainFrame && location.origin==='http://127.0.0.1:45177'){
  contextBridge.exposeInMainWorld('lumatessSmartVisit',{
    requestWifiAccess:()=>ipcRenderer.invoke('smart-visit','request-access'),
    wifi:()=>ipcRenderer.invoke('smart-visit','wifi'),
    permissions:()=>ipcRenderer.invoke('smart-visit','permissions'),
    begin:method=>ipcRenderer.invoke('smart-visit','begin',method),
    delivered:id=>ipcRenderer.invoke('smart-visit','delivered',id),
    revoke:id=>ipcRenderer.invoke('smart-visit','revoke',id)
  });
}