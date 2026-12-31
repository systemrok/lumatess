"""Optional trusted host extension, never Android device I/O. No grant or transport by default.
An operator must supply an already-enrolled owner bound to one reservation, controller,
route, observed identity, STOP state, camera and independent readback. A page, IP, test
result or successful install cannot arm this. Only the read-only status frame is allowed.
"""
import ipaddress,os,re,threading
from .gate import Blocked,need,exclusive,stopped

class Probe:
    __slots__=('_peer','_mac','_end','_now','_authorize','_path','_used','_last','_mutex')
    def __init__(self,peer,mac,end_ns,clock_ns,authorize,reservation):
        try:ip=ipaddress.IPv4Address(peer)
        except ValueError:raise Blocked('invalid target') from None
        need(str(ip)==peer and any(ip in ipaddress.ip_network(n) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')) and ip.packed[-1] not in (0,255),'not a permitted unicast address')
        need(type(mac) is str and re.fullmatch(r'(?:[0-9a-f]{2}:){5}[0-9a-f]{2}',mac) and not int(mac[:2],16)&1 and mac!='00:00:00:00:00:00','missing peer identity')
        need(type(end_ns) is int and end_ns>0 and callable(clock_ns) and callable(authorize),'incomplete lease')
        need(reservation.is_absolute() and reservation.is_dir() and not reservation.is_symlink(),'reservation required')
        self._peer,self._mac,self._end=peer,mac,end_ns
        self._now,self._authorize,self._path=clock_ns,authorize,reservation
        self._used=False;self._last=0;self._mutex=threading.Lock()

    def _remaining(self):
        now=self._now()
        need(type(now) is int and self._last<=now<self._end,'clock rollback or cutoff')
        self._last=now
        return self._end-now

    def _gate(self,stage):
        self._remaining()
        need(self._authorize(self._peer,self._mac,stage) is True,'missing owner, route or observation')
        need(not stopped(self._path),'STOP')
        return self._remaining()

    def once(self,requested,wire):
        # No deferred queue, replacement, fallback, second host, or retry. A trusted
        # unbuffered transport must enforce the supplied remaining budgets itself.
        with self._mutex:
            need(not self._used,'spent');self._used=True
        need(type(requested) is str and requested==self._peer,'wrong destination')
        with exclusive():
            try:
                self._gate('entry')
                try:
                    with (self._path/'probe.attempt').open('xb') as f:
                        f.write(b'status-only\n');f.flush();os.fsync(f.fileno())
                except OSError:raise Blocked('missing or spent reservation') from None
                frame=bytes.fromhex('6001000d0a')
                wire.connect(self._peer,9999,self._gate('connect'))
                need(wire.address==(self._peer,9999),'destination drift')
                self._gate('write')
                need(wire.write(frame)==len(frame),'partial write')
                self._gate('flush');wire.flush()
                raw=wire.receive(self._gate('read'))
                self._gate('result')
                return raw  # unverified bytes, NOT an ACK or physical verdict
            finally:wire.close()
