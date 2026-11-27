import hashlib
import json
import shutil
import re
import sys
from pathlib import Path

source, target = map(Path, sys.argv[1:3])
version = re.search(r'#define VERSION "([^"]+)"', (Path(__file__).resolve().parents[1] / 'firmware/src/main.c').read_text(encoding='utf-8')).group(1)
target.mkdir(parents=True, exist_ok=True)
file = target / f'curva-rp2040-zero-v{version}.uf2'
shutil.copyfile(source, file)
manifest = dict(target='curva-rp2040-zero-v1', family='0xe48bff56', flashSize=2097152, schema=1,
                version=version, sha256=hashlib.sha256(file.read_bytes()).hexdigest())
Path(str(file) + '.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
print(file)
