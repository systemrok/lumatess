import net from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import { homeAddress, usableMac, observeFinAck } from './setup-ap-completion.js';
import { execFile } from 'node:child_process';
import path from 'node:path';

const AP = '192.168.1.1';
const PORT = 9999;
// The process deadline must fire before the outer snapshot guard. Socket
// and reply deadlines are independent; never use a cached route to save time.
const windowsLookupMs = 12000;
const windowsSnapshotMs = 13000;
// The report wait starts after the credential write. Only a missing report
// opens the purple window. FIN gets one deadline across all link checks.
const apReportMs = 45000;
const apPurpleWindowMs = 75000;
const apFinishMs = 70000;
// Fixed, read-only OS metadata query. Never interpolate input or spawn a shell with credentials.
// A connection profile name need not be an SSID. Resolve the *connected WLAN SSID*
// through WinRT and join that profile's adapter GUID, not the machine's default route.
const inventoryScript = `
$ErrorActionPreference = 'Stop'
$network = [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]
$rows = @(foreach ($profile in $network::GetConnectionProfiles()) {
  if (-not $profile.IsWlanConnectionProfile -or $profile.GetNetworkConnectivityLevel() -eq 'None') { continue }
  $ssid = $profile.WlanConnectionProfileDetails.GetConnectedSsid()
  if ($ssid -cne 'Tittle-AP') { continue }
  $guid = $profile.NetworkAdapter.NetworkAdapterId
  $adapter = @(Get-NetAdapter | Where-Object { ($_.InterfaceGuid -as [guid]) -eq $guid -and $_.Status -eq 'Up' })
  if ($adapter.Count -ne 1) { throw 'No unique WLAN adapter' }
  $index = $adapter[0].ifIndex
  $ips = @(Get-NetIPAddress -InterfaceIndex $index -AddressFamily IPv4 | Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource })
  $gateways = @(Get-NetRoute -InterfaceIndex $index -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -PolicyStore ActiveStore | ForEach-Object { $_.NextHop } | Select-Object -Unique)
  if ($ips.Count -ne 1 -or $gateways.Count -ne 1) { throw 'No unique WLAN binding' }
  $ip = $ips[0].IPAddress
  $same = @(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip)
  if ($same.Count -ne 1) { throw 'Ambiguous source' }
  $route = @(Find-NetRoute -RemoteIPAddress '192.168.1.1' -LocalIPAddress $ip | Where-Object { $_.PSObject.Properties['NextHop'] })
  if ($route.Count -ne 1 -or $route[0].InterfaceIndex -ne $index -or $route[0].NextHop -ne '0.0.0.0') { throw 'Not on WLAN link' }
  # Optional observed hotspot identity. The existing route/WinRT checks still
  # support reported handoffs when Windows withholds the BSSID.
  $bssid = $null
  try {
    Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE
    $snapshot = [LumatessWlan]::Inspect()
    $hits = @($snapshot.rows | Where-Object { $_.interface -eq $adapter[0].Name -and $_.localIp -eq $ip -and $_.ssid64 -ceq [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($ssid)) })
    if ($hits.Count -eq 1) { $bssid = $hits[0].bssid }
  } catch { $bssid = $null }
  [pscustomobject]@{id=$guid.ToString();ssid=$ssid;address=$ip;gateway=$gateways[0];prefix=[int]$ips[0].PrefixLength;bssid=$bssid}
})
ConvertTo-Json -Compress -InputObject $rows`;

// This first-run check needs neither the SSID nor the route to the cube. Query
// existing local Windows metadata only; never scan or infer a profile from an IP.
const earlyInventoryScript = `
$ErrorActionPreference = 'Stop'
$rows = @(foreach ($nic in @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceType -eq 71 })) {
  $index = $nic.ifIndex
  $profiles = @(Get-NetConnectionProfile -InterfaceIndex $index -ErrorAction SilentlyContinue)
  $category = if ($profiles.Count -eq 1) { [string]$profiles[0].NetworkCategory } else { 'unknown' }
  $ips = @(Get-NetIPAddress -InterfaceIndex $index -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource })
  $address = $null; $prefix = 0
  if ($ips.Count -eq 1 -and @(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ips[0].IPAddress).Count -eq 1) {
    $address = $ips[0].IPAddress; $prefix = [int]$ips[0].PrefixLength
  }
  [pscustomobject]@{profile=$category;address=$address;prefix=$prefix}
})
ConvertTo-Json -Compress -InputObject $rows`;

async function inventory(signal, runFile, monitor) {
  if (process.platform === 'darwin') {
    const {readMacAPRows} = await import('./setup-mac.js');
    return readMacAPRows({signal, monitor, run: (exe, args, opts) => new Promise((resolve, reject) =>
      runFile(exe, args, opts, (err, stdout) => err ? reject(failure()) : resolve({stdout}))) });
  }
  if (process.platform !== 'win32') return [];
  return windowsInventory(inventoryScript,signal,runFile);
}
function accessDenied(error) {
  return error?.code==='EACCES' || error?.code==='EPERM';
}
function lookupReason(error) {
  return error?.code==='AP_LOOKUP_TIMEOUT' ? 'lookup-timeout' : 'lookup-failed';
}
function windowsInventory(script,signal,runFile) {
  const psHome = path.win32.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0');
  const exe = path.win32.join(psHome, 'powershell.exe');
  const env = { LUMATESS_WLAN_SOURCE:fileURLToPath(new URL('./setup-wlan.cs',import.meta.url)), PSModulePath: path.win32.join(psHome, 'Modules'), PATH: path.win32.join(process.env.SystemRoot, 'System32') };
  for (const name of ['SystemRoot','SystemDrive','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramW6432','LOCALAPPDATA','USERPROFILE','TEMP','TMP']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  // Use a fixed typed marker, never localized stderr or text matching. The
  // optional BSSID lookup still cannot veto an otherwise valid connection.
  const query=`try {
${script}
} catch [System.UnauthorizedAccessException] { '"AP_QUERY_DENIED"' }`;
  return new Promise((resolve, reject) => runFile(exe, ['-NoProfile', '-NonInteractive', '-Command', query],
    { env, windowsHide: true, timeout: windowsLookupMs, maxBuffer: 16384, signal }, (err, stdout) => {
      let denied=accessDenied(err);
      if (!err) { try {
        const rows=JSON.parse(stdout.trim());
        if (Array.isArray(rows)) return resolve(rows);
        denied=rows==='AP_QUERY_DENIED';
      } catch {} }
      // execFile also kills on cancellation and excessive output. Never forward
      // stderr, the command, or the underlying error across the setup boundary.
      const failure = new Error('WLAN information unavailable.');
      if (!signal?.aborted && err?.killed===true && err.code!=='ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && err.code!=='ABORT_ERR')
        failure.code='AP_LOOKUP_TIMEOUT';
      if (denied) failure.code='EACCES';
      reject(failure);
    }));
}

const uint = ip => ip.split('.').reduce((v, s) => (v * 256) + Number(s), 0) >>> 0;
function binding(rows,trace=()=>{}) {
  const hits = rows.filter(r => r.ssid === 'Tittle-AP');
  if (hits.length !== 1) { trace(hits.length?'ap-conflict':'wrong-ap'); return null; }
  const { id, address, gateway, prefix } = hits[0];
  if (gateway !== AP) { trace('bad-gateway'); return null; }
  if (!id || !net.isIPv4(address) || !Number.isInteger(prefix) || prefix < 8 || prefix > 30) { trace('address'); return null; }
  const ip = uint(address), mask = (0xffffffff << (32 - prefix)) >>> 0;
  if ((ip & mask) !== (uint(AP) & mask) || address === AP || !(ip & ~mask) || (ip | mask) === -1) { trace('address'); return null; }
  return { id, address, prefix, bssid: hits[0].bssid };
}
const sameBinding = (a, b) => Boolean(a && b && a.id === b.id && a.address === b.address && a.prefix === b.prefix && a.bssid === b.bssid);

// A null observation alone is transient. Never retry a conflicting binding,
// a positive departure, a rejected read or a write. Only one read at a time.
export async function settleMacAP({read,signal,active,trace,until=Infinity,
  timing:{now=()=>performance.now(),wait=(ms,stop)=>delay(ms,undefined,{signal:stop})}={}}) {
  const end=Math.min(until,now()+10000);
  if(!(now()<end) || signal?.aborted || !active())return null;
  const timer=new AbortController();
  const scope=signal?AbortSignal.any([timer.signal,signal]):timer.signal;
  const timeout=setTimeout(()=>timer.abort(),Math.ceil(end-now()));
  const stopped=new Promise(resolve=>scope.addEventListener('abort',()=>resolve(null),{once:true}));
  const live=()=>!scope.aborted && now()<end && active();
  try {
    for(let i=0;i<10 && live();i++){
      const start=now();
      if(i)trace('mac-ap-retry');
      const value=await Promise.race([read(scope,end),stopped]);
      if(!live())break;
      if(value!==null)return value;
      const next=start+1000;
      if(i===9 || next>=end)break;
      const pause=Math.ceil(next-now());
      if(pause>0)await Promise.race([wait(pause,scope),stopped]);
    }
  } catch(error) {
    if(!scope.aborted)throw error;
  } finally {
    clearTimeout(timeout);timer.abort();
  }
  if(!signal?.aborted && active())trace('mac-ap-expired');
  return null;
}

// Compare two *validated* binding() results. Never adopt a new radio, adapter
// or subnet prefix; a new lease cannot receive the originally addressed report.
export function apRejoinMode(initial, current) {
  if (!usableMac(initial?.bssid) || initial.bssid !== current?.bssid ||
      typeof initial.id !== 'string' || !initial.id.trim() || initial.id !== current.id ||
      !Number.isInteger(initial.prefix) || initial.prefix !== current.prefix ||
      !net.isIPv4(initial.address) || !net.isIPv4(current.address)) return null;
  return initial.address === current.address ? 'rearm' : 'purple-only';
}

export function apCycleUntil(now, deadline) {
  if (!Number.isFinite(now) || !Number.isFinite(deadline) || now >= deadline) return null;
  return Math.min(now + 11000, deadline);
}

// This grants no completion or handoff. Only the session may offer an
// independent, user-initiated home check within the same authorized visit.
export function apRecoveryEligible({credentialAck, proof, written, bytes, reply, completion,
  blocked, drained, authorized, now, deadline}) {
  return credentialAck === true && (proof === 'report' || proof === 'purple') &&
    written === true && bytes === 0 && ['eof','timeout','lost'].includes(reply) &&
    completion === 'unconfirmed' && blocked === false && drained === true && authorized === true &&
    Number.isFinite(now) && Number.isFinite(deadline) && now < deadline;
}

// observeFinAck returns strict true/false; only the bounded read can return
// null. Include bytes seen through the duplicate drain, not merely at EOF.
export function apReplyKind(confirmed, bytes, terminal) {
  if (confirmed === true && bytes === ACK.length) return 'ack';
  if (bytes === 0 && confirmed === null) return 'timeout';
  if (bytes === 0 && confirmed === false && (terminal === 'eof' || terminal === 'lost')) return terminal;
  return 'mismatch';
}

// Android SDK ee2ba33b896bc542f209e9d38f470e4464f04fba:
// tittlesdk/.../StandardConfig.java and TittleCommands.java. Unlike the iOS
// variant, Android puts CRLF directly after the four handset IPv4 octets.
const ACK = Buffer.from([0, 0, 13, 10]);
const FIN = Buffer.from([0x70, 9, 13, 10]);
function configPacket(ssid, password, address) {
  const n = Buffer.byteLength(ssid), p = Buffer.byteLength(password);
  const packet = Buffer.alloc(n + p + 10);
  packet.set([0x70, 7]); packet.write(ssid, 2); packet.write(password, n + 3);
  packet.set(address.split('.').map(Number), n + p + 4);
  packet.set([13, 10], packet.length - 2);
  return packet;
}

// Two header bytes, up to 20 UTF-8 name bytes, NUL, MAC, IPv4, CRLF.
const maxReportBytes = 2 + 20 + 13;
export function parseReport(data) {
  if (!Buffer.isBuffer(data) || data.length > maxReportBytes) return null;
  const zero = data.indexOf(0, 2);
  if (zero <= 2 || data.length !== zero + 13 || data[0] !== 0x70 || data[1] !== 8 ||
      data.at(-2) !== 13 || data.at(-1) !== 10) return null;
  let name;
  try {
    name = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data.subarray(2,zero));
    if (!name.trim() || /[\p{Cc}\p{Cf}\u2028\u2029\ufffd]/u.test(name)) return null;
  } catch { return null; }
  const ip = [...data.subarray(zero + 7, zero + 11)].join('.');
  const mac = data.subarray(zero + 1, zero + 7).toString('hex').match(/../g).join(':');
  return homeAddress(ip) && usableMac(mac) ? {ip,mac,name} : null;
}

// One reader per admitted callback. A fragment remains pending even if its
// peer disappears. Only a complete, byte-identical second frame is a duplicate.
export function createAPReports() {
  let first, report, pending = 0, duplicates = 0, sealed = false, conflict = false, lost = false;
  const blocked = () => pending > 0 || conflict || lost;
  return {
    get blocked() { return blocked(); },
    get reported() { return Boolean(report); },
    veto() { lost = true; },
    // Once Finish starts, only identical duplicates of an existing report
    // are permissible. A late first report cannot choose a different path.
    seal() { sealed = true; },
    begin() {
      pending++;
      let data = Buffer.alloc(0), done = false;
      return chunk => {
        if (done || !Buffer.isBuffer(chunk) || data.length + chunk.length > maxReportBytes) {
          lost = true;
          done = true;
          return 'invalid';
        }
        data = Buffer.concat([data, chunk]);
        const parsed = parseReport(data);
        if (!parsed) return 'fragment';
        done = true;
        pending--;
        if (sealed && !first || first && ++duplicates > 16) { lost = true; return 'invalid'; }
        if (!first) { first = data; report = parsed; }
        else if (!first.equals(data)) { conflict = true; return 'invalid'; }
        return 'reported';
      };
    },
    result(completion, finishAttempted) {
      const outcome = {completion};
      if (finishAttempted !== undefined) outcome.finishAttempted = finishAttempted;
      // Once FIN is written, keep its actual outcome. The session's incomplete
      // path denies both direct handoff and no-report recovery without retrying.
      if (blocked()) return {ip:null, ...outcome, ...(conflict && completion === 'not-sent'
        ? {ambiguous:true} : {incompleteReport:true})};
      return {...(report ?? {ip:null}), ...outcome};
    },
  };
}

const failure = () => new Error('Tittle AP setup could not be completed.');
function validFields(ssid, password) {
  const validText = (text, min, max) => typeof text === 'string' && !/[\0\r\n\uD800-\uDFFF]/u.test(text) &&
    Buffer.byteLength(text) >= min && Buffer.byteLength(text) <= max;
  return validText(ssid, 1, 32) && !!ssid.trim() && ssid !== 'Tittle-AP' &&
    (password === '' || validText(password, 8, 63));
}

export function createAPBackend({ runFile = execFile, inventory: inspect = (signal, monitor) => inventory(signal, runFile, monitor), makeSocket = () => new net.Socket(),
  earlyInventory = signal => windowsInventory(earlyInventoryScript,signal,runFile), receiverMs = 1500,
  makeServer = () => net.createServer(), stepMs = 8000, reportMs = apReportMs, purpleMs = apPurpleWindowMs, platform = process.platform,
  snapshotMs = platform === 'win32' ? windowsSnapshotMs : stepMs,
  finMs = apFinishMs, drainMs = 1000, timing } = {}) {
  let checked, generation = 0;
  // Windows may ask whether this executable can receive the AP callback. Bind
  // the same private interface/port used at Send, without sending or accepting data.
  async function checkReceiver(address, signal) {
    if (signal?.aborted) return 'unavailable';
    const server=makeServer();
    const scope=new AbortController();
    server.on('connection', peer=>peer.destroy());
    return new Promise(resolve=>{
      let closing=false;
      const done=reason=>{clearTimeout(timer);signal?.removeEventListener('abort',stop);resolve(signal?.aborted?'unavailable':reason);};
      const stop=()=>finish('unavailable');
      const timer=setTimeout(()=>{stop();done('unavailable');},receiverMs);
      function finish(reason) {
        if (closing) return;
        closing=true;
        // Cancel a pending listen as well as closing an already-bound socket.
        try { server.close(err=>done(err && reason==='checked'?'unavailable':reason)); } catch {done('unavailable');}
        scope.abort();
      }
      signal?.addEventListener('abort',stop,{once:true});
      const refused=err=>finish(err?.code==='EADDRINUSE'?'port-busy':accessDenied(err)?'ap-bind-denied':'unavailable');
      server.on('error',refused);server.once('listening',()=>finish('checked'));
      try {server.listen({host:address,port:PORT,exclusive:true,signal:scope.signal});} catch (err) {refused(err);}
    });
  }
  async function preflightAP(signal) {
    let profile='unknown';
    const result=reason=>({ready:reason==='checked',profile,reason});
    try {
      if (signal?.aborted) return result('unavailable');
      const rows=await earlyInventory(signal);
      if (signal?.aborted || !Array.isArray(rows)) return result('unavailable');
      if (rows.length!==1) return result(rows.length?'ambiguous':'no-wifi');
      const {address,prefix,profile:category}=rows[0];
      if (['Private','Public'].includes(category)) profile=category;
      if (profile!=='Private') return result('profile');
      if (!net.isIPv4(address) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address) ||
          !Number.isInteger(prefix) || prefix<1 || prefix>30) return result('address');
      const hosts=2**(32-prefix)-1, suffix=uint(address)&hosts;
      if (!suffix || suffix===hosts) return result('address');
      return result(await checkReceiver(address,signal));
    } catch (error) {
      if (signal?.aborted) return result('unavailable');
      return result(accessDenied(error)?'ap-query-denied':lookupReason(error));
    }
  }
  async function checkAP(signal, prepareReceiver=false, trace=()=>{}) {
    const revision = ++generation;
    checked = null; // a failed or outstanding form check cannot be used to send
    try {
      const found = platform==='darwin' && !prepareReceiver
        ? await settleMacAP({signal,timing,trace,active:()=>revision===generation,
          read:async stop=>{
            let issue;
            const rows=await inspect(stop,{issue:code=>{issue=code;},away:()=>{}});
            if(stop.aborted || revision!==generation)return null;
            if(!rows.length){
              trace(issue || 'mac-ap-unknown');
              return ['mac-ap-other','mac-ap-disconnected','mac-ap-ambiguous','mac-ap-changed'].includes(issue)?false:null;
            }
            return binding(rows,trace) ?? false;
          }})
        : binding(await inspect(signal),trace);
      if (revision !== generation || signal?.aborted) return { ready: false };
      if (prepareReceiver && found) {
        const reason=await checkReceiver(found.address,signal);
        if(reason!=='checked'){trace(reason==='unavailable'?'bind-failed':reason);return {ready:false};}
      }
      if (revision !== generation || signal?.aborted) return {ready:false};
      checked = found;
      if(found)trace('ap-ready',{ssid:'Tittle-AP',localIp:found.address,bssid:found.bssid});
      return { ready: Boolean(found) };
    } catch (error) {
      if(!signal?.aborted){
        if(prepareReceiver && accessDenied(error))trace('ap-query-denied');
        else trace(lookupReason(error));
      }
      return { ready: false };
    }
  }

  async function runAP({ ssid, password, signal, onStage, onNetworkEvent: note = () => {}, onAPBinding, onAwaitPurple, purple, authorized, onRejoin, stopAt = Infinity } = {}) {
    if (!validFields(ssid, password)) throw failure();
    const form = checked, revision = generation; // never accept a binding from the client
    if (authorized && !form) throw failure();
    checked = null;
    const reports = createAPReports();
    const scope = new AbortController(), sockets = new Set();
    const stop = () => scope.abort(); // never propagate raw errors, OS output or signal.reason
    const halted = new Promise((_, reject) => scope.signal.addEventListener('abort', () => reject(failure()), { once: true }));
    halted.catch(() => {});
    const timeout = Object.assign(failure(), {code:'AP_TIMEOUT'});
    // Attach immediately: a rejected UI signal is never authorization (or an unhandled rejection).
    const watch = typeof onRejoin === 'function';
    let purpleOffered = false, clickSettled = false;
    const click = typeof purple?.then === 'function' ? Promise.resolve(purple).then(value => {
      clickSettled = true;
      return value === true && (!watch || purpleOffered);
    }, () => { clickSettled = true; return false; }) : null;
    if (stopAt !== Infinity && !Number.isFinite(stopAt)) throw failure();
    if (watch && (!Number.isFinite(stopAt) || typeof authorized !== 'function')) throw failure();
    let apFailure;
    let listener, packet, submitted = false, finishAttempted = false, deadline = stopAt;
    function live() {
      if (scope.signal.aborted || revision !== generation || (watch && authorized() !== true)) throw failure();
      if (performance.now() >= deadline) throw timeout;
    }
    function stage(name) { live(); onStage?.(name); live(); }
    async function bounded(work, ms = stepMs, nullable = false) {
      let timer;
      try {
        live();
        return await Promise.race([halted, work, new Promise((resolve, reject) => {
          timer = setTimeout(() => nullable ? resolve(null) : reject(timeout), Math.min(ms, deadline - performance.now()));
        })]);
      } finally { clearTimeout(timer); }
    }
    function track(socket) {
      sockets.add(socket);
      socket.on('error', () => {}); // pre/post-write errors handled by connect/write or their bounds
      socket.once('close', () => sockets.delete(socket));
      return socket;
    }
    async function connect(address, prepare, step = 'credentials') {
      live(); const socket = track(makeSocket());
      socket.on('error', err => note(step, 'local', 'socket-error', err?.code));
      prepare?.(socket);
      await bounded(new Promise((resolve, reject) => {
        socket.once('connect', resolve); socket.once('error', reject);
        socket.connect({host: AP, port: PORT, family: 4, localAddress: address});
      }));
      if (socket.localAddress !== address || socket.remoteAddress !== AP) throw failure();
      return socket;
    }
    function write(socket, data, address, step, beforeWrite) {
      live();
      if (reports.blocked || (authorized && !authorized()) || revision !== generation || socket.destroyed || socket.writable === false || socket.writableEnded ||
          socket.localAddress !== address || socket.remoteAddress !== AP) throw failure();
      return bounded(new Promise((resolve, reject) => {
        note(step,'send','attempt');
        if (step==='credentials') stage('attempted');
        live();
        if (reports.blocked) throw failure();
        beforeWrite?.();
        socket.write(data, err => {
          if (err) { note(step,'local','write-error',err.code); reject(failure()); } else resolve();
        });
      }));
    }
    try {
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      stage('checking-ap');
      const rejected = reason => {
        if (platform==='win32' && !submitted) apFailure=reason;
        stage(reason);
      };
      const snapshot = async () => {
        let rows;
        try {
          rows=await bounded(inspect(scope.signal), snapshotMs);
          if (!Array.isArray(rows)) throw failure();
        } catch (error) {
          if (!scope.signal.aborted) rejected(error===timeout?'lookup-timeout':lookupReason(error));
          throw error;
        }
        const found=binding(rows,rejected);
        if (!found) throw failure();
        return found;
      };
      const changed = () => { rejected('adapter-changed'); throw failure(); };
      const initial = await snapshot();
      if (!initial || revision !== generation || (form !== undefined && !sameBinding(form, initial))) changed();
      live(); onAPBinding?.(initial.id,initial.bssid); live();
      const { address } = initial;
      let active = initial;
      async function recheck() {
        const now = await snapshot();
        if (revision !== generation || !sameBinding(active, now)) changed();
        live();
      }
      const candidate = Promise.withResolvers();
      const result = completion => reports.result(completion, click ? finishAttempted : undefined);
      async function listenForReports() {
        live();
        const server = listener = makeServer(); server.maxConnections = 4;
        server.on('close', () => {
          if (server === listener && !scope.signal.aborted) reports.veto();
        });
        server.on('drop', peer => {
          if (submitted && peer?.remoteAddress === AP && peer.localAddress === address) reports.veto();
        });
        server.on('connection', peer => {
          track(peer);
          if (server !== listener) { peer.destroy(); return; }
          if (!submitted || scope.signal.aborted || peer.remoteAddress !== AP || peer.localAddress !== address) return peer.destroy();
          const read = reports.begin();
          peer.on('data', chunk => {
            if (scope.signal.aborted || server !== listener) return peer.destroy();
            const first = !reports.reported;
            const status = read(chunk);
            note('address-report','receive',status);
            if (status === 'invalid') return peer.destroy();
            // Keep observing the readable side for a split trailer. Closing the
            // writable half lets a sender waiting for EOF release the connection.
            if (status === 'reported') {
              candidate.resolve(true);
              if (first) { try { stage('report-received'); } catch { stop(); } }
              peer.end?.();
            }
          });
        });
        // Only bind failures before listening are eligible for a no-send retry.
        try {
          await bounded(new Promise((resolve,reject) => {
            server.once('error',reject);
            server.once('listening',()=>{
              server.off('error',reject);
              server.on('error', () => finishAttempted ? reports.veto() : stop());
              resolve();
            });
            server.listen({host: address, port: PORT, exclusive: true, signal: scope.signal});
          }));
        } catch(error) {
          if(!scope.signal.aborted)rejected(error?.code==='EADDRINUSE'?'port-busy':'bind-failed');
          throw error;
        }
      }
      function retireListener() {
        const old = listener;
        listener = null;
        old?.close();
      }
      async function restoreReports(mode) {
        if (mode === 'purple-only') {
          stage('report-address-changed');
          return null;
        }
        if (mode !== 'rearm') throw failure();
        await listenForReports();
        const until = apCycleUntil(performance.now(), deadline);
        stage('report-rearmed');
        return until;
      }
      await listenForReports();
      const socket = await connect(address);
      // The public AP protocol has no pre-credential challenge. Its first reply is the four-byte ACK.
      let ack = Buffer.alloc(0);
      socket.on('data', chunk => {
        if (!submitted || ack.length + chunk.length > ACK.length) { note('credentials','receive','invalid'); return stop(); }
        ack = Buffer.concat([ack, chunk]);
        if (!ACK.subarray(0, ack.length).equals(ack)) {
          if (ack.length===4 && ack[0]===0 && ack[2]===13 && ack[3]===10) note('credentials','receive','rejected',ack[1]);
          else note('credentials','receive','invalid');
          return stop();
        }
        note('credentials','receive',ack.length===ACK.length ? 'acknowledged' : 'fragment');
        if (ack.length === ACK.length) socket.destroy();
      });
      stage('sending-credentials');
      await recheck(); // after connect and any stage callbacks, immediately before writing
      packet = configPacket(ssid, password, address);
      submitted = true;
      await write(socket, packet, address, 'credentials');
      packet.fill(0); packet = null;
      stage('waiting-for-cube');
      const reportUntil = performance.now() + Math.min(reportMs, apReportMs);
      const purpleBudget = Math.min(purpleMs, apPurpleWindowMs);
      // The wait is never renewed by a recheck, a second loss or a new prompt.
      const waitUntil = Math.min(stopAt, reportUntil + (click ? purpleBudget : 0));
      if (watch) deadline = waitUntil;
      let until = reportUntil, rearmed = false, purpleConfirmed = false;
      const permission = click?.then(allowed => allowed || candidate.promise);

      // Passive metadata only. Serialize the OS reads, cancel each at its own
      // bound and never supply a cached route to rejoin or either FIN check.
      const away = Symbol('confirmed departure');
      async function readLink(end, windowSignal=scope.signal) {
        live();
        const probe = new AbortController();
        const remaining = end - performance.now();
        if (remaining <= 0) return undefined;
        let rows,issue,left=false;
        try {
          const monitor=platform==='darwin'?{id:initial.id,away:()=>{left=true;},issue:code=>{issue=code;}}:undefined;
          rows = await bounded(inspect(AbortSignal.any([windowSignal, probe.signal]),monitor),
            Math.min(remaining, snapshotMs));
          live();
        } catch (error) {
          live();
          if (error === timeout && remaining <= snapshotMs) return undefined; // phase ended
          if(platform==='darwin' && !windowSignal.aborted)stage(error===timeout?'lookup-timeout':'lookup-failed');
          return null; // uncertain, never evidence of departure or authority to send
        } finally { probe.abort(); }
        live();
        if(windowSignal.aborted)return undefined;
        if(issue)stage(issue);
        if(left)return away;
        if (!Array.isArray(rows) || issue==='mac-ap-ambiguous' || issue==='mac-ap-changed') throw failure();
        if (!rows.length) return null;
        const current = binding(rows, rejected);
        if (!current) throw failure(); // conflicting or invalid observations
        if (platform==='darwin' && current.id===initial.id && usableMac(initial.bssid) && !usableMac(current.bssid)) {
          stage('mac-ap-radio');return null;
        }
        return current;
      }
      async function waitForDecision(until) {
        // With a changed lease there is no listener. Only the current prompt
        // can supply permission, and a negative answer is terminal.
        const decision = !listener ? click : purpleOffered ? Promise.race([candidate.promise, permission]) : candidate.promise;
        while (performance.now() < until) {
          const remaining = until - performance.now();
          const choice = await bounded(decision, watch ? Math.min(remaining, 2000) : remaining, true);
          if (choice === true) return performance.now() < until ? 'ready' : 'expired';
          if (choice === false && !listener) return 'denied';
          if (!watch || remaining <= 2000 || performance.now() >= until) break;
          const current = await readLink(until);
          if (current === undefined) break;
          if (current===away)return 'away';
          if (!sameBinding(active, current)) {
            if(platform==='darwin' && !current)return 'uncertain';
            if (current && !apRejoinMode(initial, current)) return platform==='darwin' && current.id===initial.id && usableMac(current.bssid) && current.bssid!==initial.bssid?'away':'invalid';
            return 'lost';
          }
        }
        return 'expired';
      }
      for (;;) {
        const decision = await waitForDecision(until);
        live();
        if (decision === 'invalid' || decision === 'denied') return result('not-sent');
        if (['lost','uncertain','away'].includes(decision)) {
          // Never transfer a pending reader, old report or consumed purple
          // choice across links. Only inconclusive Mac reads can settle automatically.
          retireListener();
          socket.destroy();
          purpleOffered = false;
          if (!ack.equals(ACK) || reports.blocked || reports.reported || clickSettled ||
              !usableMac(initial.bssid)) return result('not-sent');
          let current,reason=decision==='away'?'away':platform==='darwin'?'uncertain':'lost';
          // Only a new, exact binding can clear uncertainty automatically. Keep
          // the listener retired and the original phase deadline throughout.
          let automatic=false;
          if(decision==='uncertain'){
            stage('ap-link-checking');
            current=await settleMacAP({signal:scope.signal,until,timing,trace:stage,
              active:()=>{live();return !clickSettled && !reports.blocked && !reports.reported;},
              read:(stop,end)=>readLink(end,stop)});
            live();
            if(performance.now()>=until || clickSettled || reports.blocked || reports.reported)return result('not-sent');
            automatic=sameBinding(active,current);
            if(!automatic){
              if(current===away || (current?.id===initial.id && usableMac(current.bssid) && current.bssid!==initial.bssid))reason='away';
              current=null;
            }
          }
          while(!current || current===away){
            stage(reason==='uncertain'?'ap-link-uncertain':'ap-link-lost');
            if (await bounded(onRejoin(reason), deadline - performance.now()) !== true) return result('not-sent');
            live();
            current = await readLink(deadline);
            if (clickSettled || reports.blocked || reports.reported) return result('not-sent');
            reason=current===away?'away':platform==='darwin'?'uncertain':'lost';
          }
          const mode = apRejoinMode(initial, current);
          if (!mode) return result('not-sent');
          active = current;
          stage('rejoin-verified');
          const restoredUntil=await restoreReports(mode);
          until=automatic?Math.min(until,restoredUntil):restoredUntil;
          rearmed = mode === 'rearm';
          if (rearmed) continue;
        } else if (reports.reported || decision === 'ready') {
          purpleConfirmed = !reports.reported && purpleOffered;
          break;
        } else if (purpleOffered) {
          return result('not-sent');
        } else {
          note('address-report','local','timeout');
          if (rearmed) stage('report-cycle-expired');
        }
        if (!click) return { ip: null }; // legacy: no operator confirmation available
        if (reports.blocked) return result('not-sent');
        if (watch && clickSettled) return result('not-sent');
        until = Math.min(deadline, waitUntil, performance.now() + purpleBudget);
        if (watch) deadline = until;
        purpleOffered = true;
        Promise.resolve(onAwaitPurple?.()).catch(() => {}); // notification, not authorization
      }
      // A report can beat the credential ACK. Release that connection before
      // opening the fresh FIN socket; never replay the credential write.
      socket.destroy();
      if (ack.length && !ack.equals(ACK)) return result('not-sent');
      if (reports.blocked) return result('not-sent');
      // Allow two route reads (three on pre-write refusal). Bound the
      // transaction separately from the five-second reply wait after the write.
      deadline = Math.min(stopAt, performance.now() + Math.min(finMs, apFinishMs));
      let completion = click ? 'not-sent' : 'unconfirmed';
      let response, confirmed, written = false;
      try {
        await recheck();
        let ackReader, finishSocket;
        const openFinish = () => connect(active.address, s => {
          // Each connection owns its observations. A delayed close from a
          // refused Windows connection cannot classify the replacement.
          const observation = response = {bytes:0, terminal:null};
          ackReader = observeFinAck(s, (_, length) => {
            if (!observation.bytes && length && response===observation && finishAttempted && !scope.signal.aborted)
              onStage?.('finish-reply-started');
            observation.bytes += length;
            note('finish','receive','received');
          });
          s.once('end', () => { observation.terminal ??= 'eof'; });
          s.once('error', () => { observation.terminal ??= 'lost'; });
          s.once('close', () => { observation.terminal ??= 'lost'; });
        }, 'finish');
        try { finishSocket = await openFinish(); }
        catch (err) {
          // A refused TCP connect cannot have written FIN. Only in that case
          // allow one fresh, route-checked connection within the same deadline.
          if (platform !== 'win32' || err?.code !== 'ECONNREFUSED') throw err;
          await recheck();
          finishSocket = await openFinish();
        }
        await recheck(); // the final connection can span a Wi-Fi or route change too
        await write(finishSocket, FIN, active.address, 'finish', () => {
          reports.seal();
          ackReader.arm();
          finishAttempted = true;
        });
        written = true;
        stage('finish-written');
        const ackUntil = performance.now() + Math.min(stepMs, 5000);
        confirmed = await bounded(ackReader.result, Math.min(stepMs, 5000), true);
        if (performance.now() >= ackUntil) confirmed = null;
        live();
        note('finish','local',confirmed === null ? 'timeout' : confirmed ? 'acknowledged' : 'unconfirmed');
        completion = confirmed ? 'confirmed' : 'unconfirmed';
      } catch (err) {
        if (err === timeout) note('finish','local','timeout');
        if (scope.signal.aborted) throw err;
        if (finishAttempted) completion = 'unconfirmed';
      }
      // Wait out the same short drain even after a good report: the first
      // candidate must not short-circuit observation of queued conflicts.
      let drained = false;
      if (finishAttempted && drainMs > 0 && performance.now() < deadline) {
        const duration = Math.min(drainMs, 1000, deadline - performance.now());
        await delay(duration, undefined, {signal:scope.signal});
        drained = duration === Math.min(drainMs, 1000);
      }
      if (scope.signal.aborted) throw failure();
      if (watch) live();
      // Account for partial, negative, trailing and late bytes all the way to
      // publication. Missing replies are never ACKs, even on clean EOF.
      if (written && confirmed !== undefined) {
        const reply = apReplyKind(confirmed, response.bytes, response.terminal);
        if (reply !== 'ack') {
          completion = 'unconfirmed';
          const marker = {eof:'finish-reply-eof', timeout:'finish-reply-timeout',
            lost:'finish-reply-lost', mismatch:'finish-reply-mismatch'};
          stage(marker[reply]);
        }
        if (apRecoveryEligible({credentialAck:ack.equals(ACK), proof:reports.reported ? 'report' :
            purpleConfirmed && usableMac(initial.bssid) ? 'purple' : null,
          written, bytes:response.bytes, reply, completion, blocked:reports.blocked, drained,
          authorized:Number.isFinite(stopAt) && authorized?.() === true && revision === generation && !scope.signal.aborted,
          now:performance.now(), deadline})) return {...result(completion), recoveryEligible:true};
      }
      return result(completion);
    } catch (error) {
      if (error === timeout) note('setup','local','timeout');
      const safe = signal?.aborted ? new Error('Tittle AP setup was cancelled.') : error === timeout ? timeout : failure();
      // Only this transport can prove that no credential write was begun.
      if (platform==='win32' && !submitted && !reports.blocked && !scope.signal.aborted && !signal?.aborted) {
        safe.apFailure=apFailure || 'ap-connect-failed';
      }
      if (click) safe.finishAttempted = finishAttempted;
      throw safe;
    } finally {
      signal?.removeEventListener('abort', stop);
      stop();
      for (const socket of sockets) socket.destroy();
      listener?.close();
      packet?.fill(0);
    }
  }
  return { checkAP, preflightAP, prepareAP:(signal,trace)=>checkAP(signal,true,trace), runAP };
}
export const { checkAP, preflightAP, prepareAP, runAP } = createAPBackend();