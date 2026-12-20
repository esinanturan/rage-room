"""Run the Developer Mode endpoint on this Mac without a persistent build."""
import os
import importlib.util
import shutil
import subprocess
import tempfile
import sys
from contextlib import ExitStack
from pathlib import Path

sys.dont_write_bytecode = True
from assets import ROOT, install


def preview():
    disk = Path('/Volumes/RAMDisk')
    if not disk.is_mount() or shutil.disk_usage(disk).free < 2 * 1024**3:
        raise SystemExit('Mount /Volumes/RAMDisk with at least 2 GiB free before starting.')
    tmp = disk / 'tmp'
    tmp.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tmp, prefix='rage-room-') as folder, ExitStack() as cleanup:
        work = Path(folder)
        env = dict(os.environ, TMPDIR=str(tmp), npm_config_cache=str(work / 'npm'))

        def run(*args):
            subprocess.run(args, cwd=ROOT, env=env, check=True)

        def link(name):
            path = ROOT / name
            path.symlink_to(work / name, target_is_directory=True)

            def unlink():
                if path.is_symlink() and path.readlink() == work / name:
                    path.unlink()
            cleanup.callback(unlink)

        if not (ROOT / 'node_modules').exists():
            for name in ('package.json', 'package-lock.json'):
                shutil.copyfile(ROOT / name, work / name)
            run('npm', 'ci', '--prefix', work, '--ignore-scripts', '--no-audit', '--no-fund')
            link('node_modules')
        if not (ROOT / 'content').exists():
            install(None, root=work)
            link('content')
        packed = ROOT / 'packed'
        if not packed.exists():
            (work / 'packed').mkdir()
            link('packed')
        elif not packed.resolve().is_relative_to(disk):
            raise SystemExit('Existing packed/ is outside the RAM disk. It has been left untouched.')
        if importlib.util.find_spec('PIL'):
            run(sys.executable, '-B', 'scripts/textures.py')
        else:
            print('Install Pillow to preview reduced texture sizes. Using original maps.')
        vite = ROOT / 'node_modules/.bin/vite'
        run(vite, 'build', '--outDir', work / 'site', '--logLevel', 'error')
        print('Free4Talk endpoint: http://localhost:4173', flush=True)
        run(vite, 'preview', '--outDir', work / 'site', '--host', '127.0.0.1', '--port', '4173', '--strictPort')


if __name__ == '__main__':
    try:
        preview()
    except KeyboardInterrupt:
        pass
