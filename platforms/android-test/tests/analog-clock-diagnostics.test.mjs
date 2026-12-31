import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=name=>readFileSync(new URL(`../src/local/lumatess/preview/${name}.java`,import.meta.url),'utf8');
const modes=src('CachedModes'), bridge=src('LocalStudio'), socket=src('ModeSocket');
function ordered(text,...needles){let at=-1;for(const n of needles){at=text.indexOf(n,at+1);assert.notEqual(at,-1,`missing or out of order: ${n}`);}}

test('standalone Analog only: one private trace; no bridge receipt or status/upload payload',()=>{
  ordered(bridge,'if(op.equals("studio/modes/start"))','"analog".equals(slug) ? new AnalogClockTrace()', 'modes.start(ip.getHostAddress()', 'return openBound(cm,bound,ip,deadline);', '},cacheOnly,trace,renew,receipt.mode)', 'finally', 'saveAnalogTrace(trace)');
  ordered(bridge,'private static ModeSocket openBound(', 'return new ModeSocket(boundSocket(cm,bound,ip,deadline));', 'private static Socket boundSocket(', 'connectBound(socket,cm,bound,ip,deadline);return socket;');
  ordered(bridge,'private void saveAnalogTrace(', 'getSharedPreferences("analog-clock-engineering-v1",', 'MODE_PRIVATE', '.putString(trace.slot(),trace.summary())', '.apply()');
  assert.doesNotMatch(bridge,/out\.put\([^;]*trace|result\.put\([^;]*trace|Log\.[deivw]\(/);
  ordered(modes,'session.exchange(TittlePackets.status(),renewing?step(end,TittleStatus.BUDGET_MS):step(end),preflight)', 'trace.firmware=p.firmware', 'session.exchangeSelection(command,step(end,row.op==0x34?5000:2500),atWrite,trace)', 'afterSelect.check()', 'session.exchange(packets.get(index),step(end),afterSelect)');
});

test('wire snapshot follows the guard, write, flush and incremental reply before any rejection',()=>{
  ordered(socket,'if(in.available()!=0)', 'guard.check()', 'trace.writing()', 'out.write(packet)', 'trace.flushing()', 'out.flush()', 'trace.reading()', 'count=in.read(b,n,b.length-n)', 'if(count<0)', 'n+=count', 'trace.received(b,n)', 'remaining(end)', 'if(n>max)');
  const trace=src('AnalogClockTrace');
  assert.match(trace,/new byte\[8\]/);assert.match(trace,/System\.nanoTime\(\)/);assert.match(trace,/Math\.min\(n,prefix.length\)/);
  assert.doesNotMatch(trace,/getMessage|Socket|OutputStream|android\.|JSONObject|packet|IPAddress|token|UUID/);
});

test('existing exact mode matcher remains the only route to cached ACK or data request',()=>{
  ordered(modes,'afterSelect.check();','Arrays.equals(ack,new byte[]{0,0,13,10}) || Arrays.equals(ack,new byte[]{0,0,op,0,13,10})','trace.outcome="ack"','return new Result(0,0)','!Arrays.equals(ack,new byte[]{0,0,op,1,1,13,10}) && !Arrays.equals(ack,TittlePackets.NEED_DATA)','trace.outcome="mismatch"','throw new IOException()', 'trace.outcome="data-request"','if(cacheOnly)','TittlePackets.upload(data,false)');
  assert.equal(modes.match(/session\.exchangeSelection\(command/g)?.length,1);
});

test('EOF, timeout and partial prefixes survive without fallback reads or another write',()=>{
  ordered(socket,'catch(EOFException e)','trace.outcome="eof";throw e;', 'catch(SocketTimeoutException e)','trace.outcome="timeout";throw e;', 'finally{if(trace!=null)trace.endExchange();}');
  ordered(socket,'count=in.read(b,n,b.length-n)', 'if(n==0)throw new NoReply();throw timeout;', 'if(count<0)throw new EOFException()', 'trace.received(b,n)', 'trace.outcome="oversized"', 'return Arrays.copyOf(b,n)', 'trace.outcome="malformed"');
  assert.equal(socket.match(/out\.write\(packet\)/g)?.length,1);
  assert.equal(socket.match(/in\.read\(/g)?.length,1);
});

test('preflight is not a selection write and all non-selection exchanges omit capture',()=>{
  ordered(modes,'trace.phase="asset"','row.snapshot(assets)','trace.phase="lan"','preflight.check()','trace.phase="open"','io.open(step(end))','trace.phase="status"','session.exchange(TittlePackets.status()', 'TittleStatus.parse(status)','trace.phase="before-write"','beforeSelect.check()','session.exchangeSelection(');
  assert.match(socket,/byte\[\] exchange\([^{}]+\{\s*return exchangeWire\(packet,end,guard,null,false\);/);
  assert.match(socket,/byte\[\] exchangeWeather25\([^{}]+\{\s*return exchangeWire\(packet,end,guard,null,true\);/);
  ordered(socket,'byte[] deviceInfo(', 'return exchangeExact(new byte[]{0x70,3,13,10},length,end,guard);',
    'byte[] exchangeExact(', 'return exchangeWire(packet,end,guard,null,false,length);');
  assert.match(modes,/if\(!"analog"\.equals\(slug\)\)trace=null/);
  const detail=src('AnalogClockTrace');
  assert.match(detail,/private long writeUs=-1,flushUs=-1,readUs=-1,firstByteUs=-1,lastByteUs=-1,endUs=-1/);
  assert.match(detail, /"2.5".equals\(firmware\)\|\|"2.10".equals\(firmware\)\?firmware:"other"/);
  assert.doesNotMatch(bridge,/public [^{}]+(summary|saveAnalogTrace|analogClockTrace)\(/i);
});
