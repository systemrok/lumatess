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

test('Windows cached BSS decoder requires one matching infrastructure radio and a bounded complete list',{skip:process.platform!=='win32'},()=>{
 const env={...process.env,LUMATESS_WLAN_SOURCE:fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url))};
 const ps=`$ErrorActionPreference='Stop'; Add-Type -Path $env:LUMATESS_WLAN_SOURCE
 $radio='02:00:00:00:00:17'; $name='SG9tZQ=='
 function put($i,[int]$n){ [BitConverter]::GetBytes($n).CopyTo($a,$i) }
 function check($expected){ if([LumatessWlan]::DecodeFrequency($a,$radio,$name) -ne $expected){throw "unexpected frequency for $expected"} }
 $a=New-Object byte[] 730; put 0 730; put 4 2
 foreach($i in 8,368){ put $i 4; [Text.Encoding]::ASCII.GetBytes('Home').CopyTo($a,($i+4)); $a[$i+40]=2; put ($i+48) 1; put ($i+92) 2412000 }
 $a[53]=0x18; check 0
 $a[413]=0x17; check 2412
 put 460 5180000; check 5180; put 460 5955000; check 5955
 $a[53]=0x17; check 0; put 100 5955000; check 0; $a[53]=0x18
 put 460 2412001; check 0; put 460 2412000
 put 416 2; check 0; put 416 1; put 368 33; check 0; put 368 4
 $a[372]=65; check 0; $a[372]=72; check 2412
 foreach($bad in -1,0,3,2147483647){ put 4 $bad; check 0 }; put 4 2
 foreach($bad in -1,0,7,727,731,2147483647){ put 0 $bad; check 0 }; put 0 730
 $radio=''; check 0; $radio='02:00:00:00:00:17'; $a=[byte[]]$a[0..6]; check 0; 'ok'`;
 assert.equal(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{env,encoding:'utf8',timeout:10000,windowsHide:true}).trim(),'ok');
});

test('only exact, fresh 2.4 GHz infrastructure candidates leave the native cache decoder',{skip:process.platform!=='win32'},()=>{
 const env={...process.env,LUMATESS_WLAN_SOURCE:fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url))};
 const ps=`$ErrorActionPreference='Stop'; Add-Type -Path $env:LUMATESS_WLAN_SOURCE
 $a=New-Object byte[] 728; $name='SG9tZQ=='
 function put($i,[int]$n){ [BitConverter]::GetBytes($n).CopyTo($a,$i) }
 function countRows($n){$rows=[LumatessWlan]::DecodeHints($a,$name,600000000,300000000);if ($rows.Count -ne $n){throw "unexpected matches $n"};if($n -and ($rows[0].dbm -ne -55 -or $rows[0].bssid -cne '02:00:00:00:00:18')){throw 'wrong address or level'}}
 put 0 728; put 4 2
 foreach($i in 8,368){put $i 4;[Text.Encoding]::ASCII.GetBytes('Home').CopyTo($a,($i+4));$a[$i+40]=2;$a[$i+45]=24;put ($i+48) 1;put ($i+56) -55;put ($i+80) 599000000;put ($i+92) 2412000}
 $a[413]=25;put 460 5180000;countRows 1;put 460 6135000;countRows 1;put 460 2437000;countRows 2
 $a[372]=104;countRows 1;put 88 299999999;countRows 0;put 88 600000001;countRows 0;put 88 300000000;countRows 1
 function inspectRows($expected,$n){$r=[LumatessWlan]::Classify($a,$name,600000000,599500000);if($r.status -cne $expected -or $r.matches.Count -ne $n){throw $expected}}
 inspectRows 'recent' 1;put 88 599500001;inspectRows 'ok' 1
 put 88 299999999;inspectRows 'stale' 0;put 88 600000001;inspectRows 'stale' 0
 put 100 5180000;inspectRows 'other-band' 0;$a[12]=104;inspectRows 'no-match' 0
 put 4 3;inspectRows 'invalid' 0;put 4 2;$a[12]=72;put 100 2412000;put 88 300000000
 put 56 2;countRows 0;put 56 1;$a[48]=3;countRows 0;$a[48]=2;put 4 3;countRows 0; 'ok'`;
 assert.equal(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{env,encoding:'utf8',timeout:10000,windowsHide:true}).trim(),'ok');
});

test('scan wait accepts only matching ACM outcomes and preserves native failures',{skip:process.platform!=='win32'},()=>{
 const env={...process.env,LUMATESS_WLAN_SOURCE:fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url))};
 const ps=`$ErrorActionPreference='Stop'; Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE
 $a=[guid]::NewGuid(); $b=[guid]::NewGuid(); $c=[guid]::NewGuid()
 $batch=[LumatessWlan+ScanBatch]::new();$batch.Arm($a);$batch.Arm($b)
 $batch.Notify(8,7,$c,0);$batch.Notify(1,7,$a,0);$batch.Notify(8,9,$a,0)
 if ($batch.Wait(0) -or $batch.Completed.Count){throw 'unrelated notification'}
 $batch.Notify(8,8,$a,123);$batch.Notify(8,7,$a,0);$batch.Notify(8,7,$b,0)
 if (!$batch.Wait(0) -or $batch.Completed.Count -ne 1 -or $batch.Completed[0] -ne $b -or $batch.Failure.error -ne 123){throw 'per-interface outcome'}
 $batch.Arm($c);$batch.Reject($c,5);if(!$batch.Wait(0) -or $batch.Failure.status -cne 'denied'){throw 'denial'}
 $partial=[LumatessWlan+ScanBatch]::new();$partial.Arm($a);$partial.Arm($b);$partial.Notify(8,7,$a,0)
 $partial.Finish(0);$partial.Notify(8,7,$b,0)
 if ($partial.Completed.Count -ne 1 -or $partial.Completed[0] -ne $a -or $partial.Failure.status -cne 'timeout'){throw 'late completion'}; 'ok'`;
 assert.equal(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{env,encoding:'utf8',timeout:13000,windowsHide:true}).trim(),'ok');
});
