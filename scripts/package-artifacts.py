"""Bundle already-built artifacts without including build tools or node_modules."""
import hashlib
import json
import re
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
release = root / 'release'
version = json.loads((root / 'desktop/package.json').read_text(encoding='utf-8'))['version']
windows_zip = release / f'CurvaStudio-{version}-windows-x64.zip'
source_zip = release / f'CurvaRP2040-{version}-source.zip'
firmware_version = re.search(r'#define VERSION "([^"]+)"', (root / 'firmware/src/main.c').read_text(encoding='utf-8')).group(1)
firmware_stem = f'curva-rp2040-zero-v{firmware_version}.uf2'
firmware_notes = 'alpha' + firmware_version.rsplit('alpha.', 1)[-1] + '升级说明.md'

def add_tree(z, folder, prefix):
    for file in sorted(folder.rglob('*')):
        if file.is_file() and '__pycache__' not in file.parts and 'build' not in file.relative_to(folder).parts:
            if folder == root / 'release/firmware':
                relative = file.relative_to(folder)
                if relative.parts[0] != 'licenses' and relative.as_posix() not in {firmware_stem,firmware_stem+'.json',firmware_notes}:
                    continue
            z.write(file, prefix / file.relative_to(folder))

with zipfile.ZipFile(windows_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    add_tree(z, release / f'desktop-{version}' / 'CurvaStudio-win32-x64', Path('CurvaStudio'))
    # Firmware is distributed separately so a desktop update never flashes a board.
    add_tree(z, root / 'docs', Path('CurvaStudio/docs'))

with zipfile.ZipFile(source_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for name in ['firmware','desktop/src','desktop/native','scripts','tests','licenses','release/firmware']:
        add_tree(z, root / name, Path('Curva-RP2040') / name)
    add_tree(z, root / 'docs', Path('Curva-RP2040/docs'))
    for name in ['README.md','THIRD_PARTY.md','LICENSE','.gitignore','desktop/package.json','desktop/package-lock.json','desktop/package.mjs','desktop/开始使用.md']:
        z.write(root / name, 'Curva-RP2040/' + name)

files = [windows_zip,source_zip,release/'firmware'/firmware_stem,release/f'Curva-RP2040-Zero-{firmware_version}-firmware.zip']
checksum_path = release / 'SHA256SUMS.txt'
current_names = {file.relative_to(release).as_posix() for file in files}
lines = [line for line in checksum_path.read_text(encoding='utf-8').splitlines() if line.split('  ', 1)[1] not in current_names and (release / line.split('  ', 1)[1]).is_file()] if checksum_path.exists() else []
for file in files:
    digest=hashlib.sha256(file.read_bytes()).hexdigest()
    lines.append(digest+'  '+file.relative_to(release).as_posix())
    print(file.name,file.stat().st_size,digest)
(release / 'SHA256SUMS.txt').write_text('\n'.join(lines)+'\n',encoding='utf-8')
