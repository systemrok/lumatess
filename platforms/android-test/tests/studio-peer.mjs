// Test-only HTTP listener. All physical transports replaced; reject any other target.
import {createStudioServer} from '../../../app/src/server.js';
import assert from 'node:assert/strict';
import path from 'node:path';
const dir=process.argv[2],ip='10.77.0.91',mac='02:00:00:00:00:91';
assert(path.isAbsolute(dir));
const status=Buffer.alloc(27);status.set([0x60,2,5]);status.write('Fixture',6);status.set([13,10],25);
const exchange=async(host,port,bytes)=>{assert.equal(host,ip);assert.equal(port,9999);
  if(bytes[0]===0x60)return status;
  assert([0x34,0x41,0x20].includes(bytes[0]));return Buffer.from([0,0,bytes[0],0,13,10]);};
const server=createStudioServer({dataDir:dir,
  deviceProtocol:{listIPv4Interfaces:()=>[],scanForTittles:()=>{throw Error('No scan');},
    probeTittle:async host=>{assert.equal(host,ip);return {source:'device-info',ipAddress:ip,macAddress:mac,name:'Fixture',port:9999};},
    sendLightCommand:async host=>{assert.equal(host,ip);return {ok:true,responseHex:'00 00 10 00 0d 0a'};}},
  modeOptions:{env:{LUMATESS_ENABLE_MODE_TRIAL:'1',LUMATESS_MODE_ASSET_DIR:dir},verifyAsset:async()=>true,neighbor:()=>{throw Error('mode sender consulted neighbor');},exchange},
  playbackOptions:{exchange,verifyNeighbor:async()=>false,bindings:''}});
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
