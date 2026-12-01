"""Install the reader over the deployed AI Inbox on its existing port."""
from contextlib import closing
from pathlib import Path
from urllib.request import urlopen
import json
import os
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time

root=Path('/data/ai-inbox')
release=root/'restored'
private=root/'siwc'
source=Path(sys.argv[1]).resolve()
if os.geteuid()!=0 or not (release/'compose.yaml').is_file() or not (release/'.env').is_file():
    raise RuntimeError('Existing private AI Inbox deployment is required')
def run(*args, **kwargs):
    subprocess.run(args,check=True,timeout=150,**kwargs)
def compose(*args, reader=True):
    files=['-f', str(release/'compose.yaml')]
    if reader:
        files+=['-f', str(release/'compose-reader.yaml')]
    run('docker','compose','--project-directory',str(release),'--env-file',str(release/'.env'),*files,*args)
def healthy():
    for _ in range(30):
        try:
            with urlopen('http://127.0.0.1:13742/ai-inbox/api/healthz',timeout=4) as response:
                if json.load(response).get('ok'):
                    return
        except (OSError, ValueError):
            pass
        time.sleep(.8)
    raise RuntimeError('The scoped public health endpoint did not return healthy')
os.umask(0o077)
saved=Path(tempfile.mkdtemp(prefix='reader-rollback-',dir=root))
with closing(sqlite3.connect(f'file:{root}/data/inbox.sqlite?mode=ro',uri=True)) as current, closing(sqlite3.connect(saved/'inbox.sqlite')) as backup:
    current.backup(backup)
    if backup.execute('PRAGMA quick_check').fetchone()[0]!='ok':
        raise RuntimeError('Could not prepare a consistent Inbox snapshot')
private.mkdir(mode=0o700,exist_ok=True)
profiles=private/'profiles'
profiles.mkdir(mode=0o700,exist_ok=True)
os.chown(profiles,62454,62454)
key=private/'reader.key.cred'
if not key.exists():
    run('systemd-creds','encrypt','--name=reader.key','--with-key=host','-',str(key),input=secrets.token_bytes(32),stdout=subprocess.DEVNULL)
key.chmod(0o600)
with tempfile.TemporaryDirectory(prefix='reader-install-',dir=root) as directory:
    stage=Path(directory)
    with tarfile.open(source,'r:gz') as archive:
        archive.extractall(stage,filter='data')
    assert (stage/'app/index.cjs').is_file() and (stage/'app/dist/index.html').is_file()
    for path in (stage/'app', *list((stage/'app').rglob('*'))):
        path.chmod(0o755 if path.is_dir() else 0o644)
    for subdir in ('data','auth'):
        (stage/'app'/subdir).mkdir(mode=0o755,exist_ok=True)
    for file in ['compose-reader.yaml','ai-inbox-reader-key.service']:
        if not (stage/file).is_file():
            raise RuntimeError('Incomplete release')
    unit=Path('/etc/systemd/system/ai-inbox-reader-key.service')
    shutil.copyfile(stage/'ai-inbox-reader-key.service',unit)
    unit.chmod(0o644)
    run('systemctl','daemon-reload')
    run('systemctl','enable','--now','ai-inbox-reader-key.service')
    assert (Path('/run/ai-inbox-reader/key')).is_file()
    overlay=release/'compose-reader.yaml'
    had_overlay=overlay.exists()
    if had_overlay:
        shutil.copyfile(overlay,saved/'compose-reader.yaml')
    replaced=False
    try:
        shutil.copyfile(stage/'compose-reader.yaml',overlay)
        compose('config','--quiet')
        os.replace(release/'app',saved/'app')
        replaced=True
        os.replace(stage/'app',release/'app')
        compose('up','-d','--no-deps','--force-recreate','app')
        compose('up','-d','--no-deps','--force-recreate','edge')
        healthy()
    except Exception:
        if replaced:
            if (release/'app').exists():
                os.replace(release/'app',saved/'failed-app')
            os.replace(saved/'app',release/'app')
        if had_overlay:
            shutil.copyfile(saved/'compose-reader.yaml',overlay)
        elif overlay.exists():
            overlay.unlink()
        compose('up','-d','--no-deps','--force-recreate','app',reader=had_overlay)
        compose('up','-d','--no-deps','--force-recreate','edge',reader=had_overlay)
        raise
print('AI Inbox reader deployed at /ai-inbox/; protected VM credential storage is ready.')

