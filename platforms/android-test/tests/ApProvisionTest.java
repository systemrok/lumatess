package local.lumatess.preview;
import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;

/** The connector here, never the APK, maps the fixed AP endpoint to ephemeral loopback. */
public class ApProvisionTest {
 static final byte[] ACK={0,0,13,10}, FIN={112,9,13,10};
 static final InetAddress LOOP;
 static {try { LOOP=InetAddress.getByAddress(new byte[]{127,0,0,1}); }catch(Exception e){throw new AssertionError(e);}}
 static class Link implements ApProvision.Link, AutoCloseable {
  ServerSocket peer=new ServerSocket(0,4,LOOP), callback; int checks,failAt,connects; boolean failFinish;
  Link() throws IOException {peer.setSoTimeout(1500);}
  public byte[] source(){return new byte[]{(byte)192,(byte)168,1,77};}
  public void verify() throws IOException {if(++checks==failAt||failFinish)throw new IOException();}
  public Socket connect() throws IOException {connects++;return new Socket(LOOP,peer.getLocalPort());}
  public ApProvision.Reports listen() throws IOException {callback=new ServerSocket(0,4,LOOP);return new ApProvision.Reports(){
   public ApProvision.Reader next(int timeout)throws IOException {callback.setSoTimeout(timeout);Socket s=callback.accept();return new ApProvision.Reader(){public int read(byte[] b,int n,int ms)throws IOException{s.setSoTimeout(ms);return s.getInputStream().read(b,n,b.length-n);}public void close()throws IOException{s.close();}};}
   public void close()throws IOException {callback.close();}
  };}
  public boolean fromAP(Socket s){return s.getInetAddress().equals(LOOP);}
  public void close() throws IOException {peer.close();if(callback!=null)callback.close();}
 }
 static byte[] read(Socket s,int n)throws IOException {byte[] b=new byte[n];s.setSoTimeout(1200);new DataInputStream(s.getInputStream()).readFully(b);return b;}
 static void eq(Object a,Object b){if(!Objects.equals(a,b))throw new AssertionError(a+" != "+b);}
 static void run(String variant)throws Exception {
  try(Link l=new Link()){
   ApProvision job=new ApProvision(l,100,600,500);if(variant.equals("switched"))l.failAt=2;
   String ssid="Lab",pass="fixture8";
   byte[] expect={112,7,76,97,98,0,102,105,120,116,117,114,101,56,0,(byte)192,(byte)168,1,77,13,10};
   FutureTask<String> task=new FutureTask<>(()->job.send(ssid,pass,()->{}));new Thread(task).start();
   try(Socket s=l.peer.accept()){
    if(variant.equals("switched")){eq(s.getInputStream().read(),-1);eq(task.get(),"not-sent");return;}
    eq(Arrays.equals(read(s,expect.length),expect),true);if(variant.equals("negative"))s.getOutputStream().write(new byte[]{0,1,13,10});else if(!variant.equals("credential-ack-lost"))s.getOutputStream().write(ACK);
   }
   if(variant.equals("negative")){String outcome=task.get(2,TimeUnit.SECONDS);eq(outcome,"credentials-unconfirmed");eq(l.connects,1);eq(job.mayHandoff(outcome),false);eq(job.receipt(outcome).contains("Unexpected credential reply"),true);return;}
   if(variant.equals("credential-ack-lost")){String outcome=task.get();eq(outcome,"credentials-unconfirmed");checkReceipt(job,outcome,false,false,false);eq(l.connects,1);return;}
   if(variant.equals("malformed")){
    try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){cb.getOutputStream().write(new byte[]{112,4,76,0,2,17,34,51,68,85,10,0,1,2,13,10});}
    String outcome=task.get(2,TimeUnit.SECONDS);eq(job.mayHandoff(outcome),false);
    eq(job.receipt(outcome).contains("AP finish was not sent."),true);eq(l.connects,1);return;
   }
   if(variant.equals("report"))try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){
    cb.getOutputStream().write(new byte[]{112,8,76,0,2,17,34,51,68,85,10,0,1,2,13,10});}
   else {long until=System.nanoTime()+1_500_000_000L;while(!job.awaitingPurple() && System.nanoTime()<until)Thread.sleep(5);eq(job.awaitingPurple(),true);
    if(variant.equals("cancel")){job.cancel();String outcome=task.get();eq(outcome,"finish-not-sent");eq(job.receipt(outcome).contains("Wait cancelled"),true);return;}
    if(variant.equals("no")){String outcome=task.get();eq(outcome,"finish-not-sent");checkReceipt(job,outcome,true,false,false);eq(l.connects,1);return;}
    if(variant.equals("route"))l.failFinish=true;
    if(variant.equals("finish-switched"))l.failAt=l.checks+2;
    job.purple();job.purple();
   }
   if(variant.equals("route")){eq(task.get(),"finish-not-sent");return;}
   try(Socket s=l.peer.accept()){if(variant.equals("finish-switched")){eq(s.getInputStream().read(),-1);eq(task.get(),"finish-not-sent");return;}eq(Arrays.equals(read(s,4),FIN),true);
    // Make the race deterministic: first callback arrives after FIN but before ACK.
    if(variant.equals("late-race"))try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){cb.getOutputStream().write(REPORT);}
    if(!variant.equals("lost")){s.getOutputStream().write(0);s.getOutputStream().flush();Thread.sleep(5);s.getOutputStream().write(new byte[]{0,13,10});}}
   String outcome=task.get();eq(outcome,variant.equals("lost")?"finish-unconfirmed":"finish-acknowledged");
   if(variant.equals("late-race"))eq(job.mayHandoff(outcome),false);
   if(variant.equals("report")||variant.equals("lost"))checkReceipt(job,outcome,true,variant.equals("report"),!variant.equals("lost"));
   eq(job.send(ssid,pass,()->{}),"not-sent");eq(l.connects,2);
  }
 }
 static void checkReceipt(ApProvision job,String outcome,boolean ack,boolean report,boolean home){
  String text=job.receipt(outcome);
  eq(text.contains(ack?"Wi-Fi details acknowledged.":"No matching credential reply."),true);
  eq(text.contains(report?"Device reported a home Wi-Fi address.":"No valid home Wi-Fi report received."),true);
  eq(job.mayHandoff(outcome),home);eq(text.contains("Lab")||text.contains("fixture8"),false);
  if(!report&&outcome.equals("finish-not-sent")){eq(text.contains("blue waterfall animation"),true);eq(text.contains("2.4 GHz"),true);}
 }
 static final byte[] REPORT={112,8,76,0,2,17,34,51,68,85,10,0,1,2,13,10};
 // Peer accepts the FIN connection only after the credential connection is released.
 // A complete report can precede even the first byte of the credential ACK.
 static void reportWithoutFirstAck()throws Exception {
  try(Link l=new Link()){
   ApProvision job=new ApProvision(l,150,900,2000);
   FutureTask<String> send=new FutureTask<>(()->job.send("Lab","fixture8",()->{}));new Thread(send).start();
   try(Socket s=l.peer.accept()){
    read(s,21);
    try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){
     cb.getOutputStream().write(REPORT);cb.setSoTimeout(900);
     eq(cb.getInputStream().read(),-1); // callback is receive-only
    }
    s.setSoTimeout(900);eq(s.getInputStream().read(),-1);
   }
   try(Socket fin=l.peer.accept()){eq(Arrays.equals(read(fin,4),FIN),true);fin.getOutputStream().write(ACK);}
   eq(send.get(2,TimeUnit.SECONDS),"finish-acknowledged");eq(l.connects,2);
  }
 }
 // A fragmented report that starts before the prompt must not be discarded at the UI boundary.
 static void slowReport()throws Exception {
  try(Link l=new Link()){
   CountDownLatch prompted=new CountDownLatch(1);ApProvision job=new ApProvision(l,200,1900,1000);
   FutureTask<String> send=new FutureTask<>(()->job.send("Lab","fixture8",prompted::countDown));new Thread(send).start();
   try(Socket s=l.peer.accept()){read(s,21);s.getOutputStream().write(ACK);}
   try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){
    cb.getOutputStream().write(REPORT,0,5);
    eq(prompted.await(1,TimeUnit.SECONDS),true);Thread.sleep(450);
    cb.getOutputStream().write(REPORT,5,REPORT.length-5);
   }
   try(Socket fin=l.peer.accept()){eq(Arrays.equals(read(fin,4),FIN),true);fin.getOutputStream().write(ACK);}
   eq(send.get(2,TimeUnit.SECONDS),"finish-acknowledged");eq(l.connects,2);
  }
 }
 static void productionDelay()throws Exception {
  try(Link l=new Link()){
   ApProvision job=new ApProvision(l);CountDownLatch prompt=new CountDownLatch(1);
   FutureTask<String> send=new FutureTask<>(()->job.send("Café","  xxxß ",prompt::countDown));new Thread(send).start();
   try(Socket s=l.peer.accept()){
    // Delimiters, UTF-8 byte lengths, significant spaces, network-order IP, no extra NUL before CRLF.
    byte[] wire={112,7,67,97,102,-61,-87,0,32,32,120,120,120,-61,-97,32,0,-64,-88,1,77,13,10};
    eq(Arrays.equals(read(s,wire.length),wire),true);
    Thread.sleep(4200);s.getOutputStream().write(ACK);s.setSoTimeout(1500);eq(s.getInputStream().read(),-1);
   }
   eq(prompt.await(47,TimeUnit.SECONDS),true);Thread.sleep(20500);
   try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){cb.getOutputStream().write(REPORT);}
   try(Socket s=l.peer.accept()){eq(Arrays.equals(read(s,4),FIN),true);s.getOutputStream().write(ACK);}
   String outcome=send.get(2,TimeUnit.SECONDS);eq(outcome,"finish-acknowledged");checkReceipt(job,outcome,true,true,true);eq(l.connects,2);
  }
 }
 // A report queued during a slow route check predates this submission and is not join evidence.
 static void staleReportBeforeWrite()throws Exception {
  CountDownLatch gate=new CountDownLatch(1),release=new CountDownLatch(1);
  try(Link l=new Link(){@Override public void verify()throws IOException {super.verify();if(checks==2){gate.countDown();try{if(!release.await(2,TimeUnit.SECONDS))throw new IOException();}catch(InterruptedException e){throw new IOException();}}}}){
   ApProvision job=new ApProvision(l,100,300,200);
   FutureTask<String> send=new FutureTask<>(()->job.send("Lab","fixture8",()->{}));new Thread(send).start();
   try(Socket s=l.peer.accept()){
    eq(gate.await(1,TimeUnit.SECONDS),true);
    try(Socket cb=new Socket(LOOP,l.callback.getLocalPort())){cb.getOutputStream().write(REPORT);release.countDown();
     s.setSoTimeout(1200);eq(s.getInputStream().read()==-1,true);}
   }finally{release.countDown();}
   eq(send.get(2,TimeUnit.SECONDS),"not-sent");eq(l.connects,1);
  }
 }
 static void cancelDuringVerify()throws Exception {
  CountDownLatch verifying=new CountDownLatch(1),release=new CountDownLatch(1);
  try(Link l=new Link(){@Override public void verify()throws IOException {super.verify();if(checks==2){verifying.countDown();try{release.await(2,TimeUnit.SECONDS);}catch(InterruptedException e){throw new IOException();}}}}){
   ApProvision job=new ApProvision(l,100,200,200);
   FutureTask<String> send=new FutureTask<>(()->job.send("Lab","fixture8",()->{}));new Thread(send).start();
   try(Socket s=l.peer.accept()){
    eq(verifying.await(1,TimeUnit.SECONDS),true);FutureTask<Boolean> cancel=new FutureTask<>(()->{job.cancel();return true;});new Thread(cancel).start();
    try{eq(cancel.get(300,TimeUnit.MILLISECONDS),true);}finally{release.countDown();}
    eq(send.get(2,TimeUnit.SECONDS),"not-sent");eq(s.getInputStream().read(),-1);
   }
  }
 }
 public static void main(String[] args)throws Exception {if(args.length==1&&args[0].equals("--slow")){productionDelay();System.out.println("PASS loopback: production bounds, delayed credential ACK, join report after 65 s, no replay");return;}staleReportBeforeWrite();System.out.println("PASS loopback: pre-write callback rejected, zero credential bytes");slowReport();System.out.println("PASS loopback: fragmented report across prompt");reportWithoutFirstAck();System.out.println("PASS loopback: report before first ACK; fresh FIN, no replay");cancelDuringVerify();System.out.println("PASS loopback: cancel during final link verification, zero bytes");for(String v:Arrays.asList("switched","report","purple","no","cancel","route","lost","malformed","late-race","finish-switched","negative","credential-ack-lost")){run(v);System.out.println("PASS loopback: "+v);}}
}
