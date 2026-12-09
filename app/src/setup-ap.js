import net from 'node:net';
import { homeAddress, usableMac, observeFinAck } from './setup-ap-completion.js';
import { execFile } from 'node:child_process';
import path from 'node:path';

const AP = '192.168.1.1';
const PORT = 9999;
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
  $gateways = @((Get-NetIPConfiguration -InterfaceIndex $index).IPv4DefaultGateway | Where-Object { $_ } | ForEach-Object { $_.NextHop } | Select-Object -Unique)
  if ($ips.Count -ne 1 -or $gateways.Count -ne 1) { throw 'No unique WLAN binding' }
  $ip = $ips[0].IPAddress
  $same = @(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip)
  if ($same.Count -ne 1) { throw 'Ambiguous source' }
  $route = @(Find-NetRoute -RemoteIPAddress '192.168.1.1' -LocalIPAddress $ip | Where-Object { $_.PSObject.Properties['NextHop'] })
  if ($route.Count -ne 1 -or $route[0].InterfaceIndex -ne $index -or $route[0].NextHop -ne '0.0.0.0') { throw 'Not on WLAN link' }
  [pscustomobject]@{id=$guid.ToString();ssid=$ssid;address=$ip;gateway=$gateways[0];prefix=[int]$ips[0].PrefixLength}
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

async function inventory(signal, runFile) {
  if (process.platform === 'darwin') {
    const {readMacAPRows} = await import('./setup-mac.js');
    return readMacAPRows({signal, run: (exe, args, opts) => new Promise((resolve, reject) =>
      runFile(exe, args, opts, (err, stdout) => err ? reject(failure()) : resolve({stdout}))) });
  }
  if (process.platform !== 'win32') return [];
  return windowsInventory(inventoryScript,signal,runFile);
}
function windowsInventory(script,signal,runFile) {
  const psHome = path.win32.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0');
  const exe = path.win32.join(psHome, 'powershell.exe');
  const env = { PSModulePath: path.win32.join(psHome, 'Modules'), PATH: path.win32.join(process.env.SystemRoot, 'System32') };
  for (const name of ['SystemRoot','SystemDrive','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramW6432','LOCALAPPDATA','USERPROFILE','TEMP','TMP']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise((resolve, reject) => runFile(exe, ['-NoProfile', '-NonInteractive', '-Command', script],
    { env, windowsHide: true, timeout: 6500, maxBuffer: 16384, signal }, (err, stdout) => {
      if (!err) { try { return resolve(JSON.parse(stdout.trim())); } catch {} }
      reject(new Error('WLAN information unavailable.'));
    }));
}

const uint = ip => ip.split('.').reduce((v, s) => (v * 256) + Number(s), 0) >>> 0;
function binding(rows) {
  const hits = rows.filter(r => r.ssid === 'Tittle-AP');
  if (hits.length !== 1) return null;
  const { id, address, gateway, prefix } = hits[0];
  if (!id || gateway !== AP || !net.isIPv4(address) || !Number.isInteger(prefix) || prefix < 8 || prefix > 30) return null;
  const ip = uint(address), mask = (0xffffffff << (32 - prefix)) >>> 0;
  if ((ip & mask) !== (uint(AP) & mask) || address === AP || !(ip & ~mask) || (ip | mask) === -1) return null;
  return { id, address, prefix, bssid: hits[0].bssid };
}
const sameBinding = (a, b) => Boolean(a && b && a.id === b.id && a.address === b.address && a.prefix === b.prefix && a.bssid === b.bssid);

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

function parseReport(data) {
  const zero = data.indexOf(0, 2);
  if (zero <= 2 || data.length !== zero + 13 || data[0] !== 0x70 || data[1] !== 8 ||
      data.at(-2) !== 13 || data.at(-1) !== 10) return null;
  try {
    const name = new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(2,zero));
    if (!name.trim() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)) return null;
  } catch { return null; }
  const ip = [...data.subarray(zero + 7, zero + 11)].join('.');
  const mac = data.subarray(zero + 1, zero + 7).toString('hex').match(/../g).join(':');
  return homeAddress(ip) && usableMac(mac) ? {ip,mac} : null;
}

const failure = () => new Error('Tittle AP setup could not be completed.');
function validFields(ssid, password) {
  return typeof ssid === 'string' && typeof password === 'string' && ssid.length > 0 &&
    Buffer.byteLength(ssid) <= 32 && Buffer.byteLength(password) <= 64 &&
    !/[\0\r\n]/.test(ssid) && !/[\0\r\n]/.test(password);
}

export function createAPBackend({ runFile = execFile, inventory: inspect = signal => inventory(signal, runFile), makeSocket = () => new net.Socket(),
  earlyInventory = signal => windowsInventory(earlyInventoryScript,signal,runFile), receiverMs = 1500,
  makeServer = () => net.createServer(), stepMs = 8000, reportMs = 45000, purpleMs = 50000, platform = process.platform,
  finMs = platform === 'win32' ? 25000 : 5000, drainMs = 1000 } = {}) {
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
      server.on('error',err=>finish(err?.code==='EADDRINUSE'?'port-busy':'unavailable'));server.once('listening',()=>finish('checked'));
      try {server.listen({host:address,port:PORT,exclusive:true,signal:scope.signal});} catch {stop();}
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
    } catch {return result('unavailable');}
  }
  async function checkAP(signal, prepareReceiver=false) {
    const revision = ++generation;
    checked = null; // a failed or outstanding form check cannot be used to send
    try {
      const found = binding(await inspect(signal));
      if (revision !== generation || signal?.aborted) return { ready: false };
      if (prepareReceiver && found && await checkReceiver(found.address,signal)!=='checked') return {ready:false};
      if (revision !== generation || signal?.aborted) return {ready:false};
      checked = found;
      return { ready: Boolean(found) };
    } catch { return { ready: false }; }
  }

  async function runAP({ ssid, password, signal, onStage, onAPBinding, onAwaitPurple, purple } = {}) {
    if (!validFields(ssid, password)) throw failure();
    const form = checked, revision = generation; // never accept a binding from the client
    const scope = new AbortController(), sockets = new Set();
    const stop = () => scope.abort(); // never propagate raw errors, OS output or signal.reason
    const halted = new Promise((_, reject) => scope.signal.addEventListener('abort', () => reject(failure()), { once: true }));
    halted.catch(() => {});
    const timeout = Object.assign(failure(), {code:'AP_TIMEOUT'});
    // Attach immediately: a rejected UI signal is never authorization (or an unhandled rejection).
    const click = typeof purple?.then === 'function' ? Promise.resolve(purple).then(v => v === true, () => false) : null;
    let server, packet, submitted = false, finishAttempted = false, deadline = Infinity;
    function live() {
      if (scope.signal.aborted) throw failure();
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
    async function connect(address, prepare) {
      live(); const socket = track(makeSocket());
      prepare?.(socket);
      await bounded(new Promise((resolve, reject) => {
        socket.once('connect', resolve); socket.once('error', reject);
        socket.connect({host: AP, port: PORT, family: 4, localAddress: address});
      }));
      if (socket.localAddress !== address || socket.remoteAddress !== AP) throw failure();
      return socket;
    }
    function write(socket, data, address, beforeWrite) {
      live();
      if (revision !== generation || socket.destroyed || socket.writable === false || socket.writableEnded ||
          socket.localAddress !== address || socket.remoteAddress !== AP) throw failure();
      return bounded(new Promise((resolve, reject) => {
        beforeWrite?.();
        socket.write(data, err => err ? reject(failure()) : resolve());
      }));
    }
    try {
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      stage('checking-ap');
      const snapshot = async () => binding(await bounded(inspect(scope.signal)));
      const initial = await snapshot();
      if (!initial || revision !== generation || (form !== undefined && !sameBinding(form, initial))) throw failure();
      live(); onAPBinding?.(initial.id); live();
      const { address } = initial;
      async function recheck() {
        const now = await snapshot();
        if (revision !== generation || !sameBinding(initial, now)) throw failure();
        live();
      }
      const candidate = Promise.withResolvers();
      let report = null;
      const result = completion => ({...(report ?? {ip:null}), completion, ...(click ? {finishAttempted} : {})});
      server = makeServer(); server.maxConnections = 4;
      server.on('error', stop);
      server.on('connection', peer => {
        track(peer);
        if (!submitted || scope.signal.aborted || peer.remoteAddress !== AP || peer.localAddress !== address) return peer.destroy();
        let data = Buffer.alloc(0);
        peer.on('data', chunk => {
          if (data.length + chunk.length > 1024) return peer.destroy();
          data = Buffer.concat([data, chunk]);
          const parsed = parseReport(data);
          if (parsed) { report ??= parsed; candidate.resolve(report); peer.destroy(); }
        });
      });
      await bounded(new Promise(resolve => {
        server.once('listening', resolve);
        server.listen({host: address, port: PORT, exclusive: true, signal: scope.signal});
      }));
      const socket = await connect(address);
      // The public AP protocol has no pre-credential challenge. Its first reply is the four-byte ACK.
      let ack = Buffer.alloc(0);
      socket.on('data', chunk => {
        if (!submitted || ack.length + chunk.length > ACK.length) return stop();
        ack = Buffer.concat([ack, chunk]);
        if (!ACK.subarray(0, ack.length).equals(ack)) return stop();
        if (ack.length === ACK.length) socket.destroy();
      });
      stage('sending-credentials');
      await recheck(); // after connect and any stage callbacks, immediately before writing
      packet = configPacket(ssid, password, address);
      submitted = true;
      await write(socket, packet, address);
      packet.fill(0); packet = null;
      stage('waiting-for-cube');
      await bounded(candidate.promise, reportMs, true);
      if (!report) {
        if (!click) return { ip: null }; // legacy: no operator confirmation available
        const until = performance.now() + Math.min(purpleMs, 60000);
        Promise.resolve(onAwaitPurple?.()).catch(() => {}); // notification, not authorization
        const permission = click.then(authorized => authorized || candidate.promise);
        const winner = await bounded(Promise.race([candidate.promise, permission]), Math.max(0, until - performance.now()), true);
        live();
        if (!winner || performance.now() >= until) return result('not-sent');
      }
      // A report can beat the credential ACK. Release that connection before
      // opening the fresh FIN socket; never replay the credential write.
      if (platform === 'win32') socket.destroy();
      // Windows does two fresh native route reads (up to 6.5s each). Bound the
      // transaction separately from the five-second reply wait after the write.
      deadline = performance.now() + Math.min(finMs, platform === 'win32' ? 25000 : 5000);
      let completion = click ? 'not-sent' : 'unconfirmed';
      try {
        await recheck();
        let ackReader, finishSocket;
        const openFinish = () => connect(address, s => { ackReader = observeFinAck(s); });
        try { finishSocket = await openFinish(); }
        catch (err) {
          // A refused TCP connect cannot have written FIN. Only in that case
          // allow one fresh, route-checked connection within the same deadline.
          if (platform !== 'win32' || err?.code !== 'ECONNREFUSED') throw err;
          await recheck();
          finishSocket = await openFinish();
        }
        await recheck(); // the final connection can span a Wi-Fi or route change too
        await write(finishSocket, FIN, address, () => { ackReader.arm(); finishAttempted = true; });
        const confirmed = await bounded(ackReader.result, Math.min(stepMs, 5000), true);
        live();
        completion = confirmed ? 'confirmed' : 'unconfirmed';
      } catch (err) {
        if (scope.signal.aborted) throw err;
        if (finishAttempted) completion = 'unconfirmed';
      }
      // Keep the existing callback listener briefly after FIN; never extend the FIN budget.
      if (click && !report && drainMs > 0 && performance.now() < deadline) {
        try { await bounded(candidate.promise, Math.min(drainMs, 1000), true); }
        catch (err) { if (err !== timeout) throw err; }
      }
      if (scope.signal.aborted) throw failure();
      return result(completion);
    } catch (error) {
      const safe = signal?.aborted ? new Error('Tittle AP setup was cancelled.') : error === timeout ? timeout : failure();
      if (click) safe.finishAttempted = finishAttempted;
      throw safe;
    } finally {
      signal?.removeEventListener('abort', stop);
      stop();
      for (const socket of sockets) socket.destroy();
      server?.close();
      packet?.fill(0);
    }
  }
  return { checkAP, preflightAP, prepareAP:signal=>checkAP(signal,true), runAP };
}
export const { checkAP, preflightAP, prepareAP, runAP } = createAPBackend();
