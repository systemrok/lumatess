// Read-only Windows Native Wi-Fi API. No profile, BSS list, scan or connection changes.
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
    const int CurrentConnection = 7;
    // Fixed wlanapi.h prefixes on Windows x64: two DWORDs + WCHAR profile[256],
    // DOT11_SSID (DWORD length + 32 bytes), DWORD BssType, DOT11_MAC_ADDRESS.
    const int SsidLength = 520, SsidBytes = 524, BssType = 556, Bssid = 560, ConnectionPrefix = 566;
    static byte[] Current(IntPtr h, Guid id) {
        uint size; IntPtr data;
        if (WlanQueryInterface(h,ref id,CurrentConnection,IntPtr.Zero,out size,out data,IntPtr.Zero)!=0 || data==IntPtr.Zero) return null;
        try {
            var bytes=new byte[Math.Min(size,(uint)ConnectionPrefix)];
            Marshal.Copy(data,bytes,0,bytes.Length); return bytes;
        } finally { WlanFreeMemory(data); }
    }
    public class Record {
        public string @interface, localIp, ssid64, bssid;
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
    public static Record[] Read() {
        var rows=new List<Record>(); IntPtr h; uint version;
        if(WlanOpenHandle(2,IntPtr.Zero,out version,out h)!=0) return rows.ToArray();
        try {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                Guid id;
                if(nic.NetworkInterfaceType!=NetworkInterfaceType.Wireless80211 || nic.OperationalStatus!=OperationalStatus.Up || !Guid.TryParse(nic.Id,out id)) continue;
                var record=Decode(Current(h,id));
                if(record==null) continue;
                foreach (var ip in nic.GetIPProperties().UnicastAddresses) {
                    if(ip.Address.AddressFamily!=AddressFamily.InterNetwork || ip.DuplicateAddressDetectionState!=DuplicateAddressDetectionState.Preferred) continue;
                    rows.Add(new Record {@interface=nic.Name, localIp=ip.Address.ToString(),
                        ssid64=record.ssid64,bssid=record.bssid});
                }
            }
        } finally { WlanCloseHandle(h,IntPtr.Zero); }
        return rows.ToArray();
    }
}
