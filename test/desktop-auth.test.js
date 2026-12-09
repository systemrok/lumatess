import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioServer} from '../app/src/server.js';
test('desktop gate rejects another localhost client before serving UI or API',async()=>{
  const server=createStudioServer({authorizeClient:req=>req.headers['x-lumatess-session']==='fixture'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const base=`http://127.0.0.1:${server.address().port}`;
    for(const path of ['/', '/api/interfaces','/api/studio/settings'])assert.equal((await fetch(base+path)).status,403);
    const allowed=await fetch(base+'/',{headers:{'x-lumatess-session':'fixture'}});
    assert.equal(allowed.status,200);assert.match(await allowed.text(),/<title>Lumatess<\/title>/);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
