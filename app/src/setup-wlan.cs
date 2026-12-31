// Windows Native Wi-Fi API. Read-only Smart setup scans. No profiles or connection changes.
using System;
using System.Collections.Generic;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;

public static class LumatessWlan {
    [DllImport("wlanapi.dll")] static extern uint WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr handle);
    [DllImport("wlanapi.dll")] static extern uint WlanCloseHandle(IntPtr handle, IntPtr reserved);
    [DllImport("wlanapi.dll")] static extern uint WlanQueryInterface(IntPtr handle, ref Guid id, int opcode, IntPtr reserved, out uint size, out IntPtr data, IntPtr valueType);
    [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr data);
    [DllImport("wlanapi.dll")] static extern uint WlanGetNetworkBssList(IntPtr handle, ref Guid id,
        IntPtr ssid, int bssType, [MarshalAs(UnmanagedType.Bool)] bool secure, IntPtr reserved, out IntPtr data);
    const int CurrentConnection = 7, AnyBss = 3;
    // Fixed wlanapi.h prefixes on Windows x64: two DWORDs + WCHAR profile[256],
    // DOT11_SSID (DWORD length + 32 bytes), DWORD BssType, DOT11_MAC_ADDRESS.
    const int SsidLength = 520, SsidBytes = 524, BssType = 556, Bssid = 560, ConnectionPrefix = 566;
    public class Snapshot {
        public List<Record> rows = new List<Record>();
        public uint openError;
        public int active;
        public bool denied, failed;
        public string power;
    }
    static byte[] Current(IntPtr h, Guid id, Snapshot result) {
        uint size; IntPtr data;
        uint error=WlanQueryInterface(h,ref id,CurrentConnection,IntPtr.Zero,out size,out data,IntPtr.Zero);
        if (error!=0 || data==IntPtr.Zero) {
            if(data!=IntPtr.Zero) WlanFreeMemory(data);
            if(error==5) result.denied=true;
            else result.failed=true;
            return null;
        }
        try {
            var bytes=new byte[Math.Min(size,(uint)ConnectionPrefix)];
            Marshal.Copy(data,bytes,0,bytes.Length); return bytes;
        } finally { WlanFreeMemory(data); }
    }
    public class Record {
        public string @interface, localIp, ssid64, bssid;
        public int frequencyMHz; // Zero means unavailable, never an inferred band.
    }
    // One current-connection snapshot contains both hints, regardless of band.
    public static Record Decode(byte[] a) {
        if (a==null || a.Length<BssType+4 || BitConverter.ToInt32(a,0)!=1 || BitConverter.ToInt32(a,BssType)!=1) return null;
        var record=new Record();
        int len=BitConverter.ToInt32(a,SsidLength);
        if (len>=1 && len<=32) record.ssid64=Convert.ToBase64String(a,SsidBytes,len);
        if (a.Length>=Bssid+6 && (a[Bssid]&1)==0)
            for (int i=Bssid; i<Bssid+6; i++) if (a[i]!=0) {
                record.bssid=BitConverter.ToString(a,Bssid,6).Replace('-',':').ToLowerInvariant(); break;
            }
        return record;
    }
    // wlanapi.h WLAN_BSS_LIST: two DWORDs, then fixed WLAN_BSS_ENTRYs.
    // IE blobs follow the array. Never follow IE offsets or return nearby networks.
    const int MaxListBytes = 4 * 1024 * 1024, Header = 8, Entry = 360;
    const int EntryBssid = 40, EntryType = 48, CenterKHz = 92;
    public static int DecodeFrequency(byte[] list, string bssid, string ssid64) {
        if (String.IsNullOrEmpty(bssid) || list==null || list.Length<Header || list.Length>MaxListBytes ||
            BitConverter.ToInt32(list,0)!=list.Length) return 0;
        int count=BitConverter.ToInt32(list,4);
        if (count<1 || count>(list.Length-Header)/Entry) return 0;
        int mhz=0;
        for (int i=0; i<count; i++) {
            int offset=Header+i*Entry;
            string address=BitConverter.ToString(list,offset+EntryBssid,6).Replace('-',':');
            if (!String.Equals(address,bssid,StringComparison.OrdinalIgnoreCase)) continue;
            if (mhz!=0 || BitConverter.ToInt32(list,offset+EntryType)!=1) return 0;
            int len=BitConverter.ToInt32(list,offset);
            if (len<0 || len>32 || (len>0 && ssid64!=null && Convert.ToBase64String(list,offset+4,len)!=ssid64)) return 0;
            int khz=BitConverter.ToInt32(list,offset+CenterKHz);
            if (khz<=0 || khz%1000!=0) return 0;
            mhz=khz/1000;
        }
        return mhz;
    }
    static int CachedFrequency(IntPtr h, Guid id, Record record, Snapshot result) {
        IntPtr data=IntPtr.Zero;
        try {
            uint error=WlanGetNetworkBssList(h,ref id,IntPtr.Zero,AnyBss,false,IntPtr.Zero,out data);
            if (error==5) result.denied=true;
            if (error!=0 || data==IntPtr.Zero) return 0;
            int size=Marshal.ReadInt32(data);
            if (size<Header || size>MaxListBytes) return 0;
            byte[] list=new byte[size];
            Marshal.Copy(data,list,0,size);
            return DecodeFrequency(list,record.bssid,record.ssid64);
        } finally { if (data!=IntPtr.Zero) WlanFreeMemory(data); }
    }
    // Suggestions never contribute to sender evidence. Only this explicit path
    // can request a scan. Do not return an inventory of nearby network names.
    public class Hint { public string bssid; public int dbm; }
    public class ScanResult {
        public string status;
        public uint error;
        public List<Hint> matches=new List<Hint>();
        public List<string> names=new List<string>();
        public ScanResult(string status,uint error=0){this.status=status;this.error=error;}
    }
    // Driver caches may retain a recent beacon across a successful scan. Prefer
    // post-request observations. Never treat this cache as association evidence.
    public static ScanResult Classify(byte[] list,string name,long now,long since) {
        if(String.IsNullOrEmpty(name))return new ScanResult("invalid");
        return ClassifyList(list,name,now,since);
    }
    public static ScanResult ClassifyNames(byte[] list,long now,long since) {
        return ClassifyList(list,null,now,since);
    }
    // A null filter is internal to name discovery. Never return unrelated radio addresses.
    static ScanResult ClassifyList(byte[] list,string name,long now,long since) {
        if (list==null || list.Length<Header || list.Length>MaxListBytes ||
            BitConverter.ToInt32(list,0)!=list.Length) return new ScanResult("invalid");
        int count=BitConverter.ToInt32(list,4);
        if (count<0 || count>(list.Length-Header)/Entry) return new ScanResult("invalid");
        var fresh=new ScanResult("ok");var recent=new ScanResult("recent");
        bool exact=false,band=false;
        for(int i=0;i<count;i++) {
            int p=Header+i*Entry,len=BitConverter.ToInt32(list,p);
            if(len<1 || len>32 || BitConverter.ToInt32(list,p+EntryType)!=1 || (list[p+EntryBssid]&1)!=0)continue;
            string encoded=Convert.ToBase64String(list,p+4,len);
            if(name!=null && encoded!=name)continue;
            exact=true;
            int khz=BitConverter.ToInt32(list,p+CenterKHz);
            if(khz!=2484000 && (khz<2412000 || khz>2472000 || (khz-2412000)%5000!=0))continue;
            band=true;
            long seen=BitConverter.ToInt64(list,p+80);
            if(seen<=0 || seen>now || now-seen>300000000L)continue;
            string radio=BitConverter.ToString(list,p+EntryBssid,6).Replace('-',':').ToLowerInvariant();
            int rssi=BitConverter.ToInt32(list,p+56);
            if(radio=="00:00:00:00:00:00" || radio=="02:00:00:00:00:00" || rssi < -127 || rssi>0) continue;
            var bucket=seen>=since?fresh:recent;
            if(name==null){
                if(bucket.names.Count<128 && !bucket.names.Contains(encoded))bucket.names.Add(encoded);
                continue;
            }
            if(bucket.matches.Count>=128)return new ScanResult("invalid");
            bucket.matches.Add(new Hint {bssid=radio,dbm=rssi});
        }
        if(name==null && (fresh.names.Count>0 || recent.names.Count>0)){
            if(fresh.names.Count==0)return recent;
            foreach(string item in recent.names)if(fresh.names.Count<128 && !fresh.names.Contains(item))fresh.names.Add(item);
            return fresh;
        }
        if(fresh.matches.Count>0)return fresh;
        if(recent.matches.Count>0)return recent;
        return new ScanResult(band?"stale":exact?"other-band":"no-match");
    }
    public static List<Hint> DecodeHints(byte[] list,string name,long now,long since) {
        var result=Classify(list,name,now,since);
        return result.status=="ok"?result.matches:new List<Hint>();
    }
    [DllImport("wlanapi.dll")] static extern uint WlanScan(IntPtr handle,ref Guid id,IntPtr ssid,IntPtr ie,IntPtr reserved);
    static bool SameStation(IntPtr h, Guid id, string name, string radio, Snapshot access) {
        var row=Decode(Current(h,id,access));
        return row!=null && row.ssid64==name && row.bssid==radio;
    }
    // WLAN_NOTIFICATION_SOURCE_ACM and wlan_notification_acm_scan_{complete,fail}.
    const uint Acm=8, ScanComplete=7, ScanFail=8;
    [StructLayout(LayoutKind.Sequential)]
    struct Notice { public uint source,code; public Guid id; public uint size; public IntPtr data; }
    delegate void Callback(ref Notice notice,IntPtr context);
    [DllImport("wlanapi.dll")] static extern uint WlanRegisterNotification(IntPtr h,uint source,
        [MarshalAs(UnmanagedType.Bool)] bool ignoreDuplicates,Callback callback,IntPtr context,IntPtr reserved,out uint previous);
    [DllImport("wlanapi.dll")] static extern uint WlanEnumInterfaces(IntPtr h,IntPtr reserved,out IntPtr data);
    static ScanResult Error(string stage,uint error) {
        return new ScanResult(error==5?"denied":error==1062?"service-off":error==0x80342002?"radio-off":stage,error);
    }
    public class ScanBatch {
        readonly HashSet<Guid> pending=new HashSet<Guid>();
        public readonly List<Guid> Completed=new List<Guid>();
        public ScanResult Failure;
        public void Arm(Guid id){lock(pending)pending.Add(id);}
        public void Reject(Guid id,uint code) {
            lock(pending){
                pending.Remove(id);Completed.Remove(id);
                if(Failure==null || code==5)Failure=Error("scan-error",code);
                System.Threading.Monitor.PulseAll(pending);
            }
        }
        public void Notify(uint source,uint code,Guid id,uint reason) {
            if(source!=Acm || (code!=ScanComplete && code!=ScanFail))return;
            lock(pending){
                if(!pending.Remove(id))return;
                if(code==ScanComplete)Completed.Add(id);
                else if(Failure==null)Failure=new ScanResult("scan-failed",reason);
                System.Threading.Monitor.PulseAll(pending);
            }
        }
        // Seal the batch under the same lock used by native callbacks. A slow
        // second adapter must not suppress a completed adapter or add late hits.
        public void Finish(int milliseconds){WaitForResults(milliseconds,true);}
        public bool Wait(int milliseconds){return WaitForResults(milliseconds,false);}
        bool WaitForResults(int milliseconds,bool seal){
            var timer=System.Diagnostics.Stopwatch.StartNew();
            lock(pending){
                while(pending.Count!=0){
                    int left=milliseconds-(int)timer.ElapsedMilliseconds;
                    if(left<=0){
                        if(seal){pending.Clear();if(Failure==null)Failure=new ScanResult("timeout");}
                        return false;
                    }
                    System.Threading.Monitor.Wait(pending,left);
                }
                return true;
            }
        }
    }
    // WLAN_INTERFACE_INFO_LIST has an 8-byte header and 532-byte records.
    // A disconnected WLAN can scan even when Ethernet owns the route.
    static ScanResult WirelessIds(IntPtr h,List<Guid> ids) {
        IntPtr data=IntPtr.Zero;
        try {
            uint error=WlanEnumInterfaces(h,IntPtr.Zero,out data);
            if(error!=0 || data==IntPtr.Zero)return Error("enumerate-error",error);
            int count=Marshal.ReadInt32(data);
            if(count<0 || count>8)return new ScanResult("invalid");
            for(int i=0;i<count;i++){
                Guid id=(Guid)Marshal.PtrToStructure(IntPtr.Add(data,8+532*i),typeof(Guid));
                if(id!=Guid.Empty && !ids.Contains(id))ids.Add(id);
            }
            return ids.Count==0?new ScanResult("no-adapter"):null;
        }finally{if(data!=IntPtr.Zero)WlanFreeMemory(data);}
    }
    static ScanResult ReadHints(IntPtr h,Guid id,string name,long since){
        IntPtr data=IntPtr.Zero;
        try {
            uint error=WlanGetNetworkBssList(h,ref id,IntPtr.Zero,AnyBss,false,IntPtr.Zero,out data);
            if(error!=0 || data==IntPtr.Zero)return Error("list-error",error);
            int size=Marshal.ReadInt32(data);
            if(size<Header || size>MaxListBytes)return new ScanResult("invalid");
            var list=new byte[size];Marshal.Copy(data,list,0,size);
            return ClassifyList(list,name,DateTime.UtcNow.ToFileTimeUtc(),since);
        } finally {if(data!=IntPtr.Zero)WlanFreeMemory(data);}
    }
    public static ScanResult Hints(string name,string adapter,string radio,bool refresh) {
        if(String.IsNullOrEmpty(name) || name.Length>44 || (String.IsNullOrEmpty(radio) && !refresh))return new ScanResult("invalid");
        return Scan(name,adapter,radio,refresh);
    }
    public static ScanResult Names(bool refresh) {
        return Scan(null,null,null,refresh);
    }
    static ScanResult Scan(string name,string adapter,string radio,bool refresh) {
        bool wired=String.IsNullOrEmpty(radio);
        IntPtr h;uint version;
        uint error=WlanOpenHandle(2,IntPtr.Zero,out version,out h);
        if(error!=0)return Error("open-error",error);
        Callback callback=null;
        try {
            var ids=new List<Guid>();
            var access=new Snapshot();
            if(wired){
                var problem=WirelessIds(h,ids);if(problem!=null)return problem;
            }else{
                foreach(var nic in NetworkInterface.GetAllNetworkInterfaces()){
                    Guid id;
                    if(nic.NetworkInterfaceType==NetworkInterfaceType.Wireless80211 && nic.Name==adapter &&
                       Guid.TryParse(nic.Id,out id) && SameStation(h,id,name,radio,access))ids.Add(id);
                }
                if(access.denied)return Error("query-error",5);
                if(ids.Count!=1)return new ScanResult("changed");
            }
            long since=0;var batch=new ScanBatch();
            if (refresh) {
                callback=delegate(ref Notice n,IntPtr context){
                    uint reason=n.source==Acm && n.code==ScanFail && n.size>=4 && n.data!=IntPtr.Zero?
                        unchecked((uint)Marshal.ReadInt32(n.data)):0;
                    batch.Notify(n.source,n.code,n.id,reason);
                };
                uint previous;
                error=WlanRegisterNotification(h,Acm,false,callback,IntPtr.Zero,IntPtr.Zero,out previous);
                if(error!=0)return Error("notify-error",error);
                since=DateTime.UtcNow.ToFileTimeUtc();
                foreach(var item in ids){
                    Guid id=item;batch.Arm(id);
                    // Broadcast only. Do not transmit the typed network name.
                    error=WlanScan(h,ref id,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
                    if(error!=0)batch.Reject(id,error);
                }
                batch.Finish(4800);
                // Some drivers update the BSS cache without delivering scan-complete.
                // Only for a single associated sender: one passive read, never a second
                // scan. All eligible entries are advisory (recent), not a fresh scan.
                if(!wired && batch.Failure!=null && batch.Failure.status=="timeout") {
                    Guid id=ids[0];
                    var cached=ReadHints(h,id,name,long.MaxValue);
                    if(!SameStation(h,id,name,radio,access))
                        return access.denied?Error("query-error",5):new ScanResult("changed");
                    if(cached.status=="denied")return cached;
                    cached.matches.RemoveAll(row=>String.Equals(row.bssid,radio,StringComparison.OrdinalIgnoreCase));
                    return cached.status=="recent" && cached.matches.Count>0 ? cached : batch.Failure;
                }
                ids=batch.Completed;
            }
            var fresh=new ScanResult("ok");var recent=new ScanResult("recent");
            var miss=new ScanResult("no-match");
            foreach(Guid id in ids){
                var row=ReadHints(h,id,name,since);
                if(!wired && !SameStation(h,id,name,radio,access))
                    return access.denied?Error("query-error",5):new ScanResult("changed");
                if(name==null && (row.status=="ok" || row.status=="recent")){
                    var names=row.status=="ok"?fresh.names:recent.names;
                    foreach(string value in row.names)if(names.Count<128 && !names.Contains(value))names.Add(value);
                }else if(row.status=="ok")fresh.matches.AddRange(row.matches);
                else if(row.status=="recent")recent.matches.AddRange(row.matches);
                else if(row.status=="stale" || (row.status=="other-band" && miss.status=="no-match"))miss=row;
                else if(row.status!="no-match" && row.status!="other-band")batch.Failure=row;
            }
            if(name==null){
                if(batch.Failure!=null && batch.Failure.status=="denied")return batch.Failure;
                if(fresh.names.Count==0)return recent.names.Count>0?recent:(batch.Failure??miss);
                foreach(string value in recent.names)if(fresh.names.Count<128 && !fresh.names.Contains(value))fresh.names.Add(value);
                return fresh;
            }
            var selected=fresh.matches.Count>0?fresh:recent;
            if(selected.matches.Count>128)return new ScanResult("invalid");
            if(selected.matches.Count>0)return selected;
            return batch.Failure??miss;
        } finally {
            // Closing the handle unregisters notifications and waits for callbacks.
            WlanCloseHandle(h,IntPtr.Zero);GC.KeepAlive(callback);
        }
    }
    // wlanapi.h: wlan_intf_opcode_radio_state, DWORD count, then 12-byte
    // WLAN_PHY_RADIO_STATE entries. Never equate missing data with power off.
    public static string DecodePower(byte[] bytes) {
        if(bytes==null || bytes.Length<4) return "unknown";
        int count=BitConverter.ToInt32(bytes,0);
        if(count<1 || count>64 || bytes.Length<4+count*12) return "unknown";
        var seen=new HashSet<int>();bool on=false;
        for(int i=0;i<count;i++) {
            int p=4+i*12, id=BitConverter.ToInt32(bytes,p);
            int sw=BitConverter.ToInt32(bytes,p+4), hw=BitConverter.ToInt32(bytes,p+8);
            if(id<0 || id>=64 || !seen.Add(id) || sw<1 || sw>2 || hw<1 || hw>2)return "unknown";
            if(sw==1 && hw==1)on=true;
        }
        return on?"on":"radio-off";
    }
    static string IdleLink(IntPtr h) {
        var ids=new List<Guid>();var failure=WirelessIds(h,ids);
        if(failure!=null)return failure.status;
        bool anyOn=false;
        foreach(Guid item in ids) {
            Guid id=item;IntPtr data=IntPtr.Zero;uint size;
            try {
                uint error=WlanQueryInterface(h,ref id,4,IntPtr.Zero,out size,out data,IntPtr.Zero);
                if(error!=0 || data==IntPtr.Zero || size<4 || size>772)return "unknown";
                var bytes=new byte[size];Marshal.Copy(data,bytes,0,bytes.Length);
                string power=DecodePower(bytes);
                if(power=="unknown")return power;
                if(power=="on")anyOn=true;
            } finally {if(data!=IntPtr.Zero)WlanFreeMemory(data);}
        }
        return anyOn?"disconnected":"radio-off";
    }
    public static Snapshot Inspect() { return Inspect(false); }
    public static Snapshot Inspect(bool includeBand) { return Inspect(includeBand,includeBand); }
    public static Snapshot Inspect(bool includeBand,bool includeIdlePower) {
        var result=new Snapshot(); IntPtr h; uint version;
        result.openError=WlanOpenHandle(2,IntPtr.Zero,out version,out h);
        if(result.openError!=0) return result;
        try {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                Guid id;
                if(nic.NetworkInterfaceType!=NetworkInterfaceType.Wireless80211 || nic.OperationalStatus!=OperationalStatus.Up || !Guid.TryParse(nic.Id,out id)) continue;
                result.active++;
                var record=Decode(Current(h,id,result));
                if(record==null) continue;
                if (includeBand && record.bssid!=null && record.bssid!="02:00:00:00:00:00") {
                    int mhz=CachedFrequency(h,id,record,result);
                    var after=Decode(Current(h,id,result));
                    if (after!=null && after.bssid==record.bssid && after.ssid64==record.ssid64)
                        record.frequencyMHz=mhz;
                }
                foreach (var ip in nic.GetIPProperties().UnicastAddresses) {
                    if(ip.Address.AddressFamily!=AddressFamily.InterNetwork || ip.DuplicateAddressDetectionState!=DuplicateAddressDetectionState.Preferred) continue;
                    result.rows.Add(new Record {@interface=nic.Name, localIp=ip.Address.ToString(),
                        ssid64=record.ssid64,bssid=record.bssid,frequencyMHz=record.frequencyMHz});
                }
            }
            if(includeIdlePower && result.active==0) result.power=IdleLink(h);
        } finally { WlanCloseHandle(h,IntPtr.Zero); }
        return result;
    }
}