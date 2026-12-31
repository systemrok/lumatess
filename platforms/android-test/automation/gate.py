"""Common host safety primitives. No ADB, app commands or network."""
import contextlib,os
from pathlib import Path

STOPS=('STOP','STOP.txt','STOP-ANDROID','STOP-97','STOP_TITTLE','STOP-TITTLE','TITTLE-STOP','STOP-MUSIC','STOP-97.txt')

def stopped(root):
    return any((p/name).exists() for p in (root,root.parent,Path.home(),Path(__file__).resolve().parent) for name in STOPS)

class Blocked(RuntimeError): pass

def need(condition,reason):
    if not condition:raise Blocked(reason)

@contextlib.contextmanager
def exclusive(home=None):
    with ((home or Path.home())/'.lumatess-offline-controller.lock').open('a+b',buffering=0) as f:
        f.seek(0)
        try:
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError as ex:raise Blocked('another controller owns the session') from ex
        yield  # process/descriptor close releases ownership, never reclaim by pathname
