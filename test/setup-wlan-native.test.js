import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
// Synthetic wlanapi.h buffers. Compile and exercise the shipped Windows decoder, never invoke WLAN.
test('Windows current-connection decoder reads each available hint without a quality or channel query',{skip:process.platform!=='win32'},()=>{
 const env={...process.env,LUMATESS_WLAN_SOURCE:fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url))};
 // Same synthetic channel-44 association as the JS detector fixture. Channel is not in the connection prefix.
 const ssid=Buffer.from(' Café 5G ').toString('base64');
 const ps=`$ErrorActionPreference='Stop'; Add-Type -Path $env:LUMATESS_WLAN_SOURCE
 $a=New-Object byte[] 604; $a[0]=1; $name=[Convert]::FromBase64String('${ssid}'); $a[520]=$name.Length; $name.CopyTo($a,524); $a[556]=1; $a[560]=2; $a[565]=0x17
 $n=[LumatessWlan]::Decode($a); if($n.ssid64 -cne '${ssid}' -or $n.bssid -cne '02:00:00:00:00:17'){throw 'identity'}
 foreach($len in 0,33){$a[520]=$len; $n=[LumatessWlan]::Decode($a); if($n.ssid64 -or $n.bssid -cne '02:00:00:00:00:17'){throw 'BSSID only'}}
 $a[520]=$name.Length; foreach($first in 0,1,255){$a[560]=$first; $a[565]=0; $n=[LumatessWlan]::Decode($a); if($n.ssid64 -cne '${ssid}' -or $n.bssid){throw 'SSID only'}}
 $n=[LumatessWlan]::Decode([byte[]]$a[0..559]); if($n.ssid64 -cne '${ssid}' -or $n.bssid){throw 'no BSSID bytes'}
 if([LumatessWlan]::Decode([byte[]]$a[0..554])){throw 'unknown association type'}
 $a[0]=4; if([LumatessWlan]::Decode($a)){throw 'disconnected'}
 $a[0]=1; $a[556]=2; if([LumatessWlan]::Decode($a)){throw 'not infrastructure'}; 'ok'`;
 assert.equal(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{env,encoding:'utf8',timeout:10000,windowsHide:true}).trim(),'ok');
});
