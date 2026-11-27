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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executable', nargs='?', type=Path,
                        help='use an existing touch_replay executable instead of building it')
    args = parser.parse_args()
    if args.executable is not None:
        replay(args.executable.resolve())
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
        replay(executable)


if __name__ == '__main__':
    main()
