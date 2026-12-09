'use strict';
const {app,Menu,dialog}=require('electron');

// Keep the explicit menu action independent of Smart setup's automatic attempt.
app.once('browser-window-created',()=>{
  let pending=false;
  async function allowWifiAutofill(){
    if(pending)return;
    pending=true;
    try {
      const {requestMacWifiAccess}=require('../../app/src/setup-mac.js');
      const state=await requestMacWifiAccess();
      const result={
        allowed:'Location Services access is allowed for Lumatess. An open Smart setup form waiting for permission checks the selected adapter automatically. Permission does not guarantee macOS will return the BSSID.',
        denied:'Access was denied. To review it, open System Settings → Privacy & Security → Location Services.',
        disabled:'Location Services is turned off on this Mac.',
        restricted:'Location access is restricted on this Mac.',
        undecided:'macOS reported no decision for Lumatess.'
      };
      const detail=(result[state] || 'Lumatess could not check its Location Services access.')+' You can enter the radio BSSID manually without location access.';
      await dialog.showMessageBox({type:'info',message:'Wi-Fi autofill',detail,buttons:['OK']});
    } finally {pending=false;}
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'Lumatess',submenu:[{label:'Allow Wi-Fi Autofill…',click:allowWifiAutofill},{type:'separator'},{role:'quit'}]},
    {role:'editMenu'}
  ]));
});
require('./main.cjs');
