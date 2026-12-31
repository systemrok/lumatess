"""Only the Logs surfaces, with all network calls intercepted. No native package or Tittle."""
import os
import re
import unittest
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

PUBLIC=Path(__file__).resolve().parents[1]/'app/public'
STAMP='2026-01-02T22:03:04.005Z'
START=dict(app='Lumatess',build=59,version='fixture',capacity=10000,discarded=0,
           startup=[dict(time=STAMP,operation='Startup',platform='linux',os='6',arch='x64',node='22',version='fixture',build=59)])

class Identity(unittest.TestCase):
    def setUp(self):
        pw=sync_playwright().start();self.addCleanup(pw.stop)
        self.browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_EXECUTABLE'));self.addCleanup(self.browser.close)

    def page(self,edition,weather=None,version='1.0.0'):
        p=self.browser.new_page(service_workers='block');self.addCleanup(p.close)
        def intercept(route):
            f=route.request.url.split('/lumatess/')[-1]
            if not f:
                return route.fulfill(content_type='text/html',body=f'<html data-hosted-log-origin="http://primary.test" data-help-edition="{"android" if edition.startswith("android") else "web"}" data-android-standalone="{str(edition=="android").lower()}"><body><span class="app-version">v{version}</span><div id="device"></div></body></html>')
            if f in ('local-logs.js','hosted-logs.js','mode-log-fields.js','setup-wizard.js','studio-completion.js'):
                return route.fulfill(content_type='text/javascript',body=(PUBLIC/f).read_bytes())
            if f=='api/logs/startup':return route.fulfill(json={**START,'version':version})
            if edition=='desktop' and f=='api/setup/capabilities':return route.fulfill(json={'enabled':True,'networkLog':True})
            if edition=='desktop' and f=='api/setup/network-log':
                events=[dict(time=STAMP,operationId=42,operation='Animation',direction=d,outcome=outcome,
                             playback=dict(kind='Animation',id=2369,version=4))
                        for d,outcome in [('local','requested'),('send','write attempt'),('receive','received'),('local','HTTP result')]]
                if weather:events.append(dict(time=STAMP,operation='Weather',direction='local',weather=weather))
                return route.fulfill(json={**START,'events':events,'replyDiagnostics':False})
            route.abort()
            self.fail(f)
        p.route('**/*',intercept);p.goto('http://primary.test/lumatess/')
        p.evaluate("""async edition=>{
          const real=window.fetch;window.queue=[];document.execCommand=()=>{window.copied=document.querySelector('textarea').value;return true};
          window.fetch=(url,opts)=>opts?.method==='POST'||String(url).includes('weather/current?')?new Promise((resolve,reject)=>queue.push({resolve,reject,opts})):real(url,opts);
          if(edition==='desktop')await import('./setup-wizard.js');
          else if(edition==='lan')await (await import('./hosted-logs.js')).installHostedLogs(document);
          else (await import('./local-logs.js')).installLocalLogs(document);
          window.post=(op,b)=>fetch('api/studio/'+op,{method:'POST',body:JSON.stringify(b)});
        }""",edition)
        p.get_by_role('button',name='Logs').click();return p

    def test_weather_lookup_display_and_copy(self):
        lookup=dict(city='S\u00e3o Paulo',id=3448439,ms=127,status=503,reason='http')
        for edition in ('web','lan','android','desktop'):
            with self.subTest(edition=edition):
                p=self.page(edition,lookup);field=p.get_by_role('textbox')
                if edition!='desktop':
                    p.evaluate('''async ([edition,lookup])=>{
                      const query=fetch('api/studio/weather/current?id=3448439');
                      const answer=new Response('{"error":"PRIVATE"}',{status:502,headers:edition==='android'?{}:
                        {'X-Lumatess-Weather':encodeURIComponent(JSON.stringify(lookup))}});
                      if(edition==='android')answer.logWeather=lookup;
                      queue[0].resolve(answer);if(await query!==answer || answer.bodyUsed)throw Error('response changed');
                      const start=post('weather/start',{cityId:3448439,selection:'PRIVATE'});
                      const refresh={...lookup,ms:19,status:200,reason:'ok'};
                      const result=new Response('{}',{headers:edition==='android'?{}:
                        {'X-Lumatess-Weather':encodeURIComponent(JSON.stringify(refresh))}});
                      if(edition==='android')result.logWeather=refresh;
                      queue[1].resolve(result);await start;
                    }''',[edition,lookup])
                expect(field).to_have_value(re.compile('127 ms'),timeout=1500)
                if edition!='desktop':expect(field).to_have_value(re.compile('19 ms'),timeout=1500)
                text=field.input_value();self.assertNotIn('PRIVATE',text)
                for label in ('S\u00e3o Paulo','3448439','app.tittlelight.com','HTTP 503','TLS unverified'):
                    self.assertIn(label,text)
                self.assertEqual(text.count('127 ms'),1)
                p.get_by_role('button',name='Copy log').click();self.assertEqual(p.evaluate('window.copied'),field.input_value())

    def test_interleaved_issued_ids_display_and_copy(self):
        for edition in ('web','android','lan'):
            with self.subTest(edition=edition):
                p=self.page(edition);field=p.get_by_role('textbox');expect(p.get_by_role('checkbox')).to_have_count(0)
                p.evaluate("""async edition=>{
                  const a=post('device/play',{originalSlug:'droplight',title:'SECRET'});
                  const b=post('modes/start',{preset:'lifting',selection:'SECRET'});
                  const c=post('device/play',{id:2369,cacheOnly:true,brightness:0});
                  const reply=(i,op,playback)=>{
                    const networkLog={events:['send','receive','local'].map((direction,k)=>({direction,operation:op,time:Date.now(),
                      outcome:['write attempt','received','HTTP result'][k],playback,step:'playback',playbackOutcome:k===2?playback.outcome:undefined}))};
                    const receivedReplies={records:[{hex:'abcd',protocol:'TCP'}],omittedBytes:0};
                    const transport={events:[[Date.now(),'send','playback','TCP','192.0.2.1',9999,18]],omitted:0};
                    const r=new Response(JSON.stringify({ok:true,networkLog,receivedReplies,password:'SECRET'}),{headers:edition==='web'?{
                      'X-Lumatess-Transport':JSON.stringify(transport),'X-Lumatess-Playback':JSON.stringify(playback)}:{}});
                    if(edition==='android')Object.defineProperty(r,'logPlayback',{value:playback});queue[i].resolve(r);
                  };
                  reply(2,'Animation',{kind:'Animation',id:2369,version:4,outcome:'selected-cached'});
                  reply(1,'Clock / Music',{kind:'Clock',id:5390,version:6});
                  reply(0,'Animation',{kind:'Animation',originalSlug:'droplight',id:33100009,version:11,outcome:'uploaded'});
                  await Promise.all([a,b,c]);
                }""",edition)
                self.assertEqual(p.evaluate('queue.length'),3)
                expect(field).to_have_value(re.compile('Droplight'),timeout=1300)
                self.assertNotIn('ab cd',field.input_value())
                text=field.input_value();self.assertNotIn('SECRET',text);self.assertNotIn('0x',text)
                for n,label in [(1,'Droplight | ID: 33100009 | v11'),(2,'Lifting | ID: 5390 | v6'),(3,'New Year Fireworks | ID: 2369 | v4')]:
                    rows=[l for l in text.splitlines() if f'#{n:04}' in l];self.assertTrue(rows,text)
                    for row in rows:
                        self.assertIn(label,row)
                        self.assertRegex(row,r'^\d{2}:\d{2}:\d{2}\.\d{3} \| #\d+ \| (Animation|Clock) \| ')
                        self.assertLessEqual(row.count('Animation | '),1)
                self.assertIn('Upload acknowledged',text);self.assertIn('Cached selection acknowledged',text)
                p.get_by_role('button',name='Copy log').click();self.assertEqual(text,p.evaluate('window.copied'))

    def test_desktop_log_copy(self):
        p=self.page('desktop');field=p.get_by_role('textbox')
        expect(field).to_have_value(re.compile('Fireworks'))
        lines=field.input_value().splitlines()
        self.assertIn(' | Startup | ',lines[0]);self.assertIn(' | Device | ',lines[1]);self.assertIn(' | OS | ',lines[2])
        events=lines[next(i for i,l in enumerate(lines) if ' | Locale | ' in l)+1:]
        self.assertEqual(len(events),4)
        for line in events:self.assertIn(' | #0042 | Animation | New Year Fireworks | ID: 2369 | v4 | ',line)
        p.get_by_role('button',name='Copy log').click();self.assertEqual(p.evaluate('window.copied'),field.input_value())

    def test_refusal_and_probe_without_hex(self):
        p=self.page('web');field=p.get_by_role('textbox')
        p.evaluate("""async()=>{
          const a=post('modes/start',{preset:'sparks'});queue[0].reject(Error('SECRET'));await a.catch(()=>{});
          const b=fetch('api/probe',{method:'POST',body:'{}'});
          queue[1].resolve(new Response('{}',{headers:{'X-Lumatess-Playback':JSON.stringify({kind:'Animation',probe:true,id:9008,version:2,name:'Droplight'})}}));await b;
        }""")
        text=field.input_value();self.assertIn('Sparks | ID: 2251 | v5',text);self.assertIn('Unknown animation | ID: 9008 | v2',text)
        for bad in ['SECRET','Droplight','Reply:']:self.assertNotIn(bad,text)

    def test_hosted_android_receipt_uses_actual_key_without_opt_in_or_new_request(self):
        p=self.page('android-hosted');field=p.get_by_role('textbox')
        p.evaluate("""async()=>{
          const a=post('device/play',{originalSlug:'droplight'});
          queue[0].resolve(new Response(JSON.stringify({ok:true,kind:'scene',originalSlug:'droplight',id:33100009,version:3,
            outcome:'selected-cached',uploadBytes:0,uploadPackets:0,secret:'SECRET'})));
          const r=await a;if((await r.json()).version!==3)throw Error('control response consumed');
        }""")
        expect(field).to_have_value(re.compile(r'Droplight \| ID: 33100009 \| v3'),timeout=1000)
        self.assertNotIn('SECRET',field.input_value());self.assertEqual(p.evaluate('queue.length'),1)

    def test_web_transport_omission_keeps_count_and_identity(self):
        p=self.page('web');field=p.get_by_role('textbox')
        p.evaluate("""async()=>{
          const job=post('modes/start',{preset:'lifting'});
          const trace={omitted:17,events:[[Date.now(),'receive','mode exchange','TCP','192.0.2.1',9999,6]]};
          queue[0].resolve(new Response('{}',{headers:{'X-Lumatess-Transport':JSON.stringify(trace)}}));
          await job;
        }""")
        text=field.input_value();self.assertEqual(p.evaluate('queue.length'),1)
        rows=[line.split(' | ',1)[1] for line in text.splitlines() if '#0001' in line]
        prefix='#0001 | Clock | Lifting | ID: 5390 | v6 | '
        self.assertEqual(rows,[prefix+'Earlier transport events omitted: 17',
                               prefix+'RECEIVE | mode exchange | TCP | 192.0.2.1:9999 | 6 B | received',
                               prefix+'HTTP result | 200'])
        p.get_by_role('button',name='Copy log').click();self.assertEqual(p.evaluate('window.copied'),text)

    def test_hosted_unreadable_replies_log_status_without_consuming_or_retrying(self):
        p=self.page('lan');field=p.get_by_role('textbox');expect(p.get_by_role('checkbox')).to_have_count(0)
        p.evaluate("""async()=>{
          const cases=[['modes/start',{preset:'lifting'},502,'<html>SECRET</html>'],
            ['device/play',{originalSlug:'droplight'},204,null],
            ['device/play',{id:2369},200,'{"outcome":"uploaded","secret":"SECRET"'],
            ['modes/start',{preset:'sparks'},200,'{"ok":true,"secret":"SECRET"}']];
          for(const [op,body,status,text] of cases){
            const job=post(op,body);
            const r=new Response(text,{status,statusText:'SECRET'});
            if(body.preset==='sparks')r.clone=()=>{throw Error('SECRET')};
            queue.at(-1).resolve(r);
            if(await job!==r || r.bodyUsed || await r.text()!==(text??''))throw Error('control response changed');
          }
        }""")
        expect(field).to_have_value(re.compile(r'(?:[^#]*#){4}'),timeout=1500)
        text=field.input_value();self.assertEqual(p.evaluate('queue.length'),4)
        self.assertEqual(text.count('#'),4,text)
        for row in ('#0001 | Clock | Lifting | ID: 5390 | v6 | HTTP error | 502',
                    '#0002 | Animation | Droplight | New | HTTP result | 204',
                    '#0003 | Animation | New Year Fireworks | ID: 2369 | v4 | HTTP result | 200',
                    '#0004 | Music | Sparks | ID: 2251 | v5 | HTTP result | 200'):
            self.assertIn(row,text)
        self.assertNotRegex(text,r'SECRET|acknowledged|Reply:')
        p.get_by_role('button',name='Copy log').click();self.assertEqual(p.evaluate('window.copied'),text)

    def test_original_mismatches_keep_only_request_title(self):
        for edition in ('web','lan','android','android-hosted'):
            with self.subTest(edition=edition):
                p=self.page(edition);field=p.get_by_role('textbox')
                count=p.evaluate("""async edition=>{
                  const original={kind:'Animation',originalSlug:'droplight',outcome:'uploaded'};
                  const key={id:33100009,version:3};
                  const cases=[{...original,...key,originalSlug:undefined},{...original,...key,originalSlug:'magnetic-sand'},
                    original,{...original,...key,version:0},{...original,id:2369,version:4},{...original,id:2369,version:3}];
                  for(const playback of cases){
                    const job=post('device/play',{originalSlug:'droplight'});
                    const event={direction:'local',operation:'Animation',time:Date.now(),outcome:'HTTP result',playback,playbackOutcome:'uploaded'};
                    const body=edition==='android-hosted'?{...playback,kind:'scene',ok:true}:{networkLog:{events:[event]}};
                    const r=new Response(JSON.stringify(body),{headers:edition==='web'?{'X-Lumatess-Playback':JSON.stringify(playback)}:{}});
                    if(edition==='android')Object.defineProperty(r,'logPlayback',{value:playback});
                    queue.at(-1).resolve(r);await (await job).json();
                  }
                  return cases.length;
                }""",edition)
                p.wait_for_function("n=>document.querySelector('textarea').value.split('#').length===n+1",arg=count,timeout=1500)
                self.assertEqual(p.evaluate('queue.length'),count)
                text=field.input_value();self.assertEqual(text.count('Animation | Droplight | New'),count,text)
                self.assertNotRegex(text,r'acknowledged|ID:|Magnetic Sand')
                p.get_by_role('button',name='Copy log').click();self.assertEqual(p.evaluate('window.copied'),text)

    def test_conflicting_diagnostic_cannot_acknowledge_a_different_request(self):
        p=self.page('web');field=p.get_by_role('textbox')
        p.evaluate("""async()=>{
          const job=post('device/play',{id:2369});
          queue[0].resolve(new Response('{}',{headers:{'X-Lumatess-Playback':JSON.stringify({kind:'Animation',id:94,version:165,outcome:'selected-cached'})}}));
          await job;
        }""")
        text=field.input_value();self.assertIn('New Year Fireworks | ID: 2369 | v4',text)
        self.assertNotIn('virgo',text);self.assertNotIn('acknowledged',text)