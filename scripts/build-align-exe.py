# -*- coding: utf-8 -*-
"""
把 vendor/align/align_engine.py 打包成独立 exe，供 electron-builder 作为 extraResources 收录。

用法（需先在 .venv-align 装好 opencv-python-headless + numpy + pyinstaller）：
  .venv-align/Scripts/python.exe scripts/build-align-exe.py

产物：vendor/align/dist/align_engine.exe
打包后由 electron-builder 的 extraResources 投放到 resources/align/。
"""
import os
import sys
import shutil
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'vendor', 'align', 'align_engine.py')
OUT_DIR = os.path.join(ROOT, 'vendor', 'align', 'dist')
WORK = os.path.join(ROOT, 'vendor', 'align', 'build-tmp')


def main():
    if not os.path.isfile(SRC):
        print('[align] 找不到源文件：' + SRC)
        return 1
    try:
        import PyInstaller  # noqa: F401
    except ImportError:
        print('[align] 缺少 PyInstaller，请在 .venv-align 中执行：pip install pyinstaller')
        return 1

    if os.path.isdir(OUT_DIR):
        shutil.rmtree(OUT_DIR)
    if os.path.isdir(WORK):
        shutil.rmtree(WORK)

    cmd = [
        sys.executable, '-m', 'PyInstaller',
        '--onefile', '--noconsole', '--clean',
        '--distpath', OUT_DIR, '--workpath', WORK,
        '--specpath', WORK,
        '--name', 'align_engine',
        SRC
    ]
    print('[align] 打包命令：' + ' '.join(cmd))
    rc = subprocess.call(cmd)
    if rc != 0:
        print('[align] PyInstaller 失败，rc=' + str(rc))
        return rc

    exe = os.path.join(OUT_DIR, 'align_engine.exe')
    if os.path.isfile(exe):
        mb = os.path.getsize(exe) / (1024 * 1024)
        print('[align] 生成：' + exe + '（%.1f MB）' % mb)
        return 0
    print('[align] 未找到产物 exe')
    return 1


if __name__ == '__main__':
    sys.exit(main())
