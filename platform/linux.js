// Linux（Ubuntu，官方 deb 包 chatgpt）。
//
// 三个系统的实现都返回同样的接口：
//   name, dataMode           'arg'：每个户口用 --user-data-dir 启动（Linux）；
//                            'swap'：只有一个数据目录，切换时把整个目录换掉（Mac/Windows，官方图标永远打开对的户口）
//   caps                     { takeover, cli, focusBlockers }
//   trayLabel, trayHint()    托盘叫什么；托盘不可用时的提示
//   trayIcon                 托盘图标尺寸 { px, scale }
//   installed(), installHint 有没有装 ChatGPT；没装时的提示
//   defaultUserData()        官方启动方式用的数据目录
//   scan()                   同步，可能是一两秒前的结果：{ chatgpt:[{pid,main,cmdline}], codex:[{pid,startMs}], external:[{pid,label,cwd,startMs,canFocus}] }
//   fresh()                  异步，现查
//   kill(pid, force)         force=false 正常关闭（让 Chromium 保存数据），true 强制结束
//   launch({ userDataDir, extra }) → { failed }   failed 在启动出错时被填上
//   focusProcess(pid, hint)  把某个进程的窗口调到前面
//   activateWindow(win)      把切换器自己的窗口调到前面
//   trayAvailable()          true/false/null(不知道)
//   setAutostart(on), setTakeover(on)
//   init(), dispose(), doctor()
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const I18N = require('../i18n');
const { tr } = I18N;

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const tildify = (p) => (p && p.startsWith(os.homedir()) ? '~' + p.slice(os.homedir().length) : p);

const CHATGPT_BIN = process.env.CHATGPT_BIN || '/usr/lib/chatgpt/ChatGPT';
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const DATA_HOME = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
const AUTOSTART_FILE = path.join(CONFIG_HOME, 'autostart', 'accounthop.desktop');
const APPS_DIR = path.join(DATA_HOME, 'applications');
const OVERRIDE_FILE = path.join(APPS_DIR, 'chatgpt.desktop'); // 同名覆盖官方图标
const MARK = 'X-AccountHop=1';

// 不传给 ChatGPT 的环境变量：本应用（Electron/npm）注入的，以及一次性的桌面激活令牌
const DROP_ENV = /^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ASAR|ELECTRON_NO_ATTACH_CONSOLE|CHROME_DESKTOP|CHROME_WRAPPER|NO_AT_BRIDGE|NODE_OPTIONS|NODE_ENV|INIT_CWD|npm_.*|CHATGPT_BIN|STOP_TIMEOUT_MS|START_TIMEOUT_MS|SWITCHER_.*|XDG_ACTIVATION_TOKEN|DESKTOP_STARTUP_ID)$/;

// .desktop 的 Exec 引号规则：先按引号内转义 " ` $ \，再按字符串值把 \ 再转义一次；% 写成 %%
const desktopQuote = (s) => '"' + String(s).replace(/\\/g, '\\\\\\\\').replace(/(["`$])/g, '\\\\$1').replace(/%/g, '%%') + '"';
// 旧版本（ChatGPT Switcher）写的文件也认，这样升级后还能在设置里关掉
const ours = (file) => safe(() => /^X-(AccountHop|ChatGPT-Switcher)=1\r?$/m.test(fs.readFileSync(file, 'utf8')), false);
const existsOrLink = (f) => { try { fs.lstatSync(f); return true; } catch { return false; } };
function writeFileAtomic(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

function createPlatform({ codexHome, appDir, icon, selfArgs = [] }) {
  const realBin = () => { try { return fs.realpathSync(CHATGPT_BIN); } catch { return CHATGPT_BIN; } };
  const codexChildDir = () => { try { return fs.realpathSync(path.join(path.dirname(realBin()), 'resources')); } catch { return null; } };
  const isCodexExe = (exe) => /^codex/.test(path.basename(exe));

  // 进程启动时间（毫秒）
  const BOOT_MS = safe(() => Number(/^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'))[1]) * 1000, 0);
  const CLK_TCK = safe(() => Number(execFileSync('getconf', ['CLK_TCK'], { timeout: 2000 }).toString()) || 100, 100);
  const statField = (pid, i) => safe(() => { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[i]); }, null);
  const procStartMs = (pid) => { const t = statField(pid, 19); return t === null ? null : BOOT_MS + (t * 1000) / CLK_TCK; };

  let xdoPath;
  const hasXdotool = () => {
    if (xdoPath === undefined) xdoPath = ['/usr/bin/xdotool', '/usr/local/bin/xdotool'].find((p) => fs.existsSync(p)) || null;
    return !!xdoPath;
  };
  const xdo = (args) => new Promise((resolve) => {
    if (!hasXdotool()) return resolve('');
    execFile(xdoPath, args, { timeout: 3000 }, (_e, out) => resolve(String(out || '').trim()));
  });

  // 一次遍历 /proc 拿到全部需要的进程。ChatGPT 启动后会改写进程标题，所以用 /proc/<pid>/exe 识别程序
  function scanNow() {
    const bin = realBin();
    const own = codexChildDir();
    const shared = realOr(codexHome);
    const chatgpt = [], codex = [], ext = new Map();
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let exe;
      try { exe = fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''); } catch { continue; } // 其他用户的进程读不到，自然跳过
      if (exe === bin) {
        let cmdline;
        try { cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ') + ' '; } catch { continue; }
        chatgpt.push({ pid: Number(pid), main: !cmdline.includes('--type='), cmdline });
        continue;
      }
      if (!isCodexExe(exe)) continue;
      if (path.dirname(exe) === own) { codex.push({ pid: Number(pid), startMs: procStartMs(pid) }); continue; }
      // ChatGPT 以外、用同一个 Codex 目录的 codex（VS Code 插件、终端里的 codex）
      try {
        const env = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
        const home = (env.find((e) => e.startsWith('CODEX_HOME=')) || '').slice(11) || path.join(os.homedir(), '.codex');
        if (realOr(home) !== shared) continue;
      } catch { continue; }
      let cwd = null;
      try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`); } catch {}
      const editor = /\/\.(vscode|cursor|windsurf)[^/]*\//.exec(exe);
      const where = cwd && cwd !== os.homedir() ? (editor ? tr('项目 {p}', { p: tildify(cwd) }) : tr('目录 {p}', { p: tildify(cwd) })) : '';
      const label = (editor ? tr('VS Code 的 Codex 插件') : tr('终端里的 codex')) + (where ? tr('（{x}）', { x: where }) : '');
      const startMs = procStartMs(pid);
      const prev = ext.get(label);
      if (!prev) ext.set(label, { pid: Number(pid), label, cwd, startMs, canFocus: hasXdotool() });
      else if (startMs && (!prev.startMs || startMs < prev.startMs)) prev.startMs = startMs;
    }
    return { chatgpt, codex, external: [...ext.values()], at: Date.now() };
  }
  let cache = null;
  const scan = () => { if (!cache || Date.now() - cache.at > 300) cache = scanNow(); return cache; };
  const fresh = async () => (cache = scanNow());

  const ppidOf = (pid) => statField(pid, 1) || 0;

  let trayHost = null;
  return {
    name: 'linux',
    dataMode: process.env.SWITCHER_DATA_MODE === 'swap' ? 'swap' : 'arg',
    caps: { takeover: true, cli: true, focusBlockers: true },
    get trayLabel() { return tr('顶栏'); },
    trayHint: () => (trayHost === false ? tr('未检测到顶栏图标支持，需要启用 GNOME 的 AppIndicator 扩展。') : null),
    trayIcon: { px: 32, scale: 1 },
    get installHint() { return tr('未检测到 ChatGPT 桌面版（{bin}），请先安装官方 deb 包。安装后会自动检测。', { bin: CHATGPT_BIN }); },
    ready: async () => {},
    installed: () => { try { fs.accessSync(CHATGPT_BIN, fs.constants.X_OK); return fs.statSync(CHATGPT_BIN).isFile(); } catch { return false; } },
    defaultUserData: () => path.join(CONFIG_HOME, 'Codex'),
    scan,
    fresh,
    async kill(pid, force) { try { process.kill(pid, force ? 'SIGKILL' : 'SIGTERM'); } catch {} },
    launch({ userDataDir = null, extra = [] } = {}) {
      const env = {};
      for (const [k, v] of Object.entries(process.env)) if (!DROP_ENV.test(k)) env[k] = v;
      // 不设置 CODEX_HOME：所有户口都用共用的 Codex 目录，登录由切换器换好
      const args = userDataDir ? [`--user-data-dir=${userDataDir}`, ...extra] : [...extra];
      const result = { failed: null };
      const child = spawn(realBin(), args, { env, detached: true, stdio: 'ignore' });
      child.on('error', (e) => { result.failed = tr('无法启动 ChatGPT：{msg}', { msg: e.message }); });
      child.on('exit', (code, signal) => {
        if (code || signal) result.failed = tr('ChatGPT 启动后立即退出（{why}）', { why: signal ? tr('信号 {s}', { s: signal }) : tr('退出码 {c}', { c: code }) });
      });
      child.unref(); // 关闭切号器不会关掉 ChatGPT
      return result;
    },
    async focusProcess(pid, hint) {
      for (let p = pid, n = 0; p > 1 && n < 15; p = ppidOf(p), n++) {
        const wins = (await xdo(['search', '--onlyvisible', '--pid', String(p)])).split('\n').filter(Boolean);
        if (!wins.length) continue;
        let pick = wins[wins.length - 1];
        if (hint) for (const w of wins) if ((await xdo(['getwindowname', w])).includes(hint)) { pick = w; break; }
        await xdo(['windowactivate', pick]);
        return true;
      }
      return false;
    },
    // GNOME 会拦住程序自己抢焦点；用 xdotool 正式请求激活
    activateWindow(win) {
      const h = safe(() => win.getNativeWindowHandle().readUInt32LE(0));
      if (h) xdo(['windowactivate', String(h)]);
    },
    init() {
      // 顶栏有没有能显示托盘图标的宿主（GNOME 需要 AppIndicator 扩展）
      execFile('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', 'org.kde.StatusNotifierWatcher'],
        { timeout: 3000 }, (e, out) => { trayHost = e ? null : /true/.test(String(out)); });
    },
    trayAvailable: () => trayHost,
    dispose() {},
    setAutostart(on) {
      if (on) {
        if (existsOrLink(AUTOSTART_FILE) && !ours(AUTOSTART_FILE)) throw new Error(tr('已经有一个自定义的 {path}，没有覆盖它。', { path: tildify(AUTOSTART_FILE) }));
        writeFileAtomic(AUTOSTART_FILE, ['[Desktop Entry]', 'Type=Application', 'Name=户口切换 AccountHop', 'Comment=' + tr('开机后在顶栏常驻'),
          `Exec=${[process.execPath, ...selfArgs].map(desktopQuote).join(' ')} --hidden`, `Icon=${icon}`, 'X-GNOME-Autostart-enabled=true', 'X-GNOME-Autostart-Delay=5', MARK, ''].join('\n'));
      } else if (ours(AUTOSTART_FILE)) fs.unlinkSync(AUTOSTART_FILE);
    },
    setTakeover(on) {
      if (on) {
        if (existsOrLink(OVERRIDE_FILE) && !ours(OVERRIDE_FILE)) throw new Error(tr('已经有一个自定义的 {path}，没有覆盖它。', { path: tildify(OVERRIDE_FILE) }));
        let src = null;
        for (const d of (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')) {
          const f = d && path.join(d, 'applications', 'chatgpt.desktop');
          if (f && path.resolve(f) !== path.resolve(OVERRIDE_FILE) && fs.existsSync(f)) { src = f; break; }
        }
        if (!src) throw new Error(tr('没找到官方 ChatGPT 的启动图标文件（chatgpt.desktop）。'));
        const script = desktopQuote(path.join(appDir, 'open-chatgpt.sh'));
        const text = fs.readFileSync(src, 'utf8').split('\n')
          .filter((l) => !/^DBusActivatable=/.test(l)) // D-Bus 激活会绕过 Exec
          // 只保留字段码（%U 等），程序部分（可能带 env、引号、转义空格）整个换成切换器的脚本
          .map((l) => (/^Exec=/.test(l) ? `Exec=${[script, ...(l.match(/%[fFuU]/g) || [])].join(' ')}` : l))
          .join('\n').replace(/^\[Desktop Entry\][^\n]*$/m, (m) => `${m}\n${MARK}`);
        writeFileAtomic(OVERRIDE_FILE, text);
      } else if (ours(OVERRIDE_FILE)) fs.unlinkSync(OVERRIDE_FILE);
      execFile('update-desktop-database', [APPS_DIR], () => {});
    },
    doctor() {
      return [
        tr('ChatGPT 程序：{path}{st}', { path: CHATGPT_BIN, st: fs.existsSync(CHATGPT_BIN) ? '' : tr('（不存在）') }),
        tr('Codex 后台程序目录：{path}', { path: codexChildDir() || tr('（没找到）') }),
        tr('顶栏图标：{t}；xdotool：{x}', { t: trayHost === null ? tr('不确定') : trayHost ? tr('可用') : tr('不可用'), x: hasXdotool() ? tr('有') : tr('没有') }),
      ];
    },
  };
}

module.exports = { createPlatform, desktopQuote };
