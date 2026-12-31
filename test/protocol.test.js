import assert from 'node:assert/strict';
import net from 'node:net';
import dgram from 'node:dgram';
import {
  TITTLE_TCP_PORT,
  broadcastAddress,
  createDeviceStatusPacket,
  createLightPacket,
  createScanBroadcastPacket,
  createStandardConfigDonePacket,
  createStandardConfigPacket,
  parseAck,
  parseDeviceInfo,
  parseDeviceStatus,
  enrichDeviceFirmware,
  mergeDeviceRecord,
  probeTittle,
  scanForTittles,
  sendLightCommand,
} from '../app/src/tittle-protocol.js';

assert.equal(createLightPacket(255, 128, 0, 64).toString('hex'), '10ff8000400d0a');
assert.equal(createDeviceStatusPacket().toString('hex'), '6001000d0a');
assert.equal(createScanBroadcastPacket('192.168.1.50').toString('hex'), '7004c0a801320d0a');
assert.equal(createStandardConfigPacket('MyWiFi', 'secret', '192.168.1.50').toString('hex'), '70074d79576946690073656372657400c0a80132000d0a');
assert.equal(createStandardConfigDonePacket().toString('hex'), '70090d0a');
assert.equal(broadcastAddress('192.168.1.50', '255.255.255.0'), '192.168.1.255');

const infoPacket = Buffer.concat([
  Buffer.from([0x70, 0x04]),
  Buffer.from('Tittle-01'),
  Buffer.from([0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 192, 168, 1, 77, 0x0d, 0x0a]),
]);
assert.deepEqual(parseDeviceInfo(infoPacket), {
  name: 'Tittle-01',
  macAddress: 'aa:bb:cc:dd:ee:ff',
  ipAddress: '192.168.1.77',
});
const observedLiveInfoPacket = Buffer.from('70045370696e2d5200020000000001c000020a0d0a', 'hex');
assert.deepEqual(parseDeviceInfo(observedLiveInfoPacket), {
  name: 'Spin-R',
  macAddress: '02:00:00:00:00:01',
  ipAddress: '192.0.2.10',
});
const observedLiveStatusPacket = Buffer.from('60020a0001015370696e2d520000000000000000000000000000000d0a', 'hex');
assert.deepEqual(parseDeviceStatus(observedLiveStatusPacket), {
  name: 'Spin-R',
  firmwareVersion: '2.10',
  firmwareVersionLabel: '2.10',
  firmwareVersionHigh: 2,
  firmwareVersionLow: 10,
  storageUsedTenthsMiB: 11,
});
// 2.10 encodes whole MiB and a decimal digit, not a 16-bit byte count.
for (const [whole, digit, expected] of [[0,0,0], [4,2,42], [15,8,158], [16,0,160],
    [4,10,undefined], [16,1,undefined], [255,0,undefined]]) {
  const status = Buffer.from(observedLiveStatusPacket);
  status[4] = whole; status[5] = digit;
  const parsed = parseDeviceStatus(status);
  assert.equal(parsed.storageUsedTenthsMiB, expected);
  assert.equal(parsed.name, 'Spin-R'); // Invalid optional usage must not break discovery.
}
for (const minor of [5,9,11]) {
  const status = Buffer.from(observedLiveStatusPacket);
  status[2] = minor;
  assert.equal(parseDeviceStatus(status).storageUsedTenthsMiB, undefined);
}
const shortStatus = Buffer.concat([observedLiveStatusPacket.subarray(0,25), Buffer.from('\r\n')]);
assert.equal(parseDeviceStatus(shortStatus).storageUsedTenthsMiB, undefined);
assert.deepEqual(mergeDeviceRecord(
  { name: 'Spin-R', macAddress: '02:00:00:00:00:01', ipAddress: '192.0.2.10', source: 'device-info' },
  { name: 'Spin-R', macAddress: '', ipAddress: '192.0.2.10', firmwareVersionLabel: '2.10', source: 'manual-probe' },
), {
  name: 'Spin-R',
  macAddress: '02:00:00:00:00:01',
  ipAddress: '192.0.2.10',
  firmwareVersionLabel: '2.10',
  source: 'device-info',
});
assert.equal(parseAck(Buffer.from([0, 0, 0x10, 0, 0x0d, 0x0a])).label, 'Success');
assert.equal(parseAck(Buffer.from([1, 0x0d, 0x0a])).name, 'resend');
assert.equal(parseAck(Buffer.from([2, 0x0d, 0x0a])).label, 'Ready for data');
assert.equal(parseAck(Buffer.alloc(0)).name, 'no_payload');

const received = await new Promise((resolve, reject) => {
  const server = net.createServer((socket) => {
    socket.once('data', (data) => {
      socket.write(Buffer.from([0x00, 0x00, 0x0d, 0x0a]));
      socket.end();
      server.close();
      resolve(data);
    });
  });
  server.on('error', reject);
  server.listen(TITTLE_TCP_PORT, '127.0.0.1', async () => {
    try {
      const result = await sendLightCommand('127.0.0.1', { red: 1, green: 2, blue: 3, intensity: 4 });
      assert.equal(result.responseHex, '00 00 0d 0a');
      assert.equal(result.ack.label, 'Success');
      assert.equal(result.ack.code, 0);
    } catch (err) {
      server.close();
      reject(err);
    }
  });
});
assert.equal(received.toString('hex'), '10010203040d0a');

const probed = await new Promise((resolve, reject) => {
  const server = net.createServer((socket) => {
    socket.once('data', (data) => {
      try {
        assert.equal(data.toString('hex'), '6001000d0a');
        // Minor version 10 is a newline byte, not the end of a fragmented status reply.
        socket.write(observedLiveStatusPacket.subarray(0,3));
        setTimeout(()=>socket.end(observedLiveStatusPacket.subarray(3)),20);
      } catch (err) {
        socket.destroy(err);
      }
    });
  });
  server.on('error', reject);
  server.listen(TITTLE_TCP_PORT, '127.0.0.1', async () => {
    try {
      const result = await probeTittle('127.0.0.1');
      const discovered = await enrichDeviceFirmware({ipAddress:'127.0.0.1', macAddress:'02:00:00:00:00:02'});
      assert.equal(discovered.storageUsedTenthsMiB, 11);
      assert.equal(discovered.macAddress, '02:00:00:00:00:02');
      server.close();
      resolve(result);
    } catch (err) {
      server.close();
      reject(err);
    }
  });
});
assert.equal(probed.ipAddress, '127.0.0.1');
assert.equal(probed.name, 'Spin-R');
assert.equal(probed.firmwareVersionLabel, '2.10');
assert.equal(probed.firmwareVersion, '2.10');
assert.equal(probed.source, 'device-status');
assert.equal(probed.storageUsedTenthsMiB, 11);

const udpDiscovered = await new Promise((resolve, reject) => {
  const fake = dgram.createSocket('udp4');
  const timer = setTimeout(() => {
    cleanup();
    reject(new Error('Timed out waiting for UDP discovery regression'));
  }, 3000);
  const cleanup = () => {
    clearTimeout(timer);
    try { fake.close(); } catch {}
  };
  fake.on('error', (err) => {
    cleanup();
    reject(err);
  });
  fake.on('message', (message) => {
    try {
      assert.equal(message.toString('hex'), createScanBroadcastPacket('127.0.0.1').toString('hex'));
      const reply = Buffer.concat([
        Buffer.from([0x70, 0x04]),
        Buffer.from('Loopback Tittle'),
        Buffer.from([0x00, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 127, 0, 0, 1, 0x0d, 0x0a]),
      ]);
      fake.send(reply, 12345, '127.0.0.1');
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
  fake.bind(10000, '127.0.0.1', async () => {
    const originalWarn = console.warn;
    console.warn = (message, ...args) => {
      if (!String(message).includes('Manual Tittle probe failed for 127.0.0.1')) originalWarn(message, ...args);
    };
    try {
      const result = await scanForTittles({ localIp: '127.0.0.1', targetIp: '127.0.0.1', timeoutMs: 900 });
      console.warn = originalWarn;
      cleanup();
      resolve(result);
    } catch (err) {
      console.warn = originalWarn;
      cleanup();
      reject(err);
    }
  });
});
const loopbackDevice = udpDiscovered.devices.find((device) => device.name === 'Loopback Tittle');
assert.ok(loopbackDevice, `Expected UDP discovery to include Loopback Tittle, got ${JSON.stringify(udpDiscovered.devices)}`);
assert.equal(loopbackDevice.macAddress, '10:20:30:40:50:60');
assert.equal(loopbackDevice.ipAddress, '127.0.0.1');

console.log('protocol tests passed');
