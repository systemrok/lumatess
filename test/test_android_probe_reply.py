"""Source adapter + real browser fetch/header behavior; every URL is intercepted (no APK)."""
import os
from pathlib import Path
import unittest
from playwright.sync_api import sync_playwright

ADAPTER = Path(__file__).resolve().parents[1] / 'platforms/android-test/studio/android.js'


class ProbeReplyAdapter(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
        cls.addClassCleanup(cls.browser.close)

    def mount(self, base, bridge='', version=None):
        ctx = self.browser.new_context(service_workers='block')
        self.addCleanup(ctx.close)
        self.http = []
        def intercept(route):
            if route.request.url == base+'studio.html':
                return route.fulfill(content_type='text/html',body='<title>Fixture</title>')
            self.http.append((route.request.url,route.request.method,route.request.headers,route.request.post_data_json))
            enabled = route.request.headers.get('x-lumatess-probe-reply') == '1'
            route.fulfill(json={'probeReplyHex':'700500ffffffffff0d0a'} if enabled else {'ok':True})
        ctx.route('**/*',intercept)
        p = ctx.new_page(); p.goto(base+'studio.html')
        p.evaluate("""() => {localStorage.setItem('android.prefsImported.v1','1'); window.calls=[];}""")
        if bridge: p.evaluate(bridge)
        p.add_script_tag(path=str(ADAPTER))
        return p

    def test_standalone_scoped_opt_in_and_late_cancellation(self):
        p=self.mount('https://offline.lumatess.invalid/', """() => {window.AndroidStudio={request(id,op,raw){
            const body=JSON.parse(raw); calls.push([id,op,body]);
            if(window.hold)return;
            androidReply(id,{device:{ipAddress:body.ip,currentMode:'Music'},controlSelection:'proof',
                ...(body.includeProbeReply && {probeReplyHex:'700540000000000008cb05203fffffffffff0d0a'})});}};}""")
        data=p.evaluate("""async () => {
            const body={ip:'192.0.2.1',includeCurrentMode:true},
                probe=(b,headers,signal,url='api/probe')=>fetch(url,{method:'POST',body:JSON.stringify(b),headers,signal});
            const on=new Headers([['x-lumatess-probe-reply','1']]);
            const yes=await (await probe(body,on)).json();
            for(const [b,h,url] of [[body,{}],[{ip:body.ip},on],[{...body,includeCurrentMode:'true'},on],
                [body,{'X-Lumatess-Probe-Reply':'1, 1'}],[body,on,'api/probe?extra=1']]){
                if((await (await probe(b,h,undefined,url)).json()).probeReplyHex)throw Error('unsolicited bytes');
            }
            const forged=await probe({...body,includeProbeReply:true},{});
            hold=true; const abort=new AbortController(),late=probe(body,on,abort.signal);
            await new Promise(r=>setTimeout(r,0)); const id=calls.at(-1)[0];abort.abort();
            androidReply(id,{probeReplyHex:yes.probeReplyHex});
            const revoked=await late;return {yes,forged:forged.ok,revoked:await revoked.json(),calls};
        }""")
        self.assertNotIn('probeReplyHex',data['yes'])
        self.assertEqual(data['yes']['device']['currentMode'],'Music')
        self.assertFalse(data['forged']); self.assertNotIn('probeReplyHex',data['revoked']); self.assertFalse(data['revoked']['ok'])
        self.assertEqual([op for _,op,_ in data['calls']],['probe']*7)
        self.assertEqual([b.get('includeProbeReply') for _,_,b in data['calls']],[None]*7); self.assertEqual(self.http,[])

    def test_stable_alternate_android_routes_ignore_diagnostic_headers(self):
        for mode,base,bridge in [
            ('https','https://fixture.invalid/confirmed/base/',''),
            ('pinned','https://lan-fixture.lumatess.invalid/',"() => {window.LumatessLanServer={authority:()=>'fixture.home.arpa',request:(id,...args)=>{calls.push(args);lumatessLanReply(id,200,{ok:true})}}}"),
            ('offline','https://offline.lumatess.invalid/',"() => {window.AndroidStudio={request:(id,op,b)=>{calls.push(JSON.parse(b));androidReply(id,{device:{ipAddress:'192.0.2.1'}})}}}")]:
            with self.subTest(mode=mode):
                p=self.mount(base,bridge,version='1.0.0')
                data=p.evaluate("""async()=> (await fetch('api/probe',{method:'POST',body:JSON.stringify({ip:'192.0.2.1',includeCurrentMode:true}),
                    headers:{'X-Lumatess-Probe-Reply':'1','X-Lumatess-Receive-Bytes':'1','X-Lumatess-Log':'reply','X-Lumatess-Transport':'1'}})).json()""")
                self.assertNotIn('probeReplyHex',data)
                if mode=='offline': self.assertNotIn('includeProbeReply',p.evaluate('calls[0]'))
                elif mode=='pinned': self.assertEqual(p.evaluate('calls[0][3]'),'')
                else:
                    headers=self.http[0][2]
                    self.assertNotIn('x-lumatess-receive-bytes',headers);self.assertNotIn('x-lumatess-probe-reply',headers)
                    self.assertEqual(headers.get('x-lumatess-log'),'events');self.assertEqual(headers.get('x-lumatess-transport'),'1')

    def test_https_preserves_confirmed_same_origin_subpath_and_header(self):
        base='https://fixture.invalid/confirmed/base/'
        p=self.mount(base)
        reply=p.evaluate("""async () => (await fetch('api/probe',{method:'POST',headers:{'X-Lumatess-Probe-Reply':'1'},
            body:JSON.stringify({includeCurrentMode:true})})).json()""")
        self.assertEqual(reply,{'ok':True})
        self.assertEqual(len(self.http),1)
        url,method,headers,body=self.http[0]; self.assertEqual((url,method,headers.get('x-lumatess-probe-reply'),body),
            (base+'api/probe','POST',None,{'includeCurrentMode':True}))

    def test_private_http_uses_only_existing_pinned_request(self):
        p=self.mount('https://lan-fixture.lumatess.invalid/',"""() => {window.LumatessLanServer={authority:()=>'fixture.home.arpa',
            request:(id,...args)=>{calls.push(args);lumatessLanReply(id,200,{ok:true});}};}""")
        data=p.evaluate("""async () => {
            for(const [route,b,v] of [['probe',{includeCurrentMode:true},'1'],['probe',{},'1'],
                                     ['probe',{includeCurrentMode:true},'0'],['scan',{},'1']])
                await fetch('api/'+route,{method:'POST',body:JSON.stringify(b),headers:{'X-Lumatess-Probe-Reply':v}});
            return calls;}""")
        self.assertEqual(data,[['POST','probe','{"includeCurrentMode":true}',''],['POST','probe','{}',''],
                               ['POST','probe','{"includeCurrentMode":true}',''],['POST','scan','{}','']]);self.assertEqual(self.http,[])