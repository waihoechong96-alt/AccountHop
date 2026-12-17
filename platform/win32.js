// Windows（官方 ChatGPT 是 Microsoft Store/MSIX 包 OpenAI.Codex，主程序 ChatGPT.exe）。接口说明见 linux.js 开头。
// 只有一个数据目录，切换时整个目录换掉，所以从开始菜单点官方图标也永远是对的户口。
// Node 没有列进程的接口：用一个常驻的 PowerShell 查（每次新开 PowerShell 要 1 秒左右）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const I18N = require('../i18n');
const { tr } = I18N;
const { spawn, execFile } = require('child_process');

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const tildify = (p) => (p && p.toLowerCase().startsWith(HOME.toLowerCase()) ? '%USERPROFILE%' + p.slice(HOME.length) : p);
const AUMID = 'AccountHop';

// 一行一个请求“编号|命令”，一行一个回答“编号|JSON”（编号对不上的回答直接丢掉，不会错位）
// 输出用无 BOM 的 UTF-8 写到标准输出：没有控制台时改 [Console]::OutputEncoding 不一定生效，中文用户名会乱码
const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$w8 = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))
$w8.AutoFlush = $true
$epoch = [datetime]'1970-01-01'
$sid = [int](Get-Process -Id $PID).SessionId
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($l -eq $null) { break }
  $k = $l.IndexOf('|')
  if ($k -lt 1) { continue }
  $id = $l.Substring(0, $k) -replace '[^0-9]', ''
  $q = $l.Substring($k + 1)
  $out = 'null'
  if ($q -eq 'app') {
    $best = $null
    # OpenAI.Codex 优先，同名取最新版本
    $pkgs = @(Get-AppxPackage -Name 'OpenAI.*' | Sort-Object @{ Expression = { $_.Name -ne 'OpenAI.Codex' }; Ascending = $true }, @{ Expression = { [version]$_.Version }; Descending = $true })
    foreach ($p in $pkgs) {
      $apps = @()
      try { $apps = @((Get-AppxPackageManifest $p).Package.Applications.Application | Sort-Object { -not ([string]$_.Executable -like '*ChatGPT.exe') }) } catch {}
      $exe = $null
      foreach ($a in $apps) {
        $x = [string]$a.Executable
        if ($x -and -not $exe) { $f = Join-Path $p.InstallLocation $x; if (Test-Path -LiteralPath $f) { $exe = $f } }
      }
      if (-not $exe) {
        $f = Get-ChildItem -LiteralPath $p.InstallLocation -Filter 'ChatGPT.exe' -Recurse -Depth 2 | Select-Object -First 1
        if ($f) { $exe = $f.FullName }
      }
      if (-not $exe) { continue }
      $ids = @($apps | ForEach-Object { [string]$_.Id })
      $best = [pscustomobject]@{ name = [string]$p.Name; family = [string]$p.PackageFamilyName; location = [string]$p.InstallLocation; version = [string]$p.Version; exe = [string]$exe; appIds = $ids }
      break
    }
    if ($best) { $out = ConvertTo-Json -InputObject $best -Compress -Depth 4 }
  } elseif ($q.StartsWith('procs|')) {
    $n = $q.Substring(6) -replace "[^A-Za-z0-9 ._-]", ''
    try {
      # 只看自己这个登录会话的进程（别的用户/会话的 ChatGPT 看不到路径，也关不掉）
      $r = @(Get-CimInstance Win32_Process -Filter "SessionId=$sid AND (Name='$n' OR Name LIKE 'codex%')" -ErrorAction Stop | ForEach-Object {
        $s = 0
        if ($_.CreationDate) { $s = [long](($_.CreationDate.ToUniversalTime() - $epoch).TotalMilliseconds) }
        [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; exe = [string]$_.ExecutablePath; cmd = [string]$_.CommandLine; start = $s }
      })
      $out = ConvertTo-Json -InputObject $r -Compress -Depth 3
    } catch {
      $out = ConvertTo-Json -InputObject @{ error = [string]$_.Exception.Message } -Compress
    }
  }
  $w8.WriteLine($id + '|' + ($out -replace "[\r\n]", ''))
}
`;

// 商店包的安装目录带版本号（…\\WindowsApps\\OpenAI.Codex_26.1.0.0_x64__2p2nqsd0c76g0），商店自动更新后会变：
// 按“同一个父目录 + 包名_ … __发布者”认，不看版本号
function inPackage(exe, app) {
  if (!app || !app.location) return true;
  const loc = app.location.toLowerCase().replace(/\\+$/, '');
  if (exe.startsWith(loc + '\\')) return true;
  const m = /^(.*\\)([^\\_]+)_[^\\]*__([^\\]+)$/.exec(loc);
  if (!m) return false;
  const top = exe.slice(m[1].length).split('\\')[0];
  return exe.startsWith(m[1]) && top.startsWith(m[2] + '_') && top.endsWith('__' + m[3]);
}
// 进程列表 → ChatGPT / 它的 Codex / 外部 codex。appCodex：以前认出来过的 ChatGPT 的 Codex（ChatGPT 先退出后，它的父进程就没了）
function classify(list, app, appCodex = new Set()) {
  const exeName = (app && app.exe ? path.win32.basename(app.exe) : 'ChatGPT.exe').toLowerCase();
  const codexBin = path.win32.join(LOCALAPPDATA, 'OpenAI', 'Codex').toLowerCase() + '\\';
  // 商店应用写 %LOCALAPPDATA% 可能被重定向到包自己的目录
  const pkgDir = app && app.family ? path.win32.join(LOCALAPPDATA, 'Packages', app.family).toLowerCase() + '\\' : null;
  const chatgpt = [], codex = [], ext = new Map();
  const appPids = new Set();
  for (const p of list) {
    const exe = (p.exe || '').toLowerCase();
    if (String(p.name).toLowerCase() === exeName && (!exe || inPackage(exe, app))) {
      chatgpt.push({ pid: p.pid, main: !/--type=/.test(p.cmd || ''), cmdline: (p.cmd || '') + ' ' });
      appPids.add(p.pid);
    }
  }
  for (const p of list) {
    if (appPids.has(p.pid) || !/^codex/i.test(p.name)) continue;
    const exe = (p.exe || '').toLowerCase();
    const startMs = p.start || null;
    const key = `${p.pid}:${startMs}`;
    if (appPids.has(p.ppid) || appCodex.has(key) || exe.startsWith(codexBin) || (pkgDir && exe.startsWith(pkgDir)) || (app && app.location && inPackage(exe, app))) {
      appCodex.add(key);
      codex.push({ pid: p.pid, startMs });
      continue;
    }
    // 看不到别的进程的环境变量和工作目录：凡是 codex 都当作在用同一个登录（宁可多拦）
    const editor = /\\\.(vscode|cursor|windsurf)[^\\]*\\/i.test(p.exe || '');
    const label = editor ? tr('VS Code 的 Codex 插件') : tr('终端里的 codex');
    const prev = ext.get(label);
    if (!prev) ext.set(label, { pid: p.pid, label, cwd: null, startMs, canFocus: false });
    else if (startMs && (!prev.startMs || startMs < prev.startMs)) prev.startMs = startMs;
  }
  return { chatgpt, codex, external: [...ext.values()] };
}

function createPlatform({ appDir, selfArgs = [] }) {
  const { app: eapp, shell } = require('electron');
  const PS = process.env.SWITCHER_PS || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const PS_ARGS = process.env.SWITCHER_PS_ARGS ? JSON.parse(process.env.SWITCHER_PS_ARGS)
    : ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')];

  const TIMEOUT = Number(process.env.SWITCHER_PS_TIMEOUT_MS) || 20000;
  // 每个 PowerShell 进程有自己的缓冲；回答按编号找请求，旧进程的输出和退出都不会影响新进程
  let child = null, seq = 0, psError = null;
  const waiting = new Map();
  const failAll = (msg, c = null) => {
    for (const [id, w] of waiting) if (!c || w.child === c) { clearTimeout(w.timer); waiting.delete(id); w.reject(new Error(msg)); }
  };
  function ensure() {
    if (child) return child;
    const c = spawn(PS, PS_ARGS, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = c;
    let buf = '';
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const m = /^(\d+)\|(.*)$/.exec(line);
        const w = m && waiting.get(Number(m[1]));
        if (!w || w.child !== c) continue;
        waiting.delete(Number(m[1]));
        clearTimeout(w.timer);
        try { w.resolve(JSON.parse(m[2])); } catch (e) { w.reject(e); }
      }
    });
    const dead = (e) => {
      if (child === c) { child = null; psError = e?.message || tr('PowerShell 退出了'); }
      failAll(tr('查询进程的 PowerShell 退出了'), c);
    };
    c.on('error', dead);
    c.on('exit', () => dead());
    c.stdin.on('error', () => {});
    return c;
  }
  function ask(cmd, timeout = TIMEOUT) {
    const c = ensure();
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const w = { resolve, reject, child: c };
      w.timer = setTimeout(() => {
        // 卡住了：这个 PowerShell 不要了，下次重开一个
        if (child === c) child = null;
        safe(() => c.kill());
        psError = tr('查询进程超时');
        failAll(tr('查询进程超时'), c);
      }, timeout);
      waiting.set(id, w);
      c.stdin.write(`${id}|${cmd}\n`);
    });
  }

  // 官方程序：undefined = 还没查到；null = 确认没装
  let appInfo = process.env.CHATGPT_BIN ? { exe: process.env.CHATGPT_BIN, location: null, family: null, appIds: [] } : undefined;
  let appAt = 0, appPending = null;
  function refreshApp() {
    if (process.env.CHATGPT_BIN) return Promise.resolve(appInfo);
    if (!appPending) {
      appPending = ask('app').then((a) => { appInfo = a; appAt = Date.now(); }, () => { /* 查不到就保持原样 */ })
        .then(() => appInfo).finally(() => { appPending = null; });
    }
    return appPending;
  }
  const appCodex = new Set();

  let cache = { chatgpt: [], codex: [], external: [], at: 0 };
  let pending = null;
  // 同一时间只查一次，查询期间的调用共用结果
  function fresh() {
    if (pending) return pending;
    pending = (async () => {
      const name = appInfo && appInfo.exe ? path.win32.basename(appInfo.exe) : 'ChatGPT.exe';
      const list = await ask(`procs|${name}`);
      if (!Array.isArray(list)) throw new Error(tr('查询进程出错：{e}', { e: (list && list.error) || tr('回答格式不对') }));
      if (appCodex.size > 200) appCodex.clear();
      cache = { ...classify(list, appInfo, appCodex), at: Date.now() };
      psError = null;
      return cache;
    })().catch((e) => { psError = e.message; throw e; }).finally(() => { pending = null; });
    return pending;
  }
  let timer = null;

  const launchApp = (extra = []) => {
    const result = { failed: null };
    const a = appInfo;
    if (!a) { result.failed = tr('没有找到 ChatGPT 桌面版'); return result; }
    let child;
    if (a.family) {
      // 用开始菜单同样的方式启动（带着商店应用的身份），参数传不过去
      const id = (a.appIds && a.appIds[0]) || 'App';
      child = spawn('explorer.exe', [`shell:AppsFolder\\${a.family}!${id}`], { detached: true, stdio: 'ignore', windowsHide: true });
    } else {
      child = spawn(a.exe, extra, { detached: true, stdio: 'ignore' });
      child.on('exit', (code) => { if (code) result.failed = tr('ChatGPT 启动后立即退出（{why}）', { why: tr('退出码 {c}', { c: code }) }); });
    }
    child.on('error', (e) => { result.failed = tr('无法启动 ChatGPT：{msg}', { msg: e.message }); });
    child.unref();
    return result;
  };

  function userDataCandidates() {
    const list = [];
    if (process.env.CHATGPT_USER_DATA) list.push(process.env.CHATGPT_USER_DATA);
    list.push(path.join(APPDATA, 'Codex'));
    // MSIX 可能把 AppData 的写入重定向到包自己的目录
    if (appInfo && appInfo.family) list.push(path.join(LOCALAPPDATA, 'Packages', appInfo.family, 'LocalCache', 'Roaming', 'Codex'));
    return list;
  }
  const localStateMtime = (d) => safe(() => fs.statSync(path.join(d, 'Local State')).mtimeMs, 0);

  return {
    name: 'win32',
    dataMode: 'swap',
    caps: { takeover: false, cli: false, focusBlockers: false },
    get trayLabel() { return tr('任务栏右下角'); },
    trayHint: () => null,
    trayIcon: { px: 32, scale: 2 },
    get installHint() { return tr('未检测到 ChatGPT 桌面版，请先从 Microsoft Store 或 chatgpt.com 安装。安装后会自动检测。'); },
    installed: () => appInfo !== null,
    // 切换前调用：没查到安装信息就不能确定数据目录在哪，宁可不切
    async ready() {
      if (appInfo === undefined || (appInfo === null && Date.now() - appAt > 30000) || Date.now() - appAt > 300000) await refreshApp();
      if (appInfo === undefined) throw new Error(tr('还没查到 ChatGPT 的安装信息（{why}），请稍后再试。', { why: psError || tr('PowerShell 没有回答') }));
    },
    // 两个候选数据目录都在：商店版可能把两处叠在一起读，只换一处会串号。先不切，等确认
    dataConflict() {
      if (process.env.CHATGPT_USER_DATA || !appInfo || !appInfo.family) return null;
      const both = userDataCandidates().filter((d) => fs.existsSync(path.join(d, 'Local State')));
      if (both.length < 2) return null;
      return tr('发现两个 ChatGPT 数据目录（{list}），暂时不能安全地切换。请在设置 → 诊断信息里复制内容发给帮你排查的人。', { list: both.map(tildify).join(tr('、')) });
    },
    // 最近被 ChatGPT 写过的那个（主核心第一次换目录时会记住它，之后不再猜）
    defaultUserData() {
      const c = userDataCandidates();
      if (process.env.CHATGPT_USER_DATA) return c[0];
      return c.map((d) => [d, localStateMtime(d)]).sort((x, y) => y[1] - x[1]).find(([, t]) => t)?.[0] || c[0];
    },
    scan: () => cache,
    fresh,
    kill: (pid, force) => new Promise((resolve) => {
      // 不带 /F：发关闭消息，让 ChatGPT 正常保存后退出；带 /F /T：强制结束整棵进程树
      execFile('taskkill', force ? ['/F', '/T', '/PID', String(pid)] : ['/PID', String(pid)], { windowsHide: true, timeout: 10000 }, () => resolve());
    }),
    launch: ({ extra = [] } = {}) => launchApp(extra),
    async focusProcess(pid) {
      if (!cache.chatgpt.some((p) => p.pid === pid)) return false;
      launchApp(); // 已在运行时再启动一次 = 调到前面
      return true;
    },
    activateWindow(win) {
      // Windows 不让后台程序抢焦点：临时置顶再取消
      safe(() => { win.setAlwaysOnTop(true); win.focus(); win.setAlwaysOnTop(false); });
    },
    init() {
      refreshApp().then(() => fresh()).catch(() => {});
      timer = setInterval(() => {
        // 没装时每 30 秒、装了每 5 分钟重新查一次（商店会在后台更新它）
        if ((appInfo === null && Date.now() - appAt > 30000) || (appInfo && Date.now() - appAt > 300000)) refreshApp();
        fresh().catch(() => {});
      }, 3000);
      // 开始菜单快捷方式（带 AppUserModelID，通知才显示得出来）
      if (eapp.isPackaged) {
        safe(() => {
          const lnk = path.join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', '户口切换 AccountHop.lnk');
          const want = { target: process.execPath, appUserModelId: AUMID, icon: path.join(appDir, 'icon.ico'), iconIndex: 0, description: '户口切换 AccountHop' };
          const cur = safe(() => shell.readShortcutLink(lnk));
          if (!cur || cur.target !== want.target || cur.appUserModelId !== AUMID) shell.writeShortcutLink(lnk, cur ? 'replace' : 'create', want);
        });
      }
    },
    trayAvailable: () => true,
    dispose() { clearInterval(timer); safe(() => child && child.kill()); child = null; },
    setAutostart(on) {
      eapp.setLoginItemSettings({ openAtLogin: !!on, name: AUMID, path: process.execPath, args: [...selfArgs, '--hidden'] });
    },
    setTakeover() { throw new Error(tr('Windows 上不需要：切换时整个数据目录都换掉了，从官方图标打开也是对的户口。')); },
    doctor() {
      const a = appInfo;
      return [
        tr('ChatGPT：{v}', { v: a === undefined ? tr('还在检测') : a === null ? tr('没找到') : `${a.name || ''} ${a.version || ''}`.trim() || a.exe }),
        a ? tr('  包：{f}；应用 ID：{ids}；程序：{exe}', { f: a.family || tr('（不是商店版）'), ids: (a.appIds || []).join(', ') || tr('（无）'), exe: a.exe }) : '',
        tr('数据目录候选：{list}', { list: userDataCandidates().map((d) => `${tildify(d)}${tr('（{x}）', { x: fs.existsSync(d) ? (localStateMtime(d) ? tr('最近写入 {t}', { t: new Date(localStateMtime(d)).toLocaleString(I18N.locale(), { hour12: false }) }) : tr('存在')) : tr('不存在') })}`).join(tr('；')) }),
        tr('进程查询：{v}', { v: psError ? tr('出错 {e}', { e: psError }) : cache.at ? tr('正常（{t}）', { t: new Date(cache.at).toLocaleTimeString(I18N.locale(), { hour12: false }) }) : tr('还没查过') }),
      ].filter(Boolean);
    },
  };
}

module.exports = { createPlatform, classify, inPackage, PS_SCRIPT };
