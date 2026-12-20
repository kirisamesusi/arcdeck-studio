"""Replay frozen G431 v1.6.1 captures against the current C port."""
import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

TEST_DIR = Path(__file__).resolve().parent


def host_compiler():
    if compiler := os.environ.get('CC'):
        return [compiler, 'cc'] if Path(compiler).stem.lower() == 'zig' else [compiler]
    if compiler := shutil.which('cc') or shutil.which('clang') or shutil.which('gcc'):
        return [compiler]
    if zig := shutil.which('zig'):
        return [zig, 'cc']
    if os.name == 'nt':
        zig = (Path.home() / 'Documents/Codex/2026-10-26/new-chat/work'
               / 'zig/zig-x86_64-windows-0.15.2/zig.exe')
        if zig.is_file():
            return [str(zig), 'cc']
    raise SystemExit('No host C compiler found. Set CC or pass a built touch_replay executable.')


def replay(executable):
    fixtures = json.loads((TEST_DIR / 'fixtures/touch-v1.6.1.json').read_text(encoding='utf-8'))
    total = 0
    for case in fixtures['cases']:
        wire = bytearray(case['map'])
        wire += struct.pack('<34H', *case['threshold'])
        wire += struct.pack('<34H', *case['initial'])
        for frame in case['frames']:
            wire += struct.pack('<34H', *frame)
        result = subprocess.run([str(executable)], input=wire, capture_output=True, check=True)
        if len(result.stdout) != len(case['frames']) * 330:
            raise SystemExit(f'{case["name"]}: incorrect output size')
        if hashlib.sha256(result.stdout).hexdigest() != case['state_sha256']:
            raise SystemExit(f'{case["name"]}: reference mismatch')
        total += len(case['frames'])
    print(f'TOUCH REFERENCE PASS: {len(fixtures["cases"])} captures, {total} frames, 0 differences')


def weak_replay(executable):
    # Synthetic Curva Zero CH9 traces. Keep the frozen Classic hashes intact.
    mapping = list(range(34))
    mapping[9], mapping[32] = 32, 9
    threshold = [1163] * 34
    threshold[32] = 312
    idle = [46640] * 34
    header = bytes(mapping) + struct.pack('<68H', *threshold, *idle)
    cases = []
    # Each tuple is (E7 delta, other-channel delta, expected E7 state).
    for hit in (313, 350, 450, 550):
        cases.append([(hit, 0, 1), (187, 0, 1), (188, 0, 1),
                      (187, 0, 1), (187, 0, 0)])
    cases.append([(249, 0, 0), (250, 0, 0), (249, 0, 0), (312, 0, 0),
                  (250, 0, 1), (200, 0, 1), (0, 0, 1), (0, 0, 0)])
    # 3 seconds just outside the tracking window, then a full hit.
    cases.append([(79, 0, 0)] * 300 + [(313, 0, 1)])
    train = [(v, v, 0) for v in (-48, 48) * 5]
    cases.extend([train + [(270, 120, 0)] * 2,
                  train + [(282, 120, 0), (282, 120, 1)],
                  train + [(270, 2200, 0), (270, 2200, 1)],
                  [(270, 120, 0), (270, 120, 1)]])
    frames = 0
    for mode, option in enumerate(('--enhanced', '--ito'), 1):
        for index, case in enumerate(cases):
            wire = bytearray(header)
            for delta, other, _ in case:
                raw = [v + other for v in idle]
                raw[9] = idle[9] + delta
                wire += struct.pack('<34H', *raw)
            result = subprocess.run([str(executable), option], input=wire,
                                    capture_output=True, check=True)
            status, data = result.stdout[:503], result.stdout[503:]
            assert len(data) == len(case) * 330
            assert status[:3] == bytes([mode, 1, 0]) and status[3] & 8
            assert status[4:12] == bytes(8) and status[470:487] == bytes(17)
            assert status[487:493] == bytes([4, 0, 0, 0, 0, 0])
            assert status[493:] == (1 << 32).to_bytes(5, 'little') * 2
            for frame, (_, other, active) in enumerate(case):
                offset = frame * 330
                base, = struct.unpack_from('<H', data, offset + 2 * 9)
                assert abs(base - idle[9]) <= 1, (mode, index, frame, base)
                state = data[offset + 136:offset + 170]
                assert state[32] == active, (mode, index, frame, state[32], active)
                if other == 2200:
                    assert sum(state) == 33 + active
                frames += 1
    print(f'WEAK REFERENCE PASS: {len(cases) * 2} synthetic traces, {frames} frames')


def run_all(executable):
    replay(executable)
    weak_replay(executable)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executable', nargs='?', type=Path,
                        help='use an existing touch_replay executable instead of building it')
    args = parser.parse_args()
    if args.executable is not None:
        run_all(args.executable.resolve())
        return

    sources = TEST_DIR.parent / 'firmware/src'
    with TemporaryDirectory(prefix='arcdeck-touch-') as build:
        executable = Path(build) / ('touch_replay.exe' if os.name == 'nt' else 'touch_replay')
        command = [*host_compiler(), '-std=c11', '-Wall', '-Wextra', '-Werror',
                   '-I', str(sources), str(TEST_DIR / 'touch_replay.c'),
                   str(sources / 'core.c'), '-o', str(executable)]
        if os.name != 'nt':
            command.append('-lm')
        subprocess.run(command, check=True)
        run_all(executable)


if __name__ == '__main__':
    main()
