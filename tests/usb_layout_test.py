"""Inspect compiled ELF descriptors, not a second hand-written descriptor."""
import struct
import sys
from pathlib import Path

data = Path(sys.argv[1]).read_bytes()
assert data[:6] == b'\x7fELF\x01\x01', 'expected little-endian ELF32'
shoff = struct.unpack_from('<I', data, 32)[0]
shsize, shnum = struct.unpack_from('<HH', data, 46)
sections = [struct.unpack_from('<10I', data, shoff + i * shsize) for i in range(shnum)]

def symbol_bytes(name):
    for sec in sections:
        if sec[1] != 2:
            continue
        strs = sections[sec[6]]
        names = data[strs[4]:strs[4] + strs[5]]
        for pos in range(sec[4], sec[4] + sec[5], sec[9]):
            st_name, value, size, info, other, index = struct.unpack_from('<IIIBBH', data, pos)
            end = names.find(b'\0', st_name)
            if names[st_name:end].decode() == name:
                s = sections[index]
                offset = s[4] + value - s[3]
                return data[offset:offset + size]
    raise AssertionError('missing ELF symbol ' + name)

config = symbol_bytes('desc')
assert config[1] == 2 and struct.unpack_from('<H', config, 2)[0] == len(config)
assert config[4] == 9
interfaces, endpoints = {}, set()
interface_endpoints = {}
pos = 0
while pos < len(config):
    size, kind = config[pos:pos+2]
    assert size >= 2 and pos + size <= len(config)
    d = config[pos:pos+size]
    if kind == 4:
        interface = d[2]
        assert interface not in interfaces, 'duplicate interface number'
        interfaces[interface] = d[5]
        interface_endpoints[interface] = set()
    if kind == 5:
        assert d[2] not in endpoints, 'duplicate endpoint address'
        endpoints.add(d[2])
        interface_endpoints[interface].add(d[2])
    pos += size
assert interfaces == {0: 2, 1: 10, 2: 2, 3: 10, 4: 2, 5: 10, 6: 3, 7: 3, 8: 3}
assert interface_endpoints == {
    0: {0x81}, 1: {0x02, 0x82}, 2: {0x83}, 3: {0x04, 0x84},
    4: {0x85}, 5: {0x06, 0x86}, 6: {0x87}, 7: {0x88}, 8: {0x09, 0x89},
}
hid = symbol_bytes('hid')
fields = {}
pos = 0
while pos < len(hid):
    tag = hid[pos]
    size = (0, 1, 2, 4)[tag & 3]
    fields[tag & 0xfc] = int.from_bytes(hid[pos+1:pos+1+size], 'little')
    pos += size + 1
assert fields[0x24] == 221, 'logical max must include emitted key usages'
assert fields[0x74] == 8 and fields[0x94] == 14, 'keep fourteen 8-bit array entries'
assert fields[0x80] == 0, 'keys must be an array, not bit variables'
for name,usage,count,out_expected in [('io_input_hid',1,24,False),('io_command_hid',2,64,True)]:
    report = symbol_bytes(name)
    fields = {}; inputs = []; outputs = []; pos = 0
    while pos < len(report):
        tag = report[pos]; size = (0,1,2,4)[tag & 3]
        value = int.from_bytes(report[pos+1:pos+1+size], 'little')
        if tag & 0xfc == 0x80: inputs.append((fields.get(0x74),fields.get(0x94)))
        elif tag & 0xfc == 0x90: outputs.append((fields.get(0x74),fields.get(0x94)))
        else: fields[tag & 0xfc] = value
        pos += 1 + size
    assert fields[0x04] == 0xffca and fields[0x08] == 1, name
    assert report[3:5] == bytes([9, usage]), name
    assert 0x84 not in fields, 'vendor reports must have no Report ID'
    assert inputs == [(8,count)] and outputs == ([(8,count)] if out_expected else []), name
print('USB LAYOUT PASS: compiled 3 CDC + 3 HID, unchanged COM interfaces, unique endpoints, keyboard and FFCA input/command contracts')
