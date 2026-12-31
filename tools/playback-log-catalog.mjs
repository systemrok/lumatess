// Keep the offline log lookup in the existing allowlisted module. No fetch or device I/O.
import {readFileSync,writeFileSync} from 'node:fs';
import {modeTiles} from '../app/public/studio-control.js';
const pack=name=>JSON.parse(readFileSync(new URL(`../app/resources/${name}/manifest.json`,import.meta.url)));
const data={
  animations:pack('factory-pack').animations.map(({id,version,name})=>[id,version,name]),
  originals:pack('originals').animations.map(({slug,title})=>[slug,title]),
  presets:pack('mode-pack').presets.map(({id,version,mode,slug})=>[id,version,mode==='music'?'Music':'Clock',slug,modeTiles[mode].find(([key])=>slug===key)[1]])
};
const file=new URL('../app/public/mode-log-fields.js',import.meta.url);
const current=readFileSync(file,'utf8').replaceAll('\r\n','\n'), block=Object.entries(data).map(([key,rows])=>
  `const ${key} = [\n${rows.map(row=>'  '+JSON.stringify(row)).join(',\n')}\n];`).join('\n');
const next=current.replace(/(\/\/ BEGIN playback catalog\n)[\s\S]*?(\/\/ END playback catalog)/,(_,start,end)=>start+block+'\n'+end);
if(!next.includes(block))throw Error('Missing catalog markers');
if(process.argv[2]==='--write')writeFileSync(file,next);
else if(current!==next)throw Error('Run node tools/playback-log-catalog.mjs --write');
