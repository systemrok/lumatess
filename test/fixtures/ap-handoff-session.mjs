// Isolated AP sender + session. Only in-memory sockets and synthetic radio data.
import {EventEmitter} from 'node:events';
import {createInterface} from 'node:readline';
import {createSetupSession} from '../../app/src/setup-session.js';
import {createAPBackend} from '../../app/src/setup-ap.js';
const scenario=process.argv[2], writes=[];
const radio={id:'test-radio',ssid:'Tittle-AP',address:'192.168.1.23',gateway:'192.168.1.1',prefix:24};
let listener, reads=0, searches=0, configSocket, finConnects=0;
class Socket extends EventEmitter {
  connect({host,localAddress}) {this.localAddress=localAddress;this.remoteAddress=host;
    if(configSocket)finConnects++;
    if(scenario.startsWith('refused-') && finConnects && (finConnects===1 || scenario==='refused-twice'))
      return queueMicrotask(()=>this.emit('error',Object.assign(Error('connection refused'),{code:'ECONNREFUSED'})));
    queueMicrotask(()=>scenario==='report-first' && configSocket && !configSocket.destroyed
      ? this.emit('error',Error('first connection is still open')) : this.emit('connect'));}
  destroy(){this.destroyed=true;}
  write(bytes,cb){writes.push(bytes[1]);cb();
    const ack=Buffer.from([0,0,13,10]);
    if(bytes[1]===7){configSocket=this;if(scenario!=='report-first')this.emit('data',ack);
      if(scenario!=='manual' && scenario!=='expired'){
        const peer=new Socket();Object.assign(peer,{localAddress:radio.address,remoteAddress:radio.gateway});
        listener.emit('connection',peer);peer.emit('data',Buffer.from('700843756265000211223344550a01022a0d0a','hex'));
      }
    }else if(scenario!=='unconfirmed'){this.emit('data',ack.subarray(0,2));this.emit('data',ack.subarray(2));}
    return true;
  }
}
const ap=createAPBackend({platform:'win32',inventory:async()=>{
    reads++;if(scenario==='slow-checks' && reads>=3)await new Promise(r=>setTimeout(r,2700));
    return reads===4 && ['not-sent','refused-moved'].includes(scenario)?[]:[radio];},makeSocket:()=>new Socket(),
  makeServer:()=>listener=Object.assign(new EventEmitter(),{listen(){queueMicrotask(()=>this.emit('listening'));},close(){}}),
  reportMs:15,...(scenario==='slow-checks'?{}:{stepMs:400,finMs:1000}),purpleMs:scenario==='expired'?50:15000,drainMs:0});
const session=createSetupSession({winAPPrepare:true,runAP:ap.runAP,findHomeDevices:async()=>{searches++;return {networkReady:true,devices:[]};}});
for await(const line of createInterface({input:process.stdin})){const {action,body}=JSON.parse(line);
  try{const result=action==='counts'?{writes,searches}:action==='connects'?finConnects:await session.handle(action,body);console.log(JSON.stringify(result));}
  catch(e){console.log(JSON.stringify({ok:false,status:e.status??500}));}
}
session.close();
