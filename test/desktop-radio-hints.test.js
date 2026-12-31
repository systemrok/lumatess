// Inert native adapters and pure filtering only. Never open the wizard or a real radio.
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as mac from '../app/src/setup-mac.js';
import * as smart from '../app/src/setup-smart.js';
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const sender={choice:'1'.repeat(64),interface:'en0',ssid:' Home ',bssid:'02:ab:00:00:00:12',band:'5',crossBand:true};
const row={bssid:'02:ab:00:00:00:13',dbm:-50};
const data={ssid64:Buffer.from(sender.ssid).toString('base64'),radio:sender.bssid,band:'5',matches:[row]};
test('CoreWLAN lookup only uses an authorized native app and a stable, exact association',async()=>{
 assert.equal(typeof mac.macRadioHints,'function');
 let calls=0;
 const binding={authorization:()=> 'allowed',radioHints:async(name,refresh)=>{
  assert.equal(name,'en0');assert.equal(refresh,true);calls++;return JSON.stringify(data);
 }};
 assert.deepEqual(await mac.macRadioHints(sender,true,binding),[row]);
 for(const patch of [{ssid64:'SG9tZQ=='},{radio:row.bssid},{band:'6'},{matches:null}]){
  const other={...binding,radioHints:async()=>JSON.stringify({...data,...patch})};
  assert.deepEqual(await mac.macRadioHints(sender,true,other),[]);
 }
 for(const state of ['undecided','denied','restricted','disabled']){
  assert.deepEqual(await mac.macRadioHints(sender,true,{...binding,authorization:()=>state}),[]);
 }
 assert.equal(calls,1);
 const src=read('platforms/desktop/mac-wifi.m');
 assert.match(src,/napi_queue_async_work/);
 assert.match(src,/cachedScanResults/);assert.match(src,/scanForNetworksWithSSID:/);
 assert.match(src,/isEqualToData:/);assert.match(src,/kCWChannelBand2GHz/);
 assert.doesNotMatch(src,/associateToNetwork|setPower:|disassociate\]/);
});

test('hints are advisory, scoped to an offered sender, strong first and never returned as raw records',async()=>{
 assert.equal(typeof smart.radioHints,'function');
 const request={choice:sender.choice,ssid:sender.ssid,refresh:false};
 const other={bssid:'02:ab:00:00:00:14',dbm:-75};
 const signal=new AbortController().signal;
 let calls=0;
 const native=async()=>{calls++;return [other,{...row,private:'never'},{...row,bssid:row.bssid.toUpperCase(),dbm:-60},
   {bssid:sender.bssid,dbm:-12},{bssid:'ff:ff:ff:ff:ff:ff',dbm:-25},{bssid:'02:00:00:00:00:00',dbm:-43},null]};
 const look=(offered=[sender],obj=request,platform='win32')=>smart.radioHints(offered,obj,signal,{platform,native});
 for(const platform of ['darwin','win32'])assert.deepEqual(await look([sender],request,platform),[row,other]);
 for(const patch of [{ssid:'Home'},{ssid:' Home'},{choice:'bad'},{refresh:1},{password:'never'},{bssid:row.bssid}])assert.deepEqual(await look([sender],{...request,...patch}),[]);
 for(const opts of [[],[sender,sender],[{...sender,blocked:true}],[{...sender,bssid:''}],[{...sender,band:'2.4'}]])assert.deepEqual(await look(opts),[]);
 const wired={choice:sender.choice,wired:true,ssid:'',bssid:''};
 assert.deepEqual(await look([wired]),[]);
 assert.deepEqual(await look([wired],{...request,refresh:true},'darwin'),[]);
 // Wired senders have no current Wi-Fi radio to exclude.
 assert.deepEqual(await look([wired],{...request,refresh:true}),[{bssid:sender.bssid,dbm:-12},row,other]);
 assert.equal(calls,3);
 assert.deepEqual(await smart.radioHints([sender],request,AbortSignal.abort(),{platform:'win32',native}),[]);
 assert.equal(calls,3);
});
test('Windows helper keeps names out of commands; actual sender and typed target remain distinct',async()=>{
 assert.equal(typeof smart.windowsRadioHints,'function');
 for(const refresh of [false,true]){
  const result=await smart.windowsRadioHints(sender, sender.ssid,refresh,new AbortController().signal,async(exe,args,opt)=>{
   const cmd=args.at(-1);assert.ok(!cmd.includes(sender.ssid) && !cmd.includes(sender.bssid));
   assert.match(cmd,/::Hints\(/);assert.equal(opt.env.LUMA_NAME64,data.ssid64);
   assert.equal(opt.env.LUMA_RADIO,sender.bssid);assert.equal(opt.env.LUMA_REFRESH,refresh?'1':'0');
   assert.ok(opt.windowsHide && opt.timeout<=8000);return {stdout:JSON.stringify([row])};
  });assert.deepEqual(result,[row]);
 }
});
test('radio hints are a bounded, no-store desktop-only operation outside provisioning',()=>{
 const session=read('app/src/setup-session.js'),server=read('app/src/server.js');
 assert.ok(server.includes("action==='smart-radios'"));
 assert.match(server,/action==='smart-radios'[^\n]*smartReceiverCheck[^\n]*macWindow/);
 const path=session.split("if(action==='smart-radios'){")[1]?.split("if(action==='smart-prepare')")[0];
 assert.ok(path && path.includes('radioReport(offered,') && path.includes('AbortSignal.timeout('));
 assert.match(path,/scan-request/);assert.match(path,/scan-result/);
 assert.doesNotMatch(path,/start\(|runSmart|prepareSmartReceiver|\.password|offered\s*=/);
});

test('strongest fresh exact match prefills only an unchanged, untouched draft',()=>{
 const src=read('app/public/setup-wizard.js');
 const code=src.match(/^function radioHintModel\([^]*?^\}/m)?.[0];assert.ok(code);
 const model=runInNewContext(`(${code})`,{validMac:v=>/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(v)});
 const state={ssid:'Home',requested:'Home',value:'',edited:false,elapsed:40};
 const evaluate=(rows,patch={})=>model(rows,{...state,...patch});
 assert.equal(evaluate([row]).suggestion,row.bssid);
 for(const patch of [{value:'AA'},{edited:true},{ssid:'home'},{elapsed:30001},{elapsed:-1}])assert.equal(evaluate([row],patch).suggestion,'');
 const multiple=evaluate([row,{bssid:'02:ab:00:00:00:22',dbm:-75}]);
 assert.equal(multiple.suggestion,row.bssid);assert.equal(multiple.options.length,2);
 assert.equal(evaluate([...multiple.options].reverse()).suggestion,row.bssid);
 assert.equal(evaluate(multiple.options,{edited:true}).suggestion,'');
 assert.equal(evaluate(multiple.options,{value:'manual'}).suggestion,'');
 for(const bad of [[],null,[null],[{...row,dbm:999}],[row,row],[{...row,bssid:'02:00:00:00:00:00'}]])assert.equal(evaluate(bad).options.length,0);
 const picker=src.split('function radioPicker(')[1].split('function details(sender)')[0];
 assert.match(picker,/if\(search \|\| access\.blocked\)void lookup\(true,true,true\)/);
 assert.match(picker,/live\(token\) && requireDraft\(\)/);assert.match(picker,/event\.isTrusted/);
 assert.match(picker,/Refresh access points/);assert.doesNotMatch(picker,/Find access points/);
 assert.match(picker,/draft\.ssid===requested && draft\.sender===sender/);assert.match(picker,/await api\([^]*if\(!valid\(\)\)return/);assert.match(picker,/advanced.open=true/);
 assert.doesNotMatch(picker,/No matching radio available/);assert.match(picker,/setup\/smart-radios/);
 assert.doesNotMatch(picker,/password|localStorage|setup\/start|uiNote\(|innerHTML|\.click\(/);
});

test('desktop access point labels start with the requested SSID; selection still uses only the BSSID',()=>{
 const src=read('app/public/setup-wizard.js');
 const picker=src.split('function radioPicker(')[1].split('function details(sender)')[0];
 assert.match(picker,/const requested=draft\.ssid;/);
 assert.match(picker,/node\(select,'option','Automatic · strongest signal here'\)\.value='auto'/);
 // Evaluate only the display template, never the wizard or a network lookup.
 const template=picker.match(/node\(select,'option',(`[^`]*`)\)\.value=item\.bssid\.toUpperCase\(\)/)?.[1];
 assert.ok(template);
 const item={bssid:'02:ab:cd:12:34:56',dbm:-35};
 for(const requested of ['moss',' Home & <office> ','W'.repeat(32),'網路']){
  assert.equal(runInNewContext(template,{item,requested}),`${requested} · 02:AB:CD:12:34:56 · -35 dBm`);
 }
 assert.match(picker,/radio\.value=edited\?select\.value:select\.options\[1\]\.value/);
});

test('in-flight hints are discarded after cancellation, failure or changed adapter',async()=>{
 const args={choice:sender.choice,ssid:sender.ssid,refresh:true};
 const controller=new AbortController(),delayed=Promise.withResolvers();
 const pending=smart.radioHints([sender],args,controller.signal,{platform:'win32',native:()=>delayed.promise});
 controller.abort();delayed.resolve([row]);assert.deepEqual(await pending,[]);
 const signal=new AbortController().signal;
 for(const native of [async()=>{throw Error('unavailable')},async()=>Array(129).fill(row)]){
  assert.deepEqual(await smart.radioHints([sender],args,signal,{platform:'darwin',native}),[]);
 }
 const binding={authorization:()=> 'allowed',radioHints:async()=>JSON.stringify({...data,radio:row.bssid})};
 assert.deepEqual(await mac.macRadioHints(sender,false,binding),[]);
});

test('Windows scan report distinguishes native failures, timeout, cached hits and empty success without inventory',async()=>{
 const wired={wired:true,choice:sender.choice,ssid:'',bssid:''};
 const ask={choice:sender.choice,ssid:'Home',refresh:true};
 const check=(native,patch={})=>smart.radioReport([wired],{...ask,...patch},new AbortController().signal,{platform:'win32',native});
 assert.equal(typeof smart.radioReport,'function');
 for(const [status,error] of [['denied',5],['service-off',1062],['scan-failed',123],['no-match',0],['no-adapter',0],['other-band',0],['stale',0]]){
  const report=await check(async()=>({status,error,matches:[],detail:'not for logs'}));
  assert.deepEqual(report,{status,error,radios:[]});
 }
 for(const code of ['ETIMEDOUT','unexpected']){
  const report=await check(async()=>{throw Object.assign(Error('sensitive'),{code})});
  assert.equal(report.status,code==='ETIMEDOUT'?'timeout':'unavailable');
  assert.doesNotMatch(JSON.stringify(report),/sensitive|unexpected/);
 }
 for(const value of [{status:'denied',matches:[row],error:5},{status:'ok',error:5,matches:[row]},
  {status:'arbitrary',error:0,matches:[]},{status:'ok',error:0,matches:[null]},{status:'ok',error:-1,matches:[row]}]){
  assert.deepEqual((await check(async()=>value)).radios,[]);
 }
 assert.deepEqual(await check(async()=>({status:'recent',error:0,matches:[{...row,secret:'omit'}]})),{status:'recent',error:0,radios:[row]});
 let called=false;await check(async()=>{called=true;},{refresh:false});assert.equal(called,false);
});

test('lookup failures explain the next step without echoing native or user strings',()=>{
 const code=read('app/public/setup-wizard.js').match(/^function scanMessage\([^]*?^\}/m)?.[0];assert.ok(code);
 const message=runInNewContext(`(${code})`);
 for(const [status,what] of [['denied',/Location/],['timeout',/timed out/],['no-adapter',/adapter/],
  ['other-band',/2.4 GHz/],['no-match',/Wi-Fi name/],['stale',/recent/],['cooldown',/seconds/],['radio-off',/turn on/i]])assert.match(message(status),what);
 assert.doesNotMatch(message('private-exception'),/private-exception/);
 assert.notEqual(message('unavailable'),message('no-match'));
});

// Exercise the actual PowerShell serialization and Windows orchestration with
// every P/Invoke replaced before compilation. No real adapter or setup visit.
test('wired Windows helper round-trips a disconnected interface, ACM result and errors',{skip:process.platform!=='win32'},async()=>{
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const {execFileSync}=await import('node:child_process');
 const text=read('app/src/setup-wlan.cs').replace(/\[DllImport\("wlanapi\.dll"\)\] static extern [^;]+;/g,'');
 assert.doesNotMatch(text,/DllImport|static extern/);
 const fake=text.replace('batch.Finish(4800);','batch.Finish(0);').replace('NetworkInterface.GetAllNetworkInterfaces()','new[]{new {Name="en0",NetworkInterfaceType=NetworkInterfaceType.Wireless80211,Id=testId.ToString()}}').replaceAll('NetworkInterface.GetAllNetworkInterfaces()','new NetworkInterface[0]').trim().slice(0,-1)+`
    static Callback cb;
    static string scenario {get{return Environment.GetEnvironmentVariable("FIXTURE_ASSOC");}}
    static int scans,reads;
    public static ScanResult TimeoutCase(string mode){
        Environment.SetEnvironmentVariable("FIXTURE_ASSOC",mode);
        calls=reads=scans=0;
        var result=Hints("SG9tZQ==","en0","02:00:00:00:00:12",true);
        if(scans!=1 || reads>1)throw new Exception("extra native request");
        return result;
    }
    static Guid testId=new Guid("12345678-1234-1234-1234-123456789abc");
    static uint WlanOpenHandle(uint v,IntPtr z,out uint ver,out IntPtr h){ver=2;h=new IntPtr(1);return 0;}
    static uint WlanCloseHandle(IntPtr h,IntPtr z){return 0;}
    static uint WlanQueryInterface(IntPtr h,ref Guid id,int op,IntPtr z,out uint sz,out IntPtr d,IntPtr t){
        sz=0;d=IntPtr.Zero;
        if(scenario.StartsWith("cache-") || (scenario=="after" && calls++==0)){
            var a=new byte[566];a[0]=1;a[520]=4;System.Text.Encoding.ASCII.GetBytes("Home").CopyTo(a,524);
            if(scenario=="cache-deny" && calls>0)return 5;
            a[556]=1;a[560]=2;a[565]=(byte)(scenario=="cache-change" && calls>0?17:18);calls++;sz=(uint)a.Length;d=Marshal.AllocHGlobal(a.Length);Marshal.Copy(a,0,d,a.Length);return 0;
        }
        return 5;
    }
    static int calls;
    static void WlanFreeMemory(IntPtr p){Marshal.FreeHGlobal(p);}
    static uint WlanEnumInterfaces(IntPtr h,IntPtr z,out IntPtr data){
        data=Marshal.AllocHGlobal(540);Marshal.WriteInt32(data,1);Marshal.StructureToPtr(testId,IntPtr.Add(data,8),false);return 0;
    }
    static uint WlanRegisterNotification(IntPtr h,uint source,bool ignore,Callback handler,IntPtr c,IntPtr r,out uint prev){
        cb=handler;prev=0;return source==8?0u:87u;
    }
    static uint WlanScan(IntPtr h,ref Guid id,IntPtr ssid,IntPtr ie,IntPtr z){
        if(id!=testId || ssid!=IntPtr.Zero)throw new Exception("wrong target");
        if(Environment.GetEnvironmentVariable("FIXTURE_DENY")=="1")return 5;
        scans++;
        if(scenario.StartsWith("cache-") && scenario!="cache-fail")return 0;
        var n=new Notice{source=8,code=scenario=="cache-fail"?8u:7u,id=id};cb(ref n,IntPtr.Zero);return 0;
    }
    static uint WlanGetNetworkBssList(IntPtr h,ref Guid id,IntPtr ssid,int type,bool secure,IntPtr z,out IntPtr data){
        if(id!=testId)throw new Exception("wrong BSS interface");
        reads++;data=IntPtr.Zero;
        if(scenario=="cache-refused")return 5;
        var a=new byte[368];BitConverter.GetBytes(368).CopyTo(a,0);a[4]=1;a[8]=4;
        System.Text.Encoding.ASCII.GetBytes("Home").CopyTo(a,12);a[48]=2;a[53]=19;a[56]=1;
        BitConverter.GetBytes(-50).CopyTo(a,64);long age=scenario=="cache-old"?310000000L:scenario=="cache-future"?-60000000L:scenario.StartsWith("cache-")?10000000L:0L;
        BitConverter.GetBytes(DateTime.UtcNow.ToFileTimeUtc()-age).CopyTo(a,88);
        if(scenario=="cache-name")a[12]=88;
        if(scenario=="cache-self")a[53]=18;
        BitConverter.GetBytes(scenario=="cache-band"?5220000:2437000).CopyTo(a,100);data=Marshal.AllocHGlobal(a.Length);Marshal.Copy(a,0,data,a.Length);return 0;
    }
}`;
 assert.doesNotMatch(fake,/GetAllNetworkInterfaces|DllImport|static extern/);
 const dir=mkdtempSync(join(tmpdir(),'wired-hints-')),path=join(dir,'inert.cs');
 try{
  writeFileSync(path,fake,{flag:'wx'});
  // No live WLAN API, adapter enumeration, network change or wizard.
  const script=`$ErrorActionPreference='Stop'; Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE
    foreach ($case in 'hit','old','future','name','band','self','change','deny','refused','fail') {
      $r=[LumatessWlan]::TimeoutCase('cache-'+$case)
      Write-Output ($case+':'+$r.status+':'+$r.matches.Count)
    }`;
  const outcomes=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {env:{...process.env,LUMATESS_WLAN_SOURCE:path},windowsHide:true,encoding:'utf8',timeout:15000});
  assert.deepEqual(outcomes.trim().split(/\r?\n/),['hit:recent:1','old:timeout:0','future:timeout:0','name:timeout:0',
    'band:timeout:0','self:timeout:0','change:changed:0','deny:denied:0','refused:denied:0','fail:scan-failed:0']);
  const wired={choice:sender.choice,wired:true,ssid:'',bssid:''};
  const request={choice:sender.choice,ssid:'Home',refresh:true};
  for(const mode of ['allowed','denied','before','after']){
   const deny=mode==='denied';
   const run=async(exe,args,opt)=>{
    assert.ok(args.at(-1).includes('$env:LUMATESS_WLAN_SOURCE'));
    const env={...opt.env,LUMATESS_WLAN_SOURCE:path,FIXTURE_DENY:deny?'1':'0',FIXTURE_ASSOC:mode};
    return {stdout:execFileSync(exe,args,{...opt,env,encoding:'utf8'})};
   };
   if(mode==='allowed' || mode==='denied'){
    assert.equal(typeof smart.windowsNetworkNames,'function');
    const readNames=(s,sig)=>smart.windowsNetworkNames(s,sig,run);
    const ask={choice:sender.choice,mode:'names'};
    const result=await smart.networkNames([wired],ask,new AbortController().signal,{platform:'win32',native:readNames});
    assert.deepEqual(result,deny?{status:'denied',error:5,names:[]}:{status:'ok',error:0,names:['Home']});
    // A passive station read succeeds even when the inert WlanScan would refuse.
    const passive=await smart.networkNames([sender],ask,new AbortController().signal,{platform:'win32',native:readNames});
    assert.deepEqual(passive,{status:'ok',error:0,names:['Home']});
   }
   const native=(s,n,r,sig)=>smart.windowsRadioHints(s,n,r,sig,run);
   const current=mode==='before' || mode==='after'?{...sender,ssid:'Home',bssid:'02:00:00:00:00:12'}:wired;
   const result=await smart.radioReport([current],request,new AbortController().signal,{platform:'win32',native});
   assert.deepEqual(result,mode!=='allowed'?{status:'denied',error:5,radios:[]}:{status:'ok',error:0,radios:[{bssid:'02:00:00:00:00:13',dbm:-50}]});
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('Windows scan denial stays blocked until a successful check, even after returning from Settings',()=>{
 const code=read('app/public/setup-wizard.js').match(/^function accessRecovery\([^]*?^\}/m)?.[0];
 assert.ok(code,'missing access recovery policy');
 const resolve=runInNewContext(`(${code})`);
 const initial={blocked:false};
 for(const status of ['no-match','other-band','timeout','cooldown','busy','unavailable','no-adapter','invalid',undefined]){
  assert.deepEqual({...resolve(initial,status)},{pane:'',blocked:false});
 }
 const denied=resolve(initial,'denied');
 assert.deepEqual({...denied},{pane:'location',blocked:true});
 for(const status of ['denied','timeout','no-adapter','invalid','busy','service-off','cancelled','changed','unavailable',undefined]){
  assert.equal(resolve(denied,status).blocked,true,status);
 }
 for(const status of ['ok','recent','no-match','other-band','stale']){
  const next=resolve(denied,status);assert.equal(next.blocked,false,status);
  assert.deepEqual({...resolve(next,'denied')},{pane:'location',blocked:true});
 }
});
