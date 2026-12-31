// Private, read-only worker. No caller-supplied paths or network access.
import {parentPort} from 'node:worker_threads';
import {readFileSync,statSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';

const asset=new URL('../resources/weather/cities.idx',import.meta.url);
const pin='8ebf26d4dd319478bae3bc635051514d064ffade9ad87c836c30ba0815f9f0d8';
const count=209579;
const fold=s=>s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/ß/g,'ss');
function directory(){
  if(statSync(asset).size!==6500210)throw Error();
  const data=readFileSync(asset);
  if(createHash('sha256').update(data).digest('hex')!==pin || data.readUInt32BE(4)!==count)throw Error();
  let pos=8;
  function block(){
    const len=data.readUInt32BE(pos);pos+=4;
    if(!len || pos+len>data.length)throw Error();
    pos+=len;return data.subarray(pos-len,pos);
  }
  const index=inflateSync(block(),{maxOutputLength:8*1024*1024});
  const keys=new Array(count),ids=new Uint32Array(count),pages=[];
  let at=0;
  for(let i=0;i<count;i++){
    const n=index[at++];let key=index.toString('utf8',at,at+n);at+=n;
    if(/[^\x00-\x7f]/.test(key))key=fold(key);
    const split=key.lastIndexOf(' ');
    ids[i]=Number(key.slice(split+1));
    // The separator marks the end of the name for exact/prefix ranking.
    keys[i]=key;
  }
  if(at!==index.length)throw Error();
  for(let i=0;i<count;i+=256)pages.push(block());
  if(pos!==data.length)throw Error();
  const cache=new Map();
  function row(i){
    const page=i>>>8;
    if(!cache.has(page)){
      const rows=JSON.parse(inflateSync(pages[page],{maxOutputLength:65536}));
      if(cache.size===8)cache.delete(cache.keys().next().value);
      cache.set(page,rows);
    }
    const result=cache.get(page)[i&255];
    if(result[0]!==ids[i])throw Error();
    return result;
  }
  const rank=new Uint8Array(count);
  return function search(terms,offset){
    const rows=[];
    if(!terms[0]){
      for(let i=offset;i<count && rows.length<40;i++)rows.push(row(i));
      return {total:count,rows};
    }
    if(terms.length===1 && /^(?:0|[1-9]\d*)$/.test(terms[0]) && Number.isSafeInteger(+terms[0])){
      const i=ids.indexOf(+terms[0]);
      return {total:i<0?0:1,rows:i<0||offset?[]:[row(i)]};
    }
    const phrase=terms.join(' '),totals=[0,0,0,0];
    // Terms contain no spaces. Separating name and region with NUL preserves
    // token matching, including numeric substrings within multi-term searches.
    for(let i=0;i<count;i++){
      const key=keys[i];let r=0;
      if(key.includes(terms[0]) && (terms.length===1 || terms.every(t=>key.includes(t))))
        r=key.startsWith(phrase)?(key[phrase.length]==='\0'?1:2):3;
      rank[i]=r;totals[r]++;
    }
    for(let r=1;r<=3 && rows.length<40;r++){
      if(offset>=totals[r]){offset-=totals[r];continue;}
      for(let i=0;i<count && rows.length<40;i++)if(rank[i]===r){
        if(offset)offset--;else rows.push(row(i));
      }
    }
    return {total:count-totals[0],rows};
  };
}
let search;
parentPort.on('message',({id,terms,offset})=>{
  try {
    search??=directory();
    parentPort.postMessage({id,result:search(terms,offset)});
  } catch {
    search=undefined;
    parentPort.postMessage({id,error:true});
  }
});
