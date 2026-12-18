"""Extract the two missing Ubuntu ABI libraries locally; never install OS packages."""
import gzip
import hashlib
import io
from pathlib import Path
import subprocess
import urllib.request

root = Path(__file__).resolve().parent.parent / '.cache' / 'webkit-compat'
root.mkdir(parents=True, exist_ok=True)
archive = 'https://archive.ubuntu.com/ubuntu/'
with urllib.request.urlopen(archive + 'dists/noble/main/binary-amd64/Packages.gz', timeout=60) as r:
    index = gzip.decompress(r.read()).decode()
for name in ['libicu74', 'libxml2']:
    entry = next(p for p in index.split('\n\n') if p.startswith('Package: ' + name + '\n'))
    fields = dict(line.split(': ', 1) for line in entry.splitlines() if ': ' in line and not line.startswith(' '))
    with urllib.request.urlopen(archive + fields['Filename'], timeout=60) as r:
        data = r.read()
    if hashlib.sha256(data).hexdigest() != fields['SHA256']:
        raise RuntimeError('Package checksum mismatch: ' + name)
    deb = root / (name + '.deb')
    deb.write_bytes(data)
    members = subprocess.check_output(['ar', 't', str(deb)], text=True).splitlines()
    member = next(m for m in members if m.startswith('data.tar.'))
    tar = subprocess.check_output(['ar', 'p', str(deb), member])
    subprocess.run(['bsdtar', '-xf', '-', '-C', str(root)], input=tar, check=True)
    print(name + ' ' + fields['Version'] + ': extracted inside ' + str(root))
for wrapper in root.parent.joinpath('ms-playwright').glob('webkit-*/minibrowser-*/MiniBrowser'):
    text = wrapper.read_text()
    text = text.replace('MYDIR="$(dirname $(readlink -f $0))"', 'MYDIR="$(dirname "$(readlink -f "$0")")"')
    text = text.replace('export LD_LIBRARY_PATH="${MYDIR}/lib:${MYDIR}/sys/lib"', 'export LD_LIBRARY_PATH="${MYDIR}/lib:${MYDIR}/sys/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"')
    wrapper.write_text(text)
    print('Fixed upstream path quoting and retained local library path: ' + str(wrapper))
