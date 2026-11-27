"""Copy a built RP2040 UF2 into the release folder under its ArcDeck identity.

    python scripts/release-firmware.py <built.uf2> <release/firmware> <curva|prime-keys>

The name and the .uf2.json register come from the 64-byte ArcDeckFwMeta block
embedded in the image (handoff section 4.5), never from the command line: an
image without a valid meta, or whose target_kind does not match the requested
variant, is refused. Output: <target_id>-<version>.uf2 (+ .json).
"""
import hashlib
import json
import shutil
import struct
import sys
import zlib
from pathlib import Path

MAGIC = b'ARCDECKFWv1\0'
FAMILY = 0xE48BFF56
KINDS = {'curva': 1, 'prime-keys': 2}


def payload_runs(data):
    if not data or len(data) % 512:
        raise SystemExit('UF2 length is invalid')
    blocks = []
    for i in range(0, len(data), 512):
        b = data[i:i + 512]
        m0, m1, flags, addr, size, _, _, family = struct.unpack_from('<8I', b)
        if (m0, m1, struct.unpack_from('<I', b, 508)[0]) != (0x0A324655, 0x9E5D5157, 0x0AB16F30):
            raise SystemExit('UF2 block magic is invalid')
        if flags != 0x2000 or family != FAMILY or size != 256:
            raise SystemExit('UF2 is not an RP2040 family image')
        if addr < 0x10000000 or addr + size > 0x101FE000:
            raise SystemExit('UF2 writes outside application flash')
        blocks.append((addr, b[32:32 + size]))
    blocks.sort()
    runs, start, buf = [], None, b''
    for addr, chunk in blocks:
        if start is not None and start + len(buf) == addr:
            buf += chunk
        else:
            if start is not None:
                runs.append(buf)
            start, buf = addr, chunk
    runs.append(buf)
    return runs


def find_meta(data):
    found = []
    for run in payload_runs(data):
        at = run.find(MAGIC)
        while at >= 0:
            if at % 4 == 0 and len(run) - at >= 64:
                meta = run[at:at + 64]
                if struct.unpack_from('<H', meta, 12)[0] == 64:
                    found.append(meta)
            at = run.find(MAGIC, at + 1)
    if len(found) != 1:
        raise SystemExit('UF2 must contain exactly one ArcDeckFwMeta block')
    meta = found[0]
    if struct.unpack_from('<I', meta, 60)[0] != zlib.crc32(meta[:60]) & 0xFFFFFFFF:
        raise SystemExit('ArcDeckFwMeta CRC32 mismatch')
    kind, caps = struct.unpack_from('<HI', meta, 14)
    text = lambda b: b.split(b'\0', 1)[0].decode('ascii')
    return kind, caps, text(meta[20:44]), text(meta[44:60])


def main():
    source, target, variant = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    if variant not in KINDS:
        raise SystemExit('variant must be curva or prime-keys')
    data = source.read_bytes()
    kind, caps, target_id, version = find_meta(data)
    if kind != KINDS[variant]:
        raise SystemExit(f'{source.name}: target_kind {kind} is not {variant}')
    target.mkdir(parents=True, exist_ok=True)
    file = target / f'{target_id}-{version}.uf2'
    shutil.copyfile(source, file)
    manifest = dict(target=target_id, target_kind=kind, cap_flags=caps,
                    family='0xe48bff56', flashSize=2097152, schema=1,
                    version=version, sha256=hashlib.sha256(data).hexdigest())
    Path(str(file) + '.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(file)


if __name__ == '__main__':
    main()
