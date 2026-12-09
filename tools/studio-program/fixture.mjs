// Independent oracle: handwritten RPN bytes vs. direct JS equations, not an interpreter.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = process.argv[2];
const prefix = readFileSync(new URL('../../app/resources/studio-build/program-2.10.bin', import.meta.url));
const imm = n => [1,n & 255,n >>> 8];
const row = (c,x,y,z) => [...c,x.length,y.length,z.length,...x,...y,...z];
const rim=[[6,3],[6,5],[4,6],[2,6],[1,4],[1,2],[3,1],[5,1]];
const a=[255,20,193], b=[16,42,128], c=[0,240,113], n=11;
const rows=[
  ...row(a,[2,3,4,8],[2,3,4,...imm(3),7],[2,3,4,9]),
  ...row(b,[...imm(65535),3,4,...imm(11),10], [...imm(0),2,5,...imm(7),7], [...imm(40000),...imm(3),6,...imm(13),10]),
  ...row(c,[3,...imm(0),7],[2,...imm(0),10],[2]),
  ...row(b,[3,...Array(63).fill(8)], [...Array(16).fill(3),...Array(15).fill(4)], [2]),
];
const size=4+rows.length, blob=Buffer.alloc(prefix.length+((size+3)&~3));
prefix.copy(blob); blob.writeUInt16LE(size,prefix.length); blob.writeUInt16LE(n,prefix.length+2); blob.set(rows,prefix.length+4);
const rgb=Buffer.alloc(n*1536);
for(let t=0;t<n;t++){
  const plot=(x,y,z,col)=>rgb.set(col,1536*t+3*((x&7)+8*(7-(y&7))+64*(z&7)));
  for(let i=0;i<8;i++) plot(rim[(t+i)%8][0],Math.floor((t+i)/3),rim[(t+i)%8][1],a);
  for(let i=0;i<8;i++) plot(((65535+i)&65535)%11,Math.floor(((0-t)&65535)/7),((40000*3)&65535)%13,b);
  for(let i=0;i<8;i++) plot(0,0,t,c);
  for(let i=0;i<8;i++){let x=i; for(let k=0;k<63;k++) x=rim[x%8][0]; plot(x,16*i,t,b);}
}
writeFileSync(join(out,'fixture.bin'),blob); writeFileSync(join(out,'fixture.rgb'),rgb);
