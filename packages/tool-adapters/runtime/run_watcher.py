"""Aïdi run watcher: stops every process that a sandboxed command leaves behind.

It runs outside the sandbox, one per run. A process can leave its process
group, its session, and its parent, but never its sandbox, and every run's
sandbox carries a tag of its own (rule S16 of the profile). So this asks macOS
which processes carry the tag, and kills them.

  argv[1]      -> the tag
  stdin line 1 -> {"pid": <the runner>}
  stdout       <- {"tracking": <bool>}, whether that process shows the tag
  stdin closes -> the run is over, or the harness is gone
  stdout       <- {"stopped": <int>, "left": <int>}

`sandbox_check` is not a documented macOS function. If it is missing or answers
differently, `tracking` is false and the caller must not run the command.
"""

import ctypes
import json
import os
import signal
import sys
import time
import uuid

UID_ONLY = 4  # PROC_UID_ONLY in <sys/proc_info.h>
GLOBAL_NAME = 2 | 0x40000000  # SANDBOX_FILTER_GLOBAL_NAME, without a system log entry
GIVE_UP_AFTER_S = 5.0
RECHECK_S = 0.1
UID = os.getuid()

libc = ctypes.CDLL(None)
sandbox_check = ctypes.CDLL("/usr/lib/libsandbox.dylib").sandbox_check
# Only the fixed arguments: the rest are variadic, which Apple Silicon passes differently.
sandbox_check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
sandbox_check.restype = ctypes.c_int
pids = (ctypes.c_int * 16384)()  # More than the most processes that macOS allows a user.
path = ctypes.create_string_buffer(4096)


def may_look_up(pid, name):
    """Whether the sandbox of `pid` allows the name. Also False for a process that is gone."""
    return sandbox_check(pid, b"mach-lookup", GLOBAL_NAME, ctypes.c_char_p(name.encode())) == 0


def carries(pid, tag):
    """Whether the process belongs to the run, or None if it was gone before the answer."""
    # Programs without a sandbox, and some of Apple's with one, allow every name.
    # Without the second question they would count as part of the run and be killed.
    if may_look_up(pid, tag) and not may_look_up(pid, f"dev.aidi.none.{uuid.uuid4()}"):
        return True
    # The answer for a process that is gone looks like "no", so ask if it is still there.
    return False if libc.proc_pidpath(pid, path, ctypes.sizeof(path)) > 0 else None


def running():
    """One snapshot of the numbers of all processes of this user, except this one."""
    size = libc.proc_listpids(UID_ONLY, UID, pids, ctypes.sizeof(pids))
    return set(pids[: max(size, 0) // 4]) - {0, 1, os.getpid()}


def stop_all(tag):
    """
    Kills until one snapshot shows that nothing carries the tag.

    A process can keep replacing itself with a copy, and each copy lives about a
    millisecond. So a round looks only at numbers it has not seen, which is fast
    enough to catch one. Numbers are reused, so what was seen is forgotten after
    RECHECK_S. A process that was gone before it was looked at may have left a
    copy, so a round with one of those proves nothing, and another follows.
    """
    killed, others = set(), set()
    now = time.monotonic()
    give_up, recheck = now + GIVE_UP_AFTER_S, now + RECHECK_S
    while now < give_up:
        done = True
        for pid in running() - others:
            belongs = carries(pid, tag)
            if not belongs:
                others.add(pid)
            if belongs is not False:
                done = False
            if belongs:
                try:
                    os.kill(pid, signal.SIGKILL)
                    killed.add(pid)
                except ProcessLookupError:
                    pass
        if done:
            return {"stopped": len(killed), "left": 0}
        now = time.monotonic()
        if now >= recheck:
            others.clear()
            recheck = now + RECHECK_S
    return {"stopped": len(killed), "left": max(1, sum(carries(pid, tag) is True for pid in running()))}


def main():
    tag = sys.argv[1]
    line = sys.stdin.readline()
    if line:
        print(json.dumps({"tracking": carries(int(json.loads(line)["pid"]), tag) is True}), flush=True)
        sys.stdin.read()
    result = stop_all(tag)
    try:
        print(json.dumps(result), flush=True)
    except BrokenPipeError:
        pass  # The harness is gone; the work is done.


if __name__ == "__main__":
    main()
