"""Opt-in loopback Studio test. Contacts only the explicitly selected keyless model.
Usage: python tools/studio-program-smoke.py PRIVATE_V1_URL MODEL OUTPUT_DIRECTORY
No saved settings, library, device requests, uploads or model retries.
"""
import argparse, base64, hashlib, ipaddress, json, os, pathlib, re, subprocess, tempfile, time
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

ROOT=pathlib.Path(__file__).resolve().parents[1]
PROMPT='a spiral whose top turns faster than its base'

def run(url,model,out,repair_from=None):
    u=urlsplit(url)
    if u.scheme!='http' or u.path!='/v1' or u.username or u.password or u.query or u.fragment or not ipaddress.IPv4Address(u.hostname).is_private: raise ValueError('requires private IPv4 HTTP /v1 provider')
    out.mkdir(exist_ok=False,parents=True)
    with tempfile.TemporaryDirectory(dir=out) as data:
        env={k:v for k,v in os.environ.items() if k.upper() in {'PATH','SYSTEMROOT','USERPROFILE','TEMP','TMP','TMPDIR','HOME','COMSPEC','PATHEXT'}}
        env.update(LUMATESS_PROGRAM_CREATE='1',LUMATESS_MODEL_URL=url,LUMATESS_MODEL=model,LUMATESS_MODEL_KEY='',LUMATESS_LMSTUDIO_PLAN_BASE=url,LUMATESS_LMSTUDIO_PLAN_MODEL=model,LUMATESS_TRUST_KEYLESS_LAN='1',LUMATESS_HOST='127.0.0.1',PORT='0',TITTLE_DATA_DIR=data)
        server=subprocess.Popen(['node','app/src/server.js'],cwd=ROOT,env=env,stdout=subprocess.PIPE,text=True)
        try:
            base=re.fullmatch(r'Lumatess listening at (http://127\.0\.0\.1:\d+)\s*',server.stdout.readline()).group(1)
            with sync_playwright() as pw:
                b=pw.chromium.launch(executable_path=os.getenv('PLAYWRIGHT_CHROMIUM_EXECUTABLE') or None,chromium_sandbox=True,args=['--no-proxy-server']);ctx=b.new_context(service_workers='block',viewport={'width':1280,'height':900}); page=ctx.new_page();posts=[];blocked=[];errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
                def gate(route):
                    q=route.request;u=urlsplit(q.url);p=u.path
                    if q.url.startswith(base+'/') and (q.method=='GET' and (not p.startswith('/api/') or p in {'/api/saved-tittles','/api/studio/model','/api/studio/settings','/api/interfaces'}) or q.method=='POST' and p in {'/api/studio/revise','/api/studio/build'} and p not in posts):
                        if q.method=='POST':posts.append(p)
                        route.continue_();return
                    blocked.append([q.method,p]);route.abort()
                ctx.route('**/*',gate);page.goto(base+'/#create');expect(page.locator('#model-status')).to_contain_text(model);request=PROMPT
                if repair_from:
                    page.locator('#source-panel summary').click();page.locator('#source').fill(repair_from.read_text(encoding='utf8'));page.locator('#apply').click();expect(page.locator('#notice')).to_contain_text('Source applied')
                    request='Original request: '+PROMPT+'. Measured: over the entire loop both the bottom and the top made exactly one turn. The height term changes the starting angle, not the rotation rate. Revise the formula so the time-dependent rate itself varies with height. Give the spiral an initial twist, make the base and top both move, and close the loop at every height. Keep steps small enough to see direction. Check the actual expression at i=0 and i=7 before returning it; correct any misleading comments.'
                page.locator('#prompt').fill(request);start=time.monotonic()
                with page.expect_response(lambda r:r.url==base+'/api/studio/revise',timeout=190000) as response:page.locator('#revise').click()
                r=response.value
                if not r.ok:raise RuntimeError(f'Create: {r.status} {r.text()}')
                src=r.json()['source'];secs=time.monotonic()-start;editor=page.locator('#source');expect(editor).to_have_value(src);expect(editor).to_be_visible();expect(page.locator('#create-preview')).to_be_visible();(out/'model.scene').write_bytes(src.encode());page.locator('#step').click();page.locator('#create-preview').screenshot(path=str(out/'studio.png'))
                data=page.evaluate('''async src=>{const {parseScene,renderPage}=await import('./scene-engine.js');const sc=parseScene(src);if(!sc.ops.every(o=>o.type==='plot'))throw Error('not procedural');const encoded=[];for(let t=0;t<sc.loop;t++)encoded.push(btoa(String.fromCharCode(...renderPage(sc,t))));return {loop:sc.loop,tick:sc.tick,frames:encoded};}''',src)
                raw=b''.join(base64.b64decode(v,validate=True) for v in data['frames']);(out/'preview.rgb').write_bytes(raw)
                binbytes=bytes(page.evaluate('''async source=>{const r=await fetch('api/studio/build',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source})});if(!r.ok)throw Error('build '+r.status);return [...new Uint8Array(await r.arrayBuffer())];}''',src));(out/'motion.bin').write_bytes(binbytes)
                edit='\n'.join(re.sub(r'\bt\b','(t/2)',line) if line.startswith('plot ') else line for line in src.split('\n'));assert src!=edit;editor.fill(edit);page.locator('#apply').click();expect(page.locator('#notice')).to_contain_text('Source applied');assert page.evaluate('''async ([a,b])=>{const {parseScene,renderPage}=await import('./scene-engine.js');a=parseScene(a);b=parseScene(b);for(let t=0;t<a.loop;t++){const ref=renderPage(a,t>>1);if(!renderPage(b,t).every((v,i)=>v===ref[i]))return false;}return true;}''',[src,edit]);assert posts==['/api/studio/revise','/api/studio/build'] and not blocked and not errors,(posts,blocked,errors);b.close()
                report=dict(prompt=request,model=model,seconds=round(secs,3),loop=data['loop'],tick=data['tick'],size=len(binbytes),sha256=hashlib.sha256(binbytes).hexdigest(),editorSlowdownVerified=True,deviceRequests=0);(out/'browser.json').write_text(json.dumps(report,indent=2));print(json.dumps(report))
        finally:server.terminate();server.wait(timeout=10)
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('url');p.add_argument('model');p.add_argument('output',type=pathlib.Path);p.add_argument('--repair-from',type=pathlib.Path);a=p.parse_args();run(a.url,a.model,a.output,a.repair_from)
