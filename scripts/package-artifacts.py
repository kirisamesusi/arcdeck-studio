"""Zip the verified green release and the source tree (no build tools, no node_modules).

Run `node scripts/package-release.mjs` first; this only archives its output:
  release/ArcDeckStudio-<version>-win64.zip   <- release/ArcDeckStudio-win64/
  release/ArcDeck-<version>-source.zip
and appends both to release/SHA256SUMS.txt.
"""
import hashlib
import json
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
release = root / 'release'
version = json.loads((root / 'desktop/package.json').read_text(encoding='utf-8'))['version']
green = release / 'ArcDeckStudio-win64'
if not (green / 'release-manifest.json').is_file():
    raise SystemExit('release/ArcDeckStudio-win64 is missing; run node scripts/package-release.mjs')
windows_zip = release / f'ArcDeckStudio-{version}-win64.zip'
source_zip = release / f'ArcDeck-{version}-source.zip'
SKIP = {'__pycache__', 'build', 'out', 'bin', 'node_modules'}


def add_tree(z, folder, prefix):
    for file in sorted(folder.rglob('*')):
        if file.is_file() and not SKIP.intersection(file.relative_to(folder).parts):
            z.write(file, prefix / file.relative_to(folder))


with zipfile.ZipFile(windows_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    add_tree(z, green, Path('ArcDeckStudio'))

with zipfile.ZipFile(source_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for name in ['firmware', 'io', 'host', 'desktop/src', 'desktop/native', 'scripts', 'tests', 'licenses', 'docs']:
        if (root / name).is_dir():
            add_tree(z, root / name, Path('ArcDeck') / name)
    for name in ['README.md', 'THIRD_PARTY.md', 'LICENSE', '.gitignore', 'desktop/package.json',
                 'desktop/package-lock.json', 'desktop/package.mjs', 'desktop/开始使用.md']:
        z.write(root / name, 'ArcDeck/' + name)

files = [windows_zip, source_zip]
checksum_path = release / 'SHA256SUMS.txt'
current = {f.relative_to(release).as_posix() for f in files}
lines = []
if checksum_path.exists():
    for line in checksum_path.read_text(encoding='utf-8').splitlines():
        name = line.split('  ', 1)[-1]
        if name not in current and (release / name).is_file():
            lines.append(line)
for file in files:
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    lines.append(digest + '  ' + file.relative_to(release).as_posix())
    print(file.name, file.stat().st_size, digest)
checksum_path.write_text('\n'.join(lines) + '\n', encoding='utf-8')
