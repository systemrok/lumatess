import { resolveCubeNeighbor } from './studio-neighbor.js';
import { physicalAdapters } from './lan-adapters.js';
import { isIPv4 } from 'node:net';
import { logUnreportedMode, readProbeMode } from './network-log.js';
import { verifiedDeviceInfo, MODE_NOT_REPORTED, listIPv4Interfaces, probeTittle, readCurrentMode, scanForTittles, sendLightCommand } from './tittle-protocol.js';

export class DeviceError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function lanIP(ip) {
  return typeof ip === 'string' && isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}
function timeout(ms, fallback, max) {
  if (ms === undefined) return fallback;
  if (!Number.isInteger(ms) || ms < 500 || ms > max) throw new DeviceError('Invalid device timeout.');
  return ms;
}
function only(body, fields) {
  if (Object.keys(body).some(k => !fields.includes(k))) throw new DeviceError('Unexpected device request field.');
}
// Injection is for offline tests; HTTP cannot select a transport, port or protocol.
export function createDeviceOperations(protocol = {listIPv4Interfaces, probeTittle, readCurrentMode, scanForTittles, sendLightCommand}, identify = physicalAdapters, neighbor = resolveCubeNeighbor, now = Date.now) {
  // A short light ACK has no opcode. Accept it only with recent status from the same neighbor.
  const identities = new Map();
  async function observe(ip, device) {
    if (!lanIP(ip) || device?.ipAddress !== ip ||
        (device.source !== 'device-status' && device.firmwareSource !== 'device-status')) return;
    identities.delete(ip);
    const parts = [device.firmwareVersionHigh, device.firmwareVersionLow];
    if (!parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return;
    const entry = {mac:null, firmware:parts.join('.'), until:now() + 30 * 60_000};
    if (identities.size >= 64) identities.delete(identities.keys().next().value);
    identities.set(ip, entry);
    entry.mac = await neighbor(ip);
    // A scan may combine discovery and status on opposite sides of a DHCP
    // change. Do not attribute that status to a conflicting discovery MAC.
    if (entry.mac && device.macAddress && entry.mac.toLowerCase() !== device.macAddress.toLowerCase()) {
      if (identities.get(ip) === entry) identities.delete(ip);
      const {storageUsedTenthsMiB, ...withoutUsage} = device;
      return withoutUsage;
    }
    // Reuse the resolved local-link address from this status exchange. Never
    // borrow a saved MAC or overwrite an identity from the cube itself.
    if (entry.mac && !device.macAddress && identities.get(ip) === entry) return {...device, macAddress:entry.mac.toLowerCase()};
  }
  let scanning = false;
  const interfaces = async () => {
    const rows = protocol.listIPv4Interfaces().filter(i => lanIP(i.address));
    const kinds = await identify(rows);
    return rows.filter(i => kinds.has(i.interface)).map(i => ({...i, kind:kinds.get(i.interface)}))
      .sort((a,b) => a.kind.localeCompare(b.kind) || a.interface.localeCompare(b.interface) || a.address.localeCompare(b.address));
  };
  return async function deviceOperation(route, body, reportLightOutcome = () => {}) {
    if (route === '/api/interfaces') return {ok:true, interfaces:await interfaces()};
    if (route === '/api/scan') {
      only(body, ['localIp', 'timeoutMs']);
      const ms = timeout(body.timeoutMs, 15000, 15000);
      const choices = await interfaces();
      const iface = body.localIp === undefined ? choices[0] : choices.find(i => i.address === body.localIp);
      if (!iface) throw new DeviceError('Select an available Ethernet or Wi-Fi adapter with a private IPv4 address.');
      if (scanning) throw new DeviceError('Device discovery is already running.', 409);
      scanning = true;
      try {
        const scan = await protocol.scanForTittles({localIp:iface.address, timeoutMs:ms});
        const devices = [];
        for (const device of scan.devices) devices.push(await observe(device.ipAddress, device) ?? device);
        return {ok:true, ...scan, devices};
      }
      finally { scanning = false; }
    }
    if (!lanIP(body.ip)) throw new DeviceError('A private LAN IPv4 address is required.');
    if (route === '/api/probe') {
      only(body, ['ip', 'timeoutMs','includeCurrentMode']);
      if(body.includeCurrentMode!==undefined && typeof body.includeCurrentMode!=='boolean')throw new DeviceError('Invalid mode request.');
      const device = await protocol.probeTittle(body.ip, timeout(body.timeoutMs, 2500, 5000));
      const identified=await observe(body.ip,device) ?? device;
      if(body.includeCurrentMode!==true || identified?.ipAddress!==body.ip || !['device-info','device-status'].includes(identified.source) || !protocol.readCurrentMode)return {ok:true,device:identified};
      const {mode,probeReplyHex}=await readProbeMode(body.ip,()=>protocol.readCurrentMode(body.ip,undefined,undefined,
        identified.source==='device-status' || identified[verifiedDeviceInfo]===true))
        .catch(()=>({mode:null})); // A failed optional read cannot invalidate the identity probe.
      const deviceWithMode={...identified,currentMode:mode};
      if(mode===MODE_NOT_REPORTED){
        logUnreportedMode(body.ip,identified.firmwareVersionHigh,identified.firmwareVersionLow);
        deviceWithMode.currentMode=null;
        deviceWithMode.currentModeResult='not-reported';
      }
      return {ok:true,device:deviceWithMode,...(probeReplyHex ? {probeReplyHex} : {})};
    }
    let light;
    if (route === '/api/off') {
      only(body, ['ip']);
      light = {red:0, green:0, blue:0, intensity:0};
    } else if (route === '/api/light') {
      only(body, ['ip','red','green','blue','intensity']);
      const {red, green, blue, intensity = 255} = body;
      light = {red, green, blue, intensity};
      if (!Object.values(light).every(v => Number.isInteger(v) && v >= 0 && v <= 255)) throw new DeviceError('Use integer RGB and intensity values from 0 to 255.');
    } else throw new DeviceError('Unknown device operation.', 404);
    const proof = identities.get(body.ip);
    reportLightOutcome('unknown'); // Dispatch alone is not proof of a complete socket write.
    let result,heldRead;
    try { result = await protocol.sendLightCommand(body.ip, light, release=>{heldRead=release;}); }
    catch (e) {
      if (['not-sent','sent-unverified'].includes(e?.lightOutcome)) reportLightOutcome(e.lightOutcome);
      throw e;
    }
    if (result?.lightOutcome === 'sent-unverified') reportLightOutcome('sent-unverified');
    if (result?.ok === true && result.responseHex === '00 00 10 00 0d 0a') return {...result, lightOutcome:'acknowledged'};
    const short=result?.ok===true && result.responseHex==='00 00 0d 0a';
    // Unlike the long Lamp ACK, an arbitrary first read does not identify a Tittle.
    // Release it only against the same verified, still-current local-link neighbor.
    if ((short || heldRead) && proof?.mac && now()<proof.until &&
        proof.mac === await neighbor(body.ip) && proof === identities.get(body.ip) && now()<proof.until) {
      heldRead?.();
      if(short)return {...result, lightOutcome:'acknowledged', lightAckFirmware:proof.firmware, lightAckVerified:true};
    }
    throw new DeviceError(result?.responseHex === '00 00 0d 0a' ? 'Short light reply could not be verified for this device.' : 'No matching light acknowledgement.', 502);
  };
}
