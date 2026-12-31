import { traffic, tcpTraffic, modeReplyLog, validatedProbeReplySink, captureReceivedBytes } from './network-log.js';
import net from 'node:net';
import dgram from 'node:dgram';
import os from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';

// A missing sink skips diagnostic-only buffering and neighbor verification.
export const captureTittleReads = protocol => captureReceivedBytes(protocol, null);

export const TITTLE_TCP_PORT = 9999;
export const TITTLE_BROADCAST_PORT = 10000;
export const TITTLE_DISCOVERY_REPLY_PORT = 12345;

export function clampByte(value, name = 'value') {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 255) {
    throw new Error(`${name} must be an integer from 0 to 255`);
  }
  return n;
}

// Public iOS/Android SDKs: [0x10, red, green, blue, intensity, 0x0D, 0x0A]
export function createLightPacket(red, green, blue, intensity = 255) {
  return Buffer.from([
    0x10,
    clampByte(red, 'red'),
    clampByte(green, 'green'),
    clampByte(blue, 'blue'),
    clampByte(intensity, 'intensity'),
    0x0d,
    0x0a,
  ]);
}

// Public iOS/Android SDKs: [0x70, 0x04, handset IPv4 bytes..., 0x0D, 0x0A]
export function createScanBroadcastPacket(localIp) {
  const octets = ipToBytes(localIp);
  return Buffer.from([0x70, 0x04, ...octets, 0x0d, 0x0a]);
}

// Retail APK 2.2.25: CommandUtils.onCreateGetCurrentMode and
// ResponseBroadcastReceiver.onHandleCurrentModeStatus. This is not firmware status.
const modeLabels=Object.freeze({16:'Lamp',32:'Animation',48:'Clock',64:'Music',80:'Mood lighting',144:'Paint'});
const modeTrailer=Buffer.from([255,255,255,255,255,13,10]);
// Stock default response: a complete reply, not a playback mode.
const unreportedFrame=Buffer.from('700500ffffffffff0d0a','hex');
export const MODE_NOT_REPORTED=Symbol('mode-not-reported');
export function parseCurrentMode(frame) {
  if (!Buffer.isBuffer(frame) || frame[0]!==0x70 || frame[1]!==5 || frame.length!==(frame[2]===16?14:20) || !frame.subarray(-7).equals(modeTrailer)) return null;
  if (frame[2]===16 && frame[3]===0) return 'Lamp (off)';
  return modeLabels[frame[2]] ?? null;
}

// Only called after parseCurrentMode accepts a complete, named reply. Offsets are
// for this readback, not the outgoing start packet. Interval is a raw record field.
function decodedModeFields(frame) {
  if (frame[2]===0x10) return {brightness:frame[3]};
  return {frameCount:frame.readUInt16BE(3),frameInterval:frame[5],presetId:frame.readUInt32BE(6),
    presetVersion:frame[10],brightness:frame[11],...(frame[2]===0x40 ? {micSensitivity:frame[12]} : {})};
}

// A missing mode must never turn a successful identity probe into a disconnect.
export function readCurrentMode(host,timeoutMs=900,connect=opts=>net.createConnection(opts), identified=false) {
  if (!net.isIPv4(host)) return Promise.resolve(null);
  return new Promise(resolve=>{
    const socket=connect({host,port:TITTLE_TCP_PORT,family:4});
    const log=tcpTraffic(socket,'current mode',host,TITTLE_TCP_PORT), report=modeReplyLog(host);
    const scopedReply=validatedProbeReplySink(host);
    // Desktop already records the complete, validated mode via modeReplyLog.
    // Keep its malformed-frame diagnostics structural and avoid duplicate hex.
    const receive=identified ? captureReceivedBytes('TCP',null,{desktop:false}) : undefined;
    let frame=Buffer.alloc(0),settled=false;
    const timer=setTimeout(()=>{log('timeout');finish(null);},timeoutMs);
    function finish(mode,overflow){
      if(settled)return;settled=true;clearTimeout(timer);
      if(mode || frame.length || overflow){
        const named=typeof mode==='string',valid=named || mode===MODE_NOT_REPORTED;
        // Hex is materialized only for a complete parser-validated 10/14/20-byte frame
        // and only while capture remains enabled for this probe.
        if(valid)scopedReply?.(mode,frame);
        if(valid)report(named?`Current mode: ${mode}`:null,()=>({...(named?{}:{outcome:'Validated short mode reply'}),replyHex:frame.toString('hex')}),
          named ? decodedModeFields(frame) : undefined);
        else report(null,()=>{
          const prefix=overflow?Buffer.concat([frame.subarray(0,2),overflow.subarray(0,2)]):frame;
          const tail=overflow?Buffer.concat([frame.subarray(-2),overflow.subarray(-2)]):frame;
          return {bytes:frame.length+(overflow?.length??0),prefixMatched:prefix[0]===0x70 && prefix[1]===5,
            endsCRLF:tail.length>=2 && tail.at(-2)===13 && tail.at(-1)===10};
        });
      }
      socket.destroy();resolve(mode);
    }
    socket.once('connect',()=>{log('send',4);socket.write(Buffer.from([0x70,5,13,10]));});
    socket.on('data',part=>{
      receive?.(part);
      log('receive',part.length);
      if(part.length>20-frame.length)return finish(null,part);
      frame=Buffer.concat([frame,part]);
      if(frame[0]!==0x70 || (frame.length>1 && frame[1]!==5))return finish(null);
      if(frame.equals(unreportedFrame))return finish(MODE_NOT_REPORTED);
      if(frame.length>=3 && frame.length>=(frame[2]===16?14:20))finish(parseCurrentMode(frame));
    });
    socket.once('error',()=>finish(null));socket.once('close',()=>finish(null));
  });
}

// A completed identity/discovery reply can precede other work on the Tittle.
// This short-lived timing hint is never proof of identity or permission to send.
const statusAfter = new Map();
export function noteIdentityReply(ip) {
  const until = performance.now() + 250;
  statusAfter.set(ip, until);
  function expire() {
    if (statusAfter.get(ip) !== until) return;
    const left = statusDelayMs(ip);
    if (left) setTimeout(expire, left).unref();
    else statusAfter.delete(ip);
  }
  setTimeout(expire, 250).unref();
}
export function statusDelayMs(ip) {
  return Math.max(0, Math.ceil((statusAfter.get(ip) ?? 0) - performance.now()));
}
export async function waitForStatus(ip, deadline, signal) {
  for (;;) {
    signal?.throwIfAborted();
    const ms = statusDelayMs(ip);
    if (performance.now() + ms >= deadline) throw Error('Status deadline exceeded');
    if (!ms) return;
    await pause(ms, undefined, {signal});
  }
}

// Android APK 2.2.25: installed-firmware/device-status query over TCP 9999.
export function createDeviceStatusPacket() {
  return Buffer.from([0x60, 0x01, 0x00, 0x0d, 0x0a]);
}

// Public iOS/Android SDKs: [0x70, 0x07, ssid, 0x00, password, 0x00, handset IPv4 bytes..., 0x00, 0x0D, 0x0A]
export function createStandardConfigPacket(ssid, password, localIp) {
  const ssidBytes = Buffer.from(String(ssid ?? ''), 'utf8');
  const passwordBytes = Buffer.from(String(password ?? ''), 'utf8');
  const octets = ipToBytes(localIp);
  return Buffer.concat([
    Buffer.from([0x70, 0x07]),
    ssidBytes,
    Buffer.from([0x00]),
    passwordBytes,
    Buffer.from([0x00, ...octets, 0x00, 0x0d, 0x0a]),
  ]);
}

// Public iOS/Android SDKs: [0x70, 0x09, 0x0D, 0x0A]
export function createStandardConfigDonePacket() {
  return Buffer.from([0x70, 0x09, 0x0d, 0x0a]);
}

export function parseDeviceInfo(buffer, expectedHeader = [0x70, 0x04]) {
  const data = Buffer.from(buffer);
  if (data.length < 15 || data[0] !== expectedHeader[0] || data[1] !== expectedHeader[1]) {
    throw new Error(`Unexpected Tittle device-info header: ${data.toString('hex')}`);
  }
  const zero = data.indexOf(0x00, 2);
  if (zero === -1) throw new Error('Malformed Tittle device-info packet: missing name terminator');
  // SDK expects: header(2), name, NUL, mac(6), ip(4), tail(0D 0A).
  // In practice keep this parser tolerant: require MAC + IPv4 + CRLF after the NUL.
  if (data.length < zero + 1 + 6 + 4 + 2) {
    throw new Error(`Malformed Tittle device-info packet: too short ${data.toString('hex')}`);
  }
  const name = data.subarray(2, zero).toString('utf8');
  const mac = [...data.subarray(zero + 1, zero + 7)].map((b) => b.toString(16).padStart(2, '0')).join(':');
  const ipAddress = [...data.subarray(zero + 7, zero + 11)].join('.');
  return { name, macAddress: mac, ipAddress };
}

// The inventory parser deliberately tolerates extensions. For diagnostics require an
// exact, bounded identity frame from its advertised peer; never export a trailer.
export const verifiedDeviceInfo=Symbol('verified Tittle device-info frame');
function exactDeviceInfo(frame,info,peer) {
  const end=frame.indexOf(0,2);
  return end>2 && end<=65 && frame.length===end+13 && frame.at(-2)===13 && frame.at(-1)===10 &&
    info.ipAddress===peer && info.name.trim()!=='' && !/[\p{Cc}\p{Cf}\uFFFD\u2028\u2029]/u.test(info.name) &&
    !(frame[end+1]&1) && frame.subarray(end+1,end+7).some(b=>b!==0);
}

export function parseDeviceStatus(buffer) {
  const data = Buffer.from(buffer);
  if (![27,29].includes(data.length) || data[0] !== 0x60 || data.at(-2) !== 13 || data.at(-1) !== 10) {
    throw new Error(`Unexpected Tittle device-status header: ${data.toString('hex')}`);
  }
  const firmwareVersionHigh = data[1];
  const firmwareVersionLow = data[2];
  const nameEnd = data.indexOf(0x00, 6);
  if (nameEnd <= 6 || nameEnd >= data.length-2) throw new Error('Malformed Tittle status name');
  const name = new TextDecoder('utf-8', {fatal:true}).decode(data.subarray(6, nameEnd));
  if (!name.trim() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)) throw new Error('Invalid Tittle status name');
  const firmwareVersionLabel = `${firmwareVersionHigh}.${firmwareVersionLow}`;
  // Stock 2.10 status reports consumed flash in tenths of a MiB. This is
  // advisory only: the independent record limit can force reclamation sooner.
  const used = data[4] * 10 + data[5];
  const hasUsage = data.length === 29 && firmwareVersionLabel === '2.10' && data[5] < 10 && used <= 160;
  return {
    name,
    firmwareVersion: firmwareVersionLabel,
    firmwareVersionLabel,
    firmwareVersionHigh,
    firmwareVersionLow,
    ...(hasUsage ? {storageUsedTenthsMiB:used} : {}),
  };
}

// One bounded preflight per exchange. A bare connection is not peer evidence.
// Keep original read boundaries, including when the version happens to contain LF.
export function releaseStatusReads(receive,parts,frame) {
  try { parseDeviceStatus(frame); } catch { return false; }
  if(receive)parts.forEach(receive);
  return true;
}

// Offline mode drafts. No route accepts a caller-provided record or transmits these packets.
function modeInt(value,min,max,name) {
  if (!Number.isInteger(value) || value<min || value>max) throw new RangeError(`Invalid ${name}`);
  return value;
}
function modeHeader(length, command, record, offset) {
  const id=modeInt(record.id,1,0xffffffff,'record ID');
  const packet=Buffer.alloc(length);packet[0]=command;packet.writeUInt32BE(id,offset);
  packet[length-2]=13;packet[length-1]=10;return packet;
}
export function createClockModePacket(record, brightness, local) {
  const year=modeInt(local.year,2000,2255,'year'),month=modeInt(local.month,1,12,'month');
  const day=modeInt(local.day,1,new Date(Date.UTC(year,month,0)).getUTCDate(),'day');
  const packet=modeHeader(20,0x34,record,4);
  packet[1]=modeInt(local.hour,0,23,'hour');packet[2]=modeInt(local.minute,0,59,'minute');packet[3]=modeInt(local.second,0,59,'second');
  packet[8]=modeInt(brightness,0,255,'brightness');packet[9]=modeInt(record.version,0,255,'version');
  packet[10]=year-2000;packet[11]=month;packet[12]=day;return packet;
}

export function listIPv4Interfaces() {
  const result = [];
  for (const [iface, addresses] of Object.entries(os.networkInterfaces())) {
    for (const addr of addresses ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        result.push({
          interface: iface,
          address: addr.address,
          netmask: addr.netmask,
          broadcast: broadcastAddress(addr.address, addr.netmask),
        });
      }
    }
  }
  return result;
}

export function broadcastAddress(ip, netmask) {
  const ipInt = bytesToInt(ipToBytes(ip));
  const maskInt = bytesToInt(ipToBytes(netmask));
  const broadcast = (ipInt | (~maskInt >>> 0)) >>> 0;
  return intToBytes(broadcast).join('.');
}

export const FIRMWARE_FRAME_PAGE_SIZE = 0x600;
export const FIRMWARE_FRAME_VOXELS = 512;
export const FIRMWARE_FRAME_CHUNK_SIZES = Object.freeze([0x1fe, 0x1fe, 0x204]);
export const DEFAULT_VOXEL_COLOR = '#05070d';

// Firmware ER_IROM1_2_10.bin: one custom/full frame page is 512 RGB triples
// (0x600 bytes) assembled from three chunks: 0x1fe + 0x1fe + 0x204.
export function createFirmwareFramePage(frame, { background = DEFAULT_VOXEL_COLOR } = {}) {
  const page = Buffer.alloc(FIRMWARE_FRAME_PAGE_SIZE);
  const [br, bg, bb] = colorToRgb(background, 'background');
  for (let index = 0; index < FIRMWARE_FRAME_VOXELS; index++) {
    page[index * 3] = br;
    page[index * 3 + 1] = bg;
    page[index * 3 + 2] = bb;
  }

  const pixels = frame?.pixels ?? frame ?? [];
  if (Array.isArray(pixels)) {
    if (pixels.length === FIRMWARE_FRAME_VOXELS && pixels.every((pixel) => typeof pixel === 'string')) {
      pixels.forEach((color, index) => writeFramePagePixel(page, index, colorToRgb(color, `pixel[${index}]`)));
      return page;
    }
    for (const pixel of pixels) {
      if (!pixel || typeof pixel !== 'object') throw new Error('Frame pixels must be color strings or pixel objects');
      writeFramePagePixel(page, intRange(pixel.index, 'pixel.index', 0, FIRMWARE_FRAME_VOXELS - 1), [
        clampByte(pixel.red, 'pixel.red'),
        clampByte(pixel.green, 'pixel.green'),
        clampByte(pixel.blue, 'pixel.blue'),
      ]);
    }
    return page;
  }

  if (pixels && typeof pixels === 'object') {
    for (const [index, value] of Object.entries(pixels)) {
      const rgb = Array.isArray(value)
        ? [clampByte(value[0], 'pixel.red'), clampByte(value[1], 'pixel.green'), clampByte(value[2], 'pixel.blue')]
        : colorToRgb(value, `pixel[${index}]`);
      writeFramePagePixel(page, intRange(index, 'pixel.index', 0, FIRMWARE_FRAME_VOXELS - 1), rgb);
    }
    return page;
  }

  throw new Error('Frame must provide sparse pixel objects, a pixel map, or a 512-color preview array');
}

export function createFirmwareFrameChunks(framePage) {
  const page = Buffer.from(framePage ?? []);
  if (page.length !== FIRMWARE_FRAME_PAGE_SIZE) {
    throw new Error(`Firmware frame page must be ${FIRMWARE_FRAME_PAGE_SIZE} bytes`);
  }
  const chunks = [];
  let offset = 0;
  for (const size of FIRMWARE_FRAME_CHUNK_SIZES) {
    chunks.push(page.subarray(offset, offset + size));
    offset += size;
  }
  return chunks;
}

export function createFirmwareFramePages(frames, options = {}) {
  if (!Array.isArray(frames) || !frames.length) throw new Error('At least one frame is required');
  return frames.map((frame) => createFirmwareFramePage(frame, options));
}

export function createFirmwareFramePageChunks(frames, options = {}) {
  return createFirmwareFramePages(frames, options).map((page) => createFirmwareFrameChunks(page));
}

export const TITTLE_ACK = Object.freeze({
  0: { code: 0, name: 'success', label: 'Success', retryable: false },
  1: { code: 1, name: 'resend', label: 'Resend requested', retryable: true },
  2: { code: 2, name: 'ready_for_data', label: 'Ready for data', retryable: false },
  3: { code: 3, name: 'unknown', label: 'Unknown ACK', retryable: false },
});

export function parseAck(response) {
  const data = Buffer.from(response ?? []);
  const responseHex = data.length ? data.toString('hex').match(/../g).join(' ') : '';
  if (!data.length) {
    return { present: false, code: null, name: 'no_payload', label: 'Socket closed/no payload', retryable: false, responseHex };
  }

  // iOS sample exposes ACK constants 0..3. The observed light response is
  // 00 00 10 00 0d 0a, so treat the first byte as the ACK code and keep the
  // raw bytes visible for protocol debugging.
  const code = data[0];
  const known = TITTLE_ACK[code];
  if (known) return { present: true, ...known, responseHex };
  return { present: true, code, name: 'unrecognized', label: `Unrecognized ACK ${code}`, retryable: false, responseHex };
}

const lightAck=Buffer.from('000010000d0a','hex');
export async function sendLightCommand(ip, { red, green, blue, intensity = 255, timeoutMs = 3500 }, holdUnverifiedRead) {
  let lightOutcome = 'not-sent';
  try {
    const packet = createLightPacket(red, green, blue, intensity);
    const result = await sendCommandPacket(ip, packet, timeoutMs, phase => { lightOutcome = phase; }, () => {
      const receive=captureTittleReads('TCP');
      return receive && (chunk=>{
        if(chunk.equals(lightAck))receive(chunk);
        else holdUnverifiedRead?.(()=>receive(chunk));
      });
    });
    return {...result, lightOutcome}; // Local write evidence only; the route verifies the ACK.
  } catch (e) { throw Object.assign(e, {lightOutcome}); }
}

export const PATTERN_MODE_COMMAND = Object.freeze({
  emoji: 0x20,
  mood: 0x50,
  paint: 0x90,
});

export function createPatternStartPacket({
  mode = 'emoji',
  frameCount,
  timeInterval = 8,
  animationId,
  version = 1,
  intensity = 255,
  sfOpt = 0,
}) {
  const command = PATTERN_MODE_COMMAND[mode];
  if (command === undefined) throw new Error(`Unsupported pattern mode: ${mode}`);
  const packet = Buffer.alloc(18, 0);
  packet[0] = command;
  writeUInt(packet, 1, 2, intRange(frameCount, 'frameCount', 1, 65535));
  const interval = mode === 'paint' ? Math.max(1, Math.round(intRange(timeInterval, 'timeInterval', 1, 2040) / 8)) : intRange(timeInterval, 'timeInterval', 0, 255);
  packet[3] = interval;
  writeUInt(packet, 4, 4, intRange(animationId, 'animationId', 0, 0xffffffff));
  packet[8] = intRange(version, 'version', 0, 255);
  packet[9] = clampByte(intensity, 'intensity');
  if (mode === 'paint') packet[10] = clampByte(sfOpt, 'sfOpt');
  packet[16] = 0x0d;
  packet[17] = 0x0a;
  return packet;
}

export function createPatternUploadPackets({ command = 'binary', data, chunkSize = 512 }) {
  const commandByte = command === 'frame' || command === 0x25 ? 0x25 : 0x24;
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data ?? []);
  if (!payload.length) throw new Error('Pattern upload data must not be empty');
  const size = intRange(chunkSize, 'chunkSize', 1, 512);
  const total = Math.ceil(payload.length / size);
  const packets = [];
  for (let index = 0; index < total; index++) {
    const chunk = payload.subarray(index * size, Math.min(payload.length, (index + 1) * size));
    const packet = Buffer.alloc(10 + chunk.length);
    packet[0] = commandByte;
    writeUInt(packet, 1, 2, total);
    writeUInt(packet, 3, 2, index);
    writeUInt(packet, 5, 2, chunk.length);
    chunk.copy(packet, 7);
    packet[7 + chunk.length] = checksum(chunk);
    packet[8 + chunk.length] = 0x0d;
    packet[9 + chunk.length] = 0x0a;
    packets.push(packet);
  }
  return packets;
}

export function sendPatternStartCommand(ip, options) {
  const packet = createPatternStartPacket(options);
  return sendCommandPacket(ip, packet, options.timeoutMs ?? 3500);
}

export async function sendPatternUploadCommand(ip, { command = 'binary', data, timeoutMs = 3500 }) {
  const packets = createPatternUploadPackets({ command, data: decodePatternData(data) });
  const results = [];
  for (const packet of packets) {
    results.push(await sendCommandPacket(ip, packet, timeoutMs));
  }
  return { ok: true, packets: results.length, results };
}

export function normalizePatternCatalog(input) {
  const rawAnimations = input?.emojianimation ?? input?.animations ?? input?.patterns ?? [];
  const rawFrames = input?.animationframe ?? input?.frames ?? [];
  if (!Array.isArray(rawAnimations)) throw new Error('Catalog must include an emojianimation/patterns array');
  const framesByAnimation = new Map();
  for (const row of Array.isArray(rawFrames) ? rawFrames : []) {
    const animationId = Number(row.animation_id ?? row.animationId ?? row.animationID);
    if (!Number.isInteger(animationId)) continue;
    if (!framesByAnimation.has(animationId)) framesByAnimation.set(animationId, []);
    framesByAnimation.get(animationId).push(normalizeFrameRow(row));
  }
  const patterns = rawAnimations.map((row) => {
    const id = intRange(row.id, 'pattern.id', 0, 0xffffffff);
    const frames = (framesByAnimation.get(id) ?? []).sort((a, b) => a.order - b.order);
    const binaryData = normalizeBinaryData(row.binaryByte ?? row.binary_byte ?? row.binaryData ?? row.binary_data_bytes);
    return {
      id,
      name: String(row.name ?? `Pattern ${id}`),
      version: Number(row.version ?? 0),
      image: row.image ?? '',
      binaryDataLink: row.binary_data ?? row.binaryDataLink ?? '',
      groupId: Number(row.group_id ?? row.groupId ?? 0),
      animationType: Number(row.animation_type ?? row.animationType ?? 0),
      timeInterval: Number(row.time_interval ?? row.timeInterval ?? 8),
      dataType: Number(row.data_type ?? row.dataType ?? 0),
      sfOpt: Number(row.sf_opt ?? row.sfOpt ?? 0),
      binaryByteVersion: Number(row.binaryByteVersion ?? row.binary_byte_version ?? 0),
      binaryData,
      frameCount: frames.length || Number(row.frame_count ?? row.frameCount ?? 0),
      frames,
    };
  });
  return { ok: true, importedAt: new Date().toISOString(), patterns };
}

export function sendCommandPacket(ip, packet, timeoutMs = 3500, onWrite, bindReceive) {
  const sentAt = new Date().toISOString();
  const started = performance.now();
  return sendTcpPacket(ip, TITTLE_TCP_PORT, packet, timeoutMs, onWrite, bindReceive).then((response) => {
    const ack = parseAck(response);
    return {
      ok: true,
      sentAt,
      ackAt: new Date().toISOString(),
      ackElapsedMs: Number((performance.now() - started).toFixed(3)),
      packetHex: formatHex(packet),
      responseHex: ack.responseHex,
      ack,
    };
  });
}

export async function probeTittle(ip, timeoutMs = 2500) {
  ipToBytes(ip);
  const statusTimeoutMs = Math.min(Math.max(500, timeoutMs), 1800);
  const status = await queryDeviceStatus(ip, statusTimeoutMs);
  if (status) {
    return {
      name: status.name || `Tittle @ ${ip}`,
      macAddress: '',
      ipAddress: ip,
      ...status,
      source: 'device-status',
    };
  }

  const remainingMs = Math.max(500, timeoutMs - statusTimeoutMs);
  const info = await probeTcpDeviceInfo(ip, TITTLE_TCP_PORT, remainingMs);
  return {
    name: info?.name || `Tittle @ ${ip}`,
    macAddress: info?.macAddress || '',
    ipAddress: info?.ipAddress || ip,
    firmwareVersion: info?.firmwareVersion,
    firmwareVersionLabel: info?.firmwareVersionLabel,
    source: info ? 'device-info' : 'manual-probe',
    ...(info?.[verifiedDeviceInfo] ? {[verifiedDeviceInfo]:true} : {}),
  };
}

export function queryDeviceStatus(host, timeoutMs = 1800) {
  ipToBytes(host);
  const packet = createDeviceStatusPacket();
  const deadline = performance.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port: TITTLE_TCP_PORT });
    const log=tcpTraffic(socket,'status',host,TITTLE_TCP_PORT);
    const receive=captureTittleReads('TCP');
    const chunks = [];
    let connected = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn(value);
    };
    const finishParsed = () => {
      if (settled || !chunks.length) return finish(resolve, null);
      try {
        const status=parseDeviceStatus(Buffer.concat(chunks));
        // A probe may have hit another service. Release original reads only on identification.
        if(receive)chunks.forEach(receive);
        finish(resolve, status);
      } catch {
        finish(resolve, null);
      }
    };
    let sent = false;
    socket.setTimeout(timeoutMs);
    socket.on('connect', async () => {
      connected = true;
      if (statusDelayMs(host)) {
        try { await waitForStatus(host, deadline); } catch { return finish(resolve, null); }
        if (settled || socket.destroyed) return;
        socket.setTimeout(Math.max(1, Math.floor(deadline - performance.now())));
      }
      sent = true;
      log('send',packet.length);
      socket.write(packet);
    });
    socket.on('data', (chunk) => {
      if (!sent) return finish(resolve, null);
      log('receive',chunk.length);
      chunks.push(chunk);
      const data = Buffer.concat(chunks);
      if (data.length > 29) return finish(resolve, null);
      if ([27,29].includes(data.length) && data.at(-2) === 13 && data.at(-1) === 10) finishParsed();
    });
    socket.on('end', finishParsed);
    socket.on('timeout', () => connected ? finishParsed() : finish(reject, new Error(`Timed out connecting to ${host}:${TITTLE_TCP_PORT}`)));
    socket.on('error', (err) => connected ? finish(resolve, null) : finish(reject, err));
  });
}

export async function enrichDeviceFirmware(device, timeoutMs = 1400) {
  if (!device?.ipAddress) return device;
  try {
    const status = await queryDeviceStatus(device.ipAddress, timeoutMs);
    if (!status) return device;
    return mergeDeviceRecord(device, {
      name: status.name || device.name,
      firmwareVersion: status.firmwareVersion,
      firmwareVersionLabel: status.firmwareVersionLabel,
      firmwareVersionHigh: status.firmwareVersionHigh,
      firmwareVersionLow: status.firmwareVersionLow,
      storageUsedTenthsMiB: status.storageUsedTenthsMiB,
      firmwareSource: 'device-status',
    });
  } catch {
    return device;
  }
}

export function mergeDeviceRecord(existing = {}, incoming = {}) {
  const merged = { ...existing, ...incoming };
  if (!incoming.name && existing.name) merged.name = existing.name;
  if (!incoming.macAddress && existing.macAddress) merged.macAddress = existing.macAddress;
  if (incoming.source === 'manual-probe' && existing.source) merged.source = existing.source;
  return merged;
}

async function enrichDevicesFirmware(devices, timeoutMs = 1400) {
  return Promise.all(devices.map((device) => enrichDeviceFirmware(device, timeoutMs)));
}

export function probeTcpDeviceInfo(host, port, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const log=tcpTraffic(socket,'device info',host,port);
    const receive=captureTittleReads('TCP');
    const chunks = [];
    let connected = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn(value);
    };
    function finishInfo(){
      if(settled)return;
      const frame=Buffer.concat(chunks),info=parseDeviceInfo(frame);
      if(exactDeviceInfo(frame,info,host)){
        noteIdentityReply(host);
        info[verifiedDeviceInfo]=true;
        if(receive)chunks.forEach(receive);
      }
      finish(resolve,info);
    }
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      connected = true;
      socket.setTimeout(Math.min(450, Math.max(150, timeoutMs)));
    });
    socket.on('data', (chunk) => {
      log('receive',chunk.length);
      chunks.push(chunk);
      try {
        finishInfo();
      } catch {
        // Keep reading until timeout/end; partial packets should not fail the probe.
      }
    });
    socket.on('end', () => {
      if (chunks.length) {
        try { return finishInfo(); } catch {}
      }
      finish(resolve, null);
    });
    socket.on('timeout', () => connected ? finish(resolve, null) : finish(reject, new Error(`Timed out connecting to ${host}:${port}`)));
    socket.on('error', (err) => finish(reject, err));
  });
}

export function probeTcpPort(host, port, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn(value);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(resolve));
    socket.on('timeout', () => finish(reject, new Error(`Timed out connecting to ${host}:${port}`)));
    socket.on('error', (err) => finish(reject, err));
  });
}

// Qualification-only: the supervisor sets both fields before launching this sender.
// Use an absolute same-host monotonic timestamp, never a new window per call. Capture
// once: observer loss, subsequent environment edits and reconnects cannot renew it.
const lampRun = process.env.LUMATESS_QA_LAMP_RUN;
const lampEnd = process.env.LUMATESS_QA_LAMP_DEADLINE_NS;
const qualifyLamp = lampRun !== undefined || lampEnd !== undefined;
const lampCutoff = lampRun === '1' && typeof lampEnd === 'string' && /^[1-9][0-9]{0,19}$/.test(lampEnd)
  ? BigInt(lampEnd) : 0n;
function checkLampCutoff(packet) {
  if (qualifyLamp && packet[0] === 0x10 && process.hrtime.bigint() >= lampCutoff) {
    throw Object.assign(new Error('Lamp qualification cutoff; command not sent'), {code: 'LAMP_QA_CUTOFF'});
  }
}

export function sendTcpPacket(host, port, packet, timeoutMs = 3500, onWrite, bindReceive) {
  return new Promise((resolve, reject) => {
    checkLampCutoff(packet);
    const socket = net.createConnection({ host, port });
    const log=tcpTraffic(socket,'command',host,port);
    const receive=bindReceive?.();
    const chunks = [];
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn(value);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      if (settled) return;
      log('send',packet.length);
      // Connection and diagnostic work may outlive the original authorization.
      try { checkLampCutoff(packet); } catch (e) { return finish(reject, e); }
      if (!onWrite) return socket.write(packet);
      onWrite('unknown'); // A throwing/failed write may have sent a prefix.
      try { socket.write(packet, err => { if (!err) onWrite('sent-unverified'); }); }
      catch (e) { finish(reject, e); }
    });
    socket.on('data', (chunk) => {
      receive?.(chunk);
      log('receive',chunk.length);
      chunks.push(chunk);
      finish(resolve, Buffer.concat(chunks));
    });
    socket.on('timeout', () => finish(reject, new Error(`Timed out waiting for ${host}:${port}`)));
    socket.on('error', (err) => finish(reject, err));
    socket.on('end', () => finish(resolve, Buffer.concat(chunks)));
  });
}

export function scanForTittles({ localIp, targetIp, timeoutMs = 15000 } = {}) {
  const iface = localIp
    ? listIPv4Interfaces().find((item) => item.address === localIp) ?? { address: localIp, broadcast: targetIp || '255.255.255.255' }
    : listIPv4Interfaces()[0];
  if (!iface) throw new Error('No non-loopback IPv4 network interface found');

  const devices = new Map();
  if (targetIp && targetIp !== iface.address) {
    // Discovery broadcasts are often blocked across Wi-Fi/AP boundaries even when
    // direct TCP control works. If the user typed a known IP, verify it with a
    // non-mutating TCP status query and include it in scan results.
    probeTittle(targetIp, Math.min(timeoutMs, 2500))
      .then((info) => devices.set(info.ipAddress, mergeDeviceRecord(devices.get(info.ipAddress), info)))
      .catch((err) => console.warn(`Manual Tittle probe failed for ${targetIp}: ${err.message}`));
  }
  const packet = createScanBroadcastPacket(iface.address);
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve, reject) => {
    const responded = new Set();
    const handleDeviceInfo = (buffer, peer, receive, parts) => {
      try {
        const info = parseDeviceInfo(buffer);
        if(!finished && exactDeviceInfo(buffer,info,peer)) {
          // The same discovery can arrive by TCP and several UDP callbacks.
          if(!responded.has(peer)) { responded.add(peer); noteIdentityReply(peer); }
          if(receive){if(parts)parts.forEach(receive);else receive(buffer);}
        }
        devices.set(info.ipAddress, mergeDeviceRecord(devices.get(info.ipAddress), info));
      } catch (err) {
        // Keep scanning; malformed LAN traffic should not fail the whole scan.
        // Parser errors can contain the entire untrusted datagram.
        console.warn('Ignored malformed Tittle discovery reply.');
      }
    };
    const datagram=traffic('broadcast','UDP');
    const udpReceive=()=>{
      const receive=captureTittleReads('UDP');
      return (buffer,from)=>{
        datagram('receive',from?.address,from?.port,buffer.length);
        handleDeviceInfo(buffer,from?.address,receive);
      };
    };
    // Capture in this scan's context, before an unsolicited connection callback.
    const receiveCallback=captureTittleReads('TCP');
    const tcpServer = net.createServer((socket) => {
      const log=tcpTraffic(socket,'callback',socket.remoteAddress,socket.remotePort);
      const chunks = [];
      socket.on('data', (chunk) => {log('receive',chunk.length);chunks.push(chunk);});
      socket.on('end', () => handleDeviceInfo(Buffer.concat(chunks),socket.remoteAddress,receiveCallback,chunks));
    });

    const udp = dgram.createSocket('udp4');
    const udpReply = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('message', udpReceive());
    udpReply.on('message', udpReceive());
    const cleanup = () => {
      clearInterval(interval);
      try { udp.close(); } catch {}
      try { udpReply.close(); } catch {}
      try { tcpServer.close(); } catch {}
    };
    const done = async () => {
      if (finished) return;
      finished = true;
      cleanup();
      const enrichedDevices = await enrichDevicesFirmware([...devices.values()], Math.min(1400, Math.max(500, timeoutMs)));
      resolve({
        localIp: iface.address,
        broadcast: iface.broadcast,
        packetHex: packet.toString('hex').match(/../g).join(' '),
        devices: enrichedDevices,
      });
    };

    let interval;
    let finished = false;
    const rejectOnce = (err) => {
      if (finished) return;
      finished = true;
      datagram('error',undefined,undefined,undefined,err?.code);
      cleanup();
      reject(err);
    };

    const send = () => {
      responded.clear();
      const destinations = new Set([iface.broadcast]);
      if (targetIp) destinations.add(targetIp);
      for (const destination of destinations) {
        datagram('send',destination,TITTLE_BROADCAST_PORT,packet.length);
        udp.send(packet, TITTLE_BROADCAST_PORT, destination);
      }
    };

    tcpServer.on('error', rejectOnce);
    udp.on('error', rejectOnce);
    udpReply.on('error', rejectOnce);
    udpReply.bind(TITTLE_DISCOVERY_REPLY_PORT, '0.0.0.0', () => {
      udpReply.setBroadcast(true);
      tcpServer.listen(TITTLE_TCP_PORT, '0.0.0.0', () => {
        udp.bind(() => {
          udp.setBroadcast(true);
          send();
          interval = setInterval(() => {
            if (Date.now() >= deadline) done();
            else send();
          }, 5000);
          setTimeout(done, timeoutMs + 100);
        });
      });
    });
  });
}

function normalizeFrameRow(row) {
  const data = typeof row.data === 'string' ? JSON.parse(row.data || '{}') : (row.data ?? {});
  const pixels = Object.entries(data).map(([index, value]) => {
    if (!Array.isArray(value) || value.length < 3) throw new Error(`Invalid frame pixel ${index}`);
    return {
      index: intRange(index, 'pixel.index', 0, FIRMWARE_FRAME_VOXELS - 1),
      red: clampByte(value[0], 'pixel.red'),
      green: clampByte(value[1], 'pixel.green'),
      blue: clampByte(value[2], 'pixel.blue'),
    };
  }).sort((a, b) => a.index - b.index);
  return {
    id: row.id === undefined ? null : Number(row.id),
    animationId: Number(row.animation_id ?? row.animationId),
    order: Number(row.frame_order ?? row.frameOrder ?? 0),
    pixels,
  };
}

function normalizeBinaryData(value) {
  if (!value) return '';
  if (Buffer.isBuffer(value)) return value.toString('base64');
  if (Array.isArray(value)) return Buffer.from(value).toString('base64');
  return String(value);
}

function decodePatternData(data) {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.from(data);
  if (typeof data !== 'string') throw new Error('Pattern upload data must be base64 or hex');
  const trimmed = data.trim();
  if (/^([0-9a-f]{2}\s*)+$/i.test(trimmed)) return Buffer.from(trimmed.replace(/\s+/g, ''), 'hex');
  return Buffer.from(trimmed, 'base64');
}

function checksum(buffer) {
  return [...buffer].reduce((sum, value) => (sum + value) & 0xff, 0);
}

function writeFramePagePixel(page, index, [red, green, blue]) {
  const offset = index * 3;
  page[offset] = red;
  page[offset + 1] = green;
  page[offset + 2] = blue;
}

function colorToRgb(color, name = 'color') {
  if (Array.isArray(color)) {
    if (color.length < 3) throw new Error(`${name} must include red, green, and blue`);
    return [clampByte(color[0], `${name}.red`), clampByte(color[1], `${name}.green`), clampByte(color[2], `${name}.blue`)];
  }
  const value = String(color ?? '').trim();
  const match = /^#?([0-9a-f]{6})$/i.exec(value);
  if (!match) throw new Error(`${name} must be a #RRGGBB color`);
  const hex = match[1];
  return [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

function writeUInt(buffer, offset, length, value) {
  for (let i = 0; i < length; i++) {
    buffer[offset + length - 1 - i] = (value >>> (i * 8)) & 0xff;
  }
}

function intRange(value, name, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
}

function formatHex(buffer) {
  return buffer.toString('hex').match(/../g).join(' ');
}

function ipToBytes(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`Invalid IPv4 address: ${ip}`);
  }
  return parts;
}

function bytesToInt(bytes) {
  return (((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3]) >>> 0;
}

function intToBytes(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
