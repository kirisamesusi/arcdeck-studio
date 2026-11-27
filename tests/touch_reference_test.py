"""Replay frozen reference captures; no original firmware or emulator required.

Build touch_replay.c with core.c, then pass the resulting executable here.
Captures record the output of the pinned G431 v1.6.1 binary, not this C port.
"""
import hashlib
import json
import struct
import subprocess
import sys
from pathlib import Path

fixtures = json.loads((Path(__file__).parent / 'fixtures/touch-v1.6.1.json').read_text(encoding='utf-8'))
total = 0
for case in fixtures['cases']:
    wire = bytearray(case['map'])
    wire += struct.pack('<34H', *case['threshold'])
    wire += struct.pack('<34H', *case['initial'])
    for frame in case['frames']:
        wire += struct.pack('<34H', *frame)
    result = subprocess.run([str(Path(sys.argv[1]).resolve())], input=wire, capture_output=True, check=True)
    assert len(result.stdout) == len(case['frames']) * 330, case['name'] + ': output size'
    assert hashlib.sha256(result.stdout).hexdigest() == case['state_sha256'], case['name'] + ': reference mismatch'
    total += len(case['frames'])
print(f'TOUCH REFERENCE PASS: {len(fixtures["cases"])} captures, {total} frames, complete state trace')
