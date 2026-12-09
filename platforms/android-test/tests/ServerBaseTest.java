package local.lumatess.preview;
public final class ServerBaseTest {
 public static void main(String[] ignored)throws Exception {
  check(ServerBase.parse("https://studio.example/studio").equals("https://studio.example/studio/"));
  check(ServerBase.parse("http://10.0.0.9:5177/").equals("http://10.0.0.9:5177/"));
  check(ServerBase.parse("http://lights.home.arpa/lumatess/").equals("http://lights.home.arpa/lumatess/"));
  String lan=ServerBase.parse("http://Lights.Home.Arpa:80/lumatess/");check(lan.equals("http://lights.home.arpa/lumatess/"));String shell=ServerBase.shell(lan);check(shell.matches("https://lan-[a-f0-9]{40}\\.lumatess\\.invalid/"));check(!shell.equals(ServerBase.shell(lan+"other/")));try{ServerBase.parse(shell);throw new AssertionError();}catch(IllegalArgumentException expected){}
  for(String host:new String[]{"home.arpa","x.home.arpa.example","user@x.home.arpa","x.home.arpa.","x_home.home.arpa"}){try{ServerBase.parse("http://"+host+"/");throw new AssertionError(host);}catch(IllegalArgumentException expected){}}
  for(String bad:new String[]{"http://studio.example/","http://127.0.0.1/","https://offline.lumatess.invalid/","file:///etc/","https://user@studio.example/","https://studio.example/?secret=x","https://studio.example/%2f","https://studio.example/../x","https://studio.example/#control","https://studio.example:99999/"}){try{ServerBase.parse(bad);throw new AssertionError(bad);}catch(IllegalArgumentException expected){}}
  System.out.println("PASS: explicit server bases; no credentials, traversal, local shell or public cleartext.");
 }
 static void check(boolean b){if(!b)throw new AssertionError();}
}