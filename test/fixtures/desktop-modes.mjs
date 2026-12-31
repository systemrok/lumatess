// Offline fixture: exercise the actual server listener, never open a socket or adapter.
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {createStudioServer} from '../../app/src/server.js';
export const ip='192.168.42.31', mac='02:00:00:00:42:31';
export function fixture(extra={},legacyRoot) {
  const wire=[], state={mac:null,probeMajor:2,probeMinor:7,fw:7,status:'ok',reply:'ack'};
  const neighbor=async()=>state.mac;
  function reply(host,port,p){
    wire.push([host,port,p.toString('hex')]);
    if(p[0]===0x60){
      if(state.status==='malformed')return Buffer.from('6002070d0a','hex');
      const s=Buffer.alloc(27);s.set([0x60,state.status==='unsupported'?3:2,state.fw]);s.write('Demo cube',6);s.set([13,10],25);return s;
    }
    if(![0x34,0x41].includes(p[0]))throw Error('Unexpected device opcode');
    return Buffer.from(state.reply==='ack'?[0,0,p[0],0,13,10]:state.reply==='missing'?[0,0,p[0],1,1,13,10]:[]);
  }
  const server=createStudioServer({desktopModes:!legacyRoot,...(!legacyRoot && {authorizeClient:r=>r.headers['x-lumatess-session']==='fixture'}),
    modeOptions:{...(legacyRoot?{env:{LUMATESS_ENABLE_MODE_TRIAL:'1',LUMATESS_ENABLE_CLOCK_CACHE_FILL:'1',LUMATESS_MODE_ASSET_DIR:legacyRoot}}:
      {env:{},verifyAsset:()=>{throw Error('Private file check in desktop mode');}}),neighbor,exchange:reply,connect:({host,port})=>{
      const socket=new EventEmitter();socket.destroy=()=>{};
      socket.write=(packet,cb)=>{cb();socket.emit('data',reply(host,port,packet));};return socket;
    }},deviceProtocol:{listIPv4Interfaces:()=>[],probeTittle:async address=>({ipAddress:address,name:'Demo cube',macAddress:'',source:'device-status',firmwareVersionHigh:state.probeMajor,firmwareVersionLow:state.probeMinor})},...extra});
  async function request(url,body,headers={},method=body===undefined?'GET':'POST'){
    const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);
    Object.assign(req,{url,method,rawHeaders:['Host','127.0.0.1:45177'],headers:{host:'127.0.0.1:45177',origin:'http://127.0.0.1:45177','content-type':'application/json','x-lumatess-session':'fixture',...headers},socket:{remoteAddress:'127.0.0.1',localPort:45177}});
    return new Promise(resolve=>{const res={setHeader(){},writeHead(n){this.status=n;},end(s){resolve([this.status,JSON.parse(s)]);}};server.emit('request',req,res);});
  }
  return {wire,state,request,server};
}
