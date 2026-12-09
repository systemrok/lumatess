import {access,readFile,readdir} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
// Include the Windows host vNIC, not the unnumbered physical port beneath it.
// A virtual Ethernet type alone is insufficient: VPN TAP and isolated NATs also use it.
export function windowsAdapterKinds(inventory) {
  const result=new Map();
  for(const a of inventory) {
    const kind=({6:'Ethernet',71:'Wi-Fi'})[a.InterfaceType];
    if(a.HardwareInterface===true && kind) result.set(a.Name,kind);
    else if(a.HardwareInterface===false && a.InterfaceType===6 && a.DefaultRoute===true &&
      /^Hyper-V Virtual Ethernet Adapter(?: #\d+)?$/i.test(a.InterfaceDescription) &&
      !/^vEthernet \((?:Default Switch\)|WSL(?:\)|\s))/i.test(a.Name)) result.set(a.Name,'Ethernet (Hyper-V)');
  }
  return result;
}
// OS-backed positive identification; a private address or friendly name is not evidence of hardware.
const field=async file=>(await readFile(file,'utf8')).trim();
const upEthernet=async nic=>await field(`${nic}/type`)==='1' && await field(`${nic}/operstate`)==='up';
async function hasForwardingUplink(root, bridge) {
  if (!await access(`${bridge}/bridge`).then(()=>true,()=>false)) return false;
  for(const name of await readdir(`${bridge}/brif`)) {
    const member=`${root}/${name}`;
    try {
      await access(`${member}/device`);
      if(await upEthernet(member) && await field(`${bridge}/brif/${name}/state`)==='3') return true;
    } catch { /* Virtual port or changing topology: try the next member. */ }
  }
  return false;
}
export async function physicalAdapters(rows, {platform=process.platform, sysClassNet='/sys/class/net', lanBridge=process.env.LUMATESS_LAN_BRIDGE}={}) {
  const result=new Map();
  const names=new Set(rows.map(i=>i.interface));
  if(platform==='linux') {
    await Promise.all([...names].map(async name=>{
      if(!name || name.includes('/') || name==='.' || name==='..') return;
      const nic=`${sysClassNet}/${name}`;
      try {
        if(!await upEthernet(nic)) return;
        if(name===lanBridge && await hasForwardingUplink(sysClassNet,nic)) {
          result.set(name,'Ethernet (LAN bridge)'); return;
        }
        await access(`${nic}/device`);
        const wifi=await access(`${nic}/wireless`).then(()=>true,()=>false);
        result.set(name,wifi?'Wi-Fi':'Ethernet');
      } catch { /* Virtual, disconnected or removed while enumerating. */ }
    }));
  } else if(platform==='win32') {
    const cmd=`[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      $routed = @(Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object { $_.NextHop -ne '0.0.0.0' } | Select-Object -ExpandProperty InterfaceIndex)
      @(Get-NetAdapter -ErrorAction Stop | Where-Object Status -eq 'Up' | Select-Object Name,InterfaceDescription,HardwareInterface,InterfaceType,@{Name='DefaultRoute';Expression={$routed -contains $_.ifIndex}}) | ConvertTo-Json -Compress`;
    const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:8000});
    return windowsAdapterKinds([].concat(JSON.parse(stdout.trim()||'[]')));
  } else if(process.platform==='darwin') {
    const {stdout}=await exec('/usr/sbin/networksetup',['-listallhardwareports'],{timeout:4000});
    for(const [,port,name] of stdout.matchAll(/^Hardware Port: (.+)\nDevice: (en\d+)$/gm)) {
      if(!names.has(name))continue;
      if(/^(Wi-Fi|AirPort)$/i.test(port)) result.set(name,'Wi-Fi');
      else if(/Ethernet|LAN/i.test(port))result.set(name,'Ethernet');
    }
  }
  return result;
}
