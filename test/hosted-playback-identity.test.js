import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once,EventEmitter} from 'node:events';
import {createStudioServer} from '../app/src/server.js';
import {createPlayer} from '../app/src/studio-device-play.js';
import {prepareReceivedAction} from '../app/src/hosted-log.js';
import {createSetupNetworkLog,modeReplyLog,notePlaybackRequest,traffic} from '../app/src/network-log.js';

const ip='10.1.2.3', host='studio.test:5177', origin=`http://${host}`;
test('configured hosted client gets typed identity only on verified probe and failed Original; no capture headers',async t=>{
  for(const [k,v] of Object.entries({LUMATESS_PUBLIC_ORIGIN:origin,LUMATESS_ENABLE_ORIGIN_PLAYBACK:'1'})){
    const old=process.env[k];process.env[k]=v;t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  const calls=[];
  const app=createStudioServer({deviceProtocol:{probeTittle:async()=>({ipAddress:ip,source:'device-info'}),readCurrentMode:async peer=>{
    calls.push('read');modeReplyLog(peer)('Current mode: Music',()=>{throw Error('hex disabled');},{presetId:2251,presetVersion:5});return 'Music';
  }}});
  // Exercise the same dispatcher with an injected slot manager, not the host neighbor table.
  const play=createPlayer({slots:{prepare:async()=>({id:33100009,version:11})},verifyNeighbor:async()=>true,exchange:async peer=>{
    calls.push('status');traffic('playback','TCP')('send',peer,9999,5);throw Error('not a public error');
  }});
  app.listen(0,'127.0.0.1');await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
  function post(path,body,headers={}){
    return new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port:app.address().port,agent:false,method:'POST',path:'/api/'+path,
        headers:{host,origin,'content-type':'application/json',...headers}},async res=>{
        try {
          const chunks=[];for await(const c of res)chunks.push(c);
          const json=JSON.parse(Buffer.concat(chunks));
          assert.equal(res.headers['x-lumatess-transport'],undefined);
          for(const key of ['receivedReplies','networkLog','probeReplyHex','playbackInfo'])assert.equal(json[key],undefined);
          assert.doesNotMatch(JSON.stringify(json),/not a public error/);
          resolve([res.statusCode,JSON.parse(res.headers['x-lumatess-playback']??'null')]);
        }catch(e){reject(e);}
      });req.once('error',reject);req.end(JSON.stringify({ip,...body}));
    });
  }
  assert.deepEqual(await post('probe',{includeCurrentMode:true}),[200,{kind:'Music',id:2251,version:5,probe:true}]);
  const req={method:'POST',url:'/api/studio/device/play',headers:{host,origin},socket:{remoteAddress:'192.0.2.8'}};
  const result={};
  const dispatch=prepareReceivedAction(req,{setHeader:(k,v)=>{result[k]=JSON.parse(v);}});
  await assert.rejects(dispatch(()=>play({ip,originalSlug:'droplight'})),e=>e.status===502);
  assert.deepEqual(result,{'X-Lumatess-Playback':{kind:'Animation',originalSlug:'droplight',id:33100009,version:11}});
  assert.deepEqual(await post('probe',{includeCurrentMode:true},{origin:'https://other.invalid'}),[403,null]);
  assert.deepEqual(calls,['read','status']);
});

test('interleaved playback callbacks retain dispatch identity even on the same peer',async()=>{
  const recorder=createSetupNetworkLog('linux',()=>({})),route='/api/studio/device/play';
  const replies=[];
  function start(id){return recorder.run(route,()=>new Promise(resolve=>{
    const res=Object.assign(new EventEmitter(),{statusCode:200});recorder.beginAction(route,res);
    notePlaybackRequest({id});const report=traffic('playback','TCP');report('send',ip,9999,18);
    replies.push(()=>{report('receive',ip,9999,6);res.emit('finish');resolve();});
  }));}
  const a=start(94),b=start(2369);replies[1]();await b;replies[0]();await a;
  const {events}=recorder.snapshot();assert.deepEqual(events.map(e=>e.operationId),[1,1,2,2,2,2,1,1]);
  for(const e of events)assert.equal(e.playback.id,e.operationId===1?94:2369);
});
