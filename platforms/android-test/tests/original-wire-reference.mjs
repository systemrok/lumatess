// Test oracle: stock server encoders with the eight shipped source binaries. No sockets.
import {createPatternStartPacket,createPatternUploadPackets} from '../../../app/src/tittle-protocol.js';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
const base=new URL('../../../app/resources/originals/', import.meta.url);
const ids={'magnetic-sand':0x4c4f0001,'spiral-comet':0x4c4f0002,'prism-tide':0x4c4f0003,'neon-relay':0x4c4f0004,'snow-globe-at-midnight':0x4c4f0005,'pocket-loom':0x4c4f0009,'lighthouse-keeper':0x4c4f000a,'droplight':0x4c4f000b};
for(const [slug,id] of Object.entries(ids)){
  const dest=join(process.argv[2],'wire',slug);mkdirSync(dest,{recursive:true});
  const data=readFileSync(new URL(slug+'/animation.bin',base));
  const packets=[createPatternStartPacket({mode:'emoji',animationId:id,version:['spiral-comet','pocket-loom','lighthouse-keeper'].includes(slug)?16:1,intensity:193,frameCount:1,timeInterval:255,sfOpt:0}),...createPatternUploadPackets({command:'binary',data})];
  packets.forEach((packet,i)=>writeFileSync(join(dest,i+'.bin'),packet));
}
