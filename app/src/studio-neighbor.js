// A firmware-status reply identifies the model, not the physical cube. Use the
// local link's resolved neighbor for the already-contacted IPv4 endpoint. Never
// accept an identity asserted by browser storage, DNS or an HTTP request.
import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {isIPv4} from 'node:net';
const exec=promisify(execFile);
export function neighborMac(platform,text,ip){
  if(!isIPv4(ip)) return null;
  const rows=text.split(/\r?\n/).map(l=>l.trim().split(/\s+/)).filter(r=>platform==='darwin'?r[1]===`(${ip})`:r[0]===ip);
  if(rows.length!==1)return null;
  const r=rows[0]; let mac;
  if(platform==='linux' && r.length===6 && r[1]==='0x1' && /^0x[0-9a-f]+$/i.test(r[2]) && (Number(r[2])&2)) mac=r[3];
  if(platform==='win32' && r.length===3 && /^([0-9a-f]{2}-){5}[0-9a-f]{2}$/i.test(r[1])) mac=r[1].replaceAll('-',':');
  if(platform==='darwin' && r[2]==='at' && r[4]==='on' && /^(?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2}$/i.test(r[3])) mac=r[3].split(':').map(s=>s.padStart(2,'0')).join(':');
  return mac && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac) && mac!=='00:00:00:00:00:00' && !(parseInt(mac,16)&1) ? mac.toUpperCase():null;
}
export function neighborMatches(platform,text,ip,expected){return typeof expected==='string' && neighborMac(platform,text,ip)===expected.toUpperCase();}
export async function resolveCubeNeighbor(ip){
  try {
    if(!isIPv4(ip))return null;
    let text;
    if(process.platform==='linux')text=await readFile('/proc/net/arp','utf8');
    else if(process.platform==='win32')({stdout:text}=await exec(path.join(process.env.SystemRoot,'System32','arp.exe'),['-a',ip],{timeout:1500,maxBuffer:128*1024,windowsHide:true}));
    else if(process.platform==='darwin')({stdout:text}=await exec('/usr/sbin/arp',['-n',ip],{timeout:1500,maxBuffer:128*1024}));
    else return null;
    return neighborMac(process.platform,text,ip);
  } catch {return null;}
}
export async function verifyCubeNeighbor(ip,expected){return typeof expected==='string' && await resolveCubeNeighbor(ip)===expected.toUpperCase();}
