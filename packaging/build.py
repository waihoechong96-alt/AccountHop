#!/usr/bin/env python3
"""在 Linux 上打出三个平台的包，放到 dist/：
  AccountHop-linux-x64.tar.gz      Ubuntu
  AccountHop-mac-arm64.zip         Apple 芯片的 Mac
  AccountHop-mac-x64.zip           Intel 芯片的 Mac
  AccountHop-windows-x64.zip       Windows
用法：python3 packaging/build.py <放 Electron 官方 zip 的目录>
Electron 的 zip 必须和 node_modules/electron/checksums.json 里的官方校验值一致。
"""
import hashlib, json, os, plistlib, shutil, subprocess, sys, tarfile, tempfile, zipfile
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DL = sys.argv[1]
V = json.load(open(os.path.join(ROOT, 'node_modules/electron/package.json')))['version']
PKG = json.load(open(os.path.join(ROOT, 'package.json')))
OUT = os.path.join(ROOT, 'dist')
CHECKSUMS = json.load(open(os.path.join(ROOT, 'node_modules/electron/checksums.json')))
APP_FILES = ['main.js', 'preload.js', 'index.html', 'codex-data.js', 'i18n.js', 'package.json', 'icon.png', 'platform']
LINUX_FILES = APP_FILES + ['open-chatgpt.sh', 'accounthop.sh', 'install-desktop.sh', 'accounthop.desktop', 'README.md', 'README.en.md', 'LICENSE']


def electron_zip(plat):
    name = f'electron-v{V}-{plat}.zip'
    path = os.path.join(DL, name)
    h = hashlib.sha256(open(path, 'rb').read()).hexdigest()
    if h != CHECKSUMS[name]:
        sys.exit(f'{name} 校验值不对：{h}')
    return path


def copy_app(dst, files=APP_FILES):
    os.makedirs(dst, exist_ok=True)
    for f in files:
        s = os.path.join(ROOT, f)
        if os.path.isdir(s):
            shutil.copytree(s, os.path.join(dst, f), ignore=shutil.ignore_patterns('*.test.js'))
        else:
            shutil.copy2(s, os.path.join(dst, f))


def crlf(src, dst):
    with open(src, 'rb') as f:
        data = f.read().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
    with open(dst, 'wb') as f:
        f.write(data)


def zip_dir(folder, zpath):
    """Python 的 zipfile 会给中文文件名打上 UTF-8 标记（Windows 解压不乱码）"""
    base = os.path.dirname(folder)
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for d, dirs, files in os.walk(folder):
            dirs.sort()
            for f in sorted(files):
                p = os.path.join(d, f)
                z.write(p, os.path.relpath(p, base))


def main():
    os.makedirs(OUT, exist_ok=True)
    w = tempfile.mkdtemp(prefix='switcher-build-')
    icon = Image.open(os.path.join(ROOT, 'icon.png')).convert('RGBA')
    ico = os.path.join(w, 'icon.ico')
    icon.save(ico, format='ICO', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    icns = os.path.join(w, 'icon.icns')
    icon.resize((1024, 1024), Image.LANCZOS).save(icns, format='ICNS')

    # ---------- Mac ----------
    for arch in ['arm64', 'x64']:
        top = os.path.join(w, f'AccountHop-mac-{arch}')
        os.makedirs(top)
        # 用 unzip 解压：保留 Electron.app 里的符号链接和可执行权限
        subprocess.run(['unzip', '-q', electron_zip(f'darwin-{arch}'), 'Electron.app/*', '-d', top], check=True)
        app = os.path.join(top, 'AccountHop.app')
        os.rename(os.path.join(top, 'Electron.app'), app)
        res = os.path.join(app, 'Contents', 'Resources')
        os.remove(os.path.join(res, 'default_app.asar'))
        copy_app(os.path.join(res, 'app'))
        shutil.copy2(icns, os.path.join(res, 'electron.icns'))
        plist_path = os.path.join(app, 'Contents', 'Info.plist')
        with open(plist_path, 'rb') as f:
            pl = plistlib.load(f)
        # 主程序改名：系统里（活动监视器、登录项）才显示切换器的名字，app.isPackaged 也才是 true。
        # Helper 不用改名：Electron 先按自带的名字 "Electron Helper" 找
        os.rename(os.path.join(app, 'Contents', 'MacOS', 'Electron'), os.path.join(app, 'Contents', 'MacOS', 'AccountHop'))
        pl.update({
            'CFBundleExecutable': 'AccountHop',
            'CFBundleName': 'AccountHop',
            'CFBundleDisplayName': 'AccountHop',
            'CFBundleIdentifier': 'com.accounthop.app',
            'CFBundleShortVersionString': PKG['version'],
            'CFBundleVersion': PKG['version'],
            'LSApplicationCategoryType': 'public.app-category.utilities',
        })
        pl.pop('ElectronAsarIntegrity', None)
        with open(plist_path, 'wb') as f:
            plistlib.dump(pl, f)
        for f in ['install-mac.sh', 'accounthop', 'README.txt']:
            shutil.copy2(os.path.join(ROOT, 'packaging', 'mac', f), top)
        shutil.copy2(os.path.join(ROOT, 'LICENSE'), os.path.join(top, 'LICENSE.txt'))
        os.chmod(os.path.join(top, 'install-mac.sh'), 0o755)
        os.chmod(os.path.join(top, 'accounthop'), 0o755)
        zpath = os.path.join(OUT, f'AccountHop-mac-{arch}.zip')
        if os.path.exists(zpath):
            os.remove(zpath)
        # zip -y：符号链接按链接存（Mac 的“归档实用工具”会还原）
        subprocess.run(['zip', '-qry', '-X', zpath, os.path.basename(top)], cwd=w, check=True)

    # ---------- Windows ----------
    top = os.path.join(w, 'AccountHop-windows-x64')
    prog = os.path.join(top, 'AccountHop')
    os.makedirs(prog)
    with zipfile.ZipFile(electron_zip('win32-x64')) as z:
        z.extractall(prog)
    os.rename(os.path.join(prog, 'electron.exe'), os.path.join(prog, 'AccountHop.exe'))
    os.remove(os.path.join(prog, 'resources', 'default_app.asar'))
    copy_app(os.path.join(prog, 'resources', 'app'))
    shutil.copy2(ico, os.path.join(prog, 'resources', 'app', 'icon.ico'))
    for f in ['install.cmd', 'uninstall.cmd']:
        crlf(os.path.join(ROOT, 'packaging', 'win', f), os.path.join(top, f))
    # 记事本按 UTF-8 打开
    with open(os.path.join(ROOT, 'packaging', 'win', 'README.txt'), encoding='utf-8') as f:
        text = f.read()
    with open(os.path.join(top, 'README.txt'), 'w', encoding='utf-8-sig', newline='\r\n') as f:
        f.write(text)
    zpath = os.path.join(OUT, 'AccountHop-windows-x64.zip')
    crlf(os.path.join(ROOT, 'LICENSE'), os.path.join(top, 'LICENSE.txt'))
    zip_dir(top, zpath)

    # ---------- Linux（Ubuntu） ----------
    top = os.path.join(w, 'accounthop')
    copy_app(top, LINUX_FILES)
    dist = os.path.join(top, 'node_modules', 'electron', 'dist')
    with zipfile.ZipFile(electron_zip('linux-x64')) as z:
        z.extractall(dist)
        for info in z.infolist():  # zipfile 不还原权限：按 zip 里记录的补上
            mode = (info.external_attr >> 16) & 0o777
            if mode:
                os.chmod(os.path.join(dist, info.filename), mode)
    for f in ['open-chatgpt.sh', 'accounthop.sh', 'install-desktop.sh']:
        os.chmod(os.path.join(top, f), 0o755)
    tpath = os.path.join(OUT, 'AccountHop-linux-x64.tar.gz')
    with tarfile.open(tpath, 'w:gz') as t:
        t.add(top, arcname='accounthop')

    shutil.rmtree(w)
    # 校验值清单（和安装包一起上传）
    pkgs = sorted(f for f in os.listdir(OUT) if f.endswith(('.zip', '.tar.gz')))
    sums = [(f, hashlib.sha256(open(os.path.join(OUT, f), 'rb').read()).hexdigest()) for f in pkgs]
    with open(os.path.join(OUT, 'SHA256SUMS.txt'), 'w') as fh:
        fh.writelines(f'{h}  {f}\n' for f, h in sums)
    for f, h in sums:
        print(f'{f}  {os.path.getsize(os.path.join(OUT, f)) / 1e6:.0f} MB  sha256 {h[:16]}')


main()
