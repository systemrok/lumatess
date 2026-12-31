// JSON lines over stdio for the browser regression. No HTTP listener, sockets or OS discovery.
import {createInterface} from 'node:readline';
import {fixture} from './desktop-modes.mjs';
const f=fixture({dataDir:process.argv[2]},process.argv[3]);
for await(const line of createInterface({input:process.stdin})){
  const msg=JSON.parse(line);
  // mac is optional inventory metadata. Set status to 'unsupported'/'malformed'
  // to refuse Start after one status packet, or probeMajor to 3 to refuse a token.
  if(msg.state) Object.assign(f.state,msg.state);
  const allowed=['/api/probe','/api/studio/modes','/api/studio/modes/start','/api/saved-tittles','/api/setup/capabilities'];
  const reply=msg.url && allowed.includes(msg.url) ? await f.request(msg.url,msg.body,{},msg.method) : null;
  console.log(JSON.stringify({reply,wire:f.wire}));
}
