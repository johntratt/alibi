"""Package the extension for a GitHub release: dist/alibi-<version>.zip

Only the files the browser needs go in the zip (no tests, docs or tools).
Usage:  python tools/build.py
"""
import json
import pathlib
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILES = [
    'manifest.json',
    'background.js',
    'bridge.js',
    'inject.js',
    'popup.html',
    'popup.css',
    'popup.js',
    'LICENSE',
]
DIRS = ['lib', 'icons']


def main():
    version = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version']
    dist = ROOT / 'dist'
    dist.mkdir(exist_ok=True)
    out = dist / f'alibi-{version}.zip'
    paths = [ROOT / f for f in FILES]
    for d in DIRS:
        paths += sorted(p for p in (ROOT / d).rglob('*') if p.is_file())
    missing = [str(p) for p in paths if not p.exists()]
    if missing:
        raise SystemExit(f'missing files: {missing}')
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for p in paths:
            z.write(p, p.relative_to(ROOT).as_posix())
    print(f'{out.relative_to(ROOT)}  ({len(paths)} files, {out.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
