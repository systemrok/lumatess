import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createAPBackend} from '../app/src/setup-ap.js';
import {readMacAPRows} from '../app/src/setup-mac.js';
const row={id:'en7',address:'192.168.1.12',prefix:24,gateway:'192.168.1.1',ssid:'Tittle-AP',bssid:'02:11:22:33:44:55'};
test('only positive evidence on the original Mac link marks it away',async()=>{
 for(const [name,link,want] of [['Other','connected',true],['','connected',false],['','unknown',false],['','radio-off',true],['Tittle-AP','connected',false]]){
  let away=false;const binding={snapshot:()=>JSON.stringify([{interface:'en7',ssid64:Buffer.from(name).toString('base64'),bssid:row.bssid}]),linkState:()=>link};
  await readMacAPRows({binding,list:()=>[],monitor:{id:'en7',away:()=>{away=true}}});assert.equal(away,want,name+':'+link);
 }
});
// Monitor an inert acknowledged write. No real socket, OS inventory, Settings or wizard.
for(const scenario of ['same','redacted','complete','unknown','away','wrong-radio','cancel'])test(`passive recheck: ${scenario}`,async()=>{
 const writes=[],prompts=[],stages=[];let checked=0,listens=0;const controller=new AbortController();
 const server=()=>Object.assign(new EventEmitter(),{listen(){++listens;if(listens===2 && scenario!=='complete')controller.abort();else queueMicrotask(()=>{this.emit('listening');if(listens===2){const peer=Object.assign(new EventEmitter(),{localAddress:row.address,remoteAddress:row.gateway,destroy(){},end(){}});this.emit('connection',peer);peer.emit('data',Buffer.from('700843756265000211223344550a01022a0d0a','hex'));}});},close(){}});
 class Socket extends EventEmitter{connect(o){this.localAddress=o.localAddress;this.remoteAddress=o.host;queueMicrotask(()=>this.emit('connect'));}write(b,cb){writes.push(b[1]);cb();queueMicrotask(()=>this.emit('data',Buffer.from([0,0,13,10])));}destroy(){this.destroyed=true;}}
 // Advance only the read-only retry clock. The enclosing visit remains real.
 let elapsed=0;
 const timing={now:()=>performance.now()+elapsed,wait:async ms=>{elapsed+=ms;}};
 const backend=createAPBackend({platform:'darwin',timing,drainMs:1,makeServer:server,makeSocket:()=>new Socket(),inventory:async(_signal,monitor)=>{
  if(!writes.length)return [row];++checked;if(checked===1 && scenario==='away')monitor?.away();
  if(checked===2 && scenario==='cancel')controller.abort();
  if(scenario==='redacted' && checked===1)return [{...row,bssid:null}];
  return ((checked===2 && ['same','redacted'].includes(scenario)) || (checked>=2 && scenario==='complete'))?[row]:checked===2 && scenario==='wrong-radio'?[{...row,bssid:'02:11:22:33:44:66'}]:[];
 }});await backend.checkAP();let result;try{result=await backend.runAP({ssid:'Fixture',password:'fixture-only',signal:controller.signal,purple:new Promise(()=>{}),onRejoin:async reason=>{prompts.push(reason);return false;},authorized:()=>true,stopAt:performance.now()+12000,onStage:s=>stages.push(s)});}catch(e){if(!controller.signal.aborted)throw e;}
 if(scenario==='complete'){assert.equal(result?.completion,'confirmed');assert.deepEqual(writes,[7,9]);assert.deepEqual(prompts,[]);assert.equal(listens,2);assert.ok(stages.includes('report-rearmed'));return;}
 assert.deepEqual(writes,[7]);assert.equal(checked,scenario==='away'?1:scenario==='unknown'?11:2);assert.deepEqual(prompts,scenario==='unknown'?['uncertain']:['away','wrong-radio'].includes(scenario)?['away']:[]);assert.equal(listens,['same','redacted'].includes(scenario)?2:1);
});
