"""Calculate the CRC of the first 60 bytes of the ArcDeckFwMeta C record."""
import struct
import sys
import zlib

kind, caps, target_id, version = sys.argv[1:]
if len(target_id) >= 24 or len(version) >= 16:
    sys.exit("ArcDeckFwMeta strings must fit with their NUL terminators")
prefix = struct.pack("<12sHHI24s16s", b"ARCDECKFWv1", 64, int(kind), int(caps),
                     target_id.encode("ascii"), version.encode("ascii"))
print(f"0x{zlib.crc32(prefix):08x}")
