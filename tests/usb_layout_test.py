"""Inspect USB descriptors in compiled RP2040 ELF files."""
import struct
import sys
from pathlib import Path


def elf_symbols(data, wanted):
    assert data[:6] == b'\x7fELF\x01\x01', 'expected little-endian ELF32'
    shoff = struct.unpack_from('<I', data, 32)[0]
    shsize, shnum = struct.unpack_from('<HH', data, 46)
    sections = [struct.unpack_from('<10I', data, shoff + i * shsize)
                for i in range(shnum)]
    for sec in sections:
        if sec[1] != 2:
            continue
        strs = sections[sec[6]]
        names = data[strs[4]:strs[4] + strs[5]]
        for pos in range(sec[4], sec[4] + sec[5], sec[9]):
            st_name, value, size, _, _, index = struct.unpack_from('<IIIBBH', data, pos)
            if not size or not 0 < index < len(sections):
                continue
            end = names.find(b'\0', st_name)
            name = names[st_name:end].decode()
            if name not in wanted:
                continue
            section = sections[index]
            offset = section[4] + value - section[3]
            yield name, data[offset:offset + size]


def check_config(config):
    assert config[1] == 2 and struct.unpack_from('<H', config, 2)[0] == len(config)
    assert config[4] == 11, 'bNumInterfaces must include the MI_09 CDC pair'
    interfaces, endpoints = {}, set()
    interface_endpoints = {}
    nfc_iad = nfc_union = False
    interface = None
    pos = 0
    while pos < len(config):
        size, kind = config[pos:pos+2]
        assert size >= 2 and pos + size <= len(config)
        d = config[pos:pos+size]
        if kind == 0x0b and d[2] == 9:
            assert d[3] == 2 and d[4] == 2, 'MI_09 CDC association'
            nfc_iad = True
        if kind == 4:
            interface = d[2]
            assert interface not in interfaces, 'duplicate interface number'
            interfaces[interface] = d[5]
            interface_endpoints[interface] = set()
            if interface == 9:
                assert d[8] == 10, 'MI_09 interface string index'
        if kind == 0x24 and interface == 9 and d[2] == 6:
            assert d[3:5] == bytes([9, 10]), 'MI_09 CDC union'
            nfc_union = True
        if kind == 5:
            assert d[2] not in endpoints, 'duplicate endpoint address'
            endpoints.add(d[2])
            interface_endpoints[interface].add(d[2])
            if interface in (9, 10):
                expected_size = 8 if interface == 9 else 64
                assert struct.unpack_from('<H', d, 4)[0] == expected_size, 'NFC packet size'
                assert d[3] == (3 if interface == 9 else 2), 'NFC endpoint type'
        pos += size
    assert nfc_iad and nfc_union
    assert interfaces == {0: 2, 1: 10, 2: 2, 3: 10, 4: 2, 5: 10,
                          6: 3, 7: 3, 8: 3, 9: 2, 10: 10}
    assert interface_endpoints == {
        0: {0x81}, 1: {0x02, 0x82}, 2: {0x83}, 3: {0x04, 0x84},
        4: {0x85}, 5: {0x06, 0x86}, 6: {0x87}, 7: {0x88}, 8: {0x09, 0x89},
        9: {0x8a}, 10: {0x0b, 0x8b},
    }


def hid_items(report):
    pos = 0
    while pos < len(report):
        tag = report[pos]
        size = (0, 1, 2, 4)[tag & 3]
        yield tag & 0xfc, int.from_bytes(report[pos+1:pos+1+size], 'little')
        pos += size + 1


def check_hid(symbols):
    fields = dict(hid_items(symbols['hid']))
    assert fields[0x24] == 221, 'logical max must include emitted key usages'
    assert fields[0x74] == 8 and fields[0x94] == 14, 'keep fourteen 8-bit array entries'
    assert fields[0x80] == 0, 'keys must be an array, not bit variables'
    for name, usage, count, out_expected in [('io_input_hid', 1, 24, False),
                                             ('io_command_hid', 2, 64, True)]:
        report = symbols[name]
        fields, inputs, outputs = {}, [], []
        for tag, value in hid_items(report):
            if tag == 0x80:
                inputs.append((fields.get(0x74), fields.get(0x94)))
            elif tag == 0x90:
                outputs.append((fields.get(0x74), fields.get(0x94)))
            else:
                fields[tag] = value
        assert fields[0x04] == 0xffca and fields[0x08] == 1, name
        assert report[3:5] == bytes([9, usage]), name
        assert 0x84 not in fields, 'vendor reports must have no Report ID'
        assert inputs == [(8, count)] and outputs == ([(8, count)] if out_expected else []), name


if __name__ == '__main__':
    build = Path(__file__).resolve().parents[1] / 'firmware' / 'build'
    paths = [Path(arg) for arg in sys.argv[1:]] or [
        build / variant / 'curva_rp2040.elf' for variant in ('curva-zero', 'prime-keys')
    ]
    for path in paths:
        symbols = dict(elf_symbols(path.read_bytes(),
                                   {'desc', 'hid', 'io_input_hid', 'io_command_hid'}))
        check_config(symbols['desc'])
        check_hid(symbols)
        print(f'USB LAYOUT PASS ({path.parent.name}): 11 interfaces, MI_09 NFC CDC, 3 HID')
