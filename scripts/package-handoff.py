"""Bundle the current ArcDeck source release, both RP2040 firmware targets and the docs.

Run `node scripts/package-release.mjs` and `python scripts/package-artifacts.py`
first; this only re-packs their outputs into
  release/ArcDeck-开发交接包-<date>.zip
and records it in release/SHA256SUMS.txt.
"""
import hashlib
import json
import re
import zipfile
from datetime import date
from pathlib import Path

root = Path(__file__).resolve().parents[1]
release = root / 'release'
version = json.loads((root / 'desktop/package.json').read_text(encoding='utf-8'))['version']
firmware = re.search(r'set\(FW_VERSION "([^"]+)"\)',
                     (root / 'firmware/CMakeLists.txt').read_text(encoding='utf-8')).group(1)
sha = lambda data: hashlib.sha256(data).hexdigest()
source = release / f'ArcDeck-{version}-source.zip'
assert source.is_file(), 'Run node scripts/package-release.mjs and python scripts/package-artifacts.py first'
with zipfile.ZipFile(source) as z:
    assert z.testzip() is None
    for name in ['docs/DEVELOPMENT_HANDOFF.md', 'docs/TRANSPORT.md', 'scripts/package-handoff.py']:
        assert z.read('ArcDeck/' + name) == (root / name).read_bytes(), name
# Both self-identifying targets (embedded ArcDeckFwMeta) with their registers.
images = [release / 'firmware' / f'{target}-{firmware}.uf2'
          for target in ('arcdeck-curva-zero-v1', 'arcdeck-prime-keys-v1')]
for image in images:
    assert image.is_file() and Path(str(image) + '.json').is_file(), f'{image.name} is missing'

start = f'''# ArcDeck 开发交接包

当前版本：ArcDeck Studio {version} / RP2040 固件 {firmware}（Curva 主控与 Prime Zero Keys 双目标）。

先阅读 [完整交接文档](docs/DEVELOPMENT_HANDOFF.md) 与 [前端通信协议](docs/TRANSPORT.md)。

换电脑：解压 `source/{source.name}`，其中 `ArcDeck` 为完整源码根目录。依赖按文档恢复；不直接修改 EXE。

- `docs/`：当前交接、协议与历史资料。
- `source/`：本次源码包。
- `firmware/`：两个 RP2040 目标的 UF2 与同名 `.uf2.json` 清单（内嵌 ArcDeckFwMeta，上位机拒绝跨硬件刷写）。
- `SHA256SUMS.txt`：本包每个文件的校验和。

本包不捆绑 Windows 绿色运行目录、SDK 或 node_modules。历史说明在 docs/history，不能当作当前状态；用户最新要求优先。
'''
entries = {'开始交接.md': start.encode('utf-8'), 'source/' + source.name: source.read_bytes()}
for image in images:
    for file in (image, Path(str(image) + '.json')):
        entries['firmware/' + file.name] = file.read_bytes()
for file in sorted((root / 'docs').rglob('*')):
    if file.is_file():
        entries[file.relative_to(root).as_posix()] = file.read_bytes()
checksums = ''.join(sha(data) + '  ' + name + '\n' for name, data in entries.items())
archive = release / f'ArcDeck-开发交接包-{date.today().isoformat()}.zip'
with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for name, data in entries.items():
        z.writestr(name, data)
    z.writestr('SHA256SUMS.txt', checksums)
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    for name, data in entries.items():
        assert sha(z.read(name)) == sha(data), name
checksum = release / 'SHA256SUMS.txt'
lines = [line for line in (checksum.read_text(encoding='utf-8').splitlines() if checksum.exists() else [])
         if line.split('  ', 1)[-1] != archive.name and (release / line.split('  ', 1)[-1]).is_file()]
lines.append(sha(archive.read_bytes()) + '  ' + archive.name)
checksum.write_text('\n'.join(lines) + '\n', encoding='utf-8')
print(archive.name, archive.stat().st_size, sha(archive.read_bytes()))
print('HANDOFF PASS: current source, both RP2040 firmware targets, docs and nested checksums')
