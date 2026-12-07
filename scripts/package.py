#!/usr/bin/env python3
"""Create the versioned release archive from an explicit distributable file set."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import stat
import subprocess
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent.parent
DIRECTORIES = ('client', 'src', 'catalog', 'api', 'docs', 'test', 'scripts', 'skills', 'examples')
REQUIRED_FILES = ('README.md', 'SKILL.md', 'AGENTS.md', 'NOTICE.md', 'config.example.json',
                  'install.sh', 'install.ps1', 'package.json', 'package-lock.json', 'llms.txt')
OPTIONAL_FILES = ('LICENSE', 'LICENSE.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md', '.gitignore')
PRIVATE_NAMES = {'api-token', 'storage.key', 'state.enc', 'service.lock', 'runtime.json',
                 'id_rsa', 'id_ed25519', '.env', '.npmrc', 'node_modules'}


def collect():
    paths = []
    for name in REQUIRED_FILES:
        path = ROOT / name
        if not path.is_file():
            raise RuntimeError('Missing release file: ' + name)
        paths.append(path)
    for name in OPTIONAL_FILES:
        if (ROOT / name).exists():
            paths.append(ROOT / name)
    for name in DIRECTORIES:
        directory = ROOT / name
        if not directory.exists():
            if name == 'examples':
                continue
            raise RuntimeError('Missing release directory: ' + name)
        if directory.is_symlink():
            raise RuntimeError('Symlinks are not distributable: ' + name)
        for path in directory.rglob('*'):
            if '__pycache__' in path.parts or path.suffix == '.pyc':
                continue
            if path.is_symlink() or path.name in PRIVATE_NAMES or path.name.startswith('.env.') or path.suffix in {'.tmp', '.log'}:
                raise RuntimeError('Unexpected private or temporary artifact: ' + str(path.relative_to(ROOT)))
            if path.is_file():
                paths.append(path)
    for path in paths:
        if path.is_symlink() or not path.is_file():
            raise RuntimeError('Not a regular release file: ' + str(path.relative_to(ROOT)))
    for name in ('client/oz.mjs', 'catalog/mainstream.json.gz', 'api/openapi.json', 'docs/API.md',
                 'docs/BUILD.json', 'docs/SOURCE-PROVENANCE.json', 'docs/THIRD-PARTY-NOTICES.txt'):
        if ROOT / name not in paths:
            raise RuntimeError('Missing release file: ' + name)
    return sorted(set(paths), key=lambda path: path.relative_to(ROOT).as_posix())


def checksum_manifest(paths):
    return ''.join(sha256(path.read_bytes()).hexdigest() + '  ' + path.relative_to(ROOT).as_posix() + '\n' for path in paths)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Verify the committed file manifest without writing files.')
    parser.add_argument('--manifest-only', action='store_true', help='Refresh SHA256SUMS without creating an archive.')
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist')
    args = parser.parse_args()
    if args.check and args.manifest_only:
        parser.error('--check and --manifest-only are mutually exclusive')
    subprocess.run(['node', str(ROOT / 'scripts/check.mjs')], cwd=ROOT, check=True)
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
    paths = collect()
    manifest = ROOT / 'SHA256SUMS'
    expected = checksum_manifest(paths)
    if args.check:
        if not manifest.is_file() or manifest.read_text(encoding='utf-8') != expected:
            raise RuntimeError('SHA256SUMS is stale. Run npm run package or python3 scripts/package.py --manifest-only.')
        print(f'Package manifest agrees with all {len(paths)} distributable files.')
        return
    manifest.write_text(expected, encoding='utf-8', newline='\n')
    if args.manifest_only:
        print(f'Updated SHA256SUMS for {len(paths)} distributable files.')
        return
    paths.append(manifest)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    stem = f'oz-agent-v{version}'
    output = args.output_dir / (stem + '.zip')
    with ZipFile(output, 'w', ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(paths, key=lambda path: path.relative_to(ROOT).as_posix()):
            relative = path.relative_to(ROOT).as_posix()
            info = ZipInfo(stem + '/' + relative, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            mode = 0o755 if relative in {'client/oz.mjs', 'install.sh', 'scripts/package.py'} else 0o644
            info.external_attr = (stat.S_IFREG | mode) << 16
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, path.read_bytes(), compresslevel=9)
    with ZipFile(output) as archive:
        failure = archive.testzip()
        if failure:
            raise RuntimeError('ZIP integrity failure: ' + failure)
    digest = sha256(output.read_bytes()).hexdigest()
    (args.output_dir / 'SHA256SUMS.txt').write_text(f'{digest}  {output.name}\n', encoding='utf-8', newline='\n')
    print(json.dumps({'file': str(output), 'version': version, 'bytes': output.stat().st_size,
                      'sha256': digest, 'entries': len(paths)}, indent=2))


if __name__ == '__main__':
    main()
