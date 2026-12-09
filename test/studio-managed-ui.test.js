import assert from 'node:assert/strict';
import test from 'node:test';
import * as studio from '../app/public/studio.js';

const source='title Spark\nloop 2\ntick 100\npoint 1 1 1 255 0 0';
const row={id:'fixture-id',revision:1,title:'Spark',source};
test('legacy v1 collections remain readable together, with no automatic migration', () => {
  const second=source.replace('Spark','Moon');
  const items=new Map([['lumatess.creations.v1',JSON.stringify([source])],['lumatess.studio.creations.v1',JSON.stringify([source,second])]]);
  const storage={getItem:key=>items.get(key)??null,length:items.size,key:i=>[...items.keys()][i]};
  assert.deepEqual(studio.savedCreations(storage).list().map(x=>x.title),['Spark','Moon']);
});
test('managed library reads without writing and sends explicit create, rename and import contracts', async () => {
  const calls=[];
  const library=studio.managedScenes(async (path,options)=>{
    assert.equal(path,'api/studio/scenes');
    const body=options.body && JSON.parse(options.body); calls.push(body);
    return Response.json(body ? {scene:{...row,title:body.source.split('\n')[0].slice(6),source:body.source,revision:body.id?2:1}} : {scenes:[row]});
  });
  assert.deepEqual(await library.list(),[row]);
  const created=await library.save(source); const renamed=source.replace('Spark','Glow');
  assert.equal((await library.save(renamed,created)).revision,2);
  await library.importLegacy(source);
  assert.deepEqual(calls,[undefined,{source},{id:row.id,revision:1,source:renamed},{source,importLegacy:true}]);
});
