package local.lumatess.preview;
import java.net.*;
/** Substituted OS observations, not Android runtime observations. */
public class ApLinkProofTest {
 static final String B="02:11:22:33:44:55";
 static void check(boolean ok){if(!ok)throw new AssertionError();}
 public static void main(String[] args)throws Exception {
  check(ApLinkProof.radio("\"Tittle-AP\"","Tittle-AP",B));
  for(String ssid:new String[]{null,"<unknown ssid>","\"Home\"","\"Tittle-ap\""})check(!ApLinkProof.radio(ssid,"Tittle-AP",B));
  for(String bad:new String[]{null,"02:00:00:00:00:00","00:00:00:00:00:00","ff:ff:ff:ff:ff:ff","invalid"})check(!ApLinkProof.radio("\"Tittle-AP\"","Tittle-AP",bad));
  byte[] ip={(byte)192,(byte)168,1,77};int reported=0x4d01a8c0;
  check(ApLinkProof.subnet(ip,24));check(ApLinkProof.matchesIp(ip,reported));check(!ApLinkProof.matchesIp(ip,0x0100007f));
  for(int prefix:new int[]{-1,8,15,31,32})check(!ApLinkProof.subnet(ip,prefix));
  for(byte[] bad:new byte[][]{{(byte)192,(byte)168,1,0},{(byte)192,(byte)168,1,-1},{(byte)192,(byte)168,1,1},{10,1,2,3}})check(!ApLinkProof.subnet(bad,24));
  InetAddress gateway=InetAddress.getByAddress(new byte[]{(byte)192,(byte)168,1,1});
  ApLinkProof.Routes routes=new ApLinkProof.Routes("wlan",gateway);
  routes.add(0,true,true,"wlan",gateway);routes.add(24,true,true,"wlan",null);
  check(routes.problem()==null);
  routes.add(32,true,true,"other",null);check(routes.problem()==ApNetworkCheck.Reason.ROUTE);
  routes=new ApLinkProof.Routes("wlan",gateway);routes.add(24,true,true,"wlan",null);
  check(routes.problem()==ApNetworkCheck.Reason.GATEWAY); // a direct subnet is not gateway identity
  routes.add(0,true,true,"other",gateway);check(routes.problem()==ApNetworkCheck.Reason.GATEWAY);
  routes=new ApLinkProof.Routes("wlan",gateway);routes.add(0,true,true,"wlan",gateway);routes.add(0,true,true,"wlan",gateway);
  check(routes.problem()==ApNetworkCheck.Reason.GATEWAY);
  routes=new ApLinkProof.Routes("wlan",gateway);routes.add(0,true,true,"wlan",gateway);
  routes.add(24,true,true,"wlan",null);routes.add(24,true,false,"wlan",null);check(routes.problem()==ApNetworkCheck.Reason.ROUTE);
  routes=new ApLinkProof.Routes("wlan",gateway);routes.add(0,true,true,"wlan",InetAddress.getByAddress(ip));
  routes.add(24,true,true,"wlan",null);check(routes.problem()==ApNetworkCheck.Reason.GATEWAY);
  System.out.println("PASS: absent, duplicate, wrong and off-interface gateways; most-specific and conflicting equal routes");
  System.out.println("PASS: exact SSID, redaction, radio identity, legacy source, subnet and prefix.");
 }
}
