// Generate an offline Weather directory for review. Keep the source gzip immutable.
// Reproduction: Node 22.23.0, zlib 1.3.1-e00f703. Never refresh runtime pins here.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deflateSync,gunzipSync} from 'node:zlib';
const source=readFileSync(new URL('../app/resources/weather/cities.gz',import.meta.url));
const digest=data=>createHash('sha256').update(data).digest('hex');
assert.equal(digest(source),'c5867a1ba1da7bf7cf0525aa7a1d9ce455349f221da5e79529f3b8d36d6b9538');
const rows=JSON.parse(gunzipSync(source,{maxOutputLength:32*1024*1024}));
assert.equal(rows.length,209579);
const ids=new Set(),keys=[];
for(const [id,name,state,country] of rows){
  assert(Number.isInteger(id) && id>0 && id<=0xffffffff && !ids.has(id));ids.add(id);
  assert([name,state,country].every(x=>typeof x==='string' && !/[\x00-\x1f]/.test(x)));
  assert(name && /^(?:[A-Za-z]{0,2}|00)$/.test(state) && /^[A-Za-z]{0,2}$/.test(country));
  // Fold ASCII once. Native Unicode folding stays with each edition.
  const key=Buffer.from(`${name.replace(/[A-Z]/g,c=>c.toLowerCase())}\0${state.toLowerCase()} ${country.toLowerCase()} ${id}`);
  assert(key.length<=255);keys.push(Buffer.from([key.length]),key);
}
function word(n){const buf=Buffer.alloc(4);buf.writeUInt32BE(n);return buf;}
const blocks=[Buffer.from('LCI1'),word(rows.length)];
function block(data,limit){
  assert(data.length<=limit);
  const compressed=deflateSync(data,{level:9});
  blocks.push(word(compressed.length),compressed);
}
block(Buffer.concat(keys),8*1024*1024);
for(let i=0;i<rows.length;i+=256)block(Buffer.from(JSON.stringify(rows.slice(i,i+256))),65536);
const bytes=Buffer.concat(blocks);
assert.equal(process.argv.length,3,'Supply a new output path');
writeFileSync(process.argv[2],bytes,{flag:'wx'});
console.log(digest(bytes),bytes.length,rows.length);
