// Only the private, permissionless application packages this script.
'use strict';
QA.peer = '10.77.0.91'; // synthetic saved row, never a network destination
QA.reload = QaHost.reloaded();
if (!QA.reload) {
  for (const key of ['lumatess.lamp.favorites.v1','lumatess.weather.v1','android.prefsImported.v1']) {
    localStorage.removeItem(key);
  }
  const row = {ipAddress:QA.peer,name:'Offline fixture',source:'device-status',firmwareVersionLabel:'2.10',port:9999};
  localStorage.setItem('tittleSavedDevices',JSON.stringify([row]));
  localStorage.setItem('lumatess.studio.current-device.v1',JSON.stringify({ip:QA.peer,name:row.name}));
}
window.addEventListener('error', e => { if (e instanceof ErrorEvent) QaHost.fail(); });
window.addEventListener('unhandledrejection', () => QaHost.fail());
