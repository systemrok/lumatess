import { isIPv4 } from 'node:net'; // Syntax check only; no DNS lookup or socket.

function invalid() { throw new TypeError('Invalid ESPTouch input'); }

const utf8 = new TextEncoder();
function checkedText(value, min, max) {
  // In /u mode a valid surrogate pair is one scalar, not a surrogate match.
  if (typeof value !== 'string' || value.length < min || value.length > max || /[\0\uD800-\uDFFF]/u.test(value)) invalid();
  const bytes = utf8.encode(value);
  if (bytes.length > max) invalid();
  return bytes;
}

// Reflected Dallas/Maxim CRC-8, initial value zero (APK util.CRC8).
function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0x8c : 0);
  }
  return crc;
}

/** Visible-SSID ESPTouch v1 UDP payload lengths. These encode the passphrase;
 * treat the returned data as sensitive. No transport, timing, DNS or I/O. */
export function encodeEsptouch(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) invalid();
  const { ssid, bssid, password, localIp } = options;
  if (typeof localIp !== 'string' || !isIPv4(localIp)) invalid();
  if (typeof bssid !== 'string' || bssid.length !== 17 || !/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(bssid)) invalid();
  const name = checkedText(ssid, 1, 32);
  const key = checkedText(password, 0, 63);
  const ap = bssid.split(':').map(octet => Number.parseInt(octet, 16));
  const ip = localIp.split('.').map(Number);

  // Visible SSIDs affect the length, SSID CRC and total XOR, but this APK
  // does not append literal SSID bytes or interleave literal BSSID bytes.
  const marker = 9 + name.length + key.length;
  const bytes = [marker, key.length, crc8(name), crc8(ap), 0, ...ip, ...key];
  bytes[4] = [...bytes, ...name].reduce((xor, byte) => xor ^ byte, 0);

  const data = [];
  for (const [index, byte] of bytes.entries()) {
    const crc = crc8([byte, index]);
    data.push(40 + ((crc & 0xf0) | (byte >>> 4)), 40 + 0x100 + index,
      40 + (((crc & 0x0f) << 4) | (byte & 0x0f)));
  }
  return { guide: [515, 514, 513, 512], data, marker };
}
