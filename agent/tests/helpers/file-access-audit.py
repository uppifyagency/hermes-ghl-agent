import ctypes
import json
import os
from pathlib import Path
import struct
import subprocess
import sys

config = json.load(sys.stdin)
libc = ctypes.CDLL(None, use_errno=True)
libc.inotify_init1.argtypes = [ctypes.c_int]
libc.inotify_add_watch.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
if fd < 0:
    raise OSError(ctypes.get_errno(), 'inotify_init1 failed')
OPEN, ACCESS = 0x20, 0x01
try:
    if libc.inotify_add_watch(fd, os.fsencode(config['canary']), OPEN | ACCESS) < 0:
        raise OSError(ctypes.get_errno(), 'inotify_add_watch failed')

    def drain():
        counts = {'opens': 0, 'accesses': 0}
        while True:
            try:
                data = os.read(fd, 65536)
            except BlockingIOError:
                break
            offset = 0
            while offset < len(data):
                _, mask, _, length = struct.unpack_from('iIII', data, offset)
                counts['opens'] += bool(mask & OPEN)
                counts['accesses'] += bool(mask & ACCESS)
                offset += 16 + length
        return counts

    with open(config['canary'], 'rb') as control:
        control.read()
    positive = drain()
    if not positive['opens'] or not positive['accesses']:
        raise AssertionError('inotify positive control did not observe file reading')
    cases = []
    for source in config['sources']:
        destination = source + '.audit.md'
        result = subprocess.run([config['node'], config['cli'], source, destination], cwd=config['root'],
                                capture_output=True, text=True, timeout=65)
        if result.returncode:
            raise AssertionError(result.stderr + result.stdout)
        if 'Documento operativo' not in Path(destination).read_text():
            raise AssertionError('conversion did not extract expected positive content')
        cases.append({'source': Path(source).name, **drain()})
    print(json.dumps({'positive': positive, 'cases': cases}))
finally:
    os.close(fd)
