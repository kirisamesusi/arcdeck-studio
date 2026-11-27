"""Copy a built RP2040 UF2 into the release folder under its ArcDeck identity.

    python scripts/release-firmware.py <built.uf2> <release/firmware> <curva|prime-keys>

The name and the .uf2.json register come from the 64-byte ArcDeckFwMeta block
embedded in the image (handoff section 4.5), never from the command line: an
image without a valid meta, or whose target_kind does not match the requested
variant, is refused. Output: <target_id>-<version>.uf2 (+ .json).
"""
import hashlib
import json
import re
import struct
import sys
import zlib
from pathlib import Path

MAGIC = b'ARCDECKFWv1\0'
FAMILY = 0xE48BFF56
FLASH_BASE = 0x10000000
CONFIG_BASE = 0x101FE000
KINDS = {'curva': 1, 'prime-keys': 2}


def payload_runs(data):
    if not data or len(data) % 512 or len(data) > 4 * 1024 * 1024:
        raise SystemExit('UF2 length is invalid')
    count = len(data) // 512
    blocks = []
    addresses, indices = set(), set()
    for i in range(0, len(data), 512):
        b = data[i:i + 512]
        m0, m1, flags, addr, size, index, total, family = struct.unpack_from('<8I', b)
        if (m0, m1, struct.unpack_from('<I', b, 508)[0]) != (0x0A324655, 0x9E5D5157, 0x0AB16F30):
            raise SystemExit('UF2 block magic is invalid')
        if flags != 0x2000 or family != FAMILY or size != 256:
            raise SystemExit('UF2 is not an RP2040 family image')
        if addr < FLASH_BASE or addr + size > CONFIG_BASE or addr % 256:
            raise SystemExit('UF2 has an invalid application flash address')
        if addr in addresses or index in indices or index >= count or total != count:
            raise SystemExit('UF2 block addresses or indices are inconsistent')
        addresses.add(addr)
        indices.add(index)
        blocks.append((addr, b[32:32 + size]))
    if FLASH_BASE not in addresses:
        raise SystemExit('UF2 is missing the boot block')
    blocks.sort()
    end, buf = None, bytearray()
    for addr, chunk in blocks:
        if buf and addr != end:
            yield buf
            buf = bytearray()
        buf.extend(chunk)
        end = addr + len(chunk)
    yield buf


def find_meta(data):
    found = []
    for run in payload_runs(data):
        at = run.find(MAGIC)
        while at >= 0:
            if at % 4 == 0:
                found.append(run[at:at + 64])
            at = run.find(MAGIC, at + 1)
    if len(found) != 1:
        raise SystemExit('UF2 must contain exactly one ArcDeckFwMeta block')
    meta = found[0]
    if len(meta) != 64 or struct.unpack_from('<H', meta, 12)[0] != 64:
        raise SystemExit('ArcDeckFwMeta size is invalid')
    if struct.unpack_from('<I', meta, 60)[0] != zlib.crc32(meta[:60]) & 0xFFFFFFFF:
        raise SystemExit('ArcDeckFwMeta CRC32 mismatch')
    kind, caps = struct.unpack_from('<HI', meta, 14)
    target_id = meta[20:44].split(b'\0', 1)[0]
    version = meta[44:60].split(b'\0', 1)[0]
    if (not re.fullmatch(rb'arcdeck-[a-z0-9-]{1,15}', target_id)
            or not re.fullmatch(rb'[0-9A-Za-z.+-]{1,15}', version)):
        raise SystemExit('ArcDeckFwMeta target_id or version is invalid')
    return kind, caps, target_id.decode('ascii'), version.decode('ascii')


def main():
    source, target, variant = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    if variant not in KINDS:
        raise SystemExit('variant must be curva or prime-keys')
    data = source.read_bytes()
    kind, caps, target_id, version = find_meta(data)
    if kind != KINDS[variant]:
        raise SystemExit(f'{source.name}: target_kind {kind} is not {variant}')
    if not target_id.startswith(f'arcdeck-{variant}-') or bool(caps & 1) != (variant == 'curva'):
        raise SystemExit('ArcDeckFwMeta target_kind, target_id and capabilities disagree')
    target.mkdir(parents=True, exist_ok=True)
    file = target / f'{target_id}-{version}.uf2'
    file.write_bytes(data)
    manifest = dict(target=target_id, target_kind=kind, cap_flags=caps,
                    family='0xe48bff56', flashSize=2097152, schema=1,
                    version=version, sha256=hashlib.sha256(data).hexdigest())
    Path(str(file) + '.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(file)


if __name__ == '__main__':
    main()
