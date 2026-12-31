// Native completion policy. Inventory can veto a handoff, never authorize one.
// One post-setup selection budget, including network and identity checks.
export const setupTiming = Object.freeze({home:120000,receipt:20000,selection:10000,lamp:10000});
export const setupProbeMs = setupTiming.selection;
// Display hint only. A nonmatching Finish is never a selection or a permit.
export function smartCheckAddress(method,result) {
  if(method!=='smart' || result?.state!=='completion-unconfirmed' ||
     result.attempted!==true || result.ambiguous!==false)return null;
  const {ip}=result;
  if(typeof ip!=='string' || ip.length>15 || ip==='192.168.1.1' ||
     !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip))return null;
  const parts=ip.split('.');
  return parts.length===4 && parts.every(s=>/^(0|[1-9][0-9]{0,2})$/.test(s) && Number(s)<=255)?ip:null;
}
// Display-only edit. Invalid pastes stay visible and cannot become a different address.
export function formatRadio(value,cursor) {
  if (value.length > 64 || /[^0-9a-f: -]/i.test(value)) return null;
  const digits = value.replace(/[: -]/g,'').toUpperCase();
  if (digits.length > 12) return null;
  const left = value.slice(0,cursor).replace(/[: -]/g,'').length;
  return {text:(digits.match(/.{1,2}/g) || []).join(':'),caret:left ? left+Math.floor((left-1)/2) : 0};
}
const mac = row => typeof row.macAddress === 'string' ? row.macAddress.toLowerCase() : '';
const unambiguous = value => value && (value.ambiguous === undefined || value.ambiguous === false);
const accepted = (result,host) => unambiguous(result) && result.error === undefined && result.code === undefined &&
  (host === 'android' ? result.ok === undefined || result.ok === true : host === 'desktop' && result.ok === true);
export function savedSnapshot(result,host) {
  return accepted(result,host) && Array.isArray(result.tittles) ? result.tittles : null;
}
// Only a verified native handoff can complete an otherwise exact saved row.
// This never supplies a selection identity: readback must include the exact MAC.
function canFillMac(device,row,host) {
  return (host === 'desktop' || host === 'android') && device.source === 'device-info' && device.port === 9999 &&
    typeof device.macAddress === 'string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(device.macAddress) &&
    !(parseInt(device.macAddress,16)&1) && !['00:00:00:00:00:00','02:00:00:00:00:00'].includes(device.macAddress) &&
    (!Object.hasOwn(row,'macAddress') || row.macAddress === '') &&
    row.name === device.name && !!row.name && row.name !== `Tittle @ ${device.ipAddress}` &&
    ['2.5','2.10'].includes(device.firmwareVersionLabel) && row.firmwareVersionLabel === device.firmwareVersionLabel &&
    (row.firmwareVersion === undefined || row.firmwareVersion === '' || row.firmwareVersion === device.firmwareVersionLabel);
}
export function inventoryState(device, rows, host) {
  if (!Array.isArray(rows)) return 'conflict';
  let state = 'absent';
  for (const row of rows) {
    if (typeof row?.ipAddress !== 'string') return 'conflict';
    const ipMatch = row.ipAddress === device.ipAddress, macMatch = mac(row) === device.macAddress;
    if (!ipMatch && !macMatch) continue;
    if (!ipMatch || state !== 'absent' || !unambiguous(row) || row.customName ||
        (row.port !== undefined && row.port !== device.port)) return 'conflict';
    if (!macMatch || !device.macAddress) {
      if (!canFillMac(device,row,host)) return 'conflict';
      state = 'partial';
      continue; // A later duplicate or moved MAC must still veto the update.
    }
    // Older native receipts may lack firmware or have only an address placeholder.
    const missingName = !row.name || row.name === `Tittle @ ${device.ipAddress}`;
    const missingFirmware = !row.firmwareVersionLabel || row.firmwareVersionLabel === 'unknown';
    if ((!missingName && row.name !== device.name) ||
        (!missingFirmware && row.firmwareVersionLabel !== device.firmwareVersionLabel)) return 'conflict';
    state = missingName || missingFirmware ? 'partial' : 'saved';
  }
  return state;
}

export function inventoryRecord({name,ipAddress,macAddress,firmwareVersionLabel}) {
  return {name,ipAddress,macAddress,firmwareVersionLabel};
}
export function cacheUpdate(device, rows, host) {
  const state = inventoryState(device,rows,host);
  if (state === 'conflict' || (state === 'absent' && rows.length >= 512)) return null;
  const record = inventoryRecord(device);
  return state === 'absent' ? [...rows,record] : rows.map(row => row.ipAddress === device.ipAddress ? record : row);
}

const token = value => typeof value === 'string' && value.trim().length > 0;
export function freshSelection(device, result, host) {
  // Only a purpose-bound native probe may attest the route and physical MAC.
  // The Android adapter also requires a fresh control token, separate from modes.
  const d = result?.device;
  if (!accepted(result,host) || result.setupVerified !== true || (host === 'android' && !token(result.controlSelection)) ||
      !unambiguous(d) || d.source !== 'device-status' || !token(d.modeSelection) ||
      d.ipAddress !== device.ipAddress || mac(d) !== device.macAddress || d.name !== device.name ||
      (d.port !== undefined && d.port !== device.port) || d.firmwareVersionLabel !== device.firmwareVersionLabel ||
      (d.firmwareVersion !== undefined && d.firmwareVersion !== device.firmwareVersionLabel) ||
      (d.firmwareVersionHigh !== undefined && d.firmwareVersionHigh !== 2) ||
      (d.firmwareVersionLow !== undefined && d.firmwareVersionLow !== Number(device.firmwareVersionLabel.split('.')[1]))) return null;
  return {...device, source:d.source, ip:d.ipAddress, verifiedMac:mac(d), modeSelection:d.modeSelection};
}

export const green = Object.freeze({red:0, green:255, blue:0, intensity:32});
export function lightResult(httpOK, data) {
  if (!unambiguous(data)) return 'lamp-unconfirmed';
  if (httpOK === false && data.ok === false && data.lightOutcome === 'not-sent' && data.responseHex === undefined) return 'lamp-not-sent';
  if (httpOK === true && data?.ok === true && data.error === undefined && data.code === undefined &&
      data.lightOutcome === 'acknowledged' && (data.responseHex === '00 00 10 00 0d 0a' ||
        (data.lightAckVerified === true && data.responseHex === '00 00 0d 0a'))) return 'ok';
  return 'lamp-unconfirmed';
}
