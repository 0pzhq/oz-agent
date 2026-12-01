#!/usr/bin/env python3
"""Package only distributable application artifacts; excludes runtime state and dependencies."""
from pathlib import Path
from hashlib import sha256
from zipfile import ZipFile, ZIP_DEFLATED
import json

root = Path(__file__).resolve().parent.parent
output = root.parent / (root.name + '.zip')
directories = ('client','src','catalog','api','docs','test','qualification','scripts','skills')
files = ('README.md','SKILL.md','AGENTS.md','NOTICE.md','config.example.json','install.sh','install.ps1','package.json','package-lock.json')
paths = [root / name for name in files]
for name in directories:
    paths.extend(p for p in (root/name).rglob('*') if p.is_file() and '__pycache__' not in p.parts and p.suffix != '.pyc')
for path in paths:
    if path.is_symlink() or path.name in {'api-token','storage.key','state.enc','service.lock','runtime.json'} or path.suffix in {'.tmp','.log'}:
        raise RuntimeError('Unexpected runtime or temporary artifact: ' + str(path.relative_to(root)))
required = ('client/oz.mjs','catalog/mainstream.json.gz','api/openapi.json','docs/API.md','docs/SOURCE-PROVENANCE.json','qualification/REPORT.md','qualification/automated.tap')
for name in required:
    if not (root/name).is_file(): raise RuntimeError('Missing deliverable: ' + name)
report = (root/'qualification/REPORT.md').read_text()
if 'Production qualification: NOT RUN' not in report:
    raise RuntimeError('003 qualification scope must be explicit')
if '# fail 0\n' not in (root/'qualification/automated.tap').read_text():
    raise RuntimeError('Expected passing automated qualification record')
paths = sorted(set(paths))
manifest = root / 'SHA256SUMS'
manifest.write_text(''.join(sha256(p.read_bytes()).hexdigest()+'  '+p.relative_to(root).as_posix()+'\n' for p in paths),encoding='utf-8')
paths.append(manifest)
with ZipFile(output,'w',ZIP_DEFLATED,compresslevel=9) as archive:
    for path in paths: archive.write(path,root.name+'/'+path.relative_to(root).as_posix())
with ZipFile(output) as archive:
    failure=archive.testzip()
    if failure: raise RuntimeError('ZIP integrity failure: '+failure)
print(json.dumps({'file':str(output),'bytes':output.stat().st_size,'sha256':sha256(output.read_bytes()).hexdigest(),'entries':len(paths)},indent=2))
