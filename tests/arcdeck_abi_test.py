import argparse
import ctypes
import os
from pathlib import Path
import struct
import tempfile
import threading
import time

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description='Check the ArcDeck Windows x64 IO ABI.')
parser.add_argument('dll', nargs='?', type=Path, default=root / 'io' / 'out' / 'arcdeck_io.dll')
dll_path = parser.parse_args().dll.resolve()
if not dll_path.is_file():
    parser.error(f'DLL not found: {dll_path}. Build it with io/build.ps1 first.')
image = dll_path.read_bytes()
pe = struct.unpack_from('<I', image, 0x3c)[0]
assert struct.unpack_from('<H', image, pe + 4)[0] == 0x8664
sections, optional_size = struct.unpack_from('<H12xH', image, pe + 6)
optional = pe + 24
assert struct.unpack_from('<H', image, optional)[0] == 0x20b
export_rva = struct.unpack_from('<I', image, optional + 112)[0]
assert export_rva
for section in range(sections):
    entry = optional + optional_size + section * 40
    rva, raw_size, raw_offset = struct.unpack_from('<III', image, entry + 12)
    if rva <= export_rva < rva + raw_size:
        export_offset = raw_offset + export_rva - rva
        break
else:
    raise AssertionError('Export directory is not backed by a section')
assert struct.unpack_from('<II', image, export_offset + 20) == (14, 14)

with tempfile.TemporaryDirectory(prefix='arcdeck-abi-') as directory:
    os.environ['LOCALAPPDATA'] = directory
    config = Path(directory, 'ArcDeck')
    config.mkdir()
    for role in (1, 2):
        (config / f'p{role}.ini').write_bytes(b'serial=0000000000000000\nprime=\n')
    dll = ctypes.WinDLL(str(dll_path))
    exports = root / 'io' / 'arcdeck_io.def'
    for line in exports.read_text().splitlines():
        if line.startswith('  '):
            assert getattr(dll, line.strip())
    assert not hasattr(dll, 'aime_io_init')
    dll.mai2_io_get_api_version.restype = ctypes.c_uint16
    assert dll.mai2_io_get_api_version() == 0x0102
    assert dll.mai2_io_init() == 0
    assert dll.mai2_io_led_init() == 0
    assert dll.mai2_io_poll() == 0

    words = (ctypes.c_uint16 * 4)(0xabcd, 0xffff, 0xffff, 0xef01)
    dll.mai2_io_get_gamebtns(ctypes.byref(words, 2), ctypes.byref(words, 4))
    assert list(words) == [0xabcd, 0, 0, 0xef01]
    op = (ctypes.c_uint8 * 3)(0x12, 0xff, 0x34)
    dll.mai2_io_get_opbtns(ctypes.byref(op, 1))
    assert op[0] == 0x12 and op[2] == 0x34 and op[1] < 8
    dll.mai2_io_get_gamebtns(None, None)
    dll.mai2_io_get_opbtns(None)

    seen = [threading.Event(), threading.Event()]
    callbacks = []
    signature = ctypes.CFUNCTYPE(None, ctypes.c_uint8, ctypes.POINTER(ctypes.c_uint8))

    @signature
    def callback(player, sample):
        callbacks.append((player, bytes(sample[:7])))
        if player in (0, 1):
            seen[player].set()

    dll.mai2_io_touch_init.argtypes = [signature]
    dll.mai2_io_touch_update.argtypes = [ctypes.c_uint8, ctypes.c_uint8]
    assert dll.mai2_io_touch_init(callback) == 0
    dll.mai2_io_touch_update(1, 0)
    assert seen[0].wait(1)
    assert not seen[1].is_set()
    dll.mai2_io_touch_update(0, 1)
    assert seen[1].wait(1)
    dll.mai2_io_touch_update(0, 0)
    time.sleep(0.1)
    assert all(player in (0, 1) and not any(sample) for player, sample in callbacks)
    assert dll.mai2_io_touch_init(signature()) == 0
    dll.mai2_io_led_gs_update(0, (ctypes.c_uint8 * 32)(1, 2, 3, 4))
    dll.mai2_io_led_set_fet_output.restype = ctypes.c_long
    assert dll.mai2_io_led_set_fet_output(1, (ctypes.c_uint8 * 3)(1, 2, 3)) == 0
    assert dll.mai2_io_led_set_fet_output(255, None) == 0
    dll.mai2_io_led_billboard_set(0, (ctypes.c_uint8 * 3)(1, 2, 3))
    dll.mai2_io_led_gs_update(2, None)

print('PASS: x64 DLL loading, 14 mai2 exports, 0x0102, guarded output widths, both callback enables, no Studio')
